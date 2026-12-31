import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import {
  type AgentFields, AgentLimits, JobDraft, type Known, Overwrite, agentFields, askDraft, changes, channelChanges, clip, creation, dropDraft, editsChannel, formProblem, freeHandle, handleFrom, handleProblem,
  firstAsked, inTest, isReleased, knownOf, knownSince, madeAfterAll, mayBeMade, newAgent, openForm, overwritten, readsWiki, saveOver, savesForm, shownInTest, takeDraft, unseen, wikiChoices, wikiKnown, wikiReading,
  withAvatar, withColor, withWiki,
} from '../AgentForm'
import { AGENT_MEMORY_LIMIT } from '../AgentMemories'
import { LEAST_ROOM, MAX_AI_LIMIT } from '../AiLimits'
import { noChoice } from '../ChannelAgents'
import { Agent, Conversation, type JSON, Person, deepEqual, parseJSON } from '../Models'

const lia = Agent.decode(parseJSON(`{
  "id": "a1", "name": "Lia", "handle": "lia", "role": "Pesquisa", "color": "teal", "customColor": "#112233",
  "avatar": {"id": "controller"}, "avatarFinish": "felt", "instructions": "Pesquise.", "effort": "medium", "web": true,
  "ai": {"provider": "openai", "model": "gpt-6-luna", "account": "c1"}, "modelId": "", "limit": 0, "grants": {}
}`))
const channel = (id: string, members: string[], more: object = {}) => new Conversation({ id, name: id, members, ...more })
const was = agentFields(lia)

test('an agent opens as it is', () => {
  expect(was).toEqual({
    name: 'Lia', handle: 'lia', role: 'Pesquisa', instructions: 'Pesquise.', effort: 'medium', web: true, webSearch: false,
    look: { color: 'teal', customColor: '#112233', avatar: { id: 'controller' }, avatarFinish: 'felt' },
    ai: { provider: 'openai', model: 'gpt-6-luna', account: 'c1' },
    channels: noChoice,
    wiki: 'none', testing: false,
  })
})

test('nothing changed, nothing sent', () => {
  expect(changes('a1', was, agentFields(lia))).toBeNull()
  expect(changes('a1', was, { ...was, name: ' Lia ', handle: '' })).toBeNull()
})

test.each<[Partial<AgentFields>, object]>([
  [{ name: 'Ana ' }, { name: 'Ana' }],
  [{ handle: 'ana' }, { handle: 'ana' }],
  [{ role: '' }, { role: '' }],
  [{ instructions: 'Outra coisa.' }, { instructions: 'Outra coisa.' }],
  [{ effort: 'high' }, { effort: 'high' }],
  [{ web: false }, { web: false }],
  [{ wiki: 'read' }, { wiki: 'read' }],
  [{ ai: null }, { ai: null }],
  [{ ai: { provider: 'openai', model: 'gpt-6-luna' } }, { ai: { provider: 'openai', model: 'gpt-6-luna' } }],
  [{ look: withColor(was.look, 'rose') }, { look: { color: 'rose', avatar: { id: 'controller' }, avatarFinish: 'felt' } }],
  // The server refuses a finish with no character.
  [{ look: withAvatar(was.look, null) }, { look: { color: 'teal', customColor: '#112233' } }],
  [{ look: withAvatar(was.look, { id: 'barbell' }) }, { look: { color: 'teal', customColor: '#112233', avatar: { id: 'barbell' }, avatarFinish: 'felt' } }],
])('sends only what changed: %j', (change, sent) => {
  expect(changes('a1', was, { ...was, ...change })).toEqual({ id: 'a1', ...sent })
})

test('a new agent says only what the person chose', () => {
  const f = { ...newAgent, name: ' Ana ', handle: 'ana', instructions: 'Escreva.' }
  expect(creation(f, false)).toEqual({ name: 'Ana', look: { color: 'teal' }, instructions: 'Escreva.' })
  expect(creation({ ...f, role: 'Redatora', effort: 'high', ai: { provider: 'openai', model: 'gpt-6-luna' } }, true)).toEqual({
    name: 'Ana', handle: 'ana', look: { color: 'teal' }, instructions: 'Escreva.', role: 'Redatora', effort: 'high', ai: { provider: 'openai', model: 'gpt-6-luna' },
  })
})

