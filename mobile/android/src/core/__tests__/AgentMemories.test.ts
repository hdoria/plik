import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { MemoryShelf } from '../AgentMemories'
import type { JSON } from '../Models'

type Call = { method: string; params: Record<string, JSON>; answer: (json?: JSON) => void; refuse: (why: string) => void; no: (code: string | null) => void; lose: () => void }

/** What the Store throws: the server's no with its code, or no answer at all. */
class No extends Error {
  constructor(why: string, readonly offline: boolean, readonly code: string | null) { super(why) }
}

/** The server, answering each call only when the test says so. */
class Server {
  readonly you = 'me'
  readonly calls: Call[] = []
  /** What this person sees no more: an agent, or a conversation. */
  readonly hidden = new Set<string>()
  agent(id: string): object | null { return this.hidden.has(id) ? null : {} }
  conversation(id: string): object | null { return this.hidden.has(id) ? null : {} }
  request(method: string, params: Record<string, JSON> = {}): Promise<JSON | null> {
    return new Promise((resolve, reject) => {
      this.calls.push({ method, params, answer: (json = null) => resolve(json), refuse: (why) => reject(new Error(why)), no: (code) => reject(new No(`no: ${code}`, false, code)), lose: () => reject(new No('no answer', true, null)) })
    })
  }
  get names(): string[] {
    return this.calls.map((c) => c.method)
  }
}

const memory = (id: string, more: Record<string, JSON> = {}): JSON => ({
  id, agentId: 'a', conversationId: 'c', text: `words of ${id}`, keptBy: 'ana', keptAt: 1, used: true, canEdit: true, ...more,
})
const list = (...memories: JSON[]): JSON => ({ memories, more: false })
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const texts = (shelf: MemoryShelf) => shelf.list?.memories.map((m) => m.text)
const ids = (shelf: MemoryShelf) => shelf.list?.memories.map((m) => m.id)

/** A shelf already read, with these on it. */
async function shelfWith(...memories: JSON[]) {
  const server = new Server()
  const shelf = new MemoryShelf(server)
  const read = shelf.load()
  server.calls[0].answer(list(...memories))
  await read
  server.calls.length = 0
  const one = (id: string) => shelf.list!.memories.find((m) => m.id === id)!
  return { server, shelf, one }
}

