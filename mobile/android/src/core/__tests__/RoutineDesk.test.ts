import { beforeEach, describe, expect, test } from 'vitest'
import { type JSON as Json, Routine, deepEqual } from '../Models'
import { FormDrafts } from '../FormDrafts'
import { RoutineClock } from '../RoutineClock'
import { RoutineDesk, type RoutineServer } from '../RoutineDesk'
import { RoutineForm, type RoutineFields, newRoutine } from '../RoutineForm'

const PHONE = -180 // three hours behind UTC, where the server is: 9:00 here is 12:00 there

type Kept = Record<string, Json>
interface Call { readonly routine: Kept; readonly clientId?: Json }

/** What the Store throws (Refusal). */
class No extends Error {
  constructor(readonly offline: boolean, readonly code: string | null = null) { super('No') }
}
const LOST: [string, () => Error][] = [
  ['no answer', () => new No(true)],
  ['a server that failed', () => new No(false, 'failed')],
]

/**
 * A server on UTC, with the receipts of saveRoutine (src/core/postgres/made-once.ts), whom it leaves off (saveRoutine in
 * src/core/postgres/routines.ts), and what the phone's list then has.
 */
class Server implements RoutineServer {
  readonly kept = new Map<string, Kept>()
  readonly calls: Call[] = []
  /** Of the next calls, in order: what happens to the answer, or instead of it. */
  readonly next: (() => void)[] = []
  /** The next call never gets there. */
  unreached = false
  /** The next call is refused, with nothing done. */
  refusing = false
  /** What asking for the list ends in, when it isn't the list. */
  unread: Error | null = null
  private readonly receipts = new Map<Json, { said: string; id: string }>()
  readonly formDrafts = new FormDrafts(this)
  visible = false
  serves(): boolean { return this.knowsIds }
  constructor(private readonly knowsIds = true) {}

  get list(): Routine[] { return [...this.kept.values()].map((r) => Routine.decode(r)) }

  async request(method: string, params: Record<string, Json>): Promise<Json | null> {
    if (method === 'beginFormSave') return `form1:${Date.now()}:${crypto.randomUUID()}`
    if (method === 'routineMade') {
      const id = this.receipts.get(params.clientId!)?.id
      return this.visible && id && this.kept.has(id) ? id : null
    }
    expect(method).toBe('saveRoutine')
    const call = structuredClone(params) as unknown as Call
    this.calls.push(call)
    if (this.unreached) {
      this.unreached = false
      throw new No(true)
    }
    if (this.refusing) {
      this.refusing = false
      throw new No(false)
    }
    const answer = this.save(call)
    this.next.shift()?.()
    return structuredClone(answer)
  }

  async routinesNow(): Promise<Routine[]> {
    if (this.unread !== null) throw this.unread
    return this.list
  }

  private change({ wasEnabled, wasSchedule, ...routine }: Kept): Kept {
    const prev = this.kept.get(String(routine.id))
    if (prev === undefined) throw new No(false)
    const again = routine.enabled === true && (prev.schedule as Kept).once === true && !deepEqual(wasSchedule ?? prev.schedule!, routine.schedule!)
    return this.put(String(routine.id), { ...routine, enabled: wasEnabled === routine.enabled && !again ? prev.enabled! : routine.enabled! })
  }

  private save({ routine, clientId }: Call): Kept {
    if (routine.id !== undefined) return this.change(routine)
    const [said, id] = [JSON.stringify(routine), `made-${this.kept.size + 1}`]
    const before = clientId !== undefined && this.knowsIds ? this.receipts.get(clientId) : undefined
    if (before !== undefined) {
      if (before.said !== said) throw new No(false)
      const now = this.kept.get(before.id)
      if (now === undefined) throw new No(false, 'not-found')
      return now
    }
    if (clientId !== undefined) this.receipts.set(clientId, { said, id })
    return this.put(id, routine)
  }

  put(id: string, change: Kept): Kept {
    const { nextAt: _, ...r }: Kept = { ...this.kept.get(id), ...change, id }
    const minutes = RoutineClock.minutes(String((r.schedule as Kept).time))!
    const kept: Kept = { ...r, ...(r.enabled === true && { nextAt: 100 * 86_400_000 + minutes * 60_000 }) }
    this.kept.set(id, kept)
    return kept
  }
}

