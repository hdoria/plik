import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Http, type HttpRequest, type HttpResponse, type HttpStream, type HttpStreamRequest } from '../../core/Http'
import { type JSON as Json, at, encodeJSON, obj, parseJSON, plain } from '../../core/Models'
import { Network } from '../Network'
import type { Server } from '../Servers'
import { Store } from '../Store'
import { disk, storage } from './phone'

/** Coming back to the app with no connection, and the network coming back to it, on the app's own Store and Link. Only the server and the phone are invented. */
vi.mock('@react-native-async-storage/async-storage', () => import('./phone'))
vi.mock('expo-crypto', () => import('./phone'))
vi.mock('expo-file-system', () => import('./phone'))
vi.mock('expo-linking', () => ({}))
vi.mock('expo-notifications', () => import('./phone'))
vi.mock('react-native', () => import('./phone'))
vi.mock('../../ui/L10n', () => ({ t: (x: string) => x }))

const seconds = (): number => Date.now() / 1000

/** A server on the test's clock. */
class Reached implements Http {
  /** `refuses`: each try fails at once. `swallows`: none is answered. */
  now: 'refuses' | 'swallows' | 'signedOut' | 'there' = 'there'
  /** When each line was asked for, in seconds. */
  readonly tries: number[] = []
  /** How many lines are open at this moment, answered or not, and the most there were. */
  open = 0
  most = 0
  /** Whether what is asked on this line is never answered. */
  deaf: (line: string) => boolean = () => false
  asked: { readonly line: string; readonly method: string; readonly params: Json }[] = []
  private down: { say: (text: string) => void; fall: () => void } | null = null

  async stream(asked: HttpStreamRequest): Promise<HttpStream> {
    this.tries.push(seconds())
    const name = `c${this.tries.length}`
    if (this.now === 'refuses') throw new Error('refused')
    this.open += 1
    this.most = Math.max(this.most, this.open)
    const over = new Promise<never>((_, reject) => {
      asked.signal?.addEventListener('abort', () => reject(new Error('given up')))
    })
    over.catch(() => { this.open -= 1 })
    if (this.now === 'swallows') return over
    const said: string[] = [`event: hello\ndata: ${name}\n\n`]
    let next: ((text: string) => void) | null = null
    let fell: (e: Error) => void = () => {}
    const fall = new Promise<never>((_, reject) => { fell = reject })
    fall.catch(() => { this.open -= 1 })
    this.down = {
      say: (text) => {
        if (next === null) said.push(text)
        else next(text)
        next = null
      },
      fall: () => fell(new Error('the line fell')),
    }
    return {
      status: this.now === 'signedOut' ? 401 : 200,
      read: () => {
        const first = said.shift()
        return Promise.race([over, fall, first !== undefined ? Promise.resolve(first) : new Promise<string>((done) => { next = done })])
      },
      close: () => {},
    }
  }

  async request(asked: HttpRequest): Promise<HttpResponse> {
    const line = asked.url.split('c=')[1] ?? ''
    const body = parseJSON(String(asked.body))
    const method = asked.url.includes('/rpc') ? (plain(at(obj(body), 'method')) ?? '') : 'viewing'
    if (this.now !== 'there') throw new Error('no way there')
    this.asked.push({ line, method, params: at(obj(body), 'params') ?? null })
    if (this.deaf(line)) await new Promise((_, reject) => { setTimeout(() => reject(new Error('timeout')), asked.timeout) })
    if (method !== 'viewing') this.down?.say(`data: ${encodeJSON({ id: at(obj(body), 'id') ?? 0, result: this.answer(method) })}\n\n`)
    return { status: 204, text: '', bytes: new Uint8Array() }
  }

  private answer(method: string): Json {
    if (method !== 'snapshot') return null
    return { you: 'me', people: [{ id: 'me', name: 'Me' }], agents: [{ id: 'a', name: 'Ana' }], conversations: [{ id: 'c', kind: 'channel', name: 'c', members: ['a'] }] }
  }

  /** The connection goes, for good or until `now` says otherwise. */
  falls(now: 'refuses' | 'swallows'): void {
    this.now = now
    this.down?.fall()
  }

  /** What says that the line is there, and nothing else. */
  beats(): void {
    this.down?.say('event: wait\ndata: 1\n\n')
  }

  times(method: string): number {
    return this.asked.filter((a) => a.method === method).length
  }
}

const pass = (s: number): Promise<unknown> => vi.advanceTimersByTimeAsync(s * 1000)

/** When it came to be, in seconds. */
const until = async (done: () => boolean): Promise<number> => {
  for (let i = 0; i < 1000 && !done(); i++) await pass(0.1)
  return seconds()
}

/** The phone's network: who listens to it, and what it says to them. */
class Phone {
  readonly listening = new Set<(network: string | null) => void>()
  readonly watch = (heard: (network: string | null) => void): (() => void) => {
    this.listening.add(heard)
    return () => void this.listening.delete(heard)
  }

  says(network: string | null): void {
    for (const heard of this.listening) heard(network)
  }
}

