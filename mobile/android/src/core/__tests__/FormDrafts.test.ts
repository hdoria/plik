import { afterEach, expect, test, vi } from 'vitest'

import cases from '../../../../form-draft-cases.json'
import { decision, FormDrafts, type DraftStorage, type Result } from '../FormDrafts'
import { type JSON as Json, Routine } from '../Models'
import { RoutineDesk } from '../RoutineDesk'
import { newRoutine, RoutineForm } from '../RoutineForm'
import { SkillBook, SkillDesk } from '../Skills'

afterEach(() => { vi.restoreAllMocks() })

test.each(cases)('$name', ({ result, changed, protectedWindow, action }) => {
  expect(decision(result as Result, changed, protectedWindow)).toBe(action)
})

const week = 604800000
const first = { name: 'first', body: 'First recipe', description: 'For review', agents: [] }
const item = { ...first, id: 'mine', updatedAt: 12 }
const error = (code: string) => Object.assign(new Error('refused'), { code, offline: false, why: 'Reason' })
const storage = () => {
  let text = ''
  return { read: () => text, write: (value: string) => { text = value }, invalidate: () => { text = '' } }
}

class Line {
  readonly writes: Record<string, Json>[] = []
  readonly asked: string[] = []
  readonly receipts = new Map<Json, string>()
  list: Json = []
  supported = true
  issued = Date.now()
  answer: () => Promise<Json> = async () => { throw new Error('no answer') }
  lookup = async (id: Json) => this.receipts.get(id) ?? null
  serves() { return this.supported }
  request = async (method: string, params: Record<string, Json>): Promise<Json> => {
    this.asked.push(method)
    switch (method) {
      case 'beginFormSave':
        expect(params).toEqual({})
        return `form1:${this.issued}:${crypto.randomUUID()}`
      case 'skillMade': case 'routineMade': return await this.lookup(params.clientId!)
      case 'listSkills': return this.list
      case 'saveRoutine': case 'saveSkill':
        this.writes.push(params)
        return await this.answer()
      default: throw new Error('Unexpected method')
    }
  }
  open(vault: DraftStorage = storage(), scope = 'server/account', allowed: () => boolean = () => true) {
    const drafts = new FormDrafts(this, vault, undefined, undefined, allowed)
    drafts.open(scope)
    const book = new SkillBook(this.request, () => {})
    book.opened([])
    const desk = new SkillDesk(book, null, undefined, drafts)
    return { drafts, desk, book }
  }
  async lose(vault = storage()) {
    const opened = this.open(vault)
    opened.desk.edit(f => f.with(first))
    expect(vault.read()).toBe('')
    expect(await opened.desk.save()).toBe(false)
    return { ...opened, id: this.writes[0]!.clientId!, vault }
  }
}

test('waits for both the receipt and a list, then retries identical words only on explicit request', async () => {
  const line = new Line()
  line.list = [{ ...item, id: 'theirs' }]
  const { desk, id, vault } = await line.lose()
  expect(line.asked).toEqual(['beginFormSave', 'saveSkill', 'skillMade', 'listSkills'])
  expect(id).toMatch(/^form1:/)
  expect(desk.choice).toBe('retry')
  expect(await desk.save()).toBe(false)
  expect(line.writes).toHaveLength(1)
  line.answer = async () => item
  expect(await desk.save('retry')).toBe(true)
  expect(line.writes[1]).toEqual(line.writes[0])
  expect(vault.read()).toBe('')
})

test.each([false, true])('after restart binds later words to the receipt only, conflict: %s', async conflict => {
  const line = new Line()
  const { desk, id, vault } = await line.lose()
  desk.edit(f => f.with({ body: 'Later words' }))
  const reopened = line.open(vault).desk
  expect(reopened.form.body).toBe('Later words')
  expect(reopened.choice).toBe('confirm')
  line.receipts.set(id, 'mine')
  line.list = [{ ...item, id: 'theirs' }, { ...item, body: conflict ? 'Someone else' : item.body }]
  expect(await reopened.save('another')).toBe(false)
  expect(reopened.form.opened?.id).toBe('mine')
  expect(reopened.notice?.kind).toBe(conflict ? 'changed' : 'recovered')
  expect(line.writes).toHaveLength(1)
  line.answer = async () => ({ ...item, body: 'Later words', updatedAt: 20 })
  expect(await (conflict ? reopened.saveOver() : reopened.save())).toBe(true)
  expect(line.writes[1]).toMatchObject({ skill: { id: 'mine', body: 'Later words' }, expectedAt: 12 })
  expect(line.writes[1]).not.toHaveProperty('clientId')
  expect(vault.read()).toBe('')
})

