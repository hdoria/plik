import { type Http, Http as HttpDefault, queryComponent } from './Http'
import { L } from './L'
import { type JSON, at, deepEqual, encodeJSON, obj, parseJSON } from './Models'
import { Pin } from './Pin'
import { type URI, parseURI } from './URI'

/**
 * A Tucano on a server, as a link gives it: where it is, and how to sign in there.
 *
 *     tucano://connect?url=https://ana.example.com&code=…    (a one-time code: Settings › Phone, `server.js pair`)
 *     tucano://connect?url=https://ana.example.com&token=…   (the server's own token)
 *     https://ana.example.com/?code=… or ?token=…             (the links that sign a browser in)
 *     https://ana.example.com/?invite=…                       (an invite: someone new joins with their name, or, by a
 *                                                              link for several people, with their email first: JoinDesk)
 *     popos://connect?url=https://ana.example.com&invite=…    (the same invite, by the button on its page)
 *
 * A code is good once, for minutes: the app trades it at the server (`redeem`) for a key of this
 * phone's own, which is what it keeps. The server lists its devices and can take any one off.
 *
 * Made as Swift's three inits are: `new Pairing({ origin, token, pin })`, `new Pairing({ origin, code })`,
 * `new Pairing({ origin, invite })`.
 *
 * Addresses are strings here (Kotlin's java.net.URI): an origin is "scheme://host[:port]", nothing after it.
 */
export class Pairing {
  /** https://ana.example.com, nothing after it */
  readonly origin: string
  /** A key to keep as is. */
  readonly token: string | null
  /** A one-time code, to trade for a key. */
  readonly code: string | null
  /** A computer at home: its certificate's fingerprint (Pin). */
  readonly pin: string | null
  /** An invite's code, to trade with a name for a key of one's own (join). */
  readonly invite: string | null

  constructor(f: { origin: string; token?: string | null; code?: string | null; pin?: string | null; invite?: string | null }) {
    this.origin = f.origin
    this.token = f.token ?? null
    this.code = f.code ?? null
    this.pin = f.pin ?? null
    this.invite = f.invite ?? null
  }

  /** What the person sees for it: the address, without the scheme. */
  get name(): string {
    return Pairing.nameOf(this.origin)
  }

  /** Never the token or the code, in a log. */
  toString(): string {
    return `Pairing(${this.name})`
  }

  copy(p: { origin?: string; token?: string | null; code?: string | null; pin?: string | null; invite?: string | null } = {}): Pairing {
    return new Pairing({ ...this, ...p })
  }

  equals(other: unknown): boolean {
    return deepEqual(this, other)
  }

  /** Kotlin's `Pairing.name(of)` (a class can't have a static `name` in JS): the address, without the scheme. */
  static nameOf(of: string): string {
    return of.replace(/^https?:\/\//, '')
  }

  /**
   * A link from anywhere (a QR code, a message, a web page that asks the system to open
   * tucano:// or popos://) is read strictly, as the desktop app does (src/shared/servers.ts): https only, or
   * http on this device's loopback (a server under test); no user or password in the address; a
   * token of the shape the server makes. Anything else is not a pairing.
   *
   * Pasted text may be a whole message ("Seu link: https://…", `<…>`, a "." after it): the first
   * link in it that is a pairing counts, the same rules applied.
   */
  static parse(text: string): Pairing | null {
    const t = text.trim()
    const direct = parseLink(t)
    if (direct !== null) return direct
    for (const l of Pairing.links(t)) {
      const p = parseLink(l)
      if (p !== null) return p
    }
    return null
  }

  /**
   * The tucano://, popos:// and http(s):// links in a text, without the punctuation that closes a sentence
   * or wraps a link ("(…)", "<…>", "“…”").
   */
  static links(text: string): string[] {
    const out: string[] = []
    const re = new RegExp(LINK.source, 'gi')
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      // \b before it, as Java reads a word: a letter, a digit or "_" right before isn't a link's start.
      if (m.index > 0 && isWordChar(text[m.index - 1])) {
        re.lastIndex = m.index + 1
        continue
      }
      let v = m[0]
      let end = v.length
      while (end > 0 && '.,;:!?)]}*'.includes(v[end - 1])) end--
      v = v.slice(0, end)
      out.push(v)
    }
    return out
  }

