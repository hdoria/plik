import { beforeEach, describe, expect, test } from 'vitest'
import { AiLimitBook, type LimitWhose, MAX_AI_LIMIT, MonthlyLimit, limitWritten } from '../AiLimits'
import type { JSON } from '../Models'

/** A no in the server's own words, and an answer that never came: what the Store throws. */
const no = Object.assign(new Error('no'), { offline: false })
const silence = Object.assign(new Error('silence'), { offline: true })
/** The server failed on the way: it answered, and that is no word on who may see them. */
const broken = Object.assign(new Error('broken'), { offline: false, code: 'failed' })

const month = (limit: number | null, used = 0, held = 0): Record<string, JSON> => ({ limit, used, held })
const vera: LimitWhose = { of: 'agent', id: 'vera' }
const nico: LimitWhose = { of: 'agent', id: 'nico' }
const me: LimitWhose = { of: 'person', id: 'me' }
const ana: LimitWhose = { of: 'person', id: 'ana' }

interface Asked { method: string; params: Record<string, JSON>; answer: (json: JSON) => void; fail: (e: Error) => void }
let asked: Asked[]
let line: { you: string | null; isAdmin: boolean; methods: string[]; serves: (...need: string[]) => boolean; request: (method: string, params: Record<string, JSON>) => Promise<JSON | null> }
let drawn: number
let book: AiLimitBook

const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
const said = async (n: number, json: JSON): Promise<void> => {
  asked[n - 1]!.answer(json)
  await settled()
}
const failed = async (n: number, e: Error): Promise<void> => {
  asked[n - 1]!.fail(e)
  await settled()
}
const sent = (): string[] => asked.map((a) => [a.method, ...Object.values(a.params)].join(' '))
const limits = (...whose: LimitWhose[]): (number | null | undefined)[] => whose.map((w) => book.view(w)?.limit)

beforeEach(() => {
  asked = []
  drawn = 0
  line = {
    you: 'me',
    isAdmin: true,
    methods: ['aiLimitOf', 'setAiLimitOf'],
    serves: (...need) => need.every((name) => line.methods.includes(name)),
    request: (method, params) => new Promise((answer, fail) => { asked.push({ method, params, answer, fail }) }),
  }
  book = new AiLimitBook(line, () => { drawn++ })
})

describe('a month, as the page says it', () => {
  test.each([
    ['no limit, and it still says what was used', null, 900, [null, null, false]],
    ['half gone', 100_000, 50_000, [50, 50_000, false]],
    ['never 100 with some left', 1_000_000, 999_999, [99, 1, true]],
    ['with room for the shortest call', 10_000, 4880, [48, 5120, false]],
    ['with less than that', 10_000, 4881, [48, 5119, true]],
    ['gone over', 1000, 4000, [100, 0, true]],
    ['zero, which stops everything', 0, 0, [100, 0, true]],
  ] as const)('%s', (_, limit, used, is) => {
    const { percent, left, full } = MonthlyLimit.decode(month(limit, used))
    expect([percent, left, full]).toEqual(is)
  })

  test('an answer that does not say the limit is not one that says there is none', () => {
    for (const json of [null, {}, { used: 1, held: 0 }, { limit: '9', used: 1, held: 0 }, { limit: null, held: 0 }, { limit: 5, used: 1 }] as JSON[]) {
      expect(() => MonthlyLimit.decode(json)).toThrow()
    }
    expect(MonthlyLimit.decode(month(null, 1)).limit).toBeNull()
  })
})

test.each([
  ['0', 0], ['250000', 250_000], [' 7 ', 7], [String(MAX_AI_LIMIT), MAX_AI_LIMIT],
  ['', null], [' ', null], ['-1', null], ['1.5', null], ['1,5', null], ['1.000', null], ['1e3', null], ['0x10', null], ['mil', null],
  [String(MAX_AI_LIMIT + 1), null], ['9'.repeat(400), null],
])('“%s” written in the field is %s', (text, is) => {
  expect(limitWritten(text)).toBe(is)
})