test('a receipt without a visible item blocks both creation actions, even after restart', async () => {
  const line = new Line()
  const { id, desk, vault } = await line.lose()
  line.receipts.set(id, 'mine')
  expect(await desk.save('retry')).toBe(false)
  expect(desk.choice).toBe('check')
  line.receipts.clear()
  const next = line.open(vault).desk
  expect(await next.save('another')).toBe(false)
  expect(line.writes).toHaveLength(1)
  line.list = [item]
  expect(await next.save('check')).toBe(true)
})

test.each([-week, week, -1])('clock movement by %i ms cannot authorize a new write', async shift => {
  const line = new Line()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(line.issued)
  const { desk, vault } = await line.lose()
  clock.mockReturnValue(line.issued + shift)
  expect(desk.choice).toBe('confirm')
  expect(await desk.save('retry')).toBe(false)
  expect(line.writes).toHaveLength(1)
  expect(line.open(vault).desk.form.body).toBe(first.body)
})

test('expiry at write keeps the unknown original, even when the device thinks it is protected', async () => {
  const line = new Line()
  const { desk, id, vault } = await line.lose()
  line.answer = async () => { throw error('form-expired') }
  expect(await desk.save('retry')).toBe(false)
  expect(line.writes[1]).toEqual(line.writes[0])
  const next = line.open(vault).desk
  expect(next.choice).toBe('confirm')
  expect(await next.save('retry')).toBe(false)
  expect(line.writes).toHaveLength(2)
  line.receipts.set(id, 'mine')
  line.list = [item]
  expect(await next.save('check')).toBe(true)
})

test.each([0, week])('a refused retry does not reset the first notice deadline after %i ms', async elapsed => {
  const line = new Line()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(line.issued)
  const { desk, id, vault } = await line.lose()
  line.answer = async () => { throw error('form-expired') }
  await desk.save('retry')
  const resumed = line.open(vault).desk
  expect(resumed.choice).toBe('confirm')
  line.answer = async () => ({ ...item, id: 'second' })
  expect(await resumed.save('another')).toBe(true)
  clock.mockReturnValue(line.issued + elapsed)
  line.receipts.set(id, 'mine')
  const restored = line.open(vault)
  await restored.drafts.updated('skill', () => true)
  expect(restored.drafts.notices).toEqual(elapsed === 0 ? [{ kind: 'skill', id: 'mine' }] : [])
  await line.open(vault).drafts.updated('skill', () => true)
  expect(vault.read()).not.toContain(id)
})

test.each(['refused', 'lost', 'saved'])('a second attempt (%s) never absorbs the first, whose reference notifies once', async outcome => {
  const line = new Line()
  const { desk, vault, id } = await line.lose()
  desk.edit(f => f.with({ body: 'Different' }))
  if (outcome === 'refused') line.answer = async () => { throw error('invalid') }
  if (outcome === 'saved') line.answer = async () => ({ ...item, id: 'second', body: 'Different' })
  expect(await desk.save('another')).toBe(outcome === 'saved')
  expect(line.writes[1]?.clientId).not.toBe(id)
  expect(vault.read()).not.toContain(first.body)
  expect(vault.read()).toContain(id)
  const restored = line.open(vault)
  line.receipts.set(id, 'mine')
  await restored.drafts.updated('skill', () => false)
  expect(restored.drafts.notices).toEqual([])
  await restored.drafts.updated('skill', () => true)
  expect(restored.drafts.notices).toEqual([{ kind: 'skill', id: 'mine' }])
  expect(restored.desk.form.opened).toBeNull()
  if (outcome === 'lost') expect(restored.desk.form.body).toBe('Different')
  const again = line.open(vault)
  await again.drafts.updated('skill', () => true)
  expect(again.drafts.notices).toEqual([])
})

test('a definitive refusal shows its reason and a subsequent save starts fresh', async () => {
  const line = new Line()
  const { desk } = line.open()
  desk.edit(f => f.with(first))
  line.answer = async () => { throw error('invalid') }
  await desk.save()
  expect(desk.notice).toMatchObject({ kind: 'refused', error: { why: 'Reason' } })
  line.answer = async () => item
  expect(await desk.save()).toBe(true)
  expect(line.writes[1]?.clientId).not.toBe(line.writes[0]?.clientId)
})