test('a new agent starts in test and without the wiki, and each choice is sent only when made', () => {
  expect(firstAsked).toEqual({ ...newAgent, testing: true })
  const f = { ...firstAsked, name: 'Ana', instructions: 'Escreva.' }
  const plain = { name: 'Ana', look: { color: 'teal' }, instructions: 'Escreva.' }
  expect(creation(f, false)).toEqual({ ...plain, testing: true })
  expect(creation({ ...f, testing: false }, false)).toEqual(plain)
  expect(creation({ ...f, testing: false, wiki: 'read' }, false)).toEqual({ ...plain, wiki: 'read' })
})

test('what an agent reads of the wiki changes only when the person changes it', () => {
  const reading = (wiki: string) => agentFields(Agent.decode({ id: 'a', wiki }))
  const [none, read, newer] = ['none', 'read', 'write'].map(reading)
  expect([none, read, newer].map(readsWiki)).toEqual([false, true, false])
  expect([none, read, newer].map(wikiKnown)).toEqual([true, true, false])
  expect(changes('a', read, withWiki(read, false))).toEqual({ id: 'a', wiki: 'none' })
  expect(changes('a', none, withWiki(none, true))).toEqual({ id: 'a', wiki: 'read' })
  expect(changes('a', none, withWiki(withWiki(none, true), false))).toBeNull()
  // One this app doesn't know goes with nothing else.
  expect(changes('a', newer, { ...newer, role: 'Outra' })).toEqual({ id: 'a', role: 'Outra' })
})

test('from a wiki choice the app does not know, not reading is one choice away, and so is leaving it', () => {
  const newer = agentFields(Agent.decode({ id: 'a', wiki: 'write' }))
  expect(wikiChoices(newer)).toEqual(['write', 'none', 'read'])
  expect(wikiChoices(newer).map((wiki) => changes('a', newer, { ...newer, wiki }))).toEqual([null, { id: 'a', wiki: 'none' }, { id: 'a', wiki: 'read' }])
  // Known, it is on or off.
  expect(['none', 'read'].map((wiki) => wikiChoices({ ...newer, wiki }))).toEqual([[], []])
})

test('what an agent reads of the wiki is told on its page, and one the app does not know is not told as nothing', () => {
  const reading = (f: object) => wikiReading(Agent.decode({ id: 'a', ...f }))
  expect([{ wiki: 'read' }, { wiki: 'none' }, {}, { wiki: 'write' }].map(reading)).toEqual(['read', null, null, 'unknown'])
})

test('a channel takes who is on the team, but for those in test', () => {
  const agent = (f: object) => Agent.decode({ id: 'a', ...f })
  expect([{}, { testing: true }, { archived: true }, { kind: 'tuca' }].map((f) => isReleased(agent(f)))).toEqual([true, false, false, false])
})

test('an agent in test is shown so while it is on the team, not in the archive', () => {
  const agent = (f: object) => Agent.decode({ id: 'a', ...f })
  expect([agent({ testing: true }), agent({ testing: true, archived: true }), agent({})].map(shownInTest)).toEqual([true, false, false])
})

test('a channel is told only that this agent comes in or goes out', () => {
  const now = { ...was, channels: { add: ['vendas'], remove: ['geral'] } }
  const [comes, goes] = [{ add: ['a1'], remove: [] }, { add: [], remove: ['a1'] }]
  const dm = new Conversation({ id: 'vendas', kind: 'dm', name: 'a2', members: ['a2'] })
  expect(channelChanges('a1', now, [channel('geral', ['a1', 'a2']), channel('vendas', ['a2', 'a4']), dm])).toEqual([{ id: 'geral', choice: goes }, { id: 'vendas', choice: comes }])
  // Asked again after half of it went through: only what is missing.
  expect(channelChanges('a1', now, [channel('geral', ['a2']), channel('vendas', ['a2'])])).toEqual([{ id: 'vendas', choice: comes }])
  // What the person didn't touch isn't theirs to put back.
  expect(channelChanges('a1', was, [channel('geral', ['a2']), channel('vendas', ['a1'])])).toEqual([])
})

