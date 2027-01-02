import { type Http, type HttpBody, type HttpRequest, type HttpResponse, type HttpStream, Http as HttpDefault, queryComponent } from './Http'
import { CancellationError, delay, L } from './L'
import { type SignInEnd, SignInReturn } from './Connections'
import { type DecodableLike, type JSON, at, decoder, encodeJSON, obj, parseJSON, plain } from './Models'
import { LineWait } from './LineWait'
import { NotSaved, type OpenFile } from './OpenFile'
import { Pairing } from './Pairing'
import { Pin } from './Pin'
import { Served } from './Served'
import { Incoming, Lines, Request, SSEParser } from './Wire'

type Visit = { stopped: boolean; queued: boolean; signedOut: () => void }

/**
 * The line to a Tucano on a server, as its own page talks to it (src/server): the core's events
 * come down GET /events, requests go up POST /rpc?c=<connection>, their answers come down the
 * stream. Signed in with the server's cookie. A line that goes quiet (the phone slept, the network
 * changed) is noticed by the beat the server sends every 25 s, and opened again.
 *
 * pin: the certificate's fingerprint, for a computer at home (Pin); null for a server with a real certificate.
 *
 * What comes down (Kotlin's `incoming(): Flow<Incoming>`), two ways, both reading the same line:
 *
 *     const events = link.incoming()               // a Channel: for await (const i of events) …, or await events.receive()
 *     events.cancel()                              // no one reads any more: the line closes
 *
 *     const stop = link.incoming((i) => handle(i)) // each one handed over in order (awaited if it returns a promise)
 *     stop()                                       // the same as cancelling
 *
 * Calling incoming() again opens a new line for the new reader (the old one hears no more).
 * Breaking out of a `for await` cancels it too.
 */
export class Link {
  /** How long an attempt to open the line waits for the server's answer, in milliseconds. */
  static readonly OPENING = 15_000
  /** How long a call waits for its answer, in milliseconds, while nothing says it is on its way. */
  static readonly ANSWER = 60_000
  /**
   * The same for a call that takes the server longer. A draft may wait for its turn behind every
   * other answer of a subscription (waitLimit in src/core/ai/call-time.ts), then for its own time.
   */
  private static readonly LONGER: Readonly<Record<string, number>> = { draftAgent: 600_000 }

  /**
   * The most a line's text grows to, in characters, where the platform keeps all of it (React
   * Native), before the line is ended and opened again. It counts from the snapshot every line
   * starts with, which can be bigger than this by itself, and the line ends only where nothing
   * is cut: between events, with no answer still to come.
   */
  static readonly HELD = 8 * 1024 * 1024

  /**
   * Coming back to the app: whether the line it had is taken for dead without asking. Away for
   * more than a moment, the system froze it; quiet for longer than the server's beat (25 s), it
   * is dead already. In seconds.
   */
  static stale(away: number, quiet: number): boolean {
    return away > 5 || quiet > 25
  }

  /** A computer at home (pinned): reached on its Wi-Fi only, or not at all. */
  private readonly home: boolean
  private client: string | null = null
  private seq = 0
  private readonly waiting = new Map<number, Deferred<JSON | null>>()
  private stream: AbortController | null = null
  private heard = now()
  /** Since when this line is good. Null: it said no hello yet. */
  private helloAt: number | null = null
  private readonly wait = new LineWait()
  /** What goes on while there is no line. `refused`: the wait of a key the server no longer takes. */
  private doing: 'opening' | 'waiting' | 'refused' = 'opening'
  /** When the last try began, by the phone's date: the other clock stops while the phone sleeps. */
  private triedAt = 0
  /** Which network the phone was last said to be on. Null: none. */
  private onNetwork: string | null = null
  /** When a piece of a large answer last came down. Whatever else is asked comes behind it. */
  private movedAt = -Infinity
  /** When the server last said that this line's snapshot waits its turn there. */
  private waitedAt = -Infinity
  private channel: Channel<Incoming> | null = null
  private visit?: Visit
  /** Which run() is the current one: an old one, cancelled, leaves the state alone. */
  private generation = 0
  /** Requests for a snapshot, whose answer is marked in the stream (Synced). */
  private readonly snapshots = new Set<number>()
  /** What the server answers, by the last state this line brought. Null: none came yet. */
  private served: Served | null = null
  private readonly base: string
  private readonly given: Http | null

