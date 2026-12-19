/* Voice input with the browser's own speech recognition (on iPhone it is Siri's, on-device for supported
 * languages). Words come back as text and go through the same parser as typing: nothing is saved without
 * the preview. Hindi uses hi-IN (Devanagari out; the parser reads it), English uses en-IN.
 *
 * Why it used to work only sometimes, and what this does about each:
 *  - iPhone often ends a session a moment after it starts (right after the microphone prompt, or before you
 *    have said a word). Ending with nothing heard is not the end here: it starts again, for up to 8 seconds.
 *  - Safari can send the same finished phrase in more than one event, so adding up "final" pieces doubled
 *    words. The text is rebuilt from all results each time instead.
 *  - Starting while the last session is still closing throws. The old one is cut off first, and a throw gets
 *    one more try on a fresh recogniser.
 *  - A session can go quiet and never end. A watchdog stops it.
 *  - Errors were swallowed (no speech, no network, Dictation off), so a tap seemed to do nothing. Every way it
 *    can end now comes back as a reason the screen can say. */

interface Alternative { transcript: string }
type Result = ArrayLike<Alternative> & { isFinal: boolean }

export interface Recognition {
  lang: string
  interimResults: boolean
  continuous: boolean
  maxAlternatives: number
  onresult: ((e: { resultIndex: number; results: ArrayLike<Result> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

export type Ctor = new () => Recognition

function ctor(): Ctor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { SpeechRecognition?: Ctor; webkitSpeechRecognition?: Ctor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

export function canListen(): boolean {
  return ctor() !== null
}

/** Why listening ended without words: you said no to the microphone or Dictation is off (denied), there is no
 * microphone (no-mic), the speech service could not be reached (network), nothing was heard (nothing), or the
 * recogniser would not start (busy). */
export type Trouble = 'denied' | 'no-mic' | 'network' | 'nothing' | 'busy'

export interface Listening { stop(): void }

export interface Options {
  make?: Ctor | null
  /** how long to keep trying when nothing has been heard yet */
  patienceMs?: number
  /** the most one try may last before it is stopped */
  watchdogMs?: number
}

let current: { cut(): void } | null = null

/** Starts listening. onText gets the running transcript (interim, then final); onEnd fires exactly once, with
 * a trouble when nothing came of it (and none when you stopped it yourself before speaking). */
export function listen(lang: 'en' | 'hi', onText: (text: string, final: boolean) => void,
  onEnd: (trouble?: Trouble) => void, opts: Options = {}): Listening | null {
  const C = opts.make === undefined ? ctor() : opts.make
  if (!C) return null
  current?.cut() // one at a time: a second tap never fights the first
  const patience = opts.patienceMs ?? 8000
  const watchdogMs = opts.watchdogMs ?? 20000
  const began = Date.now()
  let heard = ''
  let stopped = false // you asked it to stop
  let over = false
  let r: Recognition | null = null
  let watchdog: ReturnType<typeof setTimeout> | undefined
  let trouble: Trouble | undefined

  const self = {
    cut() {
      stopped = true
      try { r?.abort() } catch { /* already closed */ }
      finish()
    },
  }

  function finish() {
    if (over) return
    over = true
    clearTimeout(watchdog)
    if (current === self) current = null
    onEnd(heard || stopped ? undefined : (trouble ?? 'nothing'))
  }

  function begin(retry: boolean) {
    const rec = new C!()
    r = rec
    rec.lang = lang === 'hi' ? 'hi-IN' : 'en-IN'
    rec.interimResults = true
    rec.continuous = false
    rec.maxAlternatives = 1
    rec.onresult = (e) => {
      if (r !== rec) return
      let text = ''
      let final = true
      for (let i = 0; i < e.results.length; i++) {
        text += e.results[i][0]?.transcript ?? ''
        if (!e.results[i].isFinal) final = false
      }
      text = text.replace(/\s+/g, ' ').trim()
      if (text) {
        heard = text
        onText(text, final)
      }
    }
    rec.onerror = (e) => {
      if (r !== rec) return
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') trouble = 'denied'
      else if (e.error === 'audio-capture') trouble = 'no-mic'
      else if (e.error === 'network') trouble = 'network'
      // no-speech and aborted: onend decides whether to try again
    }
    rec.onend = () => {
      if (r !== rec || over) return
      clearTimeout(watchdog)
      const hard = trouble === 'denied' || trouble === 'no-mic' || trouble === 'network'
      if (!heard && !stopped && !hard && Date.now() - began < patience) {
        setTimeout(() => { if (!over && !stopped) begin(false) }, 120) // iPhone ended early: listen again
        return
      }
      finish()
    }
    clearTimeout(watchdog)
    watchdog = setTimeout(() => {
      if (r !== rec || over) return
      try { rec.abort() } catch { /* already closed */ }
      finish()
    }, watchdogMs)
    try {
      rec.start()
    } catch {
      clearTimeout(watchdog)
      if (retry) {
        setTimeout(() => { if (!over) begin(false) }, 200)
      } else {
        trouble = 'busy'
        finish()
      }
    }
  }

  current = self
  begin(true)
  return {
    stop() {
      if (over) return
      stopped = true
      try { r?.stop() } catch { finish() }
      // if the recogniser never reports back, don't leave the button stuck on
      setTimeout(finish, 1500)
    },
  }
}
