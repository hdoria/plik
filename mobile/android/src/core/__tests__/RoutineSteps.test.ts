import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import catalog from '../../generated/strings.json'
import { Conversation, type JSON as Json, Message, Routine } from '../Models'
import { RoutineSteps, type RunRequest, StepsShelf, sayStep, stepsOf, wentWrong } from '../RoutineSteps'
import { Event } from '../Wire'

// What a routine's run did, as whoever reads the conversation follows it (RoutineStepsTests.swift).

const english = catalog.en as Record<string, { other: string } | undefined>
const page = (language: string): Record<string, string> => JSON.parse(readFileSync(join(__dirname, '../../../../../locales', `${language}.json`), 'utf8'))
const LANGUAGES = [['pt', (key: string) => key], ['en', (key: string) => english[key]?.other ?? `no English: ${key}`]] as const
const step = (json: Record<string, Json>) => RoutineSteps.decode({ steps: [{ at: 1, ...json }] }).steps[0]!

describe('a step of a routine\'s run, in words', () => {
  test('as the page says it, in each language the apps have', () => {
    for (const [language, say] of LANGUAGES) {
      const words = page(language)
      const ofPage = (key: string): string => words[`ui.routineSteps.${key}`]!
      const said = (json: Record<string, Json>) => sayStep(step(json), say)
      expect(said({ what: 'start' })).toEqual({ title: ofPage('started'), went: null })
      expect(said({ what: 'start', state: 'waiting' })).toEqual({ title: ofPage('waits'), went: null })
      for (const kind of ['wiki', 'documents', 'skills', 'memories', 'threads', 'file', 'computer', 'web', 'search', 'service']) {
        expect(said({ what: 'work', kinds: [kind] })).toEqual({ title: ofPage(kind), went: null })
      }
      for (const [state, key] of [['done', 'done'], ['partly', 'partly'], ['failed', 'failed'], ['working', 'working'], ['stopped', 'stoppedStep']]) {
        expect(said({ what: 'work', kinds: ['wiki', 'service'], state: state! })).toEqual({ title: `${ofPage('wiki')} · ${ofPage('service')}`, went: ofPage(key!) })
      }
      for (const [state, key] of [['waiting', 'approvalWaiting'], ['approved', 'approvalApproved'], ['refused', 'approvalRefused'], ['closed', 'approvalClosed']]) {
        expect(said({ what: 'approval', state: state! })).toEqual({ title: ofPage('approval'), went: ofPage(key!) })
      }
      expect(said({ what: 'approval' })).toEqual({ title: ofPage('approval'), went: ofPage('approvalTheirs') })
      for (const [state, key] of [['answered', 'answered'], ['quiet', 'quiet'], ['failed', 'endFailed'], ['interrupted', 'interrupted'], ['stopped', 'stopped']]) {
        expect(said({ what: 'end', state: state! })).toEqual({ title: ofPage(key!), went: null })
      }
      expect(say('Etapas')).toBe(ofPage('title'))
      expect(say('Etapas da execução das %@')).toBe(ofPage('ofRun').replace('{time}', '%@'))
      expect(say('Abrir o pedido')).toBe(ofPage('openApproval'))
      expect(say(RoutineSteps.decode({ steps: [] }).empty!)).toBe(ofPage('nothing'))
      expect(say(RoutineSteps.decode({ recorded: false, steps: [] }).empty!)).toBe(ofPage('unrecorded'))
    }
  })

  test('a word this app doesn\'t know is another step, and says nothing of how it went', () => {
    const say = (key: string) => key
    expect(sayStep(step({ what: 'work', kinds: ['wiki', 'telescope'], state: 'magic' }), say)).toEqual({ title: 'Wiki · Outra etapa', went: null })
    // Of a run from before they came in, no round has its kinds.
    expect(sayStep(step({ what: 'work', kinds: [], state: 'done' }), say)).toEqual({ title: 'Outra etapa', went: 'Concluída' })
    expect(sayStep(step({ what: 'nap', state: 'answered' }), say)).toEqual({ title: 'Outra etapa', went: null })
    expect(sayStep(step({ what: 'end', state: 'constructor' }), say)).toEqual({ title: 'Outra etapa', went: null })
  })

  test('says that none was kept, or that none was needed, only of a run over that lists none', () => {
    const empty = (json: Record<string, Json>) => RoutineSteps.decode(json).empty
    expect(empty({ going: true, recorded: true, steps: [{ at: 1, what: 'start' }] })).toBeNull()
    expect(empty({ recorded: true, steps: [{ at: 1, what: 'work', kinds: ['wiki'] }] })).toBeNull()
    expect(empty({ recorded: true, steps: [{ at: 1, what: 'start' }] })).not.toBe(empty({ recorded: false, steps: [] }))
  })

  test('what didn\'t go well stands out, and nothing else', () => {
    const bad = ['done', 'failed', 'partly', 'stopped', 'working', 'interrupted', 'answered', 'quiet', 'waiting'].filter((state) => wentWrong(step({ what: 'work', state })))
    expect(bad).toEqual(['failed', 'partly', 'interrupted'])
  })
})