const fields = (more: Partial<RoutineFields> = {}): RoutineFields => ({ ...newRoutine, name: 'Morning', agentId: 'a', prompt: 'Sum up', ...more })
const there = (time: string) => ({ days: [1, 2, 3, 4, 5], time })

let server: Server
let desk: RoutineDesk
beforeEach(() => {
  server = new Server()
  desk = new RoutineDesk(server)
})
/** The form of a routine as it opened, with nothing touched. */
const opened = (r: Routine): RoutineFields => new RoutineForm(r, PHONE, null).opened('a', () => false, [])
const save = (f = fields(), existing: Routine | null = null): Promise<void> => desk.save(new RoutineForm(existing, PHONE, existing && opened(existing)), f, 'dm', server.list)
/** Sent, done there, and its answer lost. */
const lose = async (why: () => Error = () => new No(true), f = fields()): Promise<void> => {
  server.next.push(() => { throw why() })
  await expect(save(f)).rejects.toThrow('No')
}
const only = (): Kept => {
  expect(server.kept.size).toBe(1)
  return [...server.kept.values()][0]!
}

test("a new routine goes with an id of its own, and once more, with none, by the clock the server's answer told", async () => {
  await save()
  expect(server.calls).toEqual([
    { routine: { name: 'Morning', agentId: 'a', conversationId: 'dm', prompt: 'Sum up', enabled: true, schedule: there('09:00') }, clientId: expect.stringMatching(/^[\x21-\x7e]{1,100}$/) },
    { routine: { id: 'made-1', name: 'Morning', agentId: 'a', conversationId: 'dm', prompt: 'Sum up', enabled: true, schedule: there('12:00'), wasEnabled: true, wasSchedule: there('12:00') } },
  ])
  desk = new RoutineDesk(server)
  await save()
  expect(server.calls[2]!.clientId).not.toBe(server.calls[0]!.clientId)
})

describe('a new routine asked for again', () => {
  const retry = (f = fields()) => desk.save(new RoutineForm(null, PHONE, null), f, 'dm', server.list, 'retry')

  test.each(LOST)('after %s it waits for an explicit retry and preserves the original clock and payload', async (_, why) => {
    await lose(why)
    expect(desk.choice(fields())).toBe('retry')
    await save()
    expect(server.calls).toHaveLength(1)
    await retry()
    expect(server.calls[1]).toStrictEqual(server.calls[0])
    expect(server.calls[2]).not.toHaveProperty('clientId')
    expect(only()).toMatchObject({ id: 'made-1', schedule: there('12:00') })
  })

  test.each(LOST)('after %s the receipt identifies it without a second creation', async (_, why) => {
    server.visible = true
    server.next.push(() => { throw why() })
    await save()
    expect(server.calls.map(c => !!c.clientId)).toEqual([true, false])
    expect(only().schedule).toEqual(there('12:00'))
  })

  test('an edit needs confirmation and a late receipt changes only the identified item on the next click', async () => {
    await lose()
    const mine = fields({ prompt: 'Edited' })
    expect(desk.choice(mine)).toBe('confirm')
    await retry(mine)
    expect(server.calls).toHaveLength(1)
    server.put('made-1', { name: 'Theirs', prompt: 'Another', conversationId: 'c', model: 'luna', schedule: there('17:00') })
    server.visible = true
    await save(mine)
    expect(desk.status).toBe('edit')
    expect(server.calls).toHaveLength(1)
    const recovered = desk.recovered!
    expect(recovered.conflict).toBe(true)
    expect(recovered.fields).toMatchObject({ name: 'Theirs', prompt: 'Edited', model: 'luna' })
    const form = new RoutineForm(recovered.item, PHONE, recovered.start)
    await desk.save(form, recovered.fields, form.conversation(recovered.fields, () => false)!, server.list)
    expect(server.calls[1]).not.toHaveProperty('clientId')
    expect(only()).toMatchObject({ id: 'made-1', name: 'Theirs', prompt: 'Edited', conversationId: 'c', model: 'luna', schedule: there('17:00') })
  })

  test.each<[string, Kept]>([
    ['another time', there('17:00')],
    ['other days', { days: [1], time: '09:00' }],
    ['another way to repeat', { ...there('09:00'), monthDay: 5 }],
  ])('given %s meanwhile, stays with it', async (_, schedule) => {
    await lose()
    server.put('made-1', { schedule })
    server.visible = true
    await retry()
    expect(server.calls).toHaveLength(1)
    expect(only().schedule).toEqual(schedule)
  })

  test.each([true, false])('one turned off meanwhile stays off (once: %s)', async once => {
    await lose(undefined, fields({ once }))
    server.put('made-1', { enabled: false, lastAt: 5 })
    server.visible = true
    await retry(fields({ once }))
    expect(server.calls).toHaveLength(1)
    expect(only().enabled).toBe(false)
  })

  test('deleted since, is said to be gone, and only the next save makes another', async () => {
    await lose()
    server.kept.clear()
    await expect(retry()).rejects.toMatchObject({ code: 'not-found' })
    expect(server.kept.size).toBe(0)
    await save()
    expect(server.calls[2]!.clientId).not.toBe(server.calls[0]!.clientId)
    expect(only().schedule).toEqual(there('12:00'))
  })
})

