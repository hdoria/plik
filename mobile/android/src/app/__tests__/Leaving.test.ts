import { beforeEach, describe, expect, type MockInstance, test, vi } from 'vitest'
import { Link } from '../../core/Link'
import { type DecodableLike, type JSON as Json, Message, decodeWith } from '../../core/Models'
import { type Place, placeName } from '../../core/ReadingPlaces'
import { Incoming } from '../../core/Wire'
import { writeExport } from '../ExportFile'
import { Links } from '../Links'
import { Notifications } from '../Notifications'
import { Offline, eraseOffline } from '../Offline'
import type { Server } from '../Servers'
import { Store } from '../Store'
import phoneStorage, { disk, notifications, storage } from './phone'
import * as phoneParts from './phone'

/**
 * What a phone keeps of a conversation or of a permission this person no longer has: nothing, on the screens or on the
 * phone's disk. The server only says that it went. Only the Link and the phone itself are invented.
 */
const { line } = vi.hoisted(() => ({
  line: { call: (_method: string, _params: Record<string, unknown>): unknown => null, hear: (_: unknown): unknown => null },
}))
vi.mock('@react-native-async-storage/async-storage', () => import('./phone'))
vi.mock('expo-crypto', () => import('./phone'))
vi.mock('expo-file-system', () => import('./phone'))
vi.mock('expo-linking', () => ({}))
vi.mock('expo-notifications', () => import('./phone'))
vi.mock('react-native', () => import('./phone'))
vi.mock('../../ui/L10n', () => ({ t: (x: string) => x }))
vi.mock('../../core/Link', () => ({
  Link: class {
    static Failure = { Refused: class {}, SignedOut: class {} }
    incoming = (hear: (i: unknown) => unknown, late?: () => void) => {
      line.hear = hear
      lateSignOut = late
      return () => {}
    }
    viewing = vi.fn(async () => true)
    stop() {}
    async fetch(path: string) { return new Uint8Array(await line.call('fetch', { path }) as number[]) }
    bring = async ({ path }: { path: string }) => new Uint8Array(await line.call('bring', { path }) as number[])
    async call(method: string, a?: unknown, b?: DecodableLike<unknown>) {
      const typed = typeof a === 'function' || typeof (a as { decode?: unknown } | undefined)?.decode === 'function'
      const type = typed ? (a as DecodableLike<unknown>) : b
      const answer = (await line.call(method, typed ? {} : ((a ?? {}) as Record<string, unknown>))) as Json
      return type === undefined ? answer : decodeWith(answer, type)
    }
  },
}))

type Fields = Record<string, Json>
const phone = { id: 's', origin: 'http://localhost', pin: null } as Server
const channel = (id: string, more: Fields = {}): Fields => ({ id, kind: 'channel', name: id, members: ['a'], ...more })
const message = (id: string, conversationId: string, at: number, more: Fields = {}): Fields => ({
  id, conversationId, author: { kind: 'person', id: 'p' }, text: `words of ${id}`, at, ...more,
})
const file = (id: string, conversationId: string, messageId: string): Fields => ({ id, agentId: 'a', conversationId, messageId, name: `${id}.pdf` })
const media = { images: [], docs: [{ name: 'plan.txt', mime: 'text/plain', data: 'AA', size: 1, thumbnail: null }] }

let state: Fields
let calls: [string, Record<string, unknown>][]
let pages: Record<string, Json>
let store: Store
let lateSignOut: (() => void) | undefined

const asked = (method: string): Record<string, unknown>[] => calls.filter(([name]) => name === method).map(([, params]) => params)
const news = async (event: Json): Promise<void> => {
  await line.hear(Incoming.parse('message', JSON.stringify({ event })))
}
const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
const texts = (): string[] => [...store.messages.values()].map((m) => m.id).sort()
const written = (): string => [...disk, ...storage].flat().join('\n')
const offline = () => new Offline('s').recent()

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

beforeEach(async () => {
  disk.clear()
  storage.clear()
  notifications.clear()
  calls = []
  pages = {}
  state = {
    you: 'me',
    people: [{ id: 'me', name: 'Me' }, { id: 'p', name: 'Pat' }],
    agents: [{ id: 'a', name: 'Ana', instructions: 'Be brief' }],
    conversations: [channel('c'), channel('d')],
    since: { c: 10, d: 10 },
    messages: [message('c1', 'c', 11), message('c2', 'c', 12, { threadId: 'c1' }), message('d1', 'd', 13)],
    artifacts: [file('f1', 'c', 'c1'), file('f2', 'd', 'd1')],
    inbox: { approvals: [], questions: [] },
    postgres: { methods: ['agentReplies', 'inbox', 'listRoutines', 'readNotices', 'olderMessages', 'updateAgent', 'createAgent', 'editThreadSummary'], agents: { service: 'available', manage: true } },
  }
  line.call = (method, params) => {
    calls.push([method, params])
    if (method === 'snapshot') return state
    if (method === 'inbox') return state.inbox
    if (method === 'olderMessages') return pages[String(params.conversationId)] ?? { messages: [], since: 0 }
    if (method === 'agentReplies' || method === 'listRoutines') return []
    return null
  }
  store = new Store(phone, 'test')
  store.start()
  await line.hear({ kind: 'hello', client: 'x' })
  await settled()
  expect(store.phase).toBe('live')
  calls = []
})

test.each(['absent', 'created', 'closed', 'verified', 'verified then closed'])('a late sign-out after closing respects a newer visit (%s)', async (visit) => {
  const confirm = lateSignOut
  expect(offline()).not.toBeNull()
  store.close()
  const current = new Store({ ...phone, id: 'elsewhere' } as Server, 'test')
  current.start()
  await line.hear({ kind: 'hello', client: 'y' })
  await settled()
  const shared = writeExport('agents.json', 'current')
  Links.setAppearance('oled')
  const verified = visit.startsWith('verified')
  if (visit !== 'absent') {
    const next = new Store(phone, 'test')
    if (visit !== 'created') next.start()
    if (verified) {
      await line.hear({ kind: 'hello', client: 'z' })
      await settled()
      expect(next.phase).toBe('live')
    }
    if (visit.endsWith('closed')) next.close()
  }
  confirm?.()
  expect(offline() !== null).toBe(verified)
  expect(new Offline('elsewhere').recent()).not.toBeNull()
  expect(shared.file.exists).toBe(true)
  expect(Links.appearance).toBe('oled')
  expect(current.phase).toBe('live')
  expect(store.phase).toBe('live')
  Links.setAppearance('system')
  shared.erase()
  current.close()
})

test('a chat without a cached record accepts an offline draft until access is ruled out', async () => {
  store.close()
  disk.clear()
  store = new Store(phone, 'test')
  store.start()
  await line.hear({ kind: 'down' })
  expect(store.conversation('c')).toBeNull()
  expect(store.canCompose('c')).toBe(true)
  store.keepDraft('waiting', 'c', null)
  store.keepMedia('c', null, media)
  expect(store.enqueue('c', null, 'waiting', media)).toBe(true)
  await news({ type: 'conversation_removed', id: 'c' })
  expect(store.canCompose('c')).toBe(false)
  expect(store.draft('c', null)).toBe('')
  expect(store.offline.pending).toHaveLength(0)
  await line.hear({ kind: 'hello', client: 'fresh' })
  expect(store.canCompose('missing')).toBe(false)
})

test('a draft read before sign-out cannot come back during reconnection', async () => {
  store.close()
  const previous = JSON.stringify({ 'c|': 'before sign-out' })
  let deliver = (): void => {}
  const slow = vi.spyOn(phoneStorage, 'getItem').mockImplementationOnce(() => new Promise((done) => { deliver = () => done(previous) }))
  store = new Store(phone, 'test')
  slow.mockRestore()
  store.start()
  store.phase = 'signedOut'
  store.phase = 'connecting'
  deliver()
  await settled()
  expect(store.draftsLoaded).toBe(true)
  await line.hear({ kind: 'hello', client: 'fresh' })
  expect(store.canCompose('c')).toBe(true)
  expect(store.draft('c', null)).toBe('')
})

test('reconnecting after sign-out requires a fresh list before composing', async () => {
  store.phase = 'signedOut'
  store.phase = 'connecting'
  expect(store.canCompose('c')).toBe(false)
  await line.hear({ kind: 'hello', client: 'fresh' })
  expect(store.canCompose('c')).toBe(true)
})

test('a failed disk cleanup cannot restore a revoked copy on the next visit', async () => {
  const confirm = lateSignOut
  store.close()
  const cached = new Offline('s')
  cached.enqueue('c', null, 'queued', media)
  cached.saveDraft('c', null, media)
  const failure = vi.spyOn(phoneParts.Directory.prototype, 'delete').mockImplementation(() => { throw new Error('locked') })
  try {
    confirm?.()
    const next = new Store(phone, 'test')
    next.start()
    expect(next.messages.size).toBe(0)
    expect(next.offline.pending).toHaveLength(0)
    expect(next.offline.draft('c', null).docs).toHaveLength(0)
    await line.hear({ kind: 'hello', client: 'reconnected' })
    expect(asked('sendMessage')).toHaveLength(0)
    next.close()
  } finally {
    failure.mockRestore()
  }
  expect(new Offline('s').pending).toHaveLength(0)
  expect(offline()).toBeNull()
})

test('opening the picker preserves the copy until a confirmed sign-out arrives', () => {
  const confirm = lateSignOut
  store.close()
  expect(offline()).not.toBeNull()
  confirm?.()
  expect(offline()).toBeNull()
})

test('a discarded return cannot write old text or attachments before access comes back', async () => {
  const confirm = lateSignOut
  store.close()
  const next = new Store(phone, 'test')
  next.start()
  await line.hear({ kind: 'down' })
  expect(next.canCompose('c')).toBe(true)
  confirm?.()
  next.keepDraft('old text', 'c', null)
  next.keepMedia('c', null, media)
  expect(next.draft('c', null)).toBe('')
  expect(written()).not.toContain('plan.txt')
  expect(next.enqueue('c', null, 'stale send', media)).toBe(false)
  await line.hear({ kind: 'hello', client: 'again' })
  next.keepDraft('new text', 'c', null)
  expect(next.draft('c', null)).toBe('new text')
  next.close()
})

test('a late sign-out invalidates a cache reopened before access is confirmed', async () => {
  const confirm = lateSignOut
  store.close()
  new Offline('s').enqueue('c', null, 'queued', media)
  const next = new Store(phone, 'test')
  next.start()
  expect(next.offline.pending).toHaveLength(1)
  expect(next.messages.size).toBeGreaterThan(0)
  const before = next.sessionVisit
  confirm?.()
  expect(next.sessionVisit).not.toBe(before)
  expect(next.offline.pending).toHaveLength(0)
  expect(next.messages.size).toBe(0)
  expect(next.canCompose('c')).toBe(false)
  await line.hear({ kind: 'hello', client: 'fresh' })
  expect(next.phase).toBe('live')
  expect(next.canCompose('c')).toBe(true)
  expect(asked('sendMessage')).toHaveLength(0)
  const active = next.sessionVisit
  next.close()
  expect(next.sessionVisit).not.toBe(active)
})