describe('what agents keep of the conversations', () => {
  test('all of them, or one agent\'s, as the server lists them', async () => {
    const server = new Server()
    const all = new MemoryShelf(server)
    const reading = all.load()
    void new MemoryShelf(server, 'vera').load()
    expect(server.calls.map((c) => [c.method, c.params])).toEqual([['agentMemories', { agentId: null }], ['agentMemories', { agentId: 'vera' }]])
    expect(all.list).toBeNull()
    server.calls[0].answer({ more: true, memories: [memory('m2', { editedBy: 'bia', editedAt: 9, used: false, canEdit: false }), memory('m1')] })
    await reading
    expect(all.list?.more).toBe(true)
    expect(all.list?.memories.map((m) => [m.id, m.edited, m.by, m.at, m.used, m.canEdit])).toEqual([
      ['m2', true, 'bia', 9, false, false],
      ['m1', false, 'ana', 1, true, true],
    ])
  })

  test('nobody is offered a change the server did not say they may make', async () => {
    const { shelf } = await shelfWith({ id: 'm', text: 'x' })
    expect(shelf.list?.memories[0].canEdit).toBe(false)
  })

  test('asked for again while a read is on its way, one more follows, and its answer stands for all', async () => {
    const server = new Server()
    const shelf = new MemoryShelf(server)
    let over = 0
    const asked = [shelf.load(), shelf.load(), shelf.load()].map((read) => read.then(() => { over++ }))
    server.calls[0].answer(list(memory('old')))
    await settle()
    expect(server.names).toEqual(['agentMemories', 'agentMemories'])
    expect(over).toBe(0)
    server.calls[1].answer(list(memory('new')))
    await Promise.all(asked)
    expect(ids(shelf)).toEqual(['new'])
    expect(server.calls).toHaveLength(2)
  })

  test('a read that fails says nothing while another one follows it', async () => {
    const server = new Server()
    const shelf = new MemoryShelf(server)
    void shelf.load()
    const newer = shelf.load()
    server.calls[0].refuse('offline')
    await settle()
    expect(shelf.failed).toBe(false)
    server.calls[1].answer(list(memory('new')))
    await newer
    expect([shelf.failed, ids(shelf)]).toEqual([false, ['new']])
  })

  test('a read that fails says so and keeps what was there; the next one clears it', async () => {
    const { server, shelf } = await shelfWith(memory('m'))
    const failing = shelf.load()
    server.calls[0].refuse('offline')
    await failing
    expect([shelf.failed, ids(shelf)]).toEqual([true, ['m']])
    const again = shelf.load()
    server.calls[1].answer(list())
    await again
    expect([shelf.failed, ids(shelf)]).toEqual([false, []])
  })

  test('deleting asks by the id and reads the list again', async () => {
    const { server, shelf, one } = await shelfWith(memory('m1'), memory('m2'))
    const removing = shelf.remove(one('m1'))
    expect(server.calls.map((c) => [c.method, c.params])).toEqual([['removeAgentMemory', { id: 'm1', was: 'words of m1' }]])
    server.calls[0].answer()
    await settle()
    expect(ids(shelf)).toEqual(['m2'])
    expect(server.names).toEqual(['removeAgentMemory', 'agentMemories'])
    server.calls[1].answer(list(memory('m2'), memory('m3')))
    expect(await removing).toBe(true)
    expect(ids(shelf)).toEqual(['m2', 'm3'])
  })

  test('a read from before a change never brings the deleted one back', async () => {
    const { server, shelf, one } = await shelfWith(memory('m1'))
    const before = shelf.load()
    const removing = shelf.remove(one('m1'))
    server.calls[1].answer()
    await settle()
    server.calls[0].answer(list(memory('m1')))
    await settle()
    expect(ids(shelf)).toEqual([])
    server.calls[2].refuse('offline')
    await Promise.all([before, removing])
    expect(ids(shelf)).toEqual([])
  })

  test('new words go to the server, and show even when the list cannot be read again', async () => {
    const { server, shelf, one } = await shelfWith(memory('m1', { used: false }))
    const editing = shelf.edit(one('m1'), 'other words')
    expect([server.calls[0].method, server.calls[0].params]).toEqual(['editAgentMemory', { id: 'm1', text: 'other words', was: 'words of m1' }])
    server.calls[0].answer()
    await settle()
    server.calls[1].refuse('offline')
    await editing
    expect(texts(shelf)).toEqual(['other words'])
    // As the server has it now: changed by this person, and in use again.
    const changed = one('m1')
    expect([changed.edited, changed.by, changed.used, changed.at > 1]).toEqual([true, 'me', true, true])
  })

  test('what the server refuses is said, and the list goes back to what it has', async () => {
    const { server, shelf, one } = await shelfWith(memory('m1'), memory('m2'))
    const removing = shelf.remove(one('m1'))
    server.calls[0].refuse('not yours')
    await settle()
    server.calls[1].answer(list(memory('m1', { canEdit: false })))
    await expect(removing).rejects.toThrow('not yours')
    expect(shelf.list?.memories.map((m) => [m.id, m.canEdit])).toEqual([['m1', false]])
    expect(shelf.busy('m1')).toBe(false)
  })

  test('two quick taps ask once, and one that fails lets go only of its own', async () => {
    const { server, shelf, one } = await shelfWith(memory('m1'), memory('m2'))
    const first = shelf.remove(one('m1'))
    const second = shelf.remove(one('m2'))
    expect(await shelf.remove(one('m1'))).toBe(false)
    expect(await shelf.edit(one('m1'), 'x')).toBe(false)
    expect(server.names).toEqual(['removeAgentMemory', 'removeAgentMemory'])
    server.calls[0].refuse('no')
    await settle()
    server.calls[2].answer(list(memory('m1'), memory('m2')))
    await expect(first).rejects.toThrow('no')
    expect([shelf.busy('m1'), shelf.busy('m2')]).toEqual([false, true])
    expect(await shelf.remove(one('m2'))).toBe(false)
    server.calls[1].answer()
    await settle()
    server.calls[3].answer(list(memory('m1')))
    expect(await second).toBe(true)
    expect(ids(shelf)).toEqual(['m1'])
  })

  test('signed out, nothing read stays, and what was on its way brings nothing back', async () => {
    const { server, shelf, one } = await shelfWith(memory('m1'), memory('m2'))
    shelf.editing = one('m1')
    const removing = shelf.remove(one('m2'))
    const reading = shelf.load()
    shelf.forget()
    expect([shelf.list, shelf.editing]).toEqual([null, null])
    server.calls[1].answer(list(memory('m1'), memory('m2')))
    server.calls[0].answer()
    await Promise.all([reading, removing])
    expect([shelf.list, shelf.failed]).toEqual([null, false])
    expect(server.calls).toHaveLength(2)
  })

  test('out of a conversation, its memories go at once, with the one being changed, and the rest is read again', async () => {
    const { server, shelf, one } = await shelfWith(memory('m1', { conversationId: 'closed' }), memory('m2'))
    const before = shelf.load()
    shelf.editing = one('m1')
    const leaving = shelf.left('closed')
    expect([ids(shelf), shelf.editing]).toEqual([['m2'], null])
    server.calls[0].answer(list(memory('m1', { conversationId: 'closed' }), memory('m2')))
    await settle()
    expect(ids(shelf)).toEqual(['m2'])
    server.calls[1].answer(list(memory('m2'), memory('m3')))
    await Promise.all([before, leaving])
    expect(ids(shelf)).toEqual(['m2', 'm3'])
  })

  test('out of another conversation, the one being changed stays open', async () => {
    const { shelf, one } = await shelfWith(memory('m1'))
    shelf.removing = one('m1')
    void shelf.left('closed')
    expect(shelf.removing?.id).toBe('m1')
  })

  test('whoever shows it hears each change', async () => {
    const { server, shelf, one } = await shelfWith(memory('m1'))
    const seen: boolean[] = []
    const stop = shelf.subscribe(() => seen.push(shelf.busy('m1')))
    const removing = shelf.remove(one('m1'))
    expect(seen).toEqual([true])
    server.calls[0].answer()
    await settle()
    server.calls[1].answer(list())
    await removing
    expect(seen.at(-1)).toBe(false)
    stop()
  })
})

