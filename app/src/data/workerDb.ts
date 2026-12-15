import type { Param, Row, SqlDb, Stmt } from './sql'

type Reply = { id: number; ok: boolean; result?: unknown; error?: string }

/** The main thread's side of the SQLite worker: each call is a message, answered by id. */
export class WorkerDb implements SqlDb {
  private next = 1
  private readonly waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()

  private constructor(private readonly worker: Worker, readonly persistent: boolean) {
    worker.onmessage = (ev: MessageEvent<Reply>) => this.reply(ev.data)
  }

  static open(): Promise<WorkerDb> {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    return new Promise((resolve, reject) => {
      worker.onmessage = (ev: MessageEvent<Reply>) => {
        if (ev.data.id !== 0) return
        if (!ev.data.ok) reject(new Error(ev.data.error))
        else resolve(new WorkerDb(worker, (ev.data.result as { persistent: boolean }).persistent))
      }
      worker.onerror = (e) => reject(new Error(e.message || 'database worker failed'))
    })
  }

  query<T = Row>(sql: string, params?: Param[]): Promise<T[]> {
    return this.send({ type: 'query', sql, params }) as Promise<T[]>
  }

  async batch(stmts: Stmt[]): Promise<void> {
    await this.send({ type: 'batch', stmts })
  }

  private send(msg: object): Promise<unknown> {
    const id = this.next++
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      this.worker.postMessage({ ...msg, id })
    })
  }

  private reply(r: Reply): void {
    const w = this.waiting.get(r.id)
    if (!w) return
    this.waiting.delete(r.id)
    if (r.ok) w.resolve(r.result)
    else w.reject(new Error(r.error))
  }
}
