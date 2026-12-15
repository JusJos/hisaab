/* Hybrid logical clock, the same as server/app/clock.py: stamps compare as strings in clock order, a stamp is
 * always later than every stamp this device has written or seen, and phones with wrong clocks can't break order. */

export const ZERO = '0000000000000000-0000-'

export function encode(ms: number, counter: number, node: string): string {
  return `${String(ms).padStart(16, '0')}-${String(counter).padStart(4, '0')}-${node}`
}

export function decode(stamp: string): [number, number, string] {
  const a = stamp.indexOf('-')
  const b = stamp.indexOf('-', a + 1)
  return [Number(stamp.slice(0, a)), Number(stamp.slice(a + 1, b)), stamp.slice(b + 1)]
}

export class Hlc {
  private ms = 0
  private counter = 0

  constructor(readonly node: string, private readonly now: () => number = Date.now, last?: string) {
    if (last) [this.ms, this.counter] = decode(last)
  }

  /** A stamp for a local write. */
  tick(): string {
    const now = this.now()
    if (now > this.ms) {
      this.ms = now
      this.counter = 0
    } else {
      this.counter++
    }
    this.carry()
    return this.last
  }

  /** Move past a stamp from elsewhere, so the next local write is ordered after it. */
  observe(stamp: string): void {
    const [ms, counter] = decode(stamp)
    const top = Math.max(this.now(), this.ms, ms)
    if (top === this.ms && top === ms) this.counter = Math.max(this.counter, counter) + 1
    else if (top === this.ms) this.counter++
    else if (top === ms) this.counter = counter + 1
    else this.counter = 0
    this.ms = top
    this.carry()
  }

  get last(): string {
    return encode(this.ms, this.counter, this.node)
  }

  private carry(): void {
    if (this.counter > 9999) {
      this.ms++
      this.counter = 0
    }
  }
}