test('a channel is changed by its maker, and by an administrator when it is open to everyone', () => {
  const people = [new Person({ id: 'o', role: 'owner' }), new Person({ id: 'adm', role: 'admin' }), new Person({ id: 'm', role: 'member' })]
  const may = (you: string, more: object) => editsChannel(channel('x', [], more), you, people)
  expect([may('m', { createdBy: 'm' }), may('m', { createdBy: 'o' }), may('adm', { createdBy: 'm' }), may('o', {})]).toEqual([true, false, true, true])
  expect([may('adm', { createdBy: 'm', closed: true }), may('m', { createdBy: 'm', closed: true }), may('m', { createdBy: 'm', pair: true })]).toEqual([false, true, false])
  const c = Conversation.decode(parseJSON('{"id":"c","kind":"channel","name":"c","people":[{"id":"m","since":1}]}'))
  expect([c.closed, c.pair]).toEqual([true, false])
})

test('handles: from the name, free, and refused before the server does', () => {
  expect(handleFrom('Ana Lúcia (Vendas)')).toBe('ana-lucia-vendas')
  expect(handleFrom('日本')).toBe('')
  const team = [lia, new Agent({ id: 'a2', handle: 'lia-2' })]
  expect(freeHandle('Lia', team)).toBe('lia-3')
  expect(freeHandle('Bia', team)).toBe('bia')
  expect([handleProblem('lia', 'a1', team), handleProblem('lia', null, team), handleProblem('L', null, team)]).toEqual([null, 'taken', 'invalid'])
})

test('a draft fills the form, and what can not be read is left out', () => {
  const draft = JobDraft.decode(parseJSON('{"role":"Pesquisa","instructions":"Pesquise.","access":[{"kind":"wiki","what":"preços"},{"kind":"wiki"},3]}'))
  expect(draft).toEqual(new JobDraft('Pesquisa', 'Pesquise.', [{ kind: 'wiki', what: 'preços' }]))
  expect(JobDraft.decode(parseJSON('[]'))).toEqual(new JobDraft('', '', []))
  expect(['  curto  ', 'responder clientes', 'x'.repeat(2001)].map(JobDraft.takes)).toEqual([false, true, false])
})

test('a field takes as much as the server does', () => {
  // test/mobile-agent-limits.test.ts, at the root, holds the file to the server.
  expect({ ...AgentLimits, memory: AGENT_MEMORY_LIMIT, monthMax: MAX_AI_LIMIT, monthRoom: LEAST_ROOM }).toEqual(globalThis.JSON.parse(readFileSync(new URL('../../../../../test/fixtures/agent-limits.json', import.meta.url), 'utf8')))
})

test('an agent in test says so', () => {
  expect([lia, Agent.decode({ id: 'a', testing: true }), Agent.decode({ id: 'a', testing: 'true' })].map(inTest)).toEqual([false, true, false])
})

test('text is cut as the server counts it, and never through the middle of a character', () => {
  expect(clip('x'.repeat(41), 40)).toHaveLength(40)
  expect(clip(`${'x'.repeat(39)}😀`, 40)).toBe('x'.repeat(39))
  expect(clip('😀'.repeat(21), 40)).toBe('😀'.repeat(20))
  expect(clip('Ana', 40)).toBe('Ana')
})

test('what keeps the form from being saved is told', () => {
  const team = [lia, Agent.decode({ id: 'a2', name: 'João  Paulo', handle: 'jp', archived: true })]
  const of = (f: Partial<AgentFields>, id: string | null = null, from = newAgent) => formProblem({ ...from, ...f }, from, id, team)
  expect(of({})).toBeNull()
  // A name that gives no handle.
  expect(of({ name: '日本', handle: '' })).toBe('handle-invalid')
  expect(of({ name: 'Ana', handle: 'a' })).toBe('handle-invalid')
  expect(of({ name: 'Ana', handle: 'lia' })).toBe('handle-taken')
  expect(of({ name: ' joão paulo ', handle: 'joao' })).toBe('name-taken')
  // Without the accents and the capitals it is still that name.
  expect(of({ name: 'JOAO PAULO', handle: 'joao' })).toBe('name-taken')
  expect(of({ name: 'Líá', handle: 'outra' })).toBe('name-taken')
  expect(of({ name: 'Ana', handle: 'ana' })).toBeNull()
  // The agent's own name isn't taken, nor is one it already had.
  expect(of({ role: 'Outra' }, 'a1', was)).toBeNull()
  expect(of({ name: 'LIA' }, 'a1', was)).toBeNull()
  expect(of({ name: 'João Paulo' }, 'a1', was)).toBe('name-taken')
})