  constructor(
    readonly origin: string,
    private readonly token: string,
    pin: string | null = null,
    private readonly opening: number = Link.OPENING,
    http?: Http,
    private readonly patience: number = Link.ANSWER,
  ) {
    this.home = pin !== null
    this.base = origin.replace(/\/+$/, '') + '/'
    this.given = http ?? null
    // The certificate the computer at home must show, before anything goes there.
    if (pin !== null) Pin.register(origin, pin)
  }

  /** The Http it was given, or the app's (Http.default) as it is now. */
  private get http(): Http {
    return this.given ?? HttpDefault.default
  }

  /** Everything that comes down, for as long as it's read (once). Reconnects on its own. */
  incoming(): Channel<Incoming>
  incoming(handler: (incoming: Incoming) => void | Promise<void>, lateSignOut?: () => void): () => void
  incoming(handler?: (incoming: Incoming) => void | Promise<void>, lateSignOut?: () => void): Channel<Incoming> | (() => void) {
    const ch = new Channel<Incoming>()
    this.stream?.abort()
    this.channel = ch
    const visit = lateSignOut ? { stopped: false, queued: false, signedOut: lateSignOut } : undefined
    this.visit = visit
    this.generation += 1
    this.wait.startOver()
    this.start(this.generation)
    // No one reads it any more: the line closes (only if it's still this one's).
    ch.onClose = () => {
      const current = this.channel === ch
      if (current) this.channel = null
      if (current) this.stop()
    }
    if (handler === undefined) return ch
    void (async () => {
      try {
        for await (const i of ch) {
          if (visit && i.kind === 'notify' && i.body === 'signed-out') visit.queued = false
          if (!visit?.stopped) await handler(i)
        }
      } catch {
        ch.cancel()
      }
    })()
    return () => {
      if (visit && !ch.isClosed && this.channel === ch) {
        visit.stopped = true
        if (visit.queued) visit.signedOut()
      }
      ch.cancel()
    }
  }

  /**
   * Opens the line again now, on the same stream: when the app comes back after a while, the
   * line it had is likely dead, and waiting for the watchdog leaves a minute of stale screens.
   */
  reconnect(): void {
    this.wait.startOver()
    this.openAgain(0)
  }

  /**
   * The person came back to the app, and what it has may be old. True: the line is good, and the state can be asked for on
   * it. False: the state comes with the next line. `away`: for how long the app was out of sight, in seconds; null when it
   * never was (a system alert over it), and then nothing is hurried.
   *
   * A try that is on its way is left alone, unless the system may have frozen it: the time it spent with the app out of
   * sight is at most its own age. A wait is cut short, but not the one of a key that the server refused: it did answer.
   */
  comeBack(away: number | null): boolean {
    if (this.channel === null) return false
    if (this.client !== null) {
      if (!Link.stale(away ?? 0, this.quiet())) return true
      this.reconnect()
      return false
    }
    if (away === null) return false
    if (this.doing === 'waiting') this.hurry()
    else if (this.doing === 'opening' && Link.stale(Math.min(away, this.tried()), 0)) this.openAgain(0)
    return false
  }

  /**
   * Which network the phone is on now, as the system says it; null: none. One that came back, or another one, cuts a wait
   * short, as the person coming back to the app does. Nothing else is touched. A try on its way may be going by this very
   * network, and an open line that lost its own falls by itself. The server that refused the key did answer.
   */
  network(now: string | null): void {
    const back = now !== null && now !== this.onNetwork
    this.onNetwork = now
    if (back && this.doing === 'waiting') this.hurry()
  }

  /** Cuts the wait there is short. */
  private hurry(): void {
    this.openAgain(this.wait.cutShort(this.tried()))
  }

  /** How long ago the last try began, in seconds. */
  private tried(): number {
    return (Date.now() - this.triedAt) / 1000
  }

  /**
   * The server no longer has the line that a request named (410): a new one, after the wait of any line that ended. The
   * answer may come late, when that line has ended already and another is on its way.
   */
  private gone(client: string): void {
    if (this.client === client) this.openAgain(this.wait.after(this.lasted(), true))
  }