type Call = { method: string; params: Record<string, Json>; answer: (json?: Json) => void; lose: () => void; refuse: () => void }
const failure = (offline: boolean): Error => Object.assign(new Error(offline ? 'lost' : 'no'), { offline, code: null })

const routine = Routine.decode({ id: 'weekly', agentId: 'cedar', conversationId: 'garden', scope: 'channel' })
const message = (more: Record<string, Json> = {}): Message => Message.decode({ id: 'run', conversationId: 'garden', author: { kind: 'routine', id: 'weekly' }, at: 5, ...more })
const run: RunRequest = message()

/** The server, answering each call only when the test says so. */
class Server {
  routines: Routine[] = [routine]
  servesSteps = true
  isLive = true
  inSight = true
  readonly calls: Call[] = []
  request(method: string, params: Record<string, Json> = {}): Promise<Json | null> {
    return new Promise((resolve, reject) => {
      this.calls.push({ method, params, answer: (json = null) => resolve(json), lose: () => reject(failure(true)), refuse: () => reject(failure(false)) })
    })
  }
}

const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const over: Json = { going: false, recorded: true, steps: [{ at: 1, what: 'start' }, { at: 2, what: 'work', kinds: ['wiki'], state: 'done' }, { at: 3, what: 'end', state: 'answered' }] }
const going: Json = { going: true, recorded: true, steps: [{ at: 1, what: 'start' }] }
const garden = (more: Record<string, Json> = {}): Conversation => Conversation.decode({ id: 'garden', kind: 'channel', name: 'garden', members: ['cedar'], ...more })
const news = (json: Json): Event => Event.decode(json)!
const listed = (shelf: StepsShelf): number | null => shelf.told?.steps.length ?? null

async function opened(answer: Json) {
  const server = new Server()
  const shelf = new StepsShelf(server, run)
  void shelf.load()
  server.calls[0]!.answer(answer)
  await settle()
  return { server, shelf }
}

describe('whether a message has the steps of a run', () => {
  test('only the request of a routine this person sees, where the server tells them', () => {
    const server = new Server()
    expect(stepsOf(server, run)).toBe(routine)
    expect(stepsOf(server, message({ deletedAt: 9 }))).toBeUndefined()
    expect(stepsOf(server, message({ author: { kind: 'person', id: 'weekly' } }))).toBeUndefined()
    expect(stepsOf({ ...server, routines: [] }, run)).toBeUndefined()
    expect(stepsOf({ ...server, servesSteps: false }, run)).toBeUndefined()
  })
})

