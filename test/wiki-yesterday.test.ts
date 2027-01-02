// When something changed in the wiki: "yesterday" is the day before on the calendar, not 24 hours rounded.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { rel } from '../src/renderer/src/components/Wiki'
import { setLang } from '../src/shared/lang'

const HOUR = 3_600_000
const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone
type When = readonly [month: number, day: number, hour: number, minute: number]
const timeOf = ([month, day, hour, minute]: When): number => new Date(2026, month, day, hour, minute).getTime()

beforeEach(() => setLang('en'))
// Named, not deleted: on Windows, Node keeps the last zone when TZ goes away.
afterEach(() => void (process.env['TZ'] = zone))

describe('when something changed in the wiki', () => {
  it.each([
    { at: [11, 15, 1, 0], now: [11, 16, 14, 0], said: 'yesterday', tz: 'America/Sao_Paulo', why: '37 hours before, on the day before' },
    { at: [11, 14, 23, 0], now: [11, 16, 8, 0], said: '2 days ago', tz: 'America/Sao_Paulo', why: '33 hours before, two days before' },
    { at: [11, 9, 1, 0], now: [11, 15, 20, 0], said: '6 days ago', tz: 'America/Sao_Paulo', why: 'not a week before yet' },
    { at: [11, 16, 0, 1], now: [11, 16, 23, 59], said: '24 hours ago', tz: 'America/Sao_Paulo', why: 'at the start of a day, seen at its end' },
    { at: [9, 25, 0, 1], now: [9, 25, 23, 59], said: '25 hours ago', tz: 'Europe/Lisbon', why: 'the same on a day of 25 hours' },
    { at: [2, 7, 1, 0], now: [2, 9, 9, 0], said: '2 days ago', tz: 'America/New_York', why: 'two days before, one of them of 23 hours' }
  ] as const)('is "$said": $why', ({ at, now, said, tz }) => {
    process.env['TZ'] = tz
    expect(rel(timeOf(at), timeOf(now))).toBe(said)
  })

  it('is in words of the language, which may have one for two days ago', () => {
    process.env['TZ'] = 'America/Sao_Paulo'
    setLang('pt')
    expect(rel(timeOf([11, 14, 23, 0]), timeOf([11, 16, 8, 0]))).toBe('anteontem')
    expect(rel(timeOf([11, 15, 1, 0]), timeOf([11, 16, 14, 0]))).toBe('ontem')
  })

  it('is now, minutes or hours ago as before, and a date from a week on', () => {
    const now = timeOf([11, 16, 12, 0])
    expect([now + HOUR, now, now - HOUR / 12, now - 3 * HOUR].map((at) => rel(at, now))).toEqual(['just now', 'just now', '5 minutes ago', '3 hours ago'])
    expect(rel(timeOf([11, 9, 12, 0]), now)).toBe('Dec 9')
  })
})
