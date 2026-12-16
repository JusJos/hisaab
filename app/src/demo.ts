/* The portfolio demo (a build with VITE_DEMO=1): the real app, with made-up books kept in memory and no server.
 * Every visit starts from the same sample, typed through the same parser the app uses. */
import type { Me } from './api'
import type { Books } from './data/books'
import { saveCategory } from './lib/categories'
import { addDays, today } from './lib/dates'
import { entryValues, missing, planValues, toDraft } from './lib/drafts'

export const DEMO = import.meta.env.VITE_DEMO === '1'
/** Where the real app runs; the demo links to it. */
export const APP_URL = 'https://fold.jusjos.com'

export const DEMO_ME: Me = {
  id: 'd0000000-0000-4000-8000-000000000001', phone: null, name: 'Asha', passkeys: 0, has_recovery_code: false,
  lang: 'en', device_id: 'd0000000-0000-4000-8000-000000000002', devices: [],
}

/** [days ago, what was typed]. Names and the card are made up. */
export const SAMPLE: [number, string][] = [
  [58, 'salary 50k aayi'], [57, 'rent 15000 diya'], [55, 'nimbus card se groceries 1800'], [52, 'zomato 420'],
  [49, 'petrol 500'], [46, 'netflix 199'], [44, 'swiggy 380'], [41, 'electricity bill 1650'], [38, 'chai 20 samosa 30'],
  [34, 'Rohan ko 4000 udhaar diye'], [30, 'rent 15000 diya'], [27, 'zomato 560'],
  [25, 'gym 1200 nimbus card se'], [22, 'rapido 140'], [20, 'Meher se 1500 udhaar liye'], [18, 'swiggy 310'],
  [15, 'medicines 640'], [12, 'nimbus card se shoes 2499'], [10, 'zomato 290'], [8, 'cigarettes 340'],
  [6, 'Rohan ne 1500 wapas kiye'], [4, 'petrol 600 aur chai 40'], [2, 'swiggy 450'], [1, 'auto 90'], [0, 'chai 20'],
  [0, 'Rohan se 2500 lene hain 20 ko'],
]

/** Returns the sentences that were not saved (none, unless the parser changed). */
export async function seedDemo(books: Books): Promise<string[]> {
  const skipped: string[] = []
  await books.start(DEMO_ME.id, DEMO_ME.device_id)
  await books.create('cards', { name: 'Nimbus Card', aliases: ['nimbus'], bill_day: 5, due_day: 25, limit_paise: 10000000 })
  // your own categories: Zomato and Swiggy under Food, and one of your own at the top
  for (const [name, icon, words] of [['Zomato', '🍕', ['zomato']], ['Swiggy', '🛵', ['swiggy']]] as const) {
    await saveCategory(books, null, { kind: 'expense', builtin: null, name, icon, parent: 'food', words: [...words], hidden: false })
  }
  await saveCategory(books, null, { kind: 'expense', builtin: null, name: 'Cigarettes', icon: '🚬', parent: null, words: ['cigarettes', 'cigarette'], hidden: false })
  const now = today()
  // this month's salary came on the 1st, so this month has money in as well as out
  for (const [ago, text] of [...SAMPLE, [Number(now.slice(8, 10)) - 1, 'salary 50k aayi'] as const]) {
    const ctx = await books.parseContext()
    for (const p of books.core.parse(text, { ...ctx, today: addDays(now, -ago) })) {
      const d = toDraft(p, text)
      if (missing(d).length || (d.mode !== 'entry' && d.mode !== 'plan')) {
        skipped.push(text)
        continue
      }
      if (d.mode === 'entry') await books.create('entries', entryValues(d))
      else if (d.mode === 'plan') await books.create('plans', planValues(d))
    }
  }
  return skipped
}
