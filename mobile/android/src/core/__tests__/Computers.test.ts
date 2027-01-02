import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ComputerBook, ComputersView, mayBeGiven } from '../Computers'
import { Agent, type JSON } from '../Models'

/** A no in the server's own words, and an answer that never came: what the Store throws. */
const no = Object.assign(new Error('no'), { offline: false })
const silence = Object.assign(new Error('silence'), { offline: true })
/** The server failed on the way: it answered, and that is no word on who may see them. */
const broken = Object.assign(new Error('broken'), { offline: false, code: 'failed' })

const runner = (p: Record<string, JSON> = {}): Record<string, JSON> => ({
  connected: true, id: 'r', name: 'Main', ready: 2, refused: 0, silent: 0, ...p,
})
const view = (agents: string[], ...runners: Record<string, JSON>[]): JSON => ({ agents, reaches: true, runners, server: 'https://example.test' })
const vera = new Agent({ id: 'vera', name: 'Vera' })

interface Asked { method: string; params: Record<string, JSON>; answer: (json: JSON) => void; fail: (e: Error) => void }
let asked: Asked[]
let line: { isAdmin: boolean; methods: string[]; serves: (...need: string[]) => boolean; request: (method: string, params: Record<string, JSON>) => Promise<JSON | null> }
let drawn: number
let book: ComputerBook

const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
const said = async (n: number, json: JSON): Promise<void> => {
  asked[n - 1]!.answer(json)
  await settled()
}
const failed = async (n: number, e: Error): Promise<void> => {
  asked[n - 1]!.fail(e)
  await settled()
}
const methods = (): string[] => asked.map((a) => a.method)

beforeEach(() => {
  asked = []
  drawn = 0
  line = {
    isAdmin: true,
    methods: ['agentComputers', 'agentsWithComputer', 'setComputerAccess'],
    serves: (...need) => need.every((name) => line.methods.includes(name)),
    request: (method, params) => new Promise((answer, fail) => { asked.push({ method, params, answer, fail }) }),
  }
  book = new ComputerBook(line, () => { drawn++ })
})

describe('a computer, as the page says it', () => {
  test.each([
    ['connected, with a place ready', {}, 'on', true],
    ['connected, one ready and one refused', { ready: 1, refused: 1 }, 'on', true],
    ['connected, and none answered', { ready: 0, silent: 2 }, 'on', false],
    ['connected, and none is isolated', { ready: 0, refused: 2 }, 'refused', false],
    ['away, whatever it was before', { connected: false, ready: 0 }, 'off', false],
  ] as const)('%s', (_name, p, standing, well) => {
    const [found] = ComputersView.decode(view([], runner(p))).runners
    expect([found?.standing, found?.well]).toEqual([standing, well])
  })

  test('an answer without its lists is not one that says there is nothing', () => {
    for (const json of [null, {}, { runners: [] }, { agents: [] }, { agents: [], runners: [{ id: 'r' }] }] as JSON[]) {
      expect(() => ComputersView.decode(json)).toThrow()
    }
  })
})