test('a late sign-out cannot erase a restarted store after it closes', async () => {
  const confirm = lateSignOut
  store.stop()
  store.start()
  await line.hear({ kind: 'hello', client: 'fresh' })
  await settled()
  store.close()
  confirm?.()
  expect(offline()).not.toBeNull()
})

test('an old reader cannot finish a snapshot or announce viewing after restart', async () => {
  const answers = held('snapshot')
  const view = vi.mocked(store['link'].viewing)
  const old = line.hear({ kind: 'hello', client: 'old' })
  await settled()
  expect(answers).toHaveLength(1)
  store.stop()
  store.start()
  view.mockClear()
  answers[0]!({ ...state, conversations: [] })
  await old
  expect(texts()).toEqual(['c1', 'c2', 'd1'])
  expect(view).not.toHaveBeenCalled()
})

test('a late sign-out reaches the closed store through a rejected snapshot', async () => {
  let rejectSnapshot: (error: Error) => void = () => { throw new Error('No snapshot in flight') }
  const others = line.call
  line.call = (method, params) => method === 'snapshot'
    ? new Promise((_, reject) => { rejectSnapshot = reject })
    : others(method, params)
  const reading = store.reload()
  await settled()
  expect(offline()).not.toBeNull()
  store.close()
  rejectSnapshot(new Link.Failure.SignedOut())
  expect(await reading).toBe(false)
  expect(offline()).toBeNull()
})

