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

  test('older ones that are here already come as they are now', () => {
    // The windows don't meet: what is here from before is not where the next page starts.
    h.join(h.older('c')!, [message('o1', 3), message('o2', 5)], 1)
    h.open(opening(['c', 'd'], { since: { c: 40, d: 10 }, messages: [{ id: 'c9', conversationId: 'c', text: 'c9', at: 41 }] }), h.asking(), true)
    h.join(h.older('c')!, read([row('o1', 3, { text: 'better' })]), 0)
    expect([ids(), text('o1')]).toEqual([['c9', 'o1'], 'better'])
  })
})
