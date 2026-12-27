import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Http, HttpRequest, HttpResponse, HttpStream, HttpStreamRequest } from '../Http'
import { LineWait } from '../LineWait'
import { Channel, Link } from '../Link'
import { obj, parseJSON, plain } from '../Models'
import type { Incoming } from '../Wire'

describe('how long a line that ended waits', () => {
  test('one that lasted as long as the last wait starts over from the shortest', () => {
    const wait = new LineWait()
    expect([1, 2, 3, 4].map(() => wait.after(20, false))).toEqual([1, 1, 1, 1])
    // Down for a while, then one that lasts: the waits of before are not held against it.
    expect([1, 2, 3, 4, 5, 6].map(() => wait.after(null, false))).toEqual([2, 4, 8, 15, 15, 15])
    expect(wait.after(15, false)).toBe(1)
  })

  test('one that ended early waits, more each time, with an error or without', () => {
    for (const closed of [true, false]) {
      const wait = new LineWait()
      expect([1, 2, 3, 4, 5, 6].map(() => wait.after(0.1, closed))).toEqual([1, 2, 4, 8, 15, 15])
      expect(wait.after(14.9, closed)).toBe(15)
    }
  })

  test('one that lasted and was closed by the server is tried again at once', () => {
    const wait = new LineWait()
    expect([wait.after(1, true), wait.after(60, true)]).toEqual([0, 0])
    // The next one has to last too.
    expect([wait.after(0.9, true), wait.after(0.9, true), wait.after(2, true)]).toEqual([1, 2, 0])
  })

  test('one that never said hello is no line, whatever ended it', () => {
    const wait = new LineWait()
    expect([wait.after(null, true), wait.after(null, false), wait.after(null, true)]).toEqual([1, 2, 4])
  })

  test('cut short for who comes back, it still leaves a second between two tries, and the next ones go on growing', () => {
    const wait = new LineWait()
    expect([1, 2, 3, 4].map(() => wait.after(null, false))).toEqual([1, 2, 4, 8])
    expect([0, 0.4, 1, 3_600].map((tried) => wait.cutShort(tried))).toEqual([1, 0.6, 0, 0])
    expect(wait.cutShort(-3_600)).toBe(1) // the phone's date was set back
    expect(wait.after(null, false)).toBe(15)
  })
})

/** How the next lines go: how long after opening each ends, and how. `null`: it says no hello. */
interface Plan {
  readonly lasts: number
  readonly closed?: boolean
  readonly hello?: boolean
  readonly status?: number
  /** False: the server takes the line and says nothing. */
  readonly answers?: boolean
}

/** A server on the test's clock, by what reaches it. */
class Scripted implements Http {
  /** When each attempt came, in seconds. */
  readonly tries: number[] = []
  /** When each line ended, in seconds. */
  readonly ends: number[] = []
  /** (line, method) of each request. */
  readonly asked: [string, string][] = []
  /** Whether it no longer has this line: what names it gets a 410. */
  gone: (line: string) => boolean = () => false
  /** How long a request takes, in seconds. */
  takes = 0
  private lines = 0

  constructor(private readonly plan: (line: number) => Plan) {}

  async stream(asked: HttpStreamRequest): Promise<HttpStream> {
    this.lines += 1
    const name = `c${this.lines}`
    const { lasts, closed = false, hello = true, status = 200, answers = true } = this.plan(this.lines)
    this.tries.push(seconds())
    if (!answers) await new Promise((_, reject) => asked.signal?.addEventListener('abort', () => reject(new Error('given up'))))
    let said = !hello
    return {
      status,
      read: () => {
        if (!said) {
          said = true
          return Promise.resolve(`event: hello\ndata: ${name}\n\n`)
        }
        return new Promise((resolve, reject) => {
          setTimeout(() => {
            this.ends.push(seconds())
            if (closed) resolve(null)
            else reject(new Error('the line fell'))
          }, lasts * 1000)
        })
      },
      close: () => {},
    }
  }

  async request(asked: HttpRequest): Promise<HttpResponse> {
    const line = asked.url.split('c=')[1] ?? ''
    this.asked.push([line, plain(obj(parseJSON(String(asked.body)))?.method) ?? ''])
    if (this.takes > 0) await new Promise((resolve) => setTimeout(resolve, this.takes * 1000))
    return { status: this.gone(line) ? 410 : 204, text: '', bytes: new Uint8Array() }
  }

  /** From each end to the attempt after it, in seconds. */
  get waits(): number[] {
    return this.ends.flatMap((end, i) => (i + 1 < this.tries.length ? [Math.round((this.tries[i + 1] - end) * 10) / 10] : []))
  }
}

