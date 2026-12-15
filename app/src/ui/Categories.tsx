/* Your categories: make your own (Cigarettes), put them under others (Food › Zomato, Swiggy), give them words
 * (sutta, zomato), rename or hide the built-in ones. The picker shows them in two levels and can make a new one on
 * the spot; Me › Categories edits them all. */
import { Fragment, useCallback, useEffect, useState } from 'react'
import { categoryBook, categoryIncome, deleteCategory, firstWords, saveCategory, wordsFrom, type Choice } from '../lib/categories'
import { getBooks, useApp, useLive, useT } from '../store'
import { Icon, Sheet } from './kit'

function useCats() {
  return useLive(async (b) => b.cats) ?? categoryBook()
}

function NewCategory({ income, parent, onSaved, onCancel }: {
  income: boolean; parent: string | null; onSaved: (id: string) => void; onCancel: () => void
}) {
  const t = useT()
  const [name, setName] = useState('')
  const [icon, setIcon] = useState('')
  async function save() {
    if (!name.trim()) return
    onSaved(await saveCategory(getBooks(), null, {
      kind: income ? 'income' : 'expense', builtin: null, name, icon, parent, words: firstWords(name), hidden: false,
    }))
  }
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <div className="two-col name-icon">
        <label className="field"><span>{t('categoryName')}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder={income ? 'Freelance' : 'Cigarettes'} autoFocus /></label>
        <label className="field"><span>{t('categoryIconLabel')}</span>
          <input value={icon} onChange={(e) => setIcon(e.target.value)} maxLength={16} placeholder={income ? '💻' : '🚬'} /></label>
      </div>
      <div className="row-between">
        <button type="button" className="link" onClick={onCancel}>{t('cancel')}</button>
        <button className="primary" disabled={!name.trim()}>{t('save')}</button>
      </div>
    </form>
  )
}

