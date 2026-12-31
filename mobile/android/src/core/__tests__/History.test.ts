import { beforeEach, describe, expect, test } from 'vitest'
import { History } from '../History'
import { Conversation, type JSON as Json, Message, Snapshot } from '../Models'

// The same cases as the iPhone's (HistoryTests.swift). The rest of them go through the whole Store (Leaving.test.ts).
const channel = (id: string): Json => ({ id, kind: 'channel', name: id })
const row = (id: string, at: number, more: Record<string, Json> = {}): Json => ({ id, conversationId: 'c', text: id, at, ...more })
const message = (id: string, at: number, more: Record<string, Json> = {}): Message => Message.decode(row(id, at, more))
const opening = (conversations: string[] = ['c', 'd'], more: Record<string, Json> = {}): Snapshot =>
  Snapshot.decode({
    conversations: conversations.map(channel),
    since: Object.fromEntries(conversations.map((id) => [id, 10])),
    messages: conversations.map((id) => ({ id: `${id}1`, conversationId: id, text: id, at: 11 })),
    ...more,
  })

let h: History
const ids = (): string[] => [...h.messages.keys()].sort()
beforeEach(() => {
  h = new History()
  h.open(opening(), h.asking(), false)
})

describe('a conversation that went', () => {
  test('stays out of a whole state that no longer has it, until news of it comes', () => {
    h.leave('c')
    h.open(opening(['d']), h.asking(), true)
    expect([h.gone('c'), h.gone('d')]).toEqual([true, false])
    h.told(Conversation.decode(channel('c')))
    expect(h.gone('c')).toBe(false)
    h.leave('c')
    h.clear()
    expect(h.gone('c')).toBe(false)
  })

  test('is back with a whole state asked for after it went, and not with one from before', () => {
    const early = h.asking()
    h.leave('c')
    h.open(opening(), early, true)
    expect([h.gone('c'), ids()]).toEqual([true, ['d1']])
    h.open(opening(), h.asking(), true)
    expect([h.gone('c'), ids()]).toEqual([false, ['c1', 'd1']])
  })
})

describe('a thread here on its own, from before a whole state', () => {
  const thread = (...rows: Message[]): boolean => h.joinThread('c', 't', h.asking(), rows)
  const text = (id: string): string | undefined => h.messages.get(id)?.text
  beforeEach(() => {
    thread(message('t', 2), message('t1', 3, { threadId: 't' }), message('t2', 4, { threadId: 't' }))
    h.open(opening(), h.asking(), true)
  })

  test('shows what was changed in it, its first message too, and loses what was deleted, with no line', () => {
    expect([h.alone('c'), h.sure('t'), h.sure('t1')]).toEqual([['t'], false, false])
    expect(thread(message('t', 2, { text: 'better' }), message('t2', 4, { threadId: 't', text: 'better too' }))).toBe(true)
    expect([ids(), text('t'), text('t2'), h.stale]).toEqual([['c1', 'd1', 't', 't2'], 'better', 'better too', []])
    expect([h.sure('t'), h.sure('t2')]).toEqual([true, true])
  })

  test('goes whole with its first message', () => {
    expect(thread()).toBe(false)
    expect([ids(), h.stale]).toEqual([['c1', 'd1'], []])
  })

  test('does not undo what changed since it was asked for', () => {
    const asked = h.asking()
    h.changed(message('t1', 3, { threadId: 't', text: 'best' }))
    h.removed(['t2'])
    h.heard(message('t3', 12, { threadId: 't' }))
    h.joinThread('c', 't', asked, [message('t', 2), message('t2', 4, { threadId: 't' })])
    expect([ids(), text('t1'), h.stale]).toEqual([['c1', 'd1', 't', 't1', 't3'], 'best', []])
  })

  test('takes nothing of another thread, and that one is still to be read', () => {
    h.joinThread('c', 'u', h.asking(), [message('u', 5), message('u1', 6, { threadId: 'u' })])
    h.open(opening(), h.asking(), true)
    thread(message('t', 2))
    expect([ids(), h.alone('c')]).toEqual([['c1', 'd1', 't', 'u', 'u1'], ['u']])
  })

  test('is asked for by a reply that is here without it', () => {
    h.open(opening(['c', 'd'], { messages: [row('far1', 11, { threadId: 'far' })] }), h.asking(), false)
    h.open(opening(['c', 'd'], { since: { c: 20, d: 10 }, messages: [row('c2', 21)] }), h.asking(), true)
    expect([h.again('c'), h.alone('c')]).toEqual([null, ['far']])
    h.joinThread('c', 'far', h.asking(), [])
    expect([ids(), h.stale]).toEqual([['c2'], []])
  })
})

