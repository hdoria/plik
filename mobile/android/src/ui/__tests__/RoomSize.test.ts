import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import { L10n } from '../L10n'
import { roomSize } from '../RoomSize'

vi.mock('expo-localization', () => ({ getCalendars: () => [{ uses24hourClock: true }], getLocales: () => [{ languageCode: 'en', languageTag: 'en-US' }] }))

// The page and the iPhone's app write these the same way: each has a test on the same file.
const sizes = JSON.parse(readFileSync(new URL('../../../../room-size-cases.json', import.meta.url), 'utf8')) as { bytes: number; en: string; pt: string }[]

afterEach(() => L10n.setLanguage(null))

test.each(sizes)('$bytes bytes are written $en, and $pt in Portuguese', ({ bytes, en, pt }) => {
  const said = (['en', 'pt'] as const).map((language) => {
    L10n.setLanguage(language)
    return roomSize(bytes)
  })
  expect(said).toEqual([en, pt])
})