test('one refused at once is another request the next time, by the clock the list tells then', async () => {
  server.next.push(() => { server.kept.clear(); throw new No(false) })
  await expect(save()).rejects.toThrow('No')
  server.put('other', { enabled: true, schedule: there('08:00') })
  await save()
  expect(server.calls).toHaveLength(2)
  expect(server.calls[1]!.clientId).not.toBe(server.calls[0]!.clientId)
  expect(server.calls[1]!.routine.schedule).toEqual(there('12:00'))
})

test('a server from before the ids takes one and makes it as it always did', async () => {
  server = new Server(false)
  desk = new RoutineDesk(server)
  await lose()
  await desk.save(new RoutineForm(null, PHONE, null), fields(), 'dm', server.list, 'another')
  expect([...server.kept.values()].map((r) => (r.schedule as Kept).time)).toEqual(['09:00', '12:00'])
})

test('when only the change of its time is lost, the next save is that change, with no id', async () => {
  server.unread = new No(true)
  server.next.push(() => {}, () => { throw new No(true) })
  await expect(save()).rejects.toThrow('No')
  expect(desk.saved).toBe(true)
  server.unread = null
  await save(fields({ name: 'Evening' }))
  expect(server.calls[2]).toEqual({ routine: { ...server.calls[1]!.routine, name: 'Evening' } })
  only()
})

