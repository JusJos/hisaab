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
