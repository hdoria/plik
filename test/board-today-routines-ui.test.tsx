// The board's "to do" lists the routines that still run today: to midnight of the calendar, also on the day the clocks
// change, which has 23 or 25 hours. The real store, with the core replaced at the RPC boundary.
import { parseHTML } from 'linkedom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent, Routine } from '../src/shared/types'

const { window, document } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>')
Object.assign(globalThis, {
  window,
  document,
  HTMLElement: window.HTMLElement,
  Node: window.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  getComputedStyle: () => ({ transform: 'none' }),
  addEventListener() {},
  removeEventListener() {}
})
Object.assign(window, { tucano: { onNavigate() {}, viewing() {} } })
Object.assign(window.HTMLElement.prototype, { getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }), animate() {} })
vi.mock('open-bot-avatar/dom', () => ({ mountAvatar: () => new Proxy({}, { get: () => () => {} }) }))

let routines: Routine[] = []
vi.mock('../src/renderer/src/rpc', async (original) => ({
  ...(await original<typeof import('../src/renderer/src/rpc')>()),
  connect: async () => {},
  call: async (method: string) => (method === 'tasks' ? [] : method === 'snapshot' ? snapshot() : undefined)
}))
const { getState, start } = await import('../src/renderer/src/store')
const { createRoot } = await import('react-dom/client')
const { BoardPage } = await import('../src/renderer/src/components/Board')
const { settings } = getState()

const lia = { id: 'lia', name: 'Lia', handle: 'lia', role: 'Ajuda', color: 'sky', grants: {} } as Agent
const snapshot = (): object => ({
  agents: [lia], approvals: [], artifacts: [], browsers: [], computers: [], connectors: [], conversations: [{ id: 'dm', kind: 'dm', members: ['lia'], name: 'lia' }], delegations: [],
  inbox: { approvals: [], questions: [] }, memories: [], messages: [], people: [{ id: 'ana', name: 'Ana', role: 'owner', about: '' }], platform: 'mac', routines, settings, skills: [], you: 'ana'
})
const routine = (name: string, nextAt: number): Routine => ({ id: name, name, agentId: 'lia', conversationId: 'dm', createdAt: 1, enabled: true, nextAt, prompt: '', schedule: { days: [], time: '00:00' } }) as Routine

const HOUR = 3_600_000
const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone
let root: Root
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  root = createRoot(document.querySelector('#root')!)
})
// Named, not deleted: on Windows, Node keeps the last zone when TZ goes away.
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
  process.env['TZ'] = zone
})
// What the board lists as today's when it opens at `now`.
const listed = async (now: number): Promise<(string | null)[]> => {
  vi.setSystemTime(now)
  await act(async () => {
    await start()
    root.render(<BoardPage />)
  })
  return [...document.querySelectorAll('.bd-card.routine .bd-c-title')].map((title) => title.textContent)
}

// `day` is [month, day] of 2026, with the month from 0, as Date takes it.
describe.each([
  { begins: 0, day: [2, 8], hours: 23, tz: 'America/New_York', what: 'a day of 23 hours' },
  { begins: 0, day: [10, 1], hours: 25, tz: 'America/New_York', what: 'a day of 25 hours' },
  { begins: 0, day: [8, 5], hours: 24, tz: 'America/Santiago', what: 'the day before one that begins at 1:00' },
  { begins: 1, day: [8, 6], hours: 23, tz: 'America/Santiago', what: 'a day that begins at 1:00' },
  { begins: 0, day: [2, 8], hours: 24, tz: 'America/Sao_Paulo', what: 'a day like any other' }
] as const)('on $what, in $tz', ({ begins, day: [month, date], hours, tz }) => {
  const at = (day: number, hour = 0, minute = 0): number => new Date(2026, month, date + day, hour, minute).getTime()

  it.each([
    ['as it begins', begins, 1],
    ['at noon', 12, 0],
    ['at its end', 23, 29]
  ] as const)('lists %s what runs to midnight', async (_, hour, minute) => {
    process.env['TZ'] = tz
    // Without the change of the clocks, the rest would prove nothing.
    expect(new Date(at(0)).getHours()).toBe(begins)
    expect((at(1) - at(0)) / HOUR).toBe(hours)

    routines = [routine('00:30 tomorrow', at(1, 0, 30)), routine('midnight', at(1)), routine('23:30 today', at(0, 23, 30))]
    expect(await listed(at(0, hour, minute))).toEqual(['23:30 today', 'midnight'])
  })
})
