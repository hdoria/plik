import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { FileLeave } from '../../core/AgentFiles'
import { type DecodableLike, type JSON as Json, decodeWith } from '../../core/Models'
import { Incoming } from '../../core/Wire'
import { delay } from '../../core/L'
import type { Server } from '../Servers'
import { Store } from '../Store'
import { disk, storage } from './phone'

/** A message with files on its way out: what goes up, once or again, and what stops it. Only the Link and the phone itself are invented. */
const { line, Refused, Offline, Gone } = vi.hoisted(() => ({
  line: {
    call: (_method: string, _params: unknown): unknown => null,
    hear: (_: unknown): unknown => null,
    there: true,
    reconnect: (): void => {},
    comeBack: (_away: number | null): boolean => false,
  },
  Refused: class extends Error {
    readonly offline = false
    constructor(readonly why: string, readonly code: string | null = null) { super(why) }
  },
  Offline: class {},
  Gone: class {},
}))
vi.mock('@react-native-async-storage/async-storage', () => import('./phone'))
vi.mock('expo-crypto', () => import('./phone'))
vi.mock('expo-file-system', () => import('./phone'))
vi.mock('expo-linking', () => ({}))
vi.mock('expo-notifications', () => import('./phone'))
vi.mock('react-native', () => import('./phone'))
vi.mock('../../ui/L10n', () => ({ t: (x: string) => x }))
vi.mock('../../core/L', async (original) => ({ ...(await original<object>()), delay: vi.fn(async () => {}) }))
vi.mock('../../core/Link', () => ({
  Link: class {
    static Failure = { Refused, SignedOut: class {}, Offline, Gone }
    static stale = (away: number, quiet: number) => away > 5 || quiet > 25
    quiet = () => 0
    reconnect = () => line.reconnect()
    comeBack = (away: number | null) => line.comeBack(away)
    incoming = (hear: (i: unknown) => unknown) => {
      line.hear = hear
      return () => {}
    }
    viewing = async () => line.there
    stop() {}
    async call(method: string, a?: unknown, b?: DecodableLike<unknown>) {
      const typed = typeof a === 'function' || typeof (a as { decode?: unknown } | undefined)?.decode === 'function'
      const type = typed ? (a as DecodableLike<unknown>) : b
      const answer = (await line.call(method, typed ? {} : (a ?? {}))) as Json
      return type === undefined ? answer : decodeWith(answer, type)
    }
  },
}))

const PDF = { name: 'a.pdf', mime: '', data: Buffer.from('%PDF-1.4').toString('base64'), size: 8, thumbnail: null }
const NOTES = { ...PDF, name: 'a.txt', data: Buffer.from('only notes, no more').toString('base64') }
const media = { images: [], docs: [PDF] }
const files = [{ name: 'a.pdf', data: PDF.data }]
const leave: FileLeave = { any: false, to: ['lia'] }

let agents: Json[]
let conversations: Json[]
let postgres: Record<string, Json> | null
let role: string
let computers: Json
let computing: Json
let answer: () => Json
let sent: Json[]
let store: Store

const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
const news = async (event: Json): Promise<void> => {
  await line.hear(Incoming.parse('message', JSON.stringify({ event })))
}
beforeEach(async () => {
  disk.clear()
  storage.clear()
  agents = [{ id: 'lia', name: 'Lia', handle: 'lia' }, { id: 'bob', name: 'Bob', handle: 'bob' }]
  conversations = [{ id: 'c', kind: 'channel', name: 'team', members: ['lia'] }, { id: 'd', kind: 'dm', name: 'lia' }]
  postgres = { methods: ['agentsWithComputer', 'agentComputers'], agents: { service: 'available' } }
  role = 'member'
  computers = null
  computing = []
  answer = () => null
  sent = []
  line.there = true
  line.reconnect = vi.fn()
  line.comeBack = vi.fn(() => false)
  line.call = (method, params) => {
    if (method === 'snapshot') return { you: 'me', people: [{ id: 'me', name: 'Me', role }], agents, conversations, postgres }
    if (method === 'agentsWithComputer') return computing
    if (method === 'agentComputers') return computers
    // No thread here is on the phone: a reply asks for it before it goes.
    if (method === 'threadMessages') {
      const { rootId } = params as { rootId: string }
      return [{ id: rootId, conversationId: rootId === 'root-c' ? 'c' : 'd', author: { kind: 'person', id: 'me' }, text: 'first', at: 1 }]
    }
    if (method === 'sendMessage') {
      sent.push(params as Json)
      return answer()
    }
    return null
  }
  store = new Store({ id: 's', origin: 'http://localhost', pin: null } as Server, 'test')
  store.start()
  await line.hear({ kind: 'hello', client: 'x' })
  await settled()
  expect(store.phase).toBe('live')
})

