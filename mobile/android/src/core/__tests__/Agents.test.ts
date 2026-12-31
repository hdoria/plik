import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { Server } from '../../app/Servers'
import { NameTaken, Refusal, Store } from '../../app/Store'
import { AgentAccess } from '../AgentAccess'
import { type AgentFields, agentFields, firstAsked, newAgent } from '../AgentForm'
import { Link } from '../Link'
import { Agent, Conversation, type JSON, Person, Snapshot } from '../Models'
import { Event } from '../Wire'

const { call } = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('expo-crypto', () => import('../../app/__tests__/phone'))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: async () => null, setItem: async () => {} } }))
vi.mock('../../ui/L10n', () => ({ t: (x: string, ...args: unknown[]) => [x, ...args].join('|') }))
vi.mock('../../app/Notifications', () => ({ Notifications: { token: async () => null, leave() {} } }))
vi.mock('../../app/Offline', () => ({
  eraseOffline: () => {},
  Offline: class {
    pending = []
    chatPins = () => new Set<string>()
    favorites = () => []
    muted = () => []
    places = () => null
    savePlaces() {}
    recent = () => null
    cache() {}
    reset() {}
    conversations = () => new Set<string>()
  },
}))
vi.mock('../Link', () => ({
  Link: class {
    call = call
    static Failure = { Refused: class extends Error { readonly offline = false; constructor(readonly why: string, readonly code: string | null = null) { super(why) } }, SignedOut: class {}, Timeout: class {} }
  },
}))

const manager = { service: 'available', manage: true }
const ALL = ['createAgent', 'updateAgent', 'draftAgent', 'aiOptions', 'setChannelMembers']
const team = (agents: JSON | undefined, methods = ALL, role = 'member'): Snapshot =>
  Snapshot.decode({
    you: 'me',
    people: [{ id: 'o', role: 'owner' }, { id: 'me', role }],
    agents: [{ id: 'a1', name: 'Lia', handle: 'lia', color: 'teal', instructions: 'Pesquise.', effort: 'low', web: false }],
    conversations: [
      { id: 'c1', kind: 'channel', name: 'geral', members: ['a1', 'a2'], createdBy: 'me' },
      { id: 'c2', kind: 'channel', name: 'vendas', members: ['a2'], createdBy: 'me' },
    ],
    postgres: { methods, ...(agents !== undefined && { agents }) },
  })

/** The team, with one more agent. */
const joined = (agent: Record<string, JSON>, snapshot = team(manager)): Snapshot => ({ ...snapshot, agents: [...snapshot.agents, Agent.decode(agent)] }) as Snapshot

/** `later`: what the server says from the second reading on. */
async function open(snapshot: Snapshot, answers: Record<string, (p: Record<string, JSON>) => JSON> = {}, later = snapshot) {
  const store = new Store({ id: 's', origin: 'http://localhost', pin: null } as Server, 'test')
  const sent: [string, JSON][] = []
  let read = 0
  call.mockImplementation(async (method: string, p: Record<string, JSON>) => {
    if (method === 'snapshot') return read++ === 0 ? snapshot : later
    sent.push([method, p])
    return answers[method]?.(p) ?? null
  })
  await store.reload()
  return { store, sent }
}

const anId = expect.stringMatching(/^[\w-]{36}$/) as string

beforeEach(() => call.mockReset())

test('who manages agents is what the server says, not the role', async () => {
  const may = async (...of: Parameters<typeof team>) => (await open(team(...of))).store.managesAgents
  expect(await may(manager)).toBe(true)
  expect(await may({ service: 'available', manage: false }, ALL, 'admin')).toBe(false)
  expect(await may(undefined, ALL, 'admin')).toBe(false)
  expect(await may({ manage: 'true' }, ALL, 'admin')).toBe(false)
  expect(await may(manager, ['createAgent'])).toBe(false)
})

test('a draft is offered while an AI service answers', async () => {
  const drafts = async (...of: Parameters<typeof team>) => (await open(team(...of))).store.draftsAgents
  expect(await drafts(manager)).toBe(true)
  expect(await drafts({ service: 'unavailable', manage: true })).toBe(false)
  expect(await drafts(manager, ['createAgent', 'updateAgent'])).toBe(false)
})

test('losing the access hides it at once', async () => {
  const { store } = await open(team(manager))
  const e = Event.decode({ type: 'agent_access', access: { service: 'available', manage: false } })
  ;(store as unknown as { apply(e: Event): void }).apply(e as Event)
  expect(store.managesAgents).toBe(false)
})

test('an agent is made, then put in its channels', async () => {
  const { store, sent } = await open(team(manager), { createAgent: () => ({ id: 'novo', name: 'Ana' }) }, joined({ id: 'novo', name: 'Ana' }))
  const f: AgentFields = { ...newAgent, name: 'Ana', handle: 'ana', instructions: 'Escreva.', channels: { add: ['c2'], remove: [] } }
  expect(await store.createAgent(f, false)).toBe('novo')
  expect(sent).toEqual([
    ['createAgent', { name: 'Ana', look: { color: 'teal' }, instructions: 'Escreva.', clientId: anId }],
    ['setChannelMembers', { id: 'c2', add: ['novo'] }],
  ])
})

