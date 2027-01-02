import { beforeEach, describe, expect, test } from 'vitest'
import { FileRoomBook, FileRoomReport, MyFileRoom, type RoomAsked, type RoomFreed, roomPercent } from '../FileRoom'
import { InboxBook } from '../InboxBook'
import { Inbox, type JSON, Question } from '../Models'
import { countOf, needId, needsOf } from '../Needs'

// The room the files of the chats take. The iPhone's app has the same cases (FileRoomTests.swift).

/** A no in the server's own words, and an answer that never came: what the Store throws. */
const no = Object.assign(new Error('no'), { offline: false })
const silence = Object.assign(new Error('silence'), { offline: true })
/** The server failed on the way: it answered, and that is no word on what went. */
const broken = Object.assign(new Error('broken'), { offline: false, code: 'failed' })

const part = (files: number, bytes: number, mark: string): Record<string, JSON> => ({ files, bytes, mark })
const ana: Record<string, JSON> = { id: 'ana', name: 'Ana', used: 3000, unseen: 2000, part: part(2, 2000, '-17') }
const bia: Record<string, JSON> = { id: 'bia', name: 'Bia', used: 900, unseen: 900, suspended: true }
const leo: Record<string, JSON> = { id: 'leo', name: 'Leo', used: 100 }
const report = (more: Record<string, JSON> = {}): Record<string, JSON> => ({
  limit: 10_000, personLimit: 5000, used: 4700, until: 1_798_000_000_123, people: [ana, bia, leo], team: { used: 700, part: part(5, 700, '99') }, ...more,
})
const own = (used: number, ...largest: JSON[]): Record<string, JSON> => ({ limit: 5000, used, largest })
const big: Record<string, JSON> = { messageId: 'm1', conversationId: 'c1', at: 5, bytes: 2000, names: ['plan.pdf', 'b.png'] }

interface Asked { method: string; params: Record<string, JSON>; answer: (json: JSON) => void; fail: (e: Error) => void }
let asked: Asked[]
let line: { you: string | null; isAdmin: boolean; methods: string[]; serves: (...need: string[]) => boolean; request: (method: string, params: Record<string, JSON>) => Promise<JSON | null> }
let book: FileRoomBook

const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
const said = async (n: number, json: JSON): Promise<void> => {
  asked[n - 1]!.answer(json)
  await settled()
}
const failed = async (n: number, e: Error): Promise<void> => {
  asked[n - 1]!.fail(e)
  await settled()
}
const sent = (): string[] => asked.map((a) => a.method)
/** What is confirmed of Ana's, or of the team's, from the report on the screen. */
const asks = (id: string | null = 'ana'): RoomAsked => {
  const shown = book.all.view!
  return book.asks(shown, id === null ? null : shown.people.find((p) => p.id === id)!)!
}

beforeEach(() => {
  asked = []
  line = {
    you: 'me',
    isAdmin: true,
    methods: ['attachmentRoom', 'releaseAttachmentRoom', 'myAttachmentRoom'],
    serves: (...need) => need.every((name) => line.methods.includes(name)),
    request: (method, params) => new Promise((answer, fail) => { asked.push({ method, params, answer, fail }) }),
  }
  book = new FileRoomBook(line, () => {})
})

test.each([[0, 100, 0], [799, 1000, 79], [999_999, 1_000_000, 99], [100, 100, 100], [400, 100, 100]])('%d of %d is %d%%', (used, limit, is) => {
  expect(roomPercent(used, limit)).toBe(is)
})

