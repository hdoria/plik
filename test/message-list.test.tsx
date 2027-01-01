import { parseHTML } from 'linkedom'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, test, vi } from 'vitest'
import type { Root } from 'react-dom/client'
import type { Message } from '../src/shared/types'

const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
Object.assign(globalThis, {
  window, document, HTMLElement: window.HTMLElement, Node: window.Node, IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: class { observe(): void {} disconnect(): void {} },
  CSS: { supports: () => false, escape: (value: string) => value }
})
// Measure the spacer separately so an estimate can differ from the actual row height.
function spacer(list: HTMLElement): number {
  const space = list.querySelector<HTMLElement>(':scope > .row-space:first-child')
  return Number(space?.style.height.replace('px', '') ?? 0)
}
Object.assign(window.HTMLElement.prototype, {
  scrollIntoView: vi.fn(),
  getBoundingClientRect(this: HTMLElement) {
    const list = this.parentElement
    if (!list || this.dataset.id === undefined) {
      return { top: 0, bottom: 0 }
    }
    const index = [...list.querySelectorAll('[data-id]')].indexOf(this)
    const top = spacer(list) + index * 100 - list.scrollTop
    return { top, bottom: top + 100 }
  }
})
Object.defineProperties(window.HTMLElement.prototype, {
  scrollHeight: { get(this: HTMLElement) { return spacer(this) + this.querySelectorAll('[data-id]').length * 100 } },
  clientHeight: { get() { return 600 } }
})
const { createRoot } = await import('react-dom/client')
const { MessageList } = await import('../src/renderer/src/components/Conversation')

const messages: Message[] = Array.from({ length: 60 }, (_, i) => ({
  id: 'm' + i, conversationId: 'channel', author: { kind: 'system' }, text: 'row ' + i, at: i
}))
let root: Root
beforeEach(() => { root = createRoot(document.getElementById('root')!) })
afterEach(() => act(() => root.unmount()))

const render = async (rows: Message[], focus?: string): Promise<void> => {
  await act(async () => root.render(<MessageList conversationId="channel" messages={rows} focus={focus} />))
}
const ids = (): string[] => [...document.querySelectorAll('.messages > [data-id]')].map(el => el.getAttribute('data-id')!)

it('opens at the latest rows, prepends in order, and keeps the place being read on arrival', async () => {
  await render(messages.slice(0, -1))
  const initial = ids()
  expect(initial.length).toBeLessThan(59)
  expect(initial.at(-1)).toBe('m58')
  const list = document.querySelector<HTMLElement>('.messages')!
  const scrollUp = async (): Promise<void> => {
    list.scrollTop = spacer(list) + 200
    await act(async () => { list.dispatchEvent(new window.Event('scroll')) })
  }
  await scrollUp()
  const reading = ids()
  expect(reading.length).toBeGreaterThan(initial.length)
  expect(list.scrollTop).toBe(200 + (reading.length - initial.length) * 100)
  const top = list.scrollTop
  await render(messages)
  expect(ids()).toEqual([...reading, 'm59'])
  expect(list.scrollTop).toBe(top)
  for (let i = 0; i < 10 && ids().length < messages.length; i++) await scrollUp()
  expect(ids()).toEqual(messages.map(m => m.id))
})

test.each([15, 21])('keeps a page of %i rows in place when an arrival beats the scroll event after a prepend', async (count) => {
  const older = Array.from({ length: 100 }, (_, i): Message => ({
    id: `old-${i}`, conversationId: 'channel', author: { kind: 'system' }, text: 'older', at: i - 100
  }))
  const recent = messages.slice(0, count)
  await render(recent)
  const list = document.querySelector<HTMLElement>('.messages')
  if (!list) {
    throw new Error('Missing list')
  }
  list.scrollTop = spacer(list) + 150
  await act(async () => { list.dispatchEvent(new window.Event('scroll')) })
  await render([...older, ...recent])
  const reading = ids()
  const offset = () => list.querySelector('[data-id="m6"]')?.getBoundingClientRect().top
  // Restore the row at the top as the page loader does, without delivering its scroll event yet.
  list.scrollTop += offset() ?? 0
  expect(offset()).toBe(0)
  await render([...older, ...messages.slice(0, count + 1)])
  expect(offset()).toBe(0)
  expect(ids()).toStrictEqual([...reading, `m${count}`])
})

it('reveals and flashes a search hit outside the mounted batch, and keeps it when focus clears', async () => {
  await render(messages)
  expect(ids()).not.toContain('m1')
  await render(messages, 'm1')
  expect(document.querySelector('.is-flash')?.getAttribute('data-id')).toBe('m1')
  await render(messages)
  expect(ids()).toContain('m1')
})
