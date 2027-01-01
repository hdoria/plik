import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import catalog from '../../generated/strings.json'
import { DayShelf, type DayWork, decodeDay } from '../DayWork'
import { Conversation, type JSON as Json } from '../Models'
import { Event } from '../Wire'

// This person's day, as the server tells it and as a phone reads it again (DayWorkTests.swift). The page's own: test/day-reader.test.ts.

const DAY = 24 * 60 * 60_000
const work = (id: string, more: Record<string, Json> = {}): Json => ({
  id, kind: 'request', title: id, state: 'working', agents: ['cedar'], at: 1, conversationId: 'garden', messageId: id, ...more,
})
const card = (id: string): Json => ({ id, kind: 'card', team: { id: 't', name: 'Team' }, title: id })
const dayWith = (title: string, more: Record<string, Json> = {}): Json => ({
  underway: { items: [work(title)] }, cards: { items: [card(title)] }, today: { items: [work(title)] }, earlier: { items: [work(title)] }, refreshInMs: DAY, ...more,
})
const none: Json = { items: [] }

describe('the day as the server tells it', () => {
  test('each line with what it is, who does it and where it opens', () => {
    const day = decodeDay(dayWith('first', {
      underway: { items: [work('ask', { title: 'Plan', state: 'queued', agents: ['cedar', 'birch'], at: 5 })], more: true },
      today: { items: [work('run', { kind: 'routine', state: 'failed', messageId: 'said' })] },
      missing: ['cards', 'weather'],
    }))
    expect(day.underway).toEqual({
      items: [{ id: 'ask', title: 'Plan', state: 'queued', agents: ['cedar', 'birch'], at: 5, conversationId: 'garden', messageId: 'ask', routine: false }], more: true,
    })
    expect(day.today.items).toMatchObject([{ messageId: 'said', routine: true, state: 'failed' }])
    expect(day.cards).toEqual({ items: [{ id: 'first', title: 'first', teamId: 't', teamName: 'Team' }], more: false })
    expect([...day.missing]).toEqual(['cards'])
    expect(day.refreshInMs).toBe(DAY)
  })

  test('a line it can\'t read counts as another, and hides none of the rest', () => {
    const day = decodeDay(dayWith('first', {
      underway: { items: [work('known'), work('newer', { state: 'dreaming' }), { title: 'no id' }] },
      cards: { items: [card('known'), { id: 'alone' }] },
    }))
    expect(day.underway).toMatchObject({ items: [{ id: 'known' }], more: true })
    expect(day.cards).toMatchObject({ items: [{ id: 'known' }], more: true })
    expect(day.today.more).toBe(false)
  })

  test.each<[string, Json]>([
    ['an empty one', null],
    ['one without a part', { underway: none, cards: none, today: none }],
    ['one whose part is no list', dayWith('first', { today: { items: 'none' } })],
  ])('an answer that says nothing is a failure, and never an empty day: %s', (_name, answer) => {
    expect(() => decodeDay(answer)).toThrow()
  })
})

/** The server, answering each read as the test says. */
class Server {
  servesDay = true
  isLive = true
  /** What each read asked for. */
  readonly calls: [string, unknown][] = []
  answer: () => Promise<Json> = async () => dayWith('first')
  request(method: string, params?: Record<string, Json>): Promise<Json | null> {
    this.calls.push([method, params])
    return this.answer()
  }
}
const lost = async (): Promise<Json> => { throw new Error('offline') }
const after = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms) }
const garden = (more: Record<string, Json> = {}): Conversation => Conversation.decode({ id: 'garden', kind: 'channel', name: 'garden', members: ['cedar'], ...more })
const news = (json: Json): Event => Event.decode(json)!
const CHANGED = news({ type: 'routines_changed' })
const ACCESS = news({ type: 'conversation_removed', id: 'shed' })

