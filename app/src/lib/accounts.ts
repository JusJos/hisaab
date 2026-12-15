import type { Card } from '../data/books'
import { translate, type Lang } from './i18n'

/** 'bank', 'asset:bank', 'card:<id>', 'liability:card:<id>', 'asset:receivable:rohan'... → a name people read. */
export function accountName(acc: string | null | undefined, cards: Card[], lang: Lang): string {
  if (!acc) return ''
  const a = acc.replace(/^(asset|liability):/, '')
  if (a === 'bank' || a.startsWith('bank:')) return translate(lang, 'bank')
  if (a === 'cash') return translate(lang, 'cash')
  if (a === 'card') return translate(lang, 'card')
  if (a.startsWith('card:')) return cards.find((c) => c.id === a.slice(5))?.name ?? translate(lang, 'card')
  if (a.startsWith('receivable:') || a.startsWith('payable:')) {
    const name = a.slice(a.indexOf(':') + 1)
    return name.replace(/\b\w/g, (c) => c.toUpperCase())
  }
  return a
}

export function moneyAccounts(cards: Card[]): string[] {
  return ['bank', 'cash', ...cards.map((c) => `card:${c.id}`)]
}
