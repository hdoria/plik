import { beforeEach, describe, expect, test } from 'vitest'
import { type JSON as Json, WikiChange, WikiPage, WikiVersion } from '../Models'
import { PageChanged, WikiDesk } from '../WikiDesk'

const no = (why: string): Error => Object.assign(new Error(why), { offline: false })

/** A wiki of one page, as the server keeps it: a change on another copy than the one it has is refused. */
class Wiki {
  page: { body: string; hash: string } | null = { body: 'Open at 9', hash: 'h1' }
  model: Json = 'One thing a page'
  historyAnswer?: Json
  readonly calls: [string, Json][] = []
  /** What happens to the next change: its answer is lost before or after it lands, or the server says no. */
  next: 'lost before' | 'lost after' | 'refused' | null = null
  down = false
  private made = 1

  write(body: string): void {
    this.page = { body, hash: `h${++this.made}` }
  }

  request = async (method: string, params: Record<string, Json>): Promise<Json | null> => {
    this.calls.push([method, params])
    if (this.down) throw new Error('offline')
    if (method === 'wikiPage') return this.page && { title: 'Hours', kind: 'fact', ...this.page }
    if (method === 'wikiSchema') return this.model
    if (method === 'wikiHistory') {
      if (this.historyAnswer !== undefined) return this.historyAnswer
      return [{ id: 1, at: 1, action: 'create', after: 'Open at 8' }, { id: 2, at: 2, action: 'edit', after: 'Open at 9' }]
    }
    const { next } = this
    this.next = null
    if (next === 'lost before') throw new Error('offline')
    if (next === 'refused') throw no('not yours')
    if (method === 'wikiSaveSchema') this.model = params.text as string
    else if (params.expectedHash !== (this.page?.hash ?? '') && !(method === 'wikiRemove' && this.page === null)) throw no('it changed')
    if (method === 'wikiRemove') this.page = null
    else if (method === 'wikiRestore') this.write('Open at 8')
    if (next === 'lost after') throw new Error('offline')
    return null
  }
}

const seen = WikiPage.decode({ title: 'Hours', kind: 'fact', body: 'Open at 9', hash: 'h1' })
const version = WikiVersion.decode({ id: 1, at: 1, action: 'create', after: 'Open at 8' })

let wiki: Wiki
let desk: WikiDesk
beforeEach(() => {
  wiki = new Wiki()
  desk = new WikiDesk(wiki)
})

describe('writing the model', () => {
  test('is done when the server says so, and asks nothing more', async () => {
    expect(await desk.saveModel('Two things')).toBe('done')
    expect([wiki.model, wiki.calls]).toEqual(['Two things', [['wikiSaveSchema', { text: 'Two things' }]]])
  })

  test('whose answer was lost is done when the server has the text, and nobody can tell when it has another', async () => {
    wiki.next = 'lost after'
    expect(await desk.saveModel('Two things')).toBe('done')
    wiki.next = 'lost before'
    expect(await desk.saveModel('Three things')).toBe('unsure')
    // Asked for once each time: the doubt is the person's to settle.
    expect(wiki.calls.filter(([method]) => method === 'wikiSaveSchema')).toHaveLength(2)
  })

  test('whose answer was lost stays a doubt when the server returns a number', async () => {
    wiki.next = 'lost before'
    wiki.model = 123
    expect(await desk.saveModel('123')).toBe('unsure')
    expect(wiki.calls.map(([method]) => method)).toEqual(['wikiSaveSchema', 'wikiSchema'])
  })

  test('with no line to find out, nobody can tell, and it takes another try', async () => {
    wiki.down = true
    expect(await desk.saveModel('Two things')).toBe('unsure')
    wiki.down = false
    expect(await desk.saveModel('Two things')).toBe('done')
  })

  test('that the server refuses says why, without reading it again', async () => {
    wiki.next = 'refused'
    await expect(desk.saveModel('Two things')).rejects.toThrow('not yours')
    expect(wiki.calls.map(([method]) => method)).toEqual(['wikiSaveSchema'])
  })

  test('that the server failed at is a doubt', async () => {
    const { request } = wiki
    wiki.request = async (method, params) => { if (method === 'wikiSaveSchema') throw Object.assign(new Error('broken'), { offline: false, code: 'failed' }); return request(method, params) }
    expect(await desk.saveModel('Two things')).toBe('unsure')
  })
})

