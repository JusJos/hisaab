import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ENTITIES, merge, type EntityName, type Row } from '../src/lib/merge'

const shared = JSON.parse(readFileSync(new URL('../../shared/merge-cases.json', import.meta.url), 'utf8'))
const S = shared.stamps as Record<string, string>
const stamps = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([g, v]) => [g, S[v]]))

describe('the merge rule matches the server (shared/merge-cases.json)', () => {
  for (const name of Object.keys(shared.entities) as EntityName[]) {
    it(`${name} has the server's groups`, () => {
      expect(ENTITIES[name].groups).toEqual(shared.entities[name].groups)
      expect(ENTITIES[name].defaults).toEqual(shared.entities[name].defaults)
    })
  }
  for (const c of shared.cases) {
    it(c.name, () => {
      const current = c.current ? { row: { id: 'x', ...c.current.row } as Row, clock: stamps(c.current.clock) } : null
      const out = merge(ENTITIES[c.entity as EntityName], current, c.values, stamps(c.stamps))
      expect(out.changed).toBe(c.changed)
      expect(Object.fromEntries(Object.keys(c.row).map((k) => [k, out.row[k]]))).toEqual(c.row)
      expect(out.clock).toEqual(stamps(c.clock))
    })
  }
})