let server: Server
let shelf: DayShelf
let hide: () => void
const titles = (part: 'underway' | 'cards' | 'today' | 'earlier' = 'underway', day: DayWork | null = shelf.day): string[] | null =>
  day === null ? null : day[part].items.map(({ title }) => title)

beforeEach(async () => {
  vi.useFakeTimers()
  server = new Server()
  shelf = new DayShelf(server, () => performance.now())
  hide = shelf.shown()
  await after(0)
})
afterEach(() => {
  hide()
  vi.useRealTimers()
})

describe('reading the day again', () => {
  test('makes one read of all that is heard at once, and none sooner than three seconds after', async () => {
    expect([server.calls, titles()]).toEqual([[['dayWork', undefined]], ['first']])
    server.answer = async () => dayWith('second')
    for (let i = 0; i < 20; i++) shelf.heard(CHANGED, null)
    await after(2_999)
    expect(server.calls).toHaveLength(1)
    await after(1)
    expect([server.calls.length, titles()]).toEqual([2, ['second']])
    await after(60_000)
    expect(server.calls).toHaveLength(2)
  })

  test('has one read at a time, and reads once more for what it heard meanwhile', async () => {
    let end = (_: Json): void => {}
    server.answer = () => new Promise((done) => { end = done })
    shelf.heard(CHANGED, null)
    await after(3_000)
    shelf.heard(CHANGED, null)
    shelf.retry()
    await after(10_000)
    expect(server.calls).toHaveLength(2)
    server.answer = async () => dayWith('third')
    end(dayWith('second'))
    await after(0)
    expect([server.calls.length, titles()]).toEqual([3, ['third']])
  })

  test('reads again when the day is over by the server\'s clock', async () => {
    server.answer = async () => dayWith('today', { refreshInMs: 90_000 })
    shelf.retry()
    await after(89_999)
    expect(server.calls).toHaveLength(2)
    await after(2)
    expect(server.calls).toHaveLength(3)
  })

  test('reads again once a decision no longer waits, which no event says when it runs out of time', async () => {
    shelf.waits('ask')
    await after(3_000)
    shelf.waits('ask')
    await after(60_000)
    expect(server.calls).toHaveLength(2)
    shelf.waits('')
    await after(0)
    expect(server.calls).toHaveLength(3)
  })

  test('only while a screen shows it, and at once when one does again', async () => {
    const other = shelf.shown()
    hide()
    shelf.heard(CHANGED, null)
    await after(3_000)
    expect(server.calls).toHaveLength(2)
    other()
    shelf.heard(CHANGED, null)
    shelf.load()
    await after(DAY)
    expect(server.calls).toHaveLength(2)
    hide = shelf.shown()
    await after(0)
    expect(server.calls).toHaveLength(3)
  })

  test('not with the line down, nor of a server that doesn\'t tell it', async () => {
    server.isLive = false
    shelf.retry()
    server.isLive = true
    server.servesDay = false
    shelf.load()
    shelf.retry()
    await after(60_000)
    expect(server.calls).toHaveLength(1)
  })
})

describe('a read that fails', () => {
  test('leaves what was here, and is made again after longer and longer', async () => {
    const start = performance.now()
    const tries: number[] = []
    server.answer = () => {
      tries.push(performance.now() - start)
      return lost()
    }
    shelf.retry()
    await after(200_000)
    expect(tries).toEqual([0, 5_000, 15_000, 35_000, 75_000, 135_000, 195_000])
    expect([titles(), shelf.lost]).toEqual([['first'], 7])
    server.answer = async () => dayWith('back')
    shelf.retry()
    await after(0)
    expect([titles(), shelf.lost]).toEqual([['back'], 0])
  })

  test('with nothing from before, the day isn\'t known, which is no empty day', async () => {
    hide()
    shelf = new DayShelf(server, () => performance.now())
    server.answer = lost
    hide = shelf.shown()
    await after(0)
    expect([shelf.day, shelf.lost]).toEqual([null, 1])
  })

  test('keeps only the part that is missing as it was', async () => {
    server.answer = async () => dayWith('second', { missing: ['asked'], underway: none })
    shelf.retry()
    await after(0)
    expect([titles(), titles('cards'), titles('today'), shelf.lost]).toEqual([['first'], ['second'], ['second'], 1])
    expect([...shelf.day!.missing]).toEqual(['asked'])
    server.answer = async () => dayWith('third', { missing: ['cards', 'ended'], cards: none, today: none, earlier: none })
    shelf.retry()
    await after(0)
    expect([titles(), titles('cards'), titles('today'), titles('earlier')]).toEqual([['third'], ['second'], ['second'], ['second']])
  })
})