describe('deleting a page', () => {
  test('goes with the copy that was seen', async () => {
    expect(await desk.remove(seen)).toBe('done')
    expect(wiki.calls).toEqual([['wikiRemove', { title: 'Hours', expectedHash: 'h1' }]])
  })

  test('that someone changed meanwhile deletes nothing, and says how it is now', async () => {
    wiki.write('Open at 10')
    const end = await desk.remove(seen)
    expect(end).toBeInstanceOf(PageChanged)
    expect((end as PageChanged).now?.body).toBe('Open at 10')
    expect(wiki.page).not.toBeNull()
    // Told, the person deletes it as it is now. Changed once more, they are asked once more.
    wiki.write('Open at 11')
    const again = await desk.remove((end as PageChanged).now!)
    expect((again as PageChanged).now?.body).toBe('Open at 11')
    expect(await desk.remove((again as PageChanged).now!)).toBe('done')
    expect(wiki.page).toBeNull()
  })

  test('whose answer was lost is done when the page is gone, and nobody can tell when it is as it was', async () => {
    wiki.next = 'lost before'
    expect(await desk.remove(seen)).toBe('unsure')
    wiki.next = 'lost after'
    expect(await desk.remove(seen)).toBe('done')
  })

  test('that the server refuses for another reason says that reason', async () => {
    wiki.next = 'refused'
    await expect(desk.remove(seen)).rejects.toThrow('not yours')
  })

  test('with no line to find out, nobody can tell, and it takes another try', async () => {
    wiki.down = true
    expect(await desk.remove(seen)).toBe('unsure')
    wiki.down = false
    expect(await desk.remove(seen)).toBe('done')
  })

  test('that the server failed at is a doubt, and its no is said even when the page cannot be read', async () => {
    const { request } = wiki
    const cut = (failure: Error) => { wiki.request = async (method, params) => { throw method === 'wikiPage' ? new Error('offline') : (await request('none', params).catch(() => null), failure) } }
    cut(Object.assign(new Error('broken'), { offline: false, code: 'failed' }))
    expect(await desk.remove(seen)).toBe('unsure')
    cut(no('not yours'))
    await expect(desk.remove(seen)).rejects.toThrow('not yours')
  })

  test('asked twice in a row goes once', async () => {
    expect(await Promise.all([desk.remove(seen), desk.remove(seen)])).toEqual(['done', null])
    expect(wiki.calls).toHaveLength(1)
  })

  test('tells another screen that asks for a change meanwhile, which goes once this one failed', async () => {
    wiki.next = 'refused'
    const [first, second] = [desk.remove(seen), desk.restore('Hours', version, seen)]
    await expect(first).rejects.toThrow('not yours')
    expect(await second).toBeNull()
    expect(await desk.restore('Hours', version, seen)).toBe('done')
  })
})