describe('back in the app with no connection', () => {
  let server: Reached
  let store: Store
  let phases: string[]
  let phone: Phone
  const before = Http.default
  const unwatched = Network.watch

  beforeEach(async () => {
    vi.useFakeTimers()
    disk.clear()
    storage.clear()
    server = new Reached()
    Http.default = server
    phone = new Phone()
    Network.watch = phone.watch
    store = new Store({ id: 's', origin: 'http://tucano.test', pin: null } as Server, 'test')
    store.start()
    await pass(1)
    expect(store.phase).toBe('live')
    phases = []
    store.subscribe(() => { if (phases.at(-1) !== store.phase) phases.push(store.phase) })
    server.asked = []
  })
  afterEach(() => {
    store.close()
    Http.default = before
    Network.watch = unwatched
    vi.useRealTimers()
  })

  /** Out of sight for so long, and back. */
  const away = async (s: number): Promise<void> => {
    store.pause()
    await pass(s)
    store.resume()
  }

  /** With no connection for a while, in the middle of a wait of 8 s. */
  const waiting = async (): Promise<number> => {
    server.falls('refuses')
    await pass(7.5) // after 1, 2 and 4 s
    expect(store.phase).toBe('offline')
    return server.tries.length
  }

  test('the next try goes at once, and the state is read once', async () => {
    const tries = await waiting()
    store.pause()
    await pass(1.5)
    server.now = 'there'
    const back = seconds()
    store.resume()
    const live = await until(() => store.phase === 'live')
    expect(server.tries.slice(tries)).toEqual([back])
    expect(live - back).toBeLessThan(0.2)
    await pass(30)
    expect(server.times('snapshot')).toBe(1)
    expect(phases).toEqual(['offline', 'connecting', 'live'])
  })

  test('with the server still down, the app shows what it showed', async () => {
    const tries = await waiting()
    await away(1.5)
    await pass(10)
    expect(server.tries).toHaveLength(tries + 1)
    expect([phases, store.problem]).toEqual([['offline'], null])
  })

  test('told that it is in sight without having left, it hurries nothing', async () => {
    const tries = await waiting()
    await pass(1.5)
    server.now = 'there'
    store.resume()
    await pass(5.9)
    expect([store.phase, server.tries.length]).toEqual(['offline', tries])
    await pass(0.2)
    expect(store.phase).toBe('live')
  })

  test('while a try is on its way, it goes on, and the app opens no other', async () => {
    server.falls('swallows')
    await pass(2)
    expect(server.tries).toHaveLength(2)
    for (let i = 0; i < 4; i++) await away(1)
    await pass(8)
    expect([server.tries.length, server.most, phases, store.problem]).toEqual([2, 1, ['offline'], null])
  })

  test('what was written with no connection goes once', async () => {
    await waiting()
    store.enqueue('c', null, 'hi', { images: [], docs: [] })
    await away(1)
    server.now = 'there'
    await away(1)
    await away(0.2)
    await pass(60)
    expect(store.offline.pending).toEqual([])
    expect(server.asked.filter((a) => a.method === 'sendMessage').map((a) => plain(at(obj(a.params), 'text')))).toEqual(['hi'])
  })

  test('with a line whose state did not come, it is asked for again on it', async () => {
    server.falls('refuses')
    server.now = 'there'
    server.deaf = () => true
    await pass(20)
    server.beats()
    await pass(12) // the state asked for on the new line gave up
    expect([store.phase, server.times('snapshot')]).toEqual(['offline', 1])
    server.deaf = () => false
    const tries = server.tries.length
    await away(1)
    await pass(0.1)
    expect([store.phase, server.times('snapshot'), server.tries.length]).toEqual(['live', 2, tries])
  })

  test('signed out stays said, and the server is not asked again for it', async () => {
    server.falls('refuses')
    server.now = 'signedOut'
    await pass(2)
    expect(store.phase).toBe('signedOut')
    const tries = server.tries.length
    await away(10)
    await pass(10)
    expect([server.tries.length, phases]).toEqual([tries, ['offline', 'signedOut']])
  })

  test('back several times in a row, a line that no longer answers is changed for one', async () => {
    server.deaf = (line) => line === 'c1'
    const tries = server.tries.length
    await away(1)
    await pass(1)
    await away(1)
    await pass(4.5) // both looks at the line gave up, each after 5 s
    expect(store.phase).toBe('live')
    await pass(20)
    expect([server.tries.length, phases]).toEqual([tries + 1, ['connecting', 'live']])
  })
  test('the network back with the app open, the next try goes at once, and the state is read once', async () => {
    phone.says('wifi')
    server.falls('refuses')
    phone.says(null)
    await pass(9) // after 1, 2 and 4 s: the wait is of 8 s
    const tries = server.tries.length
    server.now = 'there'
    const back = seconds()
    phone.says('mobile')
    const live = await until(() => store.phase === 'live')
    expect(server.tries.slice(tries)).toEqual([back])
    expect(live - back).toBeLessThan(0.2)
    await pass(30)
    expect(server.times('snapshot')).toBe(1)
    expect([phases, store.problem]).toEqual([['offline', 'connecting', 'live'], null])
  })

  test('from Wi-Fi to mobile data with a good line, the app shows nothing and asks for nothing', async () => {
    phone.says('wifi')
    await pass(5)
    const tries = server.tries.length
    phone.says('mobile')
    await pass(5)
    expect([server.tries.length, server.asked, phases]).toEqual([tries, [], []])
  })

  test('the network is listened to once, only with the app in sight and the store at work', () => {
    const listening = (): number => phone.listening.size
    expect(listening()).toBe(1)
    store.resume() // a system alert over the app
    expect(listening()).toBe(1)
    store.pause()
    expect(listening()).toBe(0)
    store.stop()
    store.start()
    expect(listening()).toBe(0) // started out of sight
    store.resume()
    expect(listening()).toBe(1)
    store.stop()
    expect(listening()).toBe(0)
    store.resume()
    expect(listening()).toBe(0)
  })
})
