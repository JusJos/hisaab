/* Voice input with the browser's own speech recognition (on iPhone it is Siri's, on-device for supported
 * languages). Words come back as text and go through the same parser as typing: nothing is saved without
 * the preview. Hindi uses hi-IN (Devanagari out; the parser reads it), English uses en-IN. */

interface Recognition {
  lang: string
  interimResults: boolean
  continuous: boolean
  maxAlternatives: number
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

type Ctor = new () => Recognition

function ctor(): Ctor | null {
  const w = window as unknown as { SpeechRecognition?: Ctor; webkitSpeechRecognition?: Ctor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

export function canListen(): boolean {
  return typeof window !== 'undefined' && ctor() !== null
}

export interface Listening { stop(): void }

/** Starts listening. onText gets the running transcript (interim, then final); onEnd fires once. */
export function listen(lang: 'en' | 'hi', onText: (text: string, final: boolean) => void, onEnd: (error?: string) => void): Listening | null {
  const C = ctor()
  if (!C) return null
  const r = new C()
  r.lang = lang === 'hi' ? 'hi-IN' : 'en-IN'
  r.interimResults = true
  r.continuous = false
  r.maxAlternatives = 1
  let finalText = ''
  let ended = false
  r.onresult = (e) => {
    let interim = ''
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i]
      if (res.isFinal) finalText += res[0].transcript
      else interim += res[0].transcript
    }
    onText((finalText + interim).trim(), interim === '')
  }
  r.onerror = (e) => {
    if (!ended) {
      ended = true
      onEnd(e.error === 'no-speech' || e.error === 'aborted' ? undefined : e.error)
    }
  }
  r.onend = () => {
    if (!ended) {
      ended = true
      onEnd()
    }
  }
  r.start()
  return { stop: () => r.stop() }
}
