import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { type Connection, Connections } from '../../core/Connections'
import { InviteDesk } from '../../core/InviteDesk'
import { InviteDraft, InviteRights } from '../../core/Invites'
import { Conversation, type DecodableLike, decodeWith, type JSON as Json, Message, Routine, WikiPage, WikiVersion } from '../../core/Models'
import { Incoming } from '../../core/Wire'
import { MemoryShelf } from '../../core/AgentMemories'
import { SourcesShelf } from '../../core/RoutineSources'
import { StepsShelf } from '../../core/RoutineSteps'
import { RoutineWebhookDesk } from '../../core/RoutineWebhook'
import { AgentReply } from '../../core/Replies'
import { SignInDesk } from '../../core/SignInDesk'
import { askedState } from '../../core/Questions'
import type { Look } from '../../core/Preferences'
import { ImportDesk } from '../../core/AgentTransfer'
import { t } from '../../ui/L10n'
import { endingWords } from '../../ui/ProposalEnding'
import { Notifications } from '../Notifications'
import type { Server } from '../Servers'
import { Refusal, Store } from '../Store'

/**
 * The replies, the proposals, the inbox and the invites between the Store and the server: what goes up (each call and its
 * parameters) and what the news that comes down changes. The Link is the only thing invented.
 */
const { erased, line, Refused, Timeout } = vi.hoisted(() => ({
  erased: [] as string[],
  line: { call: (_method: string, _params: unknown): unknown => null, hear: (_: unknown): unknown => null },
  Refused: class extends Error {
    readonly offline = false
    constructor(readonly why: string, readonly code: string | null = null) { super(why) }
  },
  Timeout: class {},
}))
vi.mock('expo-crypto', () => import('./phone'))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: async () => null, setItem: async () => {} } }))
vi.mock('../../ui/L10n', () => ({ t: (x: string, ...with_: unknown[]) => [x, ...with_].join('|'), L10n: { isEnglish: false } }))
vi.mock('../Notifications', () => ({ Notifications: { liveServer: null, token: async () => null, watchToken: () => () => {}, leave: async () => {} } }))
vi.mock('../Offline', () => ({
  eraseOffline: (id: string) => erased.push(id),
  Offline: class {
    pending = []
    chatPins = () => new Set<string>()
    favorites = () => []
    muted = () => []
    places = () => null
    savePlaces() {}
    recent = () => null
    cache() {}
    conversations = () => new Set<string>()
    leave() {}
    reset() {}
  },
}))
vi.mock('../../core/Link', () => ({
  Link: class {
    static Failure = { Refused, SignedOut: class {}, Offline: class {}, Timeout }
    incoming = (hear: (i: unknown) => unknown) => {
      line.hear = hear
      return () => {}
    }
    viewing = async () => true
    comeBack = () => false
    stop() {}
    finishSignIn = async (back: unknown) => line.call('GET connectors/callback', back)
    async call(method: string, a?: unknown, b?: DecodableLike<unknown>) {
      const typed = typeof a === 'function' || typeof (a as { decode?: unknown } | undefined)?.decode === 'function'
      const type = typed ? (a as DecodableLike<unknown>) : b
      const answer = (await line.call(method, typed ? {} : (a ?? {}))) as Json
      return type === undefined ? answer : decodeWith(answer, type)
    }
  },
}))

/** What leaves in doubt whether something was done: neither is the server's no. */
const DOUBTS: [string, () => Error, boolean][] = [
  ['no answer', () => new Error('the line fell'), true],
  ['a server that failed', () => new Refused('The server could not answer.', 'failed'), false],
]

const reply = (id: string, status: string, more: Record<string, Json> = {}): Record<string, Json> => ({
  id, agentId: 'a', conversationId: 'c', requestId: 'm1', status, createdAt: 1, ...more,
})
const question = (id: string): Json => ({ id, conversationId: 'c', agentId: 'a', text: id, state: 'open', createdAt: 1 })
const inbox = (...ids: string[]): Json => ({ approvals: [], questions: ids.map(question) })

let server: { agents: Json; replies: Json; inbox: Json; methods: string[] | undefined; calls: [string, unknown][]; role?: string; settings: Record<string, Json>; postgres: Record<string, Json>; snapshot: Record<string, Json>; answers: Record<string, Json> }
let store: Store

const asked = (method: string): unknown[] => server.calls.filter(([name]) => name === method).map(([, params]) => params)
const news = async (event: Json): Promise<void> => {
  await line.hear(Incoming.parse('message', JSON.stringify({ event })))
}
const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
const waiting = (): string[] => store.asked.map((q) => q.id)

async function live(): Promise<void> {
  store = new Store({ id: 's', origin: 'http://localhost', pin: null } as Server, 'test')
  store.start()
  await line.hear({ kind: 'hello', client: 'x' })
  await settled()
  expect(store.phase).toBe('live')
}

beforeEach(async () => {
  server = {
    agents: [{ id: 'a', name: 'Ana' }],
    replies: [],
    inbox: inbox('q1'),
    methods: ['agentReplies', 'cancelAgentReply', 'cancelQuestion', 'continueAgentReply', 'inbox', 'retryAgentReply'],
    calls: [],
    snapshot: {},
    answers: {},
    settings: { workspaceName: 'Me', theme: 'light', language: 'pt', paused: false, workspacePicture: 'data:image/png;base64,CC' },
    postgres: {},
  }
  line.call = (method, params) => {
    server.calls.push([method, params])
    if (method === 'snapshot') {
      return {
        you: 'me',
        people: [{ id: 'me', name: 'Me', ...(server.role && { role: server.role }) }],
        agents: server.agents,
        conversations: [{ id: 'c', kind: 'channel', name: 'team', members: ['a'] }],
        inbox: server.inbox,
        settings: { ...server.settings },
        postgres: { agents: { service: 'available', manage: false }, ...server.postgres, ...(server.methods && { methods: server.methods }) },
        ...server.snapshot,
      }
    }
    if (method === 'agentReplies') return server.replies
    if (method === 'inbox') return server.inbox
    return server.answers[method] ?? null
  }
  await live()
})

test('a fresh snapshot unlocks pending words and a role change erases them immediately', async () => {
  server.methods?.push('saveSkill', 'beginFormSave', 'skillMade', 'listSkills')
  server.role = 'owner'
  server.answers = { beginFormSave: `form1:${Date.now()}:${crypto.randomUUID()}`, listSkills: [] }
  let stored = ''
  const vault = { read: () => stored, write: (text: string) => { stored = text }, invalidate: () => { stored = '' } }
  const restart = async () => {
    store.stop()
    store = new Store({ id: 's', origin: 'http://localhost', pin: null } as Server, 'test', undefined, vault)
    expect(store.skillDesk(null).form.body).toBe('')
    store.start()
    await line.hear({ kind: 'hello', client: 'x' })
    await settled()
    return store.skillDesk(null)
  }
  const first = await restart()
  first.edit(f => f.with({ name: 'review', body: 'First', description: 'Review' }))
  expect(stored).toBe('')
  expect(await first.save()).toBe(false)
  first.edit(f => f.with({ body: 'Latest' }))
  expect(stored).toContain('Latest')
  store.close()
  expect(first.draft.valid()).toBe(false)
  expect(stored).toContain('Latest')
  const next = await restart()
  expect(next.form.body).toBe('Latest')
  await news({ type: 'people', people: [{ id: 'me', name: 'Me', role: 'member' }], former: [] })
  expect(next.draft.valid()).toBe(false)
  expect(stored).toBe('')
  expect(await next.save('retry')).toBe(false)
  expect(asked('saveSkill')).toHaveLength(1)
})

describe('archiving a thread', () => {
  const root = { id: 'root', conversationId: 'c', at: 1, text: 'Plan' }
  const reply = { id: 'reply', conversationId: 'c', at: 2, text: 'Here', threadId: root.id }
  const marked = { ...root, threadArchivedAt: 3 }
  beforeEach(async () => {
    server.methods?.push('archiveThread', 'threadMessages')
    server.snapshot = { conversations: [{ id: 'c', kind: 'dm' }], messages: [root, reply] }
    await store.reload()
  })

  test.each(DOUBTS)('checks the thread after %s and keeps it readable in a direct conversation', async (_, error) => {
    const call = line.call
    line.call = (method, params) => {
      const result = call(method, params)
      if (method === 'archiveThread') throw error()
      return result
    }
    server.answers.threadMessages = [marked, reply]
    await store.archiveThread(store.messageById(root.id)!, true)
    expect(asked('archiveThread')).toEqual([{ rootId: root.id, archived: true }])
    expect(asked('threadMessages')).toEqual([{ rootId: root.id }])
    expect(store.rows('c', null).map(m => m.id)).toEqual(['root'])
    expect(store.rows('c', 'root').map(m => m.id)).toEqual(['root', 'reply'])
    expect(store.problem).toBeNull()
    await news({ type: 'message_changed', message: root })
    expect(store.rows('c', null).map(m => m.id)).toEqual(['root', 'reply'])
  })

  test('checks a lost archive answer without merging just the root', async () => {
    server.postgres.historyPages = true
    await store.reload()
    const call = line.call
    line.call = (method, params) => {
      const result = call(method, params)
      if (method === 'archiveThread') throw new Timeout()
      if (method !== 'threadMessages') return result
      const author = { kind: 'person', id: 'me' }
      if (asked(method).length === 1) return { messages: [{ ...marked, author }], next: root.id }
      expect(store.messageById(root.id)?.threadArchivedAt).toBeNull()
      return { messages: [{ ...reply, author }] }
    }
    await store.archiveThread(store.messageById(root.id)!, true)
    expect(asked('threadMessages')).toEqual([{ rootId: root.id, cursor: '' }, { rootId: root.id, cursor: root.id }])
    expect(store.messageById(root.id)?.threadArchivedAt).toBe(3)
    expect(store.problem).toBeNull()
  })

  test('says why the server refused without reading again', async () => {
    line.call = () => { throw new Refused('Gone') }
    await store.archiveThread(store.messageById(root.id)!, true)
    expect(store.problem).toBe('Gone')
    expect(store.messageById(root.id)?.threadArchivedAt).toBeNull()
  })

  test.each(['timeout', 'refusal', 'lost access'])('after a snapshot while waiting for %s', async (answer) => {
    let finish = () => {}
    const call = line.call
    line.call = (method, params) => {
      if (method === 'archiveThread') return new Promise((_, reject) => {
        finish = () => reject(answer === 'timeout' ? new Timeout() : new Refused('Gone'))
      })
      return call(method, params)
    }
    server.answers.threadMessages = [root, reply]
    const done = store.archiveThread(store.messageById(root.id)!, true)
    await settled()
    if (answer === 'lost access') await news({ type: 'conversation_removed', id: 'c' })
    await store.reload()
    expect(store.messageById(root.id)).not.toBeNull()
    finish()
    await done
    expect(asked('threadMessages')).toEqual(answer === 'timeout' ? [{ rootId: root.id }] : [])
    expect(store.problem).toBe(answer === 'lost access' ? null : answer === 'refusal' ? 'Gone' : t('Não deu para confirmar a alteração na thread.'))
  })

  test.each([false, true])('a new snapshot takes precedence over a late confirmation read, already archived: %s', async (archived) => {
    let finish = () => {}
    const call = line.call
    line.call = (method, params) => {
      if (method === 'archiveThread') throw new Timeout()
      if (method === 'threadMessages') return new Promise(resolve => { finish = () => resolve([marked, reply]) })
      return call(method, params)
    }
    const done = store.archiveThread(store.messageById(root.id)!, true)
    await settled()
    server.snapshot = { conversations: [{ id: 'c', kind: 'dm' }], messages: [archived ? { ...marked, threadArchivedAt: 5 } : root, reply] }
    await store.reload()
    finish()
    await done
    expect(store.messageById(root.id)?.threadArchivedAt).toBe(archived ? 5 : null)
    expect(store.problem).toBe(archived ? null : t('Não deu para confirmar a alteração na thread.'))
  })

  test('a new sign-in to the same conversation ignores a late refusal', async () => {
    let finish = () => {}
    const call = line.call
    line.call = (method, params) => {
      if (method === 'archiveThread') return new Promise((_, reject) => { finish = () => reject(new Refused('Gone')) })
      return call(method, params)
    }
    const done = store.archiveThread(store.messageById(root.id)!, true)
    await settled()
    await line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })
    expect(store.phase).toBe('signedOut')
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
    expect(store.phase).toBe('live')
    expect(store.messageById(root.id)).not.toBeNull()
    finish()
    await done
    expect(store.problem).toBeNull()
    expect(asked('threadMessages')).toEqual([])
  })

  test('drops a late answer after losing the conversation', async () => {
    let finish = () => {}
    const call = line.call
    line.call = (method, params) => {
      if (method === 'archiveThread') throw new Timeout()
      if (method === 'threadMessages') return new Promise(resolve => { finish = () => resolve([marked]) })
      return call(method, params)
    }
    const done = store.archiveThread(store.messageById(root.id)!, true)
    await settled()
    await news({ type: 'conversation_removed', id: 'c' })
    finish()
    await done
    expect(store.messageById(root.id)).toBeNull()
    expect(store.problem).toBeNull()
  })
})

describe('the replies', () => {
  test('are read when their conversation opens, and again after each snapshot while it is on screen', async () => {
    expect(asked('agentReplies')).toEqual([])
    server.replies = [reply('r1', 'running')]
    store.opened('c')
    await settled()
    expect(asked('agentReplies')).toEqual([{ conversationId: 'c' }])
    expect(store.goingReplies('c', null).map((r) => r.id)).toEqual(['r1'])

    server.replies = [reply('r2', 'failed')]
    await store.reload()
    await settled()
    expect(asked('agentReplies')).toHaveLength(2)
    expect(store.goingReplies('c', null)).toEqual([])
    expect(store.replyAttempts('c', null).map((r) => r.id)).toEqual(['r2'])
  })

  test('change with the news that comes down', async () => {
    await news({ type: 'agent_replies', conversationId: 'c', replies: [reply('r1', 'running')] })
    expect(store.goingReplies('c', null).map((r) => r.id)).toEqual(['r1'])
    await news({ type: 'agent_replies', conversationId: 'c', replies: [reply('r1', 'cancelled')] })
    expect(store.goingReplies('c', null)).toEqual([])
    expect(store.replyAttempts('c', null).map((r) => r.id)).toEqual(['r1'])
  })

  test('say what keeps the lead of a channel from answering while the line is up, and are read again once another way of answering is chosen', async () => {
    const channel = { id: 'c', kind: 'channel', name: 'loja', members: ['a'] }
    await news({ type: 'conversation', conversation: { ...channel, answers: 'lead', lead: 'a' } })
    server.replies = [reply('o1', 'failed', { picked: 'lead', reason: 'plan-limit', leadOut: true })]
    store.opened('c')
    await settled()
    expect([store.leadOut('c', null)?.id, store.leadOut('c', 't')]).toEqual(['o1', null])
    expect([store.replyAttempts('c', null), store.replyOver('c', null)]).toEqual([[], null])
    await line.hear({ kind: 'down' })
    expect(store.leadOut('c', null)).toBeNull()

    await store.reload()
    await settled()
    expect(store.leadOut('c', null)?.id).toBe('o1')
    server.replies = []
    await news({ type: 'conversation', conversation: { ...channel, answers: 'mention' } })
    await settled()
    expect(store.leadOut('c', null)).toBeNull()
  })

  test('are stopped, tried again and continued by their id, each by its own method', async () => {
    await news({ type: 'agent_replies', conversationId: 'c', replies: [reply('r1', 'running'), reply('r2', 'failed'), reply('r3', 'done', { truncated: true })] })
    const [failed, cut] = store.replyAttempts('c', null)
    await store.stopReply(store.goingReplies('c', null)[0]!)
    expect(asked('cancelAgentReply')).toEqual([{ id: 'r1' }])

    await store.attemptReply(failed!, '  shorter ')
    await store.attemptReply(failed!, ' \n')
    expect(asked('retryAgentReply')).toEqual([{ id: 'r2', note: 'shorter' }, { id: 'r2' }])
    expect(asked('continueAgentReply')).toEqual([])

    await store.attemptReply(cut!, 'not taken here')
    expect(asked('continueAgentReply')).toEqual([{ id: 'r3' }])
    expect(asked('retryAgentReply')).toHaveLength(2)
  })

  test('offer only what this server answers', async () => {
    const all = [reply('r1', 'running'), reply('r2', 'failed'), reply('r3', 'done', { truncated: true })]
    server.methods = ['agentReplies', 'retryAgentReply']
    await store.reload()
    await news({ type: 'agent_replies', conversationId: 'c', replies: all })
    // It is at work all the same: only its Stop goes (Replies.tsx).
    expect(store.goingReplies('c', null).map((r) => r.id)).toEqual(['r1'])
    expect(store.serves('cancelAgentReply')).toBe(false)
    expect(store.replyAttempts('c', null).map((r) => r.id)).toEqual(['r2'])

    server.methods = []
    await store.reload()
    store.opened('c')
    await settled()
    expect(asked('agentReplies')).toEqual([])
  })

  test('one repeated on another device is no longer this one to repeat', async () => {
    await news({ type: 'agent_replies', conversationId: 'c', replies: [reply('r1', 'failed')] })
    const [open] = store.replyAttempts('c', null)
    expect(store.attemptGone(open!)).toBe(false)
    await news({ type: 'agent_replies', conversationId: 'c', replies: [reply('r2', 'running')] })
    expect(store.attemptGone(open!)).toBe(true)
    // The line went: nothing says so yet, and what was being typed stays.
    await line.hear({ kind: 'down' })
    expect(store.attemptGone(open!)).toBe(false)
  })
})

describe('another go at a run, when its routine is changed, turned off or deleted', () => {
  const ended = (more: Record<string, Json> = {}): Json => [
    reply('r2', 'failed', { reason: 'timeout', ...more }), reply('r1', 'done', { truncated: true, agentId: 'b', ...more }),
  ]
  const offered = (): string[] => store.replyAttempts('c', null).map((r) => r.id)

  test('goes at once from the conversation on screen, with nobody asking for it', async () => {
    server.replies = ended()
    store.opened('c')
    await settled()
    expect(offered()).toEqual(['r2', 'r1'])
    const open = store.replyAttempts('c', null)[0]!

    server.replies = ended({ attemptUnavailable: true })
    await news({ type: 'routines_changed' })
    await settled()
    expect(offered()).toEqual([])
    expect(store.replyOver('c', null)?.id).toBe('r2')
    // The sheet that was already open says so too.
    expect(store.attemptGone(open)).toBe(true)
    expect(asked('retryAgentReply')).toEqual([])
    expect(asked('continueAgentReply')).toEqual([])
  })

  test('stays when the change was to another routine, and nothing is read for a conversation that is not on screen', async () => {
    server.replies = ended()
    await news({ type: 'routines_changed' })
    await settled()
    expect(asked('agentReplies')).toEqual([])
    store.opened('c')
    await settled()
    await news({ type: 'routines_changed' })
    await settled()
    expect(asked('agentReplies')).toHaveLength(2)
    expect(offered()).toEqual(['r2', 'r1'])
  })

  test('goes also when the news comes while the replies are being read', async () => {
    const answers = held('agentReplies')
    store.opened('c')
    await settled()
    await news({ type: 'routines_changed' })
    await settled()
    answers[0]!(ended())
    await settled()
    expect(answers).toHaveLength(2)
    answers[1]!(ended({ attemptUnavailable: true }))
    await settled()
    expect(offered()).toEqual([])
    expect(store.replyOver('c', null)?.id).toBe('r2')
  })

  test('goes also when the news comes while the whole state is on its way', async () => {
    server.replies = ended()
    store.opened('c')
    await settled()
    const answers = held('snapshot')
    void store.reload()
    await settled()
    server.replies = ended({ attemptUnavailable: true })
    await news({ type: 'routines_changed' })
    await settled()
    answers[0]!({ you: 'me', postgres: { methods: server.methods!, agents: { service: 'available' } }, conversations: [{ id: 'c', kind: 'channel', name: 'team', members: ['a'] }] })
    await settled()
    expect(offered()).toEqual([])
  })
})

/** The iPhone's Store does the same (Methods.test.ts). */
describe('the replies, when news only says that they may be others now', () => {
  type Read = { bring: (body: Json) => void; fail: () => void }
  let reads: Record<'c' | 'd', Read[]>
  const access = (): Promise<void> => news({ type: 'agent_access', access: { service: 'available', manage: false } })
  const of = (conversationId: string, id: string, status: string): Json => [reply(id, status, { conversationId })]
  const going = (conversationId: string): string[] => store.goingReplies(conversationId, null).map((r) => r.id)
  const out = (): Promise<void> => line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null }) as Promise<void>

  beforeEach(async () => {
    server.snapshot = { conversations: ['c', 'd'].map((id) => ({ id, kind: 'channel', name: id, members: ['a'] })) }
    await store.reload()
    reads = { c: [], d: [] }
    const others = line.call
    line.call = (method, params) => {
      const answer = others(method, params)
      if (method !== 'agentReplies') return answer
      return new Promise((bring, no) => { reads[(params as { conversationId: 'c' | 'd' }).conversationId].push({ bring, fail: () => no(new Error('the line fell')) }) })
    }
  })

  test('ten changes of access in a row read each conversation twice at most, and a slow one holds no other', async () => {
    store.opened('c')
    store.opened('d')
    for (let i = 0; i < 10; i++) await access()
    await settled()
    expect([reads.c.length, reads.d.length]).toEqual([1, 1])
    reads.d[0]!.bring(of('d', 'before', 'running'))
    await settled()
    expect([reads.c.length, reads.d.length]).toEqual([1, 2])
    reads.d[1]!.bring(of('d', 'after', 'running'))
    await settled()
    expect(going('d')).toEqual(['after'])
    reads.c[0]!.bring(of('c', 'before', 'running'))
    await settled()
    reads.c[1]!.bring(of('c', 'after', 'running'))
    await settled()
    expect(going('c')).toEqual(['after'])
    expect([reads.c.length, reads.d.length]).toEqual([2, 2])
    // Nothing is left on its way: the next change reads at once.
    await access()
    expect([reads.c.length, reads.d.length]).toEqual([3, 3])
  })

  test('one that fails is followed by the one asked for meanwhile, and by no other', async () => {
    store.opened('c')
    await access()
    reads.c[0]!.fail()
    await settled()
    expect(reads.c).toHaveLength(2)
    reads.c[1]!.fail()
    await settled()
    expect(reads.c).toHaveLength(2)
    await access()
    expect(reads.c).toHaveLength(3)
  })

  test('whether one stopped is told by a read from after it was asked, not by the one on its way', async () => {
    store.opened('c')
    const others = line.call
    line.call = (method, params) => {
      const answer = others(method, params)
      if (method === 'cancelAgentReply') throw new Error('the line fell')
      return answer
    }
    let stopped = false
    void store.stopReply(AgentReply.decode(reply('r1', 'running'))).then(() => { stopped = true })
    await settled()
    expect(reads.c).toHaveLength(2)
    reads.c[0]!.bring(of('c', 'r1', 'running'))
    await settled()
    expect([store.problem, stopped]).toEqual([null, false])
    reads.c[1]!.bring(of('c', 'r1', 'cancelled'))
    await settled()
    expect(going('c')).toEqual([])
    reads.c[2]!.bring(of('c', 'r1', 'cancelled'))
    await settled()
    expect([store.problem, stopped, reads.c.length]).toEqual([null, true, 3])
  })

  test('how a decision ended is told by a read from after it, also when the one on its way never answers', async () => {
    const proposing = (status: string): Json => [reply('r1', 'done', { proposal: { id: 'p1', tool: 'remember', status, state: status, text: 'x', createdAt: 1, expiresAt: 9 } })]
    server.methods = [...server.methods!, 'decideApproval']
    await store.reload()
    await news({ type: 'agent_replies', conversationId: 'c', replies: proposing('pending') })
    store.opened('c')
    await access()
    expect(reads.c).toHaveLength(1)
    let ended: unknown = 'deciding'
    void store.decideProposal(store.proposals('c')[0]!, true).then((end) => { ended = end })
    await settled()
    expect(reads.c).toHaveLength(2)
    expect(ended).toBe('deciding')
    reads.c[1]!.bring(proposing('done'))
    await settled()
    expect(ended).toMatchObject({ id: 'p1', status: 'done' })
  })

  test('nothing more is read of a conversation this person lost, and one that comes back is read at once', async () => {
    store.opened('c')
    await access()
    await news({ type: 'conversation_removed', id: 'c' })
    const back = (): Promise<void> => news({ type: 'conversation', conversation: { id: 'c', kind: 'channel', name: 'c', members: ['a'], people: [{ id: 'me', since: 1 }] } })
    await back()
    await settled()
    expect(reads.c).toHaveLength(2)
    // The one from before is dropped, and neither goes again nor ends the wait for the new one.
    reads.c[0]!.bring(of('c', 'old', 'running'))
    await settled()
    await access()
    expect([going('c'), reads.c.length]).toEqual([[], 2])
    await news({ type: 'conversation_removed', id: 'c' })
    reads.c[1]!.bring(of('c', 'old', 'running'))
    await settled()
    expect([going('c'), reads.c.length]).toEqual([[], 2])
  })

  test.each([['signing out', out], ['going to another server', async () => { store.close() }]])('nothing more is read after %s, and what was on its way is dropped', async (_, leave) => {
    store.opened('c')
    await access()
    await leave()
    reads.c[0]!.bring(of('c', 'old', 'running'))
    await settled()
    expect([going('c'), reads.c.length]).toEqual([[], 1])
  })

  test('one from before the line came back, that never answered, holds none after it', async () => {
    store.opened('c')
    await access()
    await line.hear({ kind: 'down' })
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
    expect(reads.c).toHaveLength(2)
    await access()
    reads.c[0]!.fail()
    await settled()
    expect(reads.c).toHaveLength(2)
    reads.c[1]!.bring(of('c', 'now', 'running'))
    await settled()
    expect([going('c'), reads.c.length]).toEqual([['now'], 3])
  })
})

describe("a routine's run that found nothing new", () => {
  const request = (more: Record<string, Json> = {}): Json => ({ id: 'm1', conversationId: 'c', author: { kind: 'routine', id: 'daily' }, text: 'Any news?', at: 1, ...more })

  test('marks its request as soon as the server says so, and no other', async () => {
    const before = store.revision
    await news({ type: 'message', message: request() })
    await news({ type: 'message', message: request({ id: 'm2', at: 2 }) })
    expect(store.messageById('m1')?.noNews).toBe(false)
    await vi.waitFor(() => expect(store.revision).toBeGreaterThan(before))
    const seen = store.revision
    await news({ type: 'message_changed', message: request({ noNews: true }) })
    // The screen redraws with it, as with any change to a message.
    await vi.waitFor(() => expect(store.revision).toBeGreaterThan(seen))
    expect(store.timeline('c').map((m) => [m.id, m.noNews, m.text])).toEqual([['m1', true, 'Any news?'], ['m2', false, 'Any news?']])
  })

  test('comes marked with the whole state, also one from before the run ended', async () => {
    server.snapshot = { messages: [request({ noNews: true })] }
    await store.reload()
    expect(store.messageById('m1')?.noNews).toBe(true)

    server.snapshot = {}
    const answers = held('snapshot')
    void store.reload()
    await settled()
    await news({ type: 'message_changed', message: request({ noNews: true }) })
    answers[0]!({ you: 'me', conversations: [{ id: 'c', kind: 'channel', name: 'team' }], messages: [request()] })
    await settled()
    expect(store.messageById('m1')?.noNews).toBe(true)
  })
})

test('what was asked for before signing out does not reach the next session', async () => {
  const late: Record<string, (body: Json) => void> = {}
  const others = line.call
  line.call = (method, params) => {
    const answer = others(method, params)
    return method === 'agentReplies' || method === 'inbox' ? new Promise((bring) => { late[method] = bring }) : answer
  }
  store.opened('c')
  await news({ type: 'inbox' })
  expect(Object.keys(late).sort()).toEqual(['agentReplies', 'inbox'])
  const old = { ...late }

  await line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })
  expect(store.phase).toBe('signedOut')
  line.call = others
  server.replies = [reply('new', 'running')]
  server.inbox = inbox('q-new')
  await line.hear({ kind: 'hello', client: 'y' })
  await settled()
  old.agentReplies!([reply('old', 'running')])
  old.inbox!(inbox('q-old'))
  await settled()
  expect(store.goingReplies('c', null).map((r) => r.id)).toEqual(['new'])
  expect(waiting()).toEqual(['q-new'])
})