describe('who sees them', () => {
  test('nothing is asked until a screen shows one', () => {
    book.news()
    book.doubt()
    expect(asked).toEqual([])
  })

  test('an administrator, anyone’s: each with its own', async () => {
    book.show(vera)
    book.show(ana)
    expect(sent()).toEqual(['aiLimitOf agent vera', 'aiLimitOf person ana'])
    await said(2, month(20))
    await said(1, month(10))
    expect(limits(vera, ana)).toEqual([10, 20])
    expect(book.changes).toBe(true)
  })

  test('anyone else, only their own, and nothing to change', async () => {
    line.isAdmin = false
    for (const whose of [vera, ana, { of: 'agent', id: 'me' } as const, me]) book.show(whose)
    expect(sent()).toEqual(['aiLimitOf person me'])
    await said(1, month(10, 4))
    expect(limits(vera, ana, me)).toEqual([undefined, undefined, 10])
    expect([book.changes, book.reads(ana), book.reads(me)]).toEqual([false, false, true])
    expect(await book.set(me, 99)).toEqual({ kind: 'busy' })
    expect(asked).toHaveLength(1)
  })

  test('no longer an administrator, others’ go at once, and so does the answer on its way', async () => {
    book.show(vera)
    book.show(me)
    await said(1, month(10))
    await said(2, month(20))
    book.news()
    line.isAdmin = false
    expect(limits(vera, me)).toEqual([undefined, 20])
    book.doubt()
    await said(3, month(11))
    await said(4, month(21))
    line.isAdmin = true
    expect(book.view(vera)).toBeNull()
    expect(sent().slice(4)).toEqual(['aiLimitOf person me'])
  })

  test('an administrator from now on, what is on the screen is read', async () => {
    line.isAdmin = false
    book.show(vera)
    expect(asked).toEqual([])
    line.isAdmin = true
    book.doubt()
    await said(1, month(10))
    expect(limits(vera)).toEqual([10])
  })

  test.each([
    ['neither method', [], false, false],
    ['only the reading', ['aiLimitOf'], true, false],
    ['only the change', ['setAiLimitOf'], false, false],
  ])('a server with %s', async (_, methods, reads, changes) => {
    line.methods = methods
    book.show(vera)
    expect([asked.length === 1, book.reads(vera), book.changes]).toEqual([reads, reads, changes])
    expect(await book.set(vera, 1)).toEqual({ kind: 'busy' })
    expect(asked.filter((a) => a.method === 'setAiLimitOf')).toEqual([])
  })
})

describe('what is on the screens', () => {
  test('is read again with the news, until the last of them is gone', async () => {
    const first = book.show(vera)
    const second = book.show(vera)
    await said(1, month(10))
    await said(2, month(10))
    first()
    first()
    expect(limits(vera)).toEqual([10])
    book.news()
    await said(3, month(30))
    expect(limits(vera)).toEqual([30])
    second()
    expect(limits(vera)).toEqual([undefined])
    book.news()
    expect(asked).toHaveLength(3)
  })

  test('an answer to a screen already gone is not on the next one', async () => {
    book.show(vera)()
    book.show(nico)
    await said(1, month(10))
    expect(limits(vera, nico)).toEqual([undefined, undefined])
    await said(2, month(20))
    expect(limits(vera, nico)).toEqual([undefined, 20])
  })

  test('news during a reading brings one more, and the last answer stands', async () => {
    book.show(vera)
    book.news()
    book.news()
    await said(1, month(10))
    await said(2, month(20))
    expect([limits(vera), asked.length]).toEqual([[20], 2])
  })

  test('after another snapshot, a reading from before it does not count', async () => {
    book.show(vera)
    book.doubt()
    await said(1, month(10))
    expect(limits(vera)).toEqual([undefined])
    await said(2, month(20))
    expect(limits(vera)).toEqual([20])
  })

  test.each([['with no answer', silence], ['by the server', broken]])('a reading that failed %s keeps the last one and says so; the next one clears it', async (_, why) => {
    book.show(vera)
    await failed(1, why)
    expect([book.view(vera), book.lost(vera)]).toEqual([null, true])
    void book.read(vera)
    await said(2, month(10))
    expect([...limits(vera), book.lost(vera)]).toEqual([10, false])
    book.news()
    await failed(3, why)
    expect([...limits(vera), book.lost(vera)]).toEqual([10, true])
  })

  test('refused, nothing stays', async () => {
    book.show(vera)
    await said(1, month(10))
    book.news()
    await failed(2, no)
    expect([book.view(vera), book.lost(vera)]).toEqual([null, true])
  })

  test('an answer that cannot be read is a failure, not “no limit”', async () => {
    book.show(vera)
    await said(1, month(10))
    book.news()
    await said(2, { used: 3, held: 0 })
    expect([...limits(vera), book.lost(vera)]).toEqual([10, true])
  })
})

