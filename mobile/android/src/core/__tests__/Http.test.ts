import { afterEach, describe, expect, test, vi } from 'vitest'
import { phoneHttp, queryComponent, xhrHttp } from '../Http'

/**
 * Not a Kotlin test: React Native's XMLHttpRequest, as RN drives it (readyState 2 with the status,
 * then 3 with a growing responseText, then 4), so xhrHttp's stream can be checked under node.
 */
class FakeXHR {
  static last: FakeXHR | null = null
  readyState = 0
  status = 0
  responseText = ''
  response: unknown = ''
  responseType = ''
  timeout = 0
  headers: Record<string, string> = {}
  sent: unknown = undefined
  onreadystatechange: (() => void) | null = null
  onprogress: (() => void) | null = null
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  ontimeout: (() => void) | null = null
  onabort: (() => void) | null = null

  open(_method: string, _url: string) {
    FakeXHR.last = this
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v
  }
  send(body?: unknown) {
    this.sent = body
  }
  abort() {
    this.readyState = 4
    this.status = 0
    this.onreadystatechange?.()
    this.onabort?.()
  }
  // the server's side
  headersIn(status: number) {
    this.status = status
    this.readyState = 2
    this.onreadystatechange?.()
  }
  more(text: string) {
    this.responseText += text
    this.readyState = 3
    this.onreadystatechange?.()
    this.onprogress?.()
  }
  done() {
    this.readyState = 4
    this.response = this.responseText
    this.onreadystatechange?.()
    this.onload?.()
  }
}

