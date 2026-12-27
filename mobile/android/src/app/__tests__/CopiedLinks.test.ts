import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { copyInviteLink, watchCopiedLinks } from '../CopiedLinks'

const link = 'https://ana.example.com/?invite=AbCdEfGhIjKlMnOpQrStUv'
const MINUTE = 60_000

const phone = vi.hoisted(() => ({
  link: null as { text: string; at: number } | null,
  native: true,
  plain: [] as unknown[][],
  hears: new Map<string, (state: string) => void>(),
}))
vi.mock('react-native', () => ({
  AppState: {
    addEventListener: (what: string, hear: (state: string) => void) => {
      phone.hears.set(what, hear)
      return { remove: () => phone.hears.delete(what) }
    },
  },
}))
vi.mock('expo-clipboard', () => ({ setStringAsync: async (...said: unknown[]) => void phone.plain.push(said) }))
vi.mock('../../../modules/tucano-pin', () => ({
  default: {
    copyLink: (text: string) => {
      if (phone.native) phone.link = { text, at: Date.now() }
      return phone.native
    },
    copiedLink: () => phone.link && { since: { at: phone.link.at, boot: 1 }, now: { at: Date.now(), boot: 1 } },
    clearCopiedLink: ({ at }: { at: number }) => {
      if (phone.link?.at === at) phone.link = null
    },
  },
}))

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(phone, { link: null, native: true, plain: [] })
})
afterEach(() => vi.useRealTimers())

/** Time goes by with the app away, whose timers stand still. */
const away = (ms: number) => vi.setSystemTime(Date.now() + ms)

test.each([
  ['opens', () => {}],
  ['is back on screen', () => phone.hears.get('change')?.('active')],
  ['is in use again, from under the notifications', () => phone.hears.get('focus')?.('active')],
])('a link whose time is over goes when the app %s', (what, comes) => {
  const stop = what === 'opens' ? () => {} : watchCopiedLinks()
  expect(copyInviteLink(link)).toBe(true)
  away(11 * MINUTE)
  expect(phone.link?.text).toBe(link)
  if (what === 'opens') watchCopiedLinks()()
  else comes()
  expect(phone.link).toBeNull()
  stop()
  expect(phone.hears.size).toBe(0)
})

test('going out of sight takes nothing', () => {
  const stop = watchCopiedLinks()
  copyInviteLink(link)
  away(11 * MINUTE)
  phone.hears.get('change')?.('background')
  expect(phone.link?.text).toBe(link)
  stop()
})

test('without the native part the link is copied all the same, hidden from the preview, and nothing is promised', () => {
  phone.native = false
  expect(copyInviteLink(link)).toBe(false)
  expect(phone.plain).toEqual([[link, { android: { isSensitive: true } }]])
})