  /** `pause`: how long to wait first, in seconds. */
  private openAgain(pause: number): void {
    if (this.stream === null) return // stopped: what comes late opens no line
    this.stream.abort()
    if (pause > 0) this.send(this.generation, { kind: 'down' })
    this.doing = pause > 0 ? 'waiting' : 'opening'
    this.client = null
    this.failAll(new Link.Failure.Offline())
    this.generation += 1
    this.start(this.generation, pause)
    // The connections it kept may be as dead as the line (the phone slept, the network or a VPN
    // changed under them): the new line opens on a new one, not on one that never answers.
    this.http.evictAll?.()
  }

  /** How long since the server last said anything on the line, in seconds. */
  quiet(): number {
    return this.client === null ? Infinity : this.quietFor()
  }

  /**
   * The conversation this phone has open (or null): the server keeps it read and its
   * notifications quiet, as for its own page. False when the server didn't take it: it no longer
   * has this line (410), or didn't answer in time (now: within 5 s). Coming back to the app, that
   * is the sign to open a new line now instead of waiting for the watchdog. An answer about a line
   * that ended meanwhile is no such sign: another is on its way, or here.
   */
  async viewing(conversationId: string | null, now = false): Promise<boolean> {
    const client = this.client
    if (client === null) return false
    const url = this.base + 'viewing?c=' + queryComponent(client)
    const body = encodeJSON({ conversationId })
    try {
      const r = await this.ask({
        method: 'POST',
        url,
        headers: { 'Content-Type': JSON_TYPE },
        body,
        timeout: now ? 5_000 : 20_000,
      })
      return r.status === 204 || this.client !== client
    } catch {
      return this.client !== client
    }
  }

  stop(): void {
    this.stream?.abort()
    this.stream = null
    this.visit = undefined
    this.generation += 1
    this.client = null
    this.failAll(new Link.Failure.Offline())
  }

  private start(g: number, pause = 0): void {
    const stream = new AbortController()
    this.stream = stream
    this.run(g, stream.signal, pause).catch(() => {})
  }

  private async run(g: number, signal: AbortSignal, first: number): Promise<void> {
    if (first > 0) await delay(first * 1000, signal)
    while (!signal.aborted && this.current(g)) {
      // A computer at home that hasn't answered in a few seconds is out of reach (another
      // Wi-Fi, asleep): said, so the app shows it, while this attempt goes on.
      const slow = this.home ? setTimeout(() => this.stillConnecting(g), 10_000) : null
      this.helloAt = null
      this.doing = 'opening'
      this.triedAt = Date.now()
      let signedOut = false
      let closed = false
      try {
        await this.listen(g, signal)
        closed = true
      } catch (e) {
        if (signal.aborted || e instanceof CancellationError) return
        signedOut = e instanceof Link.Failure.SignedOut
      } finally {
        if (slow !== null) clearTimeout(slow)
      }
      if (g !== this.generation) return
      const pause = signedOut ? 30 : this.wait.after(this.lasted(), closed)
      // Said, so the app stops showing "connecting" to a server it can't reach.
      if (signedOut) this.send(g, { kind: 'notify', title: '', body: 'signed-out', conversationId: null })
      else if (pause > 0) this.send(g, { kind: 'down' })
      // Before the wait: no answer comes down a line that ended, and nothing goes on it any more.
      this.client = null
      this.doing = signedOut ? 'refused' : 'waiting'
      this.failAll(new Link.Failure.Offline())
      if (pause > 0) await delay(pause * 1000, signal)
    }
  }

  /** How long this line has been good for, in seconds. Null: it said no hello. */
  private lasted(): number | null {
    return this.helloAt === null ? null : (now() - this.helloAt) / 1000
  }

  private current(g: number): boolean {
    return g === this.generation
  }

  private send(g: number, incoming: Incoming): void {
    if (g === this.generation) this.channel?.trySend(incoming)
  }

  private stillConnecting(g: number): void {
    if (this.client === null) this.send(g, { kind: 'down' })
  }