describe('a message with files', () => {
  test('says nothing of a leave the person didn’t give', async () => {
    store.enqueue('d', null, 'read', media)
    const clientId = store.offline.pending[0]!.id
    await settled()
    expect(sent).toEqual([{ conversationId: 'd', text: 'read', files, clientId }])
  })

  test('carries the leave as it was given, in a thread too, and is gone from the queue', async () => {
    store.enqueue('d', null, 'read', media, leave)
    await settled()
    store.enqueue('c', 'root-c', '@lia read', media, { any: true, to: ['lia'] })
    await settled()
    expect(sent).toEqual([
      { conversationId: 'd', text: 'read', files, clientId: expect.any(String), shareFiles: true, shareFilesWith: ['lia'] },
      { conversationId: 'c', threadId: 'root-c', text: '@lia read', files, clientId: expect.any(String), shareFiles: true, shareFilesWith: ['lia'], shareAnyFile: true, filesOnComputer: ['lia'] },
    ])
    expect(store.offline.pending).toEqual([])
  })

  test('is tried again just as it was, with the same id', async () => {
    answer = () => { throw new Offline() }
    store.enqueue('d', null, 'read', media, leave)
    await settled()
    expect(store.offline.pending.map((p) => p.state)).toEqual(['failed'])
    answer = () => null
    store.retryPending(store.offline.pending[0]!)
    await settled()
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual(sent[0])
    expect(sent[0]).toMatchObject({ clientId: expect.any(String), shareFiles: true })
    expect(store.offline.pending).toEqual([])
  })

  test('in a thread the server no longer has stays here whole, and says why', async () => {
    const why = 'This thread is no longer available. To send it anyway, write in the conversation.'
    answer = () => { throw new Refused(why) }
    store.enqueue('c', 'root-c', 'read', media)
    await settled()
    expect(sent).toMatchObject([{ conversationId: 'c', threadId: 'root-c', text: 'read', files }])
    // The server's no is no doubt: nothing of it arrived.
    expect(store.offline.pending).toMatchObject([{ conversation: 'c', thread: 'root-c', text: 'read', docs: [PDF], state: 'failed' }])
    expect(store.offline.pending[0]!.doubt ?? false).toBe(false)
    expect(store.problem).toBe(`Não consegui enviar a mensagem. ${why}`)
  })

  test('waits for the line with its leave', async () => {
    await line.hear({ kind: 'down' })
    expect(store.phase).toBe('offline')
    store.enqueue('c', null, 'read', media, leave)
    await settled()
    expect(sent).toEqual([])
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
    expect(sent).toMatchObject([{ text: 'read', shareFiles: true }])
  })

  test('that would now reach another agent doesn’t go, and says why', async () => {
    await line.hear({ kind: 'down' })
    store.enqueue('c', null, 'read', media, leave)
    conversations = [{ id: 'c', kind: 'channel', name: 'team', members: ['bob'] }]
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
    expect(sent).toEqual([])
    expect(store.offline.pending).toMatchObject([{ text: 'read', docs: [PDF], state: 'failed' }])
    expect(store.problem).toBe('A mensagem agora chama outros agentes. Confira se ela já está na conversa. Se não estiver, edite-a para escolher de novo se eles recebem os arquivos.')
    // One without a leave takes no files to anyone, and goes.
    store.enqueue('c', null, 'hi', media)
    await settled()
    expect(sent).toMatchObject([{ text: 'hi' }])
  })

  describe('goes only to whom the person allowed', () => {
    const others = (): void => { conversations = [{ id: 'd', kind: 'dm', name: 'lia' }, { id: 'c', kind: 'channel', name: 'team', members: ['bob'] }] }
    const kept = (): void => {
      expect(sent).toEqual([])
      expect(store.offline.pending).toMatchObject([{ text: 'read', docs: [PDF], state: 'failed' }])
      expect(store.problem).toContain('A mensagem agora chama outros agentes.')
    }
    afterEach(() => { vi.useRealTimers() })

    test('back after an hour, with the state as it is then', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      store.pause()
      vi.setSystemTime(Date.now() + 3_600_000)
      others()
      store.resume()
      expect(line.comeBack).toHaveBeenCalledExactlyOnceWith(3_600)
      store.enqueue('c', null, 'read', media, leave)
      await settled()
      expect(sent).toEqual([])
      expect(store.offline.pending).toMatchObject([{ state: 'queued' }])
      await line.hear({ kind: 'hello', client: 'y' })
      await settled()
      kept()
    })

    test('back after a moment, when the server no longer has the line', async () => {
      store.pause()
      line.there = false
      others()
      store.resume()
      await settled()
      expect(line.reconnect).toHaveBeenCalledTimes(1)
      store.enqueue('c', null, 'read', media, leave)
      await settled()
      expect(sent).toEqual([])
      await line.hear({ kind: 'hello', client: 'y' })
      await settled()
      kept()
    })

    test('back with no connection, until there is one', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      store.pause()
      vi.setSystemTime(Date.now() + 3_600_000)
      others()
      store.resume()
      await line.hear({ kind: 'down' })
      store.enqueue('c', null, 'read', media, leave)
      await settled()
      expect(sent).toEqual([])
      await line.hear({ kind: 'hello', client: 'y' })
      await settled()
      kept()
    })

    test('when the line went as it was sent: checked again before it goes', async () => {
      const seen: Json[] = []
      answer = () => {
        seen.push(sent.pop()!)
        others()
        throw new Gone()
      }
      store.enqueue('c', null, 'read', media, leave)
      await settled()
      expect(seen).toHaveLength(1)
      kept()
    })

    test('and does go, with the same id, when nothing changed', async () => {
      let lines = 0
      answer = () => {
        if (lines++ === 0) throw new Gone()
        return null
      }
      store.enqueue('c', null, 'read', media, leave)
      await settled()
      expect(sent).toHaveLength(2)
      expect(sent[1]).toEqual(sent[0])
      expect(store.offline.pending).toEqual([])
    })

    test('and not to a conversation the person lost: nothing of it stays', async () => {
      answer = () => {
        void news({ type: 'conversation_removed', id: 'c' })
        throw new Gone()
      }
      store.enqueue('c', null, 'read', media, leave)
      await settled()
      expect(sent).toHaveLength(1)
      expect(store.offline.pending).toEqual([])
      expect([...disk].flat().join()).not.toContain(PDF.data)
      expect(store.problem).toBeNull()
    })

    test('and is not tried for ever', async () => {
      answer = () => { throw new Gone() }
      store.enqueue('c', null, 'read', media, leave)
      await settled()
      expect(sent).toHaveLength(2)
      expect(store.offline.pending).toMatchObject([{ state: 'failed' }])
      expect(store.problem).toBe('Não consegui enviar a mensagem.')
    })
  })

  test('that the server refuses says why, and keeps its words and its files', async () => {
    answer = () => { throw new Refused('No PDFs.') }
    store.enqueue('d', null, 'read', media, leave)
    await settled()
    expect(store.problem).toBe('Não consegui enviar a mensagem. No PDFs.')
    expect(store.offline.pending).toMatchObject([{ text: 'read', docs: [PDF], state: 'failed' }])
  })

  test('that the server says would reach another agent stays with its words and its files, to choose again', async () => {
    await line.hear({ kind: 'down' })
    store.enqueue('d', null, 'read', media, leave)
    answer = () => { throw new Refused('It calls others.', 'files-other-agents') }
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
    expect(sent).toHaveLength(1)
    expect(store.problem).toBe('A mensagem agora chama outros agentes e não foi enviada. Edite-a para escolher de novo se eles recebem os arquivos.')
    expect(store.offline.pending).toMatchObject([{ text: 'read', docs: [PDF], state: 'failed' }])
  })

  test('that would reach another agent has the phone read who answers again, once, and the option names them', async () => {
    const asks = vi.spyOn(line, 'call')
    const snapshots = (): number => asks.mock.calls.filter(([method]) => method === 'snapshot').length
    expect(store.fileOffer('@lia read', 'c', [PDF])?.leave?.to).toEqual(['lia'])
    agents = [{ id: 'lia', name: 'Lia', handle: 'old' }, { id: 'bob', name: 'Bob', handle: 'lia' }]
    answer = () => { throw new Refused('It calls others.', 'files-other-agents') }
    store.enqueue('c', null, '@lia read', media, leave)
    await settled()
    expect(snapshots()).toBe(1)
    expect(store.fileOffer('@lia read', 'c', [PDF])?.leave?.to).toEqual(['bob'])
    expect(store.offline.pending).toMatchObject([{ text: '@lia read', state: 'failed' }])
    expect(store.problem).toContain('A mensagem agora chama outros agentes e não foi enviada.')
    expect(sent).toHaveLength(1)
    answer = () => { throw new Refused('No PDFs.') }
    store.enqueue('d', null, 'read', media, leave)
    await settled()
    expect(snapshots()).toBe(1)
    asks.mockRestore()
  })

  test('whose answer was lost isn’t told as refused', async () => {
    answer = () => { throw new Offline() }
    store.enqueue('d', null, 'read', media, leave)
    await settled()
    expect(store.problem).toBe('Envio sem confirmação. Confira a conversa antes de repetir.')
    expect(store.offline.pending).toMatchObject([{ text: 'read', docs: [PDF], state: 'failed' }])
  })
})