  /** scheme://host[:port], lowercased, without a default port, or null when it isn't a place this app may go. */
  static origin(of: string | URI): string | null {
    const u = typeof of === 'string' ? parseURI(of) : of
    if (u === null) return null
    const scheme = u.scheme?.toLowerCase()
    if (scheme === undefined) return null
    const host = u.host?.toLowerCase()
    if (host === undefined || host.length === 0) return null
    if (u.rawUserInfo !== null) return null
    const loopback = host === '127.0.0.1' || host === 'localhost'
    if (!(scheme === 'https' || (scheme === 'http' && loopback))) return null
    const port = u.port !== -1 && !(scheme === 'https' && u.port === 443) && !(scheme === 'http' && u.port === 80) ? u.port : -1
    return `${scheme}://${host}${port !== -1 ? ':' + port : ''}`
  }

  /** A key the server made for this phone: a person's (p_…), or a device's from an older pairing (d_…). */
  static isKey(key: string): boolean {
    return KEY.test(key)
  }

  /**
   * Whose Tucano an invite is for, and what it says before anyone joins. `lang`: the language of the server's words.
   * "too-many": the server stopped answering this phone for a while. "moved": the address leads to another one.
   * Null: no one knows, it didn't say. A page of anything else in its place (a hotel's Wi-Fi) says nothing either.
   */
  static async inviteInfo(origin: string, invite: string, options: { lang?: string; http?: Http } = {}): Promise<Pairing.InviteInfo | 'moved' | 'too-many' | null> {
    const url = `${root(origin)}?invite=${queryComponent(invite)}${options.lang === undefined ? '' : `&lang=${options.lang}`}`
    let answer: Answer
    try {
      answer = await send(options.http ?? HttpDefault.default, { method: 'GET', url, headers: { Accept: 'application/json' }, timeout: 15_000 })
    } catch {
      return null
    }
    if (Pairing.moved(answer)) return 'moved'
    if (answer.status === 429) return 'too-many'
    const o = answer.status === 200 ? answer.body : null
    const owner = o === null ? null : string(o, 'owner') // a Tucano always says whose it is
    if (o === null || owner === null) return null
    const invited = Pairing.Invited.of(o)
    const over = string(o, 'role') === null // what the invite gives is said only while it lets someone in
    const several = at(o, 'shared') === true
    const noCode = at(o, 'noCode') === true // an older server never says it
    const shared = !several ? null : over ? 'stopped' : noCode ? 'no-code' : invited
    const codeTo = string(o, 'codeTo') ?? ''
    const own = several ? null : over ? 'stopped' : codeTo === '' ? null : noCode ? 'no-code' : { codeTo, invited }
    return new Pairing.InviteInfo(owner, invited.name, shared, own)
  }

  /** The address leads to another one, where the app doesn't go: what is said here lets someone in. */
  static moved(answer: Pairing.Answer | null): boolean {
    return answer !== null && answer.status >= 300 && answer.status < 400
  }

  /** One step of coming in by email (POST /sign-in, as JSON): what the server answered, or null when nothing came. */
  static async signIn(origin: string, step: Record<string, string>, options: { http?: Http } = {}): Promise<Pairing.Answer | null> {
    try {
      return await send(options.http ?? HttpDefault.default, {
        method: 'POST',
        url: joinPath(origin, 'sign-in'),
        headers: { Accept: 'application/json', 'Content-Type': JSON_TYPE },
        body: encodeJSON(step),
        timeout: 20_000,
      })
    } catch {
      return null
    }
  }