describe('a routine whose time is still to be put right', () => {
  /** It is there at nine on the server, or at noon with only the answer lost, which is nine here. */
  const half = async (f = fields(), landed = true): Promise<void> => {
    server.unread = new No(true)
    server.next.push(() => { server.unreached = !landed }, () => { throw new No(true) })
    await expect(save(f)).rejects.toThrow('No')
    server.unread = null
    server.next.length = 0
    expect(only().schedule).toMatchObject(there(landed ? '12:00' : '09:00'))
    expect(desk.saved).toBe(true)
  }
  const theirs: Kept = { name: 'Theirs', prompt: 'Another', agentId: 'b', conversationId: 'c' }

  test.each([[true], [false]])('and that someone turned off, or that ran (once: %s), before that went, stays off', async (once) => {
    server.next.push(() => { server.put('made-1', { enabled: false }) })
    await save(fields({ once }))
    expect(only()).toMatchObject({ enabled: false, schedule: there('12:00') })
  })

  test.each([[true], [false]])('keeps what someone changed since the answer was lost (it had got there: %s)', async (landed) => {
    await half(undefined, landed)
    server.put('made-1', { ...theirs, enabled: false })
    await save()
    expect(only()).toMatchObject({ ...theirs, enabled: false, schedule: there('12:00') })
  })

  test.each<[string, Kept]>([['another time', there('17:00')], ['a day of the month', { ...there('12:00'), monthDay: 5 }]])('given %s since, stays with it', async (_, schedule) => {
    await half()
    server.put('made-1', { schedule })
    await save(fields({ name: 'Evening' }))
    expect(only()).toMatchObject({ name: 'Evening' })
    expect(only().schedule).toEqual(schedule)
  })

  test.each([[true], [false]])('that ran its only time since stays off with another name, and is on again with another time (it had got there: %s)', async (landed) => {
    const once = fields({ once: true })
    await half(once, landed)
    server.put('made-1', { enabled: false, lastAt: 5 })
    await save({ ...once, name: 'Evening' })
    expect(only()).toMatchObject({ name: 'Evening', enabled: false, schedule: { time: '12:00', once: true } })
    await save({ ...once, name: 'Evening', time: 10 * 60 })
    expect(only()).toMatchObject({ enabled: true, schedule: { time: '13:00', once: true } })
  })

  test('that ran at the time picked since, with that answer lost too, does not run again', async () => {
    const once = fields({ once: true })
    await half(once)
    server.next.push(() => { throw new No(true) })
    await save({ ...once, time: 10 * 60 })
    server.put('made-1', { enabled: false, lastAt: 5 })
    await save({ ...once, time: 10 * 60 })
    expect(only()).toMatchObject({ enabled: false, schedule: { time: '13:00' } })
  })

  test('takes what this person wrote since, also what they put back as it was once it may have got there', async () => {
    await half()
    server.next.push(() => { throw new No(true) })
    await save(fields({ name: 'Evening', enabled: false, time: 10 * 60 }))
    expect(only()).toMatchObject({ name: 'Evening', enabled: false, schedule: there('13:00') })
    await save()
    expect(only()).toMatchObject({ name: 'Morning', enabled: true, schedule: there('12:00') })
  })

  test("keeps the model someone gave it since, and takes the one picked here, also the agent's again", async () => {
    await half(fields({ model: 'luna' }))
    server.put('made-1', { model: 'terra' })
    await save(fields({ model: 'luna' }))
    expect(only()).toMatchObject({ model: 'terra', schedule: there('12:00') })
    desk = new RoutineDesk(server)
    server.kept.clear()
    await half(fields({ model: 'luna' }))
    await save(fields({ model: null }))
    expect(only()).toMatchObject({ model: null, schedule: there('12:00') })
  })

  test('is not saved over what cannot be read, and is once it can', async () => {
    await half()
    server.put('made-1', { name: 'Theirs' })
    server.unread = new No(true)
    const before = server.calls.length
    await expect(save()).rejects.toThrow('No')
    expect(server.calls).toHaveLength(before)
    expect(desk.saved).toBe(true)
    server.unread = null
    await save()
    expect(only()).toMatchObject({ name: 'Theirs', schedule: there('12:00') })
  })

  test('refused with the routine still there, is the same one in the next save', async () => {
    await half(undefined, false)
    server.refusing = true
    await expect(save(fields({ name: 'Evening' }))).rejects.toMatchObject({ offline: false })
    expect(desk.saved).toBe(true)
    await save(fields({ name: 'Evening' }))
    expect(only()).toMatchObject({ id: 'made-1', name: 'Evening', schedule: there('12:00') })
  })

  test('deleted since, is said to be gone by the server, and only the next save makes another', async () => {
    await half()
    server.kept.clear()
    server.unreached = true
    await expect(save()).rejects.toMatchObject({ offline: true })
    expect(desk.saved).toBe(true) // no one said that it is gone
    await expect(save()).rejects.toMatchObject({ offline: false })
    expect(server.kept.size).toBe(0)
    expect(desk.saved).toBe(false)
    await save()
    expect(only()).toMatchObject({ name: 'Morning', schedule: there('12:00') })
  })

  test('is one there was too, turned on where nothing told the clock and with another time picked', async () => {
    const existing = Routine.decode(server.put('r', { name: 'Morning', agentId: 'a', conversationId: 'dm', prompt: 'Sum up', enabled: false, schedule: { ...there('12:00'), once: true } }))
    const f = { ...opened(existing), enabled: true, time: 9 * 60 }
    server.next.push(() => {}, () => { throw new No(true) })
    await save(f, existing)
    server.put('r', { name: 'Theirs', enabled: false, lastAt: 5 })
    await save(f, existing)
    expect(only()).toMatchObject({ name: 'Theirs', enabled: false, schedule: { time: '12:00', once: true } })
  })
})