  private async listen(g: number, signal: AbortSignal): Promise<void> {
    // The line is closed when its run is cancelled (a read on it doesn't notice by itself).
    const call = new AbortController()
    const visit = this.visit
    // Keep only the bounded wait for headers. Never read an old line after a switch.
    const closer = () => { if (!visit?.stopped || response !== null) call.abort() }
    signal.addEventListener('abort', closer, { once: true })
    // An attempt on a path that swallows it (a VPN still waking, a network that just changed)
    // is dropped and made again, instead of being waited on while the app shows what it had.
    const deadline = setTimeout(() => call.abort(), this.opening)
    let response: HttpStream | null = null
    let watchdog: ReturnType<typeof setInterval> | null = null
    let idle: ReturnType<typeof setTimeout> | null = null
    try {
      response = await this.http.stream({
        url: this.base + 'events',
        ...this.signed({ Accept: 'text/event-stream' }),
        signal: call.signal,
      })
      clearTimeout(deadline)
      if (visit?.stopped) {
        if (response.status === 401 && !call.signal.aborted) visit.signedOut()
        return
      }
      if (!this.current(g)) return
      if (response.status === 401) {
        if (visit) visit.queued = true
        throw new Link.Failure.SignedOut()
      }
      if (response.status !== 200) throw new Link.Failure.Offline()
      this.heard = now()
      watchdog = setInterval(() => {
        if (this.quietFor() > 60) {
          call.abort() // the line died without closing: open it again
          if (watchdog !== null) clearInterval(watchdog)
        }
      }, 10_000)
      // A line that gets nothing gives up in under a minute, not an hour: the server beats every
      // 25 s, so a line that's open never goes this long without a word.
      const quietLimit = () => {
        if (idle !== null) clearTimeout(idle)
        idle = setTimeout(() => call.abort(), 45_000)
      }
      quietLimit()
      await this.read(g, response, quietLimit)
    } finally {
      clearTimeout(deadline)
      if (watchdog !== null) clearInterval(watchdog)
      if (idle !== null) clearTimeout(idle)
      signal.removeEventListener('abort', closer)
      response?.close()
    }
  }

  private async read(g: number, response: HttpStream, onBytes: () => void): Promise<void> {
    const parser = new SSEParser()
    const lines = new Lines()
    // What the platform held when the line's first snapshot had come: HELD counts from there.
    let base: number | null = null
    // Whether the last line read ended an event: none is half read.
    let whole = true
    const line = (raw: string) => {
      whole = raw.length === 0
      const item = parser.feed(raw)
      if (item === null) return
      const incoming = Incoming.parse(item.event, item.data)
      if (g !== this.generation) throw new CancellationError('an old line')
      this.heard = now()
      if (item.event === 'wait') this.waitedAt = this.heard
      if (incoming === null) return
      switch (incoming.kind) {
        case 'hello':
          this.client = incoming.client
          this.helloAt = now()
          this.served = null // it may be another version by now
          this.channel?.trySend(incoming)
          break
        case 'response': {
          const d = this.waiting.get(incoming.id)
          if (d !== undefined) {
            this.waiting.delete(incoming.id)
            if (incoming.error !== null) d.reject(new Link.Failure.Refused(incoming.error, incoming.code ?? null))
            else d.resolve(incoming.result)
          }
          if (this.snapshots.delete(incoming.id)) {
            if (incoming.error === null) {
              this.served = Served.of(incoming.result)
              base ??= response.held?.() ?? 0
            }
            this.channel?.trySend({ kind: 'synced' })
          }
          break
        }
        default:
          this.channel?.trySend(incoming)
      }
    }
    while (true) {
      const piece = await response.read()
      if (piece === null) {
        // The last line, without its newline (okio's readUtf8Line gives it too).
        const last = lines.end()
        if (last !== null) line(last)
        return
      }
      onBytes()
      lines.feed(piece, line)
      // A large answer is one line, which can take minutes on a slow connection: its pieces say the
      // line is alive, and that what was asked is on its way.
      if (lines.unfinished >= LARGE && g === this.generation) this.heard = this.movedAt = now()
      // The platform holds too much of this line: it ends here, where nothing is cut, and run() opens another.
      if (whole && lines.unfinished === 0 && this.waiting.size === 0 && (response.held?.() ?? 0) - (base ?? 0) > Link.HELD) {
        // What is asked from now on waits for that one: on this line, its answer would never come.
        if (this.current(g)) this.client = null
        return
      }
    }
  }