describe('a change', () => {
  beforeEach(async () => {
    book.show(vera)
    await said(1, month(10, 4, 1))
  })

  test.each([['a number', 50], ['zero, which is not “no limit”', 0], ['none', null]])('to %s stands once the server takes it, with the month’s count as it was', async (_, tokens) => {
    const end = book.set(vera, tokens)
    expect(asked[1]).toMatchObject({ method: 'setAiLimitOf', params: { of: 'agent', id: 'vera', tokens } })
    expect([...limits(vera), book.holds(vera)]).toEqual([10, true])
    await said(2, null)
    expect(await end).toEqual({ kind: 'done' })
    expect(book.view(vera)).toEqual(new MonthlyLimit(tokens, 4, 1))
    expect(book.holds(vera)).toBe(false)
  })

  test('is sent once, however many times it is asked; another’s is not held', async () => {
    const first = book.set(vera, 50)
    expect(await book.set(vera, 60)).toEqual({ kind: 'busy' })
    const other = book.set(nico, 70)
    expect([book.holds(vera), book.holds(nico), book.holds(ana)]).toEqual([true, true, false])
    expect(sent().slice(1)).toEqual(['setAiLimitOf agent vera 50', 'setAiLimitOf agent nico 70'])
    await said(2, null)
    await said(3, null)
    expect([(await first).kind, (await other).kind]).toEqual(['done', 'done'])
  })

  test('that took is not undone by a reading asked before it', async () => {
    book.news()
    void book.set(vera, 50)
    await said(3, null)
    await said(2, month(10, 5))
    expect(limits(vera)).toEqual([50])
    await said(4, month(50, 6))
    expect(book.view(vera)?.used).toBe(6)
  })

  test.each([['a newer one, which stays', 70, 70], ['one from before it, which gives way', 10, 50]])('whose answer comes after a reading of %s', async (_, read, has) => {
    const end = book.set(vera, 50)
    book.news()
    await said(3, month(read, 5))
    await said(2, null)
    expect([limits(vera), book.holds(vera), sent().slice(3)]).toEqual([[read], true, ['aiLimitOf agent vera']])
    await said(4, month(has, 6))
    expect([await end, book.holds(vera)]).toEqual([{ kind: 'done' }, false])
    expect(book.view(vera)).toEqual(new MonthlyLimit(has, 6, 0))
  })

  test('done after a newer reading, with no word on which is there, says it couldn’t read and lets go of the field', async () => {
    const end = book.set(vera, 50)
    book.news()
    await said(3, month(70))
    await said(2, null)
    await failed(4, silence)
    expect([await end, book.holds(vera), book.lost(vera), limits(vera)]).toEqual([{ kind: 'done' }, false, true, [70]])
  })

  test('whose answer comes once its screen was closed and opened again leaves there what was read since', async () => {
    const hide = book.show(nico)
    await said(2, month(20))
    const end = book.set(nico, 50)
    hide()
    book.show(nico)
    await said(4, month(70))
    await said(3, null)
    expect(limits(nico)).toEqual([70])
    await said(5, month(70))
    expect([(await end).kind, limits(nico)]).toEqual(['done', [70]])
  })

  test('refused says why, stays as it was and is read again', async () => {
    const end = book.set(vera, 50)
    await failed(2, no)
    expect(await end).toEqual({ kind: 'failed', error: no })
    expect(limits(vera)).toEqual([10])
    expect(sent()[2]).toBe('aiLimitOf agent vera')
    await failed(3, no)
    expect([book.view(vera), book.holds(vera)]).toEqual([null, false])
  })

  test('with no answer is done when the server has it', async () => {
    const end = book.set(vera, null)
    await failed(2, silence)
    expect([sent()[2], book.holds(vera)]).toEqual(['aiLimitOf agent vera', true])
    await said(3, month(null, 9))
    expect(await end).toEqual({ kind: 'done' })
    expect(book.view(vera)).toEqual(new MonthlyLimit(null, 9, 0))
  })

  test.each([
    ['the server has another', async () => said(3, month(10, 9))],
    ['the server still doesn’t answer', async () => failed(3, silence)],
  ])('with no answer is not called done when %s', async (_, then) => {
    const end = book.set(vera, 50)
    await failed(2, silence)
    await then()
    expect(await end).toEqual({ kind: 'failed', error: silence })
    expect(limits(vera)).toEqual([10])
  })

  test('with no answer, what it then asks does not take the place of a newer one either', async () => {
    const end = book.set(vera, 50)
    await failed(2, silence)
    book.news()
    await said(4, month(70))
    await said(3, month(50))
    expect(limits(vera)).toEqual([70])
    await said(5, month(70, 8))
    expect(await end).toEqual({ kind: 'done' })
    expect(book.view(vera)).toEqual(new MonthlyLimit(70, 8, 0))
  })

  test('someone else signed in meanwhile: nothing is told, shown or held', async () => {
    const end = book.set(vera, 50)
    book.left()
    expect([book.view(vera), book.holds(vera)]).toEqual([null, false])
    await said(2, null)
    expect(await end).toEqual({ kind: 'stale' })
    book.doubt()
    await said(3, month(70))
    expect(limits(vera)).toEqual([70])
  })

  test.each([['refused', no], ['with no answer', silence]])('that ended %s after they left says nothing either', async (_, why) => {
    const end = book.set(vera, 50)
    book.left()
    await failed(2, why)
    expect(await end).toEqual({ kind: 'stale' })
    expect(asked).toHaveLength(2)
  })

  test('the screens are drawn when it goes and when it ends', async () => {
    drawn = 0
    void book.set(vera, 50)
    expect(drawn).toBe(1)
    await said(2, null)
    expect(drawn).toBe(2)
  })
})

test('signed out, a reading on its way is no one’s', async () => {
  book.show(vera)
  book.left()
  await said(1, month(10))
  expect([book.view(vera), book.lost(vera), asked.length]).toEqual([null, false, 1])
  book.show(vera)
  line.you = null
  await said(2, month(10))
  expect(book.view(vera)).toBeNull()
})