describe('what an administrator sees', () => {
  test('nothing is asked until a screen needs it', async () => {
    book.news()
    book.doubt()
    expect(asked).toEqual([])
  })

  test('the computers and who may use them; the news brings them again', async () => {
    void book.read()
    expect(book.view).toBeNull()
    await said(1, view(['vera'], runner()))
    expect(book.view?.runners.map((r) => r.name)).toEqual(['Main'])
    expect([book.allows('vera'), book.allows('nico')]).toEqual([true, false])
    book.news()
    await said(2, view([]))
    expect(book.allows('vera')).toBe(false)
    expect(methods()).toEqual(['agentComputers', 'agentComputers'])
  })

  test.each([['with no answer', silence], ['by the server', broken]])('a reading that failed %s keeps the last one and says so; the next one clears it', async (_, why) => {
    void book.read()
    await failed(1, why)
    expect([book.view, book.lost]).toEqual([null, true])
    void book.read()
    await said(2, view(['vera']))
    expect([book.allows('vera'), book.lost]).toEqual([true, false])
    book.news()
    await failed(3, why)
    expect([book.allows('vera'), book.lost]).toEqual([true, true])
  })

  test('an answer that cannot be read is a failure, not an empty list', async () => {
    void book.read()
    await said(1, view(['vera'], runner()))
    book.news()
    await said(2, null)
    expect([book.allows('vera'), book.lost]).toEqual([true, true])
  })

  test('refused, nothing stays', async () => {
    void book.read()
    await said(1, view(['vera'], runner()))
    book.news()
    await failed(2, no)
    expect([book.view, book.lost]).toEqual([null, true])
  })

  test('no longer an administrator, it goes at once, and so does the answer on its way', async () => {
    void book.read()
    await said(1, view(['vera'], runner()))
    book.news()
    line.isAdmin = false
    book.doubt()
    expect(book.view).toBeNull()
    await said(2, view(['vera'], runner()))
    expect(book.view).toBeNull()
    expect(book.standing(vera)).toBeNull()
    expect(methods()).toEqual(['agentComputers', 'agentComputers', 'agentsWithComputer'])
  })

  test('news during a reading brings one more, and the last answer stands', async () => {
    void book.read()
    book.news()
    book.news()
    await said(1, view(['old']))
    await said(2, view(['new']))
    expect([book.allows('old'), book.allows('new'), asked.length]).toEqual([false, true, 2])
  })

  test('after another snapshot, a reading from before it does not count', async () => {
    void book.read()
    book.doubt()
    await said(1, view(['old']))
    expect(book.view).toBeNull()
    await said(2, view(['new']))
    expect(book.allows('new')).toBe(true)
  })

  test('who has one is known once a reading ends well, and stays so while the server is asked again', async () => {
    const known = (): boolean[] => [book.known]
    expect(known()).toEqual([false])
    void book.read()
    expect(known()).toEqual([false])
    await said(1, view(['vera'], runner()))
    expect(known()).toEqual([true])
    // An administrator's stays through another snapshot, as what it says does.
    book.doubt()
    expect(known()).toEqual([true])
    await failed(2, silence)
    expect(known()).toEqual([false])
    void book.read()
    await said(3, view([]))
    expect(known()).toEqual([true])
    line.isAdmin = false
    expect(known()).toEqual([false])
    book.doubt()
    expect(known()).toEqual([false])
    await said(4, [])
    expect(known()).toEqual([true])
    void book.read()
    await said(5, ['vera'])
    expect([book.known, book.opens(vera)]).toEqual([true, true])
    // The screens show nothing in doubt. What is about to be sent stays as it was, however many doubts come.
    book.doubt()
    book.doubt()
    expect([book.known, book.opens(vera), book.standing(vera)]).toEqual([true, true, null])
    line.isAdmin = true
    expect([book.known, book.opens(vera)]).toEqual([false, false])
    line.isAdmin = false
    // The answer to what was asked before the last doubt counts for nothing.
    await said(6, [])
    expect([book.known, book.opens(vera)]).toEqual([true, true])
    await failed(7, silence)
    expect([book.known, book.opens(vera)]).toEqual([false, false])
    void book.read()
    await said(8, ['vera'])
    line.isAdmin = true
    expect([book.known, book.opens(vera)]).toEqual([false, false])
    line.isAdmin = false
    book.doubt()
    book.left()
    expect([book.known, book.opens(vera)]).toEqual([false, false])
  })

  test('a server without them has none, and that is known', async () => {
    line.methods = []
    expect(book.known).toBe(false)
    await book.read()
    expect([book.known, asked.length]).toEqual([true, 0])
    // Also one that had them: nothing of what it said before stays.
    line.methods = ['agentsWithComputer']
    line.isAdmin = false
    void book.read()
    await said(1, ['vera'])
    expect(book.opens(vera)).toBe(true)
    line.methods = []
    book.doubt()
    await settled()
    expect([book.known, book.opens(vera)]).toEqual([true, false])
  })

  test('a server without them is not asked', async () => {
    line.methods = []
    await book.read()
    expect([asked, book.view, book.lost]).toEqual([[], null, false])
  })
})

