/* Keeps the phone and the server in step. Every write lands in SQLite first (instant, works offline) and in the
 * outbox; this engine sends the outbox and merges what changed elsewhere, whenever it can:
 *   - shortly after a local change (debounced, so typing five entries is one request)
 *   - when the network comes back, when the app comes to the front, and every minute while it's open
 * Failures back off exponentially (2 s → 5 min, with jitter). Only one sync runs at a time. */
import { ApiError, Offline, type Api } from '../api'
import type { Books, SyncReply } from '../data/books'

export type SyncStatus = 'idle' | 'syncing' | 'offline' | 'error' | 'signed-out'

export interface SyncState { status: SyncStatus; pending: number; lastSynced: number | null; error?: string }

const BATCH = 200

export class SyncEngine {
  state: SyncState = { status: 'idle', pending: 0, lastSynced: null }
  private running: Promise<void> | null = null
  private again = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private failures = 0
  private readonly listeners = new Set<(s: SyncState) => void>()
  private stopped = false

  constructor(private readonly books: Books, private readonly api: Api, private readonly random = Math.random,
    private readonly retry = true) {}

  subscribe(fn: (s: SyncState) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private set(s: Partial<SyncState>): void {
    this.state = { ...this.state, ...s }
    for (const fn of this.listeners) fn(this.state)
  }

  /** Wires the engine to the page's life: network, visibility, a timer, local writes. Returns a stop function. */
  attach(): () => void {
    const soon = () => this.schedule(300)
    const now = () => this.schedule(0)
    const unsub = this.books.subscribe(() => {
      void this.books.pendingCount().then((n) => {
        this.set({ pending: n })
        if (n > 0) soon()
      })
    })
    window.addEventListener('online', now)
    const onVisible = () => document.visibilityState === 'visible' && now()
    document.addEventListener('visibilitychange', onVisible)
    const tick = setInterval(() => document.visibilityState === 'visible' && this.schedule(0), 60_000)
    now()
    return () => {
      this.stopped = true
      unsub()
      window.removeEventListener('online', now)
      document.removeEventListener('visibilitychange', onVisible)
      clearInterval(tick)
      if (this.timer) clearTimeout(this.timer)
    }
  }

  schedule(ms: number): void {
    if (this.stopped) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.sync()
    }, ms)
  }

  /** Runs sync now; if one is already running, runs once more after it (so no change waits for the timer). */
  sync(): Promise<void> {
    if (this.running) {
      this.again = true
      return this.running
    }
    this.running = (async () => {
      try {
        do {
          this.again = false
          await this.round()
        } while (this.again)
        this.failures = 0
      } catch (e) {
        this.failed(e)
      } finally {
        this.running = null
      }
    })()
    return this.running
  }

  /** Sends pending changes in batches and pulls until the server has nothing more. */
  private async round(): Promise<void> {
    this.set({ status: 'syncing' })
    for (let i = 0; i < 100; i++) {
      const ops = await this.books.pending(BATCH)
      const reply = await this.api.post<SyncReply>('/api/sync', {
        cursor: this.books.cursor,
        ops: ops.map((o) => ({ op: o.op, entity: o.entity, id: o.id, values: o.values, stamps: o.stamps })),
      })
      await this.books.acknowledge(reply)
      if (!reply.more && ops.length < BATCH) break
    }
    this.set({ status: 'idle', pending: await this.books.pendingCount(), lastSynced: Date.now(), error: undefined })
  }

  private failed(e: unknown): void {
    if (e instanceof ApiError && e.status === 401) {
      this.set({ status: 'signed-out' }) // keep the data and the outbox; they go up after signing in again
      return
    }
    this.failures++
    const base = Math.min(300_000, 2_000 * 2 ** (this.failures - 1))
    if (this.retry) this.schedule(base / 2 + this.random() * base / 2)
    void this.books.pendingCount().then((n) =>
      this.set({ status: e instanceof Offline ? 'offline' : 'error', pending: n, error: (e as Error)?.message }))
  }
}