describe('one that someone else changed meanwhile', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const beat = async () => { await settle(); await vi.advanceTimersByTimeAsync(MemoryShelf.BEAT); await settle() }
  const theirs = (id: string, text = 'theirs') => memory(id, { text, editedBy: 'bia', editedAt: 9 })

  /** Edits m1 as `text` over what is open, and `answer` is how the server ends it before the list is read again. */
  async function editing(answer: (call: Call) => void, then: (read: Call) => void) {
    const made = await shelfWith(memory('m1'), memory('m2'))
    made.shelf.editing = made.one('m1')
    const end = made.shelf.edit(made.shelf.editing!, 'mine').then((v) => v, (e: Error) => e.message)
    answer(made.server.calls[0])
    await settle()
    then(made.server.calls[1])
    return { ...made, end }
  }

  test('is shown as it is now, with nothing saved, and the next save goes over those words', async () => {
    const { server, shelf, end } = await editing((c) => c.no('changed'), (read) => read.answer(list(theirs('m1'), memory('m2'))))
    await beat()
    expect(await end).toBe(false)
    expect([shelf.changedSince, shelf.editing?.text, shelf.editing?.by, shelf.busy('m1')]).toEqual([true, 'theirs', 'bia', false])
    const again = shelf.edit(shelf.editing!, 'mine')
    expect(server.calls[2].params).toEqual({ id: 'm1', text: 'mine', was: 'theirs' })
    server.calls[2].answer()
    await settle()
    server.calls[3].answer(list(memory('m1', { text: 'mine' })))
    expect(await again).toBe(true)
  })

  test('takes no tap meant for the save before it: the form is held until its words had time to show', async () => {
    const { server, shelf, end } = await editing((c) => c.no('changed'), (read) => read.answer(list(theirs('m1'))))
    await settle()
    const shown = () => [shelf.editing?.text, shelf.changedSince, shelf.busy('m1')]
    expect(shown()).toEqual(['theirs', true, true])
    await vi.advanceTimersByTimeAsync(MemoryShelf.BEAT - 1)
    expect(shown()).toEqual(['theirs', true, true])
    expect(await shelf.edit(shelf.editing!, 'mine')).toBe(false)
    expect(server.names).toEqual(['editAgentMemory', 'agentMemories'])
    await vi.advanceTimersByTimeAsync(1)
    expect(await end).toBe(false)
    expect(shown()).toEqual(['theirs', true, false])
  })

  test('any other no is said as it is, and never as a change of someone else, whatever the list says', async () => {
    for (const code of ['not-yours', null]) {
      const saving = await editing((c) => c.no(code), (read) => read.answer(list(theirs('m1'))))
      const deleting = await removing((c) => c.no(code))
      deleting.server.calls[1].answer(list(theirs('m1')))
      await beat()
      expect([await saving.end, await deleting.end]).toEqual([`no: ${code}`, `no: ${code}`])
      expect([saving.shelf.changedSince, saving.shelf.editing?.text]).toEqual([false, 'words of m1'])
      expect([deleting.shelf.changedSince, deleting.shelf.removing]).toEqual([false, null])
    }
  })

  test('by this same person, whose answer was lost before, is told apart from someone else\'s', async () => {
    const saving = await editing((c) => c.no('changed'), (read) => read.answer(list(memory('m1', { text: 'mine before', editedBy: 'me', editedAt: 9 }))))
    const deleting = await removing((c) => c.no('changed'))
    deleting.server.calls[1].answer(list(theirs('m1')))
    await beat()
    await Promise.all([saving.end, deleting.end])
    expect([saving.shelf.changedSince, saving.shelf.changedByYou]).toEqual([true, true])
    expect([deleting.shelf.changedSince, deleting.shelf.changedByYou]).toEqual([true, false])
    saving.shelf.editing = null
    expect(saving.shelf.changedByYou).toBe(false)
  })

  test('is not gone over when its new words could not be read', async () => {
    const { server, shelf, end } = await editing((c) => c.no('changed'), (read) => read.lose())
    expect(await end).toBe('no: changed')
    expect([shelf.changedSince, shelf.editing?.text]).toEqual([false, 'words of m1'])
    void shelf.edit(shelf.editing!, 'mine')
    expect(server.calls[2].params).toEqual({ id: 'm1', text: 'mine', was: 'words of m1' })
  })

  test('an empty text is sent as what was read, never left out', async () => {
    const { server, shelf, one } = await shelfWith(memory('m1', { text: '' }))
    void shelf.edit(one('m1'), 'mine')
    expect(server.calls[0].params).toEqual({ id: 'm1', text: 'mine', was: '' })
  })

  test('a lost answer is neither a no nor a change of someone else, whatever the list says', async () => {
    const { shelf, end } = await editing((c) => c.lose(), (read) => read.answer(list(theirs('m1'))))
    await beat()
    expect(await end).toBe('no answer')
    expect([shelf.changedSince, shelf.editing?.text]).toEqual([false, 'words of m1'])
  })

  test('a lost answer whose words are there was kept', async () => {
    const { end } = await editing((c) => c.lose(), (read) => read.answer(list(memory('m1', { text: 'mine', editedBy: 'me', editedAt: 9 }))))
    expect(await end).toBe(true)
  })

  test('a lost answer whose words are there as the server tidies them was kept, and one of someone else with the same words was not', async () => {
    const typed = ' One\r\n\t\u200Btwo\n\n\n\nthree '
    const saved = async (text: string, by: string) => {
      const { server, shelf, one } = await shelfWith(memory('m1'))
      const end = shelf.edit(one('m1'), typed).then((v) => v, (e: Error) => e.message)
      server.calls[0].lose()
      await settle()
      server.calls[1].answer(list(memory('m1', { text, editedBy: by, editedAt: 9 })))
      return end
    }
    expect(await saved('One\n two\n\nthree', 'me')).toBe(true)
    expect(await saved('One\n two\n\nthree', 'bia')).toBe('no answer')
    expect(await saved('One\n two\nfour', 'me')).toBe('no answer')
  })

  test('a lost answer is not taken for kept when only the space it puts right is still wrong, in words of this same person', async () => {
    const { server, shelf, one } = await shelfWith(memory('m1', { text: 'On the7th', editedBy: 'me', editedAt: 5 }))
    const end = shelf.edit(one('m1'), 'On the 7th').then((v) => v, (e: Error) => e.message)
    server.calls[0].lose()
    await settle()
    server.calls[1].answer(list(memory('m1', { text: 'On the7th', editedBy: 'me', editedAt: 5 })))
    expect(await end).toBe('no answer')
  })

  test('a server that failed midway may have done it: the list says so, as with a lost answer', async () => {
    const kept = await editing((c) => c.no('failed'), (read) => read.answer(list(memory('m1', { text: 'mine', editedBy: 'me', editedAt: 9 }))))
    expect(await kept.end).toBe(true)
    const gone = await removing((c) => c.no('failed'))
    gone.server.calls[1].answer(list(memory('m2')))
    expect(await gone.end).toBe(true)
    const not = await editing((c) => c.no('failed'), (read) => read.answer(list(theirs('m1'))))
    expect([await not.end, not.shelf.changedSince]).toEqual(['no: failed', false])
  })

  test('a lost answer with the list lost too says nothing was heard', async () => {
    const { end } = await editing((c) => c.lose(), (read) => read.lose())
    expect(await end).toBe('no answer')
  })

  /** Deletes m1, as the question does: it closes, and then asks the server. */
  async function removing(answer: (call: Call) => void) {
    const made = await shelfWith(memory('m1'), memory('m2'))
    const end = made.shelf.remove(made.one('m1')).then((v) => v, (e: Error) => e.message)
    answer(made.server.calls[0])
    await settle()
    return { ...made, end }
  }

  test('is asked about again before it is deleted, over the words there now', async () => {
    const { server, shelf, end } = await removing((c) => c.no('changed'))
    server.calls[1].answer(list(theirs('m1'), memory('m2')))
    await beat()
    expect(await end).toBe(false)
    expect([shelf.changedSince, shelf.removing?.text]).toEqual([true, 'theirs'])
    const { removing: now } = shelf
    shelf.removing = null
    expect(shelf.changedSince).toBe(false)
    void shelf.remove(now!)
    expect(server.calls[2].params).toEqual({ id: 'm1', was: 'theirs' })
  })

  test('does not take the place of what the person opened since', async () => {
    const { server, shelf, one, end } = await removing((c) => c.no('changed'))
    shelf.editing = one('m2')
    server.calls[1].answer(list(theirs('m1'), memory('m2')))
    await beat()
    expect(await end).toBe('no: changed')
    expect([shelf.editing?.id, shelf.removing, shelf.changedSince]).toEqual(['m2', null, false])
  })

  test('already deleted by someone else, it is deleted', async () => {
    const { server, shelf, end } = await removing((c) => c.no('not-found'))
    server.calls[1].lose()
    expect(await end).toBe(true)
    expect(ids(shelf)).toEqual(['m2'])
  })

  test('a deletion whose answer was lost is told by the whole list, and by nothing less', async () => {
    const gone = await removing((c) => c.lose())
    gone.server.calls[1].answer(list(memory('m2')))
    expect(await gone.end).toBe(true)
    const part = await removing((c) => c.lose())
    part.server.calls[1].answer({ memories: [memory('m2')], more: true })
    expect(await part.end).toBe('no answer')
  })

  test('changed while this person was being taken out of the conversation, its words do not come', async () => {
    const { server, shelf, end } = await removing((c) => c.no('changed'))
    server.calls[1].answer(list(theirs('m1'), memory('m2')))
    await settle()
    void shelf.left('c')
    await beat()
    expect(await end).toBe('no: changed')
    expect([shelf.removing, shelf.changedSince]).toEqual([null, false])
  })

  test('signed out before it is told, it says nothing to whoever comes after', async () => {
    const { server, shelf, end } = await removing((c) => c.no('changed'))
    server.calls[1].answer(list(theirs('m1')))
    await settle()
    shelf.forget()
    await beat()
    expect(await end).toBe(false)
    expect([shelf.removing, shelf.changedSince, shelf.list]).toEqual([null, false, null])
  })
})