test('a channel that refuses does not undo the agent, nor asks for it again', async () => {
  const { store } = await open(team(manager), {
    createAgent: () => ({ id: 'novo' }),
    setChannelMembers: () => { throw new Link.Failure.Refused('You may not do that.') },
  }, joined({ id: 'novo', name: 'Ana' }))
  expect(await store.createAgent({ ...newAgent, name: 'Ana', channels: { add: ['c2'], remove: [] } }, false)).toBe('novo')
  expect(store.problem).toContain('#vendas')
})

test('a change sends what changed, and nothing when nothing did', async () => {
  const { store, sent } = await open(team(manager))
  const a = store.agents[0]
  const was = agentFields(a)
  await store.updateAgent(a, was, was)
  expect(sent).toEqual([])
  await store.updateAgent(a, was, { ...was, role: 'Pesquisa', channels: { add: [], remove: ['c1'] } })
  expect(sent).toEqual([
    ['updateAgent', { id: 'a1', role: 'Pesquisa', was: { role: '' } }],
    ['setChannelMembers', { id: 'c1', remove: ['a1'] }],
  ])
})

const CHANGED = () => { throw new Link.Failure.Refused('That agent changed after you opened it.', 'changed') }
/** The team, with Lia as someone else left her. */
const left = (more: Record<string, JSON>): Snapshot => {
  const now = team(manager)
  return { ...now, agents: now.agents.map((a) => Agent.decode({ ...a.raw, ...more })) } as Snapshot
}

test('a save refused because someone else changed the same brings the agent again, and asks', async () => {
  const { store, sent } = await open(team(manager), { updateAgent: CHANGED }, left({ role: 'Vendas' }))
  const a = store.agents[0]
  const was = agentFields(a)
  const mayBeSaved = vi.fn()
  const saving = store.updateAgent(a, was, { ...was, role: 'Pesquisa', channels: { add: [], remove: ['c1'] } }, mayBeSaved)
  await expect(saving).rejects.toMatchObject({ name: 'Overwrite', fields: ['role'], theirs: { role: 'Vendas' } })
  // Nothing more was sent, not even its channels, and nothing may be saved.
  expect(sent.map(([method]) => method)).toEqual(['updateAgent'])
  expect(mayBeSaved).not.toHaveBeenCalled()
  expect(store.agent('a1')?.role).toBe('Vendas')
})

test('what the person chose to replace is replaced, and what they had read of it is told', async () => {
  const { store, sent } = await open(left({ role: 'Vendas' }))
  const a = store.agents[0]
  const was = { ...agentFields(a), role: '' }
  const saved = vi.fn()
  await store.updateAgent(a, was, { ...was, role: 'Pesquisa' }, saved, [{ role: 'Vendas' }])
  expect(sent).toEqual([['updateAgent', { id: 'a1', role: 'Pesquisa', was: { role: 'Vendas' } }]])
  expect(saved.mock.calls).toEqual([[{ role: 'Pesquisa' }]])
})

test('signed out while the agent is read again, the save is not sent as whoever comes next', async () => {
  const { store, sent } = await open(team(manager), { updateAgent: CHANGED })
  const a = store.agents[0]
  const answer = call.getMockImplementation()!
  call.mockImplementation(async (...args: unknown[]) => { if (args[0] === 'snapshot') { store.phase = 'signedOut'; store.phase = 'live' } return answer(...args) })
  await expect(store.updateAgent(a, agentFields(a), { ...agentFields(a), role: 'Pesquisa' })).rejects.toMatchObject({ code: 'changed' })
  expect(sent).toHaveLength(1)
})

test('a refusal reaches the form in the words of the server', async () => {
  const { store } = await open(team(manager), { updateAgent: () => { throw new Link.Failure.Refused('That name or handle is already in use.', 'name-taken') } })
  const a = store.agents[0]
  const was = agentFields(a)
  await expect(store.updateAgent(a, was, { ...was, name: 'Ana' })).rejects.toEqual(new NameTaken('That name or handle is already in use.'))
})

test('a draft goes with the model chosen for the agent', async () => {
  const { store, sent } = await open(team(manager), { draftAgent: () => ({ role: 'Atendimento', instructions: 'Responda.', access: [] }) })
  const draft = await store.draftAgent('  responder clientes ', { provider: 'openai', model: 'gpt-6-luna' })
  expect([draft.role, draft.instructions]).toEqual(['Atendimento', 'Responda.'])
  await store.draftAgent('responder clientes', null)
  expect(sent).toEqual([
    ['draftAgent', { job: 'responder clientes', ai: { provider: 'openai', model: 'gpt-6-luna' } }],
    ['draftAgent', { job: 'responder clientes' }],
  ])
})

test('an agent is edited, brought back, or left alone', () => {
  const agent = (f: object) => Agent.decode({ id: 'a', ...f })
  const access = new AgentAccess(true, true)
  expect(access.offers(agent({}))).toBe('edit')
  expect(access.offers(agent({ archived: true }))).toBe('restore')
  expect(access.offers(agent({ archived: true, deleted: true }))).toBeNull()
  expect(access.offers(agent({ kind: 'tuca' }))).toBeNull()
  expect([agent({}), agent({ archived: true })].map((a) => new AgentAccess().offers(a))).toEqual([null, null])
})

