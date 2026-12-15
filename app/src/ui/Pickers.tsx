import type { Card } from '../data/books'
import { accountName, moneyAccounts } from '../lib/accounts'
import { CATEGORIES } from '../lib/categories'
import { useApp, useT } from '../store'
import { Sheet } from './kit'

export function CategoryPicker({ open, income, value, onPick, onClose }: {
  open: boolean; income: boolean; value: string | null; onPick: (id: string) => void; onClose: () => void
}) {
  const t = useT()
  const lang = useApp((s) => s.lang)
  return (
    <Sheet open={open} onClose={onClose} title={t('pickCategory')}>
      <div className="cat-grid">
        {CATEGORIES.filter((c) => c.income === income).map((c) => (
          <button key={c.id} className={`cat ${c.id === value ? 'on' : ''}`} onClick={() => { onPick(c.id); onClose() }}>
            <span className="cat-icon" aria-hidden="true">{c.icon}</span>
            <span>{c[lang]}</span>
          </button>
        ))}
      </div>
    </Sheet>
  )
}

export function AccountPicker({ open, cards, value, allowCards, onPick, onClose, title }: {
  open: boolean; cards: Card[]; value: string | null; allowCards: boolean; onPick: (acc: string) => void; onClose: () => void; title: string
}) {
  const lang = useApp((s) => s.lang)
  const options = moneyAccounts(allowCards ? cards : []).concat(allowCards && !cards.length ? ['card'] : [])
  return (
    <Sheet open={open} onClose={onClose} title={title}>
      <div className="list">
        {options.map((a) => (
          <button key={a} className={`list-row ${a === value ? 'on' : ''}`} onClick={() => { onPick(a); onClose() }}>
            <span>{a === 'bank' ? '🏦' : a === 'cash' ? '💵' : '💳'}</span>
            <span className="grow">{accountName(a, cards, lang)}</span>
            {a === value && <span aria-hidden="true">✓</span>}
          </button>
        ))}
      </div>
    </Sheet>
  )
}