describe('a change of access', () => {
  test('drops the answer that was on its way, whenever it comes', async () => {
    let end = (_: Json): void => {}
    server.answer = () => new Promise((done) => { end = done })
    shelf.retry()
    server.answer = async () => dayWith('now')
    shelf.heard(ACCESS, null)
    await after(3_000)
    expect(titles()).toEqual(['now'])
    end(dayWith('late', { refreshInMs: 1 }))
    await after(10_000)
    expect([titles(), server.calls.length]).toEqual([['now'], 3])
  })

  test('keeps nothing of before when the next read fails, whole or in part', async () => {
    server.answer = async () => dayWith('second', { missing: ['asked'], underway: none })
    shelf.heard(ACCESS, null)
    await after(3_000)
    expect([titles(), titles('today')]).toEqual([[], ['second']])
    server.answer = lost
    shelf.heard(ACCESS, null)
    await after(3_000)
    expect([shelf.day, shelf.lost]).toEqual([null, 2])
  })
})

describe('the cards of the teams, after a change of access', () => {
  const others = (): boolean[] => (['underway', 'cards', 'today', 'earlier'] as const).map((part) => shelf.day![part].more)
  const full = (title: string): Json => ({
    ...(dayWith(title) as Record<string, Json>),
    ...Object.fromEntries(['underway', 'today', 'earlier'].map((part) => [part, { items: [work(title)], more: true }])), cards: { items: [card(title)], more: true },
  })

  test('go at once, and that there are others, before the next answer', async () => {
    server.answer = async () => full('first')
    shelf.retry()
    await after(0)
    expect([titles('cards'), others(), shelf.unsure]).toEqual([['first'], [true, true, true, true], false])
    let end = (_: Json): void => {}
    server.answer = () => new Promise((done) => { end = done })
    const drawn = shelf.getVersion()
    shelf.heard(ACCESS, null)
    expect([server.calls.length, titles('cards'), others(), titles(), shelf.unsure]).toEqual([2, [], [false, false, false, false], ['first'], true])
    expect(shelf.getVersion()).toBeGreaterThan(drawn)
    await after(10_000)
    expect([server.calls.length, titles('cards'), shelf.unsure]).toEqual([3, [], true])
    end(dayWith('second', { cards: none }))
    await after(0)
    expect([titles('cards'), titles(), shelf.unsure]).toEqual([[], ['second'], false])
  })

  test('stay away with no connection, whether the news came before it fell or access changed meanwhile', async () => {
    server.isLive = false
    shelf.heard(ACCESS, null)
    await after(60_000)
    expect([server.calls.length, titles('cards'), shelf.unsure]).toEqual([1, [], true])
    server.isLive = true
    shelf.load()
    await after(0)
    expect([server.calls.length, titles('cards'), shelf.unsure]).toEqual([2, ['first'], false])
    // The line fell and came back, and nobody said what changed while it was down.
    server.answer = lost
    shelf.load()
    expect([titles('cards'), shelf.unsure]).toEqual([[], true])
    await after(3_000)
    expect([shelf.day, shelf.lost]).toEqual([null, 1])
  })

  test('go with no screen in sight too, and one that comes back takes away nothing by itself', async () => {
    hide()
    hide = shelf.shown()
    expect([titles('cards'), shelf.unsure]).toEqual([['first'], false])
    hide()
    shelf.heard(ACCESS, null)
    expect([titles('cards'), shelf.unsure]).toEqual([[], true])
    server.answer = () => new Promise(() => {})
    hide = shelf.shown()
    await after(3_000)
    expect([titles('cards'), shelf.unsure]).toEqual([[], true])
  })
})