test('a failed lookup prevents a retry and a legacy attempt cannot become protected after upgrade', async () => {
  const line = new Line()
  line.supported = false
  const { desk } = await line.lose()
  line.supported = true
  expect(await desk.save('retry')).toBe(false)
  expect(desk.choice).toBe('confirm')
  expect(line.writes).toHaveLength(1)
  const modern = new Line()
  modern.lookup = async () => { throw new Error('offline') }
  const lost = await modern.lose()
  expect(lost.desk.choice).toBe('confirm')
  expect(await lost.desk.save('retry')).toBe(false)
  expect(modern.writes).toHaveLength(1)
})

test('sign out or loss of access during a lookup suppresses late answers and erases protected text', async () => {
  for (const logout of [true, false]) {
    const line = new Line()
    const { vault } = await line.lose()
    let allowed = true
    const { drafts, desk } = line.open(vault, 'server/account', () => allowed)
    const delayed = Promise.withResolvers<string>()
    line.lookup = () => delayed.promise
    const done = desk.save('check')
    if (logout) drafts.clear()
    else { allowed = false; drafts.review(); allowed = true }
    delayed.resolve('mine')
    expect(await done).toBe(false)
    expect(desk.draft.valid()).toBe(false)
    expect(vault.read()).toBe('')
    expect(line.asked.at(-1)).toBe('skillMade')
  }
})

test('a different server, account or revoked access cannot restore the draft', async () => {
  for (const scope of ['other/account', 'server/other', 'server/account']) {
    const line = new Line()
    const { vault } = await line.lose()
    const opened = line.open(vault, scope, () => scope !== 'server/account')
    expect(opened.desk.form.body).toBe('')
    expect(vault.read()).toBe('')
  }
})

test('a pending routine retains only editable fields and its original destination across a restart', async () => {
  const line = new Line()
  const vault = storage()
  const existing = Routine.decode({ id: 'r', name: 'Digest', agentId: 'agent', conversationId: 'dm-id', prompt: 'Start', trigger: { webhook: 'secret' }, credentials: 'secret' })
  const form = new RoutineForm(existing, 0, { ...newRoutine })
  const server = () => ({ formDrafts: line.open(vault).drafts, request: line.request, routinesNow: async () => { throw new Error('List unavailable') } })
  const desk = new RoutineDesk(server(), existing)
  const mine = { ...form.opened('agent', () => false, []), prompt: 'First' }
  await expect(desk.save(form, mine, 'dm-id', [])).rejects.toThrow()
  desk.edit({ ...mine, prompt: 'Latest' })
  expect(vault.read()).not.toMatch(/secret|credentials|webhook|trigger/)
  expect(line.writes[0]).not.toHaveProperty('clientId')
  const next = new RoutineDesk(server(), existing)
  expect(next.restored?.prompt).toBe('Latest')
  expect(next.draft.get()?.conversation).toBe('dm-id')
  next.draft.discard()
  expect(vault.read()).toBe('')
})

test('losing the destination while the server issues an id prevents writing or retaining the routine', async () => {
  const line = new Line()
  const vault = storage()
  let visible = true
  const drafts = new FormDrafts(line, vault, undefined, undefined,
    (_kind, _target, draft) => visible || draft?.conversation !== 'channel')
  drafts.open('server/account')
  const desk = new RoutineDesk({ formDrafts: drafts, request: line.request, routinesNow: async () => [] }, null)
  const form = new RoutineForm(null, 0, null)
  const fields = { ...newRoutine, name: 'Summary', agentId: 'agent', place: 'channel', prompt: 'Summarize' }
  const saving = desk.save(form, fields, 'channel', [])
  expect(line.asked).toEqual(['beginFormSave'])
  visible = false
  drafts.review()
  await saving
  expect(line.writes).toHaveLength(0)
  expect(vault.read()).toBe('')
  expect(desk.draft.valid()).toBe(false)
})

test('a slow phone cannot retry but still follows the first receipt for at most seven days', async () => {
  const line = new Line()
  const started = line.issued - 60_000
  const clock = vi.spyOn(Date, 'now').mockReturnValue(started)
  const { desk, id, vault } = await line.lose()
  expect(desk.choice).toBe('confirm')
  expect(await desk.save('retry')).toBe(false)
  expect(line.writes).toHaveLength(1)
  line.answer = async () => { throw error('invalid') }
  expect(await desk.save('another')).toBe(false)
  expect(line.writes[1]?.clientId).not.toBe(id)
  expect(vault.read()).toContain(id)
  const { drafts } = line.open(vault)
  expect(vault.read()).toContain(id)
  clock.mockReturnValue(started + week)
  drafts.review()
  expect(vault.read()).toBe('')
})