describe('the pages from before a whole state', () => {
  const read = (more: Json[] = []): Message[] => more.map((m) => Message.decode(m))
  const stay = (...rows: Message[]): void => {
    h.join(h.older('c')!, rows, 1)
    h.open(opening(), h.asking(), true)
  }
  const text = (id: string): string | undefined => h.messages.get(id)?.text

  test('that stayed are read again, back to the first message of the first thread there', () => {
    expect(h.stale).toEqual([])
    stay(message('o1', 3), message('o2', 5), message('r1', 9, { threadId: 'o1' }))
    expect(h.stale).toEqual(['c'])
    expect(h.again('c')).toMatchObject({ conversationId: 'c', before: 6, through: 'o1' })
    expect(h.again('d')).toBeNull()
  })

  test('show what was changed there, and lose what was deleted, with no line', () => {
    stay(message('o1', 3), message('o2', 5), message('o3', 6), message('r1', 7, { threadId: 'o1' }), message('r2', 8, { threadId: 'o1' }))
    h.renew(h.again('c')!, read([row('o1', 3, { text: 'better' }), row('o3', 6, { deletedAt: 9 }), row('r1', 7, { threadId: 'o1' }), row('new', 8, { threadId: 'o1' })]), 0)
    expect(ids()).toEqual(['c1', 'd1', 'new', 'o1', 'o3', 'r1'])
    expect([text('o1'), h.messages.get('o3')?.deleted]).toEqual(['better', true])
    expect([h.stale, h.again('c')]).toEqual([[], null])
    // Where the conversation starts here is as it was.
    expect([h.whole.has('c'), h.older('c')?.before]).toEqual([false, 1])
  })

  test('go on from where the server stopped, when the message to go back to is gone', () => {
    stay(message('o1', 3), message('o2', 5), message('o3', 7))
    h.renew(h.again('c')!, read([row('o3', 7, { text: 'better' })]), 7)
    expect([text('o3'), ids()]).toEqual(['better', ['c1', 'd1', 'o1', 'o2', 'o3']]) // from before it, nothing is known yet
    expect(h.again('c')?.before).toBe(7)
    h.renew(h.again('c')!, read([row('o2', 5)]), 0)
    expect([ids(), h.stale]).toEqual([['c1', 'd1', 'o2', 'o3'], []])
  })

  test('lose the replies deleted in the thread the page ends at, and none of a thread that is not in it', () => {
    stay(message('o1', 3), message('r1', 7, { threadId: 'o1' }), message('r2', 8, { threadId: 'o1' }), message('twin', 3), message('r3', 9, { threadId: 'twin' }))
    h.renew(h.again('c')!, read([row('o1', 3), row('r1', 7, { threadId: 'o1' })]), 3)
    expect([ids(), h.stale]).toEqual([['c1', 'd1', 'o1', 'r1', 'r3', 'twin'], []])
  })

  test('do not undo what changed since they were asked for', () => {
    stay(message('o1', 3), message('o2', 5), message('o3', 6))
    const page = h.again('c')!
    h.changed(message('o1', 3, { text: 'best' }))
    h.removed(['o2'])
    h.heard(message('late', 4))
    h.heard(message('o3', 6, { text: 'said again' }))
    h.renew(page, read([row('o1', 3), row('o2', 5)]), 0) // without o3, which the news since says is there
    expect([ids(), text('o1'), text('o3')]).toEqual([['c1', 'd1', 'late', 'o1', 'o3'], 'best', 'said again'])
  })

  test('lose nothing by an answer that does not say from when it is whole, or that goes nowhere', () => {
    stay(message('o1', 3), message('o2', 5))
    for (const since of [null, 6, 9]) expect(() => h.renew(h.again('c')!, [], since)).toThrow()
    expect([ids(), h.stale]).toEqual([['c1', 'd1', 'o1', 'o2'], ['c']])
  })

  test('keep a reply whose thread starts out of what is here, for no page can say it is gone', () => {
    stay(message('o1', 3), message('alone', 5, { threadId: 'far' }))
    h.renew(h.again('c')!, read([row('o1', 3)]), 2)
    expect(ids()).toContain('alone')
  })

  test('go with their conversation, and one asked for before it went does not count', () => {
    stay(message('o1', 3))
    const page = h.again('c')!
    h.leave('c')
    expect([h.stale, h.counts(page)]).toEqual([[], false])
  })

  // `many` messages of c from before the state that comes, half of them in one thread. It meets the one before: with
  // them, nothing would be missing.
  const longer = (many: number, openInTabs: string[] = [], since = 0): void => {
    const rows = Array.from({ length: many - 1 }, (_, i) => message(`o${i}`, 2 + (i + 1) / 2000, i % 2 === 1 ? { threadId: 'root' } : {}))
    h.open(opening(['c', 'd'], { since: { c: 9, d: 10 } }), h.asking(), false)
    h.join(h.older('c')!, [message('root', 2), ...rows], since)
    h.join(h.older('d')!, [message('p1', 3, { conversationId: 'd' })], 0)
    h.open(opening(['c', 'd'], { since: { c: 9, d: 10 } }), h.asking(), true, new Set(openInTabs))
  }

  test('stay up to a thousand in a conversation not open in any tab, replies too', () => {
    longer(1000)
    expect([h.messages.size, h.stale.sort(), h.whole.has('c')]).toEqual([1003, ['c', 'd'], true])
  })

  test('all go with one more, and come again from where the new state starts, with no hole', () => {
    longer(1001)
    expect([ids(), h.stale]).toEqual([['c1', 'd1', 'p1'], ['d']]) // the other conversation keeps its own
    expect([h.whole.has('c'), h.whole.has('d'), h.again('c')]).toEqual([false, true, null])
    const page = h.older('c')!
    expect(page.before).toBe(9)
    h.join(page, [message('root', 2), message('o1', 3, { threadId: 'root' })], 0)
    expect([ids(), h.whole.has('c')]).toEqual([['c1', 'd1', 'o1', 'p1', 'root'], true])
  })

  test('also go when more of the conversation was still on the server', () => {
    longer(1001, [], 2)
    expect([ids(), h.older('c')?.before]).toEqual([['c1', 'd1', 'p1'], 9])
  })

  test('of every conversation open in a tab all stay', () => {
    longer(1001, ['c', 'd'])
    expect([h.messages.size, h.stale.sort(), h.whole.has('c')]).toEqual([1004, ['c', 'd'], true])
  })

  const starts = (since: number, ...rows: Json[]): Snapshot => opening(['c'], { since: { c: since }, messages: rows })
  const thread = (id: string, ...more: Message[]): void => { h.joinThread('c', id, h.asking(), more) }
  /** All that is asked for to read them again, as the Store does it, with no answer to any. */
  const asks = (): [pages: unknown[], alone: string[]] => {
    const pages = []
    for (let page = h.again('c'); page !== null; page = h.again('c')) {
      pages.push([page.before, page.through])
      h.putOff(page)
    }
    return [pages, h.alone('c')]
  }

  test('are read apart from a thread that is here on its own, and nothing of what lies between', () => {
    h.join(h.older('c')!, [message('p1', 7), message('p2', 9)], 7)
    thread('t', message('t', 2), message('t1', 3, { threadId: 't' }))
    h.open(opening(), h.asking(), true)
    expect(asks()).toEqual([[[10, 'p1']], ['t']])
    // A thread that starts in the pages is of them.
    h.open(opening(), h.asking(), true)
    thread('p1', message('p1', 7), message('p3', 8, { threadId: 'p1' }))
    h.open(opening(), h.asking(), true)
    expect(asks()).toEqual([[[10, 'p1']], ['t']])
  })

  test('are apart from the threads that a whole state brought from further back, once one comes without them', () => {
    h.open(starts(10, row('t', 2), row('t1', 11, { threadId: 't' }), row('c1', 12)), h.asking(), true)
    expect(h.stale).toEqual([])
    h.open(starts(10, row('c1', 12)), h.asking(), true)
    expect(asks()).toEqual([[], ['t']])
  })

  test('are asked for one stretch at a time, when the states never met, and never what is missing between two', () => {
    h.join(h.older('c')!, [message('o1', 5)], 5)
    h.open(starts(40, row('m1', 41), row('m2', 42)), h.asking(), true)
    h.open(starts(80, row('n1', 81)), h.asking(), true)
    thread('t', message('t', 60))
    h.open(starts(90, row('n2', 91)), h.asking(), true)
    expect(asks()).toEqual([[[12, 'o1'], [43, 'm1'], [82, 'n1']], ['t']])
    // What is missing between them still comes when it is scrolled to, and makes them one.
    expect([h.whole.has('c'), h.older('c')?.before]).toEqual([false, 90])
    h.join(h.older('c')!, read([row('m2', 42), row('new', 50), row('t', 60), row('n1', 81)]), 42)
    expect(asks()).toEqual([[], []])
    h.open(starts(90, row('n2', 91)), h.asking(), true)
    expect(asks()).toEqual([[[12, 'o1'], [82, 'm1']], []])
    expect(h.older('c')?.before).toBe(42)
  })

  test('are not asked for again when an older page brought them, nor is a thread in it', () => {
    h.join(h.older('c')!, [message('p1', 7)], 7)
    thread('t', message('t', 3), message('t1', 4, { threadId: 't' }), message('t2', 4, { threadId: 't' }))
    h.open(starts(40, row('c9', 41)), h.asking(), true)
    h.join(h.older('c')!, read([row('t', 3, { text: 'better' }), row('t2', 4, { threadId: 't' }), row('p1', 7)]), 2)
    expect([ids(), text('t'), h.stale, h.sure('t')]).toEqual([['c9', 'p1', 't', 't2'], 'better', [], true])
  })

  test('hold no other when the server does not say, and are all asked for again with the next whole state', () => {
    h.join(h.older('c')!, [message('o1', 5)], 5)
    h.open(starts(40, row('m1', 41)), h.asking(), true)
    thread('t', message('t', 2))
    h.open(starts(90, row('n1', 91)), h.asking(), true)
    const page = h.again('c')!
    h.putOff(page)
    const next = h.again('c')!
    expect([page.through, next.through]).toEqual(['o1', 'm1'])
    h.renew(next, read([row('m1', 41, { text: 'better' })]), 41)
    expect([h.again('c'), h.stale, h.alone('c'), ids(), text('m1')]).toEqual([null, ['c'], ['t'], ['c1', 'm1', 'n1', 'o1', 't'], 'better'])
    h.open(starts(90, row('n1', 91)), h.asking(), true)
    expect(asks()).toEqual([[[12, 'o1'], [42, 'm1']], ['t']])
  })

  test('bring nothing from further back than they went, which would be here with a hole after it', () => {
    h.join(h.older('c')!, [message('p1', 7), message('p2', 9)], 7)
    thread('t', message('t', 2))
    h.open(opening(), h.asking(), true)
    // p1 was deleted, and the server brings a page from before it.
    h.renew(h.again('c')!, read([row('t', 2, { text: 'better' }), row('x', 3), row('x1', 9, { threadId: 'x' }), row('p2', 9)]), 2)
    expect([ids(), text('t'), h.again('c')]).toEqual([['c1', 'd1', 'p2', 't'], 'better', null])
    h.open(opening(), h.asking(), true)
    expect(asks()).toEqual([[[10, 'p2']], ['t']])
  })

  test.each([
    ['this person lost the conversation', () => { h.leave('c') }],
    ['nothing here counted any more', () => { h.clear() }],
  ])('say nothing of where they went once %s', (_, went) => {
    h.join(h.older('c')!, [message('o1', 5), message('o2', 9)], 5)
    h.open(starts(40, row('c9', 41)), h.asking(), true)
    went()
    h.told(Conversation.decode(channel('c')))
    h.join(h.older('c')!, [message('c9', 41)], 41)
    thread('t', message('t', 7))
    h.open(starts(41, row('c9', 41)), h.asking(), true)
    expect(asks()).toEqual([[], ['t']])
  })

  test('count for the most a conversation keeps, with the threads on their own', () => {
    const full = (rows: number): void => {
      h.open(opening(), h.asking(), false)
      h.join(h.older('c')!, Array.from({ length: rows }, (_, i) => message(`o${i}`, 5 + i / 1000)), 5)
      thread('t', message('t', 2), message('t1', 3, { threadId: 't' }))
      h.open(opening(), h.asking(), true)
    }
    full(998)
    expect(asks()).toEqual([[[expect.any(Number), 'o0']], ['t']])
    full(999)
    expect([ids(), asks()]).toEqual([['c1', 'd1'], [[], []]])
  })

  test('older ones that are here already come as they are now', () => {
    // The windows don't meet: what is here from before is not where the next page starts.
    h.join(h.older('c')!, [message('o1', 3), message('o2', 5)], 1)
    h.open(opening(['c', 'd'], { since: { c: 40, d: 10 }, messages: [{ id: 'c9', conversationId: 'c', text: 'c9', at: 41 }] }), h.asking(), true)
    h.join(h.older('c')!, read([row('o1', 3, { text: 'better' })]), 0)
    expect([ids(), text('o1')]).toEqual([['c9', 'o1'], 'better'])
  })
})