describe('how it stands for one agent', () => {
  test.each([
    ['not given one', [], [runner()], null],
    ['given, with a place ready somewhere', ['vera'], [runner({ connected: false, ready: 0 }), runner({ id: 'q' })], 'ready'],
    ['given, and no computer here', ['vera'], [], 'off'],
    ['given, and none connected', ['vera'], [runner({ connected: false, ready: 0 })], 'off'],
    ['given, and none isolated', ['vera'], [runner({ ready: 0, refused: 1 })], 'refused'],
    ['given, and none answered', ['vera'], [runner({ ready: 0, silent: 1 })], 'empty'],
  ] as const)('%s', async (_name, agents, runners, standing) => {
    void book.read()
    await said(1, view([...agents], ...runners))
    expect(book.standing(vera)).toBe(standing)
    expect(book.standing(new Agent({ id: 'vera', name: 'Vera', archived: true }))).toBeNull()
  })

  test('for anyone else, only the ones they may have use it', async () => {
    line.isAdmin = false
    void book.read()
    await said(1, ['vera'])
    expect([book.view, book.standing(vera), book.standing(new Agent({ id: 'nico', name: 'Nico' }))]).toEqual([null, 'ready', null])
    // Their permission may have gone: nothing stays while the server is asked.
    book.doubt()
    expect(book.standing(vera)).toBeNull()
    await failed(2, silence)
    expect(book.standing(vera)).toBeNull()
  })

  test('made an administrator, what was here does not pass for the whole', async () => {
    line.isAdmin = false
    void book.read()
    await said(1, ['vera'])
    line.isAdmin = true
    expect([book.view, book.standing(vera)]).toEqual([null, null])
  })
})

test('any agent at work may be given one, the one that builds the others too, as on the page', () => {
  const all = [vera, new Agent({ id: 'tuca', name: 'Tuca', kind: 'tuca' }), new Agent({ id: 'old', name: 'Old', archived: true })]
  expect(mayBeGiven(all).map((a) => a.id)).toEqual(['vera', 'tuca'])
})