describe('a reply while it is written', () => {
  const writing = (draft?: string): Json => reply('r1', 'running', draft === undefined ? {} : { draft })
  const told = (...replies: Json[]): Promise<void> => news({ type: 'agent_replies', conversationId: 'c', replies })
  const wrote = (draft: string, replyId = 'r1'): Promise<void> => news({ type: 'agent_draft', conversationId: 'c', replyId, draft })
  const answer = (text: string): Promise<void> =>
    news({ type: 'message', message: { id: 'm2', conversationId: 'c', author: { kind: 'agent', id: 'a' }, text, at: 2 } })
  const words = (): string => store.live(store.goingReplies('c', null)[0]!).text
  const going = (): string[] => store.goingReplies('c', null).map((r) => r.id)

  test('each draft takes the place of the one before, and only the row that shows it redraws', async () => {
    await told(writing())
    await settled()
    const live = store.live(store.goingReplies('c', null)[0]!)
    let screens = 0
    const shown: string[] = []
    const stops = [store.subscribe(() => { screens++ }), live.subscribe(() => { shown.push(live.text) })]
    await wrote('Good')
    await wrote('Good morning')
    // Asked again from the start.
    await wrote('')
    await wrote('Hello')
    await settled()
    for (const stop of stops) stop()
    expect(shown).toEqual(['Good', 'Good morning', '', 'Hello'])
    expect(screens).toBe(0)
    expect(asked('inbox')).toHaveLength(1)
  })

  test('its agent is at work, there and nowhere else, until it ends', async () => {
    await told(writing())
    expect(store.workingIn('c')).toEqual(['a'])
    expect(store.workingIn('other')).toEqual([])
    expect(store.isWorking('a')).toBe(true)
    await told(reply('r1', 'done'))
    expect(store.working).toEqual([])
    expect(store.isWorking('a')).toBe(false)
  })

  test("goes as its message comes, and what was asked before the message doesn't bring it back", async () => {
    await told(writing())
    await wrote('Good')
    const answers: ((body: Json) => void)[] = []
    const others = line.call
    line.call = (method, params) => {
      const now = others(method, params)
      return method === 'agentReplies' ? new Promise((bring) => answers.push(bring)) : now
    }
    // This read goes out while it is written, and its answer comes after the message.
    store.opened('c')
    await settled()
    await answer('Good morning')
    expect(store.timeline('c').map((m) => m.text)).toEqual(['Good morning'])
    expect(going()).toEqual([])
    expect(store.working).toEqual([])

    answers[0]!([writing('Good')])
    await settled()
    expect(going()).toEqual([])
    // The message may answer someone else, so the server is asked again.
    expect(answers).toHaveLength(2)
    answers[1]!([reply('r1', 'done')])
    await settled()
    await wrote('Good morn')
    expect(going()).toEqual([])
    await told(reply('r1', 'done'))
    expect(going()).toEqual([])
  })

  test('leaves the screen with its message, before the server is asked again', async () => {
    await told(writing())
    // The messages redraw the screens at most ten times a second: this one takes the turn of the next.
    await news({ type: 'message', message: { id: 'm3', conversationId: 'c', author: { kind: 'human', id: 'me' }, text: 'Hurry', at: 2 } })
    const others = line.call
    line.call = (method, params) => (method === 'agentReplies' ? new Promise(() => {}) : others(method, params))
    const screens: string[][] = []
    const stop = store.subscribe(() => { screens.push(going()) })
    await answer('Good morning')
    await settled()
    stop()
    expect(screens[0]).toEqual([])
  })

  test('shows the words a read brings, in its row and on the screens', async () => {
    await told(writing('Good'))
    await settled()
    const live = store.live(store.goingReplies('c', null)[0]!)
    const shown: string[] = []
    let screens = 0
    const stops = [live.subscribe(() => { shown.push(live.text) }), store.subscribe(() => { screens++ })]
    server.replies = [writing('Good morning'), reply('r2', 'pending')]
    store.opened('c')
    await settled()
    for (const stop of stops) stop()
    expect(shown).toEqual(['Good morning'])
    expect(screens).toBeGreaterThan(0)
    expect(going()).toEqual(['r2', 'r1'])
  })

  test("goes on when an earlier message of its agent is edited", async () => {
    await answer('So')
    await told(writing())
    await wrote('Good')
    server.calls = []
    await news({ type: 'message_changed', message: { id: 'm2', conversationId: 'c', author: { kind: 'agent', id: 'a' }, text: 'Good morning', at: 2 } })
    expect(store.messageById('m2')?.text).toBe('Good morning')
    expect([going(), words(), store.workingIn('c')]).toEqual([['r1'], 'Good', ['a']])
    expect(asked('agentReplies')).toEqual([])
  })

  test('comes back when the message was the answer to someone else', async () => {
    await told(writing())
    server.replies = [writing()]
    await answer('For another person')
    await settled()
    expect(going()).toEqual(['r1'])
  })

  test('after the line drops, shows its words once and whole', async () => {
    store.opened('c')
    await told(writing())
    await wrote('Good')
    await line.hear({ kind: 'down' })
    expect(going()).toEqual([])
    expect(store.working).toEqual([])

    server.replies = [writing('Good morning, all')]
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
    expect(words()).toBe('Good morning, all')
    await wrote('Good morning, all of you')
    expect(words()).toBe('Good morning, all of you')
  })

  test('that ended while the line was down is at work no more', async () => {
    await told(writing())
    await wrote('Good')
    await line.hear({ kind: 'down' })
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
    expect(store.phase).toBe('live')
    expect(going()).toEqual([])
    expect(store.isWorking('a')).toBe(false)
  })

  test('news that comes behind a snapshot waits for it to be in place', async () => {
    let bring = (_: Json): void => {}
    const others = line.call
    line.call = (method, params) => {
      const now = others(method, params) as Json
      return method === 'snapshot' ? new Promise((done) => { bring = () => done(now) }) : now
    }
    const reload = store.reload()
    await settled()
    const synced = line.hear({ kind: 'synced' }) as Promise<void>
    const behind = synced.then(() => told(writing('New')))
    bring(null)
    await Promise.all([reload, behind])
    expect(going()).toEqual(['r1'])
    expect(words()).toBe('New')
  })
})

describe('the inbox', () => {
  test('a question is dismissed by the message that asked it, and leaves with the news of its reply', async () => {
    expect(waiting()).toEqual(['q1'])
    await store.dismissQuestion(store.asked[0]!)
    expect(asked('cancelQuestion')).toEqual([{ messageId: 'q1' }])

    server.inbox = inbox()
    await news({ type: 'agent_replies', conversationId: 'c', replies: [reply('r1', 'done')] })
    await settled()
    expect(waiting()).toEqual([])
  })

  test('a new question arrives with the news of its reply', async () => {
    server.inbox = inbox('q1', 'q2')
    await news({ type: 'agent_replies', conversationId: 'c', replies: [reply('r1', 'done')] })
    await settled()
    expect(waiting().sort()).toEqual(['q1', 'q2'])
  })

  test('news of it without a body asks for another read, and never empties it', async () => {
    const others = line.call
    let bring = (_: Json): void => {}
    line.call = (method, params) => {
      others(method, params)
      return new Promise((answer) => { bring = answer })
    }
    await news({ type: 'inbox' })
    await settled()
    expect(waiting()).toEqual(['q1'])
    bring(inbox('q1', 'q2'))
    await settled()
    expect(asked('inbox')).toHaveLength(1)
    expect(waiting().sort()).toEqual(['q1', 'q2'])
  })

  test('news of it with a body is taken as it is', async () => {
    await news({ type: 'inbox', inbox: inbox('q3') })
    await settled()
    expect(waiting()).toEqual(['q3'])
    expect(asked('inbox')).toEqual([])
  })

  test('what a reply is reading or writing now is no reason to read it', async () => {
    await news({ type: 'agent_replies', conversationId: 'c', replies: [reply('r1', 'running')] })
    await settled()
    expect(asked('inbox')).toHaveLength(1)
    await news({ type: 'agent_replies', conversationId: 'c', replies: [reply('r1', 'running', { step: { kind: 'wiki' } })] })
    await news({ type: 'agent_replies', conversationId: 'c', replies: [reply('r1', 'running', { step: { kind: 'wiki' }, draft: 'So' })] })
    await settled()
    expect(asked('inbox')).toHaveLength(1)
    await news({ type: 'agent_replies', conversationId: 'c', replies: [reply('r1', 'done')] })
    await settled()
    expect(asked('inbox')).toHaveLength(2)
  })

  test('a burst of news is one read on its way and one more at the end, whose answer stands', async () => {
    const answers: ((body: Json) => void)[] = []
    const others = line.call
    line.call = (method, params) => {
      const answer = others(method, params)
      return method === 'inbox' ? new Promise((bring) => answers.push(bring)) : answer
    }
    for (let i = 0; i < 6; i++) await news({ type: 'agent_replies', conversationId: 'c', replies: [reply(`r${i}`, 'done')] })
    await settled()
    expect(asked('inbox')).toHaveLength(1)
    answers[0]!(inbox('q2'))
    await settled()
    expect(asked('inbox')).toHaveLength(2)
    answers[1]!(inbox('q3'))
    await settled()
    expect(waiting()).toEqual(['q3'])
    expect(asked('inbox')).toHaveLength(2)
  })

  test('a read that fails leaves what is here, and the next news reads again', async () => {
    const others = line.call
    line.call = (method, params) => {
      others(method, params)
      throw new Refused('not now')
    }
    await news({ type: 'inbox' })
    await settled()
    expect(waiting()).toEqual(['q1'])
    line.call = others
    server.inbox = inbox('q2')
    await news({ type: 'inbox' })
    await settled()
    expect(waiting()).toEqual(['q2'])
  })
})

/** Holds the answers of one method, to bring each when the test says. */
function held(method: string): ((body: Json) => void)[] {
  const bring: ((body: Json) => void)[] = []
  const others = line.call
  line.call = (name, params) => {
    const answer = others(name, params)
    return name === method ? new Promise((done) => bring.push(done)) : answer
  }
  return bring
}
/** The server refuses one method, until it's undone. */
function refusing(method: string): () => void {
  const others = line.call
  line.call = (name, params) => {
    const answer = others(name, params)
    if (name === method) throw new Refused('not now')
    return answer
  }
  return () => { line.call = others }
}

const channel: Record<string, Json> = { id: 'c', kind: 'channel', name: 'team', members: ['a'] }
const routine = (id: string, more: Record<string, Json> = {}): Record<string, Json> => ({
  id, name: id, agentId: 'a', conversationId: 'c', prompt: 'Do it', enabled: true, schedule: { kind: 'daily', at: '09:00' }, ...more,
})

describe('the routines', () => {
  const listed = (): string[] => store.routines.map((r) => r.id).sort()
  beforeEach(async () => {
    server.methods = [...server.methods!, 'listRoutines']
    server.snapshot = { routines: [routine('r1'), routine('r2', { agentId: 'b', conversationId: 'd' })] }
    server.answers.listRoutines = [routine('r3')]
    await store.reload()
    server.calls = []
  })

  test.each<[string, Json]>([
    ['people', { type: 'people', people: [{ id: 'me', name: 'Me', role: 'owner' }, { id: 'other', name: 'Other' }] }],
    ['agent access', { type: 'agent_access', access: { service: 'available', manage: false } }],
    ['channel audience', { type: 'conversation', conversation: { ...channel, people: [{ id: 'me', since: 1 }] } }],
  ])('hides a pending edit until the list confirms access after a change to %s', async (_, event) => {
    server.methods?.push('saveRoutine')
    server.role = 'owner'
    await store.reload()
    const draft = store.formDrafts.form('routine', 'r1')
    draft.send({ kind: 'routine', name: 'First', agentId: 'a', place: 'c', prompt: 'Private', model: null, enabled: true, once: false, time: 540, days: [1] }, null, { conversation: 'c' })
    expect(draft.get()?.current.name).toBe('First')
    const answers = held('listRoutines')
    await news(event)
    expect(draft.get()).toBeUndefined()
    expect(store.formDrafts.has('routine', 'r1')).toBe(false)
    answers[0]!([routine('r1')])
    await settled()
    expect(store.formDrafts.form('routine', 'r1').get()?.current.name).toBe('First')
    await news({ type: 'agent_access', access: { service: 'available', manage: false } })
    answers[1]!([])
    await settled()
    store.routines = [Routine.decode(routine('r1'))]
    expect(store.formDrafts.has('routine', 'r1')).toBe(false)
  })

  test('are read again when the server says they changed', async () => {
    await news({ type: 'routines_changed' })
    await settled()
    expect(asked('listRoutines')).toEqual([{}])
    expect(listed()).toEqual(['r3'])
  })

  test('many changes are one read on its way and one more at the end, whose answer stands', async () => {
    const answers = held('listRoutines')
    for (let i = 0; i < 6; i++) await news({ type: 'routines_changed' })
    await settled()
    answers[0]!([routine('old')])
    await settled()
    expect(asked('listRoutines')).toHaveLength(2)
    answers[1]!([routine('new')])
    await settled()
    expect(listed()).toEqual(['new'])
    expect(asked('listRoutines')).toHaveLength(2)
  })

  test('leave with the access that showed them, before the read that brings what is left', async () => {
    const answers = held('listRoutines')
    await news({ type: 'conversation_removed', id: 'd' })
    expect(listed()).toEqual(['r1'])
    // Asked before the next change: whoever reads it now would see what was lost.
    await news({ type: 'people', people: [{ id: 'me', name: 'Me' }] })
    expect(listed()).toEqual([])
    answers[0]!([routine('r1')])
    await settled()
    expect(listed()).toEqual([])
    answers[1]!([routine('r3')])
    await settled()
    expect(listed()).toEqual(['r3'])
  })

  test('go with an agent put away, a channel that closed and an access to agents that changed', async () => {
    held('listRoutines')
    await news({ type: 'agent', agent: { id: 'a', name: 'Ana', archived: true } })
    expect(listed()).toEqual(['r2'])
    await store.reload()
    expect(listed()).toEqual(['r1', 'r2'])
    await news({ type: 'conversation', conversation: { ...channel, people: [{ id: 'me', since: 1 }] } })
    expect(listed()).toEqual(['r2'])
    await news({ type: 'agent_access', access: { service: 'available', manage: false } })
    expect(listed()).toEqual([])
  })

  test('as they are by now are asked for, and said not to have come when no answer does', async () => {
    const now = async (): Promise<string[]> => (await store.routinesNow()).map((r) => r.id)
    expect(await now()).toEqual(['r3'])
    refusing('listRoutines')
    await expect(now()).rejects.toBeInstanceOf(Refusal)
  })

  test('are reread from a fresh snapshot when the server does not offer listRoutines', async () => {
    server.snapshot = { ...server.snapshot, postgres: null }
    await store.reload()
    server.calls = []
    expect((await store.routinesNow()).map((r) => r.id).sort()).toEqual(['r1', 'r2'])
    expect(server.calls).toEqual([['snapshot', {}]])
  })

  test('are not read for a message that was read or an agent that only changed its words', async () => {
    await news({ type: 'conversation', conversation: { ...channel, unread: 3, topic: 'new' } })
    await news({ type: 'agent', agent: { id: 'a', name: 'Ana Maria' } })
    await settled()
    expect(asked('listRoutines')).toEqual([])
    expect(listed()).toEqual(['r1', 'r2'])
  })

  test('stay when the read fails, unless an access changed: then the whole state is asked for', async () => {
    const back = refusing('listRoutines')
    await news({ type: 'routines_changed' })
    await settled()
    expect(listed()).toEqual(['r1', 'r2'])
    expect(asked('snapshot')).toEqual([])

    server.snapshot = { routines: [routine('r1')] }
    await news({ type: 'people', people: [{ id: 'me', name: 'Me' }] })
    await settled()
    expect(asked('snapshot')).toHaveLength(1)
    expect(listed()).toEqual(['r1'])
    back()
  })

  test('a read from before signing out brings nothing to whoever signs in next', async () => {
    const answers = held('listRoutines')
    await news({ type: 'routines_changed' })
    await line.hear(Incoming.parse('message', JSON.stringify({ notify: { title: '', body: 'signed-out' } })))
    expect(store.phase).toBe('signedOut')
    server.snapshot = { routines: [] }
    await line.hear({ kind: 'hello', client: 'y' })
    answers[0]!([routine('r1')])
    await settled()
    expect(listed()).toEqual([])
  })

  test('news that comes while the whole state is on its way is read after it', async () => {
    const answers = held('snapshot')
    void store.reload()
    await settled()
    await news({ type: 'routines_changed' })
    await settled()
    expect(listed()).toEqual(['r3'])
    // From before the change.
    answers[0]!({ you: 'me', routines: [routine('r1')], postgres: { methods: server.methods! } })
    await settled()
    expect(listed()).toEqual(['r3'])
  })

  test('a whole state from before an access changed brings none back, and is asked for again when the read fails', async () => {
    const answers = held('snapshot')
    void store.reload()
    await settled()
    refusing('listRoutines')
    await news({ type: 'people', people: [{ id: 'me', name: 'Me' }] })
    const postgres = { methods: server.methods! }
    // From before the change.
    answers[0]!({ you: 'me', routines: [routine('r1')], postgres })
    await settled()
    expect(listed()).toEqual([])
    expect(answers).toHaveLength(2)
    answers[1]!({ you: 'me', routines: [routine('r2')], postgres })
    await settled()
    expect(listed()).toEqual(['r2'])
    // The read that fails doesn't ask for it for ever.
    expect(answers).toHaveLength(2)
  })

  test('an older server, which sends each one whole, is not asked', async () => {
    server.methods = undefined
    await store.reload()
    await news({ type: 'people', people: [{ id: 'me', name: 'Me' }] })
    await settled()
    expect(asked('listRoutines')).toEqual([])
    expect(listed()).toEqual(['r1', 'r2'])
  })
})

describe('the inbox, with an access that changed', () => {
  test('is read again with the documents, the people, the access to agents and a conversation that went', async () => {
    const events: Record<string, Json>[] = [
      { type: 'docs' }, { type: 'people', people: [{ id: 'me', name: 'Me' }] },
      { type: 'agent_access', access: { service: 'available', manage: false } }, { type: 'conversation_removed', id: 'x' },
    ]
    for (const event of events) {
      server.calls = []
      await news(event)
      await settled()
      expect(asked('inbox'), String(event.type)).toHaveLength(1)
    }
  })

  test('leaves at once, as on the page, and comes back with the read', async () => {
    const lost: Record<string, Json>[] = [
      { type: 'people', people: [{ id: 'me', name: 'Me' }] }, { type: 'agent_access', access: { service: 'available', manage: false } },
      { type: 'conversation_removed', id: 'x' },
    ]
    const answers = held('inbox')
    for (const event of lost) {
      expect([waiting(), store.inboxKnown], String(event.type)).toEqual([['q1'], true])
      await news(event)
      expect([waiting(), store.inboxKnown], String(event.type)).toEqual([[], false])
      answers.pop()!(inbox('q1'))
      await settled()
    }
    expect([waiting(), store.inboxKnown]).toEqual([['q1'], true])
  })

  test('is not known until an answer from after the last change', async () => {
    const answers = held('inbox')
    await news({ type: 'people', people: [{ id: 'me', name: 'Me' }] })
    await news({ type: 'conversation_removed', id: 'x' })
    answers[0]!(inbox('q1'))
    await settled()
    expect([waiting(), store.inboxKnown]).toEqual([[], false])
    answers[1]!(inbox('q2'))
    await settled()
    expect([waiting(), store.inboxKnown]).toEqual([['q2'], true])
  })

  test('stays empty when the read fails, until the whole state comes', async () => {
    const answers = held('snapshot')
    refusing('inbox')
    await news({ type: 'people', people: [{ id: 'me', name: 'Me' }] })
    await settled()
    expect([waiting(), store.inboxKnown]).toEqual([[], false])
    expect(answers).toHaveLength(1)
    answers[0]!({ you: 'me', inbox: inbox('q2'), postgres: { methods: server.methods! } })
    await settled()
    expect([waiting(), store.inboxKnown]).toEqual([['q2'], true])
  })

  test('is not brought back by a whole state from before the change', async () => {
    const states = held('snapshot')
    void store.reload()
    await settled()
    const answers = held('inbox')
    await news({ type: 'people', people: [{ id: 'me', name: 'Me' }] })
    states[0]!({ you: 'me', inbox: inbox('q1'), postgres: { methods: server.methods! } })
    await settled()
    expect([waiting(), store.inboxKnown]).toEqual([[], false])
    answers[0]!(inbox('q1'))
    await settled()
    answers[1]!(inbox())
    await settled()
    expect([waiting(), store.inboxKnown]).toEqual([[], true])
  })

  test('a question that is open waits, without its buttons, and closes only once it is known to be gone', async () => {
    const now = (): string => askedState(store.asked, 'q1', store.inboxKnown)
    const answers = held('inbox')
    expect(now()).toBe('open')
    await news({ type: 'people', people: [{ id: 'me', name: 'Me' }] })
    expect(now()).toBe('unknown')
    answers[0]!(inbox('q1'))
    await settled()
    expect(now()).toBe('open')
    await news({ type: 'conversation_removed', id: 'x' })
    expect(now()).toBe('unknown')
    answers[1]!(inbox('q2'))
    await settled()
    expect(now()).toBe('over')
  })

  test('a change to documents alone leaves it as it is until the read', async () => {
    held('inbox')
    await news({ type: 'docs' })
    expect([waiting(), store.inboxKnown]).toEqual([['q1'], true])
  })
})

test('a conversation silenced shows as one only while the server sends notices to silence', async () => {
  store.muted = ['c']
  expect(store.silenced('c')).toBe(false)
  server.methods = [...server.methods!, 'setPush']
  await store.reload()
  expect([store.silenced('c'), store.silenced('other')]).toEqual([true, false])
  expect(store.muted).toEqual(['c'])
})

describe('the registration for notifications', () => {
  const after = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
  const asks = (): number => asked('setPush').length
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(Notifications, 'token').mockResolvedValue('T')
    vi.stubGlobal('fetch', async () => Response.json({ handle: 'sealed' }))
    server.methods = [...server.methods!, 'setPush']
  })
  afterEach(() => {
    store.close()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  test.each(DOUBTS)('is tried again after %s, and no more than four times', async (_what, doubt) => {
    const others = line.call
    line.call = (name, params) => {
      const answer = others(name, params)
      if (name === 'setPush') throw doubt()
      return answer
    }
    await store.reload()
    await after(0)
    expect(asks()).toBe(1)
    await after(5_000)
    expect(asks()).toBe(2)
    await after(30_000)
    await after(120_000)
    expect([asks(), store.pushReady]).toEqual([4, false])
    await after(3_600_000)
    expect(asks()).toBe(4)
  })

  test('is done once the server takes it, and over when it says no', async () => {
    const others = line.call
    let no = true
    line.call = (name, params) => {
      const answer = others(name, params)
      if (name !== 'setPush') return answer
      if (no) throw new Refused('Not here.')
      return { on: true }
    }
    await store.reload()
    await after(600_000)
    expect([asks(), store.pushReady]).toEqual([1, false])
    no = false
    store.registerPush()
    await after(0)
    expect([asks(), store.pushReady]).toEqual([2, true])
  })
})

describe('the inbox, when a read fails or a time is over', () => {
  /** What the server sends, with this long left for each question. */
  const timed = (left: Record<string, number>): Json => ({
    approvals: [],
    questions: Object.entries(left).map(([id, ms]) => ({ ...(question(id) as object), deadlineAt: 5_000_000 + ms })),
    refreshInMs: Math.min(...Object.values(left)),
  })
  const after = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
  const reads = (): number => asked('inbox').length

  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => {
    store.close()
    vi.useRealTimers()
  })

  test('a question dismissed leaves, also with the reads that follow failing, and they are tried again', async () => {
    const serves = refusing('inbox')
    const dismissing = store.dismissQuestion(store.asked[0]!)
    await news({ type: 'agent_replies', conversationId: 'c', replies: [reply('r1', 'done')] })
    await dismissing
    await after(0)
    expect([waiting(), reads()]).toEqual([[], 1])
    await after(1_999)
    expect(reads()).toBe(1)
    await after(1)
    expect(reads()).toBe(2)
    await after(3_999)
    expect(reads()).toBe(2)
    serves()
    server.inbox = inbox('q2')
    await after(1)
    expect([waiting(), reads()]).toEqual([['q2'], 3])
    await after(600_000)
    expect(reads()).toBe(3)
  })

  test('a read from before it was dismissed does not bring it back', async () => {
    const answers = held('inbox')
    await news({ type: 'inbox' })
    await store.dismissQuestion(store.asked[0]!)
    answers[0]!(inbox('q1', 'q2'))
    await after(0)
    expect(waiting()).toEqual(['q2'])
  })

  test('one the server refuses to dismiss stays', async () => {
    refusing('cancelQuestion')
    await expect(store.dismissQuestion(store.asked[0]!)).rejects.toMatchObject({ why: 'not now' })
    expect(waiting()).toEqual(['q1'])
  })

  test('two taps dismiss once, each question on its own, and both hear how it ended', async () => {
    await news({ type: 'inbox', inbox: inbox('q1', 'q2') })
    const [q1, q2] = ['q1', 'q2'].map((id) => store.asked.find((q) => q.id === id)!)
    const answers = held('cancelQuestion')
    const taps = [store.dismissQuestion(q1!), store.dismissQuestion(q1!), store.dismissQuestion(q2!)]
    expect(asked('cancelQuestion')).toEqual([{ messageId: 'q1' }, { messageId: 'q2' }])
    answers[1]!(null)
    await taps[2]
    expect(waiting()).toEqual(['q1'])
    void store.dismissQuestion(q1!)
    expect(asked('cancelQuestion')).toHaveLength(2)
    answers[0]!(null)
    await Promise.all(taps)
    expect(waiting()).toEqual([])
  })

  const signOut = (): unknown => line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })
  const signIn = async (): Promise<void> => {
    await line.hear({ kind: 'hello', client: 'y' })
    await after(0)
    expect([store.phase, waiting()]).toEqual(['live', ['q1']])
  }

  test.each([
    ['taken', null],
    ['refused', new Refused('late')],
    ['without an answer', new Timeout()],
  ])('one dismissed before signing out, then %s, changes nothing in the next session', async (_how, failure) => {
    const answers = held('cancelQuestion')
    const dismissing = store.dismissQuestion(store.asked[0]!)
    await signOut()
    await signIn()
    answers[0]!((failure === null ? null : Promise.reject(failure)) as Json)
    const ended = await dismissing // not refused: there is no one to tell
    expect([waiting(), store.problem, store.notice]).toEqual([['q1'], null, null])
    expect(ended).toBe(false)
    // Nor later: a read of this session still brings it.
    await news({ type: 'inbox', inbox: inbox('q1', 'q2') })
    expect(waiting().sort()).toEqual(['q1', 'q2'])
  })

  const ANSWERS: [string, string, () => Promise<boolean>, string][] = [
    ['an answer', 'answerQuestion', () => store.answer(store.asked[0]!, 'Tomorrow'), ''],
    ['an option', 'answerDecision', () => store.answerDecision('q1', 0, null), 'Não consegui guardar a resposta.'],
    ['the options sent', 'submitDecisions', () => store.submitDecisions('q1'), 'Não consegui enviar as respostas.'],
  ]
  test.each(ANSWERS.flatMap(([what, method, ask]) => [
    [what, 'taken', method, ask, null] as const,
    [what, 'refused', method, ask, new Refused('late')] as const,
    [what, 'without an answer', method, ask, new Timeout()] as const,
  ]))('%s before signing out, then %s, says nothing to the next session', async (_what, _how, method, ask, failure) => {
    const answers = held(method)
    const asking = ask()
    await signOut()
    await signIn()
    answers[0]!((failure === null ? null : Promise.reject(failure)) as Json)
    expect(await asking).toBe(false)
    expect([waiting(), store.problem, store.notice]).toEqual([['q1'], null, null])
  })

  test.each(ANSWERS)('%s refused in the same session is still told, in the server’s words', async (_what, method, ask, failed) => {
    refusing(method)
    if (failed === '') await expect(ask()).rejects.toMatchObject({ why: 'not now' })
    else {
      expect(await ask()).toBe(true)
      expect(store.problem).toBe(`${failed} not now`)
    }
  })

  test('the next session dismisses the same question by itself, and its second tap waits for its own first', async () => {
    const answers = held('cancelQuestion')
    const old = store.dismissQuestion(store.asked[0]!)
    await signOut()
    await signIn()
    const q1 = store.asked[0]!
    const taps = [store.dismissQuestion(q1)]
    expect(asked('cancelQuestion')).toHaveLength(2)
    answers[0]!(null)
    await old
    expect(waiting()).toEqual(['q1'])
    taps.push(store.dismissQuestion(q1))
    expect(asked('cancelQuestion')).toHaveLength(2)
    answers[1]!(null)
    expect(await Promise.all(taps)).toEqual([true, true])
    expect(waiting()).toEqual([])
  })

  test('nothing is tried while the line is out, and the next one brings the whole state', async () => {
    refusing('inbox')
    await news({ type: 'inbox' })
    await after(0)
    expect(reads()).toBe(1)
    await line.hear({ kind: 'down' })
    await after(600_000)
    expect(reads()).toBe(1)
    server.inbox = inbox('q5')
    await line.hear({ kind: 'hello', client: 'y' })
    await after(600_000)
    expect([waiting(), reads()]).toEqual([['q5'], 1])
  })

  test('a question whose time is over leaves by itself, whatever the phone’s date says', async () => {
    await news({ type: 'inbox', inbox: timed({ q1: 5_000, q2: 60_000 }) })
    const redraws = vi.fn()
    store.subscribe(redraws)
    vi.setSystemTime(Date.now() + 999_999_999)
    await after(4_999)
    expect(waiting().sort()).toEqual(['q1', 'q2'])
    expect(redraws).not.toHaveBeenCalled()
    server.inbox = timed({ q2: 55_000 })
    await after(2)
    expect([waiting(), reads()]).toEqual([['q2'], 1])
    expect(redraws).toHaveBeenCalled()
  })

  test('it leaves without the line too, and as the app comes back from a sleep', async () => {
    await news({ type: 'inbox', inbox: timed({ q1: 5_000, q2: 60_000, q3: 900_000 }) })
    await line.hear({ kind: 'down' })
    await after(5_001)
    expect(waiting().sort()).toEqual(['q2', 'q3'])
    refusing('snapshot')
    store.pause()
    vi.setSystemTime(Date.now() + 120_000)
    store.resume()
    expect(waiting()).toEqual(['q3'])
    await after(0)
    expect([waiting(), reads()]).toEqual([['q3'], 0])
  })

  test.each([['signing out', () => line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })], ['leaving this Tucano', () => store.stop()]])(
    'after %s, nothing that was waiting for its turn goes', async (_what, leave) => {
      await news({ type: 'inbox', inbox: timed({ q1: 5_000 }) })
      refusing('inbox')
      await news({ type: 'inbox' })
      await after(0)
      expect([reads(), vi.getTimerCount()]).toEqual([1, 1])
      await leave()
      expect(vi.getTimerCount()).toBe(0)
      await after(600_000)
      expect(reads()).toBe(1)
    })

  test('a read that fails after signing out leaves nothing to try in the next session', async () => {
    const answers = held('inbox')
    await news({ type: 'inbox' })
    await line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })
    server.inbox = inbox('new')
    await line.hear({ kind: 'hello', client: 'y' })
    answers[0]!('not an inbox')
    await after(600_000)
    expect([waiting(), reads()]).toEqual([['new'], 1])
  })
})