describe('xhrHttp', () => {
  const g = globalThis as { XMLHttpRequest?: unknown }
  afterEach(() => {
    delete g.XMLHttpRequest
  })

  test('a stream comes down in the pieces the growing responseText adds', async () => {
    g.XMLHttpRequest = FakeXHR
    const opening = xhrHttp.stream({ url: 'https://x/events', headers: { Cookie: 'tucano=k' } })
    const x = FakeXHR.last!
    expect(x.headers.Cookie).toBe('tucano=k')
    x.headersIn(200)
    const s = await opening
    expect(s.status).toBe(200)
    x.more('event: hello\ndata: c1\n')
    x.more('\n')
    expect(await s.read()).toBe('event: hello\ndata: c1\n')
    expect(await s.read()).toBe('\n')
    x.done()
    expect(await s.read()).toBeNull()
  })

  test('a long stream is never ended where it stands: it says how much is held, and keeps coming', async () => {
    g.XMLHttpRequest = FakeXHR
    const opening = xhrHttp.stream({ url: 'https://x/events' })
    const x = FakeXHR.last!
    x.headersIn(200)
    const s = await opening
    // One answer bigger than what a line should hold, as it comes: in pieces, its end still to come.
    const piece = 'x'.repeat(3 * 1024 * 1024)
    for (let i = 0; i < 3; i++) {
      x.more(piece)
      expect(await s.read()).toBe(piece)
    }
    expect(s.held?.()).toBe(9 * 1024 * 1024)
    x.more('"}\n\n')
    expect(await s.read()).toBe('"}\n\n')
  })

  test('an aborted stream fails the read waiting on it', async () => {
    g.XMLHttpRequest = FakeXHR
    const ac = new AbortController()
    const opening = xhrHttp.stream({ url: 'https://x/events', signal: ac.signal })
    FakeXHR.last!.headersIn(200)
    const s = await opening
    const reading = s.read()
    ac.abort()
    await expect(reading).rejects.toThrow()
  })

  test('a request answers with its status and body', async () => {
    g.XMLHttpRequest = FakeXHR
    const r = xhrHttp.request({ method: 'POST', url: 'https://x/rpc', body: '{}', timeout: 30_000 })
    const x = FakeXHR.last!
    expect(x.sent).toBe('{}')
    expect(x.timeout).toBe(30_000)
    x.status = 204
    x.done()
    expect((await r).status).toBe(204)
  })

  test('a request with a quiet limit goes on for as long as something comes, and is given up when nothing does', async () => {
    vi.useFakeTimers()
    try {
      g.XMLHttpRequest = FakeXHR
      const asked = { url: 'https://x/artifact/a/big.png', quiet: 15_000 }
      const slow = xhrHttp.request(asked)
      const x = FakeXHR.last!
      x.headersIn(200)
      for (let i = 0; i < 10; i++) {
        vi.advanceTimersByTime(14_000)
        x.more('x')
      }
      x.done()
      expect((await slow).text).toBe('x'.repeat(10))
      const stuck = expect(xhrHttp.request(asked)).rejects.toThrow('aborted')
      const y = FakeXHR.last!
      y.headersIn(200)
      y.more('x')
      vi.advanceTimersByTime(14_999)
      expect(y.readyState).toBe(3)
      vi.advanceTimersByTime(1)
      await stuck
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  test("a query's value is written as OkHttp writes it", () => {
    expect(queryComponent('nota 1+1.txt')).toBe('nota%201%2B1.txt')
    expect(queryComponent('ação/é?')).toBe('a%C3%A7%C3%A3o%2F%C3%A9%3F')
  })
})

// React Native's XMLHttpRequest follows every redirect, and has no way to be told not to.
describe('phoneHttp', () => {
  const g = globalThis as { XMLHttpRequest?: unknown }
  afterEach(() => {
    delete g.XMLHttpRequest
  })
  const asked: { url: string; init: RequestInit }[] = []
  const http = phoneHttp(async (url, init) => {
    asked.push({ url, init })
    return new Response('here', { status: 302, headers: { location: 'https://y/' } })
  })

  test('what stays at its address goes by the fetch that can, and never by XMLHttpRequest', async () => {
    FakeXHR.last = null
    g.XMLHttpRequest = FakeXHR
    const r = await http.request({ method: 'POST', url: 'https://x/join', headers: { Accept: 'a' }, body: '{}', timeout: 1000, redirect: 'manual' })
    expect([r.status, r.text]).toEqual([302, 'here'])
    expect(asked).toMatchObject([{ url: 'https://x/join', init: { method: 'POST', headers: { Accept: 'a' }, body: '{}', redirect: 'manual' } }])
    expect(asked[0].init.signal).toBeInstanceOf(AbortSignal)
    expect(FakeXHR.last).toBeNull()
    await expect(xhrHttp.request({ url: 'https://x/join', redirect: 'manual' })).rejects.toThrow()
    const events = { url: 'https://x/events', redirect: 'manual' } as const
    expect((await http.stream(events)).status).toBe(302)
    expect(asked[1]).toMatchObject({ url: 'https://x/events', init: { redirect: 'manual' } })
    await expect(xhrHttp.stream(events)).rejects.toThrow()
    expect(FakeXHR.last).toBeNull()
  })

  test('a picture that stays at its address comes whole, for as long as its pieces do, and is given up when none does', async () => {
    vi.useFakeTimers()
    try {
      let more: (piece: Uint8Array | null) => void = () => {}
      const phone = phoneHttp(async (_, { signal }) => new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          more = (piece) => (piece === null ? controller.close() : controller.enqueue(piece))
          signal.addEventListener('abort', () => controller.error(new Error('aborted')))
        },
      })))
      const asked = { url: 'https://x/artifact/a/big.png', as: 'bytes', quiet: 15_000, redirect: 'manual' } as const
      const slow = phone.request(asked)
      for (let i = 0; i < 10; i++) {
        await vi.advanceTimersByTimeAsync(14_000)
        more(Uint8Array.of(i, i + 100))
      }
      more(null)
      expect([...(await slow).bytes]).toEqual(Array.from({ length: 10 }, (_, i) => [i, i + 100]).flat())
      const stuck = expect(phone.request(asked)).rejects.toThrow('aborted')
      await vi.advanceTimersByTimeAsync(0)
      more(Uint8Array.of(1))
      await vi.advanceTimersByTimeAsync(15_000)
      await stuck
      const leaves = new AbortController()
      const left = expect(phone.request({ ...asked, signal: leaves.signal })).rejects.toThrow('aborted')
      await vi.advanceTimersByTimeAsync(0)
      leaves.abort()
      await left
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  test('ordinary requests still go through XMLHttpRequest', async () => {
    g.XMLHttpRequest = FakeXHR
    const [before, r] = [asked.length, http.request({ url: 'https://x/rpc' })]
    FakeXHR.last!.status = 200
    FakeXHR.last!.done()
    expect([(await r).status, asked.length]).toEqual([200, before])
  })

  test('phone events use a streaming fetch, preserve UTF-8 across chunks and stop on disconnect', async () => {
    const headers = { Cookie: 'tucano=k', Accept: 'text/event-stream' }
    const phone = phoneHttp(async (url, init) => {
      expect(url).toBe('https://x/events')
      expect(init).toMatchObject({ method: 'GET', headers, redirect: 'follow' })
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Uint8Array.of(0xc3))
          controller.enqueue(Uint8Array.of(0xa9))
          init.signal.addEventListener('abort', () => controller.error(new Error('aborted')))
        },
      }))
    })
    const connection = new AbortController()
    const stream = await phone.stream({ url: 'https://x/events', headers, signal: connection.signal })
    expect(await stream.read()).toBe('é')
    const waiting = stream.read()
    connection.abort()
    await expect(waiting).rejects.toThrow('aborted')
    stream.close()
  })
})