describe('one that someone else deleted while its words were being changed', () => {
  async function writing(...memories: JSON[]) {
    const made = await shelfWith(...memories)
    made.shelf.editing = made.one('m1')
    return made
  }
  async function read({ server, shelf }: { server: Server; shelf: MemoryShelf }, end: (call: Call) => void) {
    const reading = shelf.load()
    end(server.calls.at(-1)!)
    await reading
  }

  test('stays open and says so once the list comes without it, and goes when the person gives up', async () => {
    const made = await writing(memory('m1'), memory('m2'))
    const { shelf } = made
    expect(shelf.gone).toBe(false)
    await read(made, (c) => c.lose())
    expect([shelf.editing?.id, shelf.gone]).toEqual(['m1', false])
    await read(made, (c) => c.answer(list(memory('m2'))))
    expect([shelf.editing?.id, shelf.gone, ids(shelf)]).toEqual(['m1', true, ['m2']])
    shelf.editing = null
    expect([shelf.editing, shelf.gone]).toEqual([null, false])
  })

  test('is not said of one still in the list, nor of one that may be past its end', async () => {
    const made = await writing(memory('m1'), memory('m2'))
    const { shelf } = made
    await read(made, (c) => c.answer(list(memory('m1', { text: 'theirs' }))))
    expect([shelf.editing?.text, shelf.gone]).toEqual(['words of m1', false])
    await read(made, (c) => c.answer({ memories: [memory('m2')], more: true }))
    expect([shelf.editing?.id, shelf.gone]).toEqual(['m1', false])
  })

  test('is said when it is saved, leaves the list at once, and nothing else does when the list cannot be read', async () => {
    const { server, shelf } = await writing(memory('m1'), memory('m2'))
    const saving = shelf.edit(shelf.editing!, 'mine')
    server.calls[0].no('not-found')
    await settle()
    expect(ids(shelf)).toEqual(['m2'])
    server.calls[1].lose()
    expect(await saving).toBe(false)
    expect([shelf.editing?.id, shelf.gone, shelf.changedSince, shelf.busy('m1'), shelf.failed]).toEqual(['m1', true, false, false, true])
    shelf.editing = null
    expect(ids(shelf)).toEqual(['m2'])
  })

  test('is said when it is saved, even with a list cut short, and taken back when the list has it', async () => {
    const ends: [JSON, boolean | string][] = [[{ memories: [memory('m2')], more: true }, false], [list(memory('m1')), 'no: not-found']]
    for (const [answer, end] of ends) {
      const { server, shelf } = await writing(memory('m1'))
      const saving = shelf.edit(shelf.editing!, 'mine').then((v) => v, (e: Error) => e.message)
      server.calls[0].no('not-found')
      await settle()
      server.calls[1].answer(answer)
      expect(await saving).toBe(end)
      expect([shelf.editing?.id, shelf.gone]).toEqual(['m1', end === false])
    }
  })

  test('is said in place of a lost answer, or of the change someone made before it', async () => {
    for (const no of [(c: Call) => c.lose(), (c: Call) => c.no('changed')]) {
      const { server, shelf } = await writing(memory('m1'))
      const saving = shelf.edit(shelf.editing!, 'mine')
      no(server.calls[0])
      await settle()
      server.calls[1].answer(list())
      expect(await saving).toBe(false)
      expect([shelf.gone, shelf.changedSince]).toEqual([true, false])
    }
  })

  test('is not said to whoever sees its agent or its conversation no more: everything goes', async () => {
    for (const lost of ['a', 'c']) {
      for (const open of ['editing', 'removing'] as const) {
        const before = await shelfWith(memory('m1'))
        before.shelf[open] = before.one('m1')
        before.server.hidden.add(lost)
        await read(before, (c) => c.answer({ memories: [], more: true }))
        before.server.hidden.clear()
        expect([before.shelf[open], before.shelf.gone]).toEqual([null, false])
      }
      // Heard only after the list came, or with a list that can't be read.
      const after = await writing(memory('m1'))
      await read(after, (c) => c.answer(list()))
      expect(after.shelf.gone).toBe(true)
      after.server.hidden.add(lost)
      expect([after.shelf.editing, after.shelf.gone]).toEqual([null, false])
      const saved = await writing(memory('m1'))
      const saving = saved.shelf.edit(saved.shelf.editing!, 'mine')
      saved.server.hidden.add(lost)
      saved.server.calls[0].no('not-found')
      await settle()
      saved.server.calls[1].lose()
      expect(await saving).toBe(false)
      expect([saved.shelf.editing, ids(saved.shelf)]).toEqual([null, []])
    }
  })

  test('leaves alone what else the person opened, and says nothing after signing out', async () => {
    const { server, shelf, one } = await writing(memory('m1'), memory('m2'))
    const saving = shelf.edit(shelf.editing!, 'mine').then((v) => v, (e: Error) => e.message)
    shelf.editing = one('m2')
    server.calls[0].no('not-found')
    await settle()
    server.calls[1].answer(list(memory('m2')))
    expect(await saving).toBe('no: not-found')
    expect([shelf.editing?.id, shelf.gone]).toEqual(['m2', false])
    const out = shelf.edit(shelf.editing!, 'mine')
    shelf.forget()
    server.calls[2].no('not-found')
    expect(await out).toBe(false)
    expect([shelf.editing, shelf.gone, shelf.list]).toEqual([null, false, null])
  })

  test('says it of no other one, whatever became of the list or of that other', async () => {
    const save = async () => {
      const made = await writing(memory('m1'), memory('m2'))
      const saving = made.shelf.edit(made.shelf.editing!, 'mine').then((v) => v, (e: Error) => e.message)
      made.shelf.editing = made.one('m2')
      made.server.calls[0].no('not-found')
      await settle()
      return { ...made, saving }
    }
    const unread = await save()
    unread.server.calls[1].lose()
    expect(await unread.saving).toBe('no: not-found')
    expect([unread.shelf.editing?.id, unread.shelf.gone]).toEqual(['m2', false])
    const both = await save()
    both.server.calls[1].answer(list())
    expect(await both.saving).toBe('no: not-found')
    expect([both.shelf.editing?.id, both.shelf.gone]).toEqual(['m2', true])
    // Another one opened from there is not gone.
    both.shelf.editing = unread.one('m2')
    expect(both.shelf.gone).toBe(false)
  })
})