  /** The invite and a name, traded at the server for a key of this person's own (POST /join, as JSON). */
  static async join(origin: string, invite: string, name: string, options: { http?: Http } = {}): Promise<string> {
    const body = encodeJSON({ code: invite, name })
    let answer: Answer
    try {
      answer = await send(options.http ?? HttpDefault.default, {
        method: 'POST',
        url: joinPath(origin, 'join'),
        headers: { Accept: 'application/json', 'Content-Type': JSON_TYPE },
        body,
        timeout: 20_000,
      })
    } catch {
      throw new Pairing.RedeemError.Unreachable()
    }
    if (Pairing.moved(answer)) throw elsewhere()
    const key = answer.body === null ? null : string(answer.body, 'key')
    if (answer.status === 200 && key !== null && Pairing.isKey(key)) return key
    const why = answer.body === null ? null : string(answer.body, 'error')
    if (why !== null && why.length > 0) throw new Pairing.RedeemError.Said(why)
    if (answer.status === 429) throw new Pairing.RedeemError.Said(L.t('Tentativas demais. Espere uns minutos e tente de novo.'))
    const no = answer.body !== null && (answer.status === 400 || answer.status === 410) // a page isn't the server's no
    throw no ? new Pairing.RedeemError.Refused() : new Pairing.RedeemError.Unreachable()
  }

  /** The one-time code, traded at the server for this phone's own key (POST /pair). */
  static async redeem(
    origin: string,
    code: string,
    name: string,
    options: { platform?: string; pin?: string | null; http?: Http } = {},
  ): Promise<string> {
    const pin = options.pin ?? null
    if (pin !== null) Pin.register(origin, pin)
    const body = encodeJSON({ code, name, platform: options.platform ?? 'android' })
    let answer: Answer
    try {
      answer = await send(options.http ?? HttpDefault.default, {
        method: 'POST',
        url: joinPath(origin, 'pair'),
        headers: { 'Content-Type': JSON_TYPE },
        body,
        timeout: 20_000,
      })
    } catch {
      throw new Pairing.RedeemError.Unreachable()
    }
    if (Pairing.moved(answer)) throw elsewhere()
    if (answer.status === 401 || answer.status === 410) throw new Pairing.RedeemError.Refused()
    // Too many wrong or late codes from here: the server stops answering them for ten minutes.
    if (answer.status === 429) throw new Pairing.RedeemError.Said(L.t('Tentativas demais. Espere uns minutos e tente de novo.'))
    const key = answer.body === null ? null : string(answer.body, 'key')
    if (answer.status !== 200 || key === null || !Pairing.isKey(key)) throw new Pairing.RedeemError.Unreachable()
    return key
  }
}

export namespace Pairing {
  export class RedeemError extends Error {
    constructor(message: string) {
      super(message)
      this.name = 'Pairing.RedeemError'
    }

    equals(other: unknown): boolean {
      return other instanceof RedeemError && other.constructor === this.constructor && other.message === this.message
    }

    toString(): string {
      return this.name + (this instanceof RedeemError.Said ? `(${this.why})` : '')
    }
  }

  export namespace RedeemError {
    /** The code was used, is late, or never was. */
    export class Refused extends RedeemError {
      constructor() {
        super('refused')
        this.name = 'Pairing.RedeemError.Refused'
      }
    }

    /** No answer the app could read. */
    export class Unreachable extends RedeemError {
      constructor() {
        super('unreachable')
        this.name = 'Pairing.RedeemError.Unreachable'
      }
    }

    /** The server's own words (an invite: "that name is taken"). */
    export class Said extends RedeemError {
      constructor(readonly why: string) {
        super(why)
        this.name = 'Pairing.RedeemError.Said'
      }
    }
  }

  /** What an invite says to whoever it lets in. */
  export class Invited {
    constructor(
      /** Who invited. */
      readonly by: string | null,
      /** What they come in as, in the server's words. */
      readonly joinsAs: string | null,
      /** The name already filled in (someone invited back). */
      readonly name: string | null,
    ) {}

    static of(o: Record<string, JSON>): Invited {
      const text = (key: string): string | null => string(o, key)?.trim() || null
      return new Invited(text('by'), text('joinsAs'), text('name'))
    }
  }