describe('a conversation this person lost', () => {
  test('takes its messages and files from every screen', async () => {
    let drawn = 0
    store.subscribe(() => { drawn++ })
    await news({ type: 'conversation_removed', id: 'c' })
    await settled()
    expect(texts()).toEqual(['d1'])
    expect([store.artifactsOf('c1'), store.artifacts.map((a) => a.id)]).toEqual([[], ['f2']])
    expect([store.timeline('c'), store.thread('c1'), store.last('c')]).toEqual([[], [], null])
    expect(drawn).toBeGreaterThan(0)
  })

  test('leaves the copy on the phone at once', async () => {
    expect(offline()?.messages.map((m) => m.id).sort()).toEqual(['c1', 'c2', 'd1'])
    await news({ type: 'conversation_removed', id: 'c' })
    expect(offline()?.messages.map((m) => m.id)).toEqual(['d1'])
    expect(offline()?.conversations.map((c) => c.id)).toEqual(['d'])
    expect(written()).not.toContain('words of c')
  })

  test('leaves no copy at all when the new one cannot be written', async () => {
    const write = vi.spyOn(Offline.prototype as unknown as { write(name: string): void }, 'write').mockImplementation(() => { throw new Error('disk full') })
    await news({ type: 'conversation_removed', id: 'c' })
    write.mockRestore()
    expect(offline()).toBeNull()
    expect(texts()).toEqual(['d1'])
  })

  test('takes what was being written there, and what was typed on its way out', async () => {
    store.keepDraft('for c', 'c', null)
    store.keepDraft('for the thread', 'c', 'c1')
    store.keepDraft('for d', 'd', null)
    store.offline.saveDraft('c', null, media)
    store.offline.saveDraft('c', 'c9', media)
    store.offline.saveDraft('d', null, media)
    await news({ type: 'conversation_removed', id: 'c' })
    // The field on screen says what it has once more as it closes.
    store.keepDraft('for c', 'c', null)
    expect([store.draft('c', null), store.draft('c', 'c1'), store.draft('d', null)]).toEqual(['', '', 'for d'])
    expect(store.offline.draft('c', null).docs).toEqual([])
    const again = new Offline('s')
    expect([again.draft('c', null).docs.length, again.draft('c', 'c9').docs.length, again.draft('d', null).docs.length]).toEqual([0, 0, 1])
    expect([...storage.values()].join('')).toBe('{"d|":"for d"}')
  })

  test('only the field that lost access starts a new visit when the conversation comes back', async () => {
    const c = store.draftVisit('c')
    const d = store.draftVisit('d')
    await news({ type: 'conversation_removed', id: 'c' })
    await news({ type: 'conversation', conversation: channel('c') })
    expect(store.draftVisit('c')).not.toBe(c)
    expect(store.draftVisit('d')).toBe(d)
    const returned = store.draftVisit('c')
    await news({ type: 'conversation', conversation: channel('c', { topic: 'plans' }) })
    expect(store.draftVisit('c')).toBe(returned)
  })

  test('takes what was waiting to be sent there', async () => {
    await line.hear({ kind: 'down' })
    store.enqueue('c', null, 'late', media)
    store.enqueue('d', null, 'fine', media)
    await news({ type: 'conversation_removed', id: 'c' })
    expect(store.offline.pending.map((p) => p.text)).toEqual(['fine'])
    expect(new Offline('s').pending.map((p) => p.text)).toEqual(['fine'])
  })

  test('one on its way out ends there, and does not stop the others', async () => {
    const sent = held('sendMessage')
    store.enqueue('c', null, 'late', media)
    await settled()
    store.enqueue('d', null, 'fine', media)
    await news({ type: 'conversation_removed', id: 'c' })
    sent[0]!(null)
    await settled()
    expect(asked('sendMessage').map((p) => p.text)).toEqual(['late', 'fine'])
    sent[1]!(null)
    await settled()
    expect(store.offline.pending).toEqual([])
  })

  test('takes its notifications from the phone, and only its own', async () => {
    const post = (server: Server, id: string): Promise<void> => Notifications.post(server, 'Ana', id, id, null, false)
    await post(phone, 'c')
    await post(phone, 'd')
    await post({ ...phone, id: 'other' } as Server, 'e')
    notifications.set('pushed', { server: 's', conversation: 'c', threadId: 'c1' })
    notifications.set('elsewhere', { server: 'other', conversation: 'c' })
    await news({ type: 'conversation_removed', id: 'c' })
    await settled()
    expect([...notifications.values()].map((d) => `${String(d.server)} ${String(d.conversation)}`).sort()).toEqual(['other c', 'other e', 's d'])
  })

  test.each([
    ['still asking the phone whether it may', 'getPermissionsAsync'],
    ['still being given to the phone', 'scheduleNotificationAsync'],
  ] as const)('takes the notice that came just before, %s', async (_, slow) => {
    let go = (): void => {}
    const parts = phoneParts as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
    const real = parts[slow]!
    const wait = vi.spyOn(parts, slow).mockImplementation((...a) => new Promise((done) => { go = () => done(real(...a)) }))
    await line.hear({ kind: 'notify', title: 'Ana', body: 'words of c', conversationId: 'c' })
    await settled()
    await news({ type: 'conversation_removed', id: 'c' })
    // A whole state that no longer has it doesn't make it pass for one this person reads.
    state = { ...state, conversations: [channel('d')], messages: [message('d1', 'd', 13)], artifacts: [] }
    await store.reload()
    go()
    await settled()
    wait.mockRestore()
    expect([...notifications.values()]).toEqual([])
  })

  test('brings nothing back with news that comes late', async () => {
    await news({ type: 'conversation_removed', id: 'c' })
    await news({ type: 'message', message: message('c3', 'c', 14) })
    await news({ type: 'message_changed', message: message('c1', 'c', 11) })
    await news({ type: 'artifact', artifact: file('f3', 'c', 'c1') })
    await news({ type: 'agent_replies', conversationId: 'c', replies: [{ id: 'r', agentId: 'a', conversationId: 'c', requestId: 'c1', status: 'running', createdAt: 1 }] })
    expect(texts()).toEqual(['d1'])
    expect(store.artifacts.map((a) => a.id)).toEqual(['f2'])
    expect(store.working).toEqual([])
    // Let in again, it is a conversation like the others.
    await news({ type: 'conversation', conversation: channel('c') })
    await news({ type: 'message', message: message('c4', 'c', 15) })
    expect(texts()).toEqual(['c4', 'd1'])
  })

  test('brings its messages when it comes back, though the server sends only the conversation', async () => {
    await store.loadOlder('c')
    expect([...store.wholeHistory]).toEqual(['c'])
    await news({ type: 'conversation_removed', id: 'c' })
    calls = []
    pages.c = { messages: [message('c1', 'c', 11), message('c2', 'c', 12, { threadId: 'c1' })], since: 0 }
    await news({ type: 'conversation', conversation: channel('c') })
    await settled()
    // From the end, whatever this phone's clock says, and not from where it was before it went.
    expect(asked('olderMessages')).toEqual([{ conversationId: 'c', before: Number.MAX_SAFE_INTEGER }])
    expect(texts()).toEqual(['c1', 'c2', 'd1'])
    await news({ type: 'conversation', conversation: channel('c', { topic: 'plans' }) })
    await settled()
    expect(asked('olderMessages')).toHaveLength(1)
  })

  test('is not told of by a notification that comes late', async () => {
    const notify = (conversationId: string): unknown => line.hear({ kind: 'notify', title: 'Ana', body: 'hi', conversationId })
    await news({ type: 'conversation_removed', id: 'c' })
    await notify('c')
    await notify('d')
    await settled()
    expect([...notifications.values()].map((d) => d.conversation)).toEqual(['d'])
  })

  test('takes the bytes of its files that were kept', async () => {
    const others = line.call
    line.call = (method, params) => (method === 'fetch' ? [1] : others(method, params))
    const files = store.artifacts.map((a) => a.path)
    expect(files).toHaveLength(2)
    const read = async (): Promise<string[]> => {
      const paths: string[] = []
      const answer = line.call
      line.call = (method, params) => {
        if (method === 'fetch') paths.push(String(params.path))
        return answer(method, params)
      }
      for (const path of files) await store.fetch(path)
      line.call = answer
      return paths
    }
    expect([await read(), await read()]).toEqual([files, []])
    await news({ type: 'conversation_removed', id: 'c' })
    expect(await read()).toEqual([files[0]])
  })

  test.each([
    ['news of it', () => news({ type: 'conversation_removed', id: 'c' })],
    ['a whole state without it', () => { state = { ...state, conversations: [channel('d')], messages: [message('d1', 'd', 13)], artifacts: [file('f2', 'd', 'd1')] }; return store.reload() }],
    ['signing out', () => line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })],
  ])('leaves no bytes of its files, those still coming too: %s', async (_, go) => {
    const others = line.call
    let asked = 0
    line.call = (method, params) => (method === 'fetch' ? (asked++, [1]) : others(method, params))
    state = { ...state, artifacts: [file('f1', 'c', 'c1'), file('f2', 'd', 'd1'), file('f3', 'c', 'c1')] }
    await store.reload()
    const [here, , coming] = store.artifacts.map((a) => a.path)
    const drawn = { uri: 'data:', width: 1, height: 1 }
    await store.fetch(here!)
    store.pictures.put(here!, drawn)
    const late = held('fetch')
    const read = store.fetch(coming!)
    await settled()
    await go()
    late[0]!([1])
    expect([...(await read)]).toEqual([1]) // who asked for it before gets it
    store.pictures.put(coming!, drawn)
    expect([store.pictures.get(here!), store.pictures.get(coming!)]).toEqual([null, null])
    asked = 0
    void store.fetch(here!)
    void store.fetch(coming!)
    await settled()
    expect(asked).toBe(2)
  })

  describe('whose messages brought their files', () => {
    const photo = (id: string, conversationId: string, messageId: string): Fields => ({ ...file(id, conversationId, messageId), agentId: '', kind: 'image' })
    const every = (): string[] => store.allFiles.map((a) => a.id)
    beforeEach(async () => {
      state = {
        ...state, artifacts: [],
        messages: [message('c1', 'c', 11, { text: '', attachments: [photo('f1', 'c', 'c1')] }), message('d1', 'd', 13, { attachments: [photo('f2', 'd', 'd1')] })],
      }
      await store.reload()
      expect(every()).toEqual(['f2', 'f1'])
      return () => store.close() // with the copy it was about to write, which the tests below count
    })

    test.each([
      ['news of it', ['f2'], () => news({ type: 'conversation_removed', id: 'c' })],
      ['a whole state without it', ['f2'], () => { state = { ...state, conversations: [channel('d')], messages: [message('d1', 'd', 13, { attachments: [photo('f2', 'd', 'd1')] })] }; return store.reload() }],
      ['a whole state without it, that still has its messages', ['f2'], () => { state = { ...state, conversations: [channel('d')] }; return store.reload() }],
      ['signing out', [], () => line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })],
      ['the message taken back', ['f2'], () => news({ type: 'message_changed', message: message('c1', 'c', 11, { text: '', deletedAt: 20 }) })],
      ['the message deleted for good', ['f2'], () => news({ type: 'messages_removed', ids: ['c1'] })],
      ['the file taken away to make room', ['f2'], () => news({ type: 'message_changed', message: message('c1', 'c', 11, { text: '', filesRemoved: 1 }) })],
    ])('has them in no list, nor their bytes: %s', async (_, left, go) => {
      const others = line.call
      let fetched = 0
      line.call = (method, params) => (method === 'fetch' ? (fetched++, [1]) : others(method, params))
      const [, path] = store.allFiles.map((a) => a.path)
      await store.fetch(path!)
      await store.fetch(path!)
      expect(fetched).toBe(1) // kept, as it is in a conversation
      store.pictures.put(path!, { uri: 'data:', width: 1, height: 1 })
      // In the middle of a burst, when the screens are told a little later.
      await news({ type: 'message', message: message('d2', 'd', 14) })
      await go()
      expect([every(), store.artifactsOf('c1'), store.pictures.get(path!)]).toEqual([left, [], null])
      await store.fetch(path!)
      await store.fetch(path!)
      expect(fetched).toBe(3)
    })

    test('has them in no copy on the phone, and the others say what they are', async () => {
      expect(offline()?.messages.find((m) => m.id === 'c1')?.attachments.map((a) => [a.id, a.kind, a.name])).toEqual([['f1', 'image', 'f1.pdf']])
      await news({ type: 'conversation_removed', id: 'c' })
      expect(written()).not.toContain('f1')
      const again = new Store(phone, 'test')
      expect(again.allFiles.map((a) => a.id)).toEqual(['f2'])
      again.close()
      await news({ type: 'message_changed', message: message('d1', 'd', 13, { text: '', deletedAt: 20 }) })
      store.pause()
      expect(written()).not.toContain('f2')
    })

    test('brings back none of them with an event that comes late', async () => {
      await news({ type: 'conversation_removed', id: 'c' })
      await news({ type: 'message', message: message('c1', 'c', 11, { attachments: [photo('f1', 'c', 'c1')] }) })
      await news({ type: 'message_changed', message: message('c1', 'c', 11, { attachments: [photo('f1', 'c', 'c1')] }) })
      await news({ type: 'artifact', artifact: photo('f1', 'c', 'c1') })
      expect([every(), store.artifactsOf('c1')]).toEqual([['f2'], []])
    })

    test('keeps only so many bytes of them, the ones seen last', async () => {
      const many = Array.from({ length: 8 }, (_, i) => photo(`p${i}`, 'd', 'd3'))
      await news({ type: 'message', message: message('d3', 'd', 15, { attachments: many }) })
      const fetched: string[] = []
      const link = (store as unknown as { link: { fetch(path: string): Promise<Uint8Array> } }).link
      link.fetch = async (path) => { fetched.push(path); return new Uint8Array(7_000_000) }
      const paths = store.artifactsOf('d3').map((a) => a.path)
      for (const path of paths) await store.fetch(path)
      fetched.length = 0
      await store.fetch(paths[7]!)
      await store.fetch(paths[0]!)
      expect(fetched).toEqual([paths[0]])
    })
  })

  test('saves none of its files that are still open, though their bytes were kept', async () => {
    const [path] = store.artifacts.map((a) => a.path)
    const open = { name: 'f.pdf', path: path! }
    let read = true
    const others = line.call
    line.call = (method, params) => {
      if (method === 'bring' && !read) throw new Error('gone')
      return method === 'bring' || method === 'fetch' ? [1] : others(method, params)
    }
    await store.fetch(path!)
    expect([...(await store.bring(open))]).toEqual([1])
    read = false
    await expect(store.bring(open)).rejects.toThrow('gone')
    expect([...(await store.fetch(path!))]).toEqual([1]) // it still was in memory
  })

  test('takes what an open search found there, until it comes back', async () => {
    const hits = ['c', 'd', 'unknown'].map((conversationId) => ({ conversationId }))
    const found = (): string[] => store.found(hits).map((h) => h.conversationId)
    expect(found()).toEqual(['c', 'd', 'unknown'])
    await news({ type: 'conversation_removed', id: 'c' })
    expect(found()).toEqual(['d', 'unknown'])
    state = { ...state, conversations: [channel('d')] }
    await store.reload()
    expect(found()).toEqual(['d', 'unknown'])
    await news({ type: 'conversation', conversation: channel('c') })
    expect(found()).toEqual(['c', 'd', 'unknown'])
  })

  test('stays out when the whole state on its way is from before', async () => {
    const answers = held('snapshot')
    void store.reload()
    await settled()
    await news({ type: 'conversation_removed', id: 'c' })
    answers[0]!(state)
    await settled()
    expect(store.conversations.map((c) => c.id)).toEqual(['d'])
    expect([texts(), store.artifacts.map((a) => a.id)]).toEqual([['d1'], ['f2']])
    expect(written()).not.toContain('words of c')
  })

  test('that went while the app was closed takes what was kept for it', async () => {
    store.keepDraft('for c', 'c', null)
    store.offline.saveDraft('c', null, media)
    await Notifications.post(phone, 'Ana', 'hi', 'c', null, false)
    store.close()
    state = { ...state, conversations: [channel('d')], messages: [message('d1', 'd', 13)], artifacts: [] }
    store = new Store(phone, 'test')
    store.start()
    await settled()
    expect(store.draft('c', null)).toBe('for c')
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
    expect(store.draft('c', null)).toBe('')
    expect(written()).not.toMatch(/for c|media-/)
    expect(notifications.size).toBe(0)
  })

  test('leaves nothing behind, though the app died before it was all gone, or has no copy of what was here', async () => {
    // One conversation for each thing that may be all that is left of it.
    storage.set('store-s:drafts', JSON.stringify({ 'typed|': 'for typed', 'd|': 'for d' }))
    const box = new Offline('s')
    for (const id of ['sending', 'd']) {
      box.enqueue(id, null, `on its way to ${id}`, media)
      box.setState(box.pending.at(-1)!, { state: 'sending' })
    }
    for (const id of ['files', 'd']) box.saveDraft(id, 'x_1%|"', media)
    for (const id of ['told', 'd']) await Notifications.post(phone, 'Ana', 'hi', id, null, false)
    store.close()
    disk.delete([...disk.keys()].find((path) => path.endsWith('/recent.json'))!)
    state = { ...state, conversations: [channel('d')], messages: [message('d1', 'd', 13)], artifacts: [] }
    store = new Store(phone, 'test')
    store.start()
    await settled()
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
    const again = new Offline('s')
    expect(again.pending.map((p) => p.text)).toEqual(['on its way to d'])
    expect(['files', 'd'].map((id) => again.draft(id, 'x_1%|"').docs.length)).toEqual([0, 1])
    expect(storage.get('store-s:drafts')).toBe('{"d|":"for d"}')
    expect([...notifications.values()].map((d) => d.conversation)).toEqual(['d'])
  })

  test.each([['', false], [', also when it came back meanwhile', true]])('takes a draft the phone was still reading when it went%s', async (_, back) => {
    store.close()
    storage.set('store-s:drafts', JSON.stringify({ 'c|': 'for c', 'd|': 'for d' }))
    let bring = (): void => {}
    const slow = vi.spyOn(phoneStorage, 'getItem').mockImplementation((key) => new Promise((done) => { bring = () => done(storage.get(key) ?? null) }))
    store = new Store(phone, 'test')
    store.start()
    await line.hear({ kind: 'hello', client: 'y' })
    await news({ type: 'conversation_removed', id: 'c' })
    if (back) await news({ type: 'conversation', conversation: channel('c') })
    bring()
    await settled()
    slow.mockRestore()
    expect([store.draft('c', null), store.draft('d', null)]).toEqual(['', 'for d'])
    expect(storage.get('store-s:drafts')).toBe('{"d|":"for d"}')
  })

  test.each([
    ['news', () => news({ type: 'conversation_removed', id: 'c' })],
    ['the whole state', () => { state = { ...state, conversations: [channel('d')], messages: [], artifacts: [] }; return store.reload() }],
  ])('takes nothing more to keep or to send once %s said so', async (_, go) => {
    await go()
    store.keepMedia('c', null, media)
    store.keepMedia('d', null, media)
    expect([store.enqueue('c', null, 'late', media), store.enqueue('d', null, 'fine', media)]).toEqual([false, true])
    await settled()
    expect([new Offline('s').draft('c', null).docs.length, new Offline('s').draft('d', null).docs.length]).toEqual([0, 1])
    expect(asked('sendMessage').map((p) => p.text)).toEqual(['fine'])
  })
})

