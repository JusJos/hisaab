import { describe, expect, it } from 'vitest'
import { Hlc, encode } from '../src/lib/hlc'

describe('hybrid logical clock', () => {
  it('only goes forward, even when the wall clock goes back', () => {
    let t = 1_000_000
    const c = new Hlc('a', () => t)
    const stamps = [c.tick()]
    for (const step of [0, 0, -500, 10, -10_000, 1]) {
      t += step
      stamps.push(c.tick())
    }
    expect([...stamps].sort()).toEqual(stamps)
    expect(new Set(stamps).size).toBe(stamps.length)
  })

  it('carries the counter into the next millisecond, keeping the width', () => {
    const c = new Hlc('a', () => 5)
    const stamps = Array.from({ length: 10_003 }, () => c.tick())
    expect([...stamps].sort()).toEqual(stamps)
    expect(new Set(stamps.map((s) => s.length)).size).toBe(1)
  })

  it('stamps after anything it has seen', () => {
    const a = new Hlc('a', () => 1_000)
    const b = new Hlc('b', () => 9_000)
    const seen = b.tick()
    a.observe(seen)
    expect(a.tick() > seen).toBe(true)
  })

  it('resumes from its last stamp after a restart', () => {
    const c = new Hlc('a', () => 50, encode(100, 3, 'a'))
    expect(c.tick()).toBe(encode(100, 4, 'a'))
  })

  it('encodes like the server', () => {
    expect(encode(1765843200000, 7, 'phone')).toBe('0001765843200000-0007-phone')
  })
})