describe('the people and the pictures', () => {
  test("a person's picture comes and goes without the others", async () => {
    await news({ type: 'people', people: [{ id: 'me', name: 'Me' }, { id: 'p', name: 'Pat', picture: 'data:image/png;base64,AA' }] })
    await news({ type: 'person_picture', id: 'me', picture: 'data:image/png;base64,BB' })
    expect(store.people.map((p) => p.picture)).toEqual(['data:image/png;base64,BB', 'data:image/png;base64,AA'])
    await news({ type: 'person_picture', id: 'p', picture: null })
    expect(store.people.map((p) => p.picture)).toEqual(['data:image/png;base64,BB', null])
  })

  test("the company's comes and goes, and a person's own settings leave it alone", async () => {
    await news({ type: 'workspace_picture', picture: 'data:image/png;base64,CC' })
    await news({ type: 'settings', settings: { workspaceName: 'Acme', theme: 'dark' } })
    expect([store.settings.workspaceName, store.settings.workspacePicture]).toEqual(['Acme', 'data:image/png;base64,CC'])
    await news({ type: 'workspace_picture', picture: null })
    expect(store.settings.workspacePicture).toBeNull()
  })
})

describe('the messages', () => {
  const message = (id: string, more: Record<string, Json> = {}): Record<string, Json> => ({
    id, conversationId: 'c', author: { kind: 'person', id: 'me' }, text: id, at: 1, ...more,
  })

  test('one edited changes where it is, and one that is not here stays out', async () => {
    await news({ type: 'message', message: message('m1') })
    await news({ type: 'message_changed', message: message('m1', { text: 'better' }) })
    await news({ type: 'message_changed', message: message('m9') })
    expect([...store.messages.values()].map((m) => m.text)).toEqual(['better'])
  })

  test('one taken back says so, without its files, and what was asked on it is read again', async () => {
    server.snapshot = { messages: [message('m1')], artifacts: [{ id: 'f', messageId: 'm1', conversationId: 'c', name: 'a.pdf' }] }
    await store.reload()
    expect(store.artifactsOf('m1')).toHaveLength(1)
    server.calls = []
    await news({ type: 'message_changed', message: message('m1', { text: '', deletedAt: 5 }) })
    await settled()
    expect(store.messageById('m1')?.text).toBe('Mensagem apagada')
    expect(store.artifactsOf('m1')).toEqual([])
    expect(asked('inbox')).toHaveLength(1)
  })

  describe('whose files an administrator took away to make room', () => {
    const file = (id: string, messageId: string): Json => ({ id, messageId, conversationId: 'c', name: `${id}.pdf` })
    const files = (): string[] => store.artifacts.map((a) => a.id)

    test('lose them at once, in every list, and keep their words and how many went', async () => {
      server.snapshot = { messages: [message('m1'), message('m2')], artifacts: [file('f1', 'm1'), file('f2', 'm1'), file('f3', 'm2')] }
      await store.reload()
      expect(store.artifactsOf('m1')).toHaveLength(2)
      server.calls = []
      await news({ type: 'message_changed', message: message('m1', { filesRemoved: 2 }) })
      await settled()
      expect([store.artifactsOf('m1'), files()]).toEqual([[], ['f3']])
      expect([store.messageById('m1')?.text, store.messageById('m1')?.filesRemoved]).toEqual(['m1', 2])
      // Nothing that waits for the person was on those files.
      expect(asked('inbox')).toHaveLength(0)
    })

    test('lose them from the lists when the message is not here', async () => {
      server.snapshot = { artifacts: [file('f1', 'far'), file('f2', 'm2')] }
      await store.reload()
      await news({ type: 'message_changed', message: message('far', { filesRemoved: 1 }) })
      expect([store.messageById('far'), files()]).toEqual([null, ['f2']])
      // And the list is the same one when none of them was in it.
      const same = store.artifacts
      await news({ type: 'message_changed', message: message('other', { filesRemoved: 1 }) })
      expect(store.artifacts).toBe(same)
    })

    test.each([['an answer', { kind: 'agent', id: 'a' }], ["a person's message", { kind: 'person', id: 'p' }]])('keep the ones the server still sends with %s', async (_who, author) => {
      const from = (more: Record<string, Json>): Record<string, Json> => message('m1', { author, ...more })
      server.snapshot = { messages: [from({ attachments: [file('f1', 'm1'), file('f2', 'm1')] })], artifacts: [file('f1', 'm1'), file('f2', 'm1')] }
      await store.reload()
      await news({ type: 'message_changed', message: from({ attachments: [file('f2', 'm1')], filesRemoved: 1 }) })
      expect([store.artifactsOf('m1').map((a) => a.id), files()]).toEqual([['f2'], ['f2']])
    })

    test('and one that only changed, on a server that does not say it, keeps them all', async () => {
      server.snapshot = { messages: [message('m1')], artifacts: [file('f1', 'm1')] }
      await store.reload()
      await news({ type: 'message_changed', message: message('m1', { text: 'better' }) })
      expect([store.artifactsOf('m1').map((a) => a.id), store.messageById('m1')?.filesRemoved]).toEqual([['f1'], null])
    })
  })

  describe('that bring their files, on a server that lists none', () => {
    const file = (id: string, messageId: string, more: Record<string, Json> = {}): Record<string, Json> => ({ id, agentId: '', messageId, conversationId: 'c', kind: 'image', name: `${id}.png`, title: `${id}.png`, ...more })
    const from = (id: string, files: Json[], more: Record<string, Json> = {}): Record<string, Json> => message(id, { text: '', attachments: files, ...more })
    const every = (): string[] => store.allFiles.map((a) => a.id)
    const of = (id: string): string[] => store.artifactsOf(id).map((a) => a.id)

    test.each([
      ['mine', { kind: 'person', id: 'me' }],
      ["someone else's", { kind: 'person', id: 'p' }],
      ["an agent's", { kind: 'agent', id: 'a' }],
    ])('show them in the conversation and in every list: %s', async (_whose, author) => {
      server.snapshot = { messages: [from('m1', [file('f1', 'm1'), file('f2', 'm1')], { author })], artifacts: [] }
      await store.reload()
      expect([of('m1'), every()]).toEqual([['f1', 'f2'], ['f1', 'f2']])
      await news({ type: 'message', message: from('m2', [file('f3', 'm2')], { author, at: 2, text: 'with words' }) })
      expect([of('m2'), every()]).toEqual([['f3'], ['f3', 'f1', 'f2']])
    })

    test('and no file twice, nor one of another message or conversation', async () => {
      server.snapshot = {
        messages: [from('m1', [file('f1', 'm1'), file('x', 'm9'), file('y', 'm1', { conversationId: 'else' })])],
        artifacts: [file('f0', 'm0'), file('f1', 'm1')],
      }
      await store.reload()
      expect([of('m1'), every()]).toEqual([['f1'], ['f0', 'f1']])
      await news({ type: 'artifact', artifact: file('f1', 'm1') })
      await news({ type: 'message', message: from('m1', [file('f1', 'm1')]) })
      expect(every()).toEqual(['f0', 'f1'])
    })

    test('with the ones of an older page, once it comes', async () => {
      server.answers.olderMessages = { messages: [from('old', [file('f0', 'old')], { at: 1 })], since: 0 }
      server.snapshot = { since: { c: 10 }, messages: [from('m1', [file('f1', 'm1')], { at: 10 })], artifacts: [] }
      await store.reload()
      await store.loadOlder('c')
      expect([of('old'), every()]).toEqual([['f0'], ['f1', 'f0']])
    })

    test('lose them as they are taken back, deleted for good, or taken away to make room', async () => {
      server.snapshot = { messages: ['m1', 'm2', 'm3'].map((id) => from(id, [file(`${id}a`, id), file(`${id}b`, id)])), artifacts: [] }
      await store.reload()
      await news({ type: 'message_changed', message: from('m1', [file('m1b', 'm1')], { filesRemoved: 1 }) })
      expect([of('m1'), every()]).toEqual([['m1b'], ['m1b', 'm2a', 'm2b', 'm3a', 'm3b']])
      // At once, though the lists are told of a burst together.
      await news({ type: 'message_changed', message: from('m2', [file('m2a', 'm2')], { deletedAt: 5 }) })
      expect([of('m2'), every()]).toEqual([[], ['m1b', 'm3a', 'm3b']])
      await news({ type: 'messages_removed', ids: ['m3'] })
      expect([of('m3'), every()]).toEqual([[], ['m1b']])
    })

    test('and the list stays the same one while no file comes or goes', async () => {
      server.snapshot = { messages: [from('m1', [file('f1', 'm1')])], artifacts: [] }
      await store.reload()
      const same = store.allFiles
      await news({ type: 'message', message: message('m2') })
      await news({ type: 'message_changed', message: message('m2', { text: 'better' }) })
      await news({ type: 'message', message: message('m3', { author: { kind: 'agent', id: 'a' } }) })
      expect(store.allFiles).toBe(same)
    })

    test('an older server that lists them goes on as it was, and one deleted for good leaves its list', async () => {
      server.snapshot = { messages: [message('m1'), message('m2')], artifacts: [file('f2', 'm2'), file('f1', 'm1')] }
      await store.reload()
      expect([of('m1'), every()]).toEqual([['f1'], ['f2', 'f1']])
      await news({ type: 'messages_removed', ids: ['m1'], artifacts: ['f1'] })
      expect([of('m1'), every()]).toEqual([[], ['f2']])
    })

    // It says which files went: one that another message still shows stays, and a version that isn't shown may come back.
    test('and there, a message that gives its place to another version keeps its files, for when it is back', async () => {
      server.snapshot = { messages: [message('m1'), message('m2')], artifacts: [file('f2', 'm2'), file('f1', 'm1')] }
      await store.reload()
      await news({ type: 'messages_removed', ids: ['m2'], artifacts: [] })
      expect(store.messageById('m2')).toBeNull()
      expect(every()).toEqual(['f2', 'f1'])
      await news({ type: 'message', message: message('m2') })
      expect([of('m2'), every()]).toEqual([['f2'], ['f2', 'f1']])
    })
  })

  test("a thread's summary is replaced by a newer one only", async () => {
    await news({ type: 'message', message: message('m1', { threadSummary: { text: 'first', until: 1, at: 10 } }) })
    await news({ type: 'thread_summary', conversationId: 'c', rootId: 'm1', summary: { text: 'late', until: 1, at: 9 } })
    expect(store.messageById('m1')?.threadSummary).toBe('first')
    await news({ type: 'thread_summary', conversationId: 'c', rootId: 'm1', summary: { text: 'second', until: 2, at: 11 } })
    expect(store.messageById('m1')?.threadSummary).toBe('second')
  })
})

describe('a deleted agent', () => {
  test('leaves its channels, which nothing else says', async () => {
    await news({ type: 'agent', agent: { id: 'a', name: 'Ana', archived: true, deleted: true } })
    expect(store.conversation('c')?.members).toEqual([])
  })
})

/**
 * What each action sends, name and parameters. The server's side of them was run on PostgreSQL when this was written: a
 * change here has to be one it takes (src/shared/rpc.ts, src/core/postgres).
 */
describe('what goes up', () => {
  /** The calls since the store was live, without the reads that the news asks for. */
  const sent = (): [string, unknown][] => server.calls.filter(([name]) => name !== 'snapshot')

  test('a routine turned on or off goes with its schedule, and without what this server has no place for', async () => {
    server.snapshot = { routines: [routine('r1', { scope: 'channel', nextAt: 5 })] }
    await store.reload()
    const r = store.routines[0]!
    await store.setEnabled(r, false)
    await store.run(r)
    await store.watch(r, true)
    await store.removeRoutine(r.id)
    expect(sent()).toEqual([
      ['saveRoutine', { routine: { id: 'r1', name: 'r1', agentId: 'a', conversationId: 'c', prompt: 'Do it', enabled: false, schedule: { kind: 'daily', at: '09:00' } } }],
      ['runRoutine', { id: 'r1' }],
      ['watchRoutine', { id: 'r1', on: true }],
      ['removeRoutine', { id: 'r1' }],
    ])
  })

  const kept = { id: 'k1', text: 'x', confirmedAt: 5 }
  const mine = { id: 'r1', agentId: 'a', conversationId: 'c', requestId: 'm1', status: 'running', createdAt: 1 }
  const buttons: { method: string; act: () => Promise<void>; done: () => void; failed: string }[] = [
    { method: 'saveRoutine', act: () => store.setEnabled(store.routines[0]!, false), done: () => { server.snapshot = { ...server.snapshot, routines: [routine('r1', { enabled: false })] } }, failed: 'Não consegui desligar a rotina.' },
    { method: 'watchRoutine', act: () => store.watch(store.routines[0]!, true), done: () => { server.snapshot = { ...server.snapshot, routines: [routine('r1', { watchers: ['me'] })] } }, failed: 'Não consegui mudar o aviso.' },
    { method: 'forgetMemory', act: () => store.forget(store.memories[0]!), done: () => { server.snapshot = { ...server.snapshot, memories: [{ ...kept, state: 'forgotten' }] } }, failed: 'Não consegui esquecer.' },
    { method: 'purgeMemory', act: () => store.perform('purgeMemory', { id: 'k1' }, 'Não.', { kind: 'purge', id: 'k1' }), done: () => { server.snapshot = { ...server.snapshot, memories: [] } }, failed: 'Não.' },
    { method: 'cancelAgentReply', act: () => store.stopReply(AgentReply.decode(mine)), done: () => { server.replies = [{ ...mine, status: 'cancelled' }] }, failed: 'Não consegui parar.' },
    { method: 'wikiRunReview', act: () => store.runWikiReview(), done: () => {}, failed: 'Não consegui começar a revisão.' },
  ]
  describe.each(DOUBTS)('a button with %s', (_, failure) => {
    test.each(buttons)('$method says nothing once what it asked for is there, and else that nobody can tell', async ({ method, act, done, failed }) => {
      server.snapshot = { routines: [routine('r1', { enabled: true })], memories: [kept] }
      server.replies = [mine]
      await store.reload()
      store.you = 'me'
      const others = line.call
      let answer: () => Json = () => { throw failure() }
      line.call = (name, params) => { const said = others(name, params); return name === method ? answer() : said }
      const told = 'Não deu para saber se deu certo. Confira antes de tentar de novo.'
      await act()
      expect(store.problem).toBe(told)
      // Nothing goes up again by itself.
      expect(asked(method)).toHaveLength(1)
      store.problem = null
      answer = () => { done(); throw failure() }
      await act()
      expect(store.problem).toBe(method === 'wikiRunReview' ? told : null)
      store.problem = null
      answer = () => { throw new Refused('Not now.') }
      await act()
      expect(store.problem).toBe(`${failed} Not now.`)
      expect(asked(method)).toHaveLength(3)
    })
  })

  test('a button without an answer is not told by what was here before, when nothing can be read', async () => {
    server.snapshot = { memories: [{ ...kept, state: 'forgotten' }] }
    await store.reload()
    line.call = () => { throw new Error('the line fell') }
    await store.forget(store.memories[0]!)
    expect(store.problem).toBe('Não deu para saber se deu certo. Confira antes de tentar de novo.')
  })

  test('a button whose answer comes after signing out says nothing to whoever is next', async () => {
    const others = line.call
    for (const failure of [new Error('the line fell'), new Refused('Not now.')]) {
      let fail = (_: unknown): void => {}
      line.call = (name, params) => { const said = others(name, params); return name === 'wikiRunReview' ? new Promise((_, no) => { fail = no }) : said }
      const going = store.runWikiReview()
      await settled()
      store.phase = 'signedOut'
      store.phase = 'live'
      fail(failure)
      await going
      expect(store.problem).toBeNull()
    }
  })

  test('a channel is made, renamed, given a topic and agents, and deleted', async () => {
    server.calls = []
    server.answers.createChannel = 'new'
    expect(await store.createChannel('sales')).toBe('new')
    await store.renameChannel('c', 'deals')
    await store.setTopic('c', 'This week')
    await store.setMembers('c', ['a', 'b'])
    await store.deleteConversation('c')
    server.answers.openDm = 'dm'
    expect(await store.dm(store.agent('a')!)).toBe('dm')
    expect(sent()).toEqual([
      ['createChannel', { name: 'sales' }],
      ['renameChannel', { id: 'c', name: 'deals' }],
      ['setTopic', { id: 'c', topic: 'This week' }],
      ['setChannelMembers', { id: 'c', agentIds: ['a', 'b'] }],
      ['deleteConversation', { id: 'c' }],
      ['openDm', { agentId: 'a' }],
    ])
  })

  describe("a channel's agents, changed", () => {
    const old = 'Invalid request (agentIds).'
    /** The server says no to the change, and takes the whole list. */
    const refuses = (no: unknown): void => {
      const others = line.call
      line.call = (method, params) => {
        const answer = others(method, params)
        if (method === 'setChannelMembers' && !('agentIds' in (params as object))) throw no
        return answer
      }
    }
    const change = { add: ['b'], remove: ['gone'] }
    beforeEach(async () => {
      server.snapshot = { conversations: [{ id: 'c', kind: 'channel', name: 'team', members: ['a', 'gone'] }] }
      await store.reload()
      // Someone else puts one in, after the screen opened.
      await news({ type: 'conversation', conversation: { id: 'c', kind: 'channel', name: 'team', members: ['a', 'gone', 'later'] } })
      server.calls = []
    })

    test('go up as who comes in and who goes out', async () => {
      await store.changeAgents('c', change)
      expect(sent()).toEqual([['setChannelMembers', { id: 'c', ...change }]])
    })

    test('go whole to a server from before that, with who someone else put in', async () => {
      refuses(new Refused(old))
      await store.changeAgents('c', change)
      expect(sent()).toEqual([['setChannelMembers', { id: 'c', ...change }], ['setChannelMembers', { id: 'c', agentIds: ['a', 'later', 'b'] }]])
    })

    test.each([
      ['is refused to this person', new Refused('no'), { why: 'no', offline: false }],
      ['has no answer', new Error('the line fell'), { offline: true }],
      ['takes too long', new Timeout(), { offline: true }],
      ['is of a channel that is gone', new Refused(old), { why: old }],
    ])('go once when it %s', async (which, no, said) => {
      if (which.includes('gone')) await news({ type: 'conversation_removed', id: 'c' })
      refuses(no)
      await expect(store.changeAgents('c', change)).rejects.toMatchObject(said)
      expect(asked('setChannelMembers')).toEqual([{ id: 'c', ...change }])
    })
  })

  test("a channel's summary is read as it is now, and changed with the time it was read at", async () => {
    server.methods = [...server.methods!, 'channelSummary']
    server.answers.channelSummary = { text: 'So far', updatedAt: 7, until: 3, canEdit: true }
    await store.reload()
    server.calls = []
    const open = await store.openSummary('c', null)
    expect([open.text, open.canEdit]).toEqual(['So far', true])
    await store.saveSummary(open, 'Better')
    await store.redoSummary(open)
    expect(sent()).toEqual([
      ['channelSummary', { conversationId: 'c' }],
      ['editSummary', { conversationId: 'c', text: 'Better', expectedAt: 7 }],
      ['summarizeNow', { conversationId: 'c', expectedAt: 7 }],
    ])

    server.answers.channelSummary = { text: '', updatedAt: null, until: null, canEdit: true }
    server.calls = []
    await store.saveSummary(await store.openSummary('c', null), 'First')
    expect(asked('editSummary')).toEqual([{ conversationId: 'c', text: 'First', expectedAt: 0 }])
  })

  test("a thread's goes with its own time, and a direct conversation's with none", async () => {
    const root = { id: 'm1', conversationId: 'c', author: { kind: 'person', id: 'me' }, text: 'Hi', at: 1 }
    await news({ type: 'message', message: root })
    server.calls = []
    const none = await store.openSummary('c', store.messageById('m1'))
    await store.saveSummary(none, 'First')
    await news({ type: 'thread_summary', conversationId: 'c', rootId: 'm1', summary: { text: 'Said', until: 1, at: 9 } })
    const open = await store.openSummary('c', store.messageById('m1'))
    expect(open.text).toBe('Said')
    await store.saveSummary(open, 'Better')
    await store.redoSummary(open)
    await news({ type: 'conversation', conversation: { id: 'dm', kind: 'dm', name: 'a', owner: 'me', summary: 'Ours' } })
    const direct = await store.openSummary('dm', null)
    await store.saveSummary(direct, `${direct.text}, both`)
    await store.redoSummary(direct)
    expect(sent()).toEqual([
      ['editThreadSummary', { rootId: 'm1', text: 'First', expectedAt: 0 }],
      ['editThreadSummary', { rootId: 'm1', text: 'Better', expectedAt: 9 }],
      ['summarizeThreadNow', { rootId: 'm1' }],
      ['editSummary', { conversationId: 'dm', text: 'Ours, both' }],
      ['summarizeNow', { conversationId: 'dm' }],
    ])
  })

  test('a message, an answer to a question and to its decisions, and that a conversation was read', async () => {
    server.snapshot = { conversations: [{ ...channel, unread: 2 }] }
    await store.reload()
    server.calls = []
    store.markRead('c')
    store.markRead('c')
    await store.send('Hi', 'c', store.todaySends)
    await store.answer(store.asked[0]!, 'Tomorrow')
    await store.answerDecision('m1', 1, null)
    await store.submitDecisions('m1')
    expect(sent()).toEqual([
      ['markRead', { conversationId: 'c' }],
      ['sendMessage', { conversationId: 'c', text: 'Hi', clientId: expect.any(String) }],
      ['answerQuestion', { id: 'q1', text: 'Tomorrow' }],
      ['answerDecision', { messageId: 'm1', index: 1, answer: null }],
      ['submitDecisions', { messageId: 'm1' }],
    ])
  })

  test('a document, at the version that was seen', async () => {
    server.inbox = {
      questions: [],
      documents: [{ doc: { id: 'd1', name: 'Plan', kind: 'markdown', version: 4 }, folderPath: ['Team'] }],
    }
    await store.reload()
    server.calls = []
    await store.decideDocument(store.waitingDocuments[0]!, false, 'Shorter')
    expect(sent()).toEqual([['docDecide', { id: 'd1', ok: false, version: 4, note: 'Shorter' }]])
  })

  test("a page of the wiki goes with the hash it was read at, and a change is decided by its id", async () => {
    server.calls = []
    server.answers.wikiSave = { title: 'Prices', body: '' }
    server.answers.wikiApplyChange = { id: 'w1' }
    server.answers.wikiChange = { id: 'w2', state: 'applied' }
    await store.saveWikiPage('Prices', 'New', 'fact', 'h1')
    await store.saveWikiPage('Prices', 'New', null, null)
    await store.applyWikiChange('w1')
    // Refusing says nothing of one that somebody had applied, so what it is now is read.
    expect((await store.refuseWikiChange('w2'))?.state).toBe('applied')
    expect(sent()).toEqual([
      ['wikiSave', { title: 'Prices', body: 'New', kind: 'fact', expectedHash: 'h1' }],
      ['wikiSave', { title: 'Prices', body: 'New' }],
      ['wikiApplyChange', { id: 'w1' }],
      ['wikiRefuseChange', { id: 'w2' }],
      ['wikiChange', { id: 'w2' }],
    ])
  })

  test('the changes of the wiki that wait are asked for with those in conflict, and one that is gone is no error', async () => {
    server.calls = []
    server.answers.wikiChanges = []
    server.answers.wikiChange = null
    expect(await store.waitingWikiChanges()).toEqual([])
    expect(await store.wikiChange('w1')).toBeNull()
    expect(sent()).toEqual([['wikiChanges', { state: 'pending' }], ['wikiChanges', { state: 'conflict' }], ['wikiChange', { id: 'w1' }]])
    server.answers.wikiChange = 'odd'
    await expect(store.wikiChange('w1')).rejects.toMatchObject({ why: 'Resposta inesperada do servidor.' })
  })

  test('what the wiki is made from, its pages and its review', async () => {
    server.calls = []
    await store.addWikiNote('Closed on Mondays', '')
    await store.addWikiNote('Closed on Mondays', 'Hours')
    await store.addWikiLink('https://example.com')
    await store.addWikiFile('a.txt', 'AA')
    await store.ingestAgain('s1')
    await store.wikiDesk.remove(WikiPage.decode({ title: 'Prices', hash: 'h1' }))
    await store.wikiDesk.restore('Prices', WikiVersion.decode({ id: 3, at: 1 }), WikiPage.decode({ title: 'Prices', hash: 'h2' }))
    await store.saveWikiSchema('One page for each client')
    await store.undoWikiChange('w1')
    await store.redoWikiChange('w1')
    await store.runWikiReview()
    await store.dismissFinding('f1')
    expect(sent()).toEqual([
      ['wikiAddNote', { text: 'Closed on Mondays', clientId: expect.any(String) }],
      ['wikiAddNote', { text: 'Closed on Mondays', title: 'Hours', clientId: expect.any(String) }],
      ['wikiAddLink', { url: 'https://example.com', clientId: expect.any(String) }],
      ['wikiAddFile', { name: 'a.txt', data: 'AA', clientId: expect.any(String) }],
      ['wikiIngestAgain', { id: 's1' }],
      ['wikiRemove', { title: 'Prices', expectedHash: 'h1' }],
      ['wikiRestore', { id: 3, expectedHash: 'h2' }],
      ['wikiSaveSchema', { text: 'One page for each client' }],
      ['wikiUndoChange', { id: 'w1' }],
      ['wikiRedoChange', { id: 'w1' }],
      ['wikiRunReview', {}],
      ['wikiDismissFinding', { id: 'f1' }],
    ])
  })

  test('my name, taking someone out, and leaving', async () => {
    server.calls = []
    await store.setMyName('Mia', 'Sales')
    await store.removePerson('p')
    await store.leave()
    expect(sent()).toEqual([['setMyName', { name: 'Mia', about: 'Sales' }], ['removePerson', { id: 'p' }], ['leave', {}]])
  })
})