test('a change to a routine has no id, lost or not', async () => {
  const existing = Routine.decode(server.put('r', { name: 'Morning', agentId: 'a', conversationId: 'dm', prompt: 'Sum up', enabled: true, schedule: there('12:00') }))
  server.next.push(() => { throw new No(true) })
  await save(fields({ name: 'Evening' }), existing)
  expect(server.calls).toEqual([1].map(() => ({ routine: { id: 'r', name: 'Evening', agentId: 'a', conversationId: 'dm', prompt: 'Sum up', enabled: true, schedule: there('12:00'), wasEnabled: true, wasSchedule: there('12:00') } })))
})

test("a change takes the model it opened with once another one's save got no answer, and not for any other change", async () => {
  const kept = { name: 'Morning', agentId: 'a', conversationId: 'dm', prompt: 'Sum up', enabled: true, schedule: there('12:00') }
  const change = async (model: string | null, f: Partial<RoutineFields>[]): Promise<void> => {
    server = new Server()
    desk = new RoutineDesk(server)
    const existing = Routine.decode(server.put('r', { ...kept, model }))
    const [first, then] = f.map((more) => ({ ...opened(existing), ...more }))
    server.next.push(() => { throw new No(true) })
    server.unread = new No(true)
    await expect(save(first, existing)).rejects.toThrow('No')
    server.unread = null
    await save(then, existing)
    const recovered = desk.recovered!
    await desk.save(new RoutineForm(recovered.item, PHONE, recovered.start), recovered.fields, 'dm', server.list)
  }
  await change(null, [{ model: 'luna' }, {}])
  expect(only().model).toBeNull()
  await change('luna', [{ model: null }, {}])
  expect(only().model).toBe('luna')
  await change('luna', [{ name: 'Evening' }, {}])
  expect(server.calls.some(({ routine }) => 'model' in routine)).toBe(false)
})

test('a second save on a legacy server checks without silently creating twice', async () => {
  server = new Server(false)
  desk = new RoutineDesk(server)
  await lose()
  await save().catch(() => {})
  expect(server.calls).toHaveLength(1)
})

test('a receipt check binds the latest edits made while the answer was pending', async () => {
  await lose()
  server.visible = true
  const checking = desk.save(new RoutineForm(null, PHONE, null), fields(), 'dm', server.list, 'check')
  desk.edit(fields({ prompt: 'Later prompt' }))
  await checking
  expect(desk.status).toBe('edit')
  expect(desk.restored?.prompt).toBe('Later prompt')
  expect(desk.recovered?.fields.prompt).toBe('Later prompt')
  expect(server.calls).toHaveLength(1)
})

test('the receipt does not overwrite an independent routine edit or adjust its clock', async () => {
  await lose()
  const edit = server.formDrafts.form('routine', 'made-1')
  edit.send({ ...fields({ prompt: 'Independent change' }), days: [1], kind: 'routine' }, null)
  server.visible = true
  await save(fields({ prompt: 'Creation change' }))
  expect(desk.status).toBe('occupied')
  expect(desk.restored?.prompt).toBe('Creation change')
  expect(edit.get()?.current).toMatchObject({ prompt: 'Independent change' })
  expect(server.calls).toHaveLength(1)
  edit.discard()
  await save(fields({ prompt: 'Creation change' }))
  expect(desk.status).toBe('edit')
  expect(desk.recovered?.fields.prompt).toBe('Creation change')
})

test('a remounted editor keeps its separate creation when the original routine finally answers', async () => {
  const answer = Promise.withResolvers<void>()
  const requested = Promise.withResolvers<void>()
  const request = server.request.bind(server)
  server.request = async (method, params) => {
    const result = await request(method, params)
    if (method === 'saveRoutine' && server.calls.length === 1) {
      requested.resolve()
      await answer.promise
    }
    return result
  }
  const old = desk
  const writing = save()
  await requested.promise
  desk = new RoutineDesk(server, null)
  const next = fields({ prompt: 'New words' })
  server.unreached = true
  await expect(desk.save(new RoutineForm(null, PHONE, null), next, 'dm', server.list, 'another')).rejects.toThrow()
  answer.resolve()
  await writing
  expect(old.status).toBe('clear')
  expect(desk.restored?.prompt).toBe('New words')
  expect(desk.choice(next)).toBe('retry')
  expect(server.calls).toHaveLength(2)
})

