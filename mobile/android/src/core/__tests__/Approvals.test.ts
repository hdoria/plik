import { describe, expect, test } from 'vitest'
import { Echo, movesApprovals } from '../Approvals'
import { Agent, Conversation, type JSON as Json } from '../Models'
import { AgentReply, ReplyBook } from '../Replies'
import { Event } from '../Wire'

const reply = (more: Record<string, Json> = {}, inside: Record<string, Json> = {}): AgentReply =>
  AgentReply.decode({
    id: 'r', agentId: 'a', conversationId: 'c', requestId: 'm', status: 'done', createdAt: 1, ...more,
    proposal: { id: 'p', tool: 'remember', status: 'pending', text: 'Closed on Monday', createdAt: 1, expiresAt: 9, ...inside },
  })

describe('a proposal that waits', () => {
  test('can be approved, also on a server that says nothing of it', () => {
    expect(reply().held(false)).toBeNull()
    expect(reply({ approvalUnavailable: null }).held(false)).toBeNull()
  })

  test('can only be refused while something it depends on is other than it was, paused or not', () => {
    const held = reply({ approvalUnavailable: true })
    expect(held.held(false)).toBe('changed')
    expect(held.held(true)).toBe('changed')
    // All it would do is still here to be read, and refused.
    expect(held.proposal?.decidable).toBe(true)
  })

  test('can only be refused while agents are paused', () => {
    expect(reply().held(true)).toBe('paused')
  })

  test.each([['has ended', { status: 'done' }], ['is not shown whole here', { alsoTells: 'everyone' }]])('is held by nothing once it %s', (_, inside) => {
    expect(reply({ approvalUnavailable: true }, inside).held(true)).toBeNull()
  })

  test('is another to the ones around it as it is held and as it is free again', () => {
    const [free, held] = [reply(), reply({ approvalUnavailable: true })]
    expect(new Set([free.standsAs(false), free.standsAs(true), held.standsAs(false)]).size).toBe(3)
    expect(reply({ draft: 'So far' }).standsAs(false)).toBe(free.standsAs(false))
  })

  test('goes on held with other words of its reply', () => {
    expect(reply({ approvalUnavailable: true, draft: 'So' }).with({ draft: 'So far' }).held(false)).toBe('changed')
  })
})

describe('the book', () => {
  const book = (...list: AgentReply[]): ReplyBook => {
    const b = new ReplyBook()
    b.open({ available: true, paused: false })
    b.heard('c', list)
    return b
  }

  test('says how the one on an older card is by now, held or free again', () => {
    const [free, held] = [reply(), reply({ approvalUnavailable: true })]
    const b = book(held)
    expect(b.held(free, false)).toBe('changed')
    b.heard('c', [free])
    expect(b.held(held, false)).toBeNull()
    expect(b.held(free, true)).toBe('paused')
  })

  test('knows where one waits, held or not, and forgets it once it ends', () => {
    const b = book(reply({ approvalUnavailable: true }))
    b.heard('d', [reply({ conversationId: 'd' }, { status: 'done' })])
    b.heard('e', [])
    expect(b.waitingIn).toEqual(['c'])
    b.heard('c', [reply({}, { status: 'refused' })])
    expect(b.waitingIn).toEqual([])
  })
})

describe('what may change whether it can be approved, by the page’s rule', () => {
  const agent = (more: Record<string, Json> = {}): Json => ({ id: 'a', name: 'Ana', ...more })
  const channel = (more: Record<string, Json> = {}): Json => ({ id: 'c', kind: 'channel', name: 'team', members: ['a'], people: [{ id: 'me', since: 1 }], ...more })
  const moves = (event: Json, was: { agent?: Json; conversation?: Json } = {}): boolean =>
    movesApprovals(
      Event.decode(event)!,
      was.agent === undefined ? null : Agent.decode(was.agent),
      was.conversation === undefined ? null : Conversation.decode(was.conversation),
    )

  test.each<[string, Json]>([
    ['who is here and what each may do', { type: 'people', people: [] }],
    ['the services', { type: 'connections' }],
    ['the computers', { type: 'agent_computers' }],
    ['the folders', { type: 'docs' }],
  ])('%s', (_, event) => expect(moves(event)).toBe(true))

  test.each<[string, Json]>([
    ['who answers', channel({ answers: 'auto' })],
    ['its lead', channel({ lead: 'a' })],
    ['its agents', channel({ members: [] })],
    ['its people', channel({ people: [{ id: 'me', since: 2 }] })],
    ['whether it is archived', channel({ archived: true })],
  ])('in a channel, %s', (_, conversation) => expect(moves({ type: 'conversation', conversation }, { conversation: channel() })).toBe(true))

  test('a conversation or an agent that was not here', () => {
    expect(moves({ type: 'conversation', conversation: channel() })).toBe(true)
    expect(moves({ type: 'agent', agent: agent() })).toBe(true)
  })

  test('what an agent may do with the wiki', () => {
    expect(moves({ type: 'agent', agent: agent({ wiki: 'none' }) }, { agent: agent() })).toBe(true)
  })

  test.each<[string, Json, { agent?: Json; conversation?: Json }]>([
    ['a message or a read there', { type: 'conversation', conversation: channel({ unread: 3 }) }, { conversation: channel() }],
    ['another name of an agent', { type: 'agent', agent: agent({ name: 'Bia', used: 4 }) }, { agent: agent() }],
    ['the words of a reply', { type: 'agent_draft', conversationId: 'c', replyId: 'r', draft: 'So far' }, {}],
    ['the replies themselves', { type: 'agent_replies', conversationId: 'c', replies: [] }, {}],
    ['a pause, which this phone hears by itself', { type: 'agents_paused', paused: true }, {}],
  ])('not %s', (_, event, was) => expect(moves(event, was)).toBe(false))
})

test('the same words of many cards at once are said once, and again when they come back', () => {
  const said = new Echo()
  expect([said.first('paused', 0), said.first('paused', 0), said.first('paused', 999)]).toEqual([true, false, false])
  expect(said.first('changed', 1000)).toBe(true)
  expect(said.first('paused', 1001)).toBe(true)
  expect(said.first('paused', 2001)).toBe(true)
})