// The server wrote it, or not, and its answer doesn't say: the iPhone goes the same way (Methods.test.ts).
describe.each([
  ['whose answer was lost', () => new Offline()],
  ['answered by a server that failed', () => new Refused('The server could not answer.', 'failed')],
])('a message %s', (_what, doubt) => {
  let pages: () => Json
  let whole: () => object
  const reads = (): Json[] => vi.mocked(line.call).mock.calls.filter(([method]) => method === 'olderMessages').map(([, params]) => params as Json)
  const written = (text: string, more: Record<string, Json> = {}): Json => ({ id: 'm9', conversationId: 'd', author: { kind: 'person', id: 'me' }, text, at: Date.now(), ...more })
  beforeEach(() => {
    const others = line.call
    pages = () => ({ messages: [], since: 0 })
    whole = () => ({})
    line.call = vi.fn(async (method: string, params: unknown) => {
      if (method === 'olderMessages') return pages()
      const said = others(method, params)
      return method === 'snapshot' ? { ...(said as object), ...(await whole()) } : said
    })
    answer = () => { throw doubt() }
  })
  /** The first answer is lost, and the server says that it has the one asked for again. */
  const onceLost = (): void => {
    let asked = 0
    answer = () => {
      asked += 1
      if (asked === 1) throw doubt()
      return null
    }
  }

  test('isn’t taken for another one with the same words: the server is asked for this one again, a single time', async () => {
    whole = () => ({ messages: [written('read')] })
    pages = () => ({ messages: [written('read')], since: 0 })
    onceLost()
    store.enqueue('d', null, 'read', media, leave)
    await settled()
    expect([store.offline.pending, store.problem, sent.length]).toEqual([[], null, 2])
    expect(sent[1]).toEqual(sent[0])
    // It is another one that is there, and this one's second answer is lost too.
    pages = () => ({ messages: [written('ok')], since: 0 })
    answer = () => { throw doubt() }
    store.enqueue('d', null, 'ok', media)
    await settled()
    expect(sent).toHaveLength(4)
    expect(store.offline.pending).toMatchObject([{ text: 'ok', state: 'failed', doubt: true }])
    expect(store.problem).toBe('Envio sem confirmação. Confira a conversa antes de repetir.')
  })

  test('returning to a conversation cannot revive an earlier send', async () => {
    pages = () => ({ messages: [written('read')], since: 0 })
    vi.mocked(delay).mockImplementationOnce(async () => {
      await settled()
      await news({ type: 'conversation_removed', id: 'd' })
      await news({ type: 'conversation', conversation: conversations[1]! })
    })
    onceLost()
    store.enqueue('d', null, 'read', { images: [], docs: [] })
    await settled()
    await settled()
    expect(store.conversation('d')).not.toBeNull()
    expect(sent).toHaveLength(1)
    expect(store.offline.pending).toEqual([])
    expect(store.problem).toBeNull()
  })

  test('a receipt waits for a computer change that could expose the whole file', async () => {
    let finish = (): void => {}
    const waiting = new Promise<void>(done => { finish = done })
    pages = () => {
      const { call } = line
      line.call = (method, params) => method === 'agentsWithComputer' ? waiting.then(() => ['lia']) : call(method, params)
      void news({ type: 'agent_computers' })
      return { messages: [written('read')], since: 0 }
    }
    onceLost()
    store.enqueue('d', null, 'read', { images: [], docs: [NOTES] }, { any: true, to: ['lia'], there: [] })
    await settled()
    finish()
    await settled()
    expect(sent).toHaveLength(1)
    expect(store.offline.pending).toMatchObject([{ state: 'failed', docs: [NOTES], doubt: true }])
  })

  test('a recipient change during the history lookup stops a second dispatch', async () => {
    pages = () => {
      void news({ type: 'conversation', conversation: { id: 'c', kind: 'channel', name: 'team', members: ['bob'] } })
      return { messages: [written('read', { conversationId: 'c' })], since: 0 }
    }
    onceLost()
    store.enqueue('c', null, 'read', media, leave)
    await settled()
    expect(sent).toHaveLength(1)
    expect(store.offline.pending).toMatchObject([{ state: 'failed', doubt: true }])
  })

  test('a review recorded during the history lookup stops a second dispatch', async () => {
    pages = () => {
      const id = store.offline.pending[0]!.id
      disk.set('doc/tucano-offline/s/review-send-' + id + '.json', '1')
      return { messages: [written('read')], since: 0 }
    }
    onceLost()
    store.enqueue('d', null, 'read', media, leave)
    await settled()
    expect(sent).toHaveLength(1)
    expect(store.offline.pending).toMatchObject([{ text: 'read', state: 'failed', doubt: true }])
  })

  test('looks for a send on the last part before checking its receipt', async () => {
    postgres = { ...postgres, historyPages: true }
    await store.reload()
    whole = () => ({ messages: [written('read')] })
    pages = (): Json => reads().length === 1
      ? { messages: [written('other', { id: 'm8' })], since: 0, next: 'm8' }
      : { messages: [written('read')], since: 0 }
    onceLost()
    store.enqueue('d', null, 'read', media)
    await settled()
    const page = { conversationId: 'd', before: Number.MAX_SAFE_INTEGER }
    expect(reads()).toEqual([{ ...page, cursor: '' }, { ...page, cursor: 'm8' }])
    expect([store.offline.pending, store.problem, sent.length]).toEqual([[], null, 2])
  })

  test('is never sent twice by itself to a server that keeps no id', async () => {
    postgres = null
    await store.reload()
    whole = () => ({ messages: [written('read')] })
    pages = () => ({ messages: [written('read')], since: 0 })
    store.enqueue('d', null, 'read', media)
    await settled()
    expect([store.offline.pending, store.problem, sent.length]).toEqual([[], null, 1])
  })

  test('is looked for in the conversation, and stays in doubt when it isn’t there', async () => {
    store.enqueue('d', null, 'read', media)
    await settled()
    expect(reads()).toEqual([{ conversationId: 'd', before: Number.MAX_SAFE_INTEGER }])
    expect(store.problem).toBe('Envio sem confirmação. Confira a conversa antes de repetir.')
    expect(store.offline.pending).toMatchObject([{ text: 'read', docs: [PDF], state: 'failed', doubt: true }])
  })

  test('is found where the server wrote it without telling anyone, in a thread too', async () => {
    whole = () => ({ messages: [written('read')] })
    pages = () => ({ messages: [written('read')], since: 0 })
    onceLost()
    store.enqueue('d', null, 'read', media)
    await settled()
    onceLost()
    whole = () => ({ messages: [written('read'), written('again', { id: 'm10', threadId: 'root' })] })
    pages = () => ({ messages: [written('again', { id: 'm10', threadId: 'root' })], since: 0 })
    store.enqueue('d', 'root', 'again', media)
    await settled()
    expect(reads()[1]).toEqual({ conversationId: 'd', before: Number.MAX_SAFE_INTEGER, through: 'root' })
    expect([store.offline.pending, store.problem]).toEqual([[], null])
    expect([...store.messages.keys()].sort()).toEqual(['m10', 'm9', 'root'])
  })

  test('a plain receipt starts the snapshot when reconnecting before hello', async () => {
    const message = written('read')
    pages = () => {
      store.pause()
      line.there = false
      store.resume()
      return { messages: [message], since: 0 }
    }
    let resume = (): void => {}
    const snapshot = new Promise<void>(done => { resume = done })
    whole = () => snapshot.then(() => ({ messages: [message] }))
    onceLost()
    store.enqueue('d', null, 'read', { images: [], docs: [] })
    await settled()
    expect(line.reconnect).toHaveBeenCalledTimes(1)
    expect(sent).toHaveLength(1)
    expect(store.offline.pending).toMatchObject([{ state: 'sending' }])
    resume()
    await settled()
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual(sent[0])
    expect([store.offline.pending, store.problem]).toEqual([[], null])
  })

  test('a queued reply waits for the reconnect snapshot and checks the thread again before confirming', async () => {
    let resume = (): void => {}
    const snapshot = new Promise<void>(done => { resume = done })
    const reply = written('read', { threadId: 'root' })
    whole = () => snapshot.then(() => ({ messages: [reply] }))
    pages = () => ({ messages: [reply], since: 0 })
    onceLost()
    const lost = answer
    answer = () => {
      if (sent.length === 1) void line.hear({ kind: 'hello', client: 'y' })
      return lost()
    }
    store.enqueue('d', 'root', 'read', media, leave)
    await settled()
    expect(sent).toHaveLength(1)
    resume()
    await settled()
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual(sent[0])
    expect([store.offline.pending, store.problem]).toEqual([[], null])
  })

  test('is found on a line that came back, and the messages missing before it are still asked for', async () => {
    const said = (id: string, at: number): Json => ({ id, conversationId: 'd', text: id, at })
    whole = () => ({ messages: [said('old', 11)], since: { d: 10 } })
    await store.reload()
    // While the phone slept, more than a page came. The line comes back as the message goes, and its snapshot takes a while.
    const from = Date.now() - 100
    let come = (): void => {}
    const late = new Promise<void>((done) => { come = done })
    whole = () => late.then(() => ({ messages: [said('tip', from), written('Hi')], since: { d: from } }))
    pages = () => ({ messages: [said('tip', from), written('Hi')], since: from })
    onceLost()
    const lost = answer
    answer = () => {
      if (sent.length === 1) void line.hear({ kind: 'hello', client: 'y' })
      return lost()
    }
    store.enqueue('d', null, 'Hi', { images: [], docs: [] })
    await settled()
    expect([...store.messages.keys()]).toEqual(['old'])
    come()
    await settled()
    expect([store.offline.pending, store.problem]).toEqual([[], null])
    expect([...store.messages.keys()].sort()).toEqual(['m9', 'old', 'tip'])
    pages = () => ({ messages: [said('between', 500)], since: 400 })
    await store.loadOlder('d')
    expect(reads().at(-1)).toEqual({ conversationId: 'd', before: from })
    expect(store.messages.has('between')).toBe(true)
  })

  test('stays in the queue when it was found and the whole state didn’t come to show it, and goes again with the same id', async () => {
    pages = () => ({ messages: [written('read')], since: 0 })
    whole = () => { throw new Offline() }
    onceLost()
    store.enqueue('d', null, 'read', media)
    await settled()
    expect([store.phase, store.messages.size]).toEqual(['offline', 0])
    expect(store.offline.pending).toMatchObject([{ text: 'read', state: 'failed', doubt: true }])
    whole = () => ({ messages: [written('read')] })
    answer = () => null
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
    store.retryPending(store.offline.pending[0]!)
    await settled()
    expect(sent).toHaveLength(3)
    expect(new Set(sent.map((p) => JSON.stringify(p))).size).toBe(1)
    expect(store.offline.pending).toEqual([])
  })

  test('stays in doubt when the conversation can’t be read, and says only that', async () => {
    pages = () => { throw new Offline() }
    store.enqueue('d', null, 'read', media)
    await settled()
    expect(store.offline.pending).toMatchObject([{ state: 'failed', doubt: true }])
    expect(store.problem).toBe('Envio sem confirmação. Confira a conversa antes de repetir.')
  })

  test('goes again with the same id and the same content, and a refusal then doesn’t end the doubt', async () => {
    store.enqueue('d', null, 'read', media, leave)
    await settled()
    answer = () => { throw new Refused('No PDFs.') }
    store.retryPending(store.offline.pending[0]!)
    await settled()
    expect(store.problem).toBe('Não consegui enviar a mensagem. No PDFs.')
    expect(store.offline.pending).toMatchObject([{ state: 'failed', doubt: true }])
    answer = () => null
    store.retryPending(store.offline.pending[0]!)
    await settled()
    expect(sent).toHaveLength(3)
    expect([sent[1], sent[2]]).toEqual([sent[0], sent[0]])
    expect(store.offline.pending).toEqual([])
  })

  test('older than what the server remembers goes again only when the person says so, also when it was waiting for the line', async () => {
    const weeks = (n: number) => vi.spyOn(Date, 'now').mockReturnValue(start + n * 7 * 24 * 60 * 60_000)
    const start = Date.now()
    store.enqueue('d', null, 'read', media)
    await settled()
    const item = store.offline.pending[0]!
    // Asked to go again in time, with no line until it was too late.
    store.phase = 'offline'
    store.retryPending(item)
    expect(item.state).toBe('queued')
    const clock = weeks(1)
    store.problem = null
    answer = () => null
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
    expect([sent.length, item.state, item.doubt]).toEqual([1, 'failed', true])
    expect(store.problem).toBe('Envio sem confirmação. Confira a conversa antes de repetir.')
    store.retryPending(item)
    await settled()
    expect([sent.length, item.state]).toEqual([1, 'failed'])
    store.retryPending(item, true)
    store.retryPending(item, true)
    await settled()
    expect([sent.length, store.offline.pending]).toEqual([2, []])
    // Gone while the person read the warning.
    store.retryPending(Object.assign(item, { state: 'failed' }), true)
    await settled()
    expect([sent.length, store.offline.pending]).toEqual([2, []])
    clock.mockRestore()
  })

  test('that never went goes however long it waited', async () => {
    store.phase = 'offline'
    store.enqueue('d', null, 'read', media)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30 * 24 * 60 * 60_000)
    answer = () => null
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
    expect([sent.length, store.offline.pending]).toEqual([1, []])
    clock.mockRestore()
  })

  test('keeps its id outside the queue, until the server has it', async () => {
    const ids = (): unknown[] => sent.map((p) => (p as { clientId: string }).clientId)
    expect(await store.send('Hi', 'd', store.todaySends)).toBe(false)
    expect(store.problem).toBe('Envio sem confirmação. Confira a conversa antes de repetir.')
    answer = () => null
    expect(await store.send('Hi', 'd', store.todaySends)).toBe(true)
    expect(await store.send('Hi', 'd', store.todaySends)).toBe(true)
    expect(ids()).toEqual([expect.any(String), ids()[0], expect.any(String)])
    expect(ids()[2]).not.toBe(ids()[0])
  })

  test('says nothing once this phone was signed out, and the next session starts with other ids', async () => {
    const [today, suggested] = [store.todaySends.id('d', 'Hi'), store.suggestedSends.id('d', 'Hi')]
    answer = () => {
      store.phase = 'signedOut'
      throw doubt()
    }
    expect(await store.send('Hi', 'd', store.todaySends)).toBe(false)
    expect([store.problem, reads()]).toEqual([null, []])
    expect([store.todaySends.id('d', 'Hi') === today, store.suggestedSends.id('d', 'Hi') === suggested]).toEqual([false, false])
  })

  test('stops being looked for when this phone is signed out', async () => {
    pages = () => {
      store.phase = 'signedOut'
      return { messages: [written('Hi')], since: 0 }
    }
    expect(await store.send('Hi', 'd', store.todaySends)).toBe(false)
    expect([store.problem, store.messages.size]).toEqual([null, 0])
  })
})