  private quietFor(): number {
    return (now() - this.heard) / 1000
  }

  private failAll(failure: Link.Failure): void {
    const all = [...this.waiting.values()]
    this.waiting.clear()
    this.snapshots.clear()
    for (const d of all) d.reject(failure)
  }

  /**
   * A method of the core (src/shared/rpc.ts Api), its answer as JSON (null: it answered nothing).
   * With a type, its answer as one of the app's types: `link.call("snapshot", Snapshot)`,
   * `link.call("wikiPage", { title }, WikiPage)`; an empty answer is then refused.
   */
  call(method: string, params?: Record<string, JSON>): Promise<JSON | null>
  call<T>(method: string, type: DecodableLike<T>): Promise<T>
  call<T>(method: string, params: Record<string, JSON>, type: DecodableLike<T>): Promise<T>
  async call<T>(method: string, a?: Record<string, JSON> | DecodableLike<T>, b?: DecodableLike<T>): Promise<JSON | null | T> {
    let params: Record<string, JSON> = {}
    let type: DecodableLike<T> | undefined = b
    if (a !== undefined) {
      if (typeof a === 'function' || typeof (a as { decode?: unknown }).decode === 'function') type = a as DecodableLike<T>
      else params = a as Record<string, JSON>
    }
    const json = await this.callJSON(method, params)
    if (type === undefined) return json
    if (json === null) throw new Link.Failure.Refused(L.t('vazio'))
    return decoder(type)(json)
  }

  private async callJSON(method: string, params: Record<string, JSON>): Promise<JSON | null> {
    const reader = this.channel
    try {
      return await this.post(method, params, reader)
    } catch (e) {
      // Files a person let some agents have wait for the new line's state, which says who the message calls now: whoever
      // sent it checks it again.
      if (!(e instanceof Link.Failure.Gone) || params.shareFiles === true) throw e
      // The line it named was gone (the app slept): it never reached the core, so once more
      // on the new line is safe.
      try {
        return await this.post(method, params, reader)
      } catch (e2) {
        if (e2 instanceof Link.Failure.Gone) throw new Link.Failure.Offline()
        throw e2
      }
    }
  }

  private async post(method: string, params: Record<string, JSON>, reader: Channel<Incoming> | null): Promise<JSON | null> {
    for (let i = 0; i < 50; i++) {
      if (reader && reader !== this.channel) throw new Link.Failure.Offline()
      if (this.client !== null) break
      // Files a person let some agents have go only on the line whose state said who the message calls.
      if (params.shareFiles === true) throw new Link.Failure.Gone()
      await delay(100)
    }
    const answer = new Deferred<JSON | null>()
    const client = this.client
    if (client === null || (reader && reader !== this.channel)) throw new Link.Failure.Offline()
    // Not answered on this server: said here, without asking, as on the page (rpc.ts). Its state always is.
    if (method !== 'snapshot' && this.served?.all(method) === false) throw new Link.Failure.Refused(L.t('Isso ainda não está disponível neste servidor.'))
    this.seq += 1
    const id = this.seq
    if (method === 'snapshot') this.snapshots.add(id)
    this.waiting.set(id, answer)
    const url = this.base + 'rpc?c=' + queryComponent(client)
    const body = new Request(id, method, Object.keys(params).length === 0 ? null : params).encode()
    const post = new AbortController()
    const visit = this.visit
    void (async () => {
      try {
        const r = await this.ask({
          method: 'POST',
          url,
          headers: { 'Content-Type': JSON_TYPE },
          body,
          timeout: 30_000,
          signal: post.signal,
        })
        const status = r.status
        if (visit?.stopped) {
          if (status === 401) visit.signedOut()
          return
        }
        // 410: the line this request named is gone (the app slept): open a new one.
        if (status === 410) {
          this.answer(id, new Link.Failure.Gone())
          this.gone(client)
          return
        }
        if (status !== 204 && status !== 200) this.answer(id, status === 401 ? new Link.Failure.SignedOut() : new Link.Failure.Offline())
      } catch {
        this.answer(id, new Link.Failure.Offline())
      }
    })()
    const asked = now()
    const patience = Link.LONGER[method] ?? this.patience
    const giveUp = () => {
      if (!this.waiting.has(id)) return // answered, or its line ended
      const last = Math.max(asked, this.movedAt, method === 'snapshot' ? this.waitedAt : asked)
      const left = last + patience - now()
      if (left > 0) {
        unref(setTimeout(giveUp, left))
        return
      }
      post.abort() // not left to land later, after the person was told it didn't
      this.snapshots.delete(id)
      this.answer(id, new Link.Failure.Timeout())
    }
    unref(setTimeout(giveUp, patience))
    return answer.promise
  }

