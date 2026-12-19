/* The one input bar: type or say anything. Every key press is parsed on the phone (WebAssembly, microseconds)
 * and shown as a preview: what was read is highlighted in the text, each field is a chip one tap from fixing,
 * missing fields are asked for, and nothing is saved until Add. A question gets an answer instead. */
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { Span } from '../core/hisaab'
import type { Card } from '../data/books'
import { InvalidEntry } from '../data/books'
import { accountName } from '../lib/accounts'
import { categoryIcon, categoryLabel, releaseWords } from '../lib/categories'
import { dayLabel, today } from '../lib/dates'
import { entryValues, missing, planValues, toDraft, withKind, type Draft, type EntryDraft, type EntryKind, type PlanDraft } from '../lib/drafts'
import type { Key } from '../lib/i18n'
import { parseRupees, rupees, rupeesInput } from '../lib/money'
import { canListen, listen, type Listening, type Trouble } from '../lib/speech'
import { suggester } from '../lib/suggest'
import { getBooks, toast, useApp, useLive, useT } from '../store'
import { Answer } from './Answer'
import { Chip, Icon } from './kit'
import { AccountPicker, CategoryPicker } from './Pickers'

function Highlight({ text, spans }: { text: string; spans: Span[] }) {
  const parts: ReactNode[] = []
  let at = 0
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    if (s.start < at) continue
    if (s.start > at) parts.push(text.slice(at, s.start))
    parts.push(<mark key={s.start} className={`hl-${s.role}`}>{text.slice(s.start, s.end)}</mark>)
    at = s.end
  }
  parts.push(text.slice(at))
  return <>{parts}</>
}

type Picking = { index: number; what: 'category' | 'account' } | null