const draft = new JobDraft('Pesquisa', 'Pesquise.', [])

test('nothing is saved while a draft is being written, nor without a name', () => {
  const form = openForm({ ...newAgent, name: 'Ana', handle: 'ana' })
  const saves = (s: typeof form) => savesForm(s, newAgent, null, [lia])
  expect(saves(form)).toBe(true)
  expect(saves(askDraft(form, 1))).toBe(false)
  expect(saves(takeDraft(askDraft(form, 1), 1, draft))).toBe(true)
  expect(saves(dropDraft(askDraft(form, 1)))).toBe(true)
  expect(saves(openForm(newAgent))).toBe(false)
  expect(saves(openForm({ ...newAgent, name: 'Lia', handle: 'lia' }))).toBe(false)
})

test('a draft fills what was as it was when asked for, and keeps what was typed meanwhile', () => {
  const asked = askDraft(openForm({ ...newAgent, name: 'Ana', role: 'Antigo' }), 1)
  const filled = takeDraft(asked, 1, draft)
  expect(filled).toEqual({ fields: { ...newAgent, name: 'Ana', role: 'Pesquisa', instructions: 'Pesquise.' }, asked: null, draft, kept: false })
  const typed = takeDraft({ ...asked, fields: { ...asked.fields, name: 'Bia', instructions: 'O que eu escrevi.' } }, 1, draft)
  expect(typed.fields).toEqual({ ...newAgent, name: 'Bia', role: 'Pesquisa', instructions: 'O que eu escrevi.' })
  expect(typed.kept).toBe(true)
  const named = takeDraft({ ...asked, fields: { ...asked.fields, role: 'Redatora' } }, 1, draft)
  expect([named.fields.role, named.fields.instructions, named.kept]).toEqual(['Redatora', 'Pesquise.', true])
})

test('a draft that arrives after it stopped being waited for changes nothing, not even one asked for since', () => {
  const left = dropDraft(askDraft(openForm(newAgent), 1))
  expect(takeDraft(left, 1, draft)).toEqual(left)
  const again = askDraft(left, 2)
  expect(takeDraft(again, 1, draft)).toEqual(again)
  // Nor does the end of the one given up let the other go.
  expect(dropDraft(again, 1)).toEqual(again)
  expect(takeDraft(again, 2, draft).fields.role).toBe('Pesquisa')
})

const now = (f: Partial<AgentFields>): AgentFields => ({ ...was, ...f })
/** Lia as someone else left her. */
const theirs = (f: object): Agent => Agent.decode({ ...(lia.raw as object), ...f })

test.each<[string, Partial<AgentFields>, object]>([
  ['name', { name: 'Minha' }, { name: 'Dela' }],
  ['handle', { handle: 'minha' }, { handle: 'dela' }],
  ['role', { role: 'Meu' }, { role: 'Dela' }],
  ['instructions', { instructions: 'As minhas.' }, { instructions: 'As dela.' }],
  ['look', { look: { color: 'rose' } }, { customColor: '#445566' }],
  ['effort', { effort: 'high' }, { effort: 'low' }],
  ['web', { web: false }, { web: true }],
  ['wiki', { wiki: 'read' }, { wiki: 'write' }],
  ['ai', { ai: null }, { ai: { provider: 'openai', model: 'outro' } }],
])('saving over what someone else did to the %s meanwhile is told', (field, mine, other) => {
  const changed = field === 'web' ? [] : [field]
  expect(overwritten(was, now(mine), theirs(other))).toEqual(changed)
  // Not when only one of the two changed it, nor when both did the same.
  expect(overwritten(was, now(mine), lia)).toEqual([])
  expect(overwritten(was, was, theirs(other))).toEqual([])
  expect(overwritten(was, agentFields(theirs(other)), theirs(other))).toEqual([])
})

