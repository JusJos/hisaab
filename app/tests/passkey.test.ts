import { describe, expect, it } from 'vitest'
import { passkeysWork, passkeyTrouble, toBytes, toText } from '../src/lib/passkey'

describe('passkey helpers', () => {
  it('base64url round-trips every byte value, with no padding and no + or /', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i)
    const text = toText(all)
    expect(text).not.toMatch(/[+/=]/)
    expect([...toBytes(text)]).toEqual([...all])
    for (let n = 0; n < 6; n++) expect([...toBytes(toText(all.slice(0, n)))]).toEqual([...all.slice(0, n)])
  })

  it('reads what the server sends', () => {
    // Python: base64.urlsafe_b64encode(bytes([251, 255, 191, 0])).rstrip(b"=") == b"-_-_AA"
    expect([...toBytes('-_-_AA')]).toEqual([251, 255, 191, 0])
    expect(toText(new Uint8Array([251, 255, 191, 0]))).toBe('-_-_AA')
  })

  it('reads a view into a larger buffer correctly', () => {
    const buf = new Uint8Array([9, 9, 1, 2, 3, 9])
    expect(toText(buf.subarray(2, 5))).toBe(toText(new Uint8Array([1, 2, 3])))
  })

  it('names the browser errors the screen explains', () => {
    expect(passkeyTrouble(new DOMException('x', 'NotAllowedError'))).toBe('cancelled')
    expect(passkeyTrouble(new DOMException('x', 'InvalidStateError'))).toBe('exists')
    expect(passkeyTrouble(new DOMException('x', 'SecurityError'))).toBe('address')
    expect(passkeyTrouble(new Error('x'))).toBe(null)
  })

  it('says passkeys are unavailable outside a browser page', () => {
    expect(passkeysWork()).toBe(false)
  })
})
