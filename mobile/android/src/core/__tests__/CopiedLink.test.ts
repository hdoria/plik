import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CopiedLink, type LinkClipboard, type Moment } from '../CopiedLink'
import { INVITE_LIMITS } from '../Invites'

const link = 'https://ana.example.com/?invite=AbCdEfGhIjKlMnOpQrStUv'
const minutes = (n: number) => n * 60_000

/** The phone's clipboard: what is on it, and whether this app may look (Android says nothing to one that is out of sight). */
class Phone implements LinkClipboard {
  on: { readonly text: string; readonly since: Moment | null } | null = null
  seen = true
  takes = true
  private boot = 3
  /** By vitest's performance.now(), which goes only forward, whatever Date says. */
  private started = performance.now()

  get now(): Moment {
    return { at: performance.now() - this.started, boot: this.boot }
  }
  /** Off and on again: what the system kept on the clipboard is still there. */
  restart(): void {
    this.boot += 1
    this.started = performance.now()
  }
  put(text: string): boolean {
    if (this.takes) this.on = { text, since: this.now }
    return this.takes
  }
  copied() {
    return this.seen && this.on?.since ? { since: this.on.since, now: this.now } : null
  }
  clear({ at, boot }: Moment): void {
    const since = this.copied()?.since
    if (since?.at === at && since.boot === boot) this.on = null
  }
  /** Something copied in any app. */
  other(text: string): void {
    this.on = { text, since: null }
  }
}

let phone: Phone
let copied: CopiedLink

beforeEach(() => {
  vi.useFakeTimers()
  phone = new Phone()
  copied = new CopiedLink(phone)
})
afterEach(() => vi.useRealTimers())

test('with the app open, a copied link leaves the clipboard when its time is over, and not before', () => {
  expect(copied.copy(link)).toBe(true)
  vi.advanceTimersByTime(minutes(INVITE_LIMITS.copiedMinutes) - 1)
  expect(phone.on?.text).toBe(link)
  vi.advanceTimersByTime(1)
  expect(phone.on).toBeNull()
})

test('what was copied after the link stays', () => {
  copied.copy(link)
  phone.other('a shopping list')
  vi.advanceTimersByTime(minutes(30))
  copied.back()
  vi.advanceTimersByTime(minutes(30))
  expect(phone.on?.text).toBe('a shopping list')
})

test('copied again, the link has its whole time again', () => {
  copied.copy(link)
  vi.advanceTimersByTime(minutes(6))
  copied.copy(link)
  vi.advanceTimersByTime(minutes(6))
  expect(phone.on?.text).toBe(link)
  vi.advanceTimersByTime(minutes(4))
  expect(phone.on).toBeNull()
})

test('its time over while the app was away, it goes when the person comes back', () => {
  copied.copy(link)
  phone.seen = false
  vi.advanceTimersByTime(minutes(25))
  expect(phone.on?.text).toBe(link)
  phone.seen = true
  copied.back()
  expect(phone.on).toBeNull()
})

test('the system lets the app look only a moment after it is back', () => {
  copied.copy(link)
  phone.seen = false
  vi.advanceTimersByTime(minutes(25))
  copied.back()
  phone.seen = true
  expect(phone.on?.text).toBe(link)
  vi.advanceTimersByTime(1000)
  expect(phone.on).toBeNull()
})

test('an app that was closed and opened again knows the link it had copied, and since when', () => {
  copied.copy(link)
  phone.seen = false
  vi.advanceTimersByTime(minutes(4))
  phone.seen = true
  const opened = new CopiedLink(phone)
  opened.back()
  vi.advanceTimersByTime(minutes(6) - 1)
  expect(phone.on?.text).toBe(link)
  vi.advanceTimersByTime(1)
  expect(phone.on).toBeNull()
})

test('coming back many times leaves one look waiting', () => {
  copied.copy(link)
  for (let i = 0; i < 5; i += 1) copied.back()
  vi.advanceTimersByTime(1000)
  expect(vi.getTimerCount()).toBe(1)
})

test.each([
  ['back a day', -60 * 24],
  ['ahead a day', 60 * 24],
])("the phone's clock set %s, the link has its time, no more and no less", (_, by) => {
  copied.copy(link)
  vi.setSystemTime(Date.now() + minutes(by))
  copied.back()
  vi.advanceTimersByTime(minutes(INVITE_LIMITS.copiedMinutes) - 1)
  expect(phone.on?.text).toBe(link)
  vi.advanceTimersByTime(1)
  expect(phone.on).toBeNull()
})

test("the clock set back with the app closed, the link still goes when it is opened after its time", () => {
  copied.copy(link)
  phone.seen = false
  vi.advanceTimersByTime(minutes(25))
  vi.setSystemTime(Date.now() - minutes(60 * 24))
  phone.seen = true
  new CopiedLink(phone).back()
  expect(phone.on).toBeNull()
})

// How long it was off, no one knows. The count of what starts over may even be past the old one.
test.each([0, 3, 60])('the phone restarted, and on for %d minutes: the link goes when the app is opened', (on) => {
  vi.advanceTimersByTime(minutes(2))
  copied.copy(link)
  phone.seen = false
  phone.restart()
  vi.advanceTimersByTime(minutes(on))
  phone.seen = true
  new CopiedLink(phone).back()
  expect(phone.on).toBeNull()
})

test('the phone restarted, and something else copied since: it stays', () => {
  copied.copy(link)
  phone.restart()
  phone.other('a shopping list')
  new CopiedLink(phone).back()
  vi.advanceTimersByTime(minutes(30))
  expect(phone.on?.text).toBe('a shopping list')
})

test('a link whose time can not be told is over: it was copied by a version that said no time', () => {
  phone.on = { text: link, since: { at: -1, boot: -1 } }
  copied.back()
  expect(phone.on).toBeNull()
})

test('a phone that does not count its restarts still takes no link for one copied later than now', () => {
  phone.on = { text: link, since: { at: phone.now.at + minutes(60), boot: phone.now.boot } }
  copied.back()
  expect(phone.on).toBeNull()
})

test('another link copied since then has its own time', () => {
  copied.copy(link)
  const first = phone.on?.since
  vi.advanceTimersByTime(minutes(5))
  copied.copy(link)
  phone.clear(first!)
  expect(phone.on?.text).toBe(link)
})

test('with nothing of ours there, nothing waits', () => {
  phone.other('a shopping list')
  copied.back()
  vi.advanceTimersByTime(1000)
  expect(vi.getTimerCount()).toBe(0)
})

test.each(['takes', 'seen'] as const)('where it cannot be taken back, it says so and waits for nothing', (what) => {
  phone[what] = false
  expect(copied.copy(link)).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})