test('all that would be lost is told at once, and what each one changed apart is not', () => {
  const current = theirs({ name: 'Dela', role: 'Dela', effort: 'high' })
  expect(overwritten(was, now({ name: 'Minha', role: 'Meu', instructions: 'As minhas.' }), current)).toEqual(['name', 'role'])
})

test('saved already, and asked again because a channel did not take it, there is no one else to tell of', () => {
  // The server keeps the texts trimmed, and the spaces of a name as one.
  const mine = now({ name: ' Ana  Lia ', role: 'Meu ', instructions: 'As minhas. ' })
  expect(overwritten(was, mine, theirs({ name: 'Ana Lia', role: 'Meu', instructions: 'As minhas.' }))).toEqual([])
})

/** The same table runs on the iPhone's Core, and on the server's own rule (Preferences.test.ts). */
const names = globalThis.JSON.parse(readFileSync(new URL('../../../../name-cases.json', import.meta.url), 'utf8')) as { typed: string; kept: string }[]

test.each(names)('$typed, once saved, is not someone else’s: the server keeps it as $kept', ({ typed, kept }) => {
  expect(overwritten(was, now({ name: typed }), theirs({ name: kept }))).toEqual([])
  // A tab parts two words of a role, and goes from a name.
  const role = typed.includes('\t') ? 'Ana Prado' : kept
  expect(overwritten(was, now({ role: typed }), theirs({ role }))).toEqual([])
  const lost = { asked: { ...newAgent, name: typed, instructions: 'Escreva.' }, before: new Set<string>() }
  expect(madeAfterAll(lost, typed, [Agent.decode({ id: 'novo', name: kept, instructions: 'Escreva.' })])?.id).toBe('novo')
})

test('one emoji is not another', () => {
  expect(overwritten(was, now({ name: 'Ana 👩‍💻', role: 'Dev 👩‍💻' }), theirs({ name: 'Ana 👩‍🔬', role: 'Dev 👩‍🔬' }))).toEqual(['name', 'role'])
})

test('what the person chose to replace is asked no more, and what changed after they chose is', () => {
  const mine = now({ role: 'Meu', instructions: 'As minhas.' })
  const seen = theirs({ role: 'Dela' })
  const known = [knownOf(agentFields(seen), ['role'])]
  expect(overwritten(was, mine, seen, known)).toEqual([])
  expect(overwritten(was, mine, theirs({ role: 'Dela', instructions: 'As dela.' }), known)).toEqual(['instructions'])
  expect(overwritten(was, mine, theirs({ role: 'Outra vez' }), known)).toEqual(['role'])
})

test('what the question did not name is still asked about when the person changes it later', () => {
  const current = theirs({ role: 'Dela', instructions: 'As dela.' })
  const mine = now({ instructions: 'As minhas.' })
  const shown = overwritten(was, mine, current)
  expect(shown).toEqual(['instructions'])
  // Saving failed, and then the role is changed too.
  const known = [knownOf(agentFields(current), shown), knownOf(mine, shown)]
  expect(overwritten(was, { ...mine, role: 'Meu' }, current, known)).toEqual(['role'])
})

