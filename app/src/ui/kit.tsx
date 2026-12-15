/* Small building blocks: icons, bottom sheet, chips, money text, a copy row. */
import { useEffect, useRef, type ReactNode } from 'react'
import { rupees } from '../lib/money'
import { toast, useApp } from '../store'

const paths: Record<string, string> = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
  calendar: 'M7 3v3M17 3v3M4 8h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  mic: 'M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  send: 'M5 12h14M13 6l6 6-6 6',
  x: 'M6 6l12 12M18 6 6 18',
  check: 'M5 12.5 10 17l9-10',
  chevron: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
  plus: 'M12 5v14M5 12h14',
  stop: 'M7 7h10v10H7z',
  cloud: 'M7 18h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6 11a3.5 3.5 0 0 0 1 7z',
  ask: 'M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5v.01M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z',
}

/** Fold's mark: the price tag from the first Fold, now with ₹ on it. The same drawing as public/icon.svg. */
export function FoldMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" aria-hidden="true" className="foldmark">
      <rect width="512" height="512" rx="112" fill="#1e3d2f" />
      <path d="M276 88 312 32" stroke="#f5f1ea" strokeWidth="8" strokeLinecap="round" />
      <path d="M204 88h103l77 76v184l-78 76H128V164z" fill="#f5f1ea" />
      <path d="M306 424v-76h78z" fill="#d6cab2" />
      <circle cx="256" cy="141" r="22" fill="#1e3d2f" />
      <text x="256" y="352" textAnchor="middle" fontSize="150" fontWeight="700" fill="#1e3d2f"
        fontFamily="'Segoe UI', 'Helvetica Neue', Arial, sans-serif">₹</text>
    </svg>
  )
}

export function Icon({ name, size = 22 }: { name: keyof typeof paths | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  )
}

export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title?: string; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const prev = document.activeElement as HTMLElement | null
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    const first = panel.current?.querySelector<HTMLElement>('input, button, select, textarea')
    first?.focus({ preventScroll: true })
    return () => {
      document.removeEventListener('keydown', onKey)
      prev?.focus?.({ preventScroll: true })
    }
  }, [open, onClose])
  if (!open) return null
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} ref={panel} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" aria-hidden="true" />
        {title && (
          <div className="sheet-head">
            <h2>{title}</h2>
            <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
          </div>
        )}
        {children}
      </div>
    </div>
  )
}

export function Money({ paise, sign, className }: { paise: number; sign?: boolean; className?: string }) {
  return <span className={`money ${className ?? ''}`}>{rupees(paise, { sign })}</span>
}

export function Chip({ children, onClick, tone, label }: { children: ReactNode; onClick?: () => void; tone?: 'missing' | 'warn' | 'plain'; label?: string }) {
  return (
    <button type="button" className={`chip ${tone ?? ''}`} onClick={onClick} aria-label={label}>
      {children}
    </button>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>
}

/** A secret shown once (a Siri key, a recovery code) with a Copy button. */
export function Copy({ text, label }: { text: string; label: string }) {
  const lang = useApp((s) => s.lang)
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      toast(lang === 'hi' ? 'कॉपी हो गया' : 'Copied')
    } catch {
      toast(lang === 'hi' ? 'कॉपी नहीं हुआ: दबाकर रखें और कॉपी करें' : 'Couldn’t copy: press and hold to copy')
    }
  }
  return (
    <div className="copy-row">
      <code className="keybox" aria-label={label}>{text}</code>
      <button className="link small" onClick={copy}>{lang === 'hi' ? 'कॉपी' : 'Copy'}</button>
    </div>
  )
}