test('an agent this person does not see is made, and nothing says it went into a channel', async () => {
  const { store, sent } = await open(team(manager), { createAgent: () => ({ id: 'novo', name: 'Ana' }) })
  expect(await store.createAgent({ ...newAgent, name: 'Ana', channels: { add: ['c2'], remove: [] } }, false)).toBeNull()
  expect(sent.map(([method]) => method)).toEqual(['createAgent'])
  expect(store.problem).toBe('%@ foi criado, mas você ainda não vê esse agente. Peça acesso ao dono ou a um administrador.|Ana')
})

// A server that failed may have made it too.
test.each([
  ['an answer that never came', () => new Error('offline'), true],
  ['a failure of the server', () => new Link.Failure.Refused('The server could not answer.', 'failed'), false],
])('asked again after %s, the agent already made is the one used', async (_, failure, offline) => {
  const lost = () => { throw failure() }
  const ana = { id: 'novo', name: 'Ana', handle: 'ana', color: 'teal', instructions: 'Escreva.' }
  const { store, sent } = await open(team(manager), { createAgent: lost }, joined(ana))
  const f: AgentFields = { ...newAgent, name: 'Ana', handle: 'ana', instructions: 'Escreva.', channels: { add: ['c2'], remove: [] } }
  await expect(store.createAgent(f, false)).rejects.toMatchObject({ offline })
  expect(await store.createAgent({ ...f, role: 'Redatora' }, false)).toBe('novo')
  expect(sent).toEqual([
    ['createAgent', { name: 'Ana', look: { color: 'teal' }, instructions: 'Escreva.', clientId: anId }],
    ['updateAgent', { id: 'novo', role: 'Redatora', was: { role: '' } }],
    ['setChannelMembers', { id: 'c2', add: ['novo'] }],
  ])
  expect(store.madeBefore('Ana')).toBeNull()
})

test('going on with a lost creation asks about what someone else changed of it, and not about what was sent of it before', async () => {
  const ana = { id: 'novo', name: 'Ana', handle: 'ana', color: 'teal', instructions: 'Escreva.', role: 'Vendas' }
  let answers = false
  const { store, sent } = await open(team(manager), { createAgent: () => { throw new Error('offline') }, updateAgent: () => { if (!answers) throw new Error('offline'); return null } }, joined(ana))
  const f: AgentFields = { ...newAgent, name: 'Ana', handle: 'ana', instructions: 'Escreva.' }
  await expect(store.createAgent(f, false)).rejects.toMatchObject({ offline: true })
  // Made after all, someone else gave it a role before this person tries again.
  const why = await store.createAgent({ ...f, role: 'Redatora' }, false).catch((e: unknown) => e)
  expect(why).toMatchObject({ name: 'Overwrite', fields: ['role'], theirs: { role: 'Vendas' } })
  expect(sent).toHaveLength(1)
  const known = [{ role: 'Vendas' }]
  await expect(store.createAgent({ ...f, role: 'Redatora' }, false, false, known)).rejects.toMatchObject({ offline: true })
  expect(sent.at(-1)).toEqual(['updateAgent', { id: 'novo', role: 'Redatora', was: { role: 'Vendas' } }])
  // Saved after all: it is this person's own, also for a form opened again, which knows nothing.
  store.agents = store.agents.map((a) => (a.id === 'novo' ? Agent.decode({ ...ana, role: 'Redatora' }) : a))
  answers = true
  expect(await store.createAgent({ ...f, role: 'Revisora' }, false)).toBe('novo')
  expect(sent.at(-1)).toEqual(['updateAgent', { id: 'novo', role: 'Revisora', was: { role: 'Redatora' } }])
})

test('one already made that stays where the person took it out of is said in the words of the server, not as left out', async () => {
  const ana = { id: 'novo', name: 'Ana', handle: 'ana', color: 'teal', instructions: 'Escreva.' }
  // Someone else puts it in #vendas before this person tries again, who may not take it out.
  const now = joined(ana)
  const there = { ...now, conversations: now.conversations.map((c) => (c.id === 'c2' ? new Conversation({ ...c, members: ['a2', 'novo'] }) : c)) } as Snapshot
  const { store, sent } = await open(team(manager), {
    createAgent: () => { throw new Error('offline') },
    setChannelMembers: () => { throw new Link.Failure.Refused('You may not do that.') },
  }, there)
  const f: AgentFields = { ...newAgent, name: 'Ana', handle: 'ana', instructions: 'Escreva.' }
  await expect(store.createAgent(f, false)).rejects.toMatchObject({ offline: true })
  expect(await store.createAgent({ ...f, channels: { add: [], remove: ['c2'] } }, false)).toBe('novo')
  expect(sent.at(-1)).toEqual(['setChannelMembers', { id: 'c2', remove: ['novo'] }])
  expect(store.problem).toBe('You may not do that.')
})