describe('the copy on the phone, as messages are taken back', () => {
  let copies: MockInstance<(name: string) => void>
  const writes = (): number => copies.mock.calls.filter(([name]) => name === 'recent').length
  const takenBack = (id: string, conversationId: string): Promise<void> =>
    news({ type: 'message_changed', message: message(id, conversationId, 11, { text: '', deletedAt: 20 }) })
  const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
  beforeEach(() => {
    copies = vi.spyOn(Offline.prototype as unknown as { write(name: string): void }, 'write')
    return () => copies.mockRestore()
  })

  test('is written again soon, once for all of them', async () => {
    await takenBack('c1', 'c')
    await takenBack('d1', 'd')
    await news({ type: 'messages_removed', ids: ['c2'] })
    expect(writes()).toBe(0)
    await wait(700)
    expect(writes()).toBe(1)
    expect(offline()?.messages.map((m) => [m.id, m.deleted]).sort()).toEqual([['c1', true], ['d1', true]])
    expect(written()).not.toMatch(/words of/)
  })

  test('is written again for one deleted for good, by itself', async () => {
    await news({ type: 'messages_removed', ids: ['c2'] })
    await wait(700)
    expect([writes(), offline()?.messages.map((m) => m.id).sort()]).toEqual([1, ['c1', 'd1']])
  })

  test('is written again when files were taken away to make room, and once for the same ones', async () => {
    const taken = (more: Record<string, Json> = {}): Promise<void> => news({ type: 'message_changed', message: message('c1', 'c', 11, { filesRemoved: 2, ...more }) })
    await taken()
    await wait(700)
    expect([writes(), offline()?.messages.find((m) => m.id === 'c1')?.filesRemoved]).toEqual([1, 2])
    await taken({ text: 'better' })
    await wait(700)
    expect(writes()).toBe(1)
  })

  test('is not for one that only changed, or that is not here', async () => {
    await news({ type: 'message_changed', message: message('c1', 'c', 11, { text: 'better' }) })
    await takenBack('old', 'c')
    await wait(700)
    expect(writes()).toBe(0)
  })

  test.each([
    ['goes away', () => store.pause()],
    ['opens another server', () => store.close()],
  ])('is written at once when the app %s', async (_, go) => {
    await takenBack('c1', 'c')
    go()
    expect(offline()?.messages.find((m) => m.id === 'c1')?.deleted).toBe(true)
    await wait(700)
    expect(writes()).toBe(1)
  })

  test.each([
    ['signing out', () => line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })],
    ['this server leaving the phone', () => { eraseOffline('s'); store.close() }],
  ])('does not come back after %s', async (_, go) => {
    await takenBack('c1', 'c')
    await go()
    await wait(700)
    expect([writes(), offline()]).toEqual([0, null])
  })

  test('is the only write when a conversation goes right after', async () => {
    await takenBack('d1', 'd')
    await news({ type: 'conversation_removed', id: 'c' })
    await wait(700)
    expect(writes()).toBe(1)
    expect(offline()?.messages.map((m) => [m.id, m.deleted])).toEqual([['d1', true]])
  })

  test('goes when it cannot be written: it would still have the words', async () => {
    copies.mockImplementation(() => { throw new Error('disk full') })
    await takenBack('c1', 'c')
    await wait(700)
    expect(offline()).toBeNull()
  })
})

describe('history sent in parts', () => {
  const first = { messages: [message('m1', 'c', 3)], since: 3, next: 'm1' }
  const second = { messages: [message('m2', 'c', 3)], since: 2 }
  beforeEach(async () => {
    state.postgres = { methods: ['olderMessages', 'threadMessages'], historyPages: true }
    await store.reload()
  })

  test.each([
    ['with messages', second, ['m1', 'm2', 'c1']],
    ['without messages', { messages: [], since: 2 }, ['m1', 'c1']],
  ])('keeps the original request until the final part arrives %s', async (_, last, expected) => {
    const replies = held('olderMessages')
    const read = store.loadOlder('c', 'm1')
    replies[0]!(first)
    await settled()
    const page = { conversationId: 'c', before: 10, through: 'm1' }
    expect(asked('olderMessages')).toEqual([{ ...page, cursor: '' }, { ...page, cursor: 'm1' }])
    expect(texts()).toEqual(['c1', 'c2', 'd1'])
    replies[1]!(last)
    expect(await read).toBe(true)
    expect(store.timeline('c').map((m) => m.id)).toEqual(expected)
    const more = store.loadOlder('c')
    expect(asked('olderMessages').at(-1)).toEqual({ conversationId: 'c', before: 2, cursor: '' })
    replies[2]!({ messages: [], since: 0 })
    await more
    expect(store.wholeHistory.has('c')).toBe(true)
  })

  test.each([
    ['a cycle', { ...second, next: 'm1' }],
    ['an empty cursor', { ...second, next: '' }],
    ['a bad cursor', { ...second, next: 2 }],
    ['an oversized cursor', { ...second, next: 'x'.repeat(1001) }],
    ['a broken message', { messages: [{ id: 'm2', conversationId: 'c' }], since: 0 }],
    ['a missing boundary', { messages: second.messages }],
    ['an empty part with a next cursor', { messages: [], since: 0, next: 'm2' }],
    ['a different conversation', { messages: [message('x', 'd', 4)], since: 0 }],
    ['a refusal', null],
  ] as const)('discards the first part on %s and starts again at the same place', async (_, last) => {
    const others = line.call
    line.call = (method, params) => {
      const answer = others(method, params)
      if (method !== 'olderMessages' || asked(method).length > 2) return answer
      if (asked(method).length === 1) return first
      if (!last) throw new Error('refused')
      return last
    }
    expect(await store.loadOlder('c')).toBe(false)
    expect([texts(), asked('olderMessages').length]).toEqual([['c1', 'c2', 'd1'], 2])
    await store.loadOlder('c')
    expect(asked('olderMessages').at(-1)).toEqual({ conversationId: 'c', before: 10, cursor: '' })
  })

  test.each([
    ['a new opening', () => store.reload()],
    ['a change of server', () => store.close()],
  ] as const)('%s cancels a continuation before the next request', async (_, leave) => {
    const replies = held('olderMessages')
    const read = store.loadOlder('c')
    replies[0]!(first)
    await settled()
    expect(replies).toHaveLength(2)
    await leave()
    replies[1]!({ ...second, next: 'm2' })
    await settled()
    expect(replies).toHaveLength(2)
    expect([await read, texts(), store.problem]).toEqual([false, ['c1', 'c2', 'd1'], null])
  })

  test('a thread only appears with all replies, including those with the same time as its root', async () => {
    const replies = held('threadMessages')
    const look = store.lookForThread('c', 'root')
    replies[0]!({ messages: [message('root', 'c', 1)], next: 'root' })
    await settled()
    expect(asked('threadMessages')).toEqual([{ rootId: 'root', cursor: '' }, { rootId: 'root', cursor: 'root' }])
    expect(store.messageById('root')).toBeNull()
    replies[1]!({ messages: [message('reply', 'c', 1, { threadId: 'root' })] })
    expect(await look).toBe('here')
    expect(store.rows('c', 'root').map((m) => m.id)).toEqual(['root', 'reply'])
  })

  test('a failed continuation leaves the root in doubt, never gone', async () => {
    const replies = held('threadMessages')
    const look = store.lookForThread('c', 'root')
    replies[0]!({ messages: [message('root', 'c', 1)], next: 'root' })
    await settled()
    expect(replies).toHaveLength(2)
    replies[1]!([])
    expect(await look).toBe('unsure')
    expect(store.messageById('root')).toBeNull()
  })

  test('a legacy reply from another conversation does not mean this thread is gone', async () => {
    delete state.postgres
    await store.reload()
    const replies = held('threadMessages')
    const look = store.lookForThread('c', 'root')
    replies[0]!([message('root', 'd', 1)])
    expect(await look).toBe('unsure')
    expect(asked('threadMessages')).toEqual([{ rootId: 'root' }])
  })

  test('an older opening withdraws the capability, even when the field is truthy', async () => {
    state.postgres = { historyPages: 'true', methods: ['olderMessages'] }
    await store.reload()
    await store.loadOlder('c')
    expect(asked('olderMessages')).toEqual([{ conversationId: 'c', before: 10 }])
  })
})

describe('older messages', () => {
  const page = { messages: [message('c0', 'c', 5)], since: 0 }

  test('that arrive after the conversation went, or after it went and came back, are dropped', async () => {
    const answers = held('olderMessages')
    for (const back of [false, true]) {
      const read = store.loadOlder('c')
      await settled()
      const answer = answers.at(-1)! // coming back asks for another
      await news({ type: 'conversation_removed', id: 'c' })
      if (back) await news({ type: 'conversation', conversation: channel('c') })
      answer(page)
      expect(await read).toBe(false)
      expect([texts(), store.wholeHistory.has('c')]).toEqual([['d1'], false])
      await news({ type: 'conversation', conversation: channel('c') })
    }
    expect(store.problem).toBeNull()
  })

  test('asked for before a new whole state came are dropped', async () => {
    const answers = held('olderMessages')
    const read = store.loadOlder('c')
    await settled()
    await store.reload()
    answers[0]!(page)
    expect([await read, texts(), store.wholeHistory.has('c')]).toEqual([false, ['c1', 'c2', 'd1'], false])
  })

  test('that could not come from a conversation that went are no problem to tell', async () => {
    const others = line.call
    let fail = (): void => {}
    line.call = (method, params) => (method === 'olderMessages' ? new Promise((_, no) => { fail = () => no(new Error('refused')) }) : others(method, params))
    const read = store.loadOlder('c')
    await settled()
    await news({ type: 'conversation_removed', id: 'c' })
    fail()
    expect([await read, store.problem]).toEqual([false, null])
    const other = store.loadOlder('d')
    await settled()
    fail()
    expect([await other, store.problem]).toEqual([false, 'Não consegui trazer as mensagens anteriores.'])
  })

  test('do not undo what changed while they were on their way', async () => {
    const answers = held('olderMessages')
    const read = store.loadOlder('c')
    await settled()
    await news({ type: 'message_changed', message: message('old1', 'c', 5, { text: 'better' }) })
    await news({ type: 'message_changed', message: message('old2', 'c', 6, { text: '', deletedAt: 9 }) })
    await news({ type: 'messages_removed', ids: ['old3'] })
    answers[0]!({ messages: [message('old1', 'c', 5), message('old2', 'c', 6), message('old3', 'c', 7), message('old4', 'c', 8)], since: 4 })
    expect(await read).toBe(true)
    expect(store.messageById('old1')?.text).toBe('better')
    expect(store.messageById('old2')?.deleted).toBe(true)
    expect(store.messageById('old3')).toBeNull()
    expect(store.messageById('old4')?.text).toBe('words of old4')
  })

  test("bring a thread's summary written while they were on their way, unless it was undone since", async () => {
    const summary = (text: string, at: number): Json => ({ text, until: 1, at })
    const answers = held('olderMessages')
    const read = store.loadOlder('c')
    await settled()
    await news({ type: 'thread_summary', conversationId: 'c', rootId: 'old1', summary: summary('new', 10) })
    await news({ type: 'message_changed', message: message('old2', 'c', 6, { text: 'better', threadSummary: summary('old', 9) }) })
    await news({ type: 'thread_summary', conversationId: 'c', rootId: 'old2', summary: summary('new', 10) })
    await news({ type: 'thread_summary', conversationId: 'c', rootId: 'old3', summary: summary('new', 10) })
    await news({ type: 'message_changed', message: message('old3', 'c', 7) })
    await news({ type: 'thread_summary', conversationId: 'c', rootId: 'old4', summary: summary('new', 10) })
    answers[0]!({
      messages: [message('old1', 'c', 5, { threadSummary: summary('old', 9) }), message('old2', 'c', 6), message('old3', 'c', 7), message('old4', 'c', 8, { threadSummary: summary('newest', 11) })],
      since: 4,
    })
    expect(await read).toBe(true)
    expect(['old1', 'old2', 'old3', 'old4'].map((id) => store.messageById(id)?.threadSummary)).toEqual(['new', 'new', null, 'newest'])
    expect(store.messageById('old2')?.text).toBe('better')
  })

  test('bring the words as they are now when they were asked for after the change', async () => {
    await news({ type: 'message_changed', message: message('old1', 'c', 5, { text: 'better' }) })
    line.call = () => ({ messages: [message('old1', 'c', 5, { text: 'best' })], since: 0 })
    await store.loadOlder('c')
    expect(store.messageById('old1')?.text).toBe('best')
  })
})