export function Composer() {
  const t = useT()
  const lang = useApp((s) => s.lang)
  const ctx = useLive((b) => b.parseContext())
  const cards = useLive((b) => b.cards()) ?? []
  const [text, setText] = useState('')
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [spans, setSpans] = useState<Span[]>([])
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [picking, setPicking] = useState<Picking>(null)
  const [repeat, setRepeat] = useState<Record<number, boolean>>({})
  const [shake, setShake] = useState(false)
  const [listening, setListening] = useState<Listening | null>(null)
  const [focused, setFocused] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  // suggestions learned from what you typed before (newest 500 entries is plenty)
  const past = useLive((b) => b.entries({ limit: 500 }))
  const suggest = useMemo(() => suggester(past ?? []), [past])
  const mirror = useRef<HTMLDivElement>(null)

  function read(value: string) {
    setText(value)
    setPicked(new Set())
    setRepeat({})
    if (!value.trim() || !ctx) {
      setDrafts([])
      setSpans([])
      return
    }
    const parsed = getBooks().core.parse(value, { ...ctx, today: today() })
    const cats = getBooks().cats
    setDrafts(parsed.map((p) => toDraft(p, value)).map((d) =>  // you hid that category: you pick instead
      (d.mode === 'entry' || d.mode === 'plan') && d.category && cats.hidden(d.category) ? { ...d, category: null } : d))
    setSpans(parsed.flatMap((p) => p.spans))
  }

  // the context (cards, people, words) arrived or changed: read the text again
  useEffect(() => {
    if (text) read(text)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx])

  const update = (i: number, d: Draft) => setDrafts((all) => all.map((x, j) => (j === i ? d : x)))
  const saveable = drafts.filter((d) => d.mode === 'entry' || d.mode === 'plan') as (EntryDraft | PlanDraft)[]
  const question = drafts.find((d) => d.mode === 'question')
  const blocked = saveable.some((d) => missing(d).length > 0)

  async function add(e?: FormEvent) {
    e?.preventDefault()
    if (!saveable.length) return
    if (blocked) {
      setShake(true)
      setTimeout(() => setShake(false), 400)
      return
    }
    const books = getBooks()
    const created: ['entries' | 'plans', string][] = []
    try {
      for (const [i, d] of drafts.entries()) {
        if (d.mode === 'entry') created.push(['entries', await books.create('entries', entryValues(d))])
        else if (d.mode === 'plan') created.push(['plans', await books.create('plans', planValues(d, repeat[i] ? 'monthly' : 'none'))])
        if (d.mode === 'entry' && picked.has(i) && d.category) await teach(d.note, d.category)
      }
    } catch (err) {
      for (const [entity, id] of created) await books.remove(entity, id)
      toast(err instanceof InvalidEntry ? `${t('error')}: ${err.message}` : t('error'))
      return
    }
    const total = saveable.reduce((s, d) => s + (d.amount_paise ?? 0), 0)
    toast(`${t('added')}${total ? ' ' + rupees(total) : ''}`, {
      label: t('undo'),
      run: () => void Promise.all(created.map(([entity, id]) => books.remove(entity, id))),
    })
    read('')
    input.current?.blur()
  }

  /** You picked a category by hand: remember the words for next time, and say so. */
  async function teach(note: string, category: string) {
    const word = note.trim().toLowerCase()
    if (!word || word.length > 40 || word.split(/\s+/).length > 3) return
    const books = getBooks()
    const existing = (await books.words()).find((w) => w.word === word)
    if (existing) await books.write('words', existing.id, { category })
    else await books.create('words', { word, category, deleted: false })
    await releaseWords(books, [word], category) // no longer one of another category's words
    toast(t('learned', { word, category: categoryLabel(category, lang) }))
  }

  function mic() {
    if (listening) {
      listening.stop()
      return
    }
    input.current?.blur() // the keyboard's own dictation and this one must not both want the microphone
    const say: Record<Trouble, Key> = { denied: 'voiceDenied', 'no-mic': 'voiceNoMic', network: 'voiceNetwork', nothing: 'voiceNothing', busy: 'voiceBusy' }
    const l = listen(lang, (heard) => read(heard), (trouble) => {
      setListening(null)
      if (trouble) toast(t(say[trouble]))
    })
    if (!l) toast(t('voiceDenied'))
    setListening(l)
  }

  const ideas = listening ? [] : focused || text ? suggest(text, 3) : []

  const missingLabel: Record<string, Key> = { amount: 'needsAmount', category: 'needsCategory', person: 'needsPerson', date: 'needsDate' }
  const current = picking ? drafts[picking.index] : null

  return (
    <div className="composer">
      {(saveable.length > 0 || question || (text.trim() && drafts.every((d) => d.mode === 'none'))) && (
        <div className={`preview ${shake ? 'shake' : ''}`} aria-live="polite">
          {drafts.map((d, i) => {
            if (d.mode === 'entry') return <EntryPreview key={i} d={d} cards={cards} lang={lang} t={t} missingLabel={missingLabel}
              onChange={(n) => update(i, n)} onPick={(what) => setPicking({ index: i, what })} />
            if (d.mode === 'plan') return <PlanPreview key={i} d={d} lang={lang} t={t} cards={cards} repeat={!!repeat[i]} missingLabel={missingLabel}
              onRepeat={(v) => setRepeat({ ...repeat, [i]: v })} onChange={(n) => update(i, n)} />
            return null
          })}
          {question && ctx && <Answer text={text} ctx={ctx} />}
          {!saveable.length && !question && <p className="hint">{t('tryLike')}</p>}
          {saveable.length > 0 && (
            <button className="primary wide" onClick={() => add()}>
              {saveable.every((d) => d.mode === 'plan') ? t('addToTimeline') : saveable.length > 1 ? t('addAll') : t('add')}
            </button>
          )}
        </div>
      )}
      {ideas.length > 0 && (
        <div className="suggest" aria-label={t('suggestions')}>
          {ideas.map((s) => (
            <button key={s} type="button" className="suggest-chip"
              onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}
              onClick={() => { read(s); input.current?.focus() }}>{s}</button>
          ))}
        </div>
      )}
      <form className="bar" onSubmit={add}>
        <div className="hl-wrap">
          <div className="hl" ref={mirror} aria-hidden="true"><Highlight text={text} spans={spans} /></div>
          <input ref={input} className="hl-input" value={text} onChange={(e) => read(e.target.value)}
            placeholder={listening ? t('listening') : t('placeholder')}
            onFocus={() => setFocused(true)} onBlur={() => setTimeout(() => setFocused(false), 150)}
            onScroll={(e) => mirror.current && (mirror.current.scrollLeft = e.currentTarget.scrollLeft)}
            enterKeyHint="done" autoComplete="off" autoCorrect="off" spellCheck={false} maxLength={2000} aria-label={t('placeholder')} />
        </div>
        {canListen() && (
          <button type="button" className={`icon-btn mic ${listening ? 'on' : ''}`} onClick={mic} aria-label="Speak" aria-pressed={!!listening}>
            <Icon name={listening ? 'stop' : 'mic'} />
          </button>
        )}
        <button className="icon-btn send" disabled={!saveable.length} aria-label={t('add')}><Icon name="send" /></button>
      </form>
      {current?.mode === 'entry' && (
        <>
          <CategoryPicker open={picking?.what === 'category'} income={current.kind === 'income'} value={current.category}
            onPick={(c) => {
              update(picking!.index, { ...current, category: c, category_source: 'yours' })
              setPicked(new Set(picked).add(picking!.index))
            }} onClose={() => setPicking(null)} />
          <AccountPicker open={picking?.what === 'account'} cards={cards}
            title={['income', 'borrow', 'collect'].includes(current.kind) ? t('receivedIn') : t('account')}
            allowCards={!['income', 'borrow', 'collect'].includes(current.kind)}
            value={['income', 'borrow', 'collect'].includes(current.kind) ? current.to_account : current.from_account}
            onPick={(a) => update(picking!.index, ['income', 'borrow', 'collect'].includes(current.kind) ? { ...current, to_account: a } : { ...current, from_account: a })}
            onClose={() => setPicking(null)} />
        </>
      )}
    </div>
  )
}