test('asked again when it was not made, or with another name, it is made then', async () => {
  let fails = true
  const { store, sent } = await open(team(manager), { createAgent: (p) => { if (fails) throw new Error('offline'); return { id: 'novo', name: p.name } } }, joined({ id: 'novo', name: 'Bia' }))
  await expect(store.createAgent({ ...newAgent, name: 'Ana', handle: 'ana' }, false)).rejects.toMatchObject({ offline: true })
  fails = false
  expect(await store.createAgent({ ...newAgent, name: 'Bia', handle: 'bia' }, false)).toBe('novo')
  expect(sent.map(([method]) => method)).toEqual(['createAgent', 'createAgent'])
})

test('what may be done to an agent takes the methods too', async () => {
  const offered = async (...of: Parameters<typeof team>) => { const { store } = await open(team(...of)); return store.offers(store.agents[0]) }
  expect(await offered(manager)).toBe('edit')
  expect(await offered(manager, ['createAgent'])).toBeNull()
  expect(await offered({ service: 'available', manage: false }, ALL, 'admin')).toBeNull()
})

test('a draft that takes too long says so, and not that there is no connection', async () => {
  const { store } = await open(team(manager), { draftAgent: () => { throw new Link.Failure.Timeout() } })
  await expect(store.draftAgent('responder clientes', null)).rejects.toMatchObject({ why: 'O rascunho está demorando demais. Tente de novo daqui a pouco.' })
  const { store: other } = await open(team(manager), { draftAgent: () => { throw new Error('offline') } })
  await expect(other.draftAgent('responder clientes', null)).rejects.toMatchObject({ offline: true })
})

test('news about the AI services makes the models be read again', async () => {
  const { store } = await open(team(manager))
  const before = store.aiRevision
  ;(store as unknown as { apply(e: Event | null): void }).apply(Event.decode({ type: 'ai' }))
  expect(store.aiRevision).toBe(before + 1)
})

const TESTS = [...ALL, 'releaseAgent']
const hear = (store: Store, json: JSON) => (store as unknown as { apply(e: Event | null): void }).apply(Event.decode(json))

test('starting in test is offered as on the page: to who manages agents, sees them all and has someone here to keep it from', async () => {
  const me = (f: object = {}) => new Person({ id: 'me', role: 'member', ...f })
  const access = new AgentAccess(true)
  const owner = new Person({ id: 'o', role: 'owner' })
  expect(access.testsFirst(me(), [owner, me()])).toBe(true)
  expect(access.testsFirst(owner, [owner])).toBe(false)
  expect(access.testsFirst(me({ limited: true }), [owner, me()])).toBe(false)
  expect(new AgentAccess().testsFirst(me(), [owner, me()])).toBe(false)
  // The first of all is for whoever is here already.
  expect(access.testsFirst(me(), [owner, me()], true)).toBe(false)
  // Not before the app knows who this person is.
  expect(access.testsFirst(null, [owner, me()])).toBe(false)
  expect((await open(team(manager, TESTS))).store.testsAgents()).toBe(true)
  expect((await open(team(manager))).store.testsAgents()).toBe(false)
})

test('an agent in test goes to the team by who manages agents, on a server that takes it', async () => {
  const agent = (f: object) => Agent.decode({ id: 'a', testing: true, ...f })
  const access = new AgentAccess(true)
  expect([{}, { archived: true }, { archived: true, deleted: true }, { testing: false }].map((f) => access.releases(agent(f)))).toEqual([true, false, false, false])
  expect(new AgentAccess().releases(agent({}))).toBe(false)
  const { store, sent } = await open(joined({ id: 't', name: 'Teo', testing: true }, team(manager, TESTS)))
  expect(store.releases(store.agent('t')!)).toBe(true)
  expect(await store.releaseAgent('t')).toBe(true)
  expect(sent).toEqual([['releaseAgent', { id: 't' }]])
  const { store: older } = await open(joined({ id: 't', name: 'Teo', testing: true }))
  expect(older.releases(older.agent('t')!)).toBe(false)
})

test('an agent made in test says so, and is asked into no channel', async () => {
  const made = { id: 'novo', name: 'Ana', testing: true }
  const { store, sent } = await open(team(manager, TESTS), { createAgent: () => made }, joined(made, team(manager, TESTS)))
  const f: AgentFields = { ...firstAsked, name: 'Ana', wiki: 'read', channels: { add: ['c2'], remove: [] } }
  expect(await store.createAgent(f, false)).toBe('novo')
  expect(sent).toEqual([['createAgent', { name: 'Ana', look: { color: 'teal' }, instructions: '', wiki: 'read', testing: true, clientId: anId }]])
})

test('where test is not offered, the agent is made for the team', async () => {
  const { store, sent } = await open(team(manager), { createAgent: () => ({ id: 'novo', name: 'Ana' }) }, joined({ id: 'novo', name: 'Ana' }))
  await store.createAgent({ ...firstAsked, name: 'Ana' }, false)
  expect(sent).toEqual([['createAgent', { name: 'Ana', look: { color: 'teal' }, instructions: '', clientId: anId }]])
})