describe('older messages changed or deleted while there was no line', () => {
  const old = [message('o1', 'c', 5), message('o2', 'c', 6), message('o3', 'c', 7)]
  const back = async (): Promise<void> => {
    await line.hear({ kind: 'down' })
    calls = []
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
  }
  beforeEach(async () => {
    pages.c = { messages: old, since: 4 }
    await store.loadOlder('c')
    pages.c = { messages: [message('o1', 'c', 5, { text: 'better' }), message('o3', 'c', 7, { text: '', deletedAt: 9 })], since: 4 }
  })

  test('show as they are on the server once it is back, on the phone too', async () => {
    await back()
    expect(asked('olderMessages')).toEqual([{ conversationId: 'c', before: 8, through: 'o1' }])
    expect([store.messageById('o1')?.text, store.messageById('o2'), store.messageById('o3')?.deleted]).toEqual(['better', null, true])
    expect(texts()).toEqual(['c1', 'c2', 'd1', 'o1', 'o3'])
    store.pause()
    expect(offline()?.messages.find((m) => m.id === 'o1')?.text).toBe('better')
    expect(written()).not.toContain('words of o')
  })

  test('stay as they were while the server does not say, and are asked for again with the next whole state', async () => {
    const others = line.call
    line.call = (method, params) => { const answer = others(method, params); if (method === 'olderMessages') throw new Error('no answer'); return answer }
    await back()
    expect(asked('olderMessages')).toHaveLength(1)
    expect([texts(), store.problem]).toEqual([['c1', 'c2', 'd1', 'o1', 'o2', 'o3'], null])
    line.call = others
    await store.reload()
    await settled()
    expect(texts()).toEqual(['c1', 'c2', 'd1', 'o1', 'o3'])
  })

  test('of the conversation on screen come first, and one refused holds no other', async () => {
    pages.d = { messages: [message('p1', 'd', 5)], since: 4 }
    await store.loadOlder('d')
    pages.d = { messages: [message('p1', 'd', 5, { text: 'better' })], since: 4 }
    store.opened('d')
    await back()
    expect(asked('olderMessages').map((p) => p.conversationId)).toEqual(['d', 'c'])
    const others = line.call
    line.call = (method, params) => { if (method === 'olderMessages' && params.conversationId === 'd') throw new Error('refused'); return others(method, params) }
    pages.c = { messages: [message('o1', 'c', 5, { text: 'best' })], since: 4 }
    await back()
    expect([store.messageById('o1')?.text, store.messageById('p1')?.text]).toEqual(['best', 'better'])
  })

  // As the line falls the Link refuses what is on its way, says so only when it waits before the next one, and holds what
  // is asked meanwhile until that one is there. The Store may hear of the fall before the refusal, or after it.
  test.each(['before the refusal', 'after the refusal', 'not at all'])('stay when the line falls as they are read, with that heard %s, and the next whole state asks for them all', async (heard) => {
    pages.d = { messages: [message('p1', 'd', 5)], since: 4 }
    await store.loadOlder('d')
    pages.d = { messages: [message('p1', 'd', 5, { text: 'better' })], since: 4 }
    const here = texts()
    const others = line.call
    let fall = (): void => {}
    let open = (): void => {}
    const next = new Promise<void>((done) => { open = done })
    line.call = async (method, params) => {
      const answer = others(method, params)
      if (method !== 'olderMessages') return answer
      if (asked('olderMessages').length > 1) await next
      else await new Promise((_, refuse) => { fall = () => refuse(new Error('no line')) })
      return answer
    }
    const read = (): unknown[] => asked('olderMessages').map((p) => p.conversationId)
    await back()
    expect(read()).toEqual(['c'])

    if (heard === 'before the refusal') await line.hear({ kind: 'down' })
    fall()
    await settled()
    if (heard === 'after the refusal') await line.hear({ kind: 'down' })
    const before = heard === 'before the refusal' ? ['c'] : ['c', 'd']
    expect([read(), texts(), store.problem]).toEqual([before, here, null])
    store.pause()
    expect(offline()?.messages.map((m) => m.id).sort()).toEqual(here)

    await line.hear({ kind: 'hello', client: 'z' })
    open()
    await settled()
    expect(read()).toEqual([...before, 'c', 'd'])
    expect([texts(), store.messageById('o1')?.text, store.messageById('p1')?.text]).toEqual([['c1', 'c2', 'd1', 'o1', 'o3', 'p1'], 'better', 'better'])
    expect([store.phase, store.problem]).toEqual(['live', null])
  })

  test('are not read again when they are too many and open in no tab: they come when asked for, and the place is kept', async () => {
    const many = Array.from({ length: 1001 }, (_, i) => message(`m${i}`, 'c', 1 + i / 1001))
    pages.c = { messages: many, since: 0 }
    await store.loadOlder('c')
    expect(store.wholeHistory.has('c')).toBe(true)
    const place: Place = { at: 1, id: 'm0', next: 'm1', offset: -20 }
    store.places.keep(store.places.visit(placeName('c', null)), place)

    await back()
    expect([asked('olderMessages'), texts()]).toEqual([[], ['c1', 'c2', 'd1']])
    expect([store.wholeHistory.has('c'), store.places.of(placeName('c', null))]).toEqual([false, place])
    expect(await store.loadBackTo('c', 'm0')).toBe(true)
    expect(asked('olderMessages')).toEqual([{ conversationId: 'c', before: 10, through: 'm0' }])
    expect([texts().length, store.wholeHistory.has('c')]).toEqual([1004, true])
  })

  test('bring nothing of a conversation that went meanwhile, and a second whole state asks once for each', async () => {
    const answers = held('olderMessages')
    await back()
    await store.reload()
    await settled()
    expect(answers).toHaveLength(2)
    await news({ type: 'conversation_removed', id: 'c' })
    for (const bring of answers) bring(pages.c!)
    await settled()
    expect([texts(), answers.length]).toEqual([['d1'], 2])
  })
})

describe('threads here on their own when the line comes back', () => {
  let threads: Record<string, Json[]>
  const read = (): unknown[] => calls.filter(([method]) => method === 'olderMessages' || method === 'threadMessages').map(([, p]) => p.rootId ?? p.through)
  const down = async (): Promise<void> => { await line.hear({ kind: 'down' }) }
  const back = async (): Promise<void> => {
    await down()
    calls = []
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
  }
  beforeEach(async () => {
    const others = line.call
    threads = {
      t: [message('t', 'c', 1), message('t1', 'c', 2, { threadId: 't' })],
      u: [message('u', 'c', 3), message('u1', 'c', 4, { threadId: 'u' })],
    }
    line.call = (method, params) => (method === 'threadMessages' ? (calls.push([method, params]), threads[String(params.rootId)] ?? []) : others(method, params))
    pages.c = { messages: [message('o1', 'c', 8), message('o2', 'c', 9)], since: 8 }
    await store.loadOlder('c')
    for (const root of ['t', 'u']) await store.lookForThread('c', root)
  })

  test('are read each by itself, after the pages, one at a time, and on the phone too', async () => {
    threads.t = [message('t', 'c', 1, { text: 'better' })]
    threads.u = []
    const answers = held('threadMessages')
    await back()
    expect([read(), answers.length]).toEqual([['o1', 't'], 1])
    answers[0]!(threads.t as unknown as Json)
    await settled()
    expect([read(), answers.length]).toEqual([['o1', 't', 'u'], 2])
    answers[1]!([] as unknown as Json)
    await settled()
    expect([texts(), store.messageById('t')?.text, store.problem]).toEqual([['c1', 'c2', 'd1', 'o1', 'o2', 't'], 'better', null])
    expect(store.threadStanding('c', 'u')).toBe('gone')
    store.pause()
    expect(offline()?.messages.map((m) => m.id).sort()).toEqual(texts())
    // Read once, they are as the server has them until the next whole state.
    await line.hear({ kind: 'hello', client: 'z' })
    await settled()
    expect(read()).toEqual(['o1', 't', 'u', 'o1', 't'])
  })

  test('lose nothing by a refusal, which holds no other part', async () => {
    const others = line.call
    const here = texts()
    for (const refused of ['o1', 't']) {
      line.call = (method, params) => {
        const answer = others(method, params)
        if ([params?.through, params?.rootId].includes(refused)) throw new Error('refused')
        return answer
      }
      await back()
      expect([refused, read(), texts(), store.problem]).toEqual([refused, ['o1', 't', 'u'], here, null])
    }
    line.call = others
    await back()
    expect([read(), texts()]).toEqual([['o1', 't', 'u'], here])
  })

  test('stay when the line goes again, which asks for no more of them, and the next one asks for all', async () => {
    const here = texts()
    const others = line.call
    line.call = async (method, params) => {
      const answer = others(method, params)
      if (method !== 'threadMessages') return answer
      await down()
      throw new Error('no line')
    }
    await back()
    expect([read(), texts(), store.phase]).toEqual([['o1', 't'], here, 'offline'])
    line.call = others
    await back()
    expect([read(), texts()]).toEqual([['o1', 't', 'u'], here])
  })

  test('are not asked for when they went with their conversation meanwhile', async () => {
    const answers = held('threadMessages')
    await back()
    await news({ type: 'conversation_removed', id: 'c' })
    answers[0]!(threads.t as unknown as Json)
    await settled()
    expect([read(), texts()]).toEqual([['o1', 't'], ['d1']])
  })

  test('are asked for once with a reply that waited for the same one', async () => {
    await down()
    store.enqueue('c', 't', 'late', { docs: [], images: [] }, null)
    await back()
    expect(read().sort()).toEqual(['o1', 't', 'u'])
    expect(asked('sendMessage').map((p) => p.threadId)).toEqual(['t'])
  })
})