describe('the connected services', () => {
  const row = (id: string, more: Record<string, Json> = {}): Json => ({ id, name: id, origin: 'https://x.example', auth: 'oauth', state: 'ready', checkedAt: 1, reads: 1, writes: 0, leftOut: 0, access: [], ...more })
  const list = (...ids: string[]): Json => ({ connections: ids.map((id) => row(id)), callback: 'https://x/connectors/callback', signedIn: [] })
  const ids = (): string[] | undefined => store.connections?.list.map((c) => c.id)
  const people = (role: string): Promise<void> => news({ type: 'people', people: [{ id: 'me', name: 'Me', role }] })
  /** Every answer of one method waits here to be brought. */
  const held = (name: string): { bring: (body: Json) => void; fail: (why: string, code?: string) => void }[] => {
    const answers: { bring: (body: Json) => void; fail: (why: string, code?: string) => void }[] = []
    const others = line.call
    line.call = (method, params) => {
      const answer = others(method, params)
      return method === name ? new Promise((bring, no) => answers.push({ bring, fail: (why, code) => no(new Refused(why, code)) })) : answer
    }
    return answers
  }
  const as = async (role: string, methods = ['connections', 'connectService', 'checkConnection', 'setConnectionAccess']): Promise<void> => {
    server = { ...server, role, methods, answers: { ...server.answers, connections: list('c1') }, calls: [] }
    await store.reload()
    await settled()
  }

  test('are read by an admin, and by nobody else', async () => {
    await as('member')
    expect(store.managesConnections).toBe(false)
    expect(asked('connections')).toEqual([])
    await as('admin', ['connectService'])
    expect(store.managesConnections).toBe(false)
    expect(asked('connections')).toEqual([])
    await as('admin')
    expect(store.managesConnections).toBe(true)
    expect(asked('connections')).toEqual([{}])
    expect(ids()).toEqual(['c1'])
  })

  test('nobody manages them before the app knows who is here', async () => {
    await as('admin')
    store.you = null
    expect(store.isAdmin).toBe(true)
    expect(store.managesConnections).toBe(false)
  })

  test('change with the news that they did, without a new line', async () => {
    await as('owner')
    server.answers.connections = list('c1', 'c2')
    await news({ type: 'connections' })
    await settled()
    expect(ids()).toEqual(['c1', 'c2'])
    expect(asked('snapshot')).toHaveLength(1)
  })

  test('a burst of news is one read on its way and one more at the end, whose answer stands', async () => {
    await as('owner')
    const reads = held('connections')
    for (let i = 0; i < 5; i++) await news({ type: 'connections' })
    await settled()
    expect(reads).toHaveLength(1)
    reads[0]!.bring(list('old'))
    await settled()
    expect(reads).toHaveLength(2)
    reads[1]!.bring(list('new'))
    await settled()
    expect(ids()).toEqual(['new'])
    expect(reads).toHaveLength(2)
  })

  test('a read that fails, or that says nothing, leaves what is here', async () => {
    await as('owner')
    server.answers.connections = null
    await news({ type: 'connections' })
    await settled()
    expect(ids()).toEqual(['c1'])
    expect(store.connectionsUnread).toBe(true)
    server.answers.connections = list('c2')
    await store.readConnections()
    expect(ids()).toEqual(['c2'])
    expect(store.connectionsUnread).toBe(false)
  })

  test('leave when the server refuses to say them again, before any news of the right', async () => {
    await as('admin')
    const reads = held('connections')
    const again = store.readConnections()
    reads[0]!.fail('Not yours.')
    await again
    expect(store.connections).toBeNull()
    expect(store.connectionsUnread).toBe(true)
  })

  test('leave with the right to see them, and come back with it', async () => {
    await as('admin')
    const reads = held('connections')
    await news({ type: 'connections' })
    await people('member')
    expect(store.connections).toBeNull()
    reads[0]!.bring(list('late'))
    await settled()
    expect(store.connections).toBeNull()
    await people('admin')
    await settled()
    reads[1]!.bring(list('c1'))
    await settled()
    expect(ids()).toEqual(['c1'])
  })

  test('one asked for before signing out never reaches who signs in next', async () => {
    await as('admin')
    const reads = held('connections')
    await news({ type: 'connections' })
    await line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })
    expect(store.connections).toBeNull()
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
    expect(reads).toHaveLength(2)
    reads[1]!.bring(list('mine'))
    await settled()
    reads[0]!.bring(list('theirs'))
    await settled()
    expect(ids()).toEqual(['mine'])
  })

  const found = (id: string): Connection => store.connections!.find(id)!

  test('each action goes up with what the server asks for', async () => {
    await as('admin')
    const c = found('c1')
    expect(await store.checkConnection(c)).toBe(true)
    expect(asked('checkConnection')).toEqual([{ id: 'c1' }])
    expect(store.notice).toContain('c1')
    expect(await store.renameConnection(c, ' New ')).toBe(true)
    expect(asked('renameConnection')).toEqual([{ id: 'c1', name: 'New' }])
    expect(await store.setConnectionAccess(c, 'a', 'write')).toBe(true)
    expect(asked('setConnectionAccess')).toEqual([{ id: 'c1', agentId: 'a', level: 'write' }])
    expect(await store.removeConnection(c)).toBe(true)
    expect(asked('removeConnection')).toEqual([{ id: 'c1' }])
    server.calls = []
    line.call = (method, params) => { server.calls.push([method, params]); return [{ name: 'find', description: '', reads: true }] }
    expect(await store.connectionTools('c1')).toEqual([{ name: 'find', description: '', reads: true }])
    expect(server.calls).toEqual([['connectionTools', { id: 'c1' }]])
  })

  test('connecting goes up once, however many taps, and again after it fails', async () => {
    await as('admin')
    const answers = held('connectService')
    const target = { kind: 'address' } as const
    const typed = { url: 'https://x.example', name: 'X', auth: 'token', token: 'k' }
    const first = store.connect(target, typed)
    expect(await store.connect(target, typed)).toBeNull()
    expect(asked('connectService')).toEqual([{ url: 'https://x.example', name: 'X', auth: 'token', token: 'k' }])
    answers[0]!.fail('It said no.')
    await expect(first).rejects.toMatchObject({ why: 'It said no.' })
    const second = store.connect(target, typed)
    answers[1]!.bring({ page: 'https://x.example/in', signIn: 's1' })
    expect(await second).toEqual({ kind: 'page', page: 'https://x.example/in', signIn: 's1' })
  })

  test('connecting again goes by its own method', async () => {
    await as('admin')
    line.call = (method, params) => { server.calls.push([method, params]); return { id: 'c1' } }
    expect(await store.connect({ kind: 'again', connection: found('c1'), entry: null }, {})).toEqual({ kind: 'connected' })
    expect(asked('reconnectService')).toEqual([{ id: 'c1' }])
  })

  test("one agent's change holds back only that agent, and its failure frees only it", async () => {
    await as('admin')
    const answers = held('setConnectionAccess')
    const c = found('c1')
    const [a, b] = [store.setConnectionAccess(c, 'a', 'read'), store.setConnectionAccess(c, 'b', 'write')]
    expect(await store.setConnectionAccess(c, 'a', 'none')).toBe(false)
    expect(answers).toHaveLength(2)
    answers[0]!.fail('No.')
    expect(await a).toBe(false)
    expect(store.problem).toContain('No.')
    expect(store.changingConnection('c1', 'a')).toBe(false)
    expect(store.changingConnection('c1', 'b')).toBe(true)
    expect(await store.setConnectionAccess(c, 'b', 'none')).toBe(false)
    answers[1]!.bring(null)
    expect(await b).toBe(true)
  })

  test('what was asked for before the right was lost, or before signing out, says nothing when it ends', async () => {
    const losses = [() => people('member'), async () => { await line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null }) }]
    for (const lose of losses) {
      await as('admin')
      const c = found('c1')
      const checks = held('checkConnection')
      const accesses = held('setConnectionAccess')
      const connects = held('connectService')
      const ends = held('GET connectors/callback')
      const check = store.checkConnection(c)
      const access = store.setConnectionAccess(c, 'a', 'read')
      const connect = store.connect({ kind: 'address' }, {})
      const end = store.finishSignIn({ origin: 'http://localhost', code: 'c', state: 's' })
      store.notice = null
      store.problem = null
      await lose()
      await line.hear({ kind: 'hello', client: 'z' })
      await settled()
      expect(store.phase).toBe('live')
      checks[0]!.bring(null)
      accesses[0]!.fail('No.')
      connects[0]!.fail('No.')
      ends[0]!.bring({ kind: 'connected', name: 'Linear' })
      expect(await Promise.all([check, access, connect, end])).toEqual([false, false, null, { kind: 'connected', name: 'Linear' }])
      expect([store.notice, store.problem]).toEqual([null, null])
      expect(store.changingConnection('c1')).toBe(false)
    }
  })

  test('what was under way before the right was lost, or before signing out, holds nothing back after', async () => {
    const losses = [() => people('member'), async () => { await line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null }) }]
    for (const lose of losses) {
      await as('admin')
      const checks = held('checkConnection')
      const old = store.checkConnection(found('c1'))
      await lose()
      expect(store.changingConnection('c1')).toBe(false)
      await people('admin')
      await line.hear({ kind: 'hello', client: 'z' })
      await settled()
      const now = store.checkConnection(found('c1'))
      expect(checks).toHaveLength(2)
      // The old one ends, and the new one is still under way.
      checks[0]!.bring(null)
      expect(await old).toBe(false)
      expect(store.changingConnection('c1')).toBe(true)
      expect(await store.checkConnection(found('c1'))).toBe(false)
      checks[1]!.bring(null)
      expect(await now).toBe(true)
      expect(store.changingConnection('c1')).toBe(false)
    }
  })

  test('a link that comes back to someone who never managed them still gets its answer', async () => {
    await as('member')
    const ends = held('GET connectors/callback')
    const end = store.finishSignIn({ origin: 'http://localhost', code: 'c', state: 's' })
    await people('member')
    ends[0]!.bring({ kind: 'refused', why: 'Not yours.' })
    await end
    expect(store.problem).toBe('Not yours.')
  })

  /** The line falls (or `failure`) before the answer to one method; what the server has by then is `has` (undefined: the line stays down). */
  const lost = (name: string, has?: Json, failure: unknown = new Error('the line fell')): void => {
    const others = line.call
    line.call = (method, params) => {
      if (method === 'connections' && has === undefined) throw new Error('no line')
      const answer = others(method, params)
      if (method !== name) return answer
      server.answers.connections = has ?? null
      throw failure
    }
  }
  const one = (more: Record<string, Json>): Json => ({ connections: [row('c1', more)], callback: '', signedIn: [] })
  const DOUBT = 'Não deu para saber se deu certo. Veja como está o conector antes de tentar de novo.'
  const NOT_KNOWN = 'Não sei se o serviço foi conectado. Confira a lista antes de tentar de novo.'
  const actions: { name: string; act: () => Promise<boolean>; done: Json; undone?: Json; failed: string }[] = [
    { name: 'checkConnection', act: () => store.checkConnection(found('c1')), done: one({ checkedAt: 2 }), undone: list(), failed: 'Não consegui conferir.' },
    { name: 'renameConnection', act: () => store.renameConnection(found('c1'), ' New '), done: one({ name: 'New' }), undone: list(), failed: 'Não consegui mudar o nome.' },
    { name: 'removeConnection', act: () => store.removeConnection(found('c1')), done: list(), failed: 'Não consegui remover.' },
    { name: 'setConnectionAccess', act: () => store.setConnectionAccess(found('c1'), 'a', 'write'), done: one({ access: [{ agentId: 'a', level: 'write' }] }), undone: list(), failed: 'Não consegui mudar o acesso.' },
  ]
  test.each(actions.flatMap((action) => DOUBTS.map(([after, failure]) => ({ ...action, after, failure }))))('$name, with $after, is told by what the server has', async ({ name, act, done, undone, failed, failure }) => {
    const others = line.call
    await as('admin')
    lost(name, done, failure())
    expect(await act()).toBe(true)
    expect(store.problem).toBeNull()
    expect(store.connections).toEqual(Connections.decode(done))

    // The service is gone: there is nothing left to change.
    if (undone !== undefined) {
      line.call = others
      await as('admin')
      lost(name, undone, failure())
      expect(await act()).toBe(false)
      expect(store.problem).toContain(failed)
      expect(store.connections).toEqual(Connections.decode(undone))
    }

    // As it was before, the server may still be at it; and with no way to read it, nobody knows. Neither is a no.
    for (const has of [one({}), undefined]) {
      line.call = others
      await as('admin')
      store.problem = null
      lost(name, has, failure())
      expect(await act()).toBe(false)
      expect(store.problem).toBe(DOUBT)
      expect(ids()).toEqual(['c1'])
      expect(store.changingConnection('c1')).toBe(false)
    }

    // The server's own no is said as one, and asks nothing more.
    line.call = others
    await as('admin')
    const answers = held(name)
    const no = act()
    answers[0]!.fail('Not that.')
    expect(await no).toBe(false)
    expect(store.problem).toContain('Not that.')
    expect(asked('connections')).toHaveLength(1)
  })

  test.each(DOUBTS)('a service that got %s is connected if it is new there, and else nobody knows', async (_, failure) => {
    const others = line.call
    const typed = { url: 'https://x.example/mcp', name: 'X', auth: 'none' }
    await as('admin')
    lost('connectService', list('c1', 'c2'), failure())
    expect(await store.connect({ kind: 'address' }, typed)).toEqual({ kind: 'connected' })
    expect(ids()).toEqual(['c1', 'c2'])
    for (const has of [list('c1'), undefined]) {
      line.call = others
      await as('admin')
      lost('connectService', has, failure())
      await expect(store.connect({ kind: 'address' }, typed)).rejects.toMatchObject({ why: NOT_KNOWN })
      expect(store.changingConnection('')).toBe(false)
    }
  })

  test('a service that takes too long to connect is looked for in the list, as when the line falls', async () => {
    const others = line.call
    const typed = { url: 'https://x.example/mcp', name: 'X', auth: 'none' }
    await as('admin')
    lost('connectService', list('c1', 'c2'), new Timeout())
    expect(await store.connect({ kind: 'address' }, typed)).toEqual({ kind: 'connected' })
    expect(ids()).toEqual(['c1', 'c2'])
    line.call = others
    await as('admin')
    lost('connectService', list('c1'), new Timeout())
    await expect(store.connect({ kind: 'address' }, typed)).rejects.toMatchObject({ why: NOT_KNOWN })

    const again = { kind: 'again', connection: found('c1'), entry: null } as const
    line.call = others
    await as('admin')
    lost('reconnectService', one({ checkedAt: 2 }), new Timeout())
    expect(await store.connect(again, {})).toEqual({ kind: 'connected' })
    expect(found('c1').checkedAt).toBe(2)
    line.call = others
    await as('admin')
    lost('reconnectService', one({}), new Timeout())
    await expect(store.connect(again, {})).rejects.toMatchObject({ why: NOT_KNOWN })
  })

  test.each([true, false])('a lost edit asks for its own receipt before answering (%s)', async (saved) => {
    await as('admin')
    const other = one({ auth: 'token', origin: 'https://next.example', revision: 8, checkedAt: 8 })
    const target = { kind: 'edit', connection: { ...found('c1'), revision: 7 } } as const
    lost('editConnection', other, new Timeout())
    const reads = held('connectionEditDone')
    const editing = store.connect(target, { auth: 'token', confirmedOrigin: 'https://next.example', url: 'https://next.example/mcp', token: 'fake-token' })
    const finished = saved
      ? expect(editing).resolves.toEqual({ kind: 'connected' })
      : expect(editing).rejects.toMatchObject({ why: 'Não deu para confirmar a mudança. Confira o conector antes de tentar de novo.' })
    await settled()
    expect(store.changingConnection('c1')).toBe(true)
    expect(asked('editConnection')).toHaveLength(1)
    const [sent] = asked('editConnection')
    expect(sent).toMatchObject({ auth: 'token', id: 'c1', revision: 7, clientId: expect.any(String) })
    expect(asked('connectionEditDone')).toEqual([{ clientId: (sent as { clientId: string }).clientId }])
    reads[0]!.bring(saved)
    await finished
    expect(store.changingConnection('c1')).toBe(false)
  })

  test('a late edit reply cannot surface a service sign-in after losing access', async () => {
    await as('admin')
    const replies = held('editConnection')
    const target = { kind: 'edit', connection: { ...found('c1'), revision: 7 } } as const
    const editing = store.connect(target, { auth: 'oauth' })
    await settled()
    await people('member')
    replies[0]!.bring({ page: 'https://next.example/authorize', signIn: 'late' })
    await expect(editing).resolves.toBeNull()
    expect(store.connections).toBeNull()
    expect(asked('connectionEditDone')).toEqual([])
  })

  test.each<[string, Json]>([['nothing', null], ['something that cannot be read', { nope: 1 }]])('a service that answers %s is looked for in the list, and connected once', async (_, answer) => {
    const others = line.call
    const answers = (has: Json): void => {
      line.call = (method, params) => {
        const said = others(method, params)
        if (method !== 'connectService') return said
        server.answers.connections = has
        return answer
      }
    }
    const typed = { url: 'https://x.example/mcp', name: 'X', auth: 'none' }
    await as('admin')
    answers(list('c1', 'c2'))
    expect(await store.connect({ kind: 'address' }, typed)).toEqual({ kind: 'connected' })
    expect(ids()).toEqual(['c1', 'c2'])
    line.call = others
    await as('admin')
    answers(list('c1'))
    await expect(store.connect({ kind: 'address' }, typed)).rejects.toMatchObject({ why: NOT_KNOWN })
    expect(asked('connectService')).toHaveLength(1)
  })

  test('with its answer lost, a change is held until it is known, and says nothing to who lost the right meanwhile', async () => {
    await as('admin')
    lost('removeConnection', list())
    const reads = held('connections')
    const removed = store.removeConnection(found('c1'))
    await settled()
    expect(store.changingConnection('c1')).toBe(true)
    expect(await store.removeConnection(found('c1'))).toBe(false)
    await people('member')
    reads[0]!.bring(list('c1'))
    expect(await removed).toBe(false)
    expect([store.connections, store.problem, store.notice]).toEqual([null, null, null])
  })

  test('with its answer lost and the list refused, a change says nothing: whoever asked no longer manages them', async () => {
    await as('admin')
    lost('renameConnection', list('c1'))
    const reads = held('connections')
    const renamed = store.renameConnection(found('c1'), 'New')
    await settled()
    reads[0]!.fail('Not yours.')
    expect(await renamed).toBe(false)
    expect([store.connections, store.problem]).toEqual([null, null])
  })

  test('a reading the server failed at leaves what is here, and one refused takes it away', async () => {
    await as('admin')
    const reads = held('connections')
    const read = store.readConnections()
    reads[0]!.fail('The server could not answer.', 'failed')
    await read
    expect([ids(), store.connectionsUnread]).toEqual([['c1'], true])
    const again = store.readConnections()
    reads[1]!.fail('Not yours.')
    await again
    expect([store.connections, store.connectionsUnread]).toEqual([null, true])
  })

  test('of two reads at once, the older never takes the place of the newer', async () => {
    await as('admin')
    lost('removeConnection', list())
    const reads = held('connections')
    void store.readConnections()
    const removed = store.removeConnection(found('c1'))
    await settled()
    reads[1]!.bring(list())
    expect(await removed).toBe(true)
    reads[0]!.bring(list('c1'))
    await settled()
    expect(ids()).toEqual([])
  })

  test('the same link delivered twice at once is finished once, and the first no stays the reason', async () => {
    await as('admin')
    const back = { origin: 'http://localhost', code: 'c', state: 's' }
    const ends = held('GET connectors/callback')
    const first = store.finishSignIn(back)
    expect(await store.finishSignIn(back)).toEqual({ kind: 'inDoubt' })
    expect(store.problem).toBeNull()
    expect(ends).toHaveLength(1)
    ends[0]!.bring({ kind: 'refused', why: 'It said no.' })
    await first
    const again = store.finishSignIn(back)
    ends[1]!.bring({ kind: 'refused', why: 'Unknown or used.' })
    await again
    expect(store.problem).toBe('It said no.')
    expect(store.refusedSignIn).toEqual({ state: 's', why: 'It said no.' })
  })

  test('how a sign-in ended is not for who managed them meanwhile and lost the right', async () => {
    await as('member')
    const ends = held('GET connectors/callback')
    // The app was just opened by the link: it doesn't know yet that this person manages them.
    const end = store.finishSignIn({ origin: 'http://localhost', code: 'c', state: 's' })
    await people('admin')
    await settled()
    await people('member')
    ends[0]!.bring({ kind: 'connected', name: 'Linear' })
    expect(await end).toEqual({ kind: 'connected', name: 'Linear' })
    expect([store.notice, store.problem]).toEqual([null, null])
  })

  test('a sign-in that came back by the browser is finished here, and says how it ended', async () => {
    await as('admin')
    const back = { origin: 'http://localhost', code: 'the-code', state: 's' }
    const ends: Json[] = [{ kind: 'connected', name: 'Linear' }, { kind: 'refused', why: 'Too late.' }, { kind: 'inDoubt' }]
    const others = line.call
    line.call = (method, params) => { const x = others(method, params); return method.startsWith('GET') ? ends.shift() : x }
    expect(await store.finishSignIn(back)).toMatchObject({ kind: 'connected' })
    expect(asked('GET connectors/callback')).toEqual([back])
    expect(store.notice).toContain('Linear')
    expect(asked('connections')).toHaveLength(2)
    expect(store.refusedSignIn).toBeNull()
    expect(await store.finishSignIn(back)).toMatchObject({ kind: 'refused' })
    expect(store.problem).toBe('Too late.')
    // By its state, for the sheet that waits for it.
    expect(store.refusedSignIn).toEqual({ state: 's', why: 'Too late.' })
    expect(await store.finishSignIn(back)).toEqual({ kind: 'inDoubt' })
    expect(store.problem).not.toBe('Too late.')
    expect(store.problem).not.toContain('the-code')
    await people('member')
    expect(store.refusedSignIn).toBeNull()
  })

  test('a sign-in that came back to a key that works no more is said as that, and not as a doubt', async () => {
    store = new Store({ id: 's', origin: 'http://localhost', pin: null } as Server, 'test')
    const others = line.call
    line.call = (method, params) => { const x = others(method, params); return method.startsWith('GET') ? { kind: 'signedOut' } : x }
    expect(await store.finishSignIn({ origin: 'http://localhost', code: 'c', state: 's' })).toEqual({ kind: 'signedOut' })
    expect([store.phase, store.problem, store.notice]).toEqual(['signedOut', null, null])
  })
})

describe('the team that came with the installation', () => {
  const TEAM = ['aiSettings', 'bringReadyTeam', 'readyTeam', 'refuseReadyTeam']
  const waiting = async (role = 'owner', methods = TEAM): Promise<void> => {
    server = { ...server, agents: [], role, methods, postgres: { readyTeam: true, firstSetup: { later: false } }, answers: { aiSettings: { accounts: [], connections: [], default: null } }, calls: [] }
    await store.reload()
    await settled()
  }
  const lacks = (...what: string[]) => ({ ai: what.includes('ai'), firstAgent: what.includes('firstAgent'), readyTeam: what.includes('readyTeam') })

  test('waits for the owner alone, and only on a server that shows it and takes the choice', async () => {
    await waiting()
    expect([store.choosesReadyTeam, store.openingLacks]).toEqual([true, lacks('readyTeam', 'firstAgent')])
    for (const role of ['admin', 'member']) {
      await waiting(role)
      expect([store.choosesReadyTeam, store.readyTeam]).toEqual([false, false])
    }
    for (const without of ['readyTeam', 'bringReadyTeam', 'refuseReadyTeam']) {
      await waiting('owner', TEAM.filter((name) => name !== without))
      expect([without, store.choosesReadyTeam, store.readyTeam]).toEqual([without, false, false])
    }
    await waiting()
    await news({ type: 'people', people: [{ id: 'me', name: 'Me', role: 'admin' }] })
    expect([store.choosesReadyTeam, store.readyTeam]).toEqual([false, false])
  })

  test('on a server from before it, nothing waits', async () => {
    await waiting()
    server.postgres = { firstSetup: { later: false } }
    await store.reload()
    expect([store.readyTeam, store.openingLacks]).toEqual([false, lacks('firstAgent')])
  })

  test('stops waiting when it is chosen on another device, and leaves with the access', async () => {
    await waiting()
    server.postgres = { firstSetup: { later: false } }
    await news({ type: 'ready_team' })
    expect([store.readyTeam, store.choosesReadyTeam]).toEqual([false, true])
    await waiting()
    await line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })
    expect([store.choosesReadyTeam, store.readyTeam]).toEqual([false, false])
    // Nor is it said to the owner who comes next, before all there is has been read.
    store.phase = 'connecting'
    await news({ type: 'people', people: [{ id: 'me', name: 'Me', role: 'owner' }] })
    expect([store.choosesReadyTeam, store.readyTeam]).toEqual([true, false])
  })

  test('brought on another device, its first agent is the one that lacks an AI', async () => {
    await waiting()
    server = { ...server, agents: [{ id: 'z', name: 'Zoe' }], postgres: { firstSetup: { later: false, agentId: 'z' } }, calls: [] }
    await news({ type: 'ready_team' })
    await settled()
    expect([asked('snapshot').length, store.openingLacks]).toEqual([1, lacks('ai')])
    // With an agent already here, nothing else is to be known of it.
    await waiting()
    server.postgres = { firstSetup: { later: false, agentId: 'z' }, readyTeam: true }
    await store.reload()
    server.calls = []
    await news({ type: 'ready_team' })
    await settled()
    expect([asked('snapshot'), store.readyTeam]).toEqual([[], false])
  })

  test('brought here, its first agent is the one that lacks an AI, and everything is read once', async () => {
    await waiting()
    server = { ...server, agents: [{ id: 'z', name: 'Zoe' }], postgres: { firstSetup: { later: false, agentId: 'z' } }, calls: [] }
    await store.readyTeamChosen('z')
    await settled()
    expect([asked('snapshot').length, store.firstSetup, store.openingLacks]).toEqual([1, { agentId: 'z', later: false }, lacks('ai')])
  })

  test('brought with no line to read the rest, it goes on with what is known', async () => {
    await waiting()
    const call = line.call
    line.call = (method, params) => { if (method === 'snapshot') throw new Error('the line fell'); return call(method, params) }
    await store.readyTeamChosen('z')
    expect(store.openingLacks).toEqual(lacks('ai'))
  })

  test('turned down, or chosen elsewhere, the first agent is still to be made', async () => {
    await waiting()
    server.postgres = { firstSetup: { later: false } }
    await store.readyTeamChosen(null)
    expect(store.openingLacks).toEqual(lacks('firstAgent'))
  })

  test('chosen after the access is gone, nothing is read nor kept', async () => {
    await waiting()
    await line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })
    server.calls = []
    await store.readyTeamChosen('z')
    expect([asked('snapshot'), store.firstSetup]).toEqual([[], null])
  })

  test('an AI is asked for only while none is connected, and only of who may connect one', async () => {
    await waiting()
    server.postgres = { firstSetup: { later: false, agentId: 'z' } }
    await store.reload()
    await settled()
    expect(store.lacksAi).toBe(true)
    const account = (signedInAt: number | null): Json => ({ id: 's1', provider: 'anthropic', name: 's1', state: 'ready', mine: true, owner: 'Me', answers: 'owner', signingIn: signedInAt === null, signedInAt, agents: 0 })
    const has = async (accounts: Json[], connections: Json[]): Promise<boolean> => {
      server.answers.aiSettings = { accounts, connections, default: null }
      await store.readAi()
      return store.lacksAi
    }
    expect(await has([account(null)], [])).toBe(true)
    expect(await has([account(1)], [])).toBe(false)
    expect(await has([], [])).toBe(true)
    expect(await has([], [{ provider: 'openai', source: 'settings', state: 'ready', agents: 0 }])).toBe(false)
    expect(await has([], [])).toBe(true)
    server.methods = TEAM.filter((name) => name !== 'aiSettings')
    await store.reload()
    expect(store.lacksAi).toBe(false)
  })
})

