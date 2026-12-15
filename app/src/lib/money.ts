/* Money is integer paise everywhere (never floating point rupees). */

const whole = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 })
const exact = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** 1234550 → "₹12,345.50"; 1234500 → "₹12,345" (Indian grouping: ₹1,20,000). */
export function rupees(paise: number, opts: { sign?: boolean } = {}): string {
  const neg = paise < 0
  const abs = Math.abs(paise)
  const body = abs % 100 === 0 ? whole.format(abs / 100) : exact.format(abs / 100)
  const sign = neg ? '−' : opts.sign && paise > 0 ? '+' : ''
  return `${sign}₹${body}`
}

/** Short form for tight places: ₹950, ₹12.3k, ₹1.2L, ₹3.4Cr. */
export function rupeesShort(paise: number): string {
  const r = Math.abs(paise) / 100
  const sign = paise < 0 ? '−' : ''
  const fmt = (n: number) => (n >= 100 ? Math.round(n).toString() : n.toFixed(1).replace(/\.0$/, ''))
  if (r >= 1e7) return `${sign}₹${fmt(r / 1e7)}Cr`
  if (r >= 1e5) return `${sign}₹${fmt(r / 1e5)}L`
  if (r >= 1e3) return `${sign}₹${fmt(r / 1e3)}k`
  return `${sign}₹${Math.round(r)}`
}

/** What someone types in an amount box: "250", "1,250.5", "₹ 1,00,000" → paise, or null. */
export function parseRupees(text: string): number | null {
  const s = text.replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '')
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(s)) return null
  const [r, p = ''] = s.split('.')
  const paise = Number(r) * 100 + Number(p.padEnd(2, '0'))
  return paise > 0 ? paise : null
}

export function rupeesInput(paise: number | null | undefined): string {
  if (!paise) return ''
  return paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2)
}