interface PreviewProps { lang: 'en' | 'hi'; t: (k: Key, v?: Record<string, string | number>) => string; cards: Card[]; missingLabel: Record<string, Key> }

function AmountChip({ value, ambiguous, onChange, t }: { value: number | null; ambiguous: boolean; onChange: (p: number | null) => void; t: PreviewProps['t'] }) {
  const [editing, setEditing] = useState(false)
  const [raw, setRaw] = useState(rupeesInput(value))
  useEffect(() => setRaw(rupeesInput(value)), [value])
  if (editing || !value) {
    return (
      <span className={`chip amount-edit ${value ? '' : 'missing'}`}>
        ₹<input autoFocus={editing} value={raw} inputMode="decimal" placeholder={t('needsAmount')} size={7}
          onChange={(e) => { setRaw(e.target.value); onChange(parseRupees(e.target.value)) }}
          onBlur={() => setEditing(false)} aria-label={t('amount')} />
      </span>
    )
  }
  return <Chip tone={ambiguous ? 'warn' : undefined} onClick={() => setEditing(true)} label={ambiguous ? t('whichAmount') : t('amount')}>
    <strong className="money">{rupees(value)}</strong>
  </Chip>
}

function DateChip({ value, onChange, label, tone }: { value: string; onChange: (v: string) => void; label: string; tone?: 'missing' }) {
  return (
    <label className={`chip date-chip ${tone ?? ''}`}>
      {label}
      <input type="date" value={value} onChange={(e) => e.target.value && onChange(e.target.value)} />
    </label>
  )
}