describe('the AI accounts', () => {
  const account = (id: string, more: Record<string, Json> = {}): Json => ({ id, provider: 'anthropic', name: id, state: 'ready', mine: true, owner: 'Me', answers: 'owner', signingIn: false, signedInAt: 1, agents: 0, ...more })
  const all = (...ids: string[]): Json => ({ accounts: ids.map((id) => account(id)), connections: [{ provider: 'openai', source: 'settings', state: 'ready', agents: 0 }], default: null })
  const ids = (): string[] | undefined => store.ai?.accounts.map((a) => a.id)
  const people = (role: string): Promise<void> => news({ type: 'people', people: [{ id: 'me', name: 'Me', role }] })
  const held = (name: string): { bring: (body: Json) => void; fail: (why: string, code?: string) => void }[] => {
    const answers: { bring: (body: Json) => void; fail: (why: string, code?: string) => void }[] = []
    const others = line.call
    line.call = (method, params) => {
      const answer = others(method, params)
      return method === name ? new Promise((bring, no) => answers.push({ bring, fail: (why, code) => no(new Refused(why, code)) })) : answer
    }
    return answers
  }
  const as = async (role: string, methods = ['aiSettings', 'myAiAccounts']): Promise<void> => {
    server = { ...server, role, methods, answers: { aiSettings: all('s1'), myAiAccounts: [account('m1')] }, calls: [] }
    await store.reload()
    await settled()
  }

  test('are all there for who runs the installation, and only their own for everyone else', async () => {
    await as('admin')
    expect([store.aiReach, ids(), store.ai?.keys.length]).toEqual(['installation', ['s1'], 1])
    expect(asked('myAiAccounts')).toEqual([])
    await as('member')
    expect([store.aiReach, ids(), store.ai?.keys]).toEqual(['own', ['m1'], []])
    expect(asked('aiSettings')).toEqual([])
    await as('member', ['aiSettings'])
    expect([store.aiReach, store.ai]).toEqual([null, null])
  })

  test('nobody reaches them before the app knows who is here', async () => {
    await as('admin')
    store.you = null
    expect(store.isAdmin).toBe(true)
    expect(store.aiReach).toBeNull()
  })

  test('change with the news that they did, without a new line', async () => {
    await as('owner')
    const { aiRevision } = store
    server.answers.aiSettings = all('s1', 's2')
    await news({ type: 'ai' })
    await settled()
    expect(ids()).toEqual(['s1', 's2'])
    expect(store.aiRevision).toBe(aiRevision + 1)
    expect(asked('snapshot')).toHaveLength(1)
  })

  test('are read again when an agent picks another account, and not when only its name changed', async () => {
    await as('owner')
    const reads = asked('aiSettings').length
    await news({ type: 'agent', agent: { id: 'a', name: 'Ana Maria' } })
    await settled()
    expect(asked('aiSettings')).toHaveLength(reads)
    await news({ type: 'agent', agent: { id: 'a', name: 'Ana Maria', ai: { provider: 'anthropic', model: 'x', account: 's1' } } })
    await settled()
    expect(asked('aiSettings')).toHaveLength(reads + 1)
  })

  test('news of the people leaves alone what someone is changing in their own', async () => {
    await as('member')
    const removes = held('removeAiAccount')
    const removed = store.removeAiAccount(store.ai!.accounts[0]!)
    await people('member')
    expect(store.changingAi('m1')).toBe(true)
    removes[0]!.bring(null)
    expect(await removed).toBe(true)
    expect(store.changingAi('m1')).toBe(false)
  })

  test('what an older reach was changing holds nothing back, and its end leaves the newer alone', async () => {
    await as('admin')
    const removes = held('removeAiAccount')
    const old = store.removeAiAccount(store.ai!.accounts[0]!)
    await people('member')
    await people('admin')
    await settled()
    const now = store.removeAiAccount(store.ai!.accounts[0]!)
    expect(removes).toHaveLength(2)
    removes[0]!.bring(null)
    expect(await old).toBe(false)
    expect(store.changingAi('s1')).toBe(true)
    removes[1]!.bring(null)
    expect(await now).toBe(true)
  })

  test('two readings end with the newer, and one that fails leaves what is here', async () => {
    await as('owner')
    const reads = held('aiSettings')
    for (let i = 0; i < 4; i++) await news({ type: 'ai' })
    reads[0]!.bring(all('old'))
    await settled()
    reads[1]!.bring(all('new'))
    await settled()
    expect([ids(), reads.length]).toEqual([['new'], 2])
    await news({ type: 'ai' })
    reads[2]!.bring(null)
    await settled()
    expect([ids(), store.aiUnread]).toEqual([['new'], true])
  })

  test('a reading the server failed at leaves what it showed, and one refused takes it away', async () => {
    await as('admin')
    const reads = held('aiSettings')
    await news({ type: 'ai' })
    reads[0]!.fail('The server could not answer.', 'failed')
    await settled()
    expect([ids(), store.aiUnread]).toEqual([['s1'], true])
    await news({ type: 'ai' })
    reads[1]!.fail('Só quem administra.')
    await settled()
    expect([store.ai, store.aiUnread]).toEqual([null, true])
  })

  test('a role that changed takes away what it showed, and what was on its way', async () => {
    await as('admin')
    const reads = held('aiSettings')
    await news({ type: 'ai' })
    await people('member')
    await settled()
    expect([store.aiReach, ids(), store.ai?.keys]).toEqual(['own', ['m1'], []])
    reads[0]!.bring(all('late'))
    await settled()
    expect(ids()).toEqual(['m1'])
  })

  test('one asked for before signing out never reaches who signs in next', async () => {
    await as('admin')
    const reads = held('aiSettings')
    await news({ type: 'ai' })
    await line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })
    expect(store.ai).toBeNull()
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
    reads[1]!.bring(all('mine'))
    await settled()
    reads[0]!.bring(all('theirs'))
    await settled()
    expect(ids()).toEqual(['mine'])
  })

  test('each action goes up with what the server asks for', async () => {
    await as('admin')
    const a = store.ai!.find('s1')!
    expect(await store.renameAiAccount(a, ' Novo ')).toBe(true)
    expect(asked('renameAiAccount')).toEqual([{ id: 's1', name: 'Novo' }])
    expect(await store.setAiAudience(a, 'everyone')).toBe(true)
    expect(asked('setAiAccountAudience')).toEqual([{ id: 's1', audience: 'everyone' }])
    expect(await store.removeAiAccount(a)).toBe(true)
    expect(asked('removeAiAccount')).toEqual([{ id: 's1' }])
    expect(await store.checkAiKey('openai', 'OpenAI')).toBe(true)
    expect(asked('checkAiProvider')).toEqual([{ provider: 'openai' }])
    expect(store.notice).toContain('OpenAI')
    expect(await store.removeAiKey('openai')).toBe(true)
    expect(asked('removeAiProvider')).toEqual([{ provider: 'openai' }])
    expect(await store.setAiDefault({ provider: 'openai', model: 'm' })).toBe(true)
    expect(await store.setAiDefault(null)).toBe(true)
    expect(asked('setAiDefault')).toEqual([{ choice: { provider: 'openai', model: 'm' } }, { choice: null }])
  })

  test('a key goes up once, however many taps, and stays nowhere', async () => {
    await as('admin')
    const answers = held('connectAiProvider')
    const key = 'chave-de-mentira'
    const first = store.connectAiKey('gemini', ` ${key} `)
    expect(await store.connectAiKey('gemini', key)).toBe(false)
    expect(asked('connectAiProvider')).toEqual([{ provider: 'gemini', key }])
    answers[0]!.fail('Não aceitou.')
    await expect(first).rejects.toMatchObject({ why: 'Não aceitou.', offline: false })
    expect([store.problem, store.notice].join()).not.toContain(key)
    expect(JSON.stringify(store['s'], (_k, v: unknown) => (v instanceof Set ? [...v] : v))).not.toContain(key)
    const second = store.connectAiKey('gemini', key)
    answers[1]!.bring(null)
    expect(await second).toBe(true)
  })

  const NOT_TOLD = 'Não deu para saber se deu certo. Confira a lista antes de tentar de novo.'
  /** What happens to one change: it is lost (`failure`), and `has` is what the server has by then (undefined: the line stays down). */
  const lost = (name: string, failure: unknown, has?: Json): void => {
    const others = line.call
    line.call = (method, params) => {
      if (method === 'aiSettings' && has === undefined) throw new Error('no line')
      const answer = others(method, params)
      if (method !== name) return answer
      server.answers.aiSettings = has ?? null
      throw failure
    }
  }
  const withKey = (...keys: Record<string, Json>[]): Json => ({ accounts: [account('s1')], default: null, connections: keys.map((k) => ({ provider: 'openai', source: 'settings', state: 'ready', agents: 0, ...k })) })
  const choice = { provider: 'openai', model: 'm' }
  const changes: { name: string; act: () => Promise<boolean>; done: Json; failed: string }[] = [
    { name: 'renameAiAccount', act: () => store.renameAiAccount(store.ai!.find('s1')!, ' Novo '), done: { ...(all() as object), accounts: [account('s1', { name: 'Novo' })] } as Json, failed: 'Não consegui mudar o nome.' },
    { name: 'removeAiAccount', act: () => store.removeAiAccount(store.ai!.find('s1')!), done: all(), failed: 'Não consegui remover.' },
    { name: 'setAiAccountAudience', act: () => store.setAiAudience(store.ai!.find('s1')!, 'everyone'), done: { ...(all() as object), accounts: [account('s1', { answers: 'everyone' })] } as Json, failed: 'Não consegui mudar para quem ela responde.' },
    { name: 'checkAiProvider', act: () => store.checkAiKey('openai', 'OpenAI'), done: withKey({ checkedAt: 2 }), failed: 'Não consegui conferir.' },
    { name: 'removeAiProvider', act: () => store.removeAiKey('openai'), done: withKey(), failed: 'Não consegui remover.' },
    { name: 'setAiDefault', act: () => store.setAiDefault(choice), done: { ...(all('s1') as object), default: choice } as Json, failed: 'Não consegui mudar o modelo padrão.' },
  ]
  test.each(changes.flatMap((change) => DOUBTS.map(([after, failure]) => ({ ...change, after, failure }))))('$name, with $after, is told by what the server has, and sent once', async ({ name, act, done, failed, failure }) => {
    const others = line.call
    await as('admin')
    lost(name, failure(), done)
    expect(await act()).toBe(true)
    expect(store.problem).toBeNull()
    expect(asked(name)).toHaveLength(1)
    // As it was before, the server may still be at it; and with no way to read it, nobody knows. Neither is a no.
    for (const has of [all('s1'), undefined]) {
      line.call = others
      await as('admin')
      store.problem = null
      lost(name, failure(), has)
      expect(await act()).toBe(false)
      expect(store.problem).toBe(NOT_TOLD)
      expect(ids()).toEqual(['s1'])
      expect([store.changingAi('s1'), store.changingAi('openai'), store.changingAi('default')]).toEqual([false, false, false])
      expect(asked(name)).toHaveLength(1)
    }
    // The server's own no is said as one, and asks nothing more.
    line.call = others
    await as('admin')
    const answers = held(name)
    const no = act()
    answers[0]!.fail('Not that.')
    expect(await no).toBe(false)
    expect(store.problem).toBe(`${failed} Not that.`)
    expect(asked('aiSettings')).toHaveLength(1)
  })

  test.each(DOUBTS)('a first key that got %s is connected only if the one there ends as it does', async (_, failure) => {
    const others = line.call
    const key = 'chave-de-mentira-BB22'
    /** With what the server has once the answer is lost (undefined: no way to read it), over the list read before, which has no key typed for it. */
    const connect = async (has?: Json, lostBy: unknown = failure(), read: Json = all('s1'), provider = 'gemini'): Promise<boolean> => {
      line.call = others
      await as('admin')
      server.answers.aiSettings = read
      await store.readAi()
      lost('connectAiProvider', lostBy, has)
      return store.connectAiKey(provider, ` ${key} `)
    }
    const there = (more: object): Json => withKey({}, { provider: 'gemini', last4: 'BB22', checkedAt: 20, ...more })
    expect(await connect(there({}))).toBe(true)
    expect(store.ai?.keys).toMatchObject([{ provider: 'openai' }, { provider: 'gemini', last4: 'BB22' }])
    expect(asked('connectAiProvider')).toEqual([{ provider: 'gemini', key }])
    expect(JSON.stringify(store['s'], (_k, v: unknown) => (v instanceof Set ? [...v] : v))).not.toContain(key)
    const own = withKey({ source: 'server' })
    expect(await connect(withKey({ last4: 'BB22', checkedAt: 20 }), failure(), own, 'openai')).toBe(true)
    const doubts: [string, Json | undefined, Json?, string?][] = [
      ['none is there', all('s1')],
      ["someone else's is there", there({ last4: 'CC33' })],
      ["another provider's ends as it does", withKey({ last4: 'BB22', checkedAt: 20 })],
      ['the server says no ending', there({ last4: undefined })],
      ['this app cannot read the one there', there({ state: 'nova' })],
      ['the server cannot read the one there', there({ state: 'unreadable' })],
      ["the server's own is still there", own, own, 'openai'],
      ['the line stays down', undefined],
    ]
    for (const [what, has, read, provider = 'gemini'] of doubts) {
      await expect(connect(has, failure(), read, provider), what).rejects.toMatchObject({ why: NOT_TOLD, offline: true })
      expect([store.changingAi(provider), asked('connectAiProvider').length], what).toEqual([false, 1])
    }
    for (const has of [all('s1'), there({ last4: 'CC33' })]) {
      await expect(connect(has, new Timeout())).rejects.toMatchObject({ why: 'O provedor está demorando demais. Confira a lista antes de tentar de novo.' })
    }
    // It took the key, too late to say so.
    expect(await connect(there({}), new Timeout())).toBe(true)
  })

  test.each(DOUBTS)('a key that got %s took the place of another only if the one there ends as it does and was checked at another time', async (_, failure) => {
    const others = line.call
    const key = 'chave-de-mentira-BB22'
    const was = { last4: 'AA11', checkedAt: 10 }
    /** The list the app has read by then (undefined: none), and what the server has once the answer is lost. */
    const replace = async (read: Json | undefined, has?: Json): Promise<boolean> => {
      line.call = (method, params) => {
        if (method === 'aiSettings' && read === undefined) throw new Error('no line')
        return others(method, params)
      }
      // What was read stays until the person reaches something else.
      await as('member')
      await as('admin')
      if (read !== undefined) server.answers.aiSettings = read
      await store.readAi()
      expect(store.ai === null).toBe(read === undefined)
      line.call = others
      lost('connectAiProvider', failure(), has)
      return store.connectAiKey('openai', ` ${key} `)
    }
    const now = withKey({ last4: 'BB22', checkedAt: 20 })
    for (const before of [was, { ...was, last4: 'BB22' }]) {
      expect(await replace(withKey(before), now)).toBe(true)
      expect(store.ai?.keys).toMatchObject([{ last4: 'BB22', checkedAt: 20 }])
      expect(asked('connectAiProvider')).toEqual([{ provider: 'openai', key }])
      expect(JSON.stringify(store['s'], (_k, v: unknown) => (v instanceof Set ? [...v] : v))).not.toContain(key)
    }
    const doubts: [string, Json | undefined, Json | undefined][] = [
      ['the old one is there', withKey(was), withKey(was)],
      ['the old one is there, and ends as the new', withKey({ ...was, last4: 'BB22' }), withKey({ ...was, last4: 'BB22' })],
      ["someone else's is there", withKey(was), withKey({ last4: 'CC33', checkedAt: 20 })],
      ["another provider's ends as it does", withKey(was), withKey(was, { provider: 'gemini', last4: 'BB22', checkedAt: 20 })],
      ['the server says no ending', withKey(was), withKey({ checkedAt: 20 })],
      ['the server says no hour', withKey(was), withKey({ last4: 'BB22' })],
      ['nobody knows when the old one was checked', withKey({ last4: 'AA11' }), now],
      ['the list was never read', undefined, now],
      ['the line stays down', withKey(was), undefined],
    ]
    for (const [what, read, has] of doubts) {
      await expect(replace(read, has), what).rejects.toMatchObject({ why: NOT_TOLD, offline: true })
      expect([store.changingAi('openai'), asked('connectAiProvider').length], what).toEqual([false, 1])
    }
  })

  test('a read asked for before a change was checked does not put back what it saw', async () => {
    await as('admin')
    const reads = held('aiSettings')
    await news({ type: 'ai' })
    const others = line.call
    line.call = (method, params) => { const answer = others(method, params); if (method === 'removeAiAccount') throw new Error('the line fell'); return answer }
    const removed = store.removeAiAccount(store.ai!.find('s1')!)
    await settled()
    reads[1]!.bring(all())
    expect(await removed).toBe(true)
    reads[0]!.bring(all('s1'))
    await settled()
    expect(ids()).toEqual([])
  })

  test('who signs out while a lost change is checked is told nothing', async () => {
    await as('admin')
    const reads = held('aiSettings')
    const others = line.call
    line.call = (method, params) => { const answer = others(method, params); if (method === 'removeAiAccount') throw new Error('the line fell'); return answer }
    const removed = store.removeAiAccount(store.ai!.find('s1')!)
    await settled()
    await line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })
    reads[0]!.bring(all('s1'))
    expect(await removed).toBe(false)
    expect([store.problem, store.ai]).toEqual([null, null])
  })

  test("one account's change holds back only that account, and its failure frees only it", async () => {
    await as('admin')
    server.answers.aiSettings = all('s1', 's2')
    await store.readAi()
    const answers = held('removeAiAccount')
    const [one, two] = store.ai!.accounts
    const [a, b] = [store.removeAiAccount(one!), store.removeAiAccount(two!)]
    expect(await store.renameAiAccount(one!, 'x')).toBe(false)
    expect(asked('renameAiAccount')).toEqual([])
    answers[0]!.fail('No.')
    expect(await a).toBe(false)
    expect(store.problem).toContain('No.')
    expect([store.changingAi('s1'), store.changingAi('s2')]).toEqual([false, true])
    answers[1]!.bring(null)
    expect(await b).toBe(true)
  })

  test.each([
    ['signing out', () => line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })],
    ['losing the right to it', () => people('member')],
  ])('the answer to an action says nothing after %s', async (_, leaves) => {
    await as('admin')
    const [renames, checks, keys] = [held('renameAiAccount'), held('checkAiProvider'), held('connectAiProvider')]
    const a = store.ai!.find('s1')!
    const going = [store.renameAiAccount(a, 'x'), store.checkAiKey('openai', 'OpenAI'), store.connectAiKey('gemini', 'k')]
    await leaves()
    await settled()
    renames[0]!.fail('No.')
    checks[0]!.bring(null)
    keys[0]!.fail('No.')
    expect(await Promise.all(going)).toEqual([false, false, false])
    expect([store.problem, store.notice]).toEqual([null, null])
    expect(store.changingAi('s1')).toBe(false)
  })

  test('a sign-in goes through the Store, which says which refusal it was', async () => {
    await as('admin')
    const answers = held('connectAiAccount')
    const desk = new SignInDesk(store)
    void desk.connect('anthropic', 'Claude de Me')
    await settled()
    answers[0]!.fail('Já existe.', 'name-taken')
    await settled()
    answers[1]!.fail('Só quem administra.', 'other')
    await settled()
    expect(asked('connectAiAccount')).toEqual([{ provider: 'anthropic', name: 'Claude de Me' }, { provider: 'anthropic', name: 'Claude de Me 2' }])
    expect(desk.step).toEqual({ kind: 'refused', why: 'Só quem administra.' })
  })
})

describe('what an agent proposes', () => {
  type Decision = { id: string; decision: string; texts?: Record<string, string> }
  const proposing = (id: string, status = 'pending', more: Record<string, Json> = {}): Json =>
    reply(`r${id}`, 'done', { proposal: { id, tool: 'remember', status, state: status, text: `words of ${id}`, createdAt: 1, expiresAt: 9, ...more } })
  const waits = (): (string | undefined)[] => store.proposals().map((r) => r.proposal?.id)
  let decide: (d: Decision) => Json | Promise<Json>

  beforeEach(async () => {
    let list = [proposing('p2'), proposing('p1')]
    decide = ({ id, decision }) => {
      list = list.map((r) => ((r as { id: string }).id === `r${id}` ? proposing(id, decision === 'approved' ? 'done' : 'refused') : r))
      server.replies = list
      return null
    }
    server.replies = list
    server.methods = [...server.methods!, 'decideApproval']
    const others = line.call
    line.call = (method, params) => {
      const answer = others(method, params)
      if (method === 'decideApproval') return decide(params as Decision)
      if (method !== 'snapshot') return answer
      const { postgres, ...opening } = answer as { postgres: Record<string, Json> }
      const asking = (conversationId: string, approvalUntil: number | null): Json => ({ conversationId, requestId: 'm1', agentId: 'a', status: 'done', approvalUntil })
      return { ...opening, postgres: { ...postgres, timeZone: 'America/Maceio', boardReplies: [asking('c', 9), asking('d', null)] } }
    }
    server.calls = []
    await live()
  })

  test('is found when the app opens, without opening its conversation', () => {
    expect(asked('agentReplies')).toEqual([{ conversationId: 'c' }])
    expect(waits()).toEqual(['p1', 'p2'])
    expect(store.waitingCount).toBe(3) // …and the question of the inbox
    expect(store.serverZone).toBe('America/Maceio')
  })

  test('is decided as any other approval, and says how it ended', async () => {
    const [p1, p2] = store.proposals()
    expect(await store.decideProposal(p1!, true)).toMatchObject({ status: 'done' })
    expect(await store.decideProposal(p2!, false)).toMatchObject({ status: 'refused' })
    expect(asked('decideApproval')).toEqual([{ id: 'p1', decision: 'approved' }, { id: 'p2', decision: 'refused' }])
    expect(waits()).toEqual([])
  })

  test("that the server decided but whose outcome can't be read says so, and doesn't come back", async () => {
    const [p1] = store.proposals()
    const others = line.call
    line.call = (method, params) => {
      if (method === 'agentReplies') throw new Refused('not now')
      return others(method, params)
    }
    expect(await store.decideProposal(p1!, true)).toBe('unconfirmed')
    expect(waits()).toEqual(['p2'])
  })

  test("whose end the news brought first says it when it can't be read again", async () => {
    const [p1] = store.proposals()
    const others = line.call
    line.call = (method, params) => {
      if (method === 'agentReplies') throw new Refused('not now')
      return others(method, params)
    }
    decide = async () => {
      await news({ type: 'agent_replies', conversationId: 'c', replies: [proposing('p2'), proposing('p1', 'done')] })
      return null
    }
    expect(await store.decideProposal(p1!, true)).toMatchObject({ id: 'p1', status: 'done' })
    expect([store.notice, store.problem]).toEqual([null, null])
  })

  describe('that a service was still running', () => {
    const nowIs = (status: string): Json[] => [
      proposing('p2'),
      reply('rp1', 'done', { proposal: { id: 'p1', tool: 'service_propose', status, service: 'Mail', call: 'send_message', arguments: '{}', createdAt: 1, expiresAt: 9 } }),
    ]
    beforeEach(async () => {
      await news({ type: 'agent_replies', conversationId: 'c', replies: nowIs('pending') })
      decide = () => {
        server.replies = nowIs('running')
        return null
      }
      const running = await store.decideProposal(store.proposals().find((r) => r.proposal?.id === 'p1')!, true)
      expect(running).toMatchObject({ status: 'running' })
    })

    test('and failed later is told then, wherever this person is, and only once', async () => {
      expect([store.notice, store.problem]).toEqual([null, null])
      await news({ type: 'agent_replies', conversationId: 'c', replies: nowIs('failed') })
      expect(store.problem).toBe(`Mail, send_message: ${endingWords('serviceFailed')}`)
      store.problem = null
      await news({ type: 'agent_replies', conversationId: 'c', replies: nowIs('failed') })
      expect(store.problem).toBeNull()
    })

    test('and ended with the line down is told once it is back', async () => {
      server.replies = nowIs('unknown')
      await line.hear({ kind: 'down' })
      await line.hear({ kind: 'hello', client: 'y' })
      await settled()
      expect(store.problem).toBe(`Mail, send_message: ${endingWords('serviceUnknown')}`)
    })

    test('and ended as another did tells both, each by its service', async () => {
      const both = (status: string): Json[] => ['p1', 'p2'].map((id, i) =>
        reply(`r${id}`, 'done', { proposal: { id, tool: 'service_propose', status, service: ['Mail', 'Agenda'][i]!, call: 'send', arguments: '{}', createdAt: 1, expiresAt: 9 } }))
      await news({ type: 'agent_replies', conversationId: 'c', replies: [nowIs('running')[1]!, both('pending')[1]!] })
      decide = () => {
        server.replies = both('running')
        return null
      }
      await store.decideProposal(store.proposals().find((r) => r.proposal?.id === 'p2')!, true)
      await news({ type: 'agent_replies', conversationId: 'c', replies: both('done') })
      expect(store.notice).toBe(`Mail, send: ${endingWords('serviceDone')} Agenda, send: ${endingWords('serviceDone')}`)
    })

    test('is told to nobody else', async () => {
      store.phase = 'signedOut'
      await live()
      await news({ type: 'agent_replies', conversationId: 'c', replies: nowIs('failed') })
      expect(store.problem).toBeNull()
    })
  })

  test('two quick taps decide it once, and one refused lets go only of its own', async () => {
    const [p1, p2] = store.proposals()
    const refusals: (() => void)[] = []
    decide = () => new Promise((_, refuse) => refusals.push(() => refuse(new Refused('no'))))
    const first = store.decideProposal(p1!, true)
    const second = store.decideProposal(p2!, true)
    expect(await store.decideProposal(p1!, false)).toBeNull()
    expect(asked('decideApproval')).toHaveLength(2)

    refusals[0]!()
    await expect(first).rejects.toThrow('no')
    expect([store.isDeciding(p1!), store.isDeciding(p2!)]).toEqual([false, true])
    expect(await store.decideProposal(p2!, true)).toBeNull()
    expect(asked('decideApproval')).toHaveLength(2)
    expect(waits()).toEqual(['p1', 'p2'])

    refusals[1]!()
    await expect(second).rejects.toThrow('no')
  })

  test('takes own words with an approval only, and only when there are any', async () => {
    const [p1, p2] = store.proposals()
    store.writeOver('p1', { title: 'Mine' })
    expect(store.wordsOver('p1')).toEqual({ title: 'Mine' })
    await store.decideProposal(p1!, true, { title: 'Mine' })
    expect(store.wordsOver('p1')).toBeNull()
    await store.decideProposal(p2!, false, { title: 'Mine' })
    expect(asked('decideApproval')).toEqual([{ id: 'p1', decision: 'approved', texts: { title: 'Mine' } }, { id: 'p2', decision: 'refused' }])
  })

  test('with no words of their own, an approval names none', async () => {
    await store.decideProposal(store.proposals()[0]!, true, {})
    expect(asked('decideApproval')).toEqual([{ id: 'p1', decision: 'approved' }])
  })

  describe('whose answer was lost', () => {
    const lost = (): never => {
      throw new Error('the line fell')
    }

    test('but that the server took says how it ended', async () => {
      const [p1] = store.proposals()
      store.writeOver('p1', { title: 'Mine' })
      decide = () => {
        server.replies = [proposing('p2'), proposing('p1', 'done')]
        return lost()
      }
      expect(await store.decideProposal(p1!, true)).toMatchObject({ id: 'p1', status: 'done' })
      expect(waits()).toEqual(['p2'])
      expect(store.wordsOver('p1')).toBeNull()
    })

    test('and that still waits was not decided: it says there was no connection', async () => {
      const [p1] = store.proposals()
      decide = lost
      await expect(store.decideProposal(p1!, true)).rejects.toMatchObject({ offline: true })
      expect(waits()).toEqual(['p1', 'p2'])
    })

    test('with nothing to tell which, it is not said to have been refused or not sent', async () => {
      const [p1] = store.proposals()
      store.writeOver('p1', { title: 'Mine' })
      const others = line.call
      line.call = (method, params) => (method === 'agentReplies' || method === 'decideApproval' ? lost() : others(method, params))
      expect(await store.decideProposal(p1!, true)).toBe('unconfirmed')
      expect(store.wordsOver('p1')).toEqual({ title: 'Mine' })
    })
  })

  /** Each call of `method` waits for the test: `bring` answers with what the server has by then. */
  const held = (method: string): { bring: () => void }[] => {
    const calls: { bring: () => void }[] = []
    const others = line.call
    line.call = (name, params) => (name === method ? new Promise((resolve) => calls.push({ bring: () => resolve(others(name, params)) })) : others(name, params))
    return calls
  }

  test('two decided at once each say how they ended, whichever read comes first', async () => {
    const [p1, p2] = store.proposals()
    const [decisions, reads] = [held('decideApproval'), held('agentReplies')]
    const [first, second] = [store.decideProposal(p1!, true), store.decideProposal(p2!, false)]
    decisions[0]!.bring()
    await settled()
    decisions[1]!.bring()
    await settled()
    // The read of the first went out before the second was decided: it says nothing here.
    for (let i = 0; i < reads.length; i++) {
      reads[i]!.bring()
      await settled()
    }
    expect(await first).toMatchObject({ id: 'p1', status: 'done' })
    expect(await second).toMatchObject({ id: 'p2', status: 'refused' })
    expect(waits()).toEqual([])
    expect([store.notice, store.problem]).toEqual([null, null])
  })

  test('many decided at once are all read back', async () => {
    const names = Array.from({ length: 24 }, (_, i) => `p${i}`)
    let list = names.map((id) => proposing(id))
    // One after another, and each read takes as long as two decisions: all but the last ones are overtaken.
    let turn = Promise.resolve()
    const read = line.call
    line.call = async (method, params) => {
      const answer = read(method, params)
      if (method === 'agentReplies') for (let i = 0; i < 2; i++) await settled()
      return answer
    }
    decide = async ({ id }) => {
      turn = turn.then(settled)
      await turn
      list = list.map((r) => ((r as { id: string }).id === `r${id}` ? proposing(id, 'done') : r))
      server.replies = list
      return null
    }
    await news({ type: 'agent_replies', conversationId: 'c', replies: list })
    const ended = await Promise.all(store.proposals().map((r) => store.decideProposal(r, true)))
    expect(ended.map((p) => (p === 'unconfirmed' || p === null ? p : p.status))).toEqual(names.map(() => 'done'))
  })

  test('news from before a decision, come after it, is not how it ended', async () => {
    const [p1] = store.proposals()
    const reads = held('agentReplies')
    const going = store.decideProposal(p1!, true)
    await settled()
    await news({ type: 'agent_replies', conversationId: 'c', replies: [proposing('p2'), proposing('p1')] })
    reads[0]!.bring()
    await settled()
    reads[1]?.bring()
    expect(await going).toMatchObject({ id: 'p1', status: 'done' })
  })

  test('a server that never says how it ended is asked a few times, and no more', async () => {
    const [p1] = store.proposals()
    decide = () => null
    server.calls = []
    expect(await store.decideProposal(p1!, true)).toBe('unconfirmed')
    expect(asked('agentReplies')).toHaveLength(3)
  })

  describe.each(DOUBTS)('whose end could not be read, after %s', (_, failure, offline) => {
    const back = async (): Promise<void> => {
      await line.hear({ kind: 'hello', client: 'y' })
      await settled()
    }
    /** The server takes it, and the line falls before its answer. */
    const cutOff = async (status: string): Promise<unknown> => {
      const [p1] = store.proposals()
      decide = async () => {
        server.replies = [proposing('p2'), proposing('p1', status)]
        await line.hear({ kind: 'down' })
        throw failure()
      }
      // The opening of a conversation with nothing else waiting names it no more.
      const others = line.call
      line.call = (method, params) => {
        const answer = others(method, params)
        return method === 'snapshot' ? { ...(answer as object), postgres: { methods: server.methods!, agents: { service: 'available' } } } : answer
      }
      return store.decideProposal(p1!, status !== 'refused')
    }

    test('is told once the line is back, and only once', async () => {
      store.writeOver('p1', { text: 'Mine' })
      expect(await cutOff('done')).toBe('unconfirmed')
      expect(store.notice).toBeNull()
      await back()
      expect(store.notice).toBe('Guardado. Você pode mudar ou apagar na página Memória.')
      expect(store.wordsOver('p1')).toBeNull()
      store.notice = null
      await store.reload()
      await settled()
      expect(store.notice).toBeNull()
    })

    test('and that ended badly is told as a problem', async () => {
      await cutOff('failed')
      await back()
      expect(store.notice).toBeNull()
      expect(store.problem).toMatch(/^Nada foi guardado: este agente já guarda/)
    })

    test('still waiting says nothing yet, and says how it ends', async () => {
      const [p1] = store.proposals()
      decide = () => { throw failure() }
      await expect(store.decideProposal(p1!, true)).rejects.toMatchObject({ offline })
      await news({ type: 'agent_replies', conversationId: 'c', replies: [proposing('p2'), proposing('p1')] })
      expect(store.notice).toBeNull()
      await news({ type: 'agent_replies', conversationId: 'c', replies: [proposing('p2'), proposing('p1', 'done')] })
      expect(store.notice).toBe('Guardado. Você pode mudar ou apagar na página Memória.')
    })

    test('decided again, says how it ended and not that it was decided already', async () => {
      const [p1] = store.proposals()
      decide = () => { throw failure() }
      await expect(store.decideProposal(p1!, true)).rejects.toMatchObject({ offline })
      decide = () => {
        server.replies = [proposing('p2'), proposing('p1', 'done')]
        throw new Refused('That proposal was already decided.')
      }
      expect(await store.decideProposal(p1!, true)).toMatchObject({ id: 'p1', status: 'done' })
      expect(store.notice).toBeNull()
    })

    test('is still told when the next decision, which brought it, says its own', async () => {
      const [p1, p2] = store.proposals()
      const others = line.call
      decide = () => {
        server.replies = [proposing('p2'), proposing('p1', 'done')]
        throw failure()
      }
      line.call = (method, params) => {
        if (method === 'agentReplies') throw new Error('the line fell')
        return others(method, params)
      }
      expect(await store.decideProposal(p1!, true)).toBe('unconfirmed')
      line.call = others
      decide = () => {
        server.replies = [proposing('p2', 'refused'), proposing('p1', 'done')]
        return null
      }
      expect(await store.decideProposal(p2!, false)).toMatchObject({ status: 'refused' })
      const lost = store.notice
      expect(lost).toMatch(/^Guardado/)
      store.tell('Recusado.', true) // as the card does
      expect(store.notice).toBe(`${lost} Recusado.`)
    })

    test('is told to nobody else', async () => {
      await cutOff('done')
      await line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })
      await back()
      store.opened('c')
      await settled()
      expect([store.notice, store.problem]).toEqual([null, null])
    })
  })

  test('is found and decided with the AI service out', async () => {
    const others = line.call
    line.call = (method, params) => {
      const answer = others(method, params)
      if (method !== 'snapshot') return answer
      const { postgres, ...opening } = answer as { postgres: Record<string, Json> }
      return { ...opening, postgres: { ...postgres, agents: { service: 'unavailable', manage: false } } }
    }
    await live()
    expect(waits()).toEqual(['p1', 'p2'])
    expect(await store.decideProposal(store.proposals()[0]!, true)).toMatchObject({ id: 'p1', status: 'done' })
    // It comes back: what waited goes on waiting.
    await news({ type: 'agent_access', access: { service: 'available', manage: false } })
    await settled()
    expect(waits()).toEqual(['p2'])
  })

  test('keeps what was being typed while the line is down, and nothing of it for the next person', async () => {
    store.typeOver('p1', { title: 'Half a' })
    store.writeOver('p2', { title: 'Mine' })
    store.phase = 'offline'
    expect(waits()).toEqual([])
    store.phase = 'live'
    await store.reload()
    await settled()
    expect(waits()).toEqual(['p1', 'p2'])
    expect([store.wordsTyped('p1'), store.wordsOver('p2')]).toEqual([{ title: 'Half a' }, { title: 'Mine' }])
    store.phase = 'signedOut'
    expect([store.wordsTyped('p1'), store.wordsOver('p2')]).toEqual([null, null])
  })

  test('that the server no longer takes says why, keeps the own words and is read again', async () => {
    const [p1] = store.proposals()
    store.writeOver('p1', { title: 'Mine' })
    decide = () => {
      server.replies = [proposing('p2'), proposing('p1', 'revoked')]
      throw new Refused('That proposal was already decided.')
    }
    await expect(store.decideProposal(p1!, true, { title: 'Mine' })).rejects.toThrow('already decided')
    expect(store.wordsOver('p1')).toEqual({ title: 'Mine' })
    expect(waits()).toEqual(['p2'])
    expect(store.endedProposals().map((r) => r.proposal?.ending)).toEqual(['revokedKept'])
  })

  test('changes with the news when it ends on another device', async () => {
    await news({ type: 'agent_replies', conversationId: 'c', replies: [proposing('p2', 'expired'), proposing('p1', 'done')] })
    expect(waits()).toEqual([])
    expect(store.waitingCount).toBe(1)
    expect(store.endedProposals().map((r) => r.proposal?.ending).sort()).toEqual(['expiredKept', 'memoryDone'])
    expect(asked('decideApproval')).toEqual([])
  })

  test("that this phone can't show whole is listed, and never sent", async () => {
    await news({ type: 'agent_replies', conversationId: 'c', replies: [proposing('p1', 'pending', { alsoTells: 'everyone' })] })
    const [p1] = store.proposals()
    expect(p1!.proposal?.decidable).toBe(false)
    expect(await store.decideProposal(p1!, true)).toBeNull()
    expect(await store.decideProposal(p1!, false)).toBeNull()
    expect(asked('decideApproval')).toEqual([])
  })

  test('decided before signing out says nothing afterwards', async () => {
    const [p1] = store.proposals()
    let answer = (): void => {}
    decide = () => new Promise((resolve) => { answer = () => resolve(null) })
    const going = store.decideProposal(p1!, true)
    store.phase = 'signedOut'
    answer()
    expect(await going).toBeNull()
    expect(asked('agentReplies')).toHaveLength(1)
  })

  test('decided says nothing to who signed out while its end was read back', async () => {
    const [p1] = store.proposals()
    let readBack = (): void => {}
    const others = line.call
    line.call = (method, params) => {
      const answer = others(method, params)
      return method === 'agentReplies' ? new Promise((resolve) => { readBack = () => resolve(answer) }) : answer
    }
    const going = store.decideProposal(p1!, true)
    await settled()
    store.phase = 'signedOut'
    readBack()
    expect(await going).toBeNull()
  })

  describe('and can only be refused for now', () => {
    const held = (id: string): Json => ({ ...(proposing(id) as object), approvalUnavailable: true })
    const why = (): (string | null)[] => store.proposals().map((r) => r.held(store.paused))
    const channel = (more: Record<string, Json> = {}): Json => ({ type: 'conversation', conversation: { id: 'c', kind: 'channel', name: 'team', members: ['a'], ...more } })

    test.each<[string, Json]>([
      ['someone’s role', { type: 'people', people: [{ id: 'me', name: 'Me', role: 'member' }] }],
      ['a service', { type: 'connections' }],
      ['a computer', { type: 'agent_computers' }],
      ['a folder', { type: 'docs' }],
      ['what an agent may do', { type: 'agent', agent: { id: 'a', name: 'Ana', wiki: 'none' } }],
      ['who answers in the channel', channel({ answers: 'auto' })],
    ])('is read again, away from its conversation, when %s changes, and is free again the same way', async (_, event) => {
      server.replies = [held('p1')]
      await news(event)
      await settled()
      expect(asked('agentReplies')).toHaveLength(2) // the first is the opening's
      expect([waits(), why()]).toEqual([['p1'], ['changed']])

      server.replies = [proposing('p1')]
      await news({ type: 'connections' })
      await settled()
      expect(why()).toEqual([null])
    })

    test('is read once more for all the news that comes while it is being read, on screen or not', async () => {
      store.opened('c')
      await settled()
      server.calls = []
      const others = line.call
      let answer = (): void => {}
      line.call = (method, params) => {
        const list = others(method, params)
        return method === 'agentReplies' ? new Promise((resolve) => { answer = () => resolve(list) }) : list
      }
      await news(channel({ answers: 'auto' }))
      for (let i = 0; i < 20; i++) await news({ type: i % 2 === 0 ? 'docs' : 'connections' })
      expect(asked('agentReplies')).toHaveLength(1)
      answer()
      await settled()
      answer()
      await settled()
      expect(asked('agentReplies')).toHaveLength(2)
    })

    test('is read once for a change of who answers in the conversation on screen', async () => {
      store.opened('c')
      await settled()
      server.calls = []
      await news(channel({ answers: 'auto' }))
      await settled()
      expect(asked('agentReplies')).toEqual([{ conversationId: 'c' }])
    })

    test('asks nothing while nothing waits, nor for a message there', async () => {
      server.calls = []
      await news(channel({ unread: 2 }))
      await news({ type: 'agent_replies', conversationId: 'c', replies: [proposing('p1', 'refused')] })
      await news({ type: 'connections' })
      await settled()
      expect(asked('agentReplies')).toEqual([])
    })

    test('is not approved from a card of before, and is refused from it', async () => {
      const [before] = store.proposals()
      await news({ type: 'agent_replies', conversationId: 'c', replies: [held('p2'), held('p1')] })
      expect(await store.decideProposal(before!, true, { text: 'mine' })).toBeNull()
      expect(asked('decideApproval')).toEqual([])
      expect(waits()).toEqual(['p1', 'p2'])
      await store.decideProposal(before!, false)
      expect(asked('decideApproval')).toEqual([{ id: 'p1', decision: 'refused' }])
    })

    test('while agents are paused, and is free once they are back, with nothing asked of the server', async () => {
      server.calls = []
      await news({ type: 'agents_paused', paused: true })
      expect(why()).toEqual(['paused', 'paused'])
      const [p1] = store.proposals()
      expect(await store.decideProposal(p1!, true)).toBeNull()
      expect(asked('decideApproval')).toEqual([])
      await news({ type: 'agents_paused', paused: false })
      expect(why()).toEqual([null, null])
      expect(asked('agentReplies')).toEqual([])
      expect(await store.decideProposal(p1!, true)).toMatchObject({ status: 'done' })
    })
  })

  test('waits for nobody on a server that takes no decision', async () => {
    server.methods = ['agentReplies']
    await live()
    expect(waits()).toEqual([])
  })
})

