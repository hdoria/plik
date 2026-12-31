import { type IncomingMessage, type ServerResponse, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { fetchHttp, phoneHttp } from '../Http'
import { Link } from '../Link'
import { whyNot } from '../LostPictures'
import { Artifact } from '../Models'
import { NotSaved, type OpenFile, openFile } from '../OpenFile'

const SERVER = 'https://ana.example.com'
type Answer = (req: IncomingMessage, res: ServerResponse) => void

const closing: (() => void)[] = []
afterEach(() => closing.splice(0).forEach((close) => close()))

/** A server that answers each request with the next of `answers` (the last one again), and keeps what was asked. */
async function shelf(...answers: Answer[]) {
  const asked: { url: string | undefined; cookie: string | undefined }[] = []
  const server = createServer((req, res) => {
    asked.push({ url: req.url, cookie: req.headers.cookie })
    const answer = answers.length > 1 ? answers.shift()! : answers[0]
    answer(req, res)
  })
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
  closing.push(() => {
    server.closeAllConnections()
    server.close()
  })
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { origin, asked, link: new Link(origin, 'secret-token', null, Link.OPENING, fetchHttp), file: openFile(`${origin}/artifact/a1/plan.csv`, origin)! }
}
const gives = (body: Uint8Array | string, headers = {}): Answer => (_, res) => void res.writeHead(200, headers).end(body)
const says = (status: number, headers = {}): Answer => (_, res) => void res.writeHead(status, headers).end(status === 204 ? undefined : 'not a file')
const why = (link: Link, file: OpenFile, signal?: AbortSignal) => link.bring(file, signal).then(() => 'came', (e: unknown) => (e instanceof NotSaved ? e.kind : e))

describe('a file of a conversation, open on its page', () => {
  test.each([
    ['plan.csv', 'plan.csv'],
    ['Pre%C3%A7os%20de%20mar%C3%A7o.csv', 'Preços de março.csv'],
    ['notes%20(2).txt', 'notes (2).txt'],
    ['notes%20%282%29.txt', 'notes (2).txt'],
    ['100%25.csv', '100%.csv'],
    ['a%2520b.txt', 'a%20b.txt'],
    ['a+b.csv', 'a+b.csv'],
    ['report.v2.final.pdf', 'report.v2.final.pdf'],
    ['LICENSE', 'LICENSE'],
    ['what%3F%23.txt', 'what?#.txt'],
    ['up%2F..%2Fout.txt', 'up_.._out.txt'],
    ['plan.csv?v=2#page=3', 'plan.csv'],
  ])('%s goes by the name it was sent with', (written, name) => {
    expect(openFile(`${SERVER}/artifact/0b9c-1_x/${written}`, SERVER)).toStrictEqual({
      name,
      path: `artifact/0b9c-1_x/${written.split('?')[0]}?download=1`,
    })
  })

  test('a name too long for a folder keeps its end', () => {
    expect(openFile(`${SERVER}/artifact/a1/${encodeURIComponent('表'.repeat(116))}.csv`, SERVER)?.name).toBe('表'.repeat(83) + '.csv')
  })

  test.each([
    `${SERVER}/`,
    `${SERVER}/doc/a1`,
    `${SERVER}/artifact/a1`,
    `${SERVER}/artifact/a1/`,
    `${SERVER}/artifact/a1/b/plan.csv`,
    `${SERVER}/x/artifact/a1/plan.csv`,
    `${SERVER}/artifact/a1/%2E%2E`,
    `${SERVER}/artifact/a1/%FF.csv`,
    `${SERVER}//artifact/a1/plan.csv`,
    'http://ana.example.com/artifact/a1/plan.csv',
    `${SERVER}:8443/artifact/a1/plan.csv`,
    'https://5173-ana.example.com/artifact/a1/plan.csv',
    'https://evil.example.com/artifact/a1/plan.csv',
    `${SERVER}.evil.com/artifact/a1/plan.csv`,
    `${SERVER}@evil.com/artifact/a1/plan.csv`,
    'about:blank',
    'data:text/plain,artifact',
    '',
  ])('%s has no button', (page) => {
    expect(openFile(page, SERVER)).toBeNull()
  })

  test.each<[string, Uint8Array]>([
    ['a CSV in the letters of Windows', Uint8Array.of(0x50, 0x72, 0x65, 0xe7, 0x6f, 0x3b, 0x80, 0x0d, 0x0a)],
    ['a PDF', Uint8Array.of(...Buffer.from('%PDF-1.7\n'), 0xe2, 0xe3, 0xcf, 0xd3, 0x0a, ...Buffer.from('%%EOF'))],
    ['a text with its mark and both line ends', Uint8Array.of(0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a, 0x62, 0x0a)],
    ['what is no text', Uint8Array.from({ length: 256 }, (_, i) => i)],
    ['an empty one', new Uint8Array()],
  ])('%s comes as it was sent, byte by byte', async (_, sent) => {
    const { asked, file, link } = await shelf(gives(sent, { 'content-type': 'application/octet-stream' }))
    expect(await link.bring(file)).toStrictEqual(sent)
    expect(asked).toStrictEqual([{ url: '/artifact/a1/plan.csv?download=1', cookie: 'tucano=secret-token' }])
  })

  test.each([
    [401, 'signedOut'],
    [403, 'unavailable'],
    [404, 'unavailable'],
    [410, 'unavailable'],
    [429, 'failed'],
    [500, 'failed'],
    [503, 'failed'],
    [204, 'failed'],
    [206, 'failed'],
  ])('who lost the access gets nothing: %i is %s', async (status, kind) => {
    const { asked, file, link } = await shelf(gives('secret'), says(status))
    expect(await why(link, file)).toBe('came')
    expect(await why(link, file)).toBe(kind)
    expect(asked).toHaveLength(2)
  })

  test.each([301, 302, 303, 307, 308])('the sign-in goes nowhere a %i points to', async (status) => {
    const other = await shelf(gives('a page'))
    const { file, link } = await shelf(says(status, { location: `${other.origin}/artifact/a1/plan.csv` }))
    expect(await why(link, file)).toBe('failed')
    expect(other.asked).toStrictEqual([])
  })

  test('half a file is none, and neither is a server that is not there', async () => {
    const { file, link } = await shelf((_, res) => {
      res.writeHead(200, { 'content-length': 4000 })
      res.write('half', () => res.destroy())
    })
    expect(await why(link, file)).toBe('offline')
    expect(await why(new Link('http://127.0.0.1:9', 'secret-token', null, Link.OPENING, fetchHttp), file)).toBe('offline')
  })

  // As a file on its page says, but for what the server can't give just now: that one is asked for again by itself.
  test.each([
    [401, 'signedOut'],
    [403, 'unavailable'],
    [404, 'unavailable'],
    [410, 'unavailable'],
    [400, 'failed'],
    [204, 'failed'],
    [429, 'offline'],
    [503, 'offline'],
  ])('a picture refused with %i is %s', async (status, kind) => {
    const { file, link } = await shelf(says(status))
    expect(whyNot(await link.fetch(file.path).catch((e: unknown) => e)).kind).toBe(kind)
  })

  test('a picture the network loses is offline, and what is no picture failed', async () => {
    const { file, link } = await shelf((_, res) => void res.destroy())
    expect(whyNot(await link.fetch(file.path).catch((e: unknown) => e)).kind).toBe('offline')
    expect(whyNot(new Error('not a picture')).kind).toBe('failed')
  })

  test.each([
    ['Sales of the month', 'Sales of the month'],
    [null, 'chart.png'],
    ['', 'chart.png'],
    [' ', 'chart.png'],
  ])('with the title %j it goes by %s', (title, called) => {
    expect(new Artifact({ id: 'a', name: 'chart.png', title }).called).toBe(called)
  })

  test('one that goes on coming is waited for, and one that stops, or never starts, ends in a minute', async () => {
    vi.useFakeTimers()
    try {
      let more: (piece: string | null) => void = () => {}
      let answers = true
      const http = phoneHttp((_, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')))
        if (!answers) return
        resolve(new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            more = (piece) => (piece === null ? controller.close() : controller.enqueue(Buffer.from(piece)))
            signal.addEventListener('abort', () => controller.error(new Error('aborted')))
          },
        })))
      }))
      const link = new Link(SERVER, 'secret-token', null, Link.OPENING, http)
      const file = openFile(`${SERVER}/artifact/a1/plan.csv`, SERVER)!
      const slow = link.bring(file)
      for (const piece of 'abcde') {
        await vi.advanceTimersByTimeAsync(59_000)
        more(piece)
      }
      more(null)
      expect(Buffer.from(await slow).toString()).toBe('abcde')

      for (answers of [true, false]) {
        let end = 'on its way'
        void why(link, file).then((kind) => (end = String(kind)))
        await vi.advanceTimersByTimeAsync(0)
        if (answers) more('half')
        await vi.advanceTimersByTimeAsync(59_000)
        expect(end).toBe('on its way')
        await vi.advanceTimersByTimeAsync(1_000)
        expect(end).toBe('offline')
      }
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  test('one no longer wanted ends', async () => {
    const stop = new AbortController()
    const { file, link } = await shelf(() => stop.abort())
    expect(await why(link, file, stop.signal)).toBe('offline')
  })

  test('it says why, each in its own words', () => {
    const said = (['offline', 'signedOut', 'unavailable', 'failed'] as const).map((kind) => new NotSaved(kind).why)
    expect(new Set(said).size).toBe(4)
    expect(said[2]).toBe('Este arquivo não está mais disponível para você.')
  })
})
