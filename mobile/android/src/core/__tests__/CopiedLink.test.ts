import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CopiedLink, type LinkClipboard } from '../CopiedLink'
import { INVITE_LIMITS } from '../Invites'

const link = 'https://ana.example.com/?invite=AbCdEfGhIjKlMnOpQrStUv'
const minutes = (n: number) => n * 60_000

/** The phone's clipboard: what is on it, and whether this app may look (Android says nothing to one that is out of sight). */
class Phone implements LinkClipboard {
  on: { readonly text: string; readonly ours: boolean; readonly at: number } | null = null
  seen = true
  takes = true

  put(text: string): boolean {
    if (this.takes) this.on = { text, ours: true, at: Date.now() }
    return this.takes
  }
  since(): number | null {
    return this.seen && this.on?.ours ? this.on.at : null
  }
  clear(since: number): void {
    if (this.since() === since) this.on = null
  }
  /** Something copied in any app. */
  other(text: string): void {
    this.on = { text, ours: false, at: Date.now() }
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

test("the phone's clock set back a day and put right again keeps the link no longer than its time", () => {
  copied.copy(link)
  vi.setSystemTime(Date.now() - minutes(60 * 24))
  copied.back()
  vi.advanceTimersByTime(1000)
  vi.setSystemTime(Date.now() + minutes(60 * 24))
  vi.advanceTimersByTime(minutes(INVITE_LIMITS.copiedMinutes))
  expect(phone.on).toBeNull()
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
