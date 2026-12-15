import type { Card } from '../data/books'
import { accountName, moneyAccounts } from '../lib/accounts'
import { useApp } from '../store'
import { Sheet } from './kit'

export { CategoryPicker } from './Categories'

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