/** The refusal of the server's, as the Store throws it. */
class No extends Error {
  constructor(readonly code: string | null, readonly offline = false) { super('no') }
}
/** A server with Lia, and the phone, which hears of nothing by itself. `takes`: what the server does with each save. */
function line(...takes: ('answers' | 'loses the answer' | 'is not reached' | 'fails')[]) {
  const server = { agent: lia as Agent, meanwhile: [] as object[], reads: true }
  const sent: Record<string, unknown>[] = []
  const saved: Known[] = []
  let here = lia
  const shown = (field: string): JSON => (field === 'ai' ? server.agent.raw.ai ?? null : (agentFields(server.agent) as unknown as Record<string, JSON>)[field]!)
  return {
    server, sent, saved,
    current: () => here,
    send: async ({ id: _, was: read, ...p }: Record<string, unknown>) => {
      const take = takes.shift() ?? 'answers'
      sent.push({ ...p, was: read })
      if (take === 'is not reached') throw new No(null, true)
      if (take === 'fails') throw new No('no')
      const news = server.meanwhile.shift()
      if (news) server.agent = Agent.decode({ ...(server.agent.raw as object), ...news } as never)
      // The rule of the server (src/core/postgres/agent-read.ts).
      for (const [field, value] of Object.entries(read as object)) {
        const next = field === 'webSearch' ? false : p[field]
        if (!deepEqual(next, shown(field)) && !deepEqual(value, shown(field))) throw new No('changed')
      }
      server.agent = Agent.decode({ ...(server.agent.raw as object), ...p, ...(p.web === false && { webSearch: false }) } as never)
      if (take === 'loses the answer') throw new No(null, true)
    },
    reread: async () => { if (server.reads) here = server.agent; return server.reads },
    mayBeSaved: (known: Known) => void saved.push(known),
    hears: () => { here = server.agent },
  }
}
const change = (on: ReturnType<typeof line>, more: object): void => { on.server.agent = Agent.decode({ ...(on.server.agent.raw as object), ...more } as never) }
const roleOf = (on: ReturnType<typeof line>): string => on.server.agent.role
const asked = async (saving: Promise<void>): Promise<Overwrite> => {
  const e = await saving.then(() => null, (x: unknown) => x)
  expect(e).toBeInstanceOf(Overwrite)
  return e as Overwrite
}

test('a change this phone never heard of is asked about, with nothing saved over it', async () => {
  const on = line()
  change(on, { role: 'Dela', effort: 'high' })
  const mine = now({ role: 'Meu', instructions: 'As minhas.' })
  const why = await asked(saveOver(on, was, mine))
  expect([why.fields, why.theirs.role]).toEqual([['role'], 'Dela'])
  expect([roleOf(on), on.saved]).toEqual(['Dela', []])
  // Changed once more before the person chose: asked again, and then with what they saw.
  change(on, { role: 'Outra vez' })
  const known = [knownOf(why.theirs, why.fields)]
  const again = await asked(saveOver(on, was, mine, known))
  expect(again.theirs.role).toBe('Outra vez')
  await saveOver(on, was, mine, [...known, knownOf(again.theirs, again.fields)])
  expect(on.sent.at(-1)).toEqual({ role: 'Meu', instructions: 'As minhas.', was: { role: 'Outra vez', instructions: 'Pesquise.' } })
  expect([roleOf(on), on.server.agent.raw.effort]).toEqual(['Meu', 'high'])
})

test('a save says what was read of only what it changes, as the server wrote it', async () => {
  const said = async (raw: object, f: Partial<AgentFields>): Promise<unknown> => {
    const on = line()
    const a = theirs(raw)
    on.server.agent = a
    on.hears()
    await saveOver(on, agentFields(a), { ...agentFields(a), ...f })
    expect(on.sent).toHaveLength(1)
    return on.sent[0]!.was
  }
  expect(await said({}, { name: 'Ana', handle: 'ana', role: 'R', instructions: 'I' })).toEqual({ name: 'Lia', handle: 'lia', role: 'Pesquisa', instructions: 'Pesquise.' })
  expect(await said({}, { look: { color: 'rose' } })).toEqual({ look: { color: 'teal', customColor: '#112233', avatar: { id: 'controller' }, avatarFinish: 'felt' } })
  expect(await said({ customColor: null, avatar: null, avatarFinish: null }, { look: { color: 'rose' } })).toEqual({ look: { color: 'teal' } })
  // Null: the installation's default.
  expect(await said({ ai: null }, { ai: { provider: 'openai', model: 'm' } })).toEqual({ ai: null })
  const newer = { provider: 'nova', model: 'm-9', account: 'c1', depth: 3 }
  expect(await said({ ai: newer }, { ai: null })).toEqual({ ai: newer })
  expect(await said({ wiki: 'write', effort: 'most' }, { wiki: 'none', effort: 'low' })).toEqual({ wiki: 'write', effort: 'most' })
  // The web takes the search away with it.
  expect(await said({ webSearch: true }, { web: false })).toEqual({ web: true, webSearch: true })
  expect(await said({ web: false }, { web: true })).toEqual({ web: false })
})

