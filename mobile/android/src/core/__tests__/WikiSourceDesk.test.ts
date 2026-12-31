import { beforeEach, describe, expect, test, vi } from 'vitest'
import { WikiSourceDesk } from '../WikiSourceDesk'
import { ReceiptServer, digest } from './receipts'

let wiki: ReceiptServer
let desk: WikiSourceDesk
beforeEach(() => {
  wiki = new ReceiptServer()
  desk = new WikiSourceDesk(wiki, digest)
})

test('each goes with what it is and an id of its own', async () => {
  await desk.note('Closed on Mondays', '')
  await desk.note('Closed on Mondays', 'Hours')
  await desk.link('https://example.com')
  await desk.file('a.txt', 'AA')
  await desk.message('m1', 'Closed on Mondays')
  const id = expect.stringMatching(/^[\w-]{36}$/) as string
  expect(wiki.calls).toEqual([
    ['wikiAddNote', { text: 'Closed on Mondays', clientId: id }],
    ['wikiAddNote', { text: 'Closed on Mondays', title: 'Hours', clientId: id }],
    ['wikiAddLink', { url: 'https://example.com', clientId: id }],
    ['wikiAddFile', { name: 'a.txt', data: 'AA', clientId: id }],
    ['wikiKeepMessage', { messageId: 'm1', clientId: id }],
  ])
  expect(new Set(wiki.ids).size).toBe(5)
})

describe.each<[string, () => Promise<void>, () => Promise<void>]>([
  ['a note', () => desk.note('Closed', 'Hours'), () => desk.note('Closed today', 'Hours')],
  ['a note with another title', () => desk.note('Closed', 'Hours'), () => desk.note('Closed', 'Days')],
  ['a link', () => desk.link('https://example.com/a'), () => desk.link('https://example.com/b')],
  ['a file', () => desk.file('a.txt', 'AA'), () => desk.file('a.txt', 'AB')],
  ['a file with another name', () => desk.file('a.txt', 'AA'), () => desk.file('b.txt', 'AA')],
  ['a message', () => desk.message('m1', 'Closed'), () => desk.message('m2', 'Closed')],
  ['a message edited since', () => desk.message('m1', 'Closed'), () => desk.message('m1', 'Closed today')],
])('%s', (_, send, other) => {
  test.each(['lost', 'failed'] as const)('is one source when it is sent again after an answer that was %s, a refusal between them included', async (fate) => {
    wiki.next = [fate, 'refused', 'lost']
    for (let n = 0; n < 3; n++) await expect(send()).rejects.toThrow()
    await send()
    expect(new Set(wiki.ids).size).toBe(1)
    expect(wiki.made).toEqual(['item-1'])
  })

  test('is one request when it is sent twice at the same time, and another source once more after that', async () => {
    await Promise.all([send(), send()])
    expect([wiki.calls.length, wiki.made]).toEqual([1, ['item-1']])
    await send()
    expect(wiki.made).toEqual(['item-1', 'item-2'])
  })

  test.each(['lost', 'refused'] as const)('is one request when it is sent twice at the same time and the answer is %s: both hear it, and the next one has its id', async (fate) => {
    wiki.next = [fate]
    const [first, second] = await Promise.allSettled([send(), send()])
    expect(first.status).toBe('rejected')
    expect(second).toEqual(first)
    expect(wiki.calls).toHaveLength(1)
    await send()
    expect([new Set(wiki.ids).size, wiki.made]).toEqual([1, ['item-1']])
  })

  test('is not kept waiting by another on its way', async () => {
    await Promise.all([send(), other()])
    expect(wiki.made).toEqual(['item-1', 'item-2'])
  })

  test('of who signed out, still on its way, is not the one of who came in', async () => {
    let answer = (): void => {}
    wiki.held = new Promise((done) => { answer = done })
    const old = send()
    await vi.waitFor(() => expect(wiki.calls).toHaveLength(1))
    desk.left()
    const own = send()
    await vi.waitFor(() => expect(wiki.calls).toHaveLength(2))
    answer()
    await Promise.all([old, own])
    expect(wiki.made).toEqual(['item-1', 'item-2'])
  })

  test('is another source with other content, and the first again when it is put back', async () => {
    wiki.next = ['lost', 'lost']
    await expect(send()).rejects.toThrow()
    await expect(other()).rejects.toThrow()
    await send()
    await other()
    const [first, second, third, fourth] = wiki.ids
    expect([first === second, first === third, second === fourth]).toEqual([false, true, true])
    expect(wiki.made).toEqual(['item-1', 'item-2'])
  })

  test('is another source when it is saved again on purpose', async () => {
    await send()
    await send()
    expect(wiki.made).toEqual(['item-1', 'item-2'])
  })

  test('is not saved again once it was removed, until the person sends it once more', async () => {
    wiki.next = ['lost']
    await expect(send()).rejects.toThrow()
    wiki.made = []
    await expect(send()).rejects.toThrow('gone')
    expect(wiki.made).toEqual([])
    await send()
    expect(wiki.made).toEqual(['item-2'])
  })

  test('is saved by a server that does not know the id, which saves it again as before', async () => {
    wiki.knowsIds = false
    wiki.next = ['lost']
    await expect(send()).rejects.toThrow()
    await send()
    expect(wiki.made).toEqual(['item-1', 'item-2'])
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

test.each([null, 'lost'] as const)('a file sent again while the first is on its way is the same one, even when that is answered before its digest is known (%s)', async (fate) => {
  const waiting: (() => void)[] = []
  let slow = false
  desk = new WikiSourceDesk(wiki, async (text) => {
    if (slow) await new Promise<void>((done) => waiting.push(done))
    return digest(text)
  })
  wiki.next = [fate]
  let answer = (): void => {}
  wiki.held = new Promise((done) => { answer = done })
  const ended = (one: Promise<void>): Promise<string> => one.then(() => 'saved', (e: Error) => e.message)
  const first = ended(desk.file('a.txt', 'AA'))
  await vi.waitFor(() => expect(wiki.calls).toHaveLength(1))
  slow = true
  const second = ended(desk.file('a.txt', 'AA'))
  answer()
  const heard = await first
  waiting.forEach((go) => go())
  expect([await second, wiki.calls.length]).toEqual([heard, 1])
  slow = false
  await desk.file('a.txt', 'AA')
  // Lost, it was saved already, and this one finds it. Confirmed, this one is sent on purpose.
  expect(wiki.made).toEqual(fate === 'lost' ? ['item-1'] : ['item-1', 'item-2'])
})