describe('changing who may use it', () => {
  beforeEach(async () => {
    void book.read()
    await said(1, view(['vera'], runner()))
    asked = []
  })

  test('says which agent and what, shows it at once and keeps it', async () => {
    const change = book.allow('nico', true)
    expect(asked[0]).toMatchObject({ method: 'setComputerAccess', params: { agentId: 'nico', allowed: true } })
    expect([book.allows('nico'), book.holds('nico'), book.holds('vera')]).toEqual([true, true, false])
    await said(1, null)
    expect((await change).kind).toBe('done')
    expect([book.allows('nico'), book.holds('nico'), asked.length]).toEqual([true, false, 1])
    const off = book.allow('vera', false)
    expect(asked[1]?.params).toEqual({ agentId: 'vera', allowed: false })
    await said(2, null)
    await off
    expect(book.allows('vera')).toBe(false)
  })

  test('two quick taps send one, and each agent waits for its own', async () => {
    const first = book.allow('nico', true)
    const other = book.allow('vera', false)
    expect((await book.allow('nico', false)).kind).toBe('busy')
    expect(asked).toHaveLength(2)
    await failed(2, no)
    expect((await other).kind).toBe('failed')
    // The failure of one lets go of that one alone.
    expect([book.holds('vera'), book.holds('nico')]).toEqual([false, true])
    expect((await book.allow('nico', false)).kind).toBe('busy')
    await said(1, null)
    await first
    expect(book.holds('nico')).toBe(false)
  })

  test('refused, it goes back to what it was, and the list is read again', async () => {
    const change = book.allow('nico', true)
    await failed(1, no)
    expect(await change).toEqual({ kind: 'failed', error: no })
    expect(book.allows('nico')).toBe(false)
    expect(methods()).toEqual(['setComputerAccess', 'agentComputers'])
  })

  test.each([['whose answer never came', silence], ['the server failed at', broken]])('a change %s is told by a new reading, and held until then', async (_what, why) => {
    const done = book.allow('nico', true)
    void book.allow('nico', false)
    await failed(1, why)
    expect([methods(), book.holds('nico'), book.allows('nico')]).toEqual([['setComputerAccess', 'agentComputers'], true, true])
    await said(2, view(['vera', 'nico'], runner()))
    expect((await done).kind).toBe('done')
    expect([book.holds('nico'), book.allows('nico')]).toEqual([false, true])
    // As it was, or with no way to read it, nobody knows; and it isn't asked for again.
    const same = book.allow('vera', false)
    await failed(3, why)
    await said(4, view(['vera', 'nico'], runner()))
    expect(await same).toEqual({ kind: 'failed', error: why })
    const unread = book.allow('vera', false)
    await failed(5, why)
    await failed(6, silence)
    expect(await unread).toEqual({ kind: 'failed', error: why })
    expect([book.holds('vera'), book.allows('vera'), asked.length]).toEqual([false, true, 6])
  })

  test('with nothing read after a lost change, what was here before does not tell how it ended', async () => {
    const change = book.allow('vera', true) // it had it already
    await failed(1, silence)
    await failed(2, silence)
    expect((await change).kind).toBe('failed')
  })

  test('a reading on its way since before a lost change does not tell how it ended', async () => {
    book.news()
    const change = book.allow('nico', true)
    await failed(2, silence)
    await said(1, view(['vera'], runner()))
    expect(book.holds('nico')).toBe(true)
    await said(3, view(['vera', 'nico'], runner()))
    expect((await change).kind).toBe('done')
  })

  test('signing out while a lost change is looked for tells no one', async () => {
    const change = book.allow('nico', true)
    await failed(1, silence)
    book.left()
    await said(2, view(['vera', 'nico'], runner()))
    expect((await change).kind).toBe('stale')
    expect(book.view).toBeNull()
  })

  test('a reading from before the change does not undo it', async () => {
    book.news()
    const change = book.allow('nico', true)
    await said(2, null)
    await change
    await said(1, view(['vera'], runner()))
    expect(book.allows('nico')).toBe(true)
    await said(3, view(['vera', 'nico'], runner()))
    expect(book.allows('nico')).toBe(true)
  })

  test('nothing is sent by who may not, nor before the list is here', async () => {
    line.isAdmin = false
    expect((await book.allow('nico', true)).kind).toBe('busy')
    line.isAdmin = true
    book.left()
    expect((await book.allow('nico', true)).kind).toBe('busy')
    expect(asked).toEqual([])
  })
})