test('the search someone else turned on meanwhile is asked about before the web takes it away', async () => {
  const on = line()
  change(on, { webSearch: true })
  const mine = now({ web: false })
  const why = await asked(saveOver(on, was, mine))
  expect(why.fields).toEqual(['web'])
  await saveOver(on, was, mine, [knownOf(why.theirs, why.fields)])
  expect(on.sent.at(-1)).toEqual({ web: false, was: { web: true, webSearch: true } })
  // Who turns on what is on already takes nothing from anyone.
  const off = agentFields(theirs({ web: false }))
  expect(overwritten(off, { ...off, web: true }, theirs({ web: true, webSearch: true }))).toEqual([])
})

test('a save whose answer was lost is not someone else’s, even when the person changes it again before the phone hears', async () => {
  const on = line('loses the answer')
  await expect(saveOver(on, was, now({ role: 'Meu' }))).rejects.toMatchObject({ offline: true })
  expect(on.saved).toEqual([{ role: 'Meu' }])
  await saveOver(on, was, now({ role: 'Outro meu' }), on.saved)
  expect(on.sent.map((p) => p.was)).toEqual([{ role: 'Pesquisa' }, { role: 'Pesquisa' }, { role: 'Meu' }])
  expect(roleOf(on)).toBe('Outro meu')
  // The same again, by who never got the answer, is taken at once.
  const twice = line('loses the answer')
  await expect(saveOver(twice, was, now({ role: 'Meu' }))).rejects.toMatchObject({ offline: true })
  await saveOver(twice, was, now({ role: 'Meu' }), twice.saved)
  expect([twice.sent.length, roleOf(twice)]).toEqual([2, 'Meu'])
})

test('someone else’s change that comes as the save goes again is asked about', async () => {
  const on = line('loses the answer')
  await expect(saveOver(on, was, now({ role: 'Meu' }))).rejects.toMatchObject({ offline: true })
  on.server.meanwhile = [{}, { role: 'Dela' }]
  const why = await asked(saveOver(on, was, now({ role: 'Outro meu' }), on.saved))
  expect([why.theirs.role, roleOf(on)]).toEqual(['Dela', 'Dela'])
})

test('what someone else put back as it was is theirs, though the person had read it', async () => {
  const on = line('loses the answer')
  await expect(saveOver(on, was, now({ role: 'Meu' }))).rejects.toMatchObject({ offline: true })
  on.hears()
  change(on, { role: 'Pesquisa' })
  const why = await asked(saveOver(on, was, now({ role: 'Outro meu' }), on.saved))
  expect([why.fields, why.theirs.role, roleOf(on)]).toEqual([['role'], 'Pesquisa', 'Pesquisa'])
  // Nor is it the person's own when what they want was there, by someone else, and went.
  const other = line()
  change(other, { role: 'Meu' })
  other.hears()
  change(other, { role: 'Pesquisa', effort: 'low' })
  expect((await asked(saveOver(other, was, now({ role: 'Meu', effort: 'high' })))).fields).toEqual(['role', 'effort'])
})

test('a save tells nothing of a field it did not send: someone else’s change to it is still asked about', async () => {
  const on = line()
  await saveOver(on, was, now({ role: 'Meu' }))
  // Of the agent it saved, only the role is the person's.
  expect(on.saved).toEqual([{ role: 'Meu' }])
  change(on, { instructions: 'As dela.' })
  on.hears()
  const why = await asked(saveOver(on, was, now({ role: 'Meu', instructions: 'As minhas.' }), on.saved))
  expect(why.fields).toEqual(['instructions'])
})

