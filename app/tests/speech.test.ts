import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listen, type Recognition } from '../src/lib/speech'

/** A pretend recogniser: the test says what it hears and when it ends, like Safari would. */
class Fake implements Recognition {
  static made: Fake[] = []
  static failStart = 0
  lang = ''
  interimResults = false
  continuous = false
  maxAlternatives = 1
  onresult: Recognition['onresult'] = null
  onerror: Recognition['onerror'] = null
  onend: Recognition['onend'] = null
  started = false
  constructor() { Fake.made.push(this) }
  start() {
    if (Fake.failStart > 0) { Fake.failStart--; throw new Error('InvalidStateError') }
    this.started = true
  }
  stop() { setTimeout(() => this.onend?.(), 10) }
  abort() { setTimeout(() => this.onend?.(), 10) }
  say(parts: [string, boolean][]) {
    const results = parts.map(([t, isFinal]) => Object.assign([{ transcript: t }], { isFinal }))
    this.onresult?.({ resultIndex: 0, results })
  }
  end() { this.onend?.() }
  fail(error: string) { this.onerror?.({ error }) }
}
const last = () => Fake.made[Fake.made.length - 1]

beforeEach(() => {
  vi.useFakeTimers()
  Fake.made = []
  Fake.failStart = 0
})
afterEach(() => vi.useRealTimers())

describe('voice', () => {
  it('reads what you said, and ends once', () => {
    const text = vi.fn(), end = vi.fn()
    listen('en', text, end, { make: Fake })
    last().say([['250 on', false]])
    last().say([['250 on chai', true]])
    last().end()
    expect(text).toHaveBeenLastCalledWith('250 on chai', true)
    expect(end).toHaveBeenCalledTimes(1)
    expect(end).toHaveBeenCalledWith(undefined)
  })

  it('never doubles a phrase Safari sends twice', () => {
    const text = vi.fn()
    listen('en', text, vi.fn(), { make: Fake })
    last().say([['chai 20', true]])
    last().say([['chai 20', true]]) // the same final result again, resultIndex 0
    expect(text).toHaveBeenLastCalledWith('chai 20', true)
  })

  it('listens again when iPhone ends before you spoke', () => {
    const text = vi.fn(), end = vi.fn()
    listen('en', text, end, { make: Fake })
    last().fail('no-speech')
    last().end()
    vi.advanceTimersByTime(200)
    expect(Fake.made).toHaveLength(2)
    expect(end).not.toHaveBeenCalled()
    last().say([['rapido 120', true]])
    last().end()
    expect(end).toHaveBeenCalledWith(undefined)
    expect(text).toHaveBeenLastCalledWith('rapido 120', true)
  })

  it('says nothing was heard once its patience runs out', () => {
    const end = vi.fn()
    listen('en', vi.fn(), end, { make: Fake, patienceMs: 1000 })
    for (let i = 0; i < 20 && !end.mock.calls.length; i++) {
      last().end()
      vi.advanceTimersByTime(300)
    }
    expect(end).toHaveBeenCalledWith('nothing')
  })

  it('says why when the microphone or Dictation is off, without retrying', () => {
    const end = vi.fn()
    listen('en', vi.fn(), end, { make: Fake })
    last().fail('service-not-allowed')
    last().end()
    vi.advanceTimersByTime(500)
    expect(Fake.made).toHaveLength(1)
    expect(end).toHaveBeenCalledWith('denied')
  })

  it('tries a fresh recogniser when the first will not start', () => {
    Fake.failStart = 1
    const end = vi.fn()
    listen('hi', vi.fn(), end, { make: Fake })
    vi.advanceTimersByTime(250)
    expect(Fake.made).toHaveLength(2)
    expect(last().started).toBe(true)
    expect(last().lang).toBe('hi-IN')
    expect(end).not.toHaveBeenCalled()
  })

  it('stopping before speaking is quiet, and the button never sticks', () => {
    const end = vi.fn()
    const l = listen('en', vi.fn(), end, { make: Fake })!
    last().onend = null // a recogniser that never reports back
    l.stop()
    vi.advanceTimersByTime(1600)
    expect(end).toHaveBeenCalledTimes(1)
    expect(end).toHaveBeenCalledWith(undefined)
  })

  it('a second tap ends the first session instead of fighting it', () => {
    const first = vi.fn()
    listen('en', vi.fn(), first, { make: Fake })
    listen('en', vi.fn(), vi.fn(), { make: Fake })
    expect(first).toHaveBeenCalledTimes(1)
  })

  it('a session that goes quiet is stopped by the watchdog', () => {
    const end = vi.fn()
    listen('en', vi.fn(), end, { make: Fake, watchdogMs: 5000 })
    last().say([['lunch', false]])
    vi.advanceTimersByTime(5100)
    expect(end).toHaveBeenCalledWith(undefined)
  })
})