describe('going back to a version', () => {
  test('goes with the copy that was seen, and with none for a page that was gone', async () => {
    expect(await desk.restore('Hours', version, seen)).toBe('done')
    wiki.page = null
    expect(await desk.restore('Hours', version, null)).toBe('done')
    expect(wiki.calls).toEqual([
      ['wikiRestore', { id: 1, expectedHash: 'h1' }],
      ['wikiRestore', { id: 1, expectedHash: '' }],
    ])
  })

  test('of a page someone changed or deleted meanwhile changes nothing, and says how it is now', async () => {
    wiki.write('Open at 10')
    const changed = await desk.restore('Hours', version, seen)
    expect((changed as PageChanged).now?.body).toBe('Open at 10')
    expect(wiki.page?.body).toBe('Open at 10')
    wiki.page = null
    expect(await desk.restore('Hours', version, seen)).toEqual(new PageChanged(null))
    expect(wiki.page).toBeNull()
  })

  test('whose answer was lost, and is asked again, is not taken for a change of someone else', async () => {
    wiki.next = 'lost after'
    expect(await desk.restore('Hours', version, seen)).toBe('done')

    wiki = new Wiki()
    desk = new WikiDesk(wiki)
    const { request } = wiki
    // It landed, and the line went with its answer.
    wiki.request = async (method, params) => {
      if (method === 'wikiPage') throw new Error('offline')
      wiki.next = 'lost after'
      return request(method, params)
    }
    expect(await desk.restore('Hours', version, seen)).toBe('unsure')
    expect(wiki.page?.body).toBe('Open at 8')
    wiki.request = request
    expect(await desk.restore('Hours', version, seen)).toBe('done')
  })
})

describe('a decision on a change', () => {
  const change = (state: string): WikiChange => WikiChange.decode({ id: 'w1', state })
  const lost = async (): Promise<never> => { throw new Error('offline') }

  test('that is answered is what the server said, and reads nothing', async () => {
    let reads = 0
    const read = async (): Promise<null> => { reads += 1; return null }
    expect((await WikiDesk.decided('apply', async () => change('conflict'), read))?.state).toBe('conflict')
    expect([await WikiDesk.decided('refuse', async () => null, read), reads]).toEqual([null, 0])
  })

  test.each([
    ['apply', 'applied'], ['apply', 'refused'], ['apply', 'conflict'],
    ['refuse', 'refused'], ['refuse', 'applied'],
    ['undo', 'undone'],
  ] as const)('whose answer was lost is what the change is by then: asked to %s, %s', async (what, state) => {
    expect((await WikiDesk.decided(what, lost, async () => change(state)))?.state).toBe(state)
    expect(await WikiDesk.decided(what, lost, async () => null)).toBeNull()
  })

  test.each([['apply', 'pending'], ['refuse', 'pending'], ['refuse', 'conflict'], ['undo', 'applied']] as const)(
    'that didn’t get there, or was refused, says why while the change waits for it: asked to %s, %s',
    async (what, state) => {
      await expect(WikiDesk.decided(what, lost, async () => change(state))).rejects.toThrow('offline')
      await expect(WikiDesk.decided(what, async () => { throw no('not yours') }, async () => change(state))).rejects.toThrow('not yours')
    }
  )

  test('a redo cannot be confirmed from the discarded change', async () => {
    let reads = 0
    const read = async () => { reads += 1; return change('refused') }
    await expect(WikiDesk.decided('redo', lost, read)).rejects.toThrow('offline')
    await expect(WikiDesk.decided('redo', async () => { throw no('it changed') }, read)).rejects.toThrow('it changed')
    expect(reads).toBe(0)
  })

  test('that nobody can tell about says why it failed, and not why it couldn’t be read', async () => {
    await expect(WikiDesk.decided('apply', async () => { throw no('not yours') }, lost)).rejects.toThrow('not yours')
  })
})

describe('the history of a page', () => {
  test('an absent answer is different from an empty history', async () => {
    wiki.historyAnswer = null
    await expect(desk.history('Hours')).rejects.toThrow('not an array')
    wiki.historyAnswer = []
    expect((await desk.history('Hours')).versions).toEqual([])
  })

  test('comes with the page as it was before it was read, the newest version first', async () => {
    const { page, versions } = await desk.history('Hours')
    expect(page?.hash).toBe('h1')
    expect(versions.map((v) => v.id)).toEqual([2, 1])
    expect(wiki.calls.map(([method]) => method)).toEqual(['wikiPage', 'wikiHistory'])
    wiki.page = null
    expect((await desk.history('Hours')).page).toBeNull()
  })

  test('is not known when either was not read', async () => {
    wiki.down = true
    await expect(desk.history('Hours')).rejects.toThrow('offline')
  })
})