/** Pick a category: top categories first; one with categories under it opens to show them. */
export function CategoryPicker({ open, income, value, onPick, onClose }: {
  open: boolean; income: boolean; value: string | null; onPick: (id: string) => void; onClose: () => void
}) {
  const t = useT()
  const lang = useApp((s) => s.lang)
  const cats = useCats()
  const [group, setGroup] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  useEffect(() => {
    if (!open) return
    const top = value ? cats.top(value) : null
    setGroup(top && top !== value ? top : null) // opened on a sub-category: show its group
    setAdding(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const pick = (id: string) => {
    onPick(id)
    onClose()
  }
  const groupName = group ? cats.label(group, lang) : ''
  const list: Choice[] = group
    ? [{ id: group, name: groupName, icon: cats.icon(group), income, builtin: false, hidden: false }, ...cats.under(group, lang)]
    : cats.tops(income, lang)
  const on = (id: string) => id === value || (!group && !!value && cats.top(value) === id)

  return (
    <Sheet open={open} onClose={onClose} title={group ? `${cats.icon(group)} ${groupName}` : t('pickCategory')}>
      {group && !adding && <button className="link small back-link" onClick={() => setGroup(null)}>‹ {t('back')}</button>}
      {adding ? (
        <NewCategory income={income} parent={group} onSaved={pick} onCancel={() => setAdding(false)} />
      ) : (
        <div className="cat-grid">
          {list.map((c) => {
            const subs = group ? 0 : cats.under(c.id, lang).length
            return (
              <button key={c.id} className={`cat ${on(c.id) ? 'on' : ''}`} onClick={() => (subs ? setGroup(c.id) : pick(c.id))}
                aria-label={subs ? `${c.name}, ${subs} ›` : undefined}>
                <span className="cat-icon" aria-hidden="true">{c.icon}</span>
                <span>{c.name}</span>
                {subs > 0 && <span className="cat-more" aria-hidden="true">{subs} ›</span>}
              </button>
            )
          })}
          <button className="cat cat-new" onClick={() => setAdding(true)}>
            <span className="cat-icon" aria-hidden="true">＋</span>
            <span>{group ? t('newIn', { name: groupName }) : t('newCategory')}</span>
          </button>
        </div>
      )}
    </Sheet>
  )
}

/** One category, built-in or yours: name, icon, where it sits, its words, hidden. */
function Editor({ id, income: tab, parent: startParent, onDone }: { id: string | null; income: boolean; parent: string | null; onDone: () => void }) {
  const income = id ? categoryIncome(id) ?? tab : tab
  const t = useT()
  const lang = useApp((s) => s.lang)
  const cats = useCats()
  const builtin = id && !id.includes(':') ? id : null
  const row = id ? cats.row(id) : undefined
  const [name, setName] = useState(row?.name ?? '')
  const [icon, setIcon] = useState(row?.icon ?? '')
  const [parent, setParent] = useState<string | null>(row ? row.parent : startParent)
  const [words, setWords] = useState((row?.words ?? []).join(', '))
  const [hidden, setHidden] = useState(row?.hidden ?? false)
  const subs = id ? cats.under(id, lang, true) : []
  const canMove = !builtin && subs.length === 0
  const parents = cats.tops(income, lang, true).filter((c) => c.id !== id)
  const canHide = builtin !== 'other' && builtin !== 'income_other'

  async function save() {
    if (!builtin && !name.trim()) return
    const kind = income ? 'income' : 'expense'
    await saveCategory(getBooks(), row?.id ?? null, {
      kind, builtin, name, icon, parent: canMove ? parent : row?.parent ?? null, words: wordsFrom(words), hidden: canHide && hidden,
    })
    onDone()
  }

  async function remove() {
    if (!row || builtin) return
    const label = cats.label(id, lang)
    if (!confirm(subs.length ? t('deleteCategoryAll', { name: label, n: subs.length }) : t('deleteCategory', { name: label }))) return
    await deleteCategory(getBooks(), row)
    onDone()
  }

  return (
    <div className="form">
      {builtin && <p className="muted small">{t('builtIn')}</p>}
      <div className="two-col name-icon">
        <label className="field"><span>{t('categoryName')}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40}
            placeholder={builtin ? cats.label(builtin, lang) : income ? 'Freelance' : 'Cigarettes'} /></label>
        <label className="field"><span>{t('categoryIconLabel')}</span>
          <input value={icon} onChange={(e) => setIcon(e.target.value)} maxLength={16} placeholder={builtin ? cats.icon(builtin) : '🚬'} /></label>
      </div>
      {canMove && (
        <label className="field"><span>{t('under')}</span>
          <select value={parent ?? ''} onChange={(e) => setParent(e.target.value || null)}>
            <option value="">{t('mainCategory')}</option>
            {parents.map((c) => <option key={c.id} value={c.id}>{c.icon} {c.name}</option>)}
          </select>
        </label>
      )}
      <label className="field"><span>{t('categoryWords')}</span>
        <input value={words} onChange={(e) => setWords(e.target.value)} placeholder={income ? 'upwork, freelance' : 'sutta, cigarette'} />
        <span className="muted small">{t('categoryWordsHint')}</span>
      </label>
      {canHide && (
        <label className="check"><input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} /> {t('hideCategory')}</label>
      )}
      <div className="row-between">
        {row && !builtin ? <button className="danger-link" onClick={remove}>{t('delete')}</button> : <span />}
        <button className="primary" onClick={save} disabled={!builtin && !name.trim()}>{t('save')}</button>
      </div>
    </div>
  )
}

/** Me › Categories: one row on the page, the full list in a sheet. */
export function Categories() {
  const t = useT()
  const lang = useApp((s) => s.lang)
  const cats = useCats()
  const [open, setOpen] = useState(false)
  const [income, setIncome] = useState(false)
  const [editing, setEditing] = useState<{ id: string | null; parent: string | null } | null>(null)
  const close = useCallback(() => {
    setOpen(false)
    setEditing(null)
  }, [])
  const done = useCallback(() => setEditing(null), [])

  const own = cats.rows.filter((r) => !r.deleted && !r.builtin).length
  const hiddenCount = cats.rows.filter((r) => !r.deleted && r.hidden).length
  const summary = [lang === 'hi' ? `${own} आपकी` : `${own} of your own`, hiddenCount ? `${hiddenCount} ${t('hidden').toLowerCase()}` : '']
    .filter(Boolean).join(' · ')

  const row = (c: Choice, sub: boolean) => (
    <button key={c.id} className={`entry ${sub ? 'sub' : ''} ${c.hidden ? 'dim' : ''}`} onClick={() => setEditing({ id: c.id, parent: null })}>
      <span className="entry-icon" aria-hidden="true">{c.icon}</span>
      <span className="entry-text"><span className="entry-title">{c.name}</span>
        <span className="entry-sub">{[c.hidden ? t('hidden') : '', (c.row?.words ?? []).join(', ')].filter(Boolean).join(' · ')}</span></span>
      <Icon name="chevron" size={18} />
    </button>
  )

  const title = editing ? (editing.id ? `${cats.icon(editing.id)} ${cats.label(editing.id, lang)}` : t('newCategory')) : t('categories')
  return (
    <section>
      <h2 className="section-head"><span>{t('categories')}</span></h2>
      <div className="card-list">
        <button className="entry" onClick={() => setOpen(true)}>
          <span className="entry-icon" aria-hidden="true">🗂️</span>
          <span className="entry-text"><span className="entry-title">{t('categories')}</span><span className="entry-sub">{summary}</span></span>
          <Icon name="chevron" size={18} />
        </button>
      </div>
      <Sheet open={open} onClose={close} title={title}>
        {editing ? (
          <>
            <button className="link small back-link" onClick={done}>‹ {t('back')}</button>
            <Editor key={editing.id ?? 'new'} id={editing.id} income={income} parent={editing.parent} onDone={done} />
          </>
        ) : (
          <div className="form">
            <p className="muted small">{t('categoriesHint')}</p>
            <div className="row-between">
              <div className="seg">
                <button className={!income ? 'on' : ''} onClick={() => setIncome(false)}>{t('spendTab')}</button>
                <button className={income ? 'on' : ''} onClick={() => setIncome(true)}>{t('incomeTab')}</button>
              </div>
              <button className="link small" onClick={() => setEditing({ id: null, parent: null })}><Icon name="plus" size={16} /> {t('newCategory')}</button>
            </div>
            <div className="card-list">
              {cats.tops(income, lang, true).map((c) => (
                <Fragment key={c.id}>
                  {row(c, false)}
                  {cats.under(c.id, lang, true).map((s) => row(s, true))}
                </Fragment>
              ))}
            </div>
          </div>
        )}
      </Sheet>
    </section>
  )
}