describe('a message kept in the wiki', () => {
  const said = (more: Record<string, Json> = {}): Promise<void> =>
    news({ type: 'message', message: { id: 'm2', conversationId: 'c', author: { kind: 'person', id: 'me' }, text: 'We open at nine', at: 2, ...more } })

  test('is offered only where the server takes it', async () => {
    await said()
    expect(store.keepsInWiki(store.messageById('m2')!)).toBe(false)
    server.methods = [...server.methods!, 'wikiKeepMessage']
    await store.reload()
    await said()
    expect(store.keepsInWiki(store.messageById('m2')!)).toBe(true)
    await news({ type: 'conversation', conversation: { id: 'c', kind: 'channel', name: 'team', members: ['a'], people: [{ id: 'me', since: 1 }] } })
    expect(store.keepsInWiki(store.messageById('m2')!)).toBe(false)
  })

  test('goes once for two quick taps, and says it was kept', async () => {
    await said()
    const others = line.call
    line.call = (method, params) => (others(method, params), method === 'wikiKeepMessage' ? 0 : null)
    const m = store.messageById('m2')!
    expect(await Promise.all([store.keepInWiki(m), store.keepInWiki(m)])).toEqual([true, false])
    expect(asked('wikiKeepMessage')).toEqual([{ messageId: 'm2', clientId: expect.any(String) }])
    expect(store.notice).toBe('Mensagem guardada na wiki')
  })

  test('that the server refuses says why, and not that it was kept', async () => {
    await said()
    line.call = () => { throw new Refused('Not yours.') }
    await expect(store.keepInWiki(store.messageById('m2')!)).rejects.toThrow('Not yours.')
    expect(store.notice).toBeNull()
  })

  test('says nothing to who signed out meanwhile', async () => {
    await said()
    let answer = (): void => {}
    line.call = () => new Promise((resolve) => { answer = () => resolve(0) })
    const going = store.keepInWiki(store.messageById('m2')!)
    store.phase = 'signedOut'
    answer()
    await going
    expect(store.notice).toBeNull()
  })
})

describe('the invites', () => {
  test('and the rights to them are read again when the server says so, and only live', async () => {
    const { invitesRevision, people } = store
    expect(store.loaded).toBe(true)
    await news({ type: 'invites' })
    expect(store.invitesRevision).toBe(invitesRevision + 1)
    // The same people again: a permission changed, by a role.
    await news({ type: 'people', people: [{ id: 'me', name: 'Me' }] })
    expect(store.people).not.toBe(people)
    await store.reload()
    expect(store.invitesRevision).toBe(invitesRevision + 2)
    await line.hear({ kind: 'notify', body: 'signed-out' })
    expect(store.loaded).toBe(false)
  })

  test("the server's no is a no, and an answer that never came is a doubt, looked up in the list", async () => {
    const others = line.call
    const rights = new InviteRights({ role: 'owner', permissions: ['invite_members'] })
    const desk = new InviteDesk(store, 'https://ana.example.com')
    const make = () => desk.make(new InviteDraft(), rights, rights, { agents: [], channels: [], teams: [] })
    let failure: unknown = new Refused('not you')
    line.call = (method, params) => {
      others(method, params)
      if (method === 'openInvites') return []
      throw failure
    }
    await expect(make()).rejects.toThrow('not you')
    expect([desk.unsure, asked('openInvites')]).toEqual([false, []])
    failure = new Error('the line went')
    expect(await make()).toBeNull()
    expect([desk.unsure, asked('openInvites')]).toEqual([true, [{}]])
    const sent = { role: 'member', access: { mode: 'picked', sectors: [], agents: [], channels: [] } }
    expect(asked('invitePerson')).toEqual([sent, sent])
  })
})

/** The answers of one method, each given when the test says; `null` refuses. */
function writing(method: string): ((accepted: boolean) => Promise<void>)[] {
  const answers: ((accepted: boolean) => Promise<void>)[] = []
  const others = line.call
  line.call = (name, params) => {
    const answer = others(name, params)
    if (name !== method) return answer
    return new Promise((done, fail) => answers.push(async (accepted) => {
      if (accepted) done(null)
      else fail(new Refused('no'))
      await settled()
    }))
  }
  return answers
}

/** For a look picked where how dark this phone is doesn't matter. */
const darkness = (): void => {}

describe('the preferences', () => {
  /** A person's own settings, as the server sends them: without the installation's. */
  const told = (more: Record<string, Json>): Promise<void> => news({ type: 'settings', settings: { workspaceName: 'Me', theme: 'light', language: 'pt', ...more } })

  test('go up each by its own method, with nothing of the others', async () => {
    await store.setLook('dark', darkness)
    await store.setLanguage('en')
    await store.setPaused(true)
    await store.setMyPicture('data:image/jpeg;base64,AA')
    await store.setMyPicture(null)
    expect(server.calls.filter(([name]) => /^(set|pause|update)/.test(name))).toEqual([
      ['setMyTheme', { theme: 'dark' }],
      ['setMyLanguage', { language: 'en' }],
      ['pauseAgents', { paused: true }],
      ['setMyPicture', { picture: 'data:image/jpeg;base64,AA' }],
      ['setMyPicture', { picture: null }],
    ])
    expect([store.theme, store.language, store.paused]).toEqual(['dark', 'en', true])
    expect(store.problem).toBeNull()
  })

  test('changed on another device show here, and keep the ones that did not come', async () => {
    await told({ theme: 'dark', language: 'en' })
    expect([store.theme, store.language]).toEqual(['dark', 'en'])
    expect(store.settings.raw.workspacePicture).toBe('data:image/png;base64,CC')
    await news({ type: 'agents_paused', paused: true })
    expect(store.paused).toBe(true)
    await told({ theme: 'system' })
    expect([store.theme, store.paused]).toEqual(['system', true])
  })

  test('refused go back to what was there, and say so', async () => {
    const answers = writing('setMyTheme')
    void store.setLook('dark', darkness)
    expect(store.theme).toBe('dark')
    await answers[0]!(false)
    expect(store.theme).toBe('light')
    expect(store.problem).toContain('no')
  })

  test('picked twice in a row end in the last one, one write at a time', async () => {
    const answers = writing('setMyTheme')
    void store.setLook('dark', darkness)
    void store.setLook('system', darkness)
    expect(asked('setMyTheme')).toEqual([{ theme: 'dark' }])
    await told({ theme: 'dark' })
    await answers[0]!(true)
    expect(asked('setMyTheme')).toEqual([{ theme: 'dark' }, { theme: 'system' }])
    expect(store.theme).toBe('system')
    await answers[1]!(false)
    expect(store.theme).toBe('dark')
  })

  test('one refused leaves the other on its way', async () => {
    const themes = writing('setMyTheme')
    const languages = writing('setMyLanguage')
    void store.setLook('dark', darkness)
    void store.setLanguage('en')
    await languages[0]!(false)
    expect([store.theme, store.language]).toEqual(['dark', 'pt'])
    await themes[0]!(true)
    expect(store.theme).toBe('dark')
  })

  test('accepted while an older state was on its way stay', async () => {
    let bring = (): void => {}
    const others = line.call
    line.call = (name, params) => {
      const answer = others(name, params)
      return name === 'snapshot' ? new Promise((done) => { bring = () => done(answer) }) : answer
    }
    const reading = store.reload()
    await settled()
    const picking = store.setLook('dark', darkness)
    await told({ theme: 'dark' })
    server.settings.theme = 'dark'
    bring()
    await reading
    await settled()
    bring()
    await picking
    expect(store.theme).toBe('dark')
  })

  test('the app speaks the language the server confirmed, not the one being asked for', async () => {
    const answers = writing('setMyLanguage')
    void store.setLanguage('en')
    expect([store.language, store.settings.raw.language]).toEqual(['en', 'pt'])
    await answers[0]!(true)
    expect(store.settings.raw.language).toBe('en')
  })

  test('overtaken by another device end in the last one the server says', async () => {
    const answers = writing('setMyTheme')
    void store.setLook('dark', darkness)
    await told({ theme: 'system' })
    await answers[0]!(true)
    expect(store.theme).toBe('system')
  })

  test('overtaken by a change that only a new state brings end in that one', async () => {
    const answers = writing('setMyTheme')
    const picking = store.setLook('dark', darkness)
    server.settings.theme = 'system' // changed elsewhere after this one landed, while the line was down
    await store.reload()
    await answers[0]!(true)
    await picking
    expect(store.theme).toBe('system')
  })

  test('paused, here or elsewhere, nobody shows at work', async () => {
    await news({ type: 'agent_replies', conversationId: 'c', replies: [reply('r1', 'running')] })
    const going = (): string[] => store.goingReplies('c', null).map((r) => r.id)
    expect(going()).toEqual(['r1'])
    await news({ type: 'agents_paused', paused: true })
    expect(going()).toEqual([])
    await news({ type: 'agents_paused', paused: false })
    expect(going()).toEqual(['r1'])
    await store.setPaused(true)
    expect(going()).toEqual([])
  })

  test('the owner and the admins look after the installation, and a member does not', async () => {
    const as = (role: string): Promise<void> => news({ type: 'people', people: [{ id: 'me', name: 'Me', role }], former: [] })
    const admins: boolean[] = []
    for (const role of ['owner', 'admin', 'member']) {
      await as(role)
      admins.push(store.isAdmin)
    }
    expect(admins).toEqual([true, true, false])
  })

  test('leave the screen with the access, and an answer from before changes nothing', async () => {
    server.postgres = { firstSetup: { later: false }, arrival: { agentIds: ['a'], byId: 'p' } }
    await store.reload()
    expect([store.firstSetup, store.arrival]).not.toContain(null)
    const answers = writing('setMyTheme')
    void store.setLook('dark', darkness)
    erased.length = 0
    await line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })
    expect(erased).toEqual(['s'])
    expect([store.theme, store.language, store.settings.workspaceName, store.arrival, store.firstSetup]).toEqual(['system', null, '', null, null])
    await answers[0]!(false)
    expect([store.theme, store.problem]).toEqual(['system', null])
  })

  test('a name goes without the about when only it changed', async () => {
    await store.setMyName('Mia')
    await store.setMyName('Mia', '')
    expect(asked('setMyName')).toEqual([{ name: 'Mia' }, { name: 'Mia', about: '' }])
  })

  test('a picture put on or taken off, by anyone, shows', async () => {
    await news({ type: 'person_picture', id: 'me', picture: 'data:image/png;base64,AA' })
    expect(store.me?.picture).toBe('data:image/png;base64,AA')
    await news({ type: 'person_picture', id: 'me', picture: null })
    expect(store.me?.picture).toBeNull()
  })
})

const REFUSED = 'Não consegui salvar a configuração.'
const UNSURE = 'Não deu para saber se a configuração foi salva. Confira antes de tentar de novo.'
const PROFILE_UNSURE = 'Não deu para saber se o perfil foi salvo. Confira antes de tentar de novo.'

describe.each(DOUBTS)('a change that got %s', (_, failure) => {
  let taken: boolean
  let reaches: boolean
  let me: Record<string, Json>

  const lacking = { firstSetup: { later: false }, arrival: { agentIds: ['a'], byId: 'p' } }

  beforeEach(async () => {
    server.agents = []
    server.postgres = { ...lacking }
    taken = true
    reaches = true
    me = { id: 'me', name: 'Me', about: '', picture: null }
    const others = line.call
    line.call = (name, params) => {
      if (name === 'snapshot') {
        if (!reaches) throw new Error('no line')
        return { ...(others(name, params) as object), people: [me] }
      }
      const answer = others(name, params)
      const sent = params as Record<string, Json>
      if (name === 'pauseAgents') {
        if (taken && sent.paused === true) server.settings.paused = true
        else if (taken) delete server.settings.paused
      } else if (name === 'setMyLanguage') {
        if (taken) server.settings.language = sent.language!
      } else if (name === 'setMyName' || name === 'setMyPicture') {
        if (taken) me = { ...me, ...sent }
      } else if (name === 'putOffFirstSetup') {
        if (taken) server.postgres = { ...server.postgres, firstSetup: { later: sent.later! } }
      } else if (name === 'endArrival') {
        if (taken) server.postgres = { firstSetup: server.postgres.firstSetup! }
      } else return answer
      throw failure()
    }
    await store.reload()
  })

  test('that the server has when it is read again says nothing', async () => {
    await store.setPaused(true)
    await store.setLanguage('en')
    await store.setMyName('Ana', 'Sales')
    await store.setMyPicture('data:x')
    expect([store.paused, store.language, store.me?.name, store.me?.about, store.me?.picture]).toEqual([true, 'en', 'Ana', 'Sales', 'data:x'])
    await store.tellAbout('Ana', 'Support')
    await store.setMyPicture(null)
    await store.setPaused(false)
    expect([store.paused, store.me?.about, store.me?.picture, store.problem]).toEqual([false, 'Support', null, null])
  })

  test('is not said refused while nobody knows, and what the server has shows once it is read', async () => {
    reaches = false
    await store.setPaused(true)
    expect([store.paused, store.problem]).toEqual([true, UNSURE])
    await expect(store.setMyName('Ana')).rejects.toMatchObject({ why: PROFILE_UNSURE, offline: true })
    await expect(store.setMyPicture('data:x')).rejects.toMatchObject({ why: PROFILE_UNSURE })
    await store.tellAbout('Ana', 'Sales')
    expect(store.problem).toBe(PROFILE_UNSURE)
    reaches = true
    await store.reload()
    expect([store.paused, store.me?.name, store.me?.about, store.me?.picture]).toEqual([true, 'Ana', 'Sales', 'data:x'])
  })

  test('that the server never took goes back once it is read', async () => {
    taken = false
    await store.setPaused(true)
    expect([store.paused, store.problem]).toEqual([false, UNSURE])
    await expect(store.setMyName('Ana')).rejects.toMatchObject({ why: PROFILE_UNSURE })
    // The same as it was before, with no state read since: it proves nothing.
    reaches = false
    await expect(store.setMyName('Me')).rejects.toMatchObject({ why: PROFILE_UNSURE })
  })

  test('of a step of the opening is told as any other: only when nobody knows', async () => {
    await store.leftStep('firstAgent', true)
    await store.leftStep('team')
    expect([store.firstSetup, store.arrival, store.problem]).toEqual([{ agentId: null, later: true }, null, null])

    for (const [step, later] of [['firstAgent', true], ['team', false]] as const) {
      server.postgres = { ...lacking }
      reaches = true
      await store.reload()
      store.problem = null
      reaches = false
      await store.leftStep(step, later)
      expect(store.problem).toBe(UNSURE)
      // The line is back: what the server took shows.
      reaches = true
      await store.reload()
      expect(step === 'team' ? store.arrival : store.firstSetup).toEqual(step === 'team' ? null : { agentId: null, later: true })

      server.postgres = { ...lacking }
      taken = false
      await store.reload()
      store.problem = null
      await store.leftStep(step, later)
      expect([store.problem, store.firstSetup, store.arrival]).toEqual([UNSURE, { agentId: null, later: false }, { agentIds: ['a'], byId: 'p' }])
      taken = true
    }
  })

  test('of the AI left for later is told too, though its agent was there all along', async () => {
    const made = { firstSetup: { later: false, agentId: 'z' } }
    const others = line.call
    line.call = (name, params) => {
      if (name !== 'putOffFirstSetup') return others(name, params)
      if (taken) server.postgres = { firstSetup: { ...made.firstSetup, later: true } }
      throw failure()
    }
    for (const [took, problem] of [[true, null], [false, UNSURE]] as const) {
      server.postgres = { ...made }
      taken = took
      await store.reload()
      store.problem = null
      await store.leftStep('ai', true)
      expect([store.problem, store.firstSetup]).toEqual([problem, { agentId: 'z', later: took }])
    }
  })

  test.each([['firstAgent', true, 'putOffFirstSetup'], ['team', false, 'endArrival']] as const)('of the step %s, refused, says why, and says nothing to who comes next', async (step, later, method) => {
    const others = line.call
    let end = (_: unknown): void => {}
    line.call = (name, params) => (name === method ? new Promise((_, fail) => { end = fail }) : others(name, params))
    const refused = store.leftStep(step, later)
    end(new Refused('Agora não.'))
    await refused
    expect(store.problem).toBe(`${REFUSED} Agora não.`)

    store.problem = null
    const left = store.leftStep(step, later)
    await line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })
    end(new Error('the line went'))
    await left
    expect([store.problem, store.firstSetup, store.arrival]).toEqual([null, null, null])
  })

  test('says nothing of who was here to who comes next', async () => {
    const others = line.call
    let lose = (): void => {}
    line.call = (name, params) => (name === 'setMyName' || name === 'pauseAgents' ? new Promise((_, fail) => { const before = lose; lose = () => { before(); fail(failure()) } }) : others(name, params))
    const telling = store.tellAbout('Ana', 'Sales')
    const pausing = store.setPaused(true)
    await settled()
    await line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })
    lose()
    await Promise.all([telling, pausing])
    expect([store.problem, store.paused]).toEqual([null, false])
  })

  test('refused by the server is still a refusal', async () => {
    const others = line.call
    line.call = (name, params) => { if (name === 'setMyName') throw new Refused('Nome repetido.'); return others(name, params) }
    await expect(store.setMyName('Ana')).rejects.toMatchObject({ why: 'Nome repetido.', offline: false })
    await store.tellAbout('Ana', 'Sales')
    expect(store.problem).toBe('Não consegui salvar o que você faz. Nome repetido.')
  })
})