  /**
   * A file of the server's (an artifact, a cited file), signed in with the cookie. `Offline`: the network lost it, or the
   * server couldn't give it just now, and asked for again it may come. Any other failure is the server's no.
   */
  async fetch(path: string, signal?: AbortSignal): Promise<Uint8Array> {
    let r: HttpResponse
    try {
      const url = new URL(path, this.base).toString()
      r = await this.ask({ method: 'GET', url, as: 'bytes', timeout: 3_600_000, quiet: this.opening, signal })
    } catch {
      throw new Link.Failure.Offline()
    }
    if (r.status === 200) return r.bytes
    if (r.status === 401) throw new Link.Failure.SignedOut()
    throw r.status >= 500 || PASSING.has(r.status) ? new Link.Failure.Offline() : new Link.Failure.Refused(`HTTP ${r.status}`, String(r.status))
  }

  /**
   * An open file asked for again, to be saved: what the app keeps of it doesn't say who may read it now. A minute in which
   * nothing of it comes ends it, however long the whole of it takes.
   */
  async bring(file: OpenFile, signal?: AbortSignal): Promise<Uint8Array> {
    let r: HttpResponse
    try {
      r = await this.ask({ method: 'GET', url: this.base + file.path, as: 'bytes', timeout: 3_600_000, quiet: 60_000, signal })
    } catch {
      throw new NotSaved('offline')
    }
    const no = NotSaved.of(r.status)
    if (no !== null) throw no
    return r.bytes
  }

  /**
   * A file up to the server (POST /upload): for a message it lands in ~/Enviados, where the
   * agents find it. Returns where it landed.
   */
  async upload(data: HttpBody, name: string, forMessage: boolean): Promise<string> {
    let url = this.base + 'upload?name=' + queryComponent(name)
    if (forMessage) url += '&for=message'
    const r = await this.ask({
      method: 'POST',
      url,
      headers: { 'Content-Type': 'application/octet-stream' },
      body: data,
      timeout: 600_000,
    })
    if (r.status === 413) throw new Link.Failure.Refused(L.t('O arquivo passa de 1 GB.'))
    let path: string | null = null
    if (r.status === 200) {
      let parsed: JSON | null = null
      try {
        parsed = parseJSON(r.text)
      } catch {
        parsed = null
      }
      path = plain(at(obj(parsed), 'path')) ?? null
    }
    if (path === null) throw new Link.Failure.Refused(L.t('Não consegui enviar o arquivo.'))
    return path
  }

  /**
   * Finishes a service's sign-in that came back by the browser, with this phone's key. Only on the server it was
   * started on; the server trades the code with the service meanwhile, and the code goes in no error of ours.
   */
  async finishSignIn(back: SignInReturn, language: string): Promise<SignInEnd> {
    if (Pairing.origin(this.origin) !== back.origin) return { kind: 'inDoubt' }
    try {
      const r = await this.ask({
        method: 'GET',
        url: this.base + SignInReturn.path(back),
        headers: { Accept: 'application/json', 'Accept-Language': language },
        timeout: 60_000,
      })
      return SignInReturn.finished(r.status, r.text)
    } catch {
      return { kind: 'inDoubt' }
    }
  }

  private answer(id: number, failure: Link.Failure): void {
    const d = this.waiting.get(id)
    if (d === undefined) return
    this.waiting.delete(id)
    d.reject(failure)
  }

  private ask({ headers, ...req }: Omit<HttpRequest, 'redirect'>): Promise<HttpResponse> {
    return this.http.request({ ...req, ...this.signed(headers) })
  }

  /** With the person's key, which goes to this address, and to none that a redirect points to. */
  private signed(headers?: Record<string, string>) {
    return { headers: { Cookie: `tucano=${this.token}`, ...headers }, redirect: 'manual' as const }
  }
}

