/* Two small charts, drawn as plain SVG/HTML (no chart library: a few hundred bytes, and they work offline).
 * One series each, so one hue and no legend; thin bars with a 2px gap and a 4px rounded end; a hairline grid;
 * text in the text colours, never the bar colour. Every bar can be hovered, focused or tapped for its value,
 * and every chart has a table view, so nothing is reachable only through the tooltip. */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { rupees, rupeesShort } from '../lib/money'

function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth)
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width]
}

/** A round top for the y axis: 1, 2, 2.5 or 5 times a power of ten. */
export function niceMax(v: number): number {
  if (v <= 0) return 100
  const p = 10 ** Math.floor(Math.log10(v))
  const f = v / p
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p
}

/** A bar anchored to the baseline, rounded only at the data end. */
function barPath(x: number, y: number, w: number, h: number): string {
  const r = Math.min(4, w / 2, h)
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`
}

export interface Col { key: string; tick: string; tip: string; paise: number }

export function Columns({ cols, reference, labelled = [], height = 168, name }: {
  cols: Col[]; reference?: { label: string; paise: number }; labelled?: number[]; height?: number; name: string
}) {
  const [box, width] = useWidth<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  useEffect(() => setActive(null), [cols.length])
  const top = 20, bottom = 22, left = 44, right = 6
  const plotW = Math.max(0, width - left - right)
  const plotH = height - top - bottom
  const max = niceMax(Math.max(...cols.map((c) => c.paise), reference?.paise ?? 0))
  const y = (p: number) => top + plotH - (p / max) * plotH
  const step = cols.length ? plotW / cols.length : 0
  const w = Math.max(1, Math.min(24, step - 2))
  const cx = (i: number) => left + i * step + step / 2
  const on = active !== null && active < cols.length ? active : null

  return (
    <div className="chart" ref={box}>
      {width > 0 && (
        <svg width={width} height={height} role="group" aria-label={name}>
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line className="grid" x1={left} x2={width - right} y1={y(max * f)} y2={y(max * f)} />
              <text className="axis-label" x={left - 6} y={y(max * f) + 4} textAnchor="end">{rupeesShort(max * f)}</text>
            </g>
          ))}
          {cols.map((c, i) => c.paise > 0 && (
            <path key={c.key} className={`bar ${on === i ? 'on' : ''}`} d={barPath(cx(i) - w / 2, y(c.paise), w, top + plotH - y(c.paise))} />
          ))}
          {cols.map((c, i) => c.tick && (
            <text key={c.key} className="axis-label" x={cx(i)} y={height - 6} textAnchor="middle">{c.tick}</text>
          ))}
          {labelled.filter((i) => cols[i]?.paise > 0 && i !== on).map((i) => (
            <text key={i} className="value-label" x={cx(i)} y={y(cols[i].paise) - 5} textAnchor="middle">{rupeesShort(cols[i].paise)}</text>
          ))}
          {reference && reference.paise > 0 && (
            <g>
              <line className="ref" x1={left} x2={width - right} y1={y(reference.paise)} y2={y(reference.paise)} />
              <text className="ref-label" x={width - right} y={y(reference.paise) - 5} textAnchor="end">{reference.label}</text>
            </g>
          )}
          {cols.map((c, i) => (
            <rect key={c.key} className="hit" x={left + i * step} y={top} width={step} height={plotH} tabIndex={0}
              aria-label={`${c.tip}: ${rupees(c.paise)}`}
              onPointerEnter={(e) => e.pointerType === 'mouse' && setActive(i)}
              onPointerLeave={(e) => e.pointerType === 'mouse' && setActive(null)}
              onClick={() => setActive(i)} onFocus={() => setActive(i)} onBlur={() => setActive(null)} />
          ))}
        </svg>
      )}
      {on !== null && (
        <div className="tip" style={{ left: Math.min(Math.max(cx(on), 64), width - 64), top: y(cols[on].paise) }}>
          <strong className="money">{rupees(cols[on].paise)}</strong>
          <span>{cols[on].tip}</span>
        </div>
      )}
    </div>
  )
}

export interface HRow { key: string; label: ReactNode; sub?: string; paise: number }

/** Horizontal bars for a ranked list (categories, accounts): every row labelled; tap opens its entries. */
export function HBars({ rows, onOpen, name }: { rows: HRow[]; onOpen?: (key: string) => void; name: string }) {
  const max = Math.max(1, ...rows.map((r) => r.paise))
  return (
    <ul className="hbars" aria-label={name}>
      {rows.map((r) => (
        <li key={r.key}>
          <button className="hbar" onClick={() => onOpen?.(r.key)} disabled={!onOpen}>
            <span className="hbar-label">{r.label}{r.sub && <span className="hbar-sub">{r.sub}</span>}</span>
            <span className="hbar-track"><span className="hbar-fill" style={{ width: `${Math.max(1.5, (r.paise / max) * 100)}%` }} /></span>
            <span className="hbar-value money">{rupees(r.paise)}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

export function DataTable({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead><tr>{head.map((h, i) => <th key={i} scope="col">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  )
}

export interface StepPoint { key: string; date: string; value: number; tip: string }

/** A running balance over time: a step line from the first change to today, a dot on every change, the zero
 * line marked (above it they owe you, below it you owe them). One series: one hue, no legend; the last value is
 * labelled; every dot can be hovered, focused or tapped for what changed. */
export function StepLine({ points, today, name, tick, height = 150 }: {
  points: StepPoint[]; today: string; name: string; tick: (date: string) => string; height?: number
}) {
  const [box, width] = useWidth<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  useEffect(() => setActive(null), [points.length])
  if (!points.length) return null
  const top = 16, bottom = 22, left = 44, right = 12
  const plotW = Math.max(0, width - left - right)
  const plotH = height - top - bottom
  const day = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86_400_000
  const d0 = day(points[0].date), d1 = Math.max(day(today), d0 + 1)
  const x = (d: string) => left + ((day(d) - d0) / (d1 - d0)) * plotW
  const hiV = Math.max(0, ...points.map((p) => p.value)), loV = Math.min(0, ...points.map((p) => p.value))
  const up = hiV > 0 ? niceMax(hiV) : 0, down = loV < 0 ? niceMax(-loV) : 0
  const span = up + down || 100
  const y = (v: number) => top + ((up - v) / span) * plotH
  let path = `M${x(points[0].date)},${y(0)}`
  for (const p of points) path += `H${x(p.date)}V${y(p.value)}`
  path += `H${left + plotW}`
  const last = points[points.length - 1]
  const on = active !== null && active < points.length ? active : null
  const hitX = (i: number) => (i === 0 ? left : (x(points[i - 1].date) + x(points[i].date)) / 2)

  return (
    <div className="chart" ref={box}>
      {width > 0 && (
        <svg width={width} height={height} role="group" aria-label={name}>
          {[up, 0, -down].filter((v, i, all) => all.indexOf(v) === i).map((v) => (
            <g key={v}>
              <line className={v === 0 ? 'zero' : 'grid'} x1={left} x2={left + plotW} y1={y(v)} y2={y(v)} />
              <text className="axis-label" x={left - 6} y={y(v) + 4} textAnchor="end">{v === 0 ? '0' : (v < 0 ? '−' : '') + rupeesShort(Math.abs(v))}</text>
            </g>
          ))}
          <path className="step" d={path} />
          {points.map((p, i) => (
            <circle key={p.key} className={`dot ${on === i ? 'on' : ''}`} cx={x(p.date)} cy={y(p.value)} r={on === i ? 5 : 4} />
          ))}
          {on === null && (
            <text className="value-label" x={Math.min(x(last.date) + 8, left + plotW)} y={y(last.value) + (last.value < 0 ? 16 : -8)}
              textAnchor={x(last.date) + 60 > left + plotW ? 'end' : 'start'}>
              {(last.value < 0 ? '−' : '') + rupeesShort(Math.abs(last.value))}
            </text>
          )}
          <text className="axis-label" x={left} y={height - 6} textAnchor="start">{tick(points[0].date)}</text>
          <text className="axis-label" x={left + plotW} y={height - 6} textAnchor="end">{tick(today)}</text>
          {points.map((p, i) => (
            <rect key={p.key} className="hit" x={hitX(i)} y={top} height={plotH} tabIndex={0}
              width={Math.max(8, (i + 1 < points.length ? hitX(i + 1) : left + plotW) - hitX(i))}
              aria-label={`${p.tip}: ${rupees(p.value)}`}
              onPointerEnter={(e) => e.pointerType === 'mouse' && setActive(i)}
              onPointerLeave={(e) => e.pointerType === 'mouse' && setActive(null)}
              onClick={() => setActive(i)} onFocus={() => setActive(i)} onBlur={() => setActive(null)} />
          ))}
        </svg>
      )}
      {on !== null && (
        <div className="tip" style={{ left: Math.min(Math.max(x(points[on].date), 64), width - 64), top: y(points[on].value) }}>
          <strong className="money">{(points[on].value < 0 ? '−' : '') + rupees(Math.abs(points[on].value))}</strong>
          <span>{points[on].tip}</span>
        </div>
      )}
    </div>
  )
}
