/* Two pictures of where the money went, simple enough for a child.
 * SpendMap: this month's top categories as things standing on the page; the bigger the thing, the more went on
 * it. Each carries a label the way Fountain labels its bottles, [🍽️][FOOD][₹800], on a thin line ending in a dot.
 * CategoryCards: one coloured card per category, with one dot for every time you spent on it.
 * Plain HTML, one SVG for the lines, CSS for the motion; no library. */
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { BY_ID, categoryBook, categoryIcon, categoryLabel } from '../lib/categories'
import { rupees } from '../lib/money'

type Lang = 'en' | 'hi'

// one colour per top category (your own get one from the same set), light enough for ink text on top
const COLOURS: Record<string, string> = {
  food: '#f4a38f', groceries: '#a9db8f', travel: '#9ebff3', fuel: '#f6ba73', shopping: '#cfaaf3', bills: '#f1d570',
  rent: '#e8c3a0', health: '#90d6d0', entertainment: '#f3aacd', education: '#b7c8f5', personal_care: '#f7c1b4',
  gifts: '#f5a3b5', emi: '#c9d4a0', insurance: '#a8d4e6', investment: '#9fd9b0', other: '#ded6be',
}
const SPARE = ['#f4a38f', '#9ebff3', '#a9db8f', '#cfaaf3', '#f1d570', '#90d6d0', '#f6ba73', '#f3aacd']

export function categoryColour(id: string): string {
  const top = categoryBook().top(id)
  if (COLOURS[top]) return COLOURS[top]
  if (BY_ID[top]) return COLOURS.other
  let h = 0
  for (const ch of top) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return SPARE[h % SPARE.length]
}

export interface Spend { id: string; paise: number }

const ROW = 40        // one label row
const GAP = 12        // between things

interface Placed { s: Spend; i: number; x: number; size: number; above: boolean; row: number; right: boolean }

/** Up to four things in a row, biggest near the middle; labels alternate above and below so no line crosses.
 * max is the biggest amount on any page, so a thing on the second page is sized against the first. */
function place(items: Spend[], width: number, max: number) {
  const shown = items.slice(0, 4)
  max = Math.max(1, max, shown[0]?.paise ?? 1)
  let sizes = shown.map((s) => 40 + 58 * Math.sqrt(Math.max(0, s.paise) / max))  // area follows the money
  const order = [1, 0, 2, 3].filter((k) => k < shown.length)
  const room = width - 8 - GAP * (shown.length - 1)
  const sum = sizes.reduce((a, b) => a + b * 1.15, 0)
  if (sum > room) sizes = sizes.map((v) => (v * room) / sum)
  const boxes = order.map((k) => sizes[k] * 1.15)
  let x = (width - boxes.reduce((a, b) => a + b, 0) - GAP * (shown.length - 1)) / 2
  const placed: Placed[] = order.map((k, j) => {
    const p = { s: shown[k], i: k, x, size: sizes[k], above: j % 2 === 0, row: 0, right: false }
    x += boxes[j] + GAP
    return p
  })
  const above = placed.filter((p) => p.above)
  const below = placed.filter((p) => !p.above)
  // the label nearest the things belongs to the left one; the next row up (or down) to the right one
  above.forEach((p, n) => { p.row = above.length - 1 - n; p.right = above.length === 2 ? n === 1 : p.x + p.size / 2 > width / 2 })
  below.forEach((p, n) => { p.row = n; p.right = below.length === 2 ? n === 1 : p.x + p.size / 2 > width / 2 })
  const tallest = Math.max(...placed.map((p) => p.size * 1.15), 0)
  const top = above.length * ROW + 8
  const base = top + tallest
  const height = base + 18 + below.length * ROW
  return { placed, top, base, height }
}

/** Where a label starts, so its line drops straight onto its thing when there is room. With two labels on a side,
 * the one nearer the things reaches left from its thing and the farther one right, so the farther line never
 * crosses the nearer label; a label on its own reaches toward the middle. */
function tagLeft(p: Placed, tw: number, width: number, pair: boolean) {
  const cx = p.x + (p.size * 1.15) / 2
  const reachLeft = pair ? !p.right : p.right
  return Math.max(0, Math.min(width - tw, reachLeft ? cx + 20 - tw : cx - 20))
}

const PER_PAGE = 4

/** Every category of the month: the top four as things on the page, and the rest four at a time on the pages you
 * swipe to. Sizes compare across all pages, and every thing keeps its [icon][NAME][₹] label. */
