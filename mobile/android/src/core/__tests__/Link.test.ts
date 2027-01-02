import { createHash } from 'node:crypto'
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { readHistory } from '../History'
import { type Http, fetchHttp, phoneHttp, xhrHttp } from '../Http'
import { delay, L } from '../L'
import { LineWait } from '../LineWait'
import { Channel, Link } from '../Link'
import { Artifact, type JSON, Skill, Snapshot, encodeJSON, obj, parseJSON, plain } from '../Models'
import { Pin } from '../Pin'
import type { Incoming } from '../Wire'
import { receiveWithin } from './live'

/**
 * A Tucano server as the Link sees it (src/server/index.ts): GET /events with a hello and the
 * answers, POST /rpc?c=<stream>, /viewing, /upload, files. (Over plain http: the certificate of a
 * computer at home is checked natively, see the pin test below.)
 */
class FakeServer {
  readonly token = 'secret-token-for-tests'
  eventsStatus = 200
  /** The line is taken and never answered (a path that swallows it). */
  eventsHang = false
  opening: ServerResponse | null = null
  holdSnapshot = false
  snapshot: ServerResponse | null = null
  /** Attempts to open the line. */
  opens = 0
  /** The core's answer to a method: the fields after "id" (null: it never answers). */
  answer: (method: string, params: JSON | undefined) => string | null = () => '"result":{"ok":true}'
  /** Streams /rpc no longer knows (410). */
  readonly gone = new Set<string>()
  /** (stream, request) */
  readonly calls: [string, JSON][] = []
  readonly viewing: [string, JSON][] = []
  /** Their queries. */
  readonly uploads: string[] = []
  uploadStatus = 200
  private readonly streams = new Map<string, ServerResponse>()
  private made = 0
  private readonly server: Server
  origin = ''

  constructor() {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch(() => res.destroy())
    })
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
    return this
  }

  private signedIn(req: IncomingMessage): boolean {
    return req.headers.cookie === `tucano=${this.token}`
  }

  private static rawQuery(req: IncomingMessage): string | null {
    const q = (req.url ?? '').indexOf('?')
    return q < 0 ? null : (req.url ?? '').slice(q + 1)
  }

  private static query(req: IncomingMessage, name: string): string | null {
    const part = FakeServer.rawQuery(req)?.split('&').find((p) => p.startsWith(`${name}=`))
    return part === undefined ? null : part.slice(part.indexOf('=') + 1)
  }

  private static async body(req: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    return Buffer.concat(chunks)
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.signedIn(req)) {
      res.writeHead(401).end()
      return
    }
    const path = (req.url ?? '').split('?')[0]
    switch (path) {
      case '/events': {
        this.opens += 1
        if (this.eventsHang) {
          this.opening = res
          return
        }
        if (this.eventsStatus !== 200) {
          res.writeHead(this.eventsStatus).end()
          return
        }
        this.made += 1
        const id = `c${this.made}`
        this.streams.set(id, res)
        res.on('close', () => {
          if (this.streams.get(id) === res) this.streams.delete(id)
        })
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write(`event: hello\ndata: ${id}\n\n`)
        return
      }
      case '/rpc': {
        const c = FakeServer.query(req, 'c') ?? ''
        const stream = this.streams.get(c)
        const body = await FakeServer.body(req)
        if (stream === undefined || this.gone.has(c)) {
          res.writeHead(410).end()
          return
        }
        const request = parseJSON(body.toString('utf8'))
        this.calls.push([c, request])
        if (this.holdSnapshot) {
          this.snapshot = res
          return
        }
        res.writeHead(204).end()
        const o = obj(request)!
        const fields = this.answer(plain(o.method)!, o.params)
        if (fields === null) return
        stream.write(`data: {"id":${plain(o.id)},${fields}}\n\n`)
        return
      }
      case '/viewing': {
        const c = FakeServer.query(req, 'c') ?? ''
        const body = await FakeServer.body(req)
        if (!this.streams.has(c) || this.gone.has(c)) {
          res.writeHead(410).end()
          return
        }
        this.viewing.push([c, parseJSON(body.toString('utf8'))])
        res.writeHead(204).end()
        return
      }
      case '/upload': {
        this.uploads.push(FakeServer.rawQuery(req) ?? '')
        await FakeServer.body(req)
        if (this.uploadStatus !== 200) {
          res.writeHead(this.uploadStatus).end()
          return
        }
        const body = Buffer.from('{"path":"~/Enviados/a.txt"}')
        res.writeHead(200, { 'Content-Length': body.length }).end(body)
        return
      }
      case '/artifact/a1/foto%20nova.png':
      case '/artifact/a1/foto nova.png':
        res.writeHead(200, { 'Content-Length': 4 }).end(Buffer.from([1, 2, 3, 4]))
        return
      default:
        res.writeHead(404).end()
    }
  }

  /** Something down the stream, as the server writes it. */
  push(stream: string, chunk: string): void {
    this.streams.get(stream)?.write(chunk)
  }

  close(): void {
    for (const s of this.streams.values()) s.end()
    this.server.closeAllConnections()
    this.server.close()
  }
}