test('asked again without the test after an answer that never came, the agent goes to the team', async () => {
  const made = { id: 'novo', name: 'Ana', instructions: '', testing: true }
  const { store, sent } = await open(team(manager, TESTS), { createAgent: () => { throw new Error('offline') } }, joined(made, team(manager, TESTS)))
  const f: AgentFields = { ...firstAsked, name: 'Ana' }
  await expect(store.createAgent(f, false)).rejects.toMatchObject({ offline: true })
  expect(await store.createAgent({ ...f, testing: false }, false)).toBe('novo')
  expect(sent.slice(1)).toEqual([['releaseAgent', { id: 'novo' }]])
})

test('asked again in test when it was already made for the team, that is said', async () => {
  const { store, sent } = await open(team(manager, TESTS), { createAgent: () => { throw new Error('offline') } }, joined({ id: 'novo', name: 'Ana', instructions: '' }, team(manager, TESTS)))
  await expect(store.createAgent({ ...newAgent, name: 'Ana' }, false)).rejects.toMatchObject({ offline: true })
  expect(await store.createAgent({ ...firstAsked, name: 'Ana' }, false)).toBe('novo')
  expect(sent.map(([method]) => method)).toEqual(['createAgent'])
  expect(store.problem).toBe('%@ já está disponível para a equipe.|Ana')
})

test('signed out, nothing of making agents stays: not the right, nor an answer still on its way', async () => {
  let answer = (_: JSON) => {}
  let calls = 0
  const { store } = await open(team(manager, TESTS), { createAgent: () => { if (calls++ === 0) throw new Error('offline'); return new Promise((done) => { answer = done }) as unknown as JSON } })
  await expect(store.createAgent({ ...firstAsked, name: 'Ana' }, false)).rejects.toMatchObject({ offline: true })
  const late = store.createAgent({ ...firstAsked, name: 'Bia' }, false)
  await vi.waitFor(() => expect(calls).toBe(2))
  store.phase = 'signedOut'
  expect([store.managesAgents, store.testsAgents()]).toEqual([false, false])
  answer({ id: 'novo', name: 'Bia' })
  expect(await late).toBeNull()
  expect(store.problem).toBeNull()
  // Someone else's agent with that name isn't the one the last session asked for.
  store.agents = [Agent.decode({ id: 'x', name: 'Ana', instructions: '' })]
  expect(store.madeBefore('Ana')).toBeNull()
})

const askedAll: AgentFields = { ...firstAsked, name: 'Ana', channels: { add: ['c1', 'c2'], remove: [] } }
const lose = () => { throw new Error('offline') }
const methods = (sent: [string, JSON][]) => sent.map(([method]) => method)

test('signed out while a lost creation is looked for, it is not made anew', async () => {
  const { store, sent } = await open(team(manager, TESTS), { createAgent: lose })
  await expect(store.createAgent(askedAll, false)).rejects.toMatchObject({ offline: true })
  const answer = call.getMockImplementation()!
  call.mockImplementation(async (...args: unknown[]) => { if (args[0] === 'snapshot') store.phase = 'signedOut'; return answer(...args) })
  expect(await store.createAgent(askedAll, false)).toBeNull()
  expect(methods(sent)).toEqual(['createAgent'])
})

test('signed out while a lost creation is changed, it is not released', async () => {
  const made = { id: 'novo', name: 'Ana', instructions: '', testing: true }
  const leave = { now: () => {} }
  const { store, sent } = await open(team(manager, TESTS), { createAgent: lose, updateAgent: () => { leave.now(); return null } }, joined(made, team(manager, TESTS)))
  leave.now = () => { store.phase = 'signedOut' }
  await expect(store.createAgent(askedAll, false)).rejects.toMatchObject({ offline: true })
  expect(await store.createAgent({ ...askedAll, testing: false, role: 'Outra' }, false)).toBeNull()
  expect(methods(sent)).toEqual(['createAgent', 'updateAgent'])
})

test('signed out while an agent goes into its channels, it goes into no other and nothing is said', async () => {
  const made = { id: 'novo', name: 'Ana' }
  const leave = { now: () => {} }
  const { store, sent } = await open(team(manager, TESTS), { createAgent: () => made, setChannelMembers: () => { leave.now(); return lose() } }, joined(made, team(manager, TESTS)))
  leave.now = () => { store.phase = 'signedOut' }
  expect(await store.createAgent({ ...askedAll, testing: false }, false)).toBeNull()
  expect(methods(sent)).toEqual(['createAgent', 'setChannelMembers'])
  expect(store.problem).toBeNull()
})

test('the first agent of all is made for the team, whatever the form says', async () => {
  const { store, sent } = await open(team(manager, TESTS), { createAgent: () => ({ id: 'novo', name: 'Ana' }) }, joined({ id: 'novo', name: 'Ana' }, team(manager, TESTS)))
  expect(await store.createAgent({ ...firstAsked, name: 'Ana' }, false, true)).toBe('novo')
  expect(sent).toEqual([['createAgent', { name: 'Ana', look: { color: 'teal' }, instructions: '', first: true }]])
})

