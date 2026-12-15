/* Big amounts. <Amount> sets ₹ small and the number large, in the display serif. With dust, the number forms out
 * of a few hundred dots that fly in and settle into the digits (the way nitehawk.co draws its hawk), then the real
 * text takes over: a canvas for about a second, then plain text, so it stays light, copyable and readable by
 * screen readers. Answers re-render as you type, so the dust waits until the number has stopped changing.
 * Off when the phone asks for less motion. */
import { useLayoutEffect, useRef, useState } from 'react'
import { rupees } from '../lib/money'

const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
const SETTLE_MS = 180   // the number must stay the same this long before it animates
const FLY_S = 0.7       // each dot's flight
const MAX_DOTS = 900

type Phase = 'wait' | 'fly' | 'swap' | 'done'

export function Dust({ text, className = '' }: { text: string; className?: string }) {
  const box = useRef<HTMLSpanElement>(null)
  const cv = useRef<HTMLCanvasElement>(null)
  const [phase, setPhase] = useState<Phase>(() => (still() ? 'done' : 'wait'))

  useLayoutEffect(() => {
    if (still()) return setPhase('done')
    setPhase('wait')
    let raf = 0
    let dead = false
    const timer = setTimeout(async () => {
      await document.fonts?.ready
      const el = box.current
      if (dead || !el) return
      const w = Math.ceil(el.offsetWidth)
      const h = Math.ceil(el.offsetHeight)
      const s = getComputedStyle(el)
      const off = document.createElement('canvas')
      off.width = w
      off.height = h
      const o = off.getContext('2d', { willReadFrequently: true })
      if (!o || !w || !h) return setPhase('done')
      // where the ink is: draw the text once, off screen, and read its pixels
      o.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`
      if ('letterSpacing' in o) (o as unknown as { letterSpacing: string }).letterSpacing = s.letterSpacing === 'normal' ? '0px' : s.letterSpacing
      const m = o.measureText(text)
      const asc = m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent
      const desc = m.fontBoundingBoxDescent ?? m.actualBoundingBoxDescent
      o.fillText(text, 0, (h - (asc + desc)) / 2 + asc)
      const px = o.getImageData(0, 0, w, h).data
      let gap = 2
      let pts: number[] = []
      for (;;) {
        pts = []
        for (let y = 0; y < h; y += gap) for (let x = 0; x < w; x += gap) if (px[(y * w + x) * 4 + 3] > 140) pts.push(x, y)
        if (pts.length / 2 <= MAX_DOTS || gap >= 6) break
        gap++
      }
      setPhase('fly')
      // the canvas mounts with the 'fly' phase: draw on the next frame
      raf = requestAnimationFrame(() => {
        const canvas = cv.current
        const c = canvas?.getContext('2d')
        if (dead || !canvas || !c) return setPhase('done')
        const pad = 48
        const dpr = Math.min(2, window.devicePixelRatio || 1)
        const W = w + pad * 2
        const H = h + pad * 2
        canvas.width = W * dpr
        canvas.height = H * dpr
        canvas.style.width = `${W}px`
        canvas.style.height = `${H}px`
        c.scale(dpr, dpr)
        c.fillStyle = s.color
        const n = pts.length / 2
        const P = new Float32Array(n * 5)  // start x, start y, target x, target y, delay
        for (let i = 0; i < n; i++) {
          const tx = pts[i * 2] + pad
          const ty = pts[i * 2 + 1] + pad
          const a = Math.random() * Math.PI * 2
          const r = 16 + Math.random() * 64
          P[i * 5] = tx + Math.cos(a) * r * 1.5 + 22   // drifting in from the right, like dust in the wind
          P[i * 5 + 1] = ty + Math.sin(a) * r * 0.6
          P[i * 5 + 2] = tx
          P[i * 5 + 3] = ty
          P[i * 5 + 4] = Math.random() * 0.22 + (pts[i * 2] / w) * 0.18
        }
        const dot = Math.max(1.3, gap * 0.85)
        const t0 = performance.now()
        let swapped = false
        const frame = (now: number) => {
          if (dead) return
          const t = (now - t0) / 1000
          c.clearRect(0, 0, W, H)
          for (let i = 0; i < n; i++) {
            let p = (t - P[i * 5 + 4]) / FLY_S
            p = p < 0 ? 0 : p > 1 ? 1 : p
            const e = 1 - (1 - p) ** 3
            c.globalAlpha = 0.12 + 0.88 * e
            c.fillRect(P[i * 5] + (P[i * 5 + 2] - P[i * 5]) * e, P[i * 5 + 1] + (P[i * 5 + 3] - P[i * 5 + 1]) * e, dot, dot)
          }
          if (!swapped && t > 0.78) {
            swapped = true
            setPhase('swap')
          }
          if (t < 1.25) raf = requestAnimationFrame(frame)
          else setPhase('done')
        }
        raf = requestAnimationFrame(frame)
      })
    }, SETTLE_MS)
    return () => {
      dead = true
      clearTimeout(timer)
      cancelAnimationFrame(raf)
    }
  }, [text])

  return (
    <span className={`dust ${className}`} data-phase={phase}>
      <span ref={box} className="dust-text">{text}</span>
      {(phase === 'fly' || phase === 'swap') && <canvas ref={cv} className="dust-canvas" aria-hidden="true" />}
    </span>
  )
}

/** ₹ small, the number large. "−₹5,499" keeps its sign in front. */
export function Amount({ paise, dust = false, className = '' }: { paise: number; dust?: boolean; className?: string }) {
  const text = rupees(paise)
  const at = text.indexOf('₹')
  const sign = text.slice(0, at)
  const body = text.slice(at + 1)
  return (
    <span className={`amount ${className}`}>
      {sign && <span className="amount-sign">{sign}</span>}
      <span className="amount-cur">₹</span>
      {dust ? <Dust text={body} /> : <span>{body}</span>}
    </span>
  )
}