test.each([false, true])('a lost edit waits for review when another person changes the routine, local edit %s', async edited => {
  const existing = Routine.decode(server.put('r', { name: 'Morning', agentId: 'a', conversationId: 'dm', prompt: 'Sum up', enabled: true, schedule: there('12:00') }))
  server.next.push(() => { throw new No(true) })
  server.unread = new No(true)
  await expect(save(fields({ prompt: 'Submitted' }), existing)).rejects.toThrow('No')
  server.unread = null
  server.put('r', { name: 'Theirs', prompt: 'Someone else' })
  const prompt = edited ? 'My latest words' : 'Submitted'
  await save(fields({ prompt }), existing)
  expect(server.calls).toHaveLength(1)
  expect(desk.status).toBe('edit')
  expect(desk.recovered).toMatchObject({ conflict: true, fields: { name: 'Theirs', prompt } })
  const { item, start, fields: next } = desk.recovered!
  await desk.save(new RoutineForm(item, PHONE, start), next, 'dm', server.list)
  expect(server.calls).toHaveLength(2)
  expect(only()).toMatchObject({ name: 'Theirs', prompt })
})

test('changing the hour does not replace newer days or recurrence after a lost edit', async () => {
  const existing = Routine.decode(server.put('r', { name: 'Morning', agentId: 'a', conversationId: 'dm', prompt: 'Sum up', enabled: true, schedule: there('12:00') }))
  server.next.push(() => {
    server.put('r', { name: 'Theirs', schedule: { time: '13:00', days: [2, 4], once: true } })
    throw new No(true)
  })
  await save(fields({ time: 600, prompt: 'Mine' }), existing)
  const { item, start, fields: next } = desk.recovered!
  expect(next.time).toBe(600)
  expect(next.once).toBe(true)
  expect(next.days).toEqual(new Set([2, 4]))
  await desk.save(new RoutineForm(item, PHONE, start), next, 'dm', server.list)
  expect(only().schedule).toEqual({ time: '13:00', days: [2, 4], once: true })
})

test('review after reopening checks for a second change before saving', async () => {
  const existing = Routine.decode(server.put('r', { name: 'Morning', agentId: 'a', conversationId: 'dm', prompt: 'Sum up', enabled: true, schedule: there('12:00') }))
  server.next.push(() => {
    server.put('r', { name: 'First change' })
    throw new No(true)
  })
  await save(fields({ prompt: 'Mine' }), existing)
  const { item, start, fields: next } = desk.recovered!
  desk = new RoutineDesk(server, item)
  server.put('r', { name: 'Second change' })
  await desk.save(new RoutineForm(item, PHONE, start), next, 'dm', server.list)
  expect(server.calls).toHaveLength(1)
  expect(desk.status).toBe('edit')
  expect(desk.recovered).toMatchObject({ conflict: true, fields: { name: 'Second change', prompt: 'Mine' } })
})

test('another daily run can change while a recovered edit is open', async () => {
  const schedule = { ...there('09:00'), times: ['09:00', '12:00'] }
  const existing = Routine.decode(server.put('r', { name: 'Morning', agentId: 'a', conversationId: 'dm', prompt: 'Sum up', enabled: true, schedule }))
  server.next.push(() => {
    server.put('r', { name: 'First change' })
    throw new No(true)
  })
  await save({ ...opened(existing), prompt: 'Mine' }, existing)
  const { item, start, fields: next } = desk.recovered!
  const later = { ...schedule, times: ['09:00', '15:00'] }
  server.put('r', { schedule: later })
  await desk.save(new RoutineForm(item, PHONE, start), next, 'dm', server.list)
  expect(server.calls).toHaveLength(1)
  expect(desk.status).toBe('edit')
  const reviewed = desk.recovered!
  await desk.save(new RoutineForm(reviewed.item, PHONE, reviewed.start), reviewed.fields, 'dm', server.list)
  expect(only()).toMatchObject({ prompt: 'Mine', schedule: later })
})