  /** Whose Tucano an invite is for. */
  export class InviteInfo {
    constructor(
      readonly owner: string,
      /** The name already filled in (someone invited back). */
      readonly name: string | null,
      /**
       * A link for several people: what it says, that it lets no one in anymore, or that the server sends no email
       * now, and so no code. Null: an invite for one.
       */
      readonly shared: Invited | 'no-code' | 'stopped' | null = null,
      /**
       * An invite for one that asks for a code first: the address it goes to, in part, and what the invite says.
       * Or that it lets no one in anymore, or that no code can go now. Null: it asks only for a name, or it is for several people.
       */
      readonly own: { readonly codeTo: string; readonly invited: Invited } | 'no-code' | 'stopped' | null = null,
    ) {}
  }

  /** A status, and the body as a JSON object (null when it isn't one). */
  export interface Answer {
    status: number
    body: Record<string, JSON> | null
  }
}

const LINK = /(tucano|popos|https?):\/\/[^ \t\n\x0B\f\r<>"'“”‘’«»]+/

/** Java's \b: a word is letters, digits and "_" (any script's letters). */
function isWordChar(c: string): boolean {
  return /[0-9_]/.test(c) || c.toLowerCase() !== c.toUpperCase()
}

const INVITE = /^[A-Za-z0-9_-]{16,200}$/
const TOKEN = /^[A-Za-z0-9_-]{16,256}$/
const CODE = /^[A-Za-z0-9_-]{16,64}$/
const PIN = /^[A-Za-z0-9_-]{43}$/
const KEY = /^[pd]_[A-Za-z0-9_-]{20,}$/

function parseLink(text: string): Pairing | null {
  const link = parseURI(text)
  if (link === null) return null
  const query = queryItems(link.rawQuery)
  if (query === null) return null
  const token = query.get('token') ?? null
  const code = query.get('code') ?? null
  const scheme = link.scheme?.toLowerCase() ?? null
  const path = link.rawPath ?? ''
  /** The server a connect link names. */
  const named = (): URI | null => (link.host?.toLowerCase() === 'connect' ? parseURI(query.get('url') ?? '') : null)
  // An invite: the page someone was sent (…/?invite=<code>), on the server's own address, or the
  // button there that opens the app, which names that address.
  const invite = query.get('invite') ?? null
  if (invite !== null && token === null && code === null && (scheme === 'https' || scheme === 'http' || scheme === 'popos')) {
    const page = scheme === 'popos' ? named() : link
    if (page === null || !INVITE.test(invite) || !['', '/'].includes(page.rawPath ?? '')) return null
    const o = Pairing.origin(page)
    return o === null ? null : new Pairing({ origin: o, invite })
  }
  if (token !== null && !TOKEN.test(token)) return null
  if (code !== null && !CODE.test(code)) return null
  if ((token === null) === (code === null)) return null // one or the other
  const pin = query.get('fp') ?? null
  if (pin !== null && !PIN.test(pin)) return null
  const make = (o: string) => (token !== null ? new Pairing({ origin: o, token, pin }) : new Pairing({ origin: o, code, pin }))
  switch (scheme) {
    case 'tucano': {
      const server = named()
      if (server === null) return null
      const o = Pairing.origin(server)
      return o === null ? null : make(o)
    }
    case 'https':
    case 'http': {
      // The browser's link: on the server's own address, at its root.
      if (!(path.length === 0 || path === '/')) return null
      const o = Pairing.origin(link)
      return o === null ? null : make(o)
    }
    default:
      return null
  }
}

/** URLDecoder.decode: "+" is a space, %XX are UTF-8 bytes; a bad escape throws. */
function urlDecode(s: string): string {
  let out = ''
  let i = 0
  while (i < s.length) {
    const c = s[i]
    if (c === '+') {
      out += ' '
      i++
    } else if (c === '%') {
      const bytes: number[] = []
      while (i < s.length && s[i] === '%') {
        if (i + 2 >= s.length) throw new Error('Incomplete trailing escape (%) pattern')
        const h = s.slice(i + 1, i + 3)
        if (!/^[0-9A-Fa-f]{2}$/.test(h)) throw new Error('Illegal hex characters in escape (%) pattern')
        bytes.push(parseInt(h, 16))
        i += 3
      }
      out += decodeUtf8(bytes)
    } else {
      out += c
      i++
    }
  }
  return out
}

function decodeUtf8(bytes: number[]): string {
  let out = ''
  let i = 0
  while (i < bytes.length) {
    const b = bytes[i]
    let need = 0
    let cp = 0
    let min = 0
    if (b < 0x80) {
      out += String.fromCharCode(b)
      i++
      continue
    } else if (b >= 0xc2 && b <= 0xdf) {
      need = 1; cp = b & 0x1f; min = 0x80
    } else if (b >= 0xe0 && b <= 0xef) {
      need = 2; cp = b & 0x0f; min = 0x800
    } else if (b >= 0xf0 && b <= 0xf4) {
      need = 3; cp = b & 0x07; min = 0x10000
    } else {
      out += '�'
      i++
      continue
    }
    let j = 1
    for (; j <= need; j++) {
      const c = bytes[i + j]
      if (c === undefined || (c & 0xc0) !== 0x80) break
      cp = (cp << 6) | (c & 0x3f)
    }
    if (j <= need || cp < min || (cp >= 0xd800 && cp <= 0xdfff) || cp > 0x10ffff) {
      out += '�'
      i += Math.max(1, j)
      continue
    }
    out += String.fromCodePoint(cp)
    i += need + 1
  }
  return out
}

/** The query's items, decoded, the first of each name (as URLComponents.queryItems: a "+" stays a "+"). */
function queryItems(raw: string | null): Map<string, string> | null {
  const out = new Map<string, string>()
  if (raw === null) return out
  const decode = (s: string) => urlDecode(s.split('+').join('%2B'))
  try {
    for (const part of raw.split('&')) {
      const eq = part.indexOf('=')
      const name = decode(eq < 0 ? part : part.slice(0, eq))
      if (!out.has(name)) out.set(name, eq < 0 ? '' : decode(part.slice(eq + 1)))
    }
  } catch {
    return null
  }
  return out
}

const JSON_TYPE = 'application/json; charset=utf-8'

type Answer = Pairing.Answer

const elsewhere = (): Pairing.RedeemError =>
  new Pairing.RedeemError.Said(L.t('O endereço deste link leva a outro lugar, e o app não segue para lá. Peça um link com o endereço certo, ou tente em outra rede.'))

/**
 * A request's status and its body as a JSON object (null when it isn't one). Throws on no answer at all. It stays at the
 * link's address, as the desktop app does (src/main/server-door.ts), and nothing a redirect says is read.
 */
async function send(http: Http, req: Parameters<Http['request']>[0]): Promise<Answer> {
  const r = await http.request({ ...req, redirect: 'manual' })
  if (Pairing.moved({ status: r.status, body: null })) return { status: r.status, body: null }
  let parsed: JSON | null = null
  try {
    parsed = parseJSON(r.text)
  } catch {
    parsed = null
  }
  return { status: r.status, body: obj(parsed) ?? null }
}

function string(o: Record<string, JSON>, key: string): string | null {
  const v = at(o, key)
  return typeof v === 'string' ? v : null
}

/** The origin's root, its path "/" and no query (as HttpUrl's encodedPath("/").query(null)). */
function root(origin: string): string {
  const u = parseURI(origin)
  if (u === null || u.scheme === null || u.rawAuthority === null) return origin.replace(/\/+$/, '') + '/'
  return `${u.scheme.toLowerCase()}://${u.rawAuthority}/`
}

/** origin/<path>, as URL.appendingPathComponent. */
function joinPath(origin: string, path: string): string {
  return origin.replace(/\/+$/, '') + '/' + path
}