describe('the pause, for who is not an administrator', () => {
  const alone = { id: 'd', kind: 'dm', name: 'a', members: [] }
  beforeEach(async () => {
    const others = line.call
    line.call = (name, params) => {
      const answer = others(name, params)
      if (name !== 'snapshot') return answer
      return { ...(answer as object), people: [{ id: 'me', name: 'Me', role: 'member' }], conversations: [{ id: 'c', kind: 'channel', name: 'team', members: ['a'] }, alone, { id: 'p', kind: 'dm', name: 'Bia', members: [] }] }
    }
    await store.reload()
  })
  const said = (): boolean[] => [store.paused, ...['d', 'c', 'p'].map((id) => store.offOver(id, null) === 'paused')]

  test('shows as it opens and as it changes, and goes with it', async () => {
    expect([store.isAdmin, ...said()]).toEqual([false, false, false, false, false])
    await news({ type: 'agents_paused', paused: true })
    expect(said()).toEqual([true, true, false, false])
    await news({ type: 'agent_replies', conversationId: 'c', replies: [reply('r1', 'cancelled')] })
    expect(said()).toEqual([true, true, true, false])
    await news({ type: 'agents_paused', paused: false })
    expect(said()).toEqual([false, false, false, false])
    server.settings.paused = true
    await store.reload()
    expect(said()).toEqual([true, true, false, false])
    delete server.settings.paused
    await store.reload()
    expect(said()).toEqual([false, false, false, false])
  })

  /** Why no agent answers: everywhere, with an agent alone, in a channel, and with a person. */
  const why = (): unknown[] => [store.agentsOff, ...['d', 'c', 'p'].map((id) => store.offOver(id, null))]

  test('is why no agent answers only while an AI service is here, and each changes with the app open', async () => {
    const mine = Routine.decode({ id: 'r1', name: 'r1', agentId: 'a', owner: 'me' })
    const theirs = Routine.decode({ id: 'r2', name: 'r2', agentId: 'a', scope: 'channel' })
    const runs = (): boolean[] => [store.runs(mine), store.runs(theirs)]
    const access = (service: string) => news({ type: 'agent_access', access: { service, manage: false } })
    await access('available')
    expect([why(), runs()]).toEqual([[null, null, null, null], [true, false]])
    await news({ type: 'agents_paused', paused: true })
    expect([why(), runs()]).toEqual([['paused', 'paused', null, null], [false, false]])
    await access('unavailable')
    expect([why(), runs()]).toEqual([['service', 'service', null, null], [false, false]])
    await news({ type: 'agents_paused', paused: false })
    expect([why(), runs()]).toEqual([['service', 'service', null, null], [false, false]])
    await access('available')
    expect([why(), runs()]).toEqual([[null, null, null, null], [true, false]])
  })

  test('leaves the screens as they were where the server does not say whether an AI service is here', async () => {
    const mine = Routine.decode({ id: 'r1', name: 'r1', agentId: 'a', owner: 'me' })
    const unsaid: Record<string, Json>[] = [{ type: 'agent_access', access: { manage: false } }, { type: 'agent_access' }]
    for (const event of unsaid) {
      await news(event)
      expect([why(), store.runs(mine)]).toEqual([[null, null, null, null], true])
    }
    server.postgres = { agents: { service: 'unavailable', manage: false } }
    await store.reload()
    expect(why()).toEqual(['service', 'service', null, null])
    // One that can't be read says nothing new, and one that comes without it takes it back.
    const others = line.call
    line.call = (name, params) => { if (name === 'snapshot') throw new Error('no line'); return others(name, params) }
    await store.reload()
    expect(why()).toEqual(['service', 'service', null, null])
    line.call = others
    server.postgres = {}
    await store.reload()
    expect(why()).toEqual([null, null, null, null])
  })

  test.each([
    ['done', (a: { bring: (body: Json) => void }) => a.bring(null), null],
    ['refused', (a: { fail: (e: Error) => void }) => a.fail(new Refused('Not now.')), 'Não consegui rodar a rotina. Not now.'],
    ['without an answer', (a: { fail: (e: Error) => void }) => a.fail(new Error('the line fell')), 'Não deu para saber se deu certo. Confira antes de tentar de novo.'],
  ])('two quick taps on "Rodar agora" ask once, and the button comes back when it ends %s', async (_what, end, problem) => {
    const answers: { bring: (body: Json) => void; fail: (e: Error) => void }[] = []
    const others = line.call
    line.call = (name, params) => {
      const answer = others(name, params)
      return name === 'runRoutine' ? new Promise((bring, fail) => answers.push({ bring, fail })) : answer
    }
    const [one, other] = ['r1', 'r2'].map((id) => Routine.decode({ id, name: id, agentId: 'a', owner: 'me' })) as [Routine, Routine]
    const on = (): boolean[] => [one, other].map((r) => !store.isAsking(r))
    let drawn = on()
    const stop = store.subscribe(() => { drawn = on() })
    const taps = [store.run(one), store.run(one)]
    await settled()
    expect([asked('runRoutine'), drawn]).toEqual([[{ id: 'r1' }], [false, true]])
    taps.push(store.run(other))
    await settled()
    expect([asked('runRoutine').length, drawn]).toEqual([2, [false, false]])
    end(answers[0]!)
    await settled()
    expect([drawn, store.problem]).toEqual([[true, false], problem])
    answers[1]!.bring(null)
    await Promise.all(taps)
    void store.run(one)
    await settled()
    expect([asked('runRoutine').length, drawn]).toEqual([3, [false, true]])
    // Nor does it stay off for whoever signs in next, whose own request the old end doesn't touch.
    store.phase = 'signedOut'
    expect(on()).toEqual([true, true])
    store.phase = 'live'
    void store.run(one)
    answers[2]!.bring(null)
    await settled()
    expect(on()).toEqual([false, true])
    stop()
  })

  test('that comes as "Rodar agora" is tapped is what the app says, and not that it ran', async () => {
    const others = line.call
    line.call = (name, params) => { if (name === 'runRoutine') throw new Refused('Os agentes estão pausados.'); return others(name, params) }
    await store.run(Routine.decode({ id: 'r1', name: 'r1', agentId: 'a', owner: 'me' }))
    expect([store.problem, store.notice]).toEqual(['Não consegui rodar a rotina. Os agentes estão pausados.', null])
  })
})

interface LookCase { name: string; theme: string; black: boolean; steps: string[]; look: string; blackAfter: boolean; sent: string[]; refused: boolean; unsure?: boolean }
// The same table runs on the iPhone's Core (PreferencesTests.swift).
const TABLE: LookCase[] = JSON.parse(readFileSync(join(import.meta.dirname, '../../../../look-cases.json'), 'utf8'))
// A server that failed leaves what a lost answer leaves.
const LOOKS = [...TABLE, ...TABLE.filter((look) => look.steps.includes('lose')).map((look) => ({ ...look, name: `${look.name} (the server failed)`, steps: look.steps.map((step) => (step === 'lose' ? 'fail' : step)) }))]

describe('the look, picked while something else happens', () => {
  test.each(LOOKS)('$name', async (look) => {
    server.settings.theme = look.theme
    await store.reload()
    let black = look.black
    let answer = (_no?: Error | InstanceType<typeof Refused>): void => {}
    let bring: (() => void) | null = null
    let held = false
    let down = false
    const others = line.call
    line.call = (name, params) => {
      if (name === 'snapshot' && down) throw new Error('no line')
      const known = others(name, params)
      if (name === 'setMyTheme') return new Promise((done, fail) => { answer = (no) => (no === undefined ? done(null) : fail(no)) })
      if (name !== 'snapshot' || !held) return known
      held = false
      return new Promise((done) => { bring = () => done(known) })
    }
    const take = (): void => { server.settings.theme = (asked('setMyTheme').at(-1) as { theme: string }).theme }
    const steps: Record<string, (what: string) => unknown> = {
      pick: (what) => void store.setLook(what as Look, (dark) => { black = dark }),
      take,
      answer: () => answer(),
      accept: () => { take(); answer() },
      refuse: () => answer(new Refused('no')),
      lose: () => answer(new Error('the line went')),
      fail: () => answer(new Refused('The server could not answer.', 'failed')),
      elsewhere: (theme) => { server.settings.theme = theme },
      told: () => news({ type: 'settings', settings: { workspaceName: 'Me', theme: server.settings.theme!, language: 'pt' } }),
      reload: () => store.reload(),
      ask: () => { held = true; void store.reload() },
      bring: () => bring?.(),
      down: () => { down = true },
      up: () => { down = false; return store.reload() },
      shows: (what) => expect(store.look(black)).toBe(what),
      leave: () => line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null }),
    }
    for (const step of look.steps) {
      const [name, what] = step.split(' ')
      await steps[name!]!(what ?? '')
      if (name === 'pick') expect(store.look(black)).toBe(what)
      await settled()
    }
    expect({ look: store.look(black), black, sent: asked('setMyTheme').map((p) => (p as { theme: string }).theme), refused: store.problem?.startsWith(REFUSED) ?? false, unsure: store.problem === UNSURE })
      .toEqual({ look: look.look, black: look.blackAfter, sent: look.sent, refused: look.refused, unsure: look.unsure ?? false })
    // Nothing is left on its way: what the server says next is what shows.
    if (!look.steps.includes('leave')) {
      await steps.elsewhere!('light')
      await steps.told!('')
      expect(store.look(black)).toBe('light')
    }
  })
})

describe('the first opening', () => {
  test('comes from the server, for the owner and for who was invited', async () => {
    expect([store.firstSetup, store.arrival]).toEqual([null, null])
    server.postgres = { firstSetup: { later: false }, arrival: { agentIds: ['a'], byId: 'p' } }
    await store.reload()
    expect(store.firstSetup).toEqual({ agentId: null, later: false })
    expect(store.arrival).toEqual({ agentIds: ['a'], byId: 'p' })
  })

  describe('who answers whom an invite brought', () => {
    let answers: { bring: (body: Json) => Promise<void>; lose: () => Promise<void> }[]
    beforeEach(async () => {
      server.methods?.push('arrival')
      server.postgres = { agents: { service: 'unavailable', manage: false }, arrival: { agentIds: [], byId: 'p' } }
      answers = []
      const others = line.call
      line.call = (name, params) => {
        const known = others(name, params)
        if (name !== 'arrival') return known
        return new Promise((done, fail) => answers.push({ bring: (body) => { done(body); return settled() }, lose: () => { fail(new Error('the line went')); return settled() } }))
      }
      await store.reload()
      server.calls = []
    })
    const connected = async (): Promise<void> => {
      await news({ type: 'ai' })
      await news({ type: 'people', people: [{ id: 'me', name: 'Me' }] })
      await news({ type: 'agent_access', access: { service: 'available', manage: false } })
      await news({ type: 'agent', agent: { id: 'a', name: 'Ana' } })
    }

    test('is read again when an AI service is connected, once at a time, and the last read stays', async () => {
      expect([store.agentsOff, store.arrival?.agentIds]).toEqual(['service', []])
      await connected()
      expect(asked('arrival')).toHaveLength(1)
      await answers[0]!.bring({ agentIds: [], byId: 'p' })
      expect(asked('arrival')).toHaveLength(2)
      await answers[1]!.bring({ agentIds: ['a'], byId: 'p' })
      expect([asked('arrival').length, store.agentsOff, store.arrival]).toEqual([2, null, { agentIds: ['a'], byId: 'p' }])
    })

    test.each<[string, Record<string, Json>]>([
      ['an AI service', { type: 'ai' }],
      ['the people', { type: 'people', people: [{ id: 'me', name: 'Me' }] }],
      ['an agent', { type: 'agent', agent: { id: 'a', name: 'Ana' } }],
    ])('is read again with news of %s, and after the whole state that was on its way when it came', async (_, event) => {
      await news(event)
      await answers[0]!.bring({ agentIds: ['a'], byId: 'p' })
      expect([asked('arrival').length, store.arrival?.agentIds]).toEqual([1, ['a']])
      let state = (): void => {}
      const others = line.call
      line.call = (name, params) => {
        const known = others(name, params)
        return name === 'snapshot' ? new Promise((done) => { state = () => done(known) }) : known
      }
      await line.hear({ kind: 'down' })
      void line.hear({ kind: 'hello', client: 'y' })
      await settled()
      await news(event)
      expect(asked('arrival')).toHaveLength(1)
      state()
      await settled()
      expect([store.phase, asked('arrival').length, store.arrival?.agentIds]).toEqual(['live', 2, []])
    })

    test('stays as it was without an answer that can be read, and nothing is said', async () => {
      const was = store.arrival
      await news({ type: 'ai' })
      await answers[0]!.lose()
      await news({ type: 'ai' })
      await answers[1]!.bring({})
      expect([store.arrival, store.problem]).toEqual([was, null])
    })

    test('is over when the server says so, and is asked for no more', async () => {
      await news({ type: 'ai' })
      await answers[0]!.bring(null)
      await news({ type: 'ai' })
      expect([store.arrival, asked('arrival').length]).toEqual([null, 1])
    })

    test('gives way to a whole state that came meanwhile, and to a sign out', async () => {
      await news({ type: 'ai' })
      server.postgres.arrival = { agentIds: ['a'], byId: 'p' }
      await store.reload()
      await answers[0]!.bring({ agentIds: [], byId: 'p' })
      expect(store.arrival?.agentIds).toEqual(['a'])
      await line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })
      await answers[1]!.bring({ agentIds: ['b'], byId: 'p' })
      expect(store.arrival).toBeNull()
    })

    test('is not asked for where the server has no such method, nor for who no invite brought', async () => {
      server.methods = server.methods?.filter((name) => name !== 'arrival')
      await store.reload()
      await connected()
      server.methods?.push('arrival')
      server.postgres = {}
      await store.reload()
      await connected()
      expect(asked('arrival')).toEqual([])
    })
  })

  test('is put off, and closed, by its own methods', async () => {
    await store.putOffFirstSetup()
    await store.endArrival()
    expect(asked('putOffFirstSetup')).toEqual([{ later: true }])
    expect(asked('endArrival')).toEqual([{}])
  })

  test('tells the server of each step left, and of no agent put off once there is one', async () => {
    server.agents = []
    server.postgres = { firstSetup: { later: false }, arrival: { agentIds: [], byId: 'p' } }
    await store.reload()
    await store.leftStep('deal')
    await store.leftStep('firstAgent')
    expect([asked('putOffFirstSetup'), asked('endArrival')]).toEqual([[], []])
    await store.leftStep('firstAgent', true)
    await store.leftStep('team')
    expect([asked('putOffFirstSetup'), asked('endArrival')]).toEqual([[{ later: true }], [{}]])

    // Made on the owner's other phone, while this one was asking.
    expect(store.lacksFirstAgent).toBe(true)
    await news({ type: 'agent', agent: { id: 'b', name: 'Bia' } })
    expect(store.lacksFirstAgent).toBe(false)
    await store.leftStep('firstAgent', true)
    expect(asked('putOffFirstSetup')).toHaveLength(1)
  })

  test('that could not be put off says so, and goes on', async () => {
    const answers = writing('putOffFirstSetup')
    const putting = store.putOffFirstSetup()
    await answers[0]!(false)
    await expect(putting).resolves.toBeUndefined()
    expect(store.problem).toContain('no')
  })

  test.each<[string, Json, string]>([
    ['nothing', null, 'Resposta vazia do servidor.'],
    ['something that cannot be read', { nope: 1 }, 'Resposta inesperada do servidor.'],
  ])('whose making got %s for an answer is made once, though asked for twice', async (_, answer, why) => {
    const others = line.call
    line.call = (name, params) => {
      const said = others(name, params)
      if (name !== 'createAgent') return said
      server.agents = [{ id: 'made', name: 'Ana', instructions: '' }]
      return answer
    }
    const { newAgent } = await import('../../core/AgentForm')
    await expect(store.createAgent({ ...newAgent, name: 'Ana' }, false)).rejects.toMatchObject({ why, offline: false })
    expect(await store.createAgent({ ...newAgent, name: 'Ana' }, false)).toBe('made')
    expect(asked('createAgent')).toHaveLength(1)
  })

  test('asks for the first agent as the first, and any other as any other', async () => {
    const others = line.call
    line.call = (name, params) => (others(name, params), name === 'createAgent' ? { id: 'a', name: 'Ana' } : others(name, params))
    const { newAgent } = await import('../../core/AgentForm')
    await store.createAgent({ ...newAgent, name: 'Ana' }, false, true)
    await store.createAgent({ ...newAgent, name: 'Bia' }, false)
    expect(asked('createAgent').map((p) => (p as { first?: boolean }).first)).toEqual([true, undefined])
  })

  test.each<[string, { method: string; why: () => Error; offline: boolean } | null, boolean]>([
    ['taken', null, true],
    ['taken, though a channel was not', { method: 'setChannelMembers', why: () => new Refused('no'), offline: false }, true],
    ...DOUBTS.map(([after, why, offline]) => [`that got ${after}`, { method: 'updateAgent', why, offline }, true] as [string, { method: string; why: () => Error; offline: boolean }, boolean]),
    ['refused', { method: 'updateAgent', why: () => new Refused('no'), offline: false }, false],
  ])('the change of an agent may be saved, or surely is not: one %s', async (_, fails, saved) => {
    const { agentFields } = await import('../../core/AgentForm')
    const others = line.call
    line.call = (name, params) => {
      if (name === fails?.method) throw fails.why()
      return others(name, params)
    }
    const a = store.agent('a')!
    const was = agentFields(a)
    const mayBeSaved = vi.fn()
    const saving = store.updateAgent(a, was, { ...was, role: 'Meu', channels: { add: [], remove: ['c'] } }, mayBeSaved)
    await (fails === null ? saving : expect(saving).rejects.toMatchObject({ offline: fails.offline }))
    expect(mayBeSaved).toHaveBeenCalledTimes(saved ? 1 : 0)
  })
})

describe('the memories a screen shows', () => {
  const memory = (id: string, conversationId: string): Json => ({ id, agentId: 'a', conversationId, text: `words of ${id}`, keptBy: 'me', keptAt: 1, canEdit: true })
  const shown = (): string[] | undefined => shelf.list?.memories.map((m) => m.id)
  let memories: Json[]
  let shelf: MemoryShelf
  let hide: () => void

  beforeEach(async () => {
    memories = [memory('m1', 'c'), memory('m2', 'closed')]
    server.methods = [...server.methods!, 'agentMemories']
    const others = line.call
    line.call = (method, params) => {
      const answer = others(method, params)
      return method === 'agentMemories' ? { memories, more: false } : answer
    }
    await store.reload()
    shelf = new MemoryShelf(store)
    hide = store.shows(shelf)
    await shelf.load()
    shelf.editing = shelf.list!.memories[1]!
    server.calls = []
  })

  test('go when this phone is signed out, and what was being changed closes', async () => {
    expect(shown()).toEqual(['m1', 'm2'])
    await line.hear({ kind: 'notify', body: 'signed-out' })
    expect(store.phase).toBe('signedOut')
    expect([shelf.list, shelf.editing]).toEqual([null, null])
    expect(asked('agentMemories')).toEqual([])
  })

  test('of a conversation this person was taken out of go with it, and are read again', async () => {
    memories = [memory('m1', 'c'), memory('m3', 'c')]
    const told = news({ type: 'conversation_removed', id: 'closed' })
    expect([shown(), shelf.editing]).toEqual([['m1'], null])
    await told
    await settled()
    expect(asked('agentMemories')).toEqual([{ agentId: null }])
    expect(shown()).toEqual(['m1', 'm3'])
  })

  test('of a conversation that went while there was no line go with it, even when they cannot be read again', async () => {
    const others = line.call
    line.call = (method, params) => {
      if (method === 'agentMemories') throw new Error('no answer')
      return others(method, params)
    }
    store.conversations = [...store.conversations, new Conversation({ id: 'closed', kind: 'channel', name: 'closed' })]
    await store.reload()
    await settled()
    expect([shown(), shelf.editing]).toEqual([['m1'], null])
  })

  test('of a conversation this person lost do not come back with a read from before', async () => {
    const others = line.call
    const bring: ((list: Json) => void)[] = []
    line.call = (method, params) => (method === 'agentMemories' ? new Promise((done) => bring.push(done)) : others(method, params))
    void shelf.load()
    await news({ type: 'conversation_removed', id: 'closed' })
    await settled()
    bring[0]!({ memories, more: false })
    await settled()
    expect(shown()).toEqual(['m1'])
    bring[1]!({ memories: [memory('m1', 'c')], more: false })
    await settled()
    expect([shown(), bring.length]).toEqual([['m1'], 2])
  })

  test('are left alone once their screen is gone', async () => {
    hide()
    await news({ type: 'conversation_removed', id: 'closed' })
    await settled()
    expect(asked('agentMemories')).toEqual([])
  })
})

describe('the steps of a routine\'s run whose list is open', () => {
  const request = Message.decode({ id: 'run', conversationId: 'c', author: { kind: 'routine', id: 'weekly' } })
  const steps = (): unknown[] => asked('routineSteps')
  let shelf: StepsShelf
  let hide: () => void

  beforeEach(async () => {
    server.methods = [...server.methods!, 'routineSteps']
    server.snapshot = { ...server.snapshot, routines: [{ id: 'weekly', agentId: 'a', conversationId: 'c', scope: 'channel' }] }
    const others = line.call
    line.call = (method, params) => {
      const other = others(method, params)
      return method === 'routineSteps' ? { going: false, recorded: true, steps: [{ at: 1, what: 'start' }] } : other
    }
    await store.reload()
    server.calls = []
    shelf = new StepsShelf(store, request)
    hide = store.showsSources(shelf)
    await settled()
  })

  test('are read as it opens and as the line comes back, by the method and the id the server takes', async () => {
    expect([steps(), shelf.told?.steps.length]).toEqual([[{ requestId: 'run' }], 1])
    await store.reload()
    await settled()
    expect(steps()).toHaveLength(2)
  })

  test('go with the routine, and nothing more is asked once the list is closed', async () => {
    await news({ type: 'routine_removed', id: 'weekly' })
    await settled()
    expect(steps()).toHaveLength(2)
    hide()
    await news({ type: 'routines_changed' })
    await settled()
    expect(steps()).toHaveLength(2)
  })

  test('are told only by a server on PostgreSQL that lists the method, and asked about only with the app in sight', () => {
    expect([store.servesSteps, store.inSight]).toEqual([true, true])
    store.pause()
    expect(store.inSight).toBe(false)
  })
})

describe('what the routine on screen can look up', () => {
  const sources = (): unknown[] => asked('routineSources')
  let answer: () => Json | Promise<Json>
  let shelf: SourcesShelf
  let hide: () => void

  beforeEach(async () => {
    answer = () => ({ kinds: ['wiki'] })
    server.methods = [...server.methods!, 'routineSources']
    server.snapshot = { ...server.snapshot, routines: [{ id: 'weekly', agentId: 'a', conversationId: 'c', scope: 'channel' }] }
    const others = line.call
    line.call = (method, params) => {
      const other = others(method, params)
      return method === 'routineSources' ? answer() : other
    }
    await store.reload()
    server.calls = []
    shelf = new SourcesShelf(store, Routine.decode({ id: 'weekly', agentId: 'a', conversationId: 'c', scope: 'channel' }))
    hide = store.showsSources(shelf)
    await settled()
  })

  test('is read as it opens, by the method and the id the server takes', () => {
    expect(sources()).toEqual([{ id: 'weekly' }])
    expect(shelf.sources?.kinds).toEqual(['wiki'])
  })

  test.each(['routines_changed', 'connections', 'docs', 'skills_changed'])('is read again when the server says %s', async (type) => {
    await news({ type })
    await settled()
    expect(sources()).toHaveLength(2)
  })

  test('is not asked of a server that lists nothing, though it answers whatever else', async () => {
    expect(store.servesSources).toBe(true)
    const others = line.call
    line.call = (method, params) => {
      const answer = others(method, params)
      if (method !== 'snapshot') return answer
      const { postgres: _, ...older } = answer as Record<string, Json>
      return older
    }
    server.calls = []
    await store.reload()
    await settled()
    expect([store.serves('routineSources'), store.servesSources]).toEqual([false, false])
    expect(sources()).toEqual([])
  })

  test('is read again when the line comes back', async () => {
    await store.reload()
    await settled()
    expect(sources()).toHaveLength(2)
  })

  test('stays through what changes nothing of who reads its channel, and goes with a change of it', async () => {
    const c = { id: 'c', kind: 'channel', name: 'team', members: ['a'] }
    await news({ type: 'conversation', conversation: { ...c, unread: 4 } })
    await settled()
    expect(sources()).toHaveLength(1)
    answer = () => new Promise<Json>(() => {})
    await news({ type: 'conversation', conversation: { ...c, members: ['a', 'other'] } })
    expect([shelf.sources, shelf.failed]).toEqual([null, false])
    expect(sources()).toHaveLength(2)
  })

  test('one the network loses goes again while its screen is open, and no more after', async () => {
    vi.useFakeTimers()
    try {
      answer = () => { throw new Error('lost') }
      await news({ type: 'docs' })
      await vi.advanceTimersByTimeAsync(0)
      expect([shelf.sources?.kinds, shelf.failed, sources().length]).toEqual([['wiki'], false, 2])
      await vi.advanceTimersByTimeAsync(1000)
      expect(sources()).toHaveLength(3)
      hide()
      await vi.advanceTimersByTimeAsync(60_000)
      expect([sources().length, shelf.failed]).toEqual([3, false])
    } finally {
      vi.useRealTimers()
    }
  })

  test('a refusal of the server is said at once', async () => {
    answer = () => { throw new Refused('no') }
    await news({ type: 'docs' })
    await settled()
    expect([shelf.failed, sources().length]).toEqual([true, 2])
  })

  test('with no line, a read lost is no failure', async () => {
    let lose: (e: Error) => void = () => {}
    answer = () => new Promise<Json>((_, reject) => { lose = reject })
    await news({ type: 'people', people: [] })
    await line.hear({ kind: 'down' })
    lose(new Error('lost'))
    await settled()
    expect([store.phase, shelf.sources, shelf.failed]).toEqual(['offline', null, false])
  })

  test('goes when this phone is signed out, and an answer still on its way brings nothing', async () => {
    let late: (json: Json) => void = () => {}
    answer = () => new Promise<Json>((resolve) => { late = resolve })
    await news({ type: 'routines_changed' })
    expect(shelf.sources?.kinds).toEqual(['wiki'])
    await line.hear({ kind: 'notify', body: 'signed-out' })
    expect(store.phase).toBe('signedOut')
    expect(shelf.sources).toBeNull()
    late({ kinds: ['documents'] })
    await settled()
    expect([shelf.sources, shelf.failed]).toEqual([null, false])
  })

  test('goes by the routine as it is read again: whose it is, its agent and its channel', async () => {
    server.methods = [...server.methods!, 'listRoutines']
    const others = line.call
    line.call = (method, params) => {
      const other = others(method, params)
      return method === 'listRoutines' ? [{ id: 'weekly', agentId: 'b', conversationId: 'd', scope: 'me' }] : other
    }
    await store.reload()
    expect(shelf.shared).toBe(true)
    await news({ type: 'routines_changed' })
    await settled()
    expect(shelf.shared).toBe(false)
    const before = sources().length
    await news({ type: 'conversation_removed', id: 'c' })
    await news({ type: 'agent', agent: { id: 'a', name: 'Ana Lia' } })
    expect(sources()).toHaveLength(before)
    await news({ type: 'conversation_removed', id: 'd' })
    expect([shelf.sources, sources().length]).toEqual([null, before + 1])
  })

  test('is left alone once its screen is gone', async () => {
    hide()
    await news({ type: 'routines_changed' })
    await settled()
    expect(sources()).toHaveLength(1)
  })
})

describe('agents in a file', () => {
  const allowed = async (manage: boolean, methods: string[]): Promise<boolean[]> => {
    server.methods = methods
    const { call } = line
    line.call = async (method, params) => {
      const answer = await call(method, params)
      return method === 'snapshot' ? { ...(answer as object), postgres: { methods, agents: { service: 'available', manage } } } : answer
    }
    await store.reload()
    line.call = call
    return [store.exportsAgents, store.importsAgents]
  }

  test('go out and come in for who manages agents, on a server that answers it', async () => {
    const all = ['exportAgents', 'previewAgentFile', 'importAgentFile']
    expect(await allowed(true, all)).toEqual([true, true])
    expect(await allowed(false, all)).toEqual([false, false])
    expect(await allowed(true, ['exportAgents', 'previewAgentFile'])).toEqual([true, false])
    await allowed(true, all)
    await news({ type: 'agent_access', access: { service: 'available', manage: false } })
    expect([store.exportsAgents, store.importsAgents]).toEqual([false, false])
  })

  test.each(DOUBTS)("an import that got %s looks for them in the team, and the server's no is a no", async (_, failure) => {
    const base = line.call
    const file = { size: 2, bytes: async () => new TextEncoder().encode('{}') }
    let lost: Error | InstanceType<typeof Refused> = new Refused('nome repetido')
    let team: Json[] = [{ id: 'a', name: 'Ana' }]
    line.call = async (method, params) => {
      if (method === 'previewAgentFile') return { agents: [{ effort: 'low', handle: 'faro', instructions: '', look: {}, name: 'Faro', role: '', skills: [] }], left: [], skills: [] }
      if (method === 'importAgentFile') throw lost
      const answer = await base(method, params)
      return method === 'snapshot' ? { ...(answer as object), agents: team } : answer
    }
    const desk = new ImportDesk(store)
    await desk.pick(file)
    await expect(desk.confirm()).rejects.toMatchObject({ why: 'nome repetido', offline: false })
    expect(desk.unsure).toBe(false)
    lost = failure()
    await desk.confirm()
    expect([desk.unsure, desk.done]).toEqual([true, null])
    team = [...team, { id: 'n1', name: 'Faro', handle: 'faro' }]
    await store.reload()
    desk.look()
    expect(desk.done).toEqual([{ id: 'n1', name: 'Faro' }])
  })
})