describe('a whole state from before', () => {
  test('does not undo what changed while it was on its way', async () => {
    const answers = held('snapshot')
    void store.reload()
    await settled()
    await news({ type: 'message_changed', message: message('c1', 'c', 11, { text: 'better' }) })
    await news({ type: 'messages_removed', ids: ['c2'] })
    answers[0]!(state)
    await settled()
    expect([store.messageById('c1')?.text, texts()]).toEqual(['better', ['c1', 'd1']])
  })
})

describe('the wiki’s model that wasn’t saved, with its screen left behind', () => {
  const unsaved = { text: 'What I wrote', over: 'As it was', why: 'It is too long.', told: 'Not saved. Open it again.' }
  const signsOut = () => line.hear({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })

  test('is said wherever the person is, until its screen opens and says it', async () => {
    let drawn = 0
    store.subscribe(() => { drawn++ })
    store.keepWikiModel(store.modelSaves.send(unsaved.text), unsaved)
    await settled()
    expect([store.problem, drawn > 0]).toEqual([unsaved.told, true])
    expect(store.openWikiModel('As it was')).toMatchObject({ text: 'What I wrote', why: unsaved.why })
    expect(store.problem).toBeNull()
  })

  test('is not said when another save went out since, and its screen takes no other banner away', () => {
    const first = store.modelSaves.send(unsaved.text)
    store.keepWikiModel(store.modelSaves.send(unsaved.text), unsaved)
    store.problem = 'Something else'
    store.keepWikiModel(first, { ...unsaved, told: 'The one before' })
    store.openWikiModel('As it was')
    expect(store.problem).toBe('Something else')
  })

  test('goes when this person signs out, and what is still on its way comes to nobody', async () => {
    store.keepWikiModel(store.modelSaves.send(unsaved.text), unsaved)
    await signsOut()
    expect(store.modelSaves.unsaved).toBeNull()
    const late = store.modelSaves.send(unsaved.text)
    store.problem = null
    store.phase = 'live'
    await signsOut()
    store.keepWikiModel(late, unsaved)
    expect([store.problem, store.modelSaves.unsaved]).toEqual([null, null])
  })
})

describe('without managing agents any more', () => {
  const access = (manage: boolean): Json => ({ type: 'agent_access', access: { service: 'available', manage } })

  beforeEach(async () => {
    state = {
      ...state,
      agents: [{ id: 'a', name: 'Ana', instructions: 'Be brief', ai: { provider: 'x' } }, { id: 't', name: 'Teo', instructions: 'Secret plan', testing: true }],
      conversations: [channel('c'), { id: 'dt', kind: 'dm', name: 't', owner: 'me' }, { id: 'da', kind: 'dm', name: 'a', owner: 'me' }],
      since: {},
      messages: [message('c1', 'c', 11), message('t1', 'dt', 12), message('a1', 'da', 13)],
      artifacts: [file('f1', 'dt', 't1')],
    }
    await store.reload()
  })

  test('agents in test go with their direct conversations, and the others lose their instructions', async () => {
    store.keepDraft('for Teo', 'dt', null)
    await news(access(false))
    expect(store.agents.map((a) => [a.id, a.raw.instructions, 'ai' in a.raw])).toEqual([['a', '', false]])
    expect(store.conversations.map((c) => c.id)).toEqual(['c', 'da'])
    expect([texts(), store.artifacts]).toEqual([['a1', 'c1'], []])
    expect(offline()?.agents.map((a) => a.id)).toEqual(['a'])
    expect(offline()?.conversations.map((c) => c.id)).toEqual(['c', 'da'])
    expect(written()).not.toMatch(/Teo|words of t1/)
  })

  test('the changes proposed to the wiki go at once from who may no longer decide them, and never to the phone’s copy', async () => {
    const wiki = { total: 3, newest: [{ id: 'w1', at: 1, pages: ['Salaries'], source: 'Payroll' }] }
    state = { ...state, inbox: { approvals: [], questions: [], wiki } }
    await store.reload()
    expect([store.waitingCount, store.needs.map((n) => n.kind)]).toEqual([3, ['wiki']])
    const answers = held('inbox')
    await news(access(false))
    expect([store.waitingCount, store.needs]).toEqual([0, []])
    answers[0]!({ approvals: [], questions: [] })
    await settled()
    expect(store.waitingCount).toBe(0)
    expect(written()).not.toMatch(/Salaries|Payroll/)
  })

  test('what an agent in test asked goes at once, with what it counted, even while the server is still to say', async () => {
    const asks = (id: string, agentId: string, conversationId: string): Json => ({ id, agentId, conversationId, messageId: null, text: `question ${id}`, options: [], context: null, status: 'open', createdAt: 1 })
    state = { ...state, inbox: { approvals: [], questions: [asks('q1', 't', 'dt'), asks('q2', 'a', 'da')] } }
    await store.reload()
    await news({ type: 'conversation', conversation: { id: 'dt', kind: 'dm', name: 't', owner: 'me', unread: 3 } })
    expect([store.waitingCount, store.conversation('dt')?.unread]).toEqual([2, 3])
    const answers = held('inbox')
    await news(access(false))
    expect([store.waitingCount, store.conversation('dt')]).toEqual([0, null])
    answers[0]!({ approvals: [], questions: [asks('q2', 'a', 'da')] })
    await settled()
    expect(store.asked.map((q) => q.id)).toEqual(['q2'])
    expect(written()).not.toMatch(/Teo|words of t1|question q1/)
  })

  test('nothing goes while the permission is there', async () => {
    await news(access(true))
    expect(store.agents.map((a) => [a.id, a.raw.instructions])).toEqual([['a', 'Be brief'], ['t', 'Secret plan']])
    expect(texts()).toEqual(['a1', 'c1', 't1'])
  })

  test('a whole state from before does not bring them back', async () => {
    const answers = held('snapshot')
    void store.reload()
    await settled()
    await news(access(false))
    answers[0]!(state)
    await settled()
    expect([store.managesAgents, store.agents.map((a) => [a.id, a.raw.instructions]), texts()]).toEqual([false, [['a', '']], ['a1', 'c1']])
    expect(written()).not.toMatch(/Teo|words of t1/)
  })
})

describe('the inbox, with a channel that comes', () => {
  test('is read again when it is back or new, and not for one that was already here', async () => {
    const reads = async (conversation: Json): Promise<number> => {
      calls = []
      await news({ type: 'conversation', conversation })
      await settled()
      return asked('inbox').length
    }
    expect(await reads(channel('c', { unread: 2 }))).toBe(0)
    expect(await reads(channel('c', { archived: true }))).toBe(0)
    expect(await reads(channel('c'))).toBe(1)
    await news({ type: 'conversation_removed', id: 'c' })
    await settled()
    expect(await reads(channel('c'))).toBe(1)
    expect(await reads(channel('n'))).toBe(1)
    expect(await reads({ id: 'dm', kind: 'dm', name: 'a', owner: 'me' })).toBe(0)
  })
})

describe('what an agent proposed in a conversation this person lost', () => {
  const proposing = (id: string, conversationId: string, status = 'pending'): Json => ({
    id: `r${id}`, agentId: 'a', conversationId, requestId: 'm', status: 'done',
    proposal: { id, tool: 'remember', status, state: status, text: `words of ${id}`, createdAt: 1, expiresAt: 9 },
  })
  let replies: Record<string, Json[]>
  let decide: () => unknown
  const waits = (): (string | undefined)[] => store.proposals().map((r) => r.proposal?.id)
  const ended = (): (string | undefined)[] => [store.endedProposal('c', null), ...store.endedProposals()].flatMap((r) => (r === null ? [] : [r.proposal?.id]))
  const read = async (): Promise<void> => {
    store.opened('c')
    store.opened('d')
    await settled()
  }
  const lost = { type: 'conversation_removed', id: 'c' }

  beforeEach(async () => {
    replies = { c: [proposing('p1', 'c')], d: [proposing('p2', 'd')] }
    decide = () => null
    const postgres = state.postgres as { methods: string[] }
    state = { ...state, postgres: { ...postgres, methods: [...postgres.methods, 'decideApproval'] } }
    const others = line.call
    line.call = (method, params) => {
      const answer = others(method, params)
      return method === 'agentReplies' ? (replies[String(params.conversationId)] ?? []) : method === 'decideApproval' ? decide() : answer
    }
    await store.reload()
    await read()
    for (const id of ['p1', 'p2']) {
      store.writeOver(id, { text: 'Mine' })
      store.typeOver(id, { text: 'Half a' })
    }
    expect(waits().sort()).toEqual(['p1', 'p2'])
  })

  const onlyTheOther = (): void => {
    expect(waits()).toEqual(['p2'])
    expect([store.wordsOver('p1'), store.wordsTyped('p1')]).toEqual([null, null])
    expect([store.wordsOver('p2'), store.wordsTyped('p2')]).toEqual([{ text: 'Mine' }, { text: 'Half a' }])
  }

  test('goes with it, and so does what was being written over it', async () => {
    await news(lost)
    onlyTheOther()
  })

  test('goes too when it went while there was no line', async () => {
    state = { ...state, conversations: [channel('d')], messages: [], since: { d: 10 } }
    delete replies.c
    await store.reload()
    await settled()
    onlyTheOther()
  })

  test('is not brought back by a read from before, nor asked for again', async () => {
    const others = line.call
    const bring = held('agentReplies')
    await news({ type: 'agent_access', access: { service: 'available', manage: true } })
    await news(lost)
    bring[0]!([proposing('p1', 'c')])
    bring[1]!(replies.d!)
    await settled()
    onlyTheOther()
    line.call = others
    calls = []
    await news({ type: 'agent_replies', conversationId: 'c', replies: [proposing('p1', 'c')] })
    await news({ type: 'agent_access', access: { service: 'available', manage: true } })
    await settled()
    onlyTheOther()
    expect(asked('agentReplies')).toEqual([{ conversationId: 'd' }])
  })

  test('no longer says how it ended, not even once the conversation is back', async () => {
    replies.c = [proposing('p1', 'c', 'done')]
    await news({ type: 'agent_replies', conversationId: 'c', replies: replies.c })
    expect(ended()).toEqual(['p1', 'p1'])
    await news(lost)
    expect(ended()).toEqual([])
    await news({ type: 'conversation', conversation: channel('c') })
    await settled()
    expect(store.endedProposal('c', null)).toBeNull()
    expect(store.wordsOver('p1')).toBeNull()
  })

  test.each([['took', () => null], ['refused', () => { throw new Error('gone') }]])('says nothing of a decision that was on its way and the server %s', async (_, answer) => {
    let bring = (): void => {}
    decide = () => new Promise((done, fail) => { bring = () => { try { done(answer()) } catch (e) { fail(e) } } })
    const going = store.decideProposal(store.proposals().find((r) => r.proposal?.id === 'p1')!, true)
    await settled()
    await news(lost)
    bring()
    expect(await going).toBeNull()
    onlyTheOther()
  })
})