test('a message the server refused ends at once: the conversation isn’t read, and there is no doubt', async () => {
  const asks = vi.spyOn(line, 'call')
  answer = () => { throw new Refused('No PDFs.', 'conflict') }
  store.enqueue('d', null, 'read', media)
  await settled()
  expect(asks.mock.calls.map(([method]) => method)).toEqual(['sendMessage'])
  expect(store.problem).toBe('Não consegui enviar a mensagem. No PDFs.')
  expect(store.offline.pending[0]!.doubt).toBeUndefined()
  asks.mockRestore()
})

test('one the server took as this phone was signed out opens nothing in the next session', async () => {
  answer = () => {
    store.phase = 'signedOut'
    return null
  }
  expect(await store.send('Hi', 'd', store.todaySends)).toBe(false)
  expect(store.problem).toBeNull()
})

describe('the option to send the files', () => {
  const offered = (text = 'read', chat = 'd', all = [PDF]) => store.fileOffer(text, chat, all)?.leave ?? null

  test('is there while agents answer', async () => {
    expect(offered()).toEqual(leave)
    expect(offered('@bob read', 'c')).toEqual({ any: false, to: ['bob'] })
    await news({ type: 'agents_paused', paused: true })
    expect(offered()).toBeNull()
    await news({ type: 'agents_paused', paused: false })
    expect(offered()).toEqual(leave)
    await news({ type: 'agent_access', access: { service: 'unavailable' } })
    expect(offered()).toBeNull()
  })

  test('is not there where the server has no agents, or before it says so', async () => {
    const early = new Store({ id: 's', origin: 'http://localhost', pin: null } as Server, 'test')
    expect(early.fileOffer('read', 'd', [PDF])).toBeNull()
    postgres = { methods: [] }
    await store.reload()
    expect(offered()).toBeNull()
  })

  test('is not there for an ordinary message where there are other people', async () => {
    expect(offered('read', 'c')).toEqual(leave)
    await news({ type: 'people', people: [{ id: 'me', name: 'Me' }, { id: 'eva', name: 'Eva' }], former: [] })
    expect(offered('read', 'c')).toBeNull()
    expect(offered('@lia read', 'c')).toEqual(leave)
  })

  test('is for any file only while the server says the agent has a computer', async () => {
    expect(offered('read', 'd', [NOTES])).toBeNull()
    computing = ['lia']
    await store.computers.read()
    expect(offered('read', 'd', [NOTES])).toEqual({ any: true, to: ['lia'] })
    expect(offered('@lia @bob read', 'c')).toEqual({ any: false, to: ['lia', 'bob'] })
    computing = null
    await news({ type: 'agent_computers' })
    await settled()
    expect(store.computers.lost).toBe(true)
    expect(offered('read', 'd', [NOTES])).toBeNull()
  })

  describe('with documents', () => {
    const TEXT: FileLeave = { any: true, to: ['lia'], there: [] }
    beforeEach(async () => {
      postgres = { ...postgres, readsDocuments: true }
      await store.reload()
    })

    test('is there once the server said that it reads them and who has a computer', async () => {
      expect(offered('read', 'd', [NOTES])).toBeNull()
      expect(offered('read', 'd', [NOTES, PDF])).toEqual(leave)
      await store.computers.read()
      expect(offered('read', 'd', [NOTES])).toEqual(TEXT)
      // The line went: the server said it, and it stands until it says something else.
      await line.hear({ kind: 'down' })
      expect(offered('read', 'd', [NOTES])).toEqual(TEXT)
    })

    test('is not there while nobody knows who has a computer, nor on a server that doesn’t read them', async () => {
      computing = null
      await store.computers.read()
      expect(store.computers.lost).toBe(true)
      expect(offered('read', 'd', [NOTES])).toBeNull()
      expect(offered('read', 'd', [NOTES, PDF])).toEqual(leave)
      computing = []
      const { readsDocuments: _, ...older } = postgres!
      postgres = older
      await store.reload()
      await store.computers.read()
      expect(store.computers.known).toBe(true)
      expect(offered('read', 'd', [NOTES])).toBeNull()
    })

    test('stays as it was while the server is asked again, and changes with what it says', async () => {
      await store.computers.read()
      let say = (_: Json): void => {}
      const { call } = line
      line.call = (method, params) => method === 'agentsWithComputer' ? new Promise((done) => { say = done }) : call(method, params)
      await store.reload()
      expect(offered('read', 'd', [NOTES])).toEqual(TEXT)
      say(['lia'])
      await settled()
      expect(offered('read', 'd', [NOTES])).toEqual({ any: true, to: ['lia'] })
      await store.reload()
      expect(offered('read', 'd', [NOTES])).toEqual({ any: true, to: ['lia'] })
    })

    test('is for any file to the agent with a computer, and for its text to the other', async () => {
      computing = ['lia']
      await store.computers.read()
      expect(offered('@lia @bob read', 'c', [NOTES])).toEqual({ any: true, to: ['lia', 'bob'], there: ['lia'] })
    })

    describe('the message that waited', () => {
      const docs = { images: [], docs: [NOTES] }
      const wait = async (given: FileLeave, change: () => void, thread: string | null = null): Promise<void> => {
        await store.computers.read()
        await line.hear({ kind: 'down' })
        store.enqueue('d', thread, 'read', docs, given)
        change()
        await line.hear({ kind: 'hello', client: 'y' })
        await settled()
      }
      const stayed = (why: string): void => {
        expect(sent).toEqual([])
        expect(store.offline.pending).toMatchObject([{ text: 'read', docs: [NOTES], state: 'failed' }])
        expect(store.problem).toBe(why)
      }

      test('goes as it was said when nothing changed', async () => {
        await wait(TEXT, () => {})
        expect(sent).toMatchObject([{ text: 'read', shareFiles: true, shareFilesWith: ['lia'], shareAnyFile: true, filesOnComputer: [] }])
        expect(store.offline.pending).toEqual([])
      })

      test('doesn’t go whole to an agent that got a computer meanwhile, and says why', async () => {
        await wait(TEXT, () => { computing = ['lia'] })
        stayed('Um agente desta mensagem agora tem computador e pode receber os arquivos inteiros. Confira se ela já está na conversa. Se não estiver, edite-a para escolher de novo se ele recebe os arquivos.')
      })

      const during = (what: string, change: () => unknown): void => {
        const { call } = line
        line.call = async (method, params) => {
          const said = call(method, params)
          if (method === what) await change()
          return said
        }
      }

      test.each(['threadMessages', 'agentsWithComputer'])('checks the recipients again after %s and lets the next message through', async method => {
        during(method, () => news({ type: 'conversation', conversation: { id: 'c', kind: 'channel', name: 'team', members: ['bob'] } }))
        store.enqueue('c', method === 'threadMessages' ? 'root-c' : null, 'read', docs, method === 'threadMessages' ? leave : TEXT)
        store.enqueue('c', null, 'next', { images: [], docs: [] })
        await settled()
        expect(sent).toMatchObject([{ text: 'next' }])
        expect(store.offline.pending).toMatchObject([{ state: 'failed', text: 'read', docs: [NOTES] }])
        expect(store.problem).toContain('A mensagem agora chama outros agentes.')
        store.retryPending(store.offline.pending[0]!)
        await settled()
        expect(sent).toHaveLength(1)
      })

      test('a newer review during a manual retry stops that send until another explicit retry', async () => {
        await wait(TEXT, () => { computing = null })
        const pending = store.offline.pending[0]!
        const review = 'doc/tucano-offline/s/review-send-' + pending.id + '.json'
        computing = []
        const { call } = line
        during('agentsWithComputer', () => disk.set(review, '1'))
        store.retryPending(pending)
        await settled()
        expect(sent).toEqual([])
        expect(pending.state).toBe('failed')
        expect(disk.has(review)).toBe(true)
        line.call = call
        store.retryPending(pending)
        await settled()
        expect(sent).toMatchObject([{ clientId: pending.id }])
      })

      test('a known thread from another conversation cannot receive the queued reply', async () => {
        expect(await store.lookForThread('d', 'root-d')).toBe('here')
        store.enqueue('c', 'root-d', 'read', docs, TEXT)
        await settled()
        stayed('A thread não está mais aqui, e a resposta não foi enviada.')
      })

      test('a refresh during the computer lookup asks for the original thread again', async () => {
        let refreshed = false
        during('agentsWithComputer', async () => {
          if (refreshed) return
          refreshed = true
          await store.reload()
        })
        store.enqueue('d', 'root-d', 'read', docs, TEXT)
        await settled()
        expect(refreshed).toBe(true)
        expect(sent).toMatchObject([{ threadId: 'root-d', text: 'read' }])
        expect(store.offline.pending).toEqual([])
      })

      test('repeated refreshes stop after one extra thread lookup', async () => {
        let refreshes = 0
        during('agentsWithComputer', async () => {
          if (!store.messages.has('root-d') || refreshes === 3) return
          refreshes++
          await store.reload()
        })
        store.enqueue('d', 'root-d', 'read', docs, TEXT)
        await settled()
        expect(refreshes).toBe(2)
        stayed('Não consegui enviar a mensagem.')
      })

      test('an uncertain thread waits for a manual retry without falling back to the channel', async () => {
        const { call } = line
        line.call = (method, params) => {
          if (method === 'threadMessages') throw new Offline()
          return call(method, params)
        }
        store.enqueue('c', 'root-c', 'read', docs, TEXT)
        await settled()
        stayed('Não consegui enviar a mensagem.')
        line.call = call
        store.retryPending(store.offline.pending[0]!)
        await settled()
        expect(sent).toMatchObject([{ threadId: 'root-c', text: 'read' }])
      })

      test('is asked about last: a reply doesn’t go whole to one that got it while its thread was looked for', async () => {
        await wait(TEXT, () => during('threadMessages', () => { computing = ['lia'] }), 'root-d')
        stayed('Um agente desta mensagem agora tem computador e pode receber os arquivos inteiros. Confira se ela já está na conversa. Se não estiver, edite-a para escolher de novo se ele recebe os arquivos.')
      })

      test('nor to the channel, when its thread goes while that is asked', async () => {
        await wait(TEXT, () => during('agentsWithComputer', async () => {
          if (!store.messages.has('root-d')) return
          const { call } = line
          line.call = (method, params) => method === 'threadMessages' ? [] : call(method, params)
          await news({ type: 'messages_removed', ids: ['root-d'] })
        }), 'root-d')
        stayed('A thread não está mais aqui, e a resposta não foi enviada.')
      })

      test('doesn’t go while nobody says who has one', async () => {
        await wait(TEXT, () => { computing = null })
        stayed('Não consegui enviar a mensagem.')
        computing = []
        store.retryPending(store.offline.pending[0]!)
        await settled()
        expect(sent).toMatchObject([{ shareAnyFile: true }])
      })

      test('doesn’t wait for that to be asked again, nor goes by what was said before, with files in a field', async () => {
        await store.computers.read()
        const stop = store.computers.keepAsking()
        await settled()
        const { call } = line
        line.call = (method, params) => {
          if (method === 'agentsWithComputer') throw new Offline()
          return call(method, params)
        }
        store.enqueue('d', null, 'read', docs, TEXT)
        await settled()
        stayed('Não consegui enviar a mensagem.')
        // The option above that field does go by it, until the files go.
        expect(offered('read', 'd', [NOTES])).toEqual(TEXT)
        stop()
        expect(offered('read', 'd', [NOTES])).toBeNull()
      })

      test('said to go to a computer, goes without asking who has one, as before', async () => {
        await wait({ any: true, to: ['lia'] }, () => { computing = null })
        expect(sent).toMatchObject([{ shareAnyFile: true, filesOnComputer: ['lia'] }])
      })
    })
  })

  test('is not for any file with a computer that is off, or not isolated', async () => {
    role = 'admin'
    await store.reload()
    const runner = { id: 'r', name: 'Main', connected: true, ready: 1, refused: 0, silent: 0 }
    const having = async (...runners: Json[]) => {
      computers = { agents: ['lia'], reaches: true, runners, server: 'https://example.test' }
      await store.computers.read()
      return offered('read', 'd', [NOTES])
    }
    expect(await having(runner)).toEqual({ any: true, to: ['lia'] })
    expect(await having({ ...runner, connected: false })).toBeNull()
    expect(await having({ ...runner, ready: 0, silent: 1 })).toBeNull()
    expect(await having()).toBeNull()
  })
})