const seconds = (): number => performance.now() / 1000

describe('the line on the clock', () => {
  const lines: Channel<Incoming>[] = []
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    for (const line of lines.splice(0)) line.cancel()
    vi.useRealTimers()
  })

  const opened = (plan: (line: number) => Plan, pin: string | null = null) => {
    const server = new Scripted(plan)
    const link = new Link('http://tucano.test', 'k', pin, Link.OPENING, server)
    const line = link.incoming()
    lines.push(line)
    const heard: string[] = []
    void (async () => {
      for await (const i of line) heard.push(i.kind === 'notify' ? i.body : i.kind)
    })()
    return { server, link, heard }
  }
  const pass = (s: number) => vi.advanceTimersByTimeAsync(s * 1000)

  test('falling again and again with a good line in between, the wait does not grow', async () => {
    const { server } = opened(() => ({ lasts: 20 }))
    await pass(130)
    expect(server.waits).toEqual([1, 1, 1, 1, 1, 1])
  })

  test('after a while with no server, the first good line puts the wait back', async () => {
    const { server } = opened((n) => (n > 1 && n < 7 ? { lasts: 0, hello: false } : { lasts: 20 }))
    await pass(130)
    expect(server.waits.slice(0, 7)).toEqual([1, 2, 4, 8, 15, 15, 1])
  })

  test.each([
    ['with a hello, no error', { lasts: 0.1, closed: true }],
    ['with a hello, an error', { lasts: 0.1 }],
    ['with no hello, no error', { lasts: 0.1, closed: true, hello: false }],
    ['with no hello for long, no error', { lasts: 30, closed: true, hello: false }],
    ['with no hello, an error', { lasts: 0.1, hello: false }],
  ])('a server that takes the line and ends it is tried less and less: %s', async (_, plan) => {
    const { server, heard } = opened(() => plan)
    await pass(240)
    expect(server.waits.slice(0, 6)).toEqual([1, 2, 4, 8, 15, 15])
    expect(heard).toContain('down') // the app says that it has no line meanwhile
  })

  test('a server that restarts once after a good line is back as soon as before', async () => {
    // Closed as it stops, then not there for two attempts.
    const { server, heard } = opened((n) => (n === 1 ? { lasts: 3600, closed: true } : n < 4 ? { lasts: 0, hello: false } : { lasts: 3600 }))
    await pass(3610)
    expect(server.waits).toEqual([0, 1, 2])
    expect(heard).toEqual(['hello', 'down', 'down', 'hello'])
  })

  test('what a key no longer taken waits stays as it was, and so does the wait after it', async () => {
    const { server, heard } = opened((n) => (n === 1 || n > 3 ? { lasts: 0, hello: false } : { lasts: 0, status: 401 }))
    await pass(65)
    expect(server.tries.slice(0, 5).map((t) => Math.round(t - server.tries[0]))).toEqual([0, 1, 31, 61, 63])
    expect(heard).toEqual(['down', 'signed-out', 'signed-out', 'down', 'down'])
  })

  /** What a promise failed with, and when, in seconds. */
  const failure = async (p: Promise<unknown>): Promise<[unknown, number]> => {
    const e = await p.then(() => null, (failed: unknown) => failed)
    return [e, Math.round(seconds())]
  }

  test('what was asked on a line is refused as it falls, all together, and goes on no other', async () => {
    const { server, link } = opened(() => ({ lasts: 20 }))
    await pass(1)
    const fell = Math.round(seconds()) + 19
    const all = Promise.all([failure(link.call('wiki')), failure(link.call('sendMessage', { text: 'hi' }))])
    await pass(60)
    const offline = [expect.any(Link.Failure.Offline), fell]
    expect(await all).toEqual([offline, offline])
    expect(server.asked).toEqual([['c1', 'wiki'], ['c1', 'sendMessage']])
  })

  test('what is asked during the wait goes once, on the new line', async () => {
    const { server, link } = opened(() => ({ lasts: 0.5 }))
    await pass(2) // the second line fell, and the wait is of 2 s
    expect(link.quiet()).toBe(Infinity)
    const call = failure(link.call('wiki'))
    const files = failure(link.call('sendMessage', { text: 'read', shareFiles: true }))
    await pass(1)
    expect(server.asked).toEqual([])
    expect((await files)[0]).toBeInstanceOf(Link.Failure.Gone) // whoever sent it checks it again, on the new line
    await pass(30)
    expect(server.asked).toEqual([['c3', 'wiki']])
    expect((await call)[0]).toBeInstanceOf(Link.Failure.Offline) // taken there, and that line fell too
  })

  test('what is asked in a longer wait is refused without having gone', async () => {
    const { server, link } = opened(() => ({ lasts: 0.1 }))
    await pass(8) // 1, 2 and 4 s went by: the wait is of 8 s
    const asked = Math.round(seconds())
    const call = failure(link.call('wiki'))
    await pass(60)
    expect(await call).toEqual([expect.any(Link.Failure.Offline), asked + 5])
    expect(server.asked).toEqual([])
  })

  /** Asks for the state on each line, as the app does. */
  const asking = (link: Link, server: Scripted, heard: string[]) => {
    server.gone = () => true
    let seen = 0
    const timer = setInterval(() => {
      const hellos = heard.filter((kind) => kind === 'hello').length
      if (hellos > seen) link.call('snapshot').catch(() => {})
      seen = hellos
    }, 10)
    return () => clearInterval(timer)
  }
  const gaps = (server: Scripted): number[] => server.tries.slice(1).map((at, i) => Math.round(at - server.tries[i]))

  test('a server that says each new line is gone is tried less and less too', async () => {
    const { server, link, heard } = opened(() => ({ lasts: 3600 }))
    const stop = asking(link, server, heard)
    await pass(60)
    stop()
    expect(gaps(server).slice(0, 5)).toEqual([1, 2, 4, 8, 15])
    expect(heard).toContain('down')
  })

  test('a request told late that its line is gone does not cut the wait short', async () => {
    const { server, link, heard } = opened(() => ({ lasts: 0.1 }))
    server.takes = 0.5
    const stop = asking(link, server, heard)
    await pass(60)
    stop()
    expect(gaps(server).slice(0, 5)).toEqual([1, 2, 4, 8, 15])
  })

  test('a request told late that its line is gone leaves the next line alone', async () => {
    const { server, link } = opened((n) => (n === 1 ? { lasts: 2, closed: true } : { lasts: 3600 }))
    server.takes = 0.5
    server.gone = (line) => line === 'c1'
    await pass(1.9)
    const call = failure(link.call('wiki'))
    await pass(10)
    expect(server.tries).toHaveLength(2)
    expect((await call)[0]).toBeInstanceOf(Link.Failure.Offline)
    expect(server.asked).toEqual([['c1', 'wiki']])
  })

  test('a good line the server no longer has is opened again at once', async () => {
    const { server, link } = opened(() => ({ lasts: 3600 }))
    await pass(100)
    server.gone = (line) => line === 'c1'
    const call = failure(link.call('wiki'))
    await pass(0.01)
    expect(server.tries.map((at) => Math.round(at - server.tries[0]))).toEqual([0, 100])
    await pass(1)
    expect(server.asked).toEqual([['c1', 'wiki'], ['c2', 'wiki']])
    link.stop()
    await call
  })

  test('a line that is changed for another opens at once, and the wait starts over', async () => {
    const { server, link } = opened(() => ({ lasts: 0, hello: false }))
    await pass(20)
    const before = server.tries.length
    link.reconnect()
    await pass(0.01)
    expect(server.tries).toHaveLength(before + 1)
    await pass(1)
    expect(server.tries).toHaveLength(before + 2) // and the wait started over
  })

  describe('the person comes back to the app', () => {
    const down = { lasts: 0, hello: false }
    const silent = { lasts: 0, answers: false }
    const good = { lasts: 3600 }
    /** The phone sleeps: its date goes on, and nothing else does. */
    const asleep = (s: number) => vi.setSystemTime(Date.now() + s * 1000)

    test('with no line, the next try goes at once', async () => {
      const { server, link, heard } = opened((n) => (n < 5 ? down : good))
      await pass(9) // tried at 0, 1, 3 and 7 s: the wait is of 8 s
      expect(server.tries).toHaveLength(4)
      const back = seconds()
      expect(link.comeBack(6)).toBe(false) // the state comes with the line
      await pass(0.01)
      expect(server.tries.slice(4)).toEqual([back])
      expect(heard).toEqual(['down', 'down', 'down', 'down', 'hello'])
    })

    test('a try that fails then waits as long as it would have, and a line that lasts puts the wait back', async () => {
      const { server, link } = opened((n) => (n === 6 ? { lasts: 20 } : down))
      await pass(9)
      link.comeBack(6)
      await pass(14.9)
      expect(server.tries).toHaveLength(5)
      await pass(0.2)
      expect(server.tries).toHaveLength(6)
      await pass(21)
      expect(gaps(server).slice(4)).toEqual([15, 21]) // it fell after 20 s, and one more
    })

    test('again and again with the server down, one try each time, a second apart, and no wait starts over', async () => {
      const { server, link } = opened(() => down)
      await pass(9)
      for (let i = 0; i < 20; i++) {
        link.comeBack(0.2)
        await pass(0.2)
      }
      expect(gaps(server)).toEqual([1, 2, 4, 2, 1, 1, 1, 1]) // twenty times back, in four seconds
      await pass(14.5)
      expect(server.tries).toHaveLength(9)
      await pass(1)
      expect(server.tries).toHaveLength(10)
    })

    test('several times in a row, one line', async () => {
      const { server, link, heard } = opened((n) => (n < 5 ? down : good))
      await pass(9)
      for (const away of [6, 6, 3_600]) link.comeBack(away)
      await pass(10)
      expect(server.tries).toHaveLength(5)
      expect(heard.filter((kind) => kind === 'hello')).toHaveLength(1)
    })

    test('when the app was never out of sight, nothing is hurried', async () => {
      const { server, link } = opened(() => down)
      await pass(9)
      for (let i = 0; i < 20; i++) link.comeBack(null)
      await pass(5.9)
      expect(server.tries).toHaveLength(4)
      await pass(0.2)
      expect(server.tries).toHaveLength(5)
    })

    test('a try on its way is left alone, however long the app was away before it', async () => {
      const { server, link } = opened(() => silent)
      await pass(4)
      link.comeBack(3_600) // it began four seconds ago
      await pass(8)
      link.comeBack(null)
      link.comeBack(4) // twelve seconds old, and frozen for four at most
      await pass(2.9)
      expect(server.tries).toHaveLength(1)
      await pass(1.2) // given up after 15 s, as ever, and tried again a second later
      expect(server.tries).toHaveLength(2)
    })

    test('a try that the system froze is made again at once', async () => {
      const { server, link, heard } = opened((n) => (n === 1 ? silent : good))
      await pass(2)
      asleep(600)
      link.comeBack(600)
      await pass(0.01)
      expect(server.tries).toHaveLength(2)
      expect(heard).toEqual(['hello']) // and nothing said that there was no connection
    })

    test('a try that the system froze, and gave up as the phone woke, is made again at once too', async () => {
      const { server, link } = opened((n) => (n === 1 ? silent : good))
      asleep(600)
      await pass(15) // its time was over as the app came back
      link.comeBack(600)
      await pass(0.01)
      expect(server.tries).toHaveLength(2)
    })

    test('a key that the server refused waits its thirty seconds', async () => {
      const { server, link, heard } = opened(() => ({ lasts: 0, status: 401 }))
      await pass(10)
      for (const away of [6, 3_600]) expect(link.comeBack(away)).toBe(false)
      await pass(19.9)
      expect(server.tries).toHaveLength(1)
      await pass(0.2)
      expect(server.tries).toHaveLength(2)
      expect(heard).toEqual(['signed-out', 'signed-out'])
    })

    test('a computer at home is tried at once too', async () => {
      const { server, link, heard } = opened((n) => (n < 5 ? down : good), 'A'.repeat(43))
      await pass(9)
      link.comeBack(6)
      await pass(0.01)
      expect(server.tries).toHaveLength(5)
      expect(heard.at(-1)).toBe('hello')
    })

    test('with a line, the state is asked for on it, unless it is likely dead', async () => {
      const { server, link } = opened(() => good)
      await pass(1)
      for (const away of [null, 0.5, 5]) expect(link.comeBack(away)).toBe(true)
      expect(server.tries).toHaveLength(1)
      expect(link.comeBack(5.1)).toBe(false)
      await pass(0.01)
      expect(server.tries).toHaveLength(2)
      await pass(25.1)
      expect(link.comeBack(null)).toBe(false) // quiet for longer than the server's beat
      await pass(0.01)
      expect(server.tries).toHaveLength(3)
    })

    test('what was asked during the wait goes once, on the line it opened', async () => {
      const { server, link } = opened((n) => (n < 5 ? down : good))
      await pass(9)
      const call = failure(link.call('sendMessage', { text: 'hi' }))
      await pass(1)
      link.comeBack(6)
      await pass(1)
      expect(server.asked).toEqual([['c5', 'sendMessage']])
      link.stop()
      await call
      expect(link.comeBack(3_600)).toBe(false)
      await pass(60)
      expect(server.tries).toHaveLength(5) // no one reads it any more
    })
  })

  describe('the network comes back with the app open', () => {
    const down = { lasts: 0, hello: false }
    const good = { lasts: 3600 }

    test.each([['a server', null], ['a computer at home', 'A'.repeat(43)]])('in a wait, the next try goes at once: %s', async (_, pin) => {
      const { server, link, heard } = opened((n) => (n < 5 ? down : good), pin)
      link.network('wifi')
      link.network(null)
      await pass(9) // tried at 0, 1, 3 and 7 s: the wait is of 8 s
      const back = seconds()
      link.network('wifi')
      await pass(0.01)
      expect(server.tries.slice(4)).toEqual([back])
      expect(heard).toEqual(['down', 'down', 'down', 'down', 'hello'])
    })

    test('another network in place of the one there was counts too, and the same one said again does not', async () => {
      const { server, link } = opened(() => down)
      link.network('wifi')
      await pass(9)
      link.network('wifi')
      await pass(1)
      expect(server.tries).toHaveLength(4)
      link.network('mobile')
      await pass(0.01)
      expect(server.tries).toHaveLength(5)
    })

    test('one that goes hurries nothing', async () => {
      const { server, link } = opened(() => down)
      link.network('wifi')
      await pass(9)
      link.network(null)
      await pass(5.9)
      expect(server.tries).toHaveLength(4)
    })

    test('coming and going, it is one try at a time, a second apart, and no wait starts over', async () => {
      const { server, link } = opened(() => down)
      await pass(9)
      for (let i = 0; i < 20; i++) {
        link.network(i % 2 === 0 ? 'wifi' : null)
        await pass(0.2)
      }
      expect(gaps(server)).toEqual([1, 2, 4, 2, 1, 1, 1, 1]) // ten times back, in four seconds
      await pass(14.5)
      expect(server.tries).toHaveLength(9)
      await pass(1)
      expect(server.tries).toHaveLength(10)
    })

    test('several times in a row, one line', async () => {
      const { server, link, heard } = opened((n) => (n < 5 ? down : good))
      await pass(9)
      for (const now of ['wifi', null, 'wifi', 'mobile', 'wifi']) link.network(now)
      await pass(30)
      expect(server.tries).toHaveLength(5)
      expect(heard.filter((kind) => kind === 'hello')).toHaveLength(1)
    })

    test('a try on its way is left alone', async () => {
      const { server, link } = opened(() => ({ lasts: 0, answers: false }))
      await pass(14)
      for (const now of ['wifi', null, 'wifi', 'mobile']) link.network(now)
      await pass(0.9)
      expect(server.tries).toHaveLength(1)
      await pass(1.2) // given up after 15 s, as ever
      expect(server.tries).toHaveLength(2)
    })

    test('an open line is left alone, and what was asked on it too', async () => {
      const { server, link, heard } = opened(() => good)
      await pass(30) // quiet for longer than the server's beat
      void link.call('wiki').catch(() => {})
      for (const now of ['wifi', null, 'wifi', 'mobile']) link.network(now)
      await pass(10)
      expect([server.tries.length, heard, server.asked]).toEqual([1, ['hello'], [['c1', 'wiki']]])
    })

    test('a key that the server refused waits its thirty seconds', async () => {
      const { server, link } = opened(() => ({ lasts: 0, status: 401 }))
      await pass(10)
      for (const now of ['wifi', null, 'wifi']) link.network(now)
      await pass(19.9)
      expect(server.tries).toHaveLength(1)
      await pass(0.2)
      expect(server.tries).toHaveLength(2)
    })
  })

  test('stopped in a wait, a line opens no other, whatever is said to it late', async () => {
    const { server, link } = opened(() => ({ lasts: 0, hello: false }))
    await pass(9)
    link.stop()
    expect(link.comeBack(6)).toBe(false)
    link.reconnect()
    link.network('wifi')
    await pass(60)
    expect(server.tries).toHaveLength(4)
  })

  test('a computer at home that does not answer is said after ten seconds, while the attempt goes on', async () => {
    const home = opened(() => ({ lasts: 0, answers: false }), 'A'.repeat(43))
    const away = opened(() => ({ lasts: 0, answers: false }))
    await pass(9.9)
    expect([home.heard, away.heard]).toEqual([[], []])
    await pass(0.2)
    expect([home.heard, away.heard]).toEqual([['down'], []])
    await pass(5)
    expect([home.server.tries.length, away.heard]).toEqual([1, ['down']])
    await pass(1)
    expect(home.server.tries).toHaveLength(2)
  })
})