describe('with files waiting to go, a reading that the network loses', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    line.isAdmin = false
  })
  afterEach(() => { vi.useRealTimers() })

  const wait = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
  const says = async (json: JSON): Promise<void> => {
    asked.at(-1)!.answer(json)
    await wait(0)
  }
  const fails = async (why: Error): Promise<void> => {
    asked.at(-1)!.fail(why)
    await wait(0)
  }
  /** What the option to send them goes by, and what leaves with nobody looking does. */
  const option = (): boolean[] => [book.stands, book.stillOpens(vera)]
  const alone = (): boolean[] => [book.known, book.opens(vera)]
  const NOTHING = [false, false]

  test('goes again by itself, and its answer is the one that counts', async () => {
    book.keepAsking()
    await fails(silence)
    expect([option(), asked.length]).toEqual([NOTHING, 1])
    await wait(999)
    expect(asked).toHaveLength(1)
    await wait(1)
    expect(asked).toHaveLength(2)
    await says(['vera'])
    expect([option(), alone(), book.lost]).toEqual([[true, true], [true, true], false])
    await wait(600_000)
    expect(asked).toHaveLength(2)
  })

  test('goes three more times, further apart, and the third one may still bring the answer', async () => {
    book.keepAsking()
    for (const [n, ms] of [1000, 3000, 9000].entries()) {
      await fails(silence)
      await wait(ms - 1)
      expect(asked).toHaveLength(n + 1)
      await wait(1)
      expect(asked).toHaveLength(n + 2)
    }
    await says(['vera'])
    expect(option()).toEqual([true, true])
  })

  test('is left at that after four', async () => {
    book.keepAsking()
    for (const ms of [1000, 3000, 9000]) {
      await fails(silence)
      await wait(ms)
    }
    await fails(silence)
    await wait(600_000)
    expect([option(), book.lost, asked.length]).toEqual([NOTHING, true, 4])
  })

  test('waits as the page and the iPhone do', () => {
    const file = (path: string): string => readFileSync(new URL(`../../../../../${path}`, import.meta.url), 'utf8')
    expect(file('src/renderer/src/read-again.ts')).toContain('const AGAIN_MS = [1000, 3000, 9000];')
    expect(file('mobile/ios/Core/Sources/TucanoCore/Computers.swift')).toContain('static let again: [Duration] = [.seconds(1), .seconds(3), .seconds(9)]')
  })

  test.each([
    ['refused', () => fails(no)],
    ['answered by a server that failed', () => fails(broken)],
    ['answered with what cannot be read', () => says({})],
  ])('but not one %s, first or after one lost', async (_what, ends) => {
    book.keepAsking()
    await ends()
    await wait(600_000)
    expect([option(), book.lost, asked.length]).toEqual([NOTHING, true, 1])
    void book.read()
    await fails(silence)
    await wait(1000)
    await ends()
    await wait(600_000)
    expect([option(), book.lost, asked.length]).toEqual([NOTHING, true, 3])
  })

  test('nor once the files went, while it waits or is on its way', async () => {
    const stop = book.keepAsking()
    await fails(silence)
    stop()
    await wait(600_000)
    expect(asked).toHaveLength(1)
    const other = book.keepAsking()
    expect(asked).toHaveLength(2)
    other()
    await fails(silence)
    await wait(600_000)
    expect([option(), asked.length]).toEqual([NOTHING, 2])
  })

  test('goes on for the files of another conversation, in the same row', async () => {
    const stop = book.keepAsking()
    await fails(silence)
    await wait(500)
    const other = book.keepAsking()
    expect(asked).toHaveLength(2)
    await fails(silence)
    await wait(999)
    expect(asked).toHaveLength(2)
    stop()
    stop()
    await wait(1)
    expect(asked).toHaveLength(3)
    await fails(silence)
    other()
    await wait(600_000)
    expect(asked).toHaveLength(3)
  })

  test('nor once the person signed out, and it holds nothing of the next session', async () => {
    const stop = book.keepAsking()
    await fails(silence)
    book.left()
    await wait(600_000)
    expect(asked).toHaveLength(1)
    // What is on its way as they leave starts nothing either, nor does a field of before stop the one of now.
    book.keepAsking()
    book.left()
    await fails(silence)
    await wait(600_000)
    expect(asked).toHaveLength(2)
    book.keepAsking()
    stop()
    await fails(silence)
    await wait(1000)
    expect(asked).toHaveLength(4)
  })

  test.each([
    ['news', () => book.news()],
    ['another state', () => book.doubt()],
    ['another screen', () => void book.read()],
  ])('goes at once with %s while it waits, and starts no second row', async (_what, asks) => {
    book.keepAsking()
    await fails(silence)
    await wait(900)
    asks()
    expect(asked).toHaveLength(2)
    await wait(600_000)
    expect(asked).toHaveLength(2)
    await fails(silence)
    await wait(999)
    expect(asked).toHaveLength(2)
    await wait(1)
    expect(asked).toHaveLength(3)
    await says(['vera'])
    await wait(600_000)
    expect([option(), asked.length]).toEqual([[true, true], 3])
  })

  test('with news while it is on its way, is followed by one reading alone, and the choice stays', async () => {
    book.keepAsking()
    await says(['vera'])
    book.news()
    book.news()
    book.news()
    expect(asked).toHaveLength(2)
    await fails(silence)
    expect([option(), alone(), asked.length]).toEqual([[true, true], NOTHING, 3])
    await wait(600_000)
    expect(asked).toHaveLength(3)
    // It counts from the beginning again, from this one: no wait was left from the one before.
    await fails(silence)
    expect(asked).toHaveLength(3)
    await wait(1000)
    book.news()
    await fails(silence)
    await fails(silence)
    await wait(1000)
    expect(asked).toHaveLength(6)
    await says(['vera'])
    await wait(600_000)
    expect([option(), alone(), asked.length]).toEqual([[true, true], [true, true], 6])
  })

  test.each([
    ['anyone', false, ['vera'] as JSON],
    ['an administrator', true, view(['vera'], runner())],
  ])('leaves the choice of %s as it was until the last one, and nothing else goes by what was said before', async (_who, isAdmin, answer) => {
    line.isAdmin = isAdmin
    book.keepAsking()
    await says(answer)
    book.doubt()
    for (const ms of [1000, 3000, 9000]) {
      await fails(silence)
      expect([option(), alone()]).toEqual([[true, true], NOTHING])
      await wait(ms)
    }
    await fails(silence)
    expect([option(), alone()]).toEqual([NOTHING, NOTHING])
  })

  test('takes the choice back at once when it is refused, or when the person is no longer who it was said to', async () => {
    book.keepAsking()
    await says(['vera'])
    book.news()
    await fails(silence)
    line.isAdmin = true
    expect(option()).toEqual(NOTHING)
    line.isAdmin = false
    expect(option()).toEqual([true, true])
    await wait(1000)
    await fails(no)
    expect(option()).toEqual(NOTHING)
  })

  test('ends for whoever asked as it always did, without waiting for the others', async () => {
    book.keepAsking()
    await fails(silence)
    let ended = false
    void book.read().then(() => { ended = true })
    await fails(silence)
    expect([ended, book.known, asked.length]).toEqual([true, false, 2])
  })

  test('does not go again with no files waiting', async () => {
    void book.read()
    await fails(silence)
    await wait(600_000)
    expect(asked).toHaveLength(1)
  })
})