describe('what the server says of it', () => {
  test('comes whole: who has how much, what isn’t seen, and what may go', () => {
    const { people, team, teamPart, until, ...room } = FileRoomReport.decode(report())
    expect(people.map((p) => [p.id, p.name, p.used, p.suspended, p.unseen, p.part?.mark])).toEqual([
      ['ana', 'Ana', 3000, false, 2000, '-17'], ['bia', 'Bia', 900, true, 900, undefined], ['leo', 'Leo', 100, false, null, undefined],
    ])
    expect([team, { ...teamPart }, until, room]).toEqual([700, part(5, 700, '99'), 1_798_000_000_123, { limit: 10_000, personLimit: 5000, used: 4700 }])
  })

  test('a part that can’t be read, or with no files, frees nothing, and who it is of stays', () => {
    for (const wrong of ['x', {}, part(0, 0, '1'), { files: 1, bytes: 2 }, { files: 1, bytes: 2, mark: 7 }] as JSON[]) {
      const read = FileRoomReport.decode(report({ people: [{ ...ana, part: wrong }], team: { used: 700, part: wrong } }))
      expect([read.people[0]?.name, read.people[0]?.part, read.teamPart]).toEqual(['Ana', null, null])
    }
  })

  test.each(['used', 'limit', 'personLimit', 'people', 'team', 'until'])('an answer without %s isn’t one', (field) => {
    expect(() => FileRoomReport.decode(report({ [field]: null }))).toThrow()
  })

  test('nor is one with no room at all, or added up at no real time', () => {
    for (const wrong of [report({ limit: 0 }), report({ until: 1.5 })]) expect(() => FileRoomReport.decode(wrong)).toThrow()
    for (const wrong of [{ used: 1 }, { limit: 0, used: 1 }, { limit: 9 }] as JSON[]) expect(() => MyFileRoom.decode(wrong)).toThrow()
  })

  test('of one’s own, a message that can’t be read is left out, and the others stay', () => {
    const { names: _, ...nameless } = big
    expect(MyFileRoom.decode(own(7, nameless, 'x', { ...big, agentId: 'a' }, big)).largest.map((l) => [l.messageId, l.names, l.agentId])).toEqual([
      ['m1', ['plan.pdf', 'b.png'], 'a'], ['m1', ['plan.pdf', 'b.png'], null],
    ])
  })
})

describe('who sees it', () => {
  test('nothing is asked until a screen shows it', () => {
    book.doubt()
    void book.all.read()
    expect(asked).toEqual([])
  })

  test('everybody’s, who runs the installation; one’s own, anyone', () => {
    line.isAdmin = false
    book.all.show()
    book.mine.show()
    expect([sent(), book.all.there, book.mine.there]).toEqual([['myAttachmentRoom'], false, true])
  })

  test.each([
    ['none of it', [], [false, false, false]],
    ['only one’s own', ['myAttachmentRoom'], [false, false, true]],
    ['no way to free it', ['attachmentRoom'], [true, false, false]],
  ])('a server that answers %s', (_, methods, is) => {
    line.methods = methods
    book.all.show()
    book.mine.show()
    expect([book.all.there, book.frees, book.mine.there]).toEqual(is)
    expect(sent()).toEqual(methods)
  })

  test('out of every screen nothing of it stays, nor what was on its way', async () => {
    const [one, other] = [book.mine.show(), book.mine.show()]
    await said(1, own(6, big))
    await said(2, own(7, big))
    one()
    one()
    expect(book.mine.view?.used).toBe(7)
    void book.mine.read()
    other()
    await said(3, own(8))
    book.mine.show()
    expect(book.mine.view).toBeNull()
  })

  test('without the role nothing of it is seen, before anyone says that it went', async () => {
    book.all.show()
    await said(1, report())
    void book.all.read()
    await failed(2, silence)
    expect([book.all.view?.used, book.all.lost]).toEqual([4700, true])
    line.isAdmin = false
    expect([book.all.there, book.all.view, book.all.lost]).toEqual([false, null, false])
  })

  test('with the role goes what was on the screen, and an answer that comes later', async () => {
    book.all.show()
    await said(1, report())
    void book.all.read()
    line.isAdmin = false
    book.doubt()
    expect([book.all.view, book.frees]).toEqual([null, false])
    await said(2, report())
    line.isAdmin = true
    expect(book.all.view).toBeNull()
    book.doubt()
    expect(asked).toHaveLength(3)
  })

  test('signing out leaves nothing, and no answer from before comes back', async () => {
    book.all.show()
    book.mine.show()
    await said(1, report())
    book.left()
    await said(2, own(7, big))
    expect([book.all.view, book.mine.view]).toEqual([null, null])
  })

  test('a reading that failed keeps what was there, and a no takes it away', async () => {
    book.all.show()
    await said(1, report())
    void book.all.read()
    await failed(2, silence)
    expect([book.all.view?.used, book.all.lost]).toEqual([4700, true])
    void book.all.read()
    await failed(3, no)
    expect([book.all.view, book.all.lost]).toEqual([null, true])
  })

  test('however much changes while it is read, it is asked once more', async () => {
    book.mine.show()
    for (let i = 0; i < 9; i++) void book.mine.doubt()
    await said(1, own(7))
    expect([book.mine.view, asked.length]).toEqual([null, 2])
    await said(2, own(8))
    expect([book.mine.view?.used, asked.length]).toEqual([8, 2])
  })
})