test('a late save from a previous editor cannot discard another creation', async () => {
  const line = new Line()
  const vault = storage()
  const { drafts, desk, book } = line.open(vault)
  const old = Promise.withResolvers<Json>()
  const sent = Promise.withResolvers<void>()
  line.answer = () => { sent.resolve(); return old.promise }
  desk.edit(f => f.with(first))
  const saving = desk.save()
  await sent.promise
  const second = new SkillDesk(book, null, undefined, drafts)
  await second.save('check')
  second.edit(f => f.with({ body: 'New words' }))
  line.answer = async () => { throw new Error('offline') }
  expect(await second.save('another')).toBe(false)
  expect(second.choice).toBe('retry')
  old.resolve(item)
  expect(await saving).toBe(false)
  expect(second.choice).toBe('retry')
  expect(line.open(vault).desk.form.body).toBe('New words')
})

test('a pending independent edit blocks recovery into its slot until it is resolved', async () => {
  const line = new Line()
  const { drafts, desk, id, vault } = await line.lose()
  desk.edit(f => f.with({ body: 'Updated creation' }))
  const edit = drafts.form('skill', item.id)
  edit.send({ kind: 'skill', ...first, body: 'Independent draft' }, null, { revision: 12 })
  line.receipts.set(id, item.id)
  line.list = [item]
  expect(await desk.save('check')).toBe(false)
  expect(desk.notice?.kind).toBe('occupied')
  expect(vault.read()).toContain('Updated creation')
  expect(vault.read()).toContain('Independent draft')
  expect(desk.choice).toBe('check')
  edit.discard()
  expect(await desk.save('check')).toBe(false)
  expect(desk.notice?.kind).toBe('recovered')
  expect(desk.form.opened?.id).toBe(item.id)
  expect(desk.form.body).toBe('Updated creation')
})

function unreliableVault() {
  const vault = storage()
  return {
    blocked: false,
    read: vault.read,
    invalidate: vault.invalidate,
    write(text: string) {
      if (this.blocked) throw new Error('Secure storage unavailable')
      vault.write(text)
    },
  }
}

test('a skill waits for protected storage before sending and keeps the form editable', async () => {
  const line = new Line()
  const vault = unreliableVault()
  const { desk } = line.open(vault)
  desk.edit(f => f.with(first))
  vault.blocked = true
  line.answer = async () => item
  expect(await desk.save()).toBe(false)
  expect(line.writes).toHaveLength(0)
  expect(desk.notice?.kind).toBe('storage')
  expect(desk.form.body).toBe(first.body)
  expect(desk.choice).toBeNull()
  vault.blocked = false
  expect(await desk.save()).toBe(true)
  expect(line.writes).toHaveLength(1)
})

test('a routine never sends before storing its attempt and can be saved after storage returns', async () => {
  const line = new Line()
  const vault = unreliableVault()
  const desk = new RoutineDesk({ formDrafts: line.open(vault).drafts, request: line.request, routinesNow: async () => [] }, null)
  const form = new RoutineForm(null, 0, null)
  const fields = { ...newRoutine, name: 'Summary', agentId: 'agent', prompt: 'Summarize' }
  line.answer = async () => ({ id: 'routine' })
  vault.blocked = true
  await desk.save(form, fields, 'dm', [])
  expect(line.writes).toHaveLength(0)
  expect(desk.status).toBe('storage')
  expect(desk.choice(fields)).toBeNull()
  vault.blocked = false
  await desk.save(form, fields, 'dm', [])
  expect(desk.status).toBeNull()
  expect(line.writes).toHaveLength(1)
})