test('the first agent of all, made as this phone was signed out, says nothing to whoever comes next', async () => {
  let made = (_: JSON) => {}
  const { store } = await open(team(manager, TESTS), { createAgent: () => new Promise((done) => { made = done }) as unknown as JSON })
  const late = store.createAgent({ ...firstAsked, name: 'Ana' }, false, true)
  store.phase = 'signedOut'
  made({ id: 'novo', name: 'Ana' })
  expect([await late, store.firstSetup]).toEqual([null, null])
})

test('released late, the agent is read again, and shows no more as in test', async () => {
  const made = { id: 'novo', name: 'Ana', instructions: '' }
  const at = { reads: 0 }
  const { store, sent } = await open(team(manager, TESTS), { createAgent: lose })
  await expect(store.createAgent({ ...firstAsked, name: 'Ana' }, false)).rejects.toMatchObject({ offline: true })
  const answer = call.getMockImplementation()!
  call.mockImplementation(async (...args: unknown[]) =>
    args[0] === 'snapshot' ? joined({ ...made, ...(at.reads++ === 0 && { testing: true }) }, team(manager, TESTS)) : answer(...args))
  expect(await store.createAgent({ ...newAgent, name: 'Ana' }, false)).toBe('novo')
  expect(methods(sent)).toEqual(['createAgent', 'releaseAgent'])
  expect(store.agent('novo')?.raw).not.toHaveProperty('testing')
})

test('a creation that fails after signing out is not remembered for whoever comes next', async () => {
  let fail = () => {}
  const { store } = await open(team(manager, TESTS), { createAgent: () => new Promise((_, no) => { fail = () => no(new Error('offline')) }) as unknown as JSON })
  const late = store.createAgent({ ...firstAsked, name: 'Ana' }, false)
  store.phase = 'signedOut'
  fail()
  await expect(late).rejects.toMatchObject({ offline: true })
  store.agents = [Agent.decode({ id: 'x', name: 'Ana', instructions: '' })]
  expect(store.madeBefore('Ana')).toBeNull()
})

test('a release still on its way at the sign-out keeps nothing busy, and says nothing afterwards', async () => {
  let answer = () => {}
  const { store } = await open(joined({ id: 't', name: 'Teo', testing: true }, team(manager, TESTS)), { releaseAgent: () => new Promise((done) => { answer = () => done(null) }) as unknown as JSON })
  const late = store.releaseAgent('t')
  expect(store.releasing('t')).toBe(true)
  store.phase = 'signedOut'
  expect(store.releasing('t')).toBe(false)
  answer()
  expect(await late).toBe(false)
})

/** From now on the whole state doesn't come. */
const dropLine = () => {
  const answer = call.getMockImplementation()!
  call.mockImplementation(async (...args: unknown[]) => { if (args[0] === 'snapshot') throw new Error('offline'); return answer(...args) })
}
const UNREAD = '%@ foi criado, mas o app perdeu contato com o servidor e ainda não mostra esse agente. Confira a lista quando a conexão voltar.|Ana'

test('made as the line went down, the agent is not said to be one this person has no access to', async () => {
  const { store, sent } = await open(team(manager), { createAgent: () => { dropLine(); return { id: 'novo', name: 'Ana' } } })
  expect(await store.createAgent({ ...newAgent, name: 'Ana' }, false)).toBeNull()
  expect(store.problem).toBe(UNREAD)
  expect(methods(sent)).toEqual(['createAgent'])
})

test('made as the line went down, the channels it did not go into are told', async () => {
  const { store } = await open(team(manager), { createAgent: () => { dropLine(); return { id: 'novo', name: 'Ana' } } })
  await store.createAgent({ ...newAgent, name: 'Ana', channels: { add: ['c2'], remove: [] } }, false)
  expect(store.problem).toBe(`${UNREAD} Ele ainda não entrou nos canais que você escolheu.`)
})

const IN_USE = 'Esse nome ou identificador já está em uso.'
const MAYBE = 'Esse nome já está em uso, talvez pelo agente que você acabou de criar e ainda não vê. Confirme com o dono ou um administrador antes de criar outro.'
/** Whoever manages agents and sees only the ones picked for them. */
const picked = (): Snapshot => {
  const snapshot = team(manager)
  return { ...snapshot, people: [new Person({ id: 'me', role: 'member', limited: true })] } as Snapshot
}
/** A server from before the ids, which makes the agent and whose first answer is lost. */
const losing = () => {
  const names: JSON[] = []
  return {
    names,
    createAgent: (p: Record<string, JSON>): JSON => {
      if (names.includes(p.name)) throw new Link.Failure.Refused(IN_USE, 'name-taken')
      names.push(p.name)
      throw new Error('offline')
    },
  }
}

test('asked again of an older server for one made that this person does not see, it is made once, and what is not known is said as such', async () => {
  const server = losing()
  const { store } = await open(picked(), { createAgent: server.createAgent })
  await expect(store.createAgent({ ...newAgent, name: 'Ana' }, false)).rejects.toMatchObject({ offline: true })
  await expect(store.createAgent({ ...newAgent, name: 'Ana' }, false)).rejects.toEqual(new NameTaken(MAYBE))
  await expect(store.createAgent({ ...newAgent, name: 'Ana', instructions: 'Outra.' }, false)).rejects.toEqual(new NameTaken(MAYBE))
  expect(server.names).toEqual(['Ana'])
})