describe('the steps of a run, read from the server', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  test('by the request\'s id, and waits until it answers', async () => {
    const server = new Server()
    const shelf = new StepsShelf(server, run)
    void shelf.load()
    expect(server.calls.map(({ method, params }) => [method, params])).toEqual([['routineSteps', { requestId: 'run' }]])
    expect([shelf.told, shelf.failed]).toEqual([null, false])
    server.calls[0]!.answer(over)
    await settle()
    expect(listed(shelf)).toBe(3)
  })

  test('nothing is asked of a server that doesn\'t tell them', async () => {
    const server = new Server()
    server.servesSteps = false
    void new StepsShelf(server, run).load()
    await settle()
    expect(server.calls).toEqual([])
  })

  test('a refusal takes the list away, and trying again brings it', async () => {
    const { server, shelf } = await opened(over)
    shelf.heard(news({ type: 'routines_changed' }), null)
    expect(listed(shelf)).toBe(3)
    server.calls[1]!.refuse()
    await settle()
    expect([shelf.told, shelf.failed]).toEqual([null, true])
    void shelf.load()
    expect(shelf.failed).toBe(false)
    server.calls[2]!.answer(over)
    await settle()
    expect([listed(shelf), shelf.failed]).toEqual([3, false])
  })

  test.each<[string, Json]>([
    ['who is in the team', { type: 'people', people: [] }],
    ['what they may do with agents', { type: 'agent_access', access: { manage: false, service: 'available' } }],
    ['who reads the channel', { type: 'conversation', conversation: { id: 'garden', kind: 'channel', name: 'garden', members: ['cedar'], people: ['fern'] } }],
    ['the channel is gone', { type: 'conversation_removed', id: 'garden' }],
    ['the routine is gone', { type: 'routine_removed', id: 'weekly' }],
    ['its agent is gone', { type: 'agent', agent: { id: 'cedar', name: 'Cedar', archived: true } }],
  ])('the list goes at once, and the server says what is left: %s', async (_, what) => {
    const { server, shelf } = await opened(over)
    shelf.heard(news(what), garden())
    expect(shelf.told).toBeNull()
    expect(server.calls).toHaveLength(2)
  })

  test('an answer from before the access changed doesn\'t come back', async () => {
    const { server, shelf } = await opened(over)
    shelf.heard(news({ type: 'routines_changed' }), null)
    shelf.heard(news({ type: 'routine_removed', id: 'weekly' }), null)
    server.calls[1]!.answer(over)
    await settle()
    expect(shelf.told).toBeNull()
    server.calls[2]!.refuse()
    await settle()
    expect([shelf.told, shelf.failed]).toEqual([null, true])
  })

  test('is read again with its answer and with each step that whoever it is for hears of, and not with what is of others', async () => {
    const { server, shelf } = await opened(over)
    const replies = (more: Record<string, Json>): Event => news({ type: 'agent_replies', conversationId: 'garden', replies: [{ id: 'r', agentId: 'cedar', conversationId: 'garden', requestId: 'run', status: 'running', ...more }] })
    const counts: number[] = []
    for (const e of [
      news({ type: 'message', message: { id: 'a', conversationId: 'garden', threadId: 'run' } }),
      news({ type: 'message', message: { id: 'b', conversationId: 'garden' } }),
      news({ type: 'message_changed', message: { id: 'run', conversationId: 'garden' } }),
      news({ type: 'conversation', conversation: { id: 'garden', kind: 'channel', name: 'garden', members: ['cedar'], unread: 3 } }),
      replies({}),
      replies({}),
      replies({ status: 'done' }),
      replies({ requestId: 'another', status: 'done' }),
    ]) {
      const before = server.calls.length
      shelf.heard(e, garden())
      counts.push(server.calls.length - before)
      if (server.calls.length > before) server.calls.at(-1)!.answer(over)
      await settle()
    }
    // The last one no longer has this run: what was heard of it changed.
    expect(counts).toEqual([1, 0, 1, 0, 1, 0, 1, 1])
  })

  test('asks about a run that goes on every 10 seconds, one question at a time, and stops once it is over', async () => {
    const { server } = await opened(going)
    await vi.advanceTimersByTimeAsync(9999)
    expect(server.calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(server.calls).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(server.calls).toHaveLength(2)
    server.calls[1]!.answer(over)
    await settle()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(server.calls).toHaveLength(2)
  })

  test('doesn\'t ask with the app out of sight, without a line, or with the list closed', async () => {
    const { server, shelf } = await opened(going)
    server.inSight = false
    await vi.advanceTimersByTimeAsync(40_000)
    expect(server.calls).toHaveLength(1)
    server.inSight = true
    await vi.advanceTimersByTimeAsync(10_000)
    expect(server.calls).toHaveLength(2)
    server.calls[1]!.answer(going)
    await settle()
    shelf.stop()
    await vi.advanceTimersByTimeAsync(40_000)
    expect(server.calls).toHaveLength(2)
    void shelf.load()
    server.calls[2]!.answer(going)
    await settle()
    server.isLive = false
    await vi.advanceTimersByTimeAsync(40_000)
    expect(server.calls).toHaveLength(3)
  })

  test('a read the network lost goes again by itself three times, and only then it failed', async () => {
    const { server, shelf } = await opened(going)
    await vi.advanceTimersByTimeAsync(10_000)
    for (const [nth, wait] of [[1, 1000], [2, 3000], [3, 9000]] as const) {
      server.calls[nth]!.lose()
      await settle()
      expect([listed(shelf), shelf.failed]).toEqual([1, false])
      await vi.advanceTimersByTimeAsync(wait)
    }
    server.calls[4]!.lose()
    await settle()
    expect([shelf.told, shelf.failed, server.calls.length]).toEqual([null, true, 5])
  })

  test('closed or signed out, an answer still on its way changes nothing', async () => {
    const { server, shelf } = await opened(over)
    void shelf.load()
    shelf.forget()
    server.calls[1]!.answer(over)
    await settle()
    expect([shelf.told, shelf.failed]).toEqual([null, false])
  })
})
