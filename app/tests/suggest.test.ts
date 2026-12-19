import { describe, expect, it } from 'vitest'
import { suggester, type Past } from '../src/lib/suggest'

const now = new Date('2026-12-19T09:10:00')
const at = (daysAgo: number, hour: number) => {
  const d = new Date(now)
  d.setDate(d.getDate() - daysAgo)
  d.setHours(hour, 0, 0, 0)
  return d.toISOString()
}

const past: Past[] = [
  { said: 'chai 20', note: 'chai', created_at: at(1, 9) },
  { said: 'chai 20', note: 'chai', created_at: at(2, 9) },
  { said: 'chai 20', note: 'chai', created_at: at(3, 9) },
  { said: 'chicken 250', note: 'chicken', created_at: at(5, 20) },
  { said: '120 on rapido', note: 'rapido', created_at: at(1, 18) },
  { said: 'Rohan ko 4000 dene hain', note: '', person: 'Rohan', created_at: at(40, 12) },
  { said: 'lunch 150', note: 'lunch', created_at: at(200, 13) },
]

describe('suggestions from what you typed before', () => {
  const s = suggester(past, now)

  it('with nothing typed, your usual lines first, this time of day ranking up', () => {
    expect(s('')[0]).toBe('chai 20')
    expect(s('', 3)).toHaveLength(3)
  })

  it('finishes a line you typed before', () => {
    expect(s('ch')).toEqual(['chai 20', 'chicken 250'])
    expect(s('CHA')[0]).toBe('chai 20')
  })

  it('finishes the word you are typing, keeping the rest', () => {
    expect(s('250 on rap')).toContain('250 on rapido')
    expect(s('200 ro')).toContain('200 rohan')
  })

  it('never suggests what is already typed', () => {
    expect(s('chai 20')).not.toContain('chai 20')
  })

  it('suggests nothing it has not seen', () => {
    expect(s('zz')).toEqual([])
    expect(suggester([], now)('')).toEqual([])
  })

  it('newer lines beat old ones', () => {
    const t = suggester([
      { said: 'lunch 150', created_at: at(300, 13) },
      { said: 'lunch 150', created_at: at(300, 13) },
      { said: 'lunch 90 canteen', created_at: at(2, 13) },
    ], now)
    expect(t('lu')[0]).toBe('lunch 90 canteen')
  })
})