describe('signing out', () => {
  test('leaves nothing of the day, nor lets in what was on its way', async () => {
    let end = (_: Json): void => {}
    server.answer = () => new Promise((done) => { end = done })
    shelf.retry()
    shelf.forget()
    expect([shelf.day, shelf.lost]).toEqual([null, 0])
    end(dayWith('of who was here'))
    await after(60_000)
    expect([shelf.day, server.calls.length]).toEqual([null, 2])
  })
})

describe('what the day hears', () => {
  const said = (author: Json): Json => ({ type: 'message', message: { id: 'm', conversationId: 'garden', at: 1, text: 'Hello', author } })
  const channel = (more: Record<string, Json> = {}): Json => ({ type: 'conversation', conversation: { id: 'garden', kind: 'channel', name: 'garden', members: ['cedar'], ...more } })
  /** How many reads come of it, and whether what was here outlives one that fails: only a change of access takes it away. */
  const heard = async (json: Json): Promise<'nothing' | 'changed' | 'access'> => {
    server.answer = lost
    shelf.heard(news(json), garden())
    await after(3_000)
    return server.calls.length === 1 ? 'nothing' : shelf.day === null ? 'access' : 'changed'
  }

  test.each<[string, Json]>([
    ['work on a board', { type: 'team_board', id: 't' }],
    ['how an answer goes', { type: 'agent_replies', conversationId: 'garden', replies: [] }],
    ['what an agent says', said({ kind: 'agent', id: 'cedar' })],
    ['what a routine says', said({ kind: 'routine', id: 'weekly' })],
    ['a routine', { type: 'routines_changed' }],
    ['another who reads the channel', channel({ members: ['cedar', 'birch'] })],
  ])('%s changes it', async (_name, json) => {
    expect(await heard(json)).toBe('changed')
  })

  test.each<[string, Json]>([
    ['a conversation that is gone', { type: 'conversation_removed', id: 'shed' }],
    ['an agent that is gone', { type: 'agent_removed', id: 'cedar' }],
    ['the people', { type: 'people', people: [] }],
    ['the agents they see', { type: 'agent_access' }],
  ])('%s may take some of it away', async (_name, json) => {
    expect(await heard(json)).toBe('access')
  })

  test.each<[string, Json]>([
    ['what a person says', said({ kind: 'person', id: 'noa' })],
    ['that the inbox is to be read', { type: 'inbox' }],
    ['a conversation with something new to read', channel({ unread: 4 })],
  ])('%s is nothing to it', async (_name, json) => {
    expect(await heard(json)).toBe('nothing')
  })
})

describe('the words of the day', () => {
  const page = (language: string): Record<string, string> => JSON.parse(readFileSync(join(__dirname, '../../../../../locales', `${language}.json`), 'utf8'))
  const english = catalog.en as Record<string, { other: string } | undefined>

  test('are the page\'s, in each language the apps have', () => {
    const [pt, en] = [page('pt'), page('en')]
    for (const key of ['done', 'failed', 'failedAll', 'missingAsked', 'missingCards', 'missingEnded', 'name', 'noneToday', 'noneUnderway', 'old', 'queued', 'stopped', 'working']) {
      const said = pt[`ui.dayWork.${key}`]!
      expect([key, english[said]?.other]).toEqual([key, en[`ui.dayWork.${key}`]])
      expect(english[said]).toBeDefined()
    }
  })
})
