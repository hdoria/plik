import { describe, expect, test } from 'vitest'
import { InboxBook } from '../InboxBook'
import { Inbox, type JSON, Question, WaitingDocument, WikiChange } from '../Models'
import { countOf, needId, needsOf } from '../Needs'
import { AgentReply } from '../Replies'

// The changes proposed to the wiki, for whoever decides them. The iPhone's app has the same cases (WikiWaitingTests.swift).

const question = { id: 'q1', agentId: 'a', text: 'Which?', state: 'open' }
const inbox = (wiki?: JSON): Inbox => Inbox.decode({ approvals: [], questions: [question], ...(wiki !== undefined && { wiki }) })
const newest: JSON[] = [
  { id: 'w3', at: 30, pages: ['Prices', 'Hours', 'Team'], more: 2, source: 'Minutes of May' },
  { id: 'w2', at: 20, pages: ['Address'], conflict: true },
]

describe('what the server says of them', () => {
  test('comes whole: how many wait, the newest ones and how many are only in the wiki', () => {
    const wiki = inbox({ total: 7, newest }).wiki!
    expect([wiki.total, wiki.others]).toEqual([7, 5])
    expect(wiki.newest.map((c) => ({ ...c }))).toEqual([
      { id: 'w3', at: 30, pages: ['Prices', 'Hours', 'Team'], more: 2, source: 'Minutes of May', conflict: false },
      { id: 'w2', at: 20, pages: ['Address'], more: 0, source: null, conflict: true },
    ])
  })

  test.each([
    ['no field', undefined],
    ['none', { total: 0, newest: [] }],
    ['nothing in it', {}],
    ['a word', 'many'],
    ['a list', [1]],
    ['null', null],
  ])('with %s, nothing of the wiki waits, and the questions stay', (_what, wiki) => {
    const read = inbox(wiki as JSON | undefined)
    expect([read.wiki, read.questions.map((q) => q.id)]).toEqual([null, ['q1']])
  })

  test('one that can’t be read is left out of the list and stays in the number', () => {
    const wiki = inbox({ total: 3, newest: [{ at: 5 }, 'w9', newest[1]!] }).wiki!
    expect([wiki.newest.map((c) => c.id), wiki.total, wiki.others]).toEqual([['w2'], 3, 2])
  })

  test('a number smaller than the list, or none, is the list’s', () => {
    for (const total of [1, undefined]) {
      const wiki = inbox({ newest, ...(total !== undefined && { total }) }).wiki!
      expect([wiki.total, wiki.others]).toEqual([2, 0])
    }
  })
})

describe('among all that waits', () => {
  const asked = [Question.decode(question), Question.decode({ ...question, id: 'q2' })]
  const proposals = AgentReply.list([
    { id: 'r', agentId: 'a', conversationId: 'c', status: 'done', proposal: { id: 'p', tool: 'remember', status: 'pending', createdAt: 1, expiresAt: 9, text: 'x' } },
  ])
  const documents = [WaitingDocument.decode({ doc: { id: 'd1' }, folderPath: [] })]

  test('they are one card, after every question, however many they are, and each one counts', () => {
    const needs = needsOf({ asked, proposals, documents, wiki: inbox({ total: 20, newest }).wiki, limits: [], room: null })
    expect(needs.map(needId)).toEqual(['kq1', 'kq2', 'mr', 'dd1', 'w'])
    expect(countOf(needs)).toBe(24)
  })

  test('without them, nothing is added', () => {
    const needs = needsOf({ asked, proposals, documents, wiki: null, limits: [], room: null })
    expect([needs.map(needId), countOf(needs)]).toEqual([['kq1', 'kq2', 'mr', 'dd1'], 4])
  })
})

describe('who may no longer decide them', () => {
  const open = (): InboxBook => {
    const book = new InboxBook()
    book.asking()
    book.opened(inbox({ total: 2, newest }), 0)
    return book
  }

  test('sees none from when the access changed, not even with an answer from before', () => {
    const book = open()
    const old = book.ask()!
    book.withdraw()
    expect(book.shown?.wiki).toBeNull()
    book.ended(old, inbox({ total: 2, newest }), 0, true)
    expect(book.shown?.wiki).toBeNull()
    book.ended(book.ask()!, inbox(), 0, true)
    expect([book.shown?.wiki, book.shown?.questions.length]).toEqual([null, 1])
  })

  test('sees none after signing out, not even with an answer from before', () => {
    const book = open()
    const old = book.ask()!
    book.left()
    book.ended(old, inbox({ total: 2, newest }), 0, true)
    expect(book.shown).toBeNull()
  })

  test('still sees them when a question leaves', () => {
    const book = open()
    book.dismissed('q1')
    expect([book.shown?.questions, book.shown?.wiki?.total]).toEqual([[], 2])
  })
})

describe('a change', () => {
  const change = (id: string, state: string, at = 1): WikiChange => WikiChange.decode({ id, state, at })

  test('waits until somebody decides it, also when a page changed since', () => {
    for (const state of ['pending', 'conflict']) expect(WikiChange.stillWaiting(change('w1', state))?.id).toBe('w1')
    for (const state of ['applied', 'refused', 'undone']) expect(WikiChange.stillWaiting(change('w1', state))).toBeNull()
    expect(WikiChange.stillWaiting(null)).toBeNull()
  })

  test('is listed with all that wait, the newest first, and once when it went from a list to the other', () => {
    const all = WikiChange.waiting([change('a', 'pending', 1), change('b', 'pending', 3)], [change('c', 'conflict', 2), change('b', 'conflict', 3)])
    expect(all.map((c) => [c.id, c.state])).toEqual([['b', 'conflict'], ['c', 'conflict'], ['a', 'pending']])
  })

  test.each([
    ['pending', 'pending', ['apply', 'refuse']],
    ['conflict', 'pending', ['refuse']],
    ['conflict', 'conflict', ['redo']],
    ['applied', 'applied', ['undo']],
    ['applied', 'pending', []],
    ['refused', 'pending', []],
    ['undone', 'pending', []],
  ])('%s, in the list of %s, is for who administers to decide, and for nobody else', (state, list, may) => {
    expect(change('w1', state).decisions(true, list)).toEqual(may)
    expect(change('w1', state).decisions(false, list)).toEqual([])
  })

  test('on its own screen, is decided as among the ones that wait', () => {
    for (const state of ['pending', 'conflict', 'applied']) expect(change('w1', state).decisions(true)).toEqual(change('w1', state).decisions(true, 'pending'))
  })
})