test('a refusal is thrown when the agent can’t be read again, and when it says no more than before', async () => {
  const on = line()
  change(on, { role: 'Dela' })
  on.server.reads = false
  await expect(saveOver(on, was, now({ role: 'Meu' }))).rejects.toMatchObject({ code: 'changed' })
  expect([on.sent.length, on.saved]).toEqual([1, []])
  const deaf = { ...line(), send: vi.fn(async () => {}).mockRejectedValueOnce(new No('changed')).mockRejectedValueOnce(new No('changed')) }
  await expect(saveOver(deaf, was, now({ role: 'Meu' }))).rejects.toMatchObject({ code: 'changed' })
  expect(deaf.send).toHaveBeenCalledTimes(2)
})

test('any other refusal is thrown as it came, and only a doubt may be saved', async () => {
  const no = line('fails')
  await expect(saveOver(no, was, now({ role: 'Meu' }))).rejects.toMatchObject({ code: 'no' })
  expect([no.sent.length, no.saved]).toEqual([1, []])
  const lost = line('is not reached')
  await expect(saveOver(lost, was, now({ role: 'Meu', web: false }))).rejects.toMatchObject({ offline: true })
  expect(lost.saved).toEqual([{ role: 'Meu', web: false, webSearch: false }])
  const none = line()
  await saveOver(none, was, was)
  expect([none.sent, none.saved]).toEqual([[], []])
})

test('what is known of an agent whose creation was asked for again keeps the order it came in', () => {
  const lost = { asked: was, before: new Set<string>() }
  const [first, chosen, second, later]: Known[] = [{ role: 'Meu' }, { role: 'Dela' }, { role: 'Outro meu' }, { role: 'Outra vez' }]
  expect(knownSince(lost, [])).toEqual([])
  expect(knownSince({ ...lost, since: [first!] }, [chosen!])).toEqual([first, chosen])
  // The form still knows what it chose before the last was sent.
  expect(knownSince({ ...lost, since: [first!, chosen!, second!] }, [chosen!, later!])).toEqual([first, chosen, second, later])
})

test('an agent made by a call whose answer never came is found again', () => {
  const lost = { asked: { ...newAgent, name: 'Ana ', instructions: 'Escreva. ' }, before: new Set(['a1']) }
  const made = Agent.decode({ id: 'novo', name: 'Ana', instructions: 'Escreva.' })
  expect(madeAfterAll(lost, 'Ana', [lia, made])).toBe(made)
  expect(madeAfterAll(lost, 'Bia', [lia, made])).toBeNull()
  expect(madeAfterAll(lost, 'Ana', [lia])).toBeNull()
  // One that was here before, or that someone else made with the same name, is another.
  expect(madeAfterAll({ ...lost, before: new Set(['novo']) }, 'Ana', [made])).toBeNull()
  expect(madeAfterAll(lost, 'Ana', [Agent.decode({ id: 'x', name: 'Ana', instructions: 'Outra coisa.' })])).toBeNull()
  expect(madeAfterAll(null, 'Ana', [made])).toBeNull()
})

test('a name in use may be of the agent whose answer never came, only while this person could not see it', () => {
  const lost = { asked: { ...newAgent, name: 'Ana' }, before: new Set<string>() }
  const [picked, sees] = [new Person({ id: 'me', limited: true }), new Person({ id: 'me' })]
  expect(mayBeMade(lost, ' ana', picked, true)).toBe(true)
  // Whoever sees every agent, and just read them, would see it.
  expect(mayBeMade(lost, 'Ana', sees, true)).toBe(false)
  expect(mayBeMade(lost, 'Ana', sees, false)).toBe(true)
  expect(mayBeMade(lost, 'Ana', null, true)).toBe(true)
  expect(mayBeMade(lost, 'Bia', picked, true)).toBe(false)
  expect(mayBeMade(null, 'Ana', picked, true)).toBe(false)
})

test('an agent made and not shown is a matter of access only when the agents were read after it', () => {
  const f = { ...newAgent, name: 'Ana' }
  expect(unseen(f, true)).toBe('no-access')
  expect(unseen(f, false)).toBe('not-read')
  expect(unseen({ ...f, channels: { add: ['c'], remove: [] } }, false)).toBe('not-read-nor-placed')
  // In test, it would go into no channel.
  expect(unseen({ ...f, testing: true, channels: { add: ['c'], remove: [] } }, false)).toBe('not-read')
})