describe('signing out', () => {
  test('nothing stays, and what is on its way comes to nothing', async () => {
    void book.read()
    await said(1, view(['vera'], runner()))
    const change = book.allow('nico', true)
    book.news()
    book.left()
    expect([book.view, book.standing(vera), book.holds('nico')]).toEqual([null, null, false])
    await said(3, view(['vera'], runner()))
    await failed(2, no)
    // It was of the session before: there is no one to tell.
    expect((await change).kind).toBe('stale')
    expect([book.view, book.lost, asked.length]).toEqual([null, false, 3])
  })

  test('a reading that never ends does not hold the next session', async () => {
    void book.read()
    book.left()
    void book.read()
    await said(2, view(['new']))
    expect(book.allows('new')).toBe(true)
    await said(1, view(['old']))
    expect([book.allows('new'), book.allows('old')]).toEqual([true, false])
  })

  test('nor does a change that never ends, and its end lets go of nothing of the next', async () => {
    void book.read()
    await said(1, view([], runner()))
    const old = book.allow('vera', true)
    book.left()
    void book.read()
    await said(3, view([], runner()))
    const now = book.allow('vera', true)
    expect(asked).toHaveLength(4)
    await said(2, null)
    expect((await old).kind).toBe('stale')
    expect(book.holds('vera')).toBe(true)
    await said(4, null)
    expect((await now).kind).toBe('done')
    expect(drawn).toBeGreaterThan(0)
  })
})