describe('an agent deleted for good', () => {
  test('is not brought back by news of it that comes late', async () => {
    await news({ type: 'agent', agent: { id: 'a', name: 'Ana', archived: true, deleted: true } })
    await news({ type: 'agent', agent: { id: 'a', name: 'Ana Maria' } })
    expect(store.agents.map((a) => [a.name, a.deleted])).toEqual([['Ana', true]])
    expect(store.team).toEqual([])
  })

  test('comes as an older server sends it, which keeps no such order', async () => {
    const { postgres: _, ...older } = state
    state = older
    await store.reload()
    await news({ type: 'agent', agent: { id: 'a', name: 'Ana', archived: true, deleted: true } })
    await news({ type: 'agent', agent: { id: 'a', name: 'Ana Maria' } })
    expect(store.agents.map((a) => a.name)).toEqual(['Ana Maria'])
  })
})

describe("a thread's summary from before people came in", () => {
  const summary = { text: 'Said before', until: 1, at: 9 }
  const said = (id: string): string | null | undefined => store.messageById(id)?.threadSummary

  test('does not show in a channel, whatever brings it, and does in a direct conversation', async () => {
    const dm = { id: 'dm', kind: 'dm', name: 'a', owner: 'me' }
    state = {
      ...state, conversations: [channel('c'), dm], since: { c: 5, dm: 5 },
      messages: [message('early', 'c', 6, { threadSummary: summary }), message('later', 'c', 30, { threadSummary: summary }), message('ours', 'dm', 6, { threadSummary: summary })],
      postgres: { ...(state.postgres as Fields), summaryFloor: 20 },
    }
    await store.reload()
    expect([said('early'), said('later'), said('ours')]).toEqual([null, 'Said before', 'Said before'])
    expect([store.hidesSummary('early'), store.hidesSummary('later'), store.hidesSummary('ours')]).toEqual([true, false, false])
    await news({ type: 'thread_summary', conversationId: 'c', rootId: 'early', summary: { text: 'Again', until: 1, at: 10 } })
    await news({ type: 'message_changed', message: message('early', 'c', 6, { threadSummary: summary }) })
    line.call = () => ({ messages: [message('older', 'c', 4, { threadSummary: summary })], since: 0 })
    await store.loadOlder('c')
    expect([said('early'), said('older')]).toEqual([null, null])
  })

  test('goes when the first person is invited', async () => {
    await news({ type: 'message', message: message('early', 'c', 6, { threadSummary: summary }) })
    await news({ type: 'invites' })
    expect(said('early')).toBe('Said before')
    await news({ type: 'invites', summaryFloor: 20 })
    expect(said('early')).toBeNull()
  })
})

// The rules are the core's (ReadingPlaces.test.ts, ReturnPlace.test.ts). Here, that this phone asks them, and when.
describe('where this person stopped reading', () => {
  const chat = placeName('c', null)
  const thread = placeName('c', 'c1')
  const other = placeName('d', null)
  const at = (id: string): Place => ({ at: 11, id, next: 'later', offset: -20 })
  const leave = (name: string, id: string): void => store.places.keep(store.places.visit(name), at(id))
  const file = (server: string): string | undefined => [...disk].find(([path]) => path.endsWith(`/${server}/places.json`))?.[1]
  const again = async (server = phone): Promise<void> => {
    store.close()
    store = new Store(server, 'test')
    store.start()
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
  }

  beforeEach(() => {
    leave(chat, 'c1')
    leave(thread, 'c2')
    leave(other, 'd1')
  })

  test('is there after the app closes, also before the server answers, and has nothing of what was said', async () => {
    store.close()
    store = new Store(phone, 'test')
    expect(store.places.of(chat)).toEqual(at('c1'))
    store.start()
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
    expect([store.places.of(thread), store.places.of(other)]).toEqual([at('c2'), at('d1')])
    expect(file('s')).not.toContain('words of')
  })

  test('a delayed disk check restores the copy before filtering and sending on reconnect', async () => {
    store.close()
    const saved = new Offline('s')
    saved.saveChatPins(new Set(['c']))
    saved.saveFavorites([['c', 'c1']])
    saved.saveMuted(['c'])
    saved.enqueue('c', null, 'ready', media)
    saved.enqueue('gone', null, 'removed', media)
    saved.enqueue('c', null, 'interrupted', media)
    saved.setState(saved.pending[2], { state: 'sending' })
    const locked = vi.spyOn(phoneParts.File.prototype, 'info').mockImplementation(() => { throw new Error('locked') })
    try {
      store = new Store(phone, 'test')
      store.start()
      await line.hear({ kind: 'hello', client: 'locked' })
      expect(store.offline.pending).toHaveLength(0)
      expect(asked('sendMessage')).toHaveLength(0)
      leave(other, 'newer')
      store.places.keep(store.places.visit(thread), null)
    } finally {
      locked.mockRestore()
    }
    await store.reload()
    await settled()
    expect(asked('sendMessage').map(p => p.text)).toEqual(['ready'])
    expect(store.offline.pending.map(p => [p.text, p.state])).toEqual([['interrupted', 'failed']])
    expect(store.chatPins.has('c')).toBe(true)
    expect(store.isFavorite('c', 'c1')).toBe(true)
    expect(store.muted).toEqual(['c'])
    expect(store.places.of(chat)).toEqual(at('c1'))
    expect(store.places.of(other)).toEqual(at('newer'))
    expect(store.places.of(thread)).toBeNull()
    store.toggleChatPin('d')
    await store.reload()
    expect(new Offline('s').chatPins()).toEqual(new Set(['c', 'd']))
    expect(asked('sendMessage')).toHaveLength(1)
  })

  test.each(['event', 'snapshot'])('a send unreadable during a loss by %s cannot go automatically on rejoining', async (source) => {
    store.close()
    const saved = new Offline('s')
    saved.enqueue('c', null, 'lost', media)
    const read = phoneParts.File.prototype.textSync
    const locked = vi.spyOn(phoneParts.File.prototype, 'textSync').mockImplementation(function (this: phoneParts.File) {
      if (this.name.startsWith('send-')) throw new Error('locked')
      return read.call(this)
    })
    try {
      if (source === 'snapshot') state.conversations = [channel('d')]
      await again()
      if (source === 'event') await news({ type: 'conversation_removed', id: 'c' })
    } finally {
      locked.mockRestore()
    }
    state.conversations = [channel('c'), channel('d')]
    await again()
    expect(asked('sendMessage')).toHaveLength(0)
    expect(store.offline.pending.map(item => item.state)).toEqual(['failed'])
    store.removePending(store.offline.pending[0])
    expect(new Offline('s').pending).toHaveLength(0)
  })

  test.each(['event', 'snapshot'])('a loss reported by %s while locked rules out an old send even after rejoining', async (source) => {
    store.close()
    const saved = new Offline('s')
    saved.enqueue('c', null, 'lost', media)
    saved.saveDraft('c', null, media)
    const locked = vi.spyOn(phoneParts.File.prototype, 'info').mockImplementation(() => { throw new Error('locked') })
    try {
      store = new Store(phone, 'test')
      store.start()
      if (source === 'snapshot') state.conversations = [channel('d')]
      await line.hear({ kind: 'hello', client: 'locked' })
      if (source === 'event') {
        await news({ type: 'conversation_removed', id: 'c' })
        await news({ type: 'conversation', conversation: channel('c') })
      }
    } finally {
      locked.mockRestore()
    }
    state.conversations = [channel('c'), channel('d')]
    await store.reload()
    await settled()
    expect(store.conversation('c')).not.toBeNull()
    expect(asked('sendMessage')).toHaveLength(0)
    expect(new Offline('s').conversations().has('c')).toBe(false)
    expect(store.places.of(chat)).toBeNull()
  })

  test('a first reading position kept while locked survives reopening after recovery', async () => {
    store.close()
    new Offline('s').savePlaces(null)
    const locked = vi.spyOn(phoneParts.File.prototype, 'info').mockImplementation(() => { throw new Error('locked') })
    try {
      store = new Store(phone, 'test')
      store.start()
      await line.hear({ kind: 'hello', client: 'locked' })
      leave(chat, 'first')
    } finally {
      locked.mockRestore()
    }
    await store.reload()
    await again()
    expect(store.places.of(chat)).toEqual(at('first'))
  })

  test('an ignored sign-out never writes over the new visit’s reading positions', async () => {
    const confirm = lateSignOut
    await again()
    leave(chat, 'c2')
    confirm?.()
    await again()
    expect(store.places.of(chat)).toEqual(at('c2'))
  })

  test('a late sign-out allows new reading positions only after access returns', async () => {
    const confirm = lateSignOut
    store.close()
    store = new Store(phone, 'test')
    store.start()
    const old = store.places.visit(chat)
    expect(store.places.of(chat)).toEqual(at('c1'))
    confirm?.()
    expect(store.places.of(chat)).toBeNull()
    leave(chat, 'c1')
    expect(file('s')).toBeUndefined()
    await line.hear({ kind: 'hello', client: 'again' })
    store.places.keep(old, at('c1'))
    expect(file('s')).toBeUndefined()
    leave(chat, 'c2')
    await again()
    expect(store.places.of(chat)).toEqual(at('c2'))
    expect(store.places.of(other)).toBeNull()
  })

  test('goes from the phone when it is signed out, and nothing is written after', async () => {
    const still = store.places.visit(chat)
    store.phase = 'signedOut'
    expect([written().includes('chat/'), store.places.of(chat)]).toEqual([false, null])
    store.places.keep(still, at('c1'))
    leave(other, 'd1')
    await settled()
    expect(file('s')).toBeUndefined()
    await again()
    expect([store.places.of(chat), store.places.of(other)]).toEqual([null, null])
  })

  test('is not put back by a list left open on a server that was removed from the phone', () => {
    const still = store.places.visit(chat)
    eraseOffline('s')
    store.places.keep(still, at('c1'))
    store.places.forget('d')
    expect(file('s')).toBeUndefined()
  })

  test('does not come back with the messages that were on their way when the phone was signed out', async () => {
    const answers = held('olderMessages')
    const read = store.loadBackTo('c', 'c0')
    await settled()
    store.phase = 'signedOut'
    answers[0]!({ messages: [message('c0', 'c', 5)], since: 0 })
    expect([await read, texts(), file('s'), store.problem]).toEqual([false, [], undefined, null])
  })

  test('is nothing to another person on the same phone, who leaves none of it there', async () => {
    state = { ...state, you: 'p' }
    await again()
    expect([store.places.of(chat), store.places.of(other)]).toEqual([null, null])
    expect(file('s')).toBeUndefined()
    leave(chat, 'c2')
    state = { ...state, you: 'me' }
    await again()
    expect(store.places.of(chat)).toBeNull()
  })

  test('is apart for each server, and one that goes takes only its own', async () => {
    const elsewhere = { ...phone, id: 't' } as Server
    await again(elsewhere)
    expect(store.places.of(chat)).toBeNull()
    leave(chat, 'c2')
    store.phase = 'signedOut'
    expect([file('t'), file('s')]).toEqual([undefined, expect.stringContaining('chat/c')])
    await again()
    expect(store.places.of(chat)).toEqual(at('c1'))
  })

  test('goes with the conversation, and only that one', async () => {
    const still = store.places.visit(chat)
    await news({ type: 'conversation_removed', id: 'c' })
    store.places.keep(still, at('c1'))
    expect([store.places.of(chat), store.places.of(thread), store.places.of(other)]).toEqual([null, null, at('d1')])
    expect(file('s')).not.toContain('/c')
  })

  test('goes with a conversation lost while the app was closed', async () => {
    state = { ...state, conversations: [channel('d')], messages: [message('d1', 'd', 13)], artifacts: [] }
    await again()
    expect(file('s')).not.toContain('/c')
    expect(store.places.of(other)).toEqual(at('d1'))
  })

  test('leaves no old copy when the new one cannot be written', async () => {
    const write = vi.spyOn(Offline.prototype as unknown as { write(name: string): void }, 'write').mockImplementation(() => { throw new Error('disk full') })
    store.places.forget('c')
    write.mockRestore()
    expect(file('s')).toBeUndefined()
  })

  test('gives way to a notice, which tells the list on screen', () => {
    store.openForNotice('c', 'c1')
    expect([store.places.of(chat), store.places.of(thread), store.places.of(other)]).toEqual([null, null, at('d1')])
    const first = store.latest
    expect(first).toEqual({ name: thread })
    // The same notice twice is asked for twice.
    store.openForNotice('c', 'c1')
    expect(store.latest).not.toBe(first)
  })
})

