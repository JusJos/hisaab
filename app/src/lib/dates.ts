/* Dates are 'YYYY-MM-DD' strings in the phone's own time zone (an expense at 11:30 pm belongs to that day). */

export function iso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function today(now: Date = new Date()): string {
  return iso(now)
}

/** "14:05", the 24-hour time on the phone's clock, of an ISO timestamp; '' when there is none. */
export function clock(stamp: string | undefined | null): string {
  if (!stamp) return ''
  const d = new Date(stamp)
  if (Number.isNaN(d.getTime())) return ''
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** The time an entry was added, but only when it was added on the day it is for: "chai yesterday", added this
 * morning, has no time of its own, so it shows none rather than a wrong one. */
export function addedTime(createdAt: string | undefined | null, day: string): string {
  if (!createdAt) return ''
  const d = new Date(createdAt)
  if (Number.isNaN(d.getTime()) || iso(d) !== day) return ''
  return clock(createdAt)
}

export function parseIso(s: string): Date {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export function addDays(s: string, n: number): string {
  const d = parseIso(s)
  d.setDate(d.getDate() + n)
  return iso(d)
}

/** The same day n months later, clamped to the month's end (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(s: string, n: number, day?: number): string {
  const d = parseIso(s)
  const want = day ?? d.getDate()
  const first = new Date(d.getFullYear(), d.getMonth() + n, 1)
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  return iso(new Date(first.getFullYear(), first.getMonth(), Math.min(want, last)))
}

export function monthStart(s: string): string {
  return s.slice(0, 8) + '01'
}

export function monthEnd(s: string): string {
  const d = parseIso(monthStart(s))
  return iso(new Date(d.getFullYear(), d.getMonth() + 1, 0))
}

export function daysBetween(a: string, b: string): number {
  return Math.round((parseIso(b).getTime() - parseIso(a).getTime()) / 86_400_000)
}

/** The next date with this day of the month, on or after `from` (clamped to short months). */
export function nextDayOfMonth(from: string, day: number): string {
  const here = addMonths(monthStart(from), 0, day)
  return here >= from ? here : addMonths(monthStart(from), 1, day)
}

const LOCALE = { en: 'en-IN', hi: 'hi-IN' } as const

export function dayLabel(s: string, lang: 'en' | 'hi', now = today()): string {
  const diff = daysBetween(now, s)
  if (diff === 0) return lang === 'hi' ? 'आज' : 'Today'
  if (diff === -1) return lang === 'hi' ? 'कल' : 'Yesterday'
  if (diff === 1) return lang === 'hi' ? 'कल (आने वाला)' : 'Tomorrow'
  const d = parseIso(s)
  const sameYear = s.slice(0, 4) === now.slice(0, 4)
  return d.toLocaleDateString(LOCALE[lang], { weekday: 'short', day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' })
}

export function monthLabel(s: string, lang: 'en' | 'hi'): string {
  return parseIso(s).toLocaleDateString(LOCALE[lang], { month: 'long', year: 'numeric' })
}

export function shortDate(s: string, lang: 'en' | 'hi'): string {
  return parseIso(s).toLocaleDateString(LOCALE[lang], { day: 'numeric', month: 'short' })
}

/** "Today", "December 2026", or "1 Dec – 15 Dec". */
export function rangeLabel(from: string, to: string, lang: 'en' | 'hi'): string {
  if (from === to) return dayLabel(from, lang)
  if (from === monthStart(from) && to === monthEnd(from)) return monthLabel(from, lang)
  return `${shortDate(from, lang)} – ${shortDate(to, lang)}`
}