export function SpendMap({ items, lang }: { items: Spend[]; lang: Lang }) {
  const wrap = useRef<HTMLDivElement>(null)
  const pagesEl = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(358)
  const [page, setPage] = useState(0)

  useLayoutEffect(() => {
    const el = wrap.current
    if (!el) return
    const measure = () => setWidth(Math.min(560, el.clientWidth))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  if (!items.length) return null
  const max = Math.max(...items.map((s) => s.paise), 1)
  const pages: Spend[][] = []
  for (let i = 0; i < items.length; i += PER_PAGE) pages.push(items.slice(i, i + PER_PAGE))
  const go = (n: number) => {
    const el = pagesEl.current
    if (el) el.scrollTo({ left: n * el.clientWidth, behavior: 'smooth' })
  }
  const hi = lang === 'hi'

  return (
    <div className="spendmap-wrap" ref={wrap}>
      <div className="spendmap-pages" ref={pagesEl}
        onScroll={(e) => setPage(Math.round(e.currentTarget.scrollLeft / Math.max(1, e.currentTarget.clientWidth)))}>
        {pages.map((p, n) => (
          <div key={n} className="spendmap-page" aria-hidden={n !== page || undefined}>
            <Stage items={p} max={max} width={width} lang={lang} first={n * PER_PAGE} />
          </div>
        ))}
      </div>
      {pages.length > 1 && (
        <div className="spendmap-nav">
          <span className="spendmap-count">
            {page * PER_PAGE + 1}–{Math.min(items.length, (page + 1) * PER_PAGE)} {hi ? 'में से' : 'of'} {items.length}
          </span>
          <span className="spendmap-dots">
            {pages.map((_, n) => (
              <button key={n} className={n === page ? 'on' : undefined} onClick={() => go(n)}
                aria-label={hi ? `पेज ${n + 1}` : `Page ${n + 1}`} aria-current={n === page || undefined} />
            ))}
          </span>
          <button className="spendmap-next link small" onClick={() => go(page + 1 < pages.length ? page + 1 : 0)}>
            {page + 1 < pages.length ? (hi ? 'और →' : 'More →') : (hi ? '← शुरू' : '← Top')}
          </button>
        </div>
      )}
    </div>
  )
}

function Stage({ items, max, width, lang, first }: { items: Spend[]; max: number; width: number; lang: Lang; first: number }) {
  const tags = useRef<Record<string, HTMLDivElement | null>>({})
  const [tagSize, setTagSize] = useState<Record<string, number>>({})

  const key = items.map((s) => `${s.id}:${s.paise}`).join('|')
  useLayoutEffect(() => {
    const next: Record<string, number> = {}
    for (const [id, el] of Object.entries(tags.current)) if (el) next[id] = el.offsetWidth
    setTagSize(next)
  }, [key, lang, width])

  const { placed, base, height } = place(items, width, max)
  const pair = (p: Placed) => placed.filter((q) => q.above === p.above).length === 2

  return (
    <div className="spendmap" style={{ height, width }} role="img"
      aria-label={placed.map((p) => `${first + p.i + 1}. ${categoryLabel(p.s.id, lang)} ${rupees(p.s.paise)}`).join(', ')}>
      {placed.map((p, n) => {
        const box = p.size * 1.15
        return (
          <span key={p.s.id} className="thing" aria-hidden="true"
            style={{ left: p.x, top: base - box, width: box, height: box, fontSize: p.size, '--i': n } as CSSProperties}>
            {categoryIcon(p.s.id)}
            <span className="thing-shadow" />
          </span>
        )
      })}
      <svg className="leaders" width={width} height={height} aria-hidden="true">
        {placed.map((p, n) => {
          const tw = tagSize[p.s.id]
          if (!tw) return null
          const box = p.size * 1.15
          const cx = p.x + box / 2
          const left = tagLeft(p, tw, width, pair(p))
          const ax = Math.min(left + tw - 10, Math.max(left + 10, cx))
          const ay = p.above ? p.row * ROW + 28 : base + 18 + p.row * ROW
          const dy = p.above ? base - box + box * 0.32 : base - box * 0.3
          return (
            <g key={p.s.id} style={{ '--i': n } as CSSProperties}>
              <path d={`M${ax} ${ay}L${cx} ${dy}`} pathLength={1} />
              <circle cx={cx} cy={dy} r={3} />
            </g>
          )
        })}
      </svg>
      {placed.map((p, n) => {
        const tw = tagSize[p.s.id]
        const style = { top: p.above ? p.row * ROW : base + 18 + p.row * ROW, '--i': n } as CSSProperties
        // until its width is known (measured before the first paint) a label sits at its edge
        if (tw) style.left = tagLeft(p, tw, width, pair(p))
        else style[p.right ? 'right' : 'left'] = 0
        return (
          <div key={p.s.id} ref={(el) => { tags.current[p.s.id] = el }} className="tag" style={style}>
            <span className="tag-box tag-ico">{categoryIcon(p.s.id)}</span>
            <span className="tag-box tag-k">{categoryLabel(p.s.id, lang)}</span>
            <span className="tag-box tag-v">{rupees(p.s.paise)}</span>
          </div>
        )
      })}
    </div>
  )
}

export interface CardRow { category: string; paise: number; count: number }

/** A row of coloured cards, one per category: name, number, one dot per time, the amount. Tap for the entries. */
export function CategoryCards({ rows, total, lang, onOpen }: { rows: CardRow[]; total: number; lang: Lang; onOpen: (id: string) => void }) {
  return (
    <div className="deck">
      {rows.map((c, i) => (
        <button key={c.category} className="deck-card" onClick={() => onOpen(c.category)}
          style={{ '--c': categoryColour(c.category), '--tilt': `${[-2.5, 2, -1.5, 2.5][i % 4]}deg`, '--i': i } as CSSProperties}>
          <span className="deck-top">
            <span className="deck-name">{categoryIcon(c.category)} {categoryLabel(c.category, lang)}</span>
            <span className="deck-no">{String(i + 1).padStart(2, '0')}</span>
          </span>
          <span className="deck-dots" aria-label={lang === 'hi' ? `${c.count} बार` : `${c.count} times`}>
            {Array.from({ length: Math.min(c.count, 24) }, (_, k) => <i key={k} />)}
            {c.count > 24 && <b>+{c.count - 24}</b>}
          </span>
          <span className="deck-amt">{rupees(c.paise)}</span>
          <span className="deck-sub">{c.count}× · {total ? Math.round((c.paise / total) * 100) : 0}%</span>
        </button>
      ))}
    </div>
  )
}