function EntryPreview({ d, cards, lang, t, missingLabel, onChange, onPick }: PreviewProps & {
  d: EntryDraft; onChange: (d: EntryDraft) => void; onPick: (what: 'category' | 'account') => void
}) {
  const miss = missing(d)
  const incoming = d.kind === 'income' || d.kind === 'borrow' || d.kind === 'collect'
  const acc = d.kind === 'transfer' ? `${accountName(d.from_account, cards, lang)} → ${accountName(d.to_account, cards, lang)}`
    : accountName(incoming ? d.to_account : d.from_account, cards, lang)
  return (
    <div className="draft">
      <div className="draft-kind">
        <span className={`kind-badge ${incoming ? 'in' : ''}`}>{t(d.kind as Key)}</span>
        {d.alternatives.length > 0 && (
          <span className="alts">
            {[d.alternatives[0] === 'lend' || d.alternatives[0] === 'repay' ? 'expense' : 'income', ...d.alternatives]
              .filter((k) => k !== d.kind).map((k) => (
                <button key={k} className="link small" onClick={() => onChange({ ...withKind(d, k as EntryKind), alternatives: d.alternatives })}>{t(k as Key)}?</button>
              ))}
          </span>
        )}
      </div>
      <div className="chips">
        <AmountChip value={d.amount_paise} ambiguous={d.amount_ambiguous} t={t} onChange={(p) => onChange({ ...d, amount_paise: p, amount_ambiguous: false })} />
        {(d.kind === 'expense' || d.kind === 'income') && (
          <Chip tone={d.category ? (d.category_source === 'spelling' ? 'warn' : undefined) : 'missing'} onClick={() => onPick('category')}>
            {d.category ? <>{categoryIcon(d.category)} {categoryLabel(d.category, lang)}</> : t('needsCategory')}
          </Chip>
        )}
        <DateChip value={d.occurred_on} label={dayLabel(d.occurred_on, lang)} onChange={(v) => onChange({ ...d, occurred_on: v })} />
        {d.kind !== 'transfer' && <Chip onClick={() => onPick('account')}>{acc}</Chip>}
        {d.kind === 'transfer' && <span className="chip plain">{acc}</span>}
        {(d.person || miss.includes('person')) && (
          <span className={`chip person-edit ${d.person ? '' : 'missing'}`}>
            <input value={d.person ?? ''} placeholder={t('needsPerson')} size={Math.max(6, (d.person ?? '').length)} maxLength={60}
              onChange={(e) => onChange({ ...d, person: e.target.value || null })} aria-label={t('person')} />
          </span>
        )}
      </div>
      {d.note && <p className="draft-note">{d.note}</p>}
      {miss.length > 0 && <p className="draft-missing">{miss.map((m) => t(missingLabel[m])).join(' · ')}</p>}
    </div>
  )
}

function PlanPreview({ d, lang, t, cards, repeat, onRepeat, missingLabel, onChange }: PreviewProps & {
  d: PlanDraft; repeat: boolean; onRepeat: (v: boolean) => void; onChange: (d: PlanDraft) => void
}) {
  const miss = missing(d)
  const card = d.card_id ? cards.find((c) => c.id === d.card_id) : null
  const title = useMemo(() => d.title || card?.name || '', [d.title, card])
  return (
    <div className="draft plan">
      <div className="draft-kind">
        <span className={`kind-badge ${d.kind === 'receive' ? 'in' : ''}`}>⏰ {t(d.kind === 'pay' ? 'planPay' : 'planReceive')}</span>
      </div>
      <div className="chips">
        <AmountChip value={d.amount_paise} ambiguous={false} t={t} onChange={(p) => onChange({ ...d, amount_paise: p })} />
        {d.person
          ? <span className="chip person-edit"><input value={d.person} size={Math.max(6, d.person.length)} maxLength={60} onChange={(e) => onChange({ ...d, person: e.target.value || null })} aria-label={t('person')} /></span>
          : <span className={`chip person-edit ${title ? '' : 'missing'}`}><input value={title} placeholder={t('needsPerson')} size={Math.max(8, title.length)} maxLength={80} onChange={(e) => onChange({ ...d, title: e.target.value })} aria-label={t('note')} /></span>}
        <DateChip value={d.due_on} tone={miss.includes('date') ? 'missing' : undefined}
          label={miss.includes('date') ? t('needsDate') : dayLabel(d.due_on, lang)} onChange={(v) => onChange({ ...d, due_on: v, date_said: true })} />
        <label className="chip check">
          <input type="checkbox" checked={repeat} onChange={(e) => onRepeat(e.target.checked)} /> {lang === 'hi' ? 'हर महीने' : 'Monthly'}
        </label>
      </div>
      {miss.length > 0 && <p className="draft-missing">{miss.map((m) => t(missingLabel[m])).join(' · ')}</p>}
    </div>
  )
}