describe('the messages back to the one where the person stopped', () => {
  const page = { messages: [message('c0', 'c', 5)], since: 4 }

  test('are asked for by its id, and an answer without it is an answer', async () => {
    pages.c = page
    expect(await store.loadBackTo('c', 'gone')).toBe(true)
    expect(asked('olderMessages')).toEqual([{ conversationId: 'c', before: 10, through: 'gone' }])
    pages.c = { messages: [], since: 0 }
    expect(await store.loadBackTo('c', 'gone')).toBe(true)
    // There is nothing further back to ask for.
    calls = []
    expect([await store.loadBackTo('c', 'gone'), asked('olderMessages')]).toEqual([true, []])
  })

  test('that do not come say nothing of whether it is there', async () => {
    const others = line.call
    for (const failure of [new Error('the line fell'), new Error('server failed')]) {
      line.call = (method, params) => (method === 'olderMessages' ? Promise.reject(failure) : others(method, params))
      expect(await store.loadBackTo('c', 'c0')).toBe(false)
    }
    line.call = (method, params) => (method === 'olderMessages' ? { messages: 'no' } : others(method, params))
    expect(await store.loadBackTo('c', 'c0')).toBe(false)
  })

  test('are asked for again when a new whole state came meanwhile, and not for ever', async () => {
    const answers = held('olderMessages')
    const never = store.loadBackTo('d', 'd0')
    for (let i = 0; i < 3; i++) {
      await settled()
      await store.reload()
      answers[i]!(page)
    }
    expect([await never, answers.length]).toEqual([false, 3])
    const read = store.loadBackTo('c', 'c0')
    await settled()
    await store.reload()
    answers[3]!(page)
    await settled()
    answers[4]!(page)
    expect([await read, store.messageById('c0')?.id]).toEqual([true, 'c0'])
  })
})

describe('a reply in a thread whose first message went', () => {
  const none = { images: [], docs: [] }
  const reply = () => store.offline.pending.map((p) => [p.text, p.state])
  const GONE = 'A thread não está mais aqui, e a resposta não foi enviada.'
  let thread: () => unknown
  beforeEach(() => {
    thread = () => []
    const others = line.call
    line.call = (method, params) => (method === 'threadMessages' ? (calls.push([method, params]), thread()) : others(method, params))
  })
  const away = async (): Promise<void> => {
    await line.hear({ kind: 'down' })
    store.enqueue('c', 'c1', 'late reply', none)
  }
  const back = async (): Promise<void> => {
    calls = []
    await line.hear({ kind: 'hello', client: 'y' })
    await settled()
  }

  test('goes at once with the message here', async () => {
    store.enqueue('c', 'c1', 'reply', none)
    await settled()
    expect([asked('threadMessages'), asked('sendMessage').map((p) => p.threadId)]).toEqual([[], ['c1']])
  })

  test('never reaches the server, and stays with the person', async () => {
    await news({ type: 'messages_removed', conversationId: 'c', ids: ['c1', 'c2'] })
    store.enqueue('c', 'c1', 'reply', none)
    await settled()
    expect(asked('sendMessage')).toEqual([])
    expect([reply(), store.problem]).toEqual([[['reply', 'failed']], GONE])
  })

  test('waited with no line while it was deleted: stays too', async () => {
    await away()
    state.messages = [message('d1', 'd', 13)]
    await back()
    expect([asked('threadMessages'), asked('sendMessage')]).toEqual([[{ rootId: 'c1' }], []])
    expect([reply(), store.problem]).toEqual([[['late reply', 'failed']], GONE])
  })

  test('goes when the server still has it', async () => {
    await away()
    state.messages = [message('d1', 'd', 13)]
    thread = () => [message('c1', 'c', 1)]
    await back()
    expect(asked('sendMessage').map((p) => p.threadId)).toEqual(['c1'])
    expect(reply()).toEqual([])
  })

  test('stays when nobody can say, and goes once the server does', async () => {
    await away()
    state.messages = [message('d1', 'd', 13)]
    thread = () => { throw new Error('no answer') }
    await back()
    expect([asked('sendMessage'), reply(), store.problem]).toEqual([[], [['late reply', 'failed']], 'Não consegui enviar a mensagem.'])
    thread = () => [message('c1', 'c', 1)]
    store.retryPending(store.offline.pending[0]!)
    await settled()
    expect([asked('sendMessage').length, reply()]).toEqual([1, []])
  })

  // The whole state doesn't go back to it, and the pages from before that state can't be read again.
  const older = (): void => {
    state.since = { c: 20, d: 10 }
    state.messages = [message('c9', 'c', 21), message('d1', 'd', 13)]
    const others = line.call
    line.call = (method, params) => {
      if (method === 'olderMessages') throw new Error('no answer')
      return others(method, params)
    }
  }

  test('stays when its first message is from an older page and the server fails, and goes once it answers', async () => {
    await away()
    older()
    thread = () => { throw new Error('no answer') }
    await back()
    expect([asked('threadMessages'), asked('sendMessage')]).toEqual([[{ rootId: 'c1' }], []])
    expect([reply(), store.problem]).toEqual([[['late reply', 'failed']], 'Não consegui enviar a mensagem.'])
    expect(store.threadStanding('c', 'c1')).toBe('here') // the screen still shows the thread
    thread = () => [message('c1', 'c', 1)]
    store.retryPending(store.offline.pending[0]!)
    await settled()
    expect([asked('sendMessage').map((p) => p.threadId), reply()]).toEqual([['c1'], []])
  })

  test('stays when each answer about such a message comes after another whole state', async () => {
    await away()
    older()
    thread = async () => { await store.reload(); return [message('c1', 'c', 1)] }
    await back()
    expect([asked('threadMessages').length, asked('sendMessage')]).toEqual([3, []])
    expect([store.messageById('c1')?.id, reply()]).toEqual(['c1', [['late reply', 'failed']]])
  })

  test('goes when the server answers about such a message', async () => {
    await away()
    older()
    thread = () => [message('c1', 'c', 1)]
    await back()
    expect([asked('threadMessages').length, asked('sendMessage').map((p) => p.threadId), reply()]).toEqual([1, ['c1'], []])
  })

  test('waits when the line goes as it is asked', async () => {
    await away()
    state.messages = [message('d1', 'd', 13)]
    let lose: (e: Error) => void = () => {}
    thread = () => new Promise((_, fail) => { lose = fail })
    await back()
    await line.hear({ kind: 'down' })
    lose(new Error('no line'))
    await settled()
    expect([asked('sendMessage'), reply()]).toEqual([[], [['late reply', 'queued']]])
  })

  test('is not sent once thrown away as the server is asked', async () => {
    await away()
    state.messages = [message('d1', 'd', 13)]
    const bring = held('threadMessages')
    await back()
    store.removePending(store.offline.pending[0]!)
    bring[0]!([message('c1', 'c', 1)])
    await settled()
    expect([asked('sendMessage'), reply()]).toEqual([[], []])
  })
})

test.each<[string, string, () => Promise<unknown>]>([
  ['a note for the wiki', 'wikiAddNote', () => store.addWikiNote('Closed on Mondays', '')],
  ['a message kept in the wiki', 'wikiKeepMessage', () => store.keepInWiki(Message.decode(message('c1', 'c', 1)))],
  ['a memory', 'addMemory', () => store.addMemory('Closed on Mondays')],
])('%s whose answer was lost goes again with its id, which leaves with the person', async (_, method, ask) => {
  const others = line.call
  line.call = (name, params) => {
    const answer = others(name, params)
    if (name === method) throw new Error('no answer')
    return answer
  }
  const send = () => expect(ask()).rejects.toThrow()
  await send()
  await send()
  store.phase = 'signedOut'
  await send()
  const [first, second, third] = asked(method).map(({ clientId }) => clientId)
  expect([typeof first, second === first, third === first]).toEqual(['string', true, false])
})