describe("the agents' computers", () => {
  const view = (...agents: string[]): Json => ({ agents, reaches: true, runners: [{ connected: true, id: 'r', name: 'Main', ready: 1, refused: 0, silent: 0 }], server: 'http://localhost' })
  const is = (now: string): Promise<void> => {
    role = now
    return news({ type: 'people', people: [{ id: 'me', name: 'Me', role }], former: [] })
  }
  let role: string
  let said: () => Json
  let change: () => Json

  beforeEach(async () => {
    server.methods = ['agentComputers', 'agentsWithComputer', 'setComputerAccess']
    role = 'admin'
    said = () => view('a')
    change = () => null
    const before = line.call
    line.call = (method, params) => {
      const answer = before(method, params) as Record<string, Json> | null
      if (method === 'snapshot') return { ...answer, people: [{ id: 'me', name: 'Me', role }] }
      if (method === 'agentComputers') return said()
      if (method === 'agentsWithComputer') return ['a']
      if (method === 'setComputerAccess') return change()
      return answer
    }
    await store.reload()
    await store.computers.read()
  })

  test('are read again when the server only says that they changed, after each snapshot and after a pause', async () => {
    expect([store.managesComputers, store.computers.allows('a')]).toEqual([true, true])
    said = () => view()
    await news({ type: 'agent_computers' })
    await settled()
    expect(store.computers.allows('a')).toBe(false)
    const before = asked('agentComputers').length
    await store.reload()
    await settled()
    expect(asked('agentComputers')).toHaveLength(before + 1)
    await news({ type: 'agents_paused', paused: true })
    await settled()
    expect(asked('agentComputers')).toHaveLength(before + 2)
  })

  test('a change says the agent and what, both ways, and a refusal goes to the banner', async () => {
    expect(await store.allowComputer('a', false)).toBe(true)
    expect(await store.allowComputer('a', true)).toBe(true)
    expect(asked('setComputerAccess')).toEqual([{ agentId: 'a', allowed: false }, { agentId: 'a', allowed: true }])
    change = () => { throw new Refused('No.') }
    expect(await store.allowComputer('a', false)).toBe(false)
    expect(store.problem).toBe('Não consegui mudar o acesso. No.')
    expect(store.computers.allows('a')).toBe(true)
  })

  test('whoever is no longer an administrator sees no more than the agents they may have use one', async () => {
    await is('member')
    expect([store.managesComputers, store.computers.view]).toEqual([false, null])
    await settled()
    expect(store.computers.standing(store.agent('a')!)).toBe('ready')
    expect(asked('agentsWithComputer')).toEqual([{}])
    expect(await store.allowComputer('a', false)).toBe(false)
    expect(asked('setComputerAccess')).toEqual([])
  })

  test('pausing the agents is asked about again', async () => {
    const before = asked('agentComputers').length
    await news({ type: 'agents_paused', paused: true })
    await settled()
    expect(asked('agentComputers')).toHaveLength(before + 1)
  })

  test('signing out leaves nothing, and a refusal that comes later is told to no one', async () => {
    let refuse = (_: Error): void => {}
    change = () => new Promise((_, fail) => { refuse = fail }) as unknown as Json
    const going = store.allowComputer('a', false)
    await settled()
    store.phase = 'signedOut'
    expect([store.computers.view, store.computers.holds('a')]).toEqual([null, false])
    refuse(new Refused('No.') as unknown as Error)
    expect(await going).toBe(false)
    expect(store.problem).toBeNull()
  })

  test('a server without them offers nothing and is not asked', async () => {
    server.methods = []
    await store.reload()
    server.calls = []
    await store.computers.read()
    expect([store.managesComputers, store.computers.view, asked('agentComputers')]).toEqual([false, null, []])
  })
})

describe("the month's limits on AI use", () => {
  const agents = { of: 'agent', id: 'a' } as const
  const mine = { of: 'person', id: 'me' } as const
  const near = (id: string, more: Record<string, Json> = {}): Record<string, Json> => ({ of: 'agent', id, name: id, limit: 100, used: 90, ...more })
  const shown = (): string[] => store.nearLimits.map((l) => l.id || l.of)
  const is = (role: string): Promise<void> => {
    server.role = role
    return news({ type: 'people', people: [{ id: 'me', name: 'Me', role }], former: [] })
  }
  let done: (() => void)[]
  let heard: typeof line.call

  beforeEach(async () => {
    heard = line.call
    server.methods = ['aiLimitOf', 'setAiLimitOf', 'dismissAiLimit', 'inbox']
    server.role = 'admin'
    server.answers = { aiLimitOf: { limit: 100, used: 40, held: 0 } }
    server.inbox = { approvals: [], questions: [], limits: [near('a'), { of: 'installation', limit: 900, used: 890 }] }
    await store.reload()
    done = [store.aiLimits.show(agents), store.aiLimits.show(mine)]
    await settled()
  })
  afterEach(() => done.forEach((end) => end()))
  /** What the server throws from now on when it is asked this, in place of what it threw before. */
  const refuses = (what: string, error: () => unknown): void => {
    line.call = (method, params) => {
      const answer = heard(method, params)
      if (method === what) throw error()
      return answer
    }
  }

  test('are read when a screen shows them, again when the server says that the AI changed, and after each snapshot', async () => {
    expect([store.aiLimits.view(agents)?.limit, store.aiLimits.view(mine)?.used]).toEqual([100, 40])
    expect(asked('aiLimitOf')).toEqual([agents, mine])
    server.answers.aiLimitOf = { limit: null, used: 50, held: 0 }
    await news({ type: 'ai' })
    await settled()
    expect(store.aiLimits.view(agents)).toMatchObject({ limit: null, used: 50 })
    await store.reload()
    await settled()
    expect(asked('aiLimitOf')).toHaveLength(6)
  })

  test('a change says whose and how much, and null takes it away', async () => {
    expect(await store.setAiLimit(agents, 0)).toBeNull()
    expect(store.aiLimits.view(agents)?.limit).toBe(0)
    expect(await store.setAiLimit(mine, null)).toBeNull()
    expect(asked('setAiLimitOf')).toEqual([{ ...agents, tokens: 0 }, { ...mine, tokens: null }])
    expect(store.problem).toBeNull()
  })

  test('refused, it says why to who asked; with no answer, that nobody can tell', async () => {
    refuses('setAiLimitOf', () => new Refused('Only administrators.'))
    expect(await store.setAiLimit(agents, 5)).toBe('Não consegui mudar o limite. Only administrators.')
    refuses('setAiLimitOf', () => new Error('the line fell'))
    expect(await store.setAiLimit(agents, 5)).toBe('Não deu para saber se deu certo. Confira antes de tentar de novo.')
    expect([store.problem, store.aiLimits.view(agents)?.limit]).toEqual([null, 100])
  })

  test('whoever is no longer an administrator sees at once no more than their own', async () => {
    expect(shown()).toEqual(['a', 'installation'])
    await is('member')
    expect([store.aiLimits.view(agents), store.aiLimits.changes, shown(), store.needs]).toEqual([null, false, [], []])
    await settled()
    expect(store.aiLimits.view(mine)?.limit).toBe(100)
    expect(asked('aiLimitOf').slice(2)).toEqual([mine])
  })

  test('signing out leaves nothing, and a refusal that comes later is told to no one', async () => {
    let refuse = (_: unknown): void => {}
    server.answers.setAiLimitOf = new Promise((_, fail) => { refuse = fail }) as unknown as Json
    const going = store.setAiLimit(agents, 5)
    await settled()
    store.phase = 'signedOut'
    expect([store.aiLimits.view(agents), store.aiLimits.holds(agents), shown()]).toEqual([null, false, []])
    refuse(new Refused('No.'))
    expect([await going, store.problem]).toEqual([null, null])
  })

  test('one that is near is dismissed by whose it is and how much, the installation’s with no one’s', async () => {
    expect([store.needs.map((n) => n.kind), store.waitingCount]).toEqual([['limits'], 2])
    for (const l of [...store.nearLimits]) expect(await store.dismissLimit(l)).toBe(true)
    expect(asked('dismissAiLimit')).toEqual([{ of: 'agent', id: 'a', limit: 100 }, { of: 'installation', limit: 900 }])
  })

  test('leaves the screen with the server’s yes, and stays with its no', async () => {
    server.inbox = { approvals: [], questions: [], limits: [{ of: 'installation', limit: 900, used: 890 }] }
    await store.dismissLimit(store.nearLimits[0]!)
    expect(shown()).toEqual(['installation'])
    await settled()
    refuses('dismissAiLimit', () => new Refused('No.'))
    await expect(store.dismissLimit(store.nearLimits[0]!)).rejects.toThrow('No.')
    expect(shown()).toEqual(['installation'])
  })

  test('with no answer, the inbox is asked: it may have been dismissed', async () => {
    refuses('dismissAiLimit', () => new Error('the line fell'))
    server.inbox = { approvals: [], questions: [], limits: [] }
    await expect(store.dismissLimit(store.nearLimits[0]!)).rejects.toThrow()
    await settled()
    expect(shown()).toEqual([])
  })

  test('a server that takes no dismissal shows none of them, nor does one that never heard of them read any', async () => {
    server.methods = ['inbox']
    await store.reload()
    server.calls = []
    await news({ type: 'ai' })
    await settled()
    expect([shown(), store.waitingCount, store.aiLimits.view(mine), asked('aiLimitOf')]).toEqual([[], 0, null, []])
  })
})

describe('the room the files of the chats take', () => {
  const methods = ['attachmentRoom', 'dismissAttachmentRoom', 'inbox', 'myAttachmentRoom', 'releaseAttachmentRoom']
  const near = (since: number): Json => ({ approvals: [], questions: [], fileRoom: { limit: 100, used: 90, since } })
  let done: (() => void)[]
  let heard: typeof line.call

  beforeEach(async () => {
    heard = line.call
    server.methods = methods
    server.role = 'admin'
    server.answers = {
      attachmentRoom: { limit: 100, personLimit: 50, used: 90, until: 7, people: [{ id: 'ana', name: 'Ana', used: 90, unseen: 90, part: { files: 2, bytes: 90, mark: 'a' } }], team: { used: 0 } },
      myAttachmentRoom: { limit: 50, used: 3, largest: [] },
      releaseAttachmentRoom: { files: 2, bytes: 90 },
    }
    server.inbox = near(5)
    await store.reload()
    done = [store.fileRoom.all.show(), store.fileRoom.mine.show()]
    await settled()
  })
  afterEach(() => done.forEach((end) => end()))
  /** What the server throws from now on when it is asked this. */
  const refuses = (what: string, error: () => unknown): void => {
    line.call = (method, params) => {
      const answer = heard(method, params)
      if (method === what) throw error()
      return answer
    }
  }
  const ask = () => store.fileRoom.asks(store.fileRoom.all.view!, store.fileRoom.all.view!.people[0]!)!

  test('is read when a screen shows it, and again after each snapshot', async () => {
    expect([store.fileRoom.all.view?.used, store.fileRoom.mine.view?.used]).toEqual([90, 3])
    await store.reload()
    await settled()
    expect([asked('attachmentRoom'), asked('myAttachmentRoom')]).toEqual([[{}, {}], [{}, {}]])
  })

  test('freed, it says how much, and when there was nothing left', async () => {
    await store.freeRoom(ask())
    expect([asked('releaseAttachmentRoom'), store.notice]).toEqual([[{ personId: 'ana', until: 7, mark: 'a' }], 'Espaço liberado: %@|90 B'])
    await settled()
    server.answers.releaseAttachmentRoom = { files: 0, bytes: 0 }
    await store.freeRoom(ask())
    expect([store.notice, store.problem]).toEqual(['Não havia mais nada para liberar.', null])
  })

  test('refused, the server’s own words say why', async () => {
    refuses('releaseAttachmentRoom', () => new Refused('What could be freed changed.'))
    await store.freeRoom(ask())
    expect([store.problem, store.notice]).toEqual(['What could be freed changed.', null])
  })

  test.each<[string, Json, string | null, string | null]>([
    ['gone', { limit: 100, personLimit: 50, used: 0, until: 8, people: [], team: { used: 0 } }, null, 'Espaço liberado: %@|90 B'],
    ['still there', { limit: 100, personLimit: 50, used: 90, until: 8, people: [{ id: 'ana', name: 'Ana', used: 90, unseen: 90, part: { files: 2, bytes: 90, mark: 'a' } }], team: { used: 0 } }, 'Os arquivos não foram apagados. Tente de novo.', null],
    ['not to be known', null, 'Não deu para saber se deu certo. Confira antes de tentar de novo.', null],
  ])('with no answer, it says what came of them once the report is there again: %s', async (_, now, problem, notice) => {
    const before = ask()
    let come = (_json: unknown): void => {}
    refuses('releaseAttachmentRoom', () => new Error('the line fell'))
    server.answers.attachmentRoom = new Promise((done) => { come = done }) as unknown as Json
    const going = store.freeRoom(before)
    await settled()
    expect([asked('attachmentRoom').length, store.problem, store.notice]).toEqual([2, null, null])
    come(now)
    await going
    expect([store.problem, store.notice]).toEqual([problem, notice])
  })

  test('whoever is no longer an administrator sees at once no more than their own, and frees nothing', async () => {
    const before = ask()
    expect(store.needs.map((n) => n.kind)).toEqual(['room'])
    server.role = 'member'
    await news({ type: 'people', people: [{ id: 'me', name: 'Me', role: 'member' }], former: [] })
    expect([store.fileRoom.all.view, store.nearRoom, store.needs, store.waitingCount]).toEqual([null, null, [], 0])
    await store.freeRoom(before)
    await settled()
    expect([store.fileRoom.mine.view?.used, asked('releaseAttachmentRoom')]).toEqual([3, []])
  })

  test('an administrator again, they have the report at once, and nothing confirmed from before frees any', async () => {
    const before = ask()
    for (const role of ['member', 'admin']) {
      server.role = role
      await news({ type: 'people', people: [{ id: 'me', name: 'Me', role }], former: [] })
    }
    await settled()
    expect([store.fileRoom.all.view?.used, asked('attachmentRoom').length, store.fileRoom.stands(before)]).toEqual([90, 2, false])
    await store.freeRoom(before)
    expect(asked('releaseAttachmentRoom')).toEqual([])
  })

  test('signing out leaves nothing, and what ends later is told to no one', async () => {
    let end = (_: unknown): void => {}
    server.answers.releaseAttachmentRoom = new Promise((done) => { end = done }) as unknown as Json
    const going = store.freeRoom(ask())
    await settled()
    store.phase = 'signedOut'
    expect([store.fileRoom.all.view, store.fileRoom.mine.view, store.nearRoom]).toEqual([null, null, null])
    end({ files: 2, bytes: 90 })
    await going
    expect([store.notice, store.problem]).toEqual([null, null])
  })

  test('nearly full, it is dismissed by when it got there, and the same one doesn’t come back', async () => {
    expect([store.nearRoom?.since, store.waitingCount]).toEqual([5, 1])
    expect(await store.dismissRoom(store.nearRoom!)).toBe(true)
    await settled()
    expect([asked('dismissAttachmentRoom'), store.nearRoom, store.waitingCount]).toEqual([[{ since: 5 }], null, 0])
    server.inbox = near(6)
    await news({ type: 'inbox' })
    await settled()
    expect(store.nearRoom?.since).toBe(6)
  })

  test('stays with the server’s no, and with no answer the inbox is asked', async () => {
    refuses('dismissAttachmentRoom', () => new Refused('No.'))
    await expect(store.dismissRoom(store.nearRoom!)).rejects.toThrow('No.')
    await settled()
    expect(store.nearRoom?.since).toBe(5)
    refuses('dismissAttachmentRoom', () => new Error('the line fell'))
    server.inbox = { approvals: [], questions: [] }
    await expect(store.dismissRoom(store.nearRoom!)).rejects.toThrow()
    await settled()
    expect(store.nearRoom).toBeNull()
  })

  test.each(methods.filter((m) => m !== 'inbox'))('a server without %s shows nothing of that part, and isn’t asked', async (without) => {
    const { fileRoom } = store
    server.methods = methods.filter((m) => m !== without)
    await store.reload()
    await settled()
    server.calls = []
    await store.reload()
    await settled()
    expect({ attachmentRoom: fileRoom.all.there, dismissAttachmentRoom: store.nearRoom !== null, myAttachmentRoom: fileRoom.mine.there, releaseAttachmentRoom: fileRoom.frees })
      .toEqual({ attachmentRoom: true, dismissAttachmentRoom: true, myAttachmentRoom: true, releaseAttachmentRoom: without !== 'attachmentRoom', [without]: false })
    expect(asked(without)).toEqual([])
  })
})

describe('the areas a server may not have', () => {
  const areas = ['memory', 'routines', 'skills', 'wiki'] as const
  const there = (): string[] => areas.filter((area) => store.has(area))
  const routine: Json = { id: 'r', agentId: 'a', conversationId: 'c', name: 'Weekly', enabled: true, nextAt: 5 }

  beforeEach(async () => {
    server.snapshot = { routines: [routine] }
    server.answers = { listRoutines: [routine], wikiSearch: [{ title: 'Home', snippet: 'hi' }] }
    server.methods = ['addMemory', 'listRoutines', 'saveSkill', 'wiki', 'wikiSearch', 'pauseAgents']
    await store.reload()
    await settled()
  })

  test('are there while it answers them', async () => {
    expect(there()).toEqual([...areas])
    expect(store.upcomingRoutines.map((r) => r.id)).toEqual(['r'])
    expect((await store.wikiSearch('h')).map((hit) => hit.title)).toEqual(['Home'])
  })

  test('go from the screen already open when the list changes, and nothing leads to them or asks for them', async () => {
    server.methods = ['agentReplies']
    await store.reload()
    await settled()
    server.calls = []
    expect([there(), store.serves('pauseAgents'), store.upcomingRoutines]).toEqual([[], false, []])
    expect([await store.wikiSearch('h'), asked('wikiSearch')]).toEqual([[], []])
  })

  test('are all there on a Tucano that lists nothing, without what only PostgreSQL has', async () => {
    const others = line.call
    line.call = (method, params) => {
      const answer = others(method, params)
      if (method !== 'snapshot') return answer
      const { postgres: _, ...older } = answer as Record<string, Json>
      return older
    }
    await store.reload()
    await settled()
    expect([there(), store.upcomingRoutines.length]).toEqual([[...areas], 1])
    expect([store.serves('wikiSearch', 'postMessage'), store.serves('pauseAgents'), store.serves('setMyLanguage')]).toEqual([true, false, false])
  })
})


describe('the routine webhook of the open sheet', () => {
  let desk: RoutineWebhookDesk
  let dismiss: () => void
  const hook = { id: 'generation', repository: 'team/project', url: 'https://test.example/hooks/generation' }

  beforeEach(async () => {
    server.methods = [...server.methods!, 'routineWebhook', 'configureRoutineWebhook', 'removeRoutineWebhook']
    server.snapshot.routines = [{ id: 'weekly', agentId: 'a', conversationId: 'c', scope: 'channel' }]
    const others = line.call
    line.call = (method, params) => {
      const answer = others(method, params)
      return method === 'routineWebhook' ? { deliveries: [], manageable: true } : answer
    }
    await store.reload()
    desk = new RoutineWebhookDesk(store, Routine.decode({ id: 'weekly', agentId: 'a', conversationId: 'c', scope: 'channel' }))
    dismiss = store.showsRoutineWebhook(desk)
    await settled()
  })

  test.each(['dismiss the sheet', 'sign out', 'switch servers'])('drops a late rotation response when they %s', async (exit) => {
    const others = line.call
    let late: (answer: Json) => void = () => {}
    line.call = (method, params) => {
      const answer = others(method, params)
      return method === 'configureRoutineWebhook' ? new Promise<Json>((resolve) => { late = resolve }) : answer
    }
    const change = desk.configure('team/project')
    expect(asked('configureRoutineWebhook')).toEqual([{ id: 'weekly', repository: 'team/project' }])
    switch (exit) {
      case 'dismiss the sheet':
        dismiss()
        break
      case 'sign out':
        await line.hear({ kind: 'notify', body: 'signed-out' })
        break
      case 'switch servers':
        store.close()
        break
    }

    late({ view: { deliveries: [], manageable: true, hook }, secret: 'old secret' })
    await change
    expect(desk.view).toBeNull()
    expect(desk.secret).toBeNull()
  })

  test.each(['offline', 'connecting'] as const)('drops an issued credential when the line goes %s and rereads on return', async (phase) => {
    server.answers.configureRoutineWebhook = { view: { deliveries: [], manageable: true, hook }, secret: 'before disconnect' }
    await desk.configure('team/project')
    expect(desk.secret).toBe('before disconnect')
    store.phase = phase
    expect(desk.secret).toBeNull()
    expect(desk.view).toBeNull()
    await news({ type: 'routines_changed' })
    expect(asked('routineWebhook')).toHaveLength(1)

    const previous = line.call
    let fresh: (answer: Json) => void = () => {}
    line.call = (method, params) => {
      const answer = previous(method, params)
      return method === 'routineWebhook' ? new Promise<Json>((resolve) => { fresh = resolve }) : answer
    }
    await store.reload()
    expect(asked('routineWebhook')).toHaveLength(2)
    expect(desk.view).toBeNull()
    fresh({ deliveries: [], manageable: true, hook })
    await settled()
    expect(desk.view?.hook).toEqual(hook)
    expect(desk.secret).toBeNull()
  })

  test('keeps an interrupted rotation unconfirmed and does not apply its late answer', async () => {
    const previous = line.call
    let late: (answer: Json) => void = () => {}
    let fresh: (answer: Json) => void = () => {}
    line.call = (method, params) => {
      const answer = previous(method, params)
      if (method === 'configureRoutineWebhook') return new Promise<Json>((resolve) => { late = resolve })
      if (method === 'routineWebhook') return new Promise<Json>((resolve) => { fresh = resolve })
      return answer
    }
    const change = desk.configure('team/project')
    await line.hear({ kind: 'down' })
    expect(store.phase).toBe('offline')
    expect(desk.view).toBeNull()
    expect(desk.problem).toBe('unconfirmed')
    await store.reload()
    late({ view: { deliveries: [], manageable: true, hook }, secret: 'late secret' })
    await change
    expect(desk.view).toBeNull()
    expect(desk.secret).toBeNull()
    fresh({ deliveries: [], manageable: true, hook })
    await settled()
    expect(desk.view?.hook).toEqual(hook)
    expect(desk.problem).toBe('unconfirmed')
    expect(desk.secret).toBeNull()
    expect(asked('configureRoutineWebhook')).toHaveLength(1)
  })

  test('reads delivery history on server news and stops reading when the sheet closes', async () => {
    const others = line.call
    line.call = (method, params) => {
      const answer = others(method, params)
      return method === 'routineWebhook'
        ? { deliveries: [{ id: 'delivery', at: 123, status: 'ignored' }], manageable: true }
        : answer
    }
    await news({ type: 'routines_changed' })
    await settled()
    expect(desk.view?.deliveries).toEqual([{ id: 'delivery', at: 123, status: 'ignored', execution: null }])
    dismiss()
    await news({ type: 'routines_changed' })
    await settled()
    expect(asked('routineWebhook')).toHaveLength(2)
  })

  test('follows the new destination of an open routine and clears credentials when its access is lost', async () => {
    server.methods!.push('listRoutines')
    await store.reload()
    const moved = { id: 'weekly', agentId: 'a', conversationId: 'new-channel', scope: 'channel' }
    const previous = line.call
    let canRead = true
    let late: (answer: Json) => void = () => {}
    line.call = (method, params) => {
      const answer = previous(method, params)
      if (!canRead && method === 'routineWebhook') throw new Refused('Gone')
      if (!canRead && method === 'listRoutines') return new Promise<Json>(() => {})
      if (method === 'configureRoutineWebhook' && asked(method).length === 1) {
        return new Promise<Json>((resolve) => { late = resolve })
      }
      return answer
    }

    const oldChange = desk.configure('team/project')
    server.answers.listRoutines = [moved]
    await news({ type: 'routines_changed' })
    await settled()
    expect(store.routines[0]?.conversationId).toBe(moved.conversationId)
    late({ view: { deliveries: [], manageable: true, hook }, secret: 'old secret' })
    await oldChange
    expect(desk.view?.hook).toBeNull()
    expect(desk.secret).toBeNull()

    server.answers.configureRoutineWebhook = { view: { deliveries: [], manageable: true, hook }, secret: 'new secret' }
    await desk.configure('team/project')
    expect(desk.secret).toBe('new secret')
    await news({ type: 'conversation_removed', id: 'c' })
    await settled()
    expect(desk.secret).toBe('new secret')

    canRead = false
    await news({ type: 'conversation_removed', id: moved.conversationId })
    expect(desk.view).toBeNull()
    expect(desk.secret).toBeNull()
  })
})

describe('how this person\'s day is going', () => {
  const days = (): unknown[] => asked('dayWork')
  const day = (title: string): Json => ({
    underway: { items: [{ id: 'm1', kind: 'request', title, state: 'working', agents: ['a'], at: 1, conversationId: 'c', messageId: 'm1' }] },
    cards: { items: [] }, today: { items: [] }, earlier: { items: [] }, refreshInMs: 86_400_000,
  })
  const titles = (): string[] | undefined => store.day.day?.underway.items.map(({ title }) => title)
  let hide: () => void

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
    server.methods = [...server.methods!, 'dayWork']
    server.answers.dayWork = day('first')
    await Promise.all([store.reload(), vi.advanceTimersByTimeAsync(0)])
    server.calls = []
    hide = store.day.shown()
    await vi.advanceTimersByTimeAsync(0)
  })
  afterEach(() => {
    hide()
    vi.useRealTimers()
  })

  test('is read once a screen shows it, by the method the server takes', () => {
    expect([days(), titles()]).toEqual([[{}], ['first']])
  })

  test('is read again at what changes it, and when the line comes back', async () => {
    server.answers.dayWork = day('second')
    await news({ type: 'team_board', id: 't' })
    await vi.advanceTimersByTimeAsync(3_000)
    expect([days().length, titles()]).toEqual([2, ['second']])
    server.answers.dayWork = day('third')
    await Promise.all([store.reload(), vi.advanceTimersByTimeAsync(3_000)])
    expect([days().length, titles()]).toEqual([3, ['third']])
  })

  test('stays through what is only new to read in a conversation, and not through a change of who reads it', async () => {
    const c = { id: 'c', kind: 'channel', name: 'team', members: ['a'] }
    await news({ type: 'conversation', conversation: { ...c, unread: 4 } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(days()).toHaveLength(1)
    await news({ type: 'conversation', conversation: { ...c, members: ['a', 'other'] } })
    await vi.advanceTimersByTimeAsync(0)
    expect(days()).toHaveLength(2)
  })

  test('lets go of the teams\' cards as soon as the people change, and as the line comes back, before it is read again', async () => {
    const cards = (): number | undefined => store.day.day?.cards.items.length
    server.answers.dayWork = { ...(day('first') as Record<string, Json>), cards: { items: [{ id: 'k', kind: 'card', team: { id: 't', name: 'Team' }, title: 'Sign' }] } }
    store.day.retry()
    await vi.advanceTimersByTimeAsync(0)
    expect([days().length, cards()]).toEqual([2, 1])
    await news({ type: 'people', people: [] })
    expect([days().length, cards()]).toEqual([2, 0])
    await vi.advanceTimersByTimeAsync(3_000)
    expect([days().length, cards()]).toEqual([3, 1])
    await Promise.all([store.reload(), vi.advanceTimersByTimeAsync(0)])
    expect([days().length, cards(), titles()]).toEqual([3, 0, ['first']])
  })

  test('goes with whoever signed out', async () => {
    await line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })
    expect(store.day.day).toBeNull()
  })

  test('is asked only of a server that lists it', async () => {
    expect(store.servesDay).toBe(true)
    server.methods = server.methods!.filter((method) => method !== 'dayWork')
    server.calls = []
    await Promise.all([store.reload(), vi.advanceTimersByTimeAsync(60_000)])
    expect([store.servesDay, days()]).toEqual([false, []])
  })

  test('opens a card on its team\'s board, on the server\'s own page, whatever their ids have in them', () => {
    store.openBoard('a/b #1', 'c/d 2')
    expect(store.page).toBe('http://localhost/#/board/team/a%2Fb%20%231/card/c%2Fd%202')
  })
})