describe('what is taken away', () => {
  let shut: () => void

  beforeEach(async () => {
    shut = book.all.show()
    await said(1, report())
  })

  test('is exactly what was confirmed: whose, its mark, and until when it was added up', () => {
    void book.free(asks())
    expect([asked[1]!.method, asked[1]!.params]).toEqual(['releaseAttachmentRoom', { personId: 'ana', mark: '-17', until: 1_798_000_000_123 }])
  })

  test('the team’s goes with no one’s name', () => {
    void book.free(asks(null))
    expect(asked[1]!.params).toEqual({ mark: '99', until: 1_798_000_000_123 })
  })

  test('with a newer report under the question, it is still what was read', async () => {
    const before = asks()
    void book.all.read()
    await said(2, report({ until: 1_798_000_999_999, people: [{ ...ana, part: part(40, 9000, '5') }] }))
    void book.free(before)
    expect(asked[2]!.params).toEqual({ personId: 'ana', mark: '-17', until: 1_798_000_000_123 })
  })

  test('nobody is asked about what the server doesn’t let them free', () => {
    const shown = book.all.view!
    expect(shown.people.map((p) => book.asks(shown, p)?.person?.id)).toEqual(['ana', undefined, undefined])
    line.methods = ['attachmentRoom']
    expect(book.asks(shown, shown.people[0]!)).toBeNull()
  })

  test('two taps take it away once, and nothing else goes until what is left came', async () => {
    const [one, other] = [asks(), asks(null)]
    const first = book.free(one)
    expect(await book.free(one)).toEqual({ kind: 'busy' })
    await said(2, { bytes: 2000, files: 2 })
    expect(await first).toEqual({ kind: 'done', bytes: 2000, files: 2 })
    expect([book.busy, sent()]).toEqual([true, ['attachmentRoom', 'releaseAttachmentRoom', 'attachmentRoom']])
    expect([await book.free(other), book.asks(book.all.view!, null)]).toEqual([{ kind: 'busy' }, null])
    await said(3, report({ people: [leo] }))
    expect([book.busy, book.all.view?.people.length, asked.length]).toEqual([false, 1, 3])
  })

  test('what was read before it went doesn’t come back', async () => {
    void book.all.read()
    void book.free(asks())
    await said(3, { bytes: 2000, files: 2 })
    await said(2, report())
    expect([book.busy, asked.length]).toEqual([true, 4])
    await said(4, report({ used: 2700 }))
    expect([book.busy, book.all.view?.used]).toEqual([false, 2700])
  })

  test('after a no, it says so at once, and what is there is read again', async () => {
    const going = book.free(asks())
    await failed(2, no)
    expect(await going).toEqual({ kind: 'failed', error: no })
    expect([sent().slice(2), book.busy]).toEqual([['attachmentRoom'], true])
    await said(3, report({ used: 2700 }))
    expect([book.all.view?.used, book.busy]).toEqual([2700, false])
  })

  describe('with the answer lost', () => {
    let end: RoomFreed | null
    const loses = async (id: string | null = 'ana'): Promise<void> => {
      end = null
      void book.free(asks(id)).then((its) => { end = its })
      await failed(2, silence)
    }

    test.each([
      ['silence', () => failed(2, silence)], ['a server that failed', () => failed(2, broken)], ['an answer that can’t be read', () => said(2, 'ok')],
    ])('after %s, nothing is said until what is there came', async (_, lose) => {
      end = null
      void book.free(asks()).then((its) => { end = its })
      await lose()
      expect([end, sent().slice(2), book.busy]).toEqual([null, ['attachmentRoom'], true])
      await said(3, report({ used: 2700, people: [leo] }))
      expect([end, book.all.view?.used, book.busy]).toEqual([{ kind: 'done', bytes: 2000, files: 2 }, 2700, false])
    })

    const left: Record<string, JSON> = { id: 'ana', name: 'Ana', used: 1000 }
    test.each<[string, string | null, Record<string, JSON>, string]>([
      ['the person has nothing else there', 'ana', { used: 2700, people: [left] }, 'done'],
      ['nor anywhere', 'ana', { used: 2700, people: [] }, 'done'],
      ['nothing else there, and others sent more', 'ana', { used: 9000, people: [left, { ...leo, used: 6400 }] }, 'done'],
      ['the team has nothing', null, { used: 4000, team: { used: 0 } }, 'done'],
      ['the same files are there', 'ana', { until: 1_798_000_999_999, used: 4600 }, 'kept'],
      ['the team’s are there', null, { used: 4600 }, 'kept'],
      ['there are others, of before or not', 'ana', { used: 2800, people: [{ ...ana, used: 1100, unseen: 100, part: part(1, 100, '5') }] }, 'failed'],
      ['there are some, and not theirs to free now', 'ana', { used: 4600, people: [{ ...ana, part: null }] }, 'failed'],
      ['they count for the team now', 'ana', { used: 4600, people: [left], team: { used: 2700, part: part(7, 2700, '82') } }, 'failed'],
      ['they are where whoever asked reads now', 'ana', { used: 4600, people: [{ ...left, used: 3000 }] }, 'failed'],
      ['they count for someone now', null, { people: [ana, bia, { ...leo, used: 800 }], team: { used: 0 } }, 'failed'],
    ])('what is there says how it ended: %s', async (_, id, now, kind) => {
      await loses(id)
      await said(3, report(now))
      expect(end?.kind).toBe(kind)
      if (kind === 'done') expect(end).toMatchObject(id === null ? { bytes: 700, files: 5 } : { bytes: 2000, files: 2 })
      if (kind === 'failed') expect(end).toEqual({ kind, error: silence })
    })

    test('when that can’t be read either, nobody knows', async () => {
      await loses()
      await failed(3, silence)
      expect([end, book.all.view, book.all.lost, book.busy]).toEqual([{ kind: 'failed', error: silence }, null, true, false])
    })

    test('what was read before it was lost says nothing of it', async () => {
      void book.all.read()
      end = null
      void book.free(asks()).then((its) => { end = its })
      await failed(3, silence)
      await said(2, report())
      expect([end, asked.length]).toEqual([null, 4])
      await said(4, report({ used: 2700, people: [leo] }))
      expect(end).toMatchObject({ kind: 'done' })
    })

    test('it is read also with its screen closed, before or meanwhile, and nothing of it stays', async () => {
      const before = asks()
      shut()
      end = null
      void book.free(before).then((its) => { end = its })
      await failed(2, silence)
      await said(3, report())
      expect([end, book.all.view, book.busy]).toEqual([{ kind: 'kept' }, null, false])
      shut = book.all.show()
      await said(4, report())
      end = null
      void book.free(asks()).then((its) => { end = its })
      await failed(5, silence)
      shut()
      await said(6, report({ used: 2700, people: [leo] }))
      expect([end, book.all.view, book.busy]).toEqual([{ kind: 'done', bytes: 2000, files: 2 }, null, false])
    })

    test('with the role gone while it is read, nobody is told', async () => {
      await loses()
      line.isAdmin = false
      book.doubt()
      await said(3, report())
      expect([end, book.all.view, book.busy]).toEqual([{ kind: 'stale' }, null, false])
    })

    test('signed out while it is read, nobody is told', async () => {
      await loses()
      book.left()
      await said(3, report())
      expect([end, book.all.view, book.busy]).toEqual([{ kind: 'stale' }, null, false])
    })
  })

  test('when what is left can’t be read either, the report from before goes: it isn’t so any more', async () => {
    void book.free(asks())
    await said(2, { bytes: 2000, files: 2 })
    await failed(3, silence)
    expect([book.all.view, book.all.lost, book.busy]).toEqual([null, true, false])
  })

  test('a question open as the role goes frees nothing, also once it is back', async () => {
    const before = asks()
    expect(book.stands(before)).toBe(true)
    line.isAdmin = false
    book.doubt()
    expect([book.stands(before), await book.free(before)]).toEqual([false, { kind: 'busy' }])
    line.isAdmin = true
    book.doubt()
    expect([book.stands(before), await book.free(before)]).toEqual([false, { kind: 'busy' }])
    expect(sent()).not.toContain('releaseAttachmentRoom')
  })

  test('a question open as the person signs out is of no one who comes next', async () => {
    const before = asks()
    book.left()
    expect([book.stands(before), await book.free(before)]).toEqual([false, { kind: 'busy' }])
  })

  test('signed out meanwhile, nobody is told, and who comes next may free', async () => {
    const going = book.free(asks())
    book.left()
    book.doubt()
    await said(3, report())
    expect(book.busy).toBe(false)
    const next = book.free(asks(null))
    await said(2, { bytes: 2000, files: 2 })
    expect([await going, book.busy]).toEqual([{ kind: 'stale' }, true])
    await said(4, { bytes: 700, files: 5 })
    expect(await next).toMatchObject({ kind: 'done', files: 5 })
  })

  test('with its screen closed it still ends, and is told', async () => {
    const before = asks()
    shut()
    const going = book.free(before)
    await said(2, { bytes: 0, files: 0 })
    expect(await going).toEqual({ kind: 'done', bytes: 0, files: 0 })
    await settled()
    expect(book.busy).toBe(false)
  })
})