test('a failed local replacement keeps the previous attempt, latest words and original receipt', async () => {
  const line = new Line()
  const vault = unreliableVault()
  const { desk } = line.open(vault)
  desk.edit(f => f.with(first))
  await desk.save()
  const id = line.writes[0]!.clientId!
  desk.edit(f => f.with({ body: 'Later words' }))
  const before = vault.read()
  vault.blocked = true
  expect(await desk.save('another')).toBe(false)
  expect(line.writes).toHaveLength(1)
  expect(desk.notice?.kind).toBe('storage')
  expect(desk.choice).toBe('confirm')
  expect(desk.form.body).toBe('Later words')
  expect(desk.draft.get()?.clientId).toBe(id)
  expect(vault.read()).toBe(before)
  vault.blocked = false
  const restored = line.open(vault)
  expect(restored.desk.form.body).toBe('Later words')
  line.answer = async () => ({ ...item, id: 'other', body: 'Later words' })
  expect(await restored.desk.save('another')).toBe(true)
  expect(line.writes).toHaveLength(2)
  line.receipts.set(id, 'mine')
  await restored.drafts.updated('skill', () => true)
  expect(restored.drafts.notices).toEqual([{ kind: 'skill', id: 'mine' }])
})

test.each(['logout', 'access loss'])('a storage failure after %s does not show a warning or retain words', async reason => {
  const line = new Line()
  const vault = unreliableVault()
  const warn = vi.fn()
  let allowed = true
  const drafts = new FormDrafts(line, vault, undefined, warn, () => allowed)
  drafts.open('server/account')
  const draft = drafts.form('skill', null)
  draft.send({ kind: 'skill', ...first }, crypto.randomUUID())
  vault.blocked = true
  if (reason === 'logout') drafts.clear()
  else { allowed = false; drafts.review() }
  expect(warn).not.toHaveBeenCalled()
  expect(draft.valid()).toBe(false)
  expect(drafts.has('skill', null)).toBe(false)
  expect(line.open(vault).desk.form.body).toBe('')
})

test('a routine keeps the first id across failed local retries and replacements', async () => {
  const line = new Line()
  const vault = unreliableVault()
  const { drafts } = line.open(vault)
  const desk = new RoutineDesk({ formDrafts: drafts, request: line.request, routinesNow: async () => [] }, null)
  const form = new RoutineForm(null, 0, null)
  const fields = { ...newRoutine, name: 'Digest', agentId: 'agent', prompt: 'First request' }
  await expect(desk.save(form, fields, 'dm', [])).rejects.toThrow()
  const id = line.writes[0]!.clientId!
  vault.blocked = true
  await desk.save(form, fields, 'dm', [], 'retry')
  expect(desk.status).toBe('storage')
  expect(desk.choice(fields)).toBe('retry')
  const changed = { ...fields, prompt: 'New words' }
  desk.edit(changed)
  await desk.save(form, changed, 'dm', [], 'another')
  expect(desk.status).toBe('storage')
  expect(desk.restored?.prompt).toBe(changed.prompt)
  expect(desk.draft.get()?.clientId).toBe(id)
  expect(line.writes).toHaveLength(1)
  vault.blocked = false
  line.answer = async () => ({ id: 'second' })
  await desk.save(form, changed, 'dm', [], 'another')
  expect(desk.status).toBeNull()
  expect(line.writes).toHaveLength(2)
  expect(line.writes[1]?.clientId).not.toBe(id)
  expect(vault.read()).toContain(id)
  expect(vault.read()).not.toContain(fields.prompt)
  line.receipts.set(id, 'first')
  await drafts.updated('routine', () => true)
  expect(drafts.notices).toEqual([{ kind: 'routine', id: 'first' }])
})

test('an expired retry stays disabled when the protected copy is temporarily read-only', async () => {
  const line = new Line()
  const vault = unreliableVault()
  const expired = new Set<string>()
  const journal = { ...vault, expired: () => [...expired], expire: (id: string) => expired.add(id) }
  const { desk } = line.open(journal)
  desk.edit(f => f.with(first))
  await desk.save()
  line.answer = async () => { journal.blocked = true; throw error('form-expired') }
  await desk.save('retry')
  const resumed = line.open(journal)
  expect(resumed.desk.choice).toBe('confirm')
  expect(resumed.desk.form.body).toBe(first.body)
})

test('a late notice stays dismissed if secure writes fail while checking the first receipt', async () => {
  const line = new Line()
  const vault = unreliableVault()
  const { desk, drafts, id } = await line.lose(vault)
  desk.edit(f => f.with({ body: 'Later' }))
  line.answer = async () => ({ ...item, id: 'second', body: 'Later' })
  await desk.save('another')
  vault.blocked = true
  line.receipts.set(id, 'mine')
  await drafts.updated('skill', () => true)
  expect(drafts.notices).toHaveLength(1)
  const resumed = line.open(vault)
  await resumed.drafts.updated('skill', () => true)
  expect(resumed.drafts.notices).toEqual([])
})
