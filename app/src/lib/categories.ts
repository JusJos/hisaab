/* The categories (the same ids as the C++ core and the server). */

export interface Category { id: string; en: string; hi: string; icon: string; income: boolean }

export const CATEGORIES: Category[] = [
  { id: 'food', en: 'Food', hi: 'खाना', icon: '🍽️', income: false },
  { id: 'groceries', en: 'Groceries', hi: 'राशन', icon: '🛒', income: false },
  { id: 'travel', en: 'Travel', hi: 'सफ़र', icon: '🚕', income: false },
  { id: 'fuel', en: 'Fuel', hi: 'पेट्रोल', icon: '⛽', income: false },
  { id: 'shopping', en: 'Shopping', hi: 'ख़रीदारी', icon: '🛍️', income: false },
  { id: 'bills', en: 'Bills', hi: 'बिल', icon: '💡', income: false },
  { id: 'rent', en: 'Rent', hi: 'किराया', icon: '🏠', income: false },
  { id: 'health', en: 'Health', hi: 'सेहत', icon: '💊', income: false },
  { id: 'entertainment', en: 'Fun', hi: 'मनोरंजन', icon: '🎬', income: false },
  { id: 'education', en: 'Education', hi: 'पढ़ाई', icon: '📚', income: false },
  { id: 'personal_care', en: 'Personal care', hi: 'देखभाल', icon: '💇', income: false },
  { id: 'gifts', en: 'Gifts', hi: 'तोहफ़े', icon: '🎁', income: false },
  { id: 'emi', en: 'EMI', hi: 'EMI', icon: '🏦', income: false },
  { id: 'insurance', en: 'Insurance', hi: 'बीमा', icon: '🛡️', income: false },
  { id: 'investment', en: 'Investment', hi: 'निवेश', icon: '📈', income: false },
  { id: 'other', en: 'Other', hi: 'अन्य', icon: '•', income: false },
  { id: 'salary', en: 'Salary', hi: 'तनख़्वाह', icon: '💼', income: true },
  { id: 'refund', en: 'Refund', hi: 'रिफ़ंड', icon: '↩️', income: true },
  { id: 'cashback', en: 'Cashback', hi: 'कैशबैक', icon: '🎉', income: true },
  { id: 'interest', en: 'Interest', hi: 'ब्याज', icon: '💰', income: true },
  { id: 'income_other', en: 'Other income', hi: 'अन्य आमदनी', icon: '➕', income: true },
]

export const BY_ID = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]))

export function categoryLabel(id: string | null | undefined, lang: 'en' | 'hi'): string {
  if (!id) return ''
  return BY_ID[id]?.[lang] ?? id
}

export function categoryIcon(id: string | null | undefined): string {
  return (id && BY_ID[id]?.icon) || '•'
}
