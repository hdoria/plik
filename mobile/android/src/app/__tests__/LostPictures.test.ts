import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Http, type HttpRequest, type HttpResponse, type HttpStream, type HttpStreamRequest } from '../../core/Http'
import { at, encodeJSON, obj, parseJSON, plain } from '../../core/Models'
import type { Server } from '../Servers'
import { Store } from '../Store'
import { disk, storage } from './phone'

/** When the pictures that the network lost are asked for again, on the app's own Store and Link. Only the server and the phone are invented. */
vi.mock('@react-native-async-storage/async-storage', () => import('./phone'))
vi.mock('expo-crypto', () => import('./phone'))
vi.mock('expo-file-system', () => import('./phone'))
vi.mock('expo-linking', () => ({}))
vi.mock('expo-notifications', () => import('./phone'))
vi.mock('react-native', () => import('./phone'))
vi.mock('../../ui/L10n', () => ({ t: (x: string) => x }))

const PATH = 'artifact/f1/chart.png'

/** A server on the test's clock. `there`: whether anything gets to it. */
class Reached implements Http {
  there = true
  /** Whether it can give the picture just now. */
  gives = true
  /** Whether it takes its time to give it: it hasn't by the end of the test. */
  slow = false
  /** Whether it still takes the person's key. */
  knows = true
  /** The picture, each time it was asked for. */
  asked: (AbortSignal | undefined)[] = []
  private down: { say: (text: string) => void; fall: () => void } | null = null

  async stream(asked: HttpStreamRequest): Promise<HttpStream> {
    if (!this.there) throw new Error('no way there')
    const said = ['event: hello\ndata: c1\n\n']
    let next: ((text: string) => void) | null = null
    let fall: (e: Error) => void = () => {}
    const over = new Promise<never>((_, reject) => { fall = reject })
    over.catch(() => {})
    asked.signal?.addEventListener('abort', () => fall(new Error('given up')))
    this.down = {
      say: (text) => {
        if (next === null) said.push(text)
        else next(text)
        next = null
      },
      fall: () => fall(new Error('the line fell')),
    }
    return {
      status: this.knows ? 200 : 401,
      read: () => {
        const first = said.shift()
        return Promise.race([over, first !== undefined ? Promise.resolve(first) : new Promise<string>((done) => { next = done })])
      },
      close: () => {},
    }
  }

  async request(asked: HttpRequest): Promise<HttpResponse> {
    const answer = (status: number, bytes = new Uint8Array()): HttpResponse => ({ status, text: '', bytes })
    if (asked.url.endsWith(PATH)) this.asked.push(asked.signal)
    if (!this.there) throw new Error('no way there')
    if (asked.url.endsWith(PATH) && this.slow) return new Promise(() => {})
    if (asked.url.endsWith(PATH)) return this.gives ? answer(200, Uint8Array.of(1, 2, 3)) : answer(503)
    if (!asked.url.includes('/rpc')) return answer(204)
    const body = obj(parseJSON(String(asked.body)))
    const state = { you: 'me', people: [{ id: 'me', name: 'Me' }], artifacts: [{ id: 'f1', agentId: 'a', name: 'chart.png' }] }
    this.down?.say(`data: ${encodeJSON({ id: at(body, 'id') ?? 0, result: plain(at(body, 'method')) === 'snapshot' ? state : null })}\n\n`)
    return answer(204)
  }

  falls(): void {
    this.there = false
    this.down?.fall()
  }
}

const pass = (s: number): Promise<unknown> => vi.advanceTimersByTimeAsync(s * 1000)
const before = Http.default
let server: Reached
let store: Store
let said: string[]

/** The picture, on screen. */
const watched = () =>
  store.lostPictures.watch(
    async (signal) => ({ uri: String(await store.fetch(PATH, signal)), width: 1, height: 1 }),
    { onHere: ({ uri }) => said.push(uri), onMissing: () => said.push('missing') },
  )
/** The picture on screen, lost on its way and given up on, with the line gone too. */
async function lost(): Promise<void> {
  server.falls()
  watched().load()
  await pass(60)
  expect(server.asked).toHaveLength(6)
  expect(said.at(-1)).toBe('missing')
  said = []
  server.asked = []
}

beforeEach(async () => {
  vi.useFakeTimers()
  disk.clear()
  storage.clear()
  said = []
  server = new Reached()
  Http.default = server
  store = new Store({ id: 's', origin: 'http://tucano.test', pin: null } as Server, 'test')
  store.start()
  await pass(1)
  expect(store.phase).toBe('live')
})
afterEach(() => {
  store.close()
  Http.default = before
  vi.useRealTimers()
})

test('comes by itself when the line is back', async () => {
  await lost()
  server.there = true
  for (let i = 0; i < 600 && store.phase !== 'live'; i++) await pass(0.1)
  await pass(0.1)
  expect([store.phase, said, server.asked.length]).toEqual(['live', ['1,2,3'], 1])
})

test('is not asked for with the app out of sight, and is once it comes back', async () => {
  await lost()
  store.pause()
  server.there = true
  await pass(600)
  expect(server.asked).toEqual([])
  store.resume()
  await pass(1)
  expect(said).toEqual(['1,2,3'])
})

test('is asked for as soon as the app comes back, with the line there all along', async () => {
  server.gives = false
  watched().load()
  await pass(0.5)
  store.pause()
  await pass(3)
  expect(server.asked).toHaveLength(1)
  server.gives = true
  store.resume()
  await pass(0)
  expect([store.phase, said, server.asked.length]).toEqual(['live', ['1,2,3'], 2])
})

test.each([
  ['the person left this server', () => store.close()],
  ['the server took the sign-in', () => { store.phase = 'signedOut' }],
])('is not asked for again once %s', async (_, leave) => {
  server.falls()
  watched().load()
  await pass(0.5)
  leave()
  await pass(600)
  expect([server.asked.length, said]).toEqual([1, []])
})

test('is not asked for when the app comes back signed out', async () => {
  await lost()
  Object.assign(server, { there: true, knows: false })
  for (let i = 0; i < 600 && store.phase !== 'signedOut'; i++) await pass(0.1)
  store.pause()
  await pass(3)
  store.resume()
  await pass(600)
  expect([store.phase, server.asked, said]).toEqual(['signedOut', [], []])
})

test('that leaves the screen is let go on the network too', async () => {
  server.slow = true
  const picture = watched()
  picture.load()
  await pass(0)
  const still = () => server.asked.map((signal) => signal?.aborted)
  expect(still()).toEqual([false])
  picture.forget()
  expect(still()).toEqual([true])
})

test('that is spoiled comes from the server the next time, and not from what the app kept', async () => {
  await store.fetch(PATH)
  await store.fetch(PATH)
  expect(server.asked).toHaveLength(1)
  store.spoiled(PATH)
  await store.fetch(PATH)
  expect(server.asked).toHaveLength(2)
})