const GONE = 'Esse agente não existe mais.'
const NOT_SEEN = '%@ foi criado, mas você ainda não vê esse agente. Peça acesso ao dono ou a um administrador.|Ana'
/** A server that knows what each id made. One asked for without an id is always another. */
const keeping = () => {
  const made = new Map<JSON, { asked: string; id: string; name: JSON }>()
  const ids: JSON[] = []
  const server = {
    ids,
    made,
    /** Whether the next answer is lost. */
    lost: false,
    gone: false,
    createAgent: ({ clientId = `none-${ids.length}`, ...asked }: Record<string, JSON>): JSON => {
      ids.push(clientId)
      const before = made.get(clientId)
      if (before === undefined) {
        if ([...made.values()].some(({ name }) => name === asked.name)) throw new Link.Failure.Refused(IN_USE, 'name-taken')
        made.set(clientId, { asked: JSON.stringify(asked), id: `novo-${made.size}`, name: asked.name! })
      } else if (before.asked !== JSON.stringify(asked)) throw new Link.Failure.Refused('Other content.', 'conflict')
      else if (server.gone) throw new Link.Failure.Refused(GONE, 'not-found')
      if (server.lost) throw new Error('offline')
      return { id: made.get(clientId)!.id, name: asked.name }
    },
  }
  return server
}
const ana: AgentFields = { ...newAgent, name: 'Ana', handle: 'ana', instructions: 'Escreva.', channels: { add: ['c2'], remove: [] } }
/** Asked for once, made, and the answer lost. */
const lostOne = async (snapshot: Snapshot, later = snapshot) => {
  const server = keeping()
  const { store, sent } = await open(snapshot, { createAgent: server.createAgent }, later)
  server.lost = true
  await expect(store.createAgent(ana, false)).rejects.toMatchObject({ offline: true })
  server.lost = false
  return { server, store, sent }
}

test('asked again for one made that this person does not see, it is that one, and they read what the first answer would have said', async () => {
  const { server, store, sent } = await lostOne(picked())
  expect(await store.createAgent({ ...ana, channels: { add: ['c1', 'c2'], remove: [] } }, false)).toBeNull()
  expect(store.problem).toBe(NOT_SEEN)
  expect(server.ids).toEqual([server.ids[0], server.ids[0]])
  expect(server.made.size).toBe(1)
  expect(methods(sent)).toEqual(['createAgent', 'createAgent'])
  // Known to be made, the name is in use by an agent they have heard of.
  await expect(store.createAgent(ana, false)).rejects.toEqual(new NameTaken(IN_USE))
  expect(server.ids[2]).not.toBe(server.ids[0])
})

test('asked again with the form changed, what is not known is said, and the form put back finds the agent', async () => {
  const { server, store } = await lostOne(picked())
  await expect(store.createAgent({ ...ana, instructions: 'Outra.' }, false)).rejects.toEqual(new NameTaken(MAYBE))
  expect(server.ids[1]).not.toBe(server.ids[0])
  expect(await store.createAgent(ana, false)).toBeNull()
  expect([server.ids[2], store.problem]).toEqual([server.ids[0], NOT_SEEN])
  expect(server.made.size).toBe(1)
})

test('asked again once someone gave the agent another name, it is that one still', async () => {
  const renamed = { id: 'novo-0', name: 'Bia', handle: 'bia', color: 'teal', instructions: 'Outra.' }
  const { server, store, sent } = await lostOne(team(manager), joined(renamed))
  expect(await store.createAgent(ana, false)).toBe('novo-0')
  expect(server.made.size).toBe(1)
  expect(sent.at(-1)).toEqual(['setChannelMembers', { id: 'c2', add: ['novo-0'] }])
})

test('found among the agents here, it is confirmed: the same one asked for later is another', async () => {
  const { server, store, sent } = await lostOne(team(manager), joined({ id: 'novo-0', name: 'Ana', handle: 'ana', color: 'teal', instructions: 'Escreva.' }))
  expect(await store.createAgent(ana, false)).toBe('novo-0')
  expect(methods(sent)).toEqual(['createAgent', 'setChannelMembers'])
  await store.createAgent(ana, false).catch(() => null)
  expect(server.ids).toHaveLength(2)
  expect(server.ids[1]).not.toBe(server.ids[0])
})

test.each([['picked', picked], ['all', () => team(manager)]])('deleted since, it is not made again until the person asks once more: sees %s', async (_, seen) => {
  // What deleting leaves of one with no instructions is as empty as what was asked for.
  const blank = { ...ana, instructions: '' }
  const server = keeping()
  const { store } = await open(seen(), { createAgent: server.createAgent }, joined({ id: 'novo-0', name: 'Ana', instructions: '', deleted: true }, seen()))
  server.lost = true
  await expect(store.createAgent(blank, false)).rejects.toMatchObject({ offline: true })
  server.lost = false
  server.gone = true
  await expect(store.createAgent(blank, false)).rejects.toMatchObject({ code: 'not-found', why: GONE })
  // Nothing is in doubt any more: a name in use is only that.
  await expect(store.createAgent(blank, false)).rejects.toEqual(new NameTaken(IN_USE))
  expect([server.ids[1] === server.ids[0], server.ids[2] === server.ids[0]]).toEqual([true, false])
})

