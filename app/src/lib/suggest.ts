/* Suggestions while you type, learned from what you typed before: no list to keep, nothing sent anywhere.
 * A line you type often, lately, and around this time of day ranks first ("chai 20" in the morning). Two kinds:
 *  - whole lines you typed before that start with what you have typed so far ("ch" → "chai 20");
 *  - the word you are in the middle of, finished from your own words ("250 on rap" → "250 on rapido").
 * With nothing typed yet, your usual lines for this time of day, one tap to add again. */

export interface Past {
  said: string
  note?: string | null
  person?: string | null
  created_at?: string | null
}

const HALF_LIFE_DAYS = 30
const MAX_LINE = 60

function norm(s: string): string {
  return s.trim().replace(/\s+/g, ' ')
}

/** How much one past line counts now: newer counts more, and so does the same time of day. */
function weight(createdAt: string | null | undefined, now: Date): number {
  const t = createdAt ? new Date(createdAt) : null
  if (!t || Number.isNaN(t.getTime())) return 0.5
  const days = Math.max(0, (now.getTime() - t.getTime()) / 86_400_000)
  let w = Math.pow(0.5, days / HALF_LIFE_DAYS)
  const gap = Math.abs(t.getHours() - now.getHours())
  if (Math.min(gap, 24 - gap) <= 1) w *= 1.6
  return w
}

const WORD = /[\p{L}][\p{L}\p{M}'-]*/gu

export interface Suggester {
  (typed: string, limit?: number): string[]
}

/** Builds the suggester once from your entries (newest first is fine, any order works). */
export function suggester(past: Past[], now: Date = new Date()): Suggester {
  const lines = new Map<string, { text: string; score: number }>()
  const words = new Map<string, { text: string; score: number }>()
  const add = (m: Map<string, { text: string; score: number }>, text: string, w: number) => {
    const key = text.toLowerCase()
    const had = m.get(key)
    if (had) had.score += w
    else m.set(key, { text, score: w })
  }
  for (const p of past) {
    const said = norm(p.said ?? '')
    const w = weight(p.created_at, now)
    if (said && said.length <= MAX_LINE) add(lines, said, w)
    for (const src of [said, p.note ?? '', p.person ?? '']) {
      for (const m of src.matchAll(WORD)) if (m[0].length >= 3) add(words, m[0], w)
    }
  }
  const byScore = (a: { score: number }, b: { score: number }) => b.score - a.score
  const rankedLines = [...lines.values()].sort(byScore)
  const rankedWords = [...words.values()].sort(byScore)

  return (typed: string, limit = 3) => {
    const q = typed.replace(/^\s+/, '').replace(/\s+/g, ' ')
    const low = q.toLowerCase()
    const out: string[] = []
    const seen = new Set<string>([low.trim()])
    const push = (s: string) => {
      const k = s.toLowerCase()
      if (!seen.has(k) && out.length < limit) {
        seen.add(k)
        out.push(s)
      }
    }
    if (!low.trim()) {
      for (const l of rankedLines) push(l.text)
      return out
    }
    // whole lines that go on from what you typed
    for (const l of rankedLines) if (l.text.length > q.trimEnd().length && l.text.toLowerCase().startsWith(low)) push(l.text)
    // the word you are typing, finished from your own words
    const m = /([\p{L}][\p{L}\p{M}'-]*)$/u.exec(q)
    if (m && out.length < limit) {
      const part = m[1].toLowerCase()
      const head = q.slice(0, q.length - m[1].length)
      for (const w of rankedWords) {
        const wl = w.text.toLowerCase()
        const line = head + wl
        // "chai" adds nothing next to "chai 20"
        if (wl.length > part.length && wl.startsWith(part) && !out.some((o) => o.toLowerCase().startsWith(line))) push(line)
      }
    }
    return out
  }
}