describe('LinkTests', { timeout: 30_000 }, () => {
  const closing: { close(): void }[] = []
  afterEach(() => {
    for (const c of closing.splice(0)) c.close()
    L.translate = (s) => s
    Pin.install = null
  })

  const server = async () => {
    const s = await new FakeServer().start()
    closing.push(s)
    return s
  }

  const link = (origin: string, token: string, pin: string | null = null, opening = Link.OPENING, answer = Link.ANSWER) =>
    new Link(origin, token, pin, opening, fetchHttp, answer)

  const next = async (events: Channel<Incoming>): Promise<Incoming> => {
    const i = await receiveWithin(events, 10_000)
    if (i === null) throw new Error('nothing came down in 10 s')
    return i
  }

  /** What a promise failed with (null when it didn't). */
  const failure = async (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e)

  test("a call's answer comes down the stream, and a snapshot's is marked there", async () => {
    const s = await server()
    const l = link(s.origin, s.token)
    const events = l.incoming()
    expect(await next(events)).toEqual({ kind: 'hello', client: 'c1' })
    expect(await l.call('snapshot')).toEqual({ ok: true })
    expect(await next(events)).toEqual({ kind: 'synced' })
    s.push('c1', 'event: ping\ndata: \n\n')
    expect(await next(events)).toEqual({ kind: 'ping' }) // the answer itself never reaches the stream
    await l.call('wiki', { x: 1 })
    s.push('c1', 'data: {"event":{"type":"wiki"}}\n\n')
    expect(await next(events)).toEqual({ kind: 'event', event: { kind: 'wiki' } }) // no Synced for another method
    expect(encodeJSON(s.calls[0][1])).toBe('{"id":1,"method":"snapshot"}') // no params when there are none
    expect(encodeJSON(s.calls[1][1])).toBe('{"id":2,"method":"wiki","params":{"x":1}}')
    expect(l.quiet()).toBeLessThan(5)
    l.stop()
    expect(l.quiet()).toBe(Infinity)
    events.cancel()
  })

  test("what the server's last state doesn't list is refused here, without asking", async () => {
    const s = await server()
    let state = '{"postgres":{"methods":["wiki","snapshot"]}}'
    s.answer = (method) => `"result":${method === 'snapshot' ? state : 'true'}`
    const l = link(s.origin, s.token)
    const events = l.incoming()
    await next(events)
    const asked = () => s.calls.map(([, request]) => plain(obj(request)!.method))
    // Nothing is known before the first state: the server itself says.
    expect(await l.call('saveSkill')).toBe(true)
    await l.call('snapshot')
    expect(await l.call('wiki')).toBe(true)
    L.translate = (text) => `<${text}>`
    expect(await failure(l.call('saveSkill'))).toEqual(new Link.Failure.Refused('<Isso ainda não está disponível neste servidor.>'))
    expect(asked()).toEqual(['saveSkill', 'snapshot', 'wiki'])

    // The list changed, and so does what goes. The state itself is always asked for.
    state = '{"postgres":{"methods":["saveSkill"]}}'
    await l.call('snapshot')
    expect(await l.call('saveSkill')).toBe(true)
    expect(await failure(l.call('wiki'))).toBeInstanceOf(Link.Failure.Refused)
    state = '{}'
    await l.call('snapshot')
    expect(await l.call('wiki')).toBe(true)
    expect(await failure(l.call('agentMemories'))).toBeInstanceOf(Link.Failure.Refused)
    expect(asked()).toEqual(['saveSkill', 'snapshot', 'wiki', 'snapshot', 'saveSkill', 'snapshot', 'wiki'])
    events.cancel()
  })

  test('a new line may lead to another version: what the last one listed is not held against it', async () => {
    const s = await server()
    s.answer = (method) => `"result":${method === 'snapshot' ? '{"postgres":{"methods":["wiki"]}}' : 'true'}`
    const l = link(s.origin, s.token)
    const events = l.incoming()
    await next(events)
    await l.call('snapshot')
    expect(await failure(l.call('saveSkill'))).toBeInstanceOf(Link.Failure.Refused)
    l.reconnect()
    expect(await l.call('saveSkill')).toBe(true)
    events.cancel()
  })

  test("the core's no is refused with its words, and an empty answer as a type is refused", async () => {
    const s = await server()
    const l = link(s.origin, s.token)
    const events = l.incoming()
    await next(events)
    s.answer = (m) => (m === 'bad' ? '"error":"Não pode"' : '"x":1')
    const no = await failure(l.call('bad'))
    expect(no).toBeInstanceOf(Link.Failure.Refused)
    expect((no as Link.Failure.Refused).why).toBe('Não pode')
    expect((no as Link.Failure.Refused).code).toBeNull()
    s.answer = () => '"error":"Já existe","code":"name-taken"'
    expect(await failure(l.call('bad'))).toMatchObject({ why: 'Já existe', code: 'name-taken' })
    s.answer = () => '"x":1'
    expect(await l.call('empty')).toBeNull()
    L.translate = (it) => (it === 'vazio' ? 'empty' : it)
    const empty = await failure(l.call('empty', Snapshot))
    expect(empty).toBeInstanceOf(Link.Failure.Refused)
    expect((empty as Link.Failure).equals(new Link.Failure.Refused('empty'))).toBe(true)
    s.answer = () => '"result":[{"id":"s1","name":"Pesquisa"},{"id":"s2"}]'
    expect((await l.call('skills', Skill.list)).map((k) => k.name)).toEqual(['Pesquisa', ''])
    l.stop()
    events.cancel()
  })

  test("a call on a line that's gone opens a new one and goes once more there", async () => {
    const s = await server()
    const l = link(s.origin, s.token)
    const events = l.incoming()
    expect(await next(events)).toEqual({ kind: 'hello', client: 'c1' })
    s.gone.add('c1')
    expect(await l.call('snapshot')).toEqual({ ok: true })
    expect(s.calls.map((c) => c[0])).toEqual(['c2'])
    expect(await next(events)).toEqual({ kind: 'down' }) // it had just opened: the next one waits a little
    expect(await next(events)).toEqual({ kind: 'hello', client: 'c2' })
    // Gone twice: offline, not a third try.
    s.gone.add('c2')
    s.gone.add('c3')
    const e = await failure(l.call('x'))
    expect(e).toBeInstanceOf(Link.Failure.Offline)
    l.stop()
    events.cancel()
  })

  test('files a person let an agent have go only on the line they were checked on', async () => {
    const s = await server()
    const l = link(s.origin, s.token)
    const events = l.incoming()
    expect(await next(events)).toEqual({ kind: 'hello', client: 'c1' })
    s.gone.add('c1')
    expect(await failure(l.call('sendMessage', { text: 'read', shareFiles: true }))).toBeInstanceOf(Link.Failure.Gone)
    expect(await next(events)).toEqual({ kind: 'down' })
    expect(await next(events)).toEqual({ kind: 'hello', client: 'c2' })
    expect(s.calls).toEqual([])
    // Asked again by whoever checked it, it goes.
    expect(await l.call('sendMessage', { text: 'read', shareFiles: true })).toEqual({ ok: true })
    expect(s.calls.map((c) => c[0])).toEqual(['c2'])
    l.stop()
    events.cancel()
  })

  test('with no line, files a person let an agent have don’t wait for the next one, and anything else does', async () => {
    const s = await server()
    const l = link(s.origin, s.token)
    const words = l.call('sendMessage', { text: 'hi' })
    const asked = Date.now()
    expect(await failure(l.call('sendMessage', { text: 'read', shareFiles: true }))).toBeInstanceOf(Link.Failure.Gone)
    expect(Date.now() - asked).toBeLessThan(1_000)
    const events = l.incoming()
    expect(await words).toEqual({ ok: true })
    expect(s.calls).toHaveLength(1)
    expect(encodeJSON(s.calls[0][1])).toBe('{"id":1,"method":"sendMessage","params":{"text":"hi"}}')
    l.stop()
    events.cancel()
  })

  test("what's waiting fails when the line stops, and reconnect opens a new one on the same stream", async () => {
    const s = await server()
    s.answer = () => null
    const l = link(s.origin, s.token)
    const events = l.incoming()
    expect(await next(events)).toEqual({ kind: 'hello', client: 'c1' })
    const waiting = failure(l.call('slow'))
    while (s.calls.length === 0) await delay(10)
    l.reconnect()
    expect(await waiting).toBeInstanceOf(Link.Failure.Offline)
    expect(await next(events)).toEqual({ kind: 'hello', client: 'c2' })
    await l.viewing('conv-1')
    await l.viewing(null)
    expect(s.viewing.map(([c, j]) => [c, encodeJSON(j)])).toEqual([
      ['c2', '{"conversationId":"conv-1"}'],
      ['c2', '{"conversationId":null}'],
    ])
    l.stop()
    events.cancel()
  })

  test('an empty last history page keeps the earlier messages and advances the boundary', async () => {
    const page = { conversationId: 'c', before: 10, asked: 1 }
    const root = { id: 'root', conversationId: 'c', text: 'one', at: 1, author: { kind: 'system' } }
    const ask = vi.fn<(params: Record<string, JSON>) => Promise<JSON>>()
      .mockResolvedValueOnce({ messages: [root], since: 1, next: 'root' })
      .mockResolvedValueOnce({ messages: [], since: 0 })
    const result = await readHistory(page, true, () => true, ask)
    expect(result.messages.map((m) => m.id)).toEqual(['root'])
    expect(result.since).toBe(0)
    expect(ask.mock.calls).toEqual([[{ cursor: '' }], [{ cursor: 'root' }]])
    ask.mockResolvedValueOnce({ messages: [root], since: 1, next: 'root' })
      .mockResolvedValueOnce({ messages: [], since: 0, next: 'another' })
    await expect(readHistory(page, true, () => true, ask)).rejects.toThrow('Invalid continuation')
  })

  test('three large history parts use one phone event stream, even beyond the XHR rotation limit', async () => {
    const s = await server()
    // XHR retains the entire responseText. A new hello between calls would replace the snapshot that began this read.
    const xhr = vi.spyOn(xhrHttp, 'stream').mockImplementation(async (req) => {
      const stream = await fetchHttp.stream(req)
      let held = 0
      return { ...stream, held: () => held, read: async () => {
        const chunk = await stream.read()
        held += chunk?.length ?? 0
        return chunk
      } }
    })
    const http: Http = { ...phoneHttp(fetch), request: fetchHttp.request }
    const l = new Link(s.origin, s.token, null, Link.OPENING, http)
    const events = l.incoming()
    try {
      expect(await next(events)).toEqual({ kind: 'hello', client: 'c1' })
      const text = 'x'.repeat(4 * 1024 * 1024)
      let part = 0
      s.answer = () => {
        const id = String(++part)
        const row = { conversationId: 'c', id, text, author: { kind: 'system' }, at: part }
        return '"result":' + JSON.stringify({ messages: [row], since: 0, ...(part < 3 && { next: id }) })
      }
      const page = { conversationId: 'c', before: 10, asked: 1 }
      const read = await readHistory(page, true, () => s.opens === 1,
        (cursor) => l.call('olderMessages', { conversationId: 'c', before: 10, ...cursor }))
      expect(read.messages.map((m) => m.id)).toEqual(['1', '2', '3'])
      expect(s.calls.map(([client]) => client)).toEqual(['c1', 'c1', 'c1'])
    } finally {
      xhr.mockRestore()
      l.stop()
      events.cancel()
    }
  })

  test('a line the platform keeps whole is opened again past the limit, where nothing is cut', async () => {
    const s = await server()
    // React Native's side: how much of the line it says it still holds.
    let held = 0
    const keeping: Http = { ...fetchHttp, stream: async (r) => ({ ...(await fetchHttp.stream(r)), held: () => held }) }
    const l = new Link(s.origin, s.token, null, Link.OPENING, keeping)
    const events = l.incoming()
    expect(await next(events)).toEqual({ kind: 'hello', client: 'c1' })
    // The snapshot a line starts with is bigger than the limit by itself: the line stays.
    held = Link.HELD + 1
    expect(await l.call('snapshot')).toEqual({ ok: true })
    expect(await next(events)).toEqual({ kind: 'synced' })
    s.push('c1', 'event: ping\ndata: \n\n')
    expect(await next(events)).toEqual({ kind: 'ping' })
    // Past the limit since then, with an answer still to come: the line stays.
    s.answer = () => null
    const pulled = l.call('snapshot')
    while (s.calls.length < 2) await delay(10)
    held += Link.HELD + 1
    s.push('c1', 'event: ping\ndata: \n\n')
    expect(await next(events)).toEqual({ kind: 'ping' })
    // The answer came whole, with the start of the next event behind it: the line still stays.
    s.push('c1', 'data: {"id":2,"result":{"ok":true}}\n\nevent: pi')
    expect(await pulled).toEqual({ ok: true })
    expect(await next(events)).toEqual({ kind: 'synced' })
    s.push('c1', 'ng\n')
    await delay(50)
    // That event ended too: only now the line ends, and another opens. At once, as the line lasted (LineWait).
    await delay(LineWait.SHORTEST * 1000 + 100)
    s.push('c1', 'data: \n\n')
    expect(await next(events)).toEqual({ kind: 'ping' })
    expect(await next(events)).toEqual({ kind: 'hello', client: 'c2' })
    expect(s.opens).toBe(2)
    l.stop()
    events.cancel()
  })

  test('what is asked as the line ends goes on the next one', async () => {
    const s = await server()
    let held = 0
    const keeping: Http = { ...fetchHttp, stream: async (r) => ({ ...(await fetchHttp.stream(r)), held: () => held }) }
    const l = new Link(s.origin, s.token, null, Link.OPENING, keeping)
    // Asked at once by whoever hears what ended the line.
    let asked: Promise<JSON | null> | undefined
    const stop = l.incoming((i) => {
      if (i.kind === 'hello' && i.client === 'c1') {
        held = Link.HELD + 1
        s.push('c1', 'event: ping\ndata: \n\n')
      }
      if (i.kind === 'ping') {
        held = 0
        asked = l.call('markRead')
      }
    })
    while (asked === undefined) await delay(10)
    expect(await asked).toEqual({ ok: true })
    expect(s.calls.map(([c]) => c)).toEqual(['c2'])
    stop()
  })

  test('only a state that came counts as the start of a line', async () => {
    const s = await server()
    let held = 0
    const keeping: Http = { ...fetchHttp, stream: async (r) => ({ ...(await fetchHttp.stream(r)), held: () => held }) }
    const l = new Link(s.origin, s.token, null, Link.OPENING, keeping)
    const events = l.incoming()
    expect(await next(events)).toEqual({ kind: 'hello', client: 'c1' })
    s.answer = () => '"error":"busy"'
    expect(await failure(l.call('snapshot'))).toBeInstanceOf(Link.Failure.Refused)
    expect(await next(events)).toEqual({ kind: 'synced' })
    s.answer = () => '"result":{"ok":true}'
    held = Link.HELD + 1
    expect(await l.call('snapshot')).toEqual({ ok: true })
    expect(await next(events)).toEqual({ kind: 'synced' })
    s.push('c1', 'event: ping\ndata: \n\n')
    expect(await next(events)).toEqual({ kind: 'ping' })
    s.push('c1', 'event: ping\ndata: \n\n')
    expect(await next(events)).toEqual({ kind: 'ping' })
    expect(s.opens).toBe(1)
    l.stop()
    events.cancel()
  })

  test('coming back, a line is taken for dead after more than a moment away or a beat without a word', () => {
    expect(Link.stale(0, 3)).toBe(false)
    expect(Link.stale(4, 24)).toBe(false)
    expect(Link.stale(6, 1)).toBe(true) // frozen by the system: quiet says nothing yet
    expect(Link.stale(0, 26)).toBe(true)
    expect(Link.stale(0, Infinity)).toBe(true) // no line at all
  })

  test('viewing says whether the server still has the line', async () => {
    const s = await server()
    const l = link(s.origin, s.token)
    const events = l.incoming()
    expect(await next(events)).toEqual({ kind: 'hello', client: 'c1' })
    expect(await l.viewing('conv-1', true)).toBe(true)
    s.gone.add('c1')
    expect(await l.viewing('conv-1', true)).toBe(false)
    expect(await l.viewing('conv-1')).toBe(false)
    l.stop()
    events.cancel()
    expect(await l.viewing('conv-1')).toBe(false) // no line: nothing to tell
  })

  test('an answer about a line that was changed for another meanwhile is no sign to open one more', async () => {
    const s = await server()
    const l = link(s.origin, s.token)
    const events = l.incoming()
    expect(await next(events)).toEqual({ kind: 'hello', client: 'c1' })
    s.gone.add('c1')
    const looked = l.viewing('conv-1', true)
    l.reconnect()
    expect(await looked).toBe(true)
    l.stop()
    events.cancel()
  })

  test('an attempt to open the line that gets no answer is dropped and made again', async () => {
    const s = await server()
    s.eventsHang = true
    const l = link(s.origin, s.token, null, 300)
    const events = l.incoming()
    expect(await next(events)).toEqual({ kind: 'down' })
    const until = Date.now() + 10_000
    while (s.opens < 2) {
      if (Date.now() > until) throw new Error('no second attempt')
      await delay(20)
    }
    // The path answers again: the next attempt is the line.
    s.eventsHang = false
    while ((await next(events)).kind !== 'hello') {
      /* the downs before it */
    }
    l.stop()
    events.cancel()
  })

  test("a key the server doesn't take says signed-out, and a server not there says down", async () => {
    const s = await server()
    const wrong = link(s.origin, 'not-the-key')
    const events = wrong.incoming()
    expect(await next(events)).toEqual({ kind: 'notify', title: '', body: 'signed-out', conversationId: null })
    wrong.stop()
    events.cancel()

    const nowhere = link('http://127.0.0.1:1', 'k')
    const down = nowhere.incoming()
    expect(await next(down)).toEqual({ kind: 'down' })
    const e = await failure(nowhere.call('x'))
    expect(e).toBeInstanceOf(Link.Failure.Offline)
    nowhere.stop()
    down.cancel()
  })

  test.each([401, 200, 503])('a stopped reader hears only a late sign-out (%i)', async (status) => {
    const s = await server()
    s.eventsHang = true
    const l = link(s.origin, s.token)
    const heard = vi.fn()
    const signedOut = vi.fn()
    const stop = l.incoming(heard, signedOut)
    await vi.waitFor(() => expect(s.opening).not.toBeNull())
    stop()
    s.eventsHang = false
    const nextVisit = l.incoming()
    s.opening?.writeHead(status).end('event: hello\ndata: old\n\n')
    expect(await next(nextVisit)).toEqual({ kind: 'hello', client: 'c1' })
    if (status === 401) await vi.waitFor(() => expect(signedOut).toHaveBeenCalledOnce())
    expect(signedOut).toHaveBeenCalledTimes(status === 401 ? 1 : 0)
    expect(heard).not.toHaveBeenCalled()
    expect(s.opens).toBe(2)
    nextVisit.cancel()
  })

  test.each([0, 1, 2])('a late sign-out survives closing between reading and delivering a 401 (%i)', async (ticks) => {
    const http: Http = {
      ...fetchHttp,
      stream: async () => ({ status: 401, close: vi.fn(), read: async () => null }),
    }
    const l = new Link('http://phone.test', 'key', null, Link.OPENING, http)
    const heard = vi.fn()
    const signedOut = vi.fn()
    const stop = l.incoming(heard, signedOut)
    for (let step = 0; step < ticks; step++) await Promise.resolve()
    stop()
    await delay(0)
    expect(signedOut).toHaveBeenCalledOnce()
    expect(heard).not.toHaveBeenCalled()
  })

  test('a late sign-out from a snapshot goes only to the stopped visit', async () => {
    const s = await server()
    const l = link(s.origin, s.token)
    const signedOut = vi.fn()
    const stop = l.incoming(vi.fn(), signedOut)
    s.holdSnapshot = true
    const snapshot = failure(l.call('snapshot'))
    await vi.waitFor(() => expect(s.snapshot).not.toBeNull())
    stop()
    expect(await snapshot).toBeInstanceOf(Link.Failure.Offline)
    const live = l.incoming()
    s.snapshot?.writeHead(401).end()
    expect(await next(live)).toEqual({ kind: 'hello', client: 'c2' })
    await vi.waitFor(() => expect(signedOut).toHaveBeenCalledOnce())
    live.cancel()
  })

  test('a call waiting for hello cannot leave through a new reader', async () => {
    const s = await server()
    s.eventsHang = true
    const l = link(s.origin, s.token)
    const old = l.incoming()
    await vi.waitFor(() => expect(s.opening).not.toBeNull())
    const waiting = failure(l.call('snapshot'))
    old.cancel()
    s.eventsHang = false
    const current = l.incoming()
    expect((await next(current)).kind).toBe('hello')
    expect(await waiting).toBeInstanceOf(Link.Failure.Offline)
    expect(s.calls).toHaveLength(0)
    current.cancel()
  })

  test('no one reading any more stops the line', async () => {
    const s = await server()
    const l = link(s.origin, s.token)
    const events = l.incoming()
    await next(events)
    events.cancel()
    const until = Date.now() + 5_000
    while (l.quiet() !== Infinity) {
      if (Date.now() > until) throw new Error('the line is still open')
      await delay(10)
    }
  })

  test('the same, read with a handler: stopping it stops the line', async () => {
    const s = await server()
    const l = link(s.origin, s.token)
    const seen: Incoming[] = []
    const stop = l.incoming((i) => {
      seen.push(i)
    })
    while (seen.length === 0) await delay(10)
    expect(seen[0]).toEqual({ kind: 'hello', client: 'c1' })
    stop()
    expect(l.quiet()).toBe(Infinity)
  })

  test('a large answer that keeps coming is waited for, however long it takes, and the line counts as alive', async () => {
    const s = await server()
    s.answer = () => null
    const l = link(s.origin, s.token, null, Link.OPENING, 400)
    const events = l.incoming()
    await next(events)
    const snapshot = l.call('snapshot')
    // Asked behind it: its answer can only come after.
    const behind = l.call('x')
    while (s.calls.length < 2) await delay(10)
    s.push('c1', 'data: {"id":1,"result":{"text":"')
    // Each piece is small by itself: what counts is all that came of the line.
    for (let i = 0; i < 10; i++) {
      s.push('c1', 'a'.repeat(8 * 1024))
      await delay(100)
    }
    expect(l.quiet()).toBeLessThan(0.4) // not one whole event in a second
    s.push('c1', '"}}\n\ndata: {"id":2,"result":true}\n\n')
    expect(plain(obj(await snapshot)!.text)).toHaveLength(80 * 1024)
    expect(await behind).toBe(true)
    l.stop()
    events.cancel()
  })

  /**
   * The app's Http, over lines whose bytes come in exactly the pieces the test gives: a network joins and cuts them as it
   * likes. Each line stays as it is when the app leaves it, as one with a piece already on its way does.
   */
  const handing = () => {
    const lines: ReadableStreamDefaultController<Uint8Array>[] = []
    closing.push({
      close: () => {
        for (const line of lines) {
          try {
            line.close()
          } catch {
            // The app, or the test, ended it already.
          }
        }
      },
    })
    const http: Http = {
      ...phoneHttp(async () => new Response(new ReadableStream<Uint8Array>({ start: (c) => void lines.push(c) }))),
      request: async () => ({ status: 204, text: '', bytes: new Uint8Array(0) }),
    }
    const give = (line: number, ...pieces: (string | Uint8Array)[]) => {
      for (const p of pieces) lines[line].enqueue(typeof p === 'string' ? new TextEncoder().encode(p) : p)
    }
    const open = async (over: Http = http) => {
      const l = new Link('http://phone.test', 'key', null, Link.OPENING, over)
      const events = l.incoming()
      closing.push({ close: () => { l.stop(); events.cancel() } })
      while (lines.length === 0) await delay(0)
      return { l, events }
    }
    return { lines, http, give, open }
  }

  const notice = (title: string) => ({ kind: 'notify', title, body: 'é', conversationId: null })
  const told = (title: string) => `data: ${JSON.stringify({ notify: { title, body: 'é' } })}\n\n`

  test('the end of a large answer is looked for once in each piece, however many it comes in', async () => {
    const { give, open } = handing()
    const { l, events } = await open()
    give(0, 'event: hello\ndata: c1\n\n')
    await next(events)
    const text = 'a'.repeat(1024 * 1024)
    const sent = `data: {"id":1,"result":{"text":"${text}"}}\n\n`
    // What is counted is the work, not the time it takes on a busy machine.
    let searched = 0
    const real = String.prototype.indexOf
    const spy = vi.spyOn(String.prototype, 'indexOf').mockImplementation(function (this: string, what: string, from = 0) {
      const at = real.call(this, what, from)
      if (what === '\n') searched += (at < 0 ? this.length : at + 1) - from
      return at
    })
    try {
      const answer = l.call('snapshot')
      for (let i = 0; i < sent.length; i += 8 * 1024) give(0, sent.slice(i, i + 8 * 1024))
      expect(plain(obj(await answer)!.text)).toBe(text)
    } finally {
      spy.mockRestore()
    }
    expect(searched).toBeGreaterThanOrEqual(sent.length)
    expect(searched).toBeLessThan(sent.length * 2)
  })

  test.each([['\\n', '\n'], ['\\r\\n', '\r\n']])('events cut at any byte come whole and in order, with lines that end in %s', async (_, newline) => {
    const sent = new TextEncoder().encode(`event: hello\ndata: c1\n\n${told('Olá 🙂')}${told('reunião 🇧🇷')}event: ping\ndata: \n\n`.replaceAll('\n', newline))
    const pieces = Array.from({ length: sent.length }, (_, cut) => [sent.slice(0, cut + 1), sent.slice(cut + 1)])
    for (const cut of [...pieces, Array.from(sent, (byte) => Uint8Array.of(byte))]) {
      const { give, open } = handing()
      const { l, events } = await open()
      give(0, ...cut)
      for (const whole of [{ kind: 'hello', client: 'c1' }, notice('Olá 🙂'), notice('reunião 🇧🇷'), { kind: 'ping' }]) expect(await next(events)).toEqual(whole)
      l.stop()
      events.cancel()
    }
  })

  test.each(['falls', 'is ended by the server'])('a line that %s in the middle of an event gives nothing of it, and the next line gives it once', async (how) => {
    const { lines, give, open } = handing()
    const { events } = await open()
    give(0, 'event: hello\ndata: c1\n\n', told('before'), told('a'.repeat(40 * 1024)).slice(0, -2))
    expect(await next(events)).toEqual({ kind: 'hello', client: 'c1' })
    expect(await next(events)).toEqual(notice('before'))
    if (how === 'falls') lines[0].error(new Error('network'))
    else lines[0].close()
    expect(await next(events)).toEqual({ kind: 'down' })
    while (lines.length < 2) await delay(20)
    give(1, 'event: hello\ndata: c2\n\n', told('a'.repeat(40 * 1024)), 'event: ping\ndata: \n\n')
    expect(await next(events)).toEqual({ kind: 'hello', client: 'c2' })
    expect(await next(events)).toEqual(notice('a'.repeat(40 * 1024)))
    expect(await next(events)).toEqual({ kind: 'ping' })
  })

  test.each(['left', 'changed for another'])('what was still coming down a line that was %s never shows', async (how) => {
    const { lines, give, open } = handing()
    const { l, events } = await open()
    const large = told('a'.repeat(40 * 1024))
    give(0, 'event: hello\ndata: c1\n\n', large.slice(0, 20 * 1024))
    expect(await next(events)).toEqual({ kind: 'hello', client: 'c1' })
    if (how === 'left') l.stop()
    else l.reconnect()
    give(0, large.slice(20 * 1024) + told('late'))
    lines[0].close()
    if (how === 'changed for another') {
      while (lines.length < 2) await delay(0)
      give(1, 'event: hello\ndata: c2\n\n', told('new'))
      expect(await next(events)).toEqual({ kind: 'hello', client: 'c2' })
      expect(await next(events)).toEqual(notice('new'))
    }
    expect(await receiveWithin(events, 100)).toBeNull()
    expect(lines).toHaveLength(how === 'left' ? 1 : 2)
  })

  test('a line left in the middle of a piece gives nothing of what comes after in it', async () => {
    const { http, give, open } = handing()
    // What the line asks as it reads a state, with the rest of the piece still to go.
    let asked = () => {}
    const { l, events } = await open({ ...http, stream: async (r) => ({ ...(await http.stream(r)), held: () => (asked(), 0) }) })
    give(0, 'event: hello\ndata: c1\n\n')
    await next(events)
    asked = () => l.stop()
    const answer = l.call('snapshot')
    give(0, `data: {"id":1,"result":true}\n\n${told('late')}`)
    expect(await answer).toBe(true)
    expect(await next(events)).toEqual({ kind: 'synced' })
    expect(await receiveWithin(events, 100)).toBeNull()
  })

  test('a snapshot that waits its turn on the server is waited for, and nothing else is', async () => {
    const s = await server()
    s.answer = () => null
    const l = link(s.origin, s.token, null, Link.OPENING, 400)
    const events = l.incoming()
    await next(events)
    const snapshot = l.call('snapshot')
    const other = failure(l.call('x'))
    while (s.calls.length < 2) await delay(10)
    for (let i = 0; i < 10; i++) {
      s.push('c1', 'event: wait\ndata: \n\n')
      await delay(100)
    }
    expect(await other).toBeInstanceOf(Link.Failure.Timeout)
    s.push('c1', 'data: {"id":1,"result":true}\n\n')
    expect(await snapshot).toBe(true)
    l.stop()
    events.cancel()
  })

  test('a draft is waited for as long as the server may take to write it', async () => {
    const s = await server()
    s.answer = () => null
    const l = link(s.origin, s.token, null, Link.OPENING, 300)
    const events = l.incoming()
    await next(events)
    const draft = l.call('draftAgent', { job: 'x' })
    expect(await failure(l.call('x'))).toBeInstanceOf(Link.Failure.Timeout)
    s.push('c1', 'data: {"id":1,"result":true}\n\n')
    expect(await draft).toBe(true)
    l.stop()
    events.cancel()
  })

  test('an answer nothing says is on its way is given up, though the line is alive', async () => {
    const s = await server()
    s.answer = () => null
    const l = link(s.origin, s.token, null, Link.OPENING, 400)
    const events = l.incoming()
    await next(events)
    const snapshot = failure(l.call('snapshot'))
    const beat = setInterval(() => s.push('c1', 'event: ping\ndata: \n\n'), 50)
    expect(await Promise.race([snapshot, delay(3000)])).toBeInstanceOf(Link.Failure.Timeout)
    clearInterval(beat)
    l.stop()
    events.cancel()
  })

  test('files come and go with the cookie', async () => {
    const s = await server()
    const l = link(s.origin, s.token)
    expect(await l.fetch(new Artifact({ id: 'a1', name: 'foto nova.png' }).path)).toEqual(new Uint8Array([1, 2, 3, 4]))
    const missing = await failure(l.fetch('nothing'))
    expect((missing as Link.Failure).equals(new Link.Failure.Refused('HTTP 404'))).toBe(true)
    expect(await l.upload(new TextEncoder().encode('oi'), 'nota 1+1.txt', true)).toBe('~/Enviados/a.txt')
    expect(s.uploads[s.uploads.length - 1]).toBe('name=nota%201%2B1.txt&for=message')
    s.uploadStatus = 413
    const big = await failure(l.upload(new Uint8Array(1), 'big', false))
    expect((big as Link.Failure).equals(new Link.Failure.Refused('O arquivo passa de 1 GB.'))).toBe(true)
    s.uploadStatus = 500
    const failed = await failure(l.upload(new Uint8Array(1), 'x', false))
    expect((failed as Link.Failure).equals(new Link.Failure.Refused('Não consegui enviar o arquivo.'))).toBe(true)
    expect(await failure(link(s.origin, 'wrong').fetch('artifact/a1/x'))).toBeInstanceOf(Link.Failure.SignedOut)
  })

  /** A server that answers each file as the test says. */
  const files = async (answer: (res: ServerResponse) => void, opening = 200): Promise<Link> => {
    const s = createServer((_, res) => answer(res))
    await new Promise<void>((done) => s.listen(0, '127.0.0.1', done))
    closing.push({ close: () => { s.closeAllConnections(); s.close() } })
    return link(`http://127.0.0.1:${(s.address() as AddressInfo).port}`, 'key', null, opening)
  }

  test.each([500, 502, 503, 504, 408, 425, 429])('a file the server can’t give just now (%i) was no refusal', async (status) => {
    const l = await files((res) => res.writeHead(status).end('later'))
    expect(await failure(l.fetch('artifact/a1/x.png'))).toBeInstanceOf(Link.Failure.Offline)
  })

  test.each([400, 403, 404, 410])('a file the server doesn’t give (%i) is refused', async (status) => {
    const l = await files((res) => res.writeHead(status).end('no'))
    expect(await failure(l.fetch('artifact/a1/x.png'))).toMatchObject({ why: `HTTP ${status}` })
  })

  test('a file whose bytes stop coming is lost to the network, and a slow one isn’t', async () => {
    const stuck = await files((res) => res.writeHead(200, { 'Content-Length': 4 }).write('ab'))
    expect(await failure(stuck.fetch('artifact/a1/x.png'))).toBeInstanceOf(Link.Failure.Offline)
    const cut = await files((res) => { res.writeHead(200, { 'Content-Length': 4 }).write('ab'); setTimeout(() => res.destroy(), 50) })
    expect(await failure(cut.fetch('artifact/a1/x.png'))).toBeInstanceOf(Link.Failure.Offline)
    const slow = await files((res) => {
      res.writeHead(200, { 'Content-Length': 6 })
      for (let i = 0; i < 6; i++) setTimeout(() => res.write('a'), 250 * i)
    }, 1000)
    expect(await slow.fetch('artifact/a1/x.png')).toHaveLength(6)
    const nobody = link('http://127.0.0.1:1', 'key')
    expect(await failure(nobody.fetch('artifact/a1/x.png'))).toBeInstanceOf(Link.Failure.Offline)
  })

  // The Kotlin test also opens the line over https to a server with a self-signed certificate:
  // the pinned link is taken, a wrong pin and no pin say Down. That check is native here (the
  // OkHttp under React Native's networking, modules/tucano-pin), so it can't run under node; what
  // the core does for it is: the pin is registered for the origin before the line opens, and its
  // fingerprint has the QR code's shape.
  test('a computer at home - its own certificate is the only one taken', async () => {
    const s = await server()
    const der = new Uint8Array(Array.from({ length: 300 }, (_, i) => (i * 7) % 256)) // a certificate's bytes, for the shape
    const pin = await Pin.fingerprint(der)
    expect(pin).toMatch(/^[A-Za-z0-9_-]{43}$/) // the shape a QR code's fp has
    expect(pin).toBe(createHash('sha256').update(der).digest('base64url'))
    let installed: Record<string, string> = {}
    Pin.install = (pins) => {
      installed = pins
    }
    const port = new URL(s.origin).port
    const l = link(s.origin, s.token, pin)
    expect(installed[`127.0.0.1:${port}`]).toBe(pin) // before anything went there
    const events = l.incoming()
    expect(await next(events)).toEqual({ kind: 'hello', client: 'c1' })
    expect(await l.call('snapshot')).toEqual({ ok: true })
    l.stop()
    events.cancel()
    expect(Pin.answer(pin, pin) && !Pin.answer(pin, 'A'.repeat(43)) && !Pin.answer(pin, null)).toBe(true)
    Pin.register(s.origin, null)
    expect(installed[`127.0.0.1:${port}`]).toBeUndefined()
  })
})