test('signed out, whoever comes next asks for an agent of their own, also when the answer is lost after', async () => {
  const server = keeping()
  let fail = () => {}
  const { store } = await open(picked(), { createAgent: (p) => {
    const made = server.createAgent(p)
    return server.ids.length > 1 ? made : (new Promise((_, no) => { fail = () => no(new Error('offline')) }) as unknown as JSON)
  } })
  const late = store.createAgent(ana, false)
  await vi.waitFor(() => expect(server.ids).toHaveLength(1))
  store.phase = 'signedOut'
  fail()
  await expect(late).rejects.toMatchObject({ offline: true })
  await expect(store.createAgent(ana, false)).rejects.toEqual(new NameTaken(IN_USE))
  expect(server.ids[1]).not.toBe(server.ids[0])
})

test('an answer that comes after signing out says nothing of what the next person asked for', async () => {
  let answer = (_: JSON) => {}
  const next = losing()
  const { store } = await open(picked(), { createAgent: (p) => (p.instructions === 'Antes.' ? (new Promise((done) => { answer = done }) as unknown as JSON) : next.createAgent(p)) })
  const late = store.createAgent({ ...newAgent, name: 'Ana', instructions: 'Antes.' }, false)
  store.phase = 'signedOut'
  await expect(store.createAgent({ ...newAgent, name: 'Ana' }, false)).rejects.toMatchObject({ offline: true })
  answer({ id: 'x', name: 'Ana' })
  expect(await late).toBeNull()
  // Theirs is still in doubt.
  store.people = picked().people
  await expect(store.createAgent({ ...newAgent, name: 'Ana', instructions: 'Outra.' }, false)).rejects.toEqual(new NameTaken(MAYBE))
})

test('a name in use says only that to who lost no answer, and to who would see the agent', async () => {
  const { store } = await open(picked(), { createAgent: () => { throw new Link.Failure.Refused(IN_USE, 'name-taken') } })
  await expect(store.createAgent({ ...newAgent, name: 'Ana' }, false)).rejects.toEqual(new NameTaken(IN_USE))
  const { store: all } = await open(team(manager), { createAgent: losing().createAgent })
  await expect(all.createAgent({ ...newAgent, name: 'Ana' }, false)).rejects.toMatchObject({ offline: true })
  await expect(all.createAgent({ ...newAgent, name: 'Ana' }, false)).rejects.toEqual(new NameTaken(IN_USE))
})

test.each([['Não.', null], ['Não.', 'not-allowed'], [IN_USE, null]])('another refusal of an agent is no matter of its name: %s, %s', async (why, code) => {
  const { store } = await open(team(manager), { createAgent: () => { throw new Link.Failure.Refused(why, code) } })
  const refused = await store.createAgent({ ...newAgent, name: 'Ana' }, false).catch((e: unknown) => e)
  expect(refused).toBeInstanceOf(Refusal)
  expect(refused).not.toBeInstanceOf(NameTaken)
  expect(refused).toMatchObject({ why })
})

test('given back, the access offers it again', async () => {
  const { store } = await open(team({ service: 'available', manage: false }))
  expect(store.managesAgents).toBe(false)
  hear(store, { type: 'agent_access', access: { service: 'available', manage: true } })
  expect([store.managesAgents, store.draftsAgents]).toEqual([true, true])
})

describe('why no agent answers now', () => {
  const said = (access: AgentAccess) => [access.off(false), access.off(true)]

  // Without an AI service none would answer after the pause either, so that is what stops them.
  test('is the pause, or the AI service that is not here', () => {
    expect(said(AgentAccess.decode({ service: 'available' }))).toEqual([null, 'paused'])
    expect(said(AgentAccess.decode({ service: 'unavailable' }))).toEqual(['service', 'service'])
  })

  test('is nothing where the server does not say whether an AI service is here', () => {
    const odd: JSON[] = [null, {}, 3, { manage: true }, { service: 'starting' }, { service: false }]
    for (const json of odd) {
      const unsaid = AgentAccess.decode(json)
      expect([unsaid.answers, ...said(unsaid)]).toEqual([null, null, null])
      // The pause is still said to who talks to an agent alone.
      expect([unsaid.offOver({ alone: true, paused: true }), unsaid.offOver({ alone: true, paused: false })]).toEqual(['paused', null])
    }
  })

  test('is said over the field to who talks to an agent alone, and in a channel only when it is the pause', () => {
    const over = (answers: boolean) => [[true, false], [true, true], [false, false], [false, true]].map(([alone, paused]) => new AgentAccess(false, answers).offOver({ alone: alone!, paused: paused! }))
    expect(over(false)).toEqual(['service', 'service', null, null])
    expect(over(true)).toEqual([null, 'paused', null, 'paused'])
  })
})
