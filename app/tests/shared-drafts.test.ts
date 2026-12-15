import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { Core } from '../src/core/hisaab'
import { missing, toDraft } from '../src/lib/drafts'

const shared = JSON.parse(readFileSync(new URL('../../shared/draft-cases.json', import.meta.url), 'utf8'))

describe('sentences become the same drafts on the phone and the server (shared/draft-cases.json)', () => {
  for (const c of shared.cases) {
    it(c.text, async () => {
      const core = await Core.load()
      const drafts = core.parse(c.text, shared.context).map((p) => toDraft(p, c.text))
      expect(drafts).toHaveLength(c.drafts.length)
      drafts.forEach((d, i) => {
        const { missing: want, ...fields } = c.drafts[i]
        for (const [k, v] of Object.entries(fields)) expect((d as unknown as Record<string, unknown>)[k], k).toEqual(v)
        expect(missing(d)).toEqual(want)
      })
    })
  }
})