describe('that the team’s is nearly full', () => {
  const inbox = (fileRoom?: JSON): Inbox => Inbox.decode({ approvals: [], questions: [{ id: 'q1', agentId: 'a', text: 'Which?', state: 'open' }], ...(fileRoom !== undefined && { fileRoom }) })
  const near = (since: number, more: Record<string, JSON> = {}): Record<string, JSON> => ({ limit: 1000, used: 850, since, ...more })
  const since = (b: InboxBook): number | undefined => b.shown?.fileRoom?.since
  const open = (at: number): InboxBook => {
    const b = new InboxBook()
    b.asking()
    b.opened(inbox(near(at)), 0)
    return b
  }

  test('comes whole: how much there is, how much is gone, and since when', () => {
    expect(inbox(near(5)).fileRoom).toEqual({ limit: 1000, used: 850, since: 5 })
  })

  test.each<[string, JSON | undefined]>([
    ['no field', undefined], ['null', null], ['a word', 'full'], ['no limit', { used: 1, since: 5 }], ['no room at all', near(5, { limit: 0 })], ['no since', { limit: 1000, used: 850 }],
  ])('with %s it isn’t near, and the questions stay', (_, said) => {
    const read = inbox(said)
    expect([read.fileRoom, read.questions.map((q) => q.id)]).toEqual([null, ['q1']])
  })

  test('among all that waits it is one card, the last, and counts as one', () => {
    const rest = { asked: [Question.decode({ id: 'q1', agentId: 'a', text: 'Which?', state: 'open' })], proposals: [], documents: [], wiki: null }
    const limits = Inbox.decode({ limits: [{ of: 'installation', limit: 9, used: 8 }] }).limits
    const needs = needsOf({ ...rest, limits, room: inbox(near(5)).fileRoom })
    expect([needs.map(needId), countOf(needs)]).toEqual([['kq1', 'l', 'r'], 3])
  })

  test('dismissed from here, it leaves at once, and no answer from before brings it back', () => {
    const b = open(5)
    const old = b.ask()!
    b.dismissedRoom(b.shown!.fileRoom!)
    expect([since(b), b.shown?.questions.length]).toEqual([undefined, 1])
    b.ended(old, inbox(near(5)), 0, true)
    b.told(inbox(near(5, { used: 900 })), 0)
    expect(since(b)).toBeUndefined()
  })

  test('there is room again, and then there isn’t: that is another one', () => {
    const b = open(5)
    b.dismissedRoom(b.shown!.fileRoom!)
    b.told(inbox(near(6)), 0)
    expect(since(b)).toBe(6)
  })

  test('says nothing of the next session', () => {
    const b = open(5)
    b.dismissedRoom(b.shown!.fileRoom!)
    b.left()
    b.asking()
    b.opened(inbox(near(5)), 0)
    expect(since(b)).toBe(5)
  })
})
