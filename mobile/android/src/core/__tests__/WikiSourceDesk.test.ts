import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, test } from 'vitest'
import type { JSON as Json } from '../Models'
import { WikiSourceDesk } from '../WikiSourceDesk'

const no = (why: string, code?: string): Error => Object.assign(new Error(why), { offline: false, code })
const lost = (): Error => Object.assign(new Error('no answer'), { offline: true })

/** A wiki that keeps a receipt of what each id saved, as PostgreSQL's does, or one from before them. */
class Wiki {
  readonly calls: [string, Record<string, Json>][] = []
  sources: string[] = []
  knowsIds = true
  /** What becomes of the next ones, in order: saved with the answer lost, or refused with nothing saved. */
  next: ('lost' | 'refused' | 'failed' | null)[] = []
  private readonly receipts = new Map<string, { content: string; made: string }>()
  private made = 0

  request = async (method: string, params: Record<string, Json>): Promise<Json | null> => {
    this.calls.push([method, params])
    await Promise.resolve()
    const { clientId, ...content } = params
    const fate = this.next.shift()
    if (fate === 'refused') throw no('no room')
    const said = JSON.stringify([method, content])
    const before = this.knowsIds ? this.receipts.get(String(clientId)) : undefined
    if (before === undefined) {
      const made = `source-${++this.made}`
      this.sources.push(made)
      this.receipts.set(String(clientId), { content: said, made })
    } else if (before.content !== said) throw no('another content', 'conflict')
    else if (!this.sources.includes(before.made)) throw no('gone', 'not-found')
    if (fate === 'lost') throw lost()
    if (fate === 'failed') throw no('it broke', 'failed')
    return {}
  }

  get ids(): Json[] {
    return this.calls.map(([, params]) => params.clientId!)
  }
}

let wiki: Wiki
let desk: WikiSourceDesk
beforeEach(() => {
  wiki = new Wiki()
  desk = new WikiSourceDesk(wiki, async (text) => createHash('sha256').update(text).digest('hex'))
})

test('each goes with what it is and an id of its own', async () => {
  await desk.note('Closed on Mondays', '')
  await desk.note('Closed on Mondays', 'Hours')
  await desk.link('https://example.com')
  await desk.file('a.txt', 'AA')
  const id = expect.stringMatching(/^[\w-]{36}$/) as string
  expect(wiki.calls).toEqual([
    ['wikiAddNote', { text: 'Closed on Mondays', clientId: id }],
    ['wikiAddNote', { text: 'Closed on Mondays', title: 'Hours', clientId: id }],
    ['wikiAddLink', { url: 'https://example.com', clientId: id }],
    ['wikiAddFile', { name: 'a.txt', data: 'AA', clientId: id }],
  ])
  expect(new Set(wiki.ids).size).toBe(4)
})

describe.each<[string, () => Promise<void>, () => Promise<void>]>([
  ['a note', () => desk.note('Closed', 'Hours'), () => desk.note('Closed today', 'Hours')],
  ['a note with another title', () => desk.note('Closed', 'Hours'), () => desk.note('Closed', 'Days')],
  ['a link', () => desk.link('https://example.com/a'), () => desk.link('https://example.com/b')],
  ['a file', () => desk.file('a.txt', 'AA'), () => desk.file('a.txt', 'AB')],
  ['a file with another name', () => desk.file('a.txt', 'AA'), () => desk.file('b.txt', 'AA')],
])('%s', (_, send, other) => {
  test.each(['lost', 'failed'] as const)('is one source when it is sent again after an answer that was %s, a refusal between them included', async (fate) => {
    wiki.next = [fate, 'refused', 'lost']
    for (let n = 0; n < 3; n++) await expect(send()).rejects.toThrow()
    await send()
    expect(new Set(wiki.ids).size).toBe(1)
    expect(wiki.sources).toEqual(['source-1'])
  })

  test('is one source when it is sent twice at the same time', async () => {
    await Promise.all([send(), send()])
    expect(wiki.sources).toEqual(['source-1'])
  })

  test('is another source with other content, and the first again when it is put back', async () => {
    wiki.next = ['lost', 'lost']
    await expect(send()).rejects.toThrow()
    await expect(other()).rejects.toThrow()
    await send()
    await other()
    const [first, second, third, fourth] = wiki.ids
    expect([first === second, first === third, second === fourth]).toEqual([false, true, true])
    expect(wiki.sources).toEqual(['source-1', 'source-2'])
  })

  test('is another source when it is saved again on purpose', async () => {
    await send()
    await send()
    expect(wiki.sources).toEqual(['source-1', 'source-2'])
  })

  test('is not saved again once it was removed, until the person sends it once more', async () => {
    wiki.next = ['lost']
    await expect(send()).rejects.toThrow()
    wiki.sources = []
    await expect(send()).rejects.toThrow('gone')
    expect(wiki.sources).toEqual([])
    await send()
    expect(wiki.sources).toEqual(['source-2'])
  })

  test('is saved by a server that does not know the id, which saves it again as before', async () => {
    wiki.knowsIds = false
    wiki.next = ['lost']
    await expect(send()).rejects.toThrow()
    await send()
    expect(wiki.sources).toEqual(['source-1', 'source-2'])
  })

  test('leaves nothing with who signed out, an answer still on its way included', async () => {
    wiki.next = ['lost', 'lost']
    await expect(send()).rejects.toThrow()
    desk.left()
    const late = send()
    desk.left()
    await expect(late).rejects.toThrow()
    await send()
    expect(new Set(wiki.ids).size).toBe(3)
  })
})