export namespace Link {
  export class Failure extends Error {
    constructor(message: string) {
      super(message)
      this.name = 'Link.Failure'
    }

    equals(other: unknown): boolean {
      return other instanceof Failure && other.constructor === this.constructor && other.message === this.message
    }

    toString(): string {
      return this.name + (this instanceof Failure.Refused ? `(${this.why})` : '')
    }
  }

  export namespace Failure {
    export class Offline extends Failure {
      constructor() {
        super('offline')
        this.name = 'Link.Failure.Offline'
      }
    }

    export class Refused extends Failure {
      /** An answer came: `refused` (InviteDesk.ts) says whether it is a no. */
      readonly offline = false
      /** `code`: which refusal it is, when the app does something about it. */
      constructor(readonly why: string, readonly code: string | null = null) {
        super(why)
        this.name = 'Link.Failure.Refused'
      }
    }

    export class Timeout extends Failure {
      constructor() {
        super('timeout')
        this.name = 'Link.Failure.Timeout'
      }
    }

    export class SignedOut extends Failure {
      constructor() {
        super('signed out')
        this.name = 'Link.Failure.SignedOut'
      }
    }

    export class Gone extends Failure {
      constructor() {
        super('gone')
        this.name = 'Link.Failure.Gone'
      }
    }
  }
}

/** From how much of an unfinished line, in characters, it is a large answer on its way. */
const LARGE = 16 * 1024

/** Refusals that end by themselves, as the server's own mistakes do. */
const PASSING = new Set([408, 425, 429])

const JSON_TYPE = 'application/json; charset=utf-8'

/** A monotonic clock, in milliseconds (System.nanoTime). */
function now(): number {
  const p = (globalThis as { performance?: { now(): number } }).performance
  return p !== undefined ? p.now() : Date.now()
}

/** A timer that doesn't keep node running by itself (in React Native, a no-op). */
function unref(t: ReturnType<typeof setTimeout>): void {
  ;(t as unknown as { unref?: () => void }).unref?.()
}

/** A promise to settle later, once (CompletableDeferred). */
class Deferred<T> {
  readonly promise: Promise<T>
  resolve!: (v: T) => void
  reject!: (e: unknown) => void

  constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolve = resolve
      this.reject = reject
    })
    // A failure no one waits on any more isn't an unhandled rejection.
    this.promise.catch(() => {})
  }
}

/** What a channel's receive throws once it's closed. */
export class ClosedError extends Error {
  constructor() {
    super('closed')
    this.name = 'ClosedError'
  }
}

/**
 * What comes down, kept until it's read (Kotlin's Channel(UNLIMITED)): `receive()` the next, or
 * `for await` over it. `cancel()` closes it, and the line with it.
 */
export class Channel<T> implements AsyncIterable<T> {
  private readonly items: T[] = []
  private readonly waiters: { resolve: (v: T) => void; reject: (e: unknown) => void }[] = []
  private closed = false
  /** Called once, when it's closed. */
  onClose: (() => void) | null = null

  get isClosed(): boolean {
    return this.closed
  }

  /** Hands one over; false when it's closed. */
  trySend(item: T): boolean {
    if (this.closed) return false
    const w = this.waiters.shift()
    if (w !== undefined) w.resolve(item)
    else this.items.push(item)
    return true
  }

  /** The next one, waiting for it. Throws ClosedError once it's closed. */
  receive(): Promise<T> {
    if (this.items.length > 0) return Promise.resolve(this.items.shift()!)
    if (this.closed) return Promise.reject(new ClosedError())
    return new Promise<T>((resolve, reject) => this.waiters.push({ resolve, reject }))
  }

  /** No one reads it any more. */
  cancel(): void {
    if (this.closed) return
    this.closed = true
    this.items.length = 0
    for (const w of this.waiters.splice(0)) w.reject(new ClosedError())
    const f = this.onClose
    this.onClose = null
    f?.()
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: async (): Promise<IteratorResult<T>> => {
        try {
          return { value: await this.receive(), done: false }
        } catch (e) {
          if (e instanceof ClosedError) return { value: undefined, done: true }
          throw e
        }
      },
      return: async (): Promise<IteratorResult<T>> => {
        this.cancel()
        return { value: undefined, done: true }
      },
    }
  }
}
