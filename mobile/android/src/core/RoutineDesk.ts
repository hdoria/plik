import { type DraftForm, FormDrafts, type Intent, type RoutineWords } from './FormDrafts'
import { type InviteLine, refused } from './InviteDesk'
import { type JSON, type Routine, at, deepEqual, obj } from './Models'
import { type RoutineFields, RoutineForm, type ServerClock, retimed } from './RoutineForm'

const words = ({ name, agentId, place, prompt, model, enabled, once, time, days }: RoutineFields): RoutineWords =>
  ({ kind: 'routine', name, agentId, place, prompt, model, enabled, once, time, days: [...days].sort() })

function fields(w: RoutineWords): RoutineFields {
  const { kind: _, ...rest } = w
  return { ...rest, days: new Set(w.days) }
}

function rebased(start: RoutineFields, local: RoutineFields, keep: (key: keyof RoutineFields) => boolean): RoutineFields {
  const current = { ...start }
  for (const k of ['name', 'prompt', 'model', 'enabled', 'agentId', 'place', 'time', 'days', 'once'] as const) {
    if (keep(k)) Object.assign(current, { [k]: local[k] })
  }
  return current
}

/** One the server has, whose time is still to be put right, by `clock`. */
interface MadeRoutine {
  readonly clock: ServerClock
  /** As it went up, by the clock taken for the server's. */
  readonly sent: Record<string, JSON>
  /** All that this form may have given it since, by `clock`: as it was made, and as each save with no answer had it. */
  readonly given: Record<string, JSON>[]
}

/** Who asks the server (the Store), and says how the routines are by now, or throws. */
export interface RoutineServer extends InviteLine {
  readonly formDrafts?: FormDrafts
  readonly routines?: readonly Routine[]
  conversation?(id: string): { isChannel: boolean } | null
  routinesNow(): Promise<readonly Routine[]>
}

export class RoutineDesk {
  private made: MadeRoutine | null = null
  private modelInDoubt = false
  private readonly drafts: FormDrafts
  draft: DraftForm
  private initialized: boolean
  recovered: { item: Routine; fields: RoutineFields; start: RoutineFields; conflict: boolean } | null = null
  status: 'unknown' | 'edit' | 'clear' | 'occupied' | 'storage' | null = null

  constructor(private readonly line: RoutineServer, existing?: Routine | null) {
    this.drafts = line.formDrafts ?? new FormDrafts({ serves: () => false, request: line.request.bind(line) })
    this.initialized = existing !== undefined
    this.draft = this.drafts.form('routine', existing?.id ?? null)
  }

  get saved(): boolean { return this.made !== null }

  get original(): RoutineFields | null {
    const base = this.draft.get()?.base
    return base ? fields(base) : null
  }

  get restored(): RoutineFields | null {
    const value = this.draft.get()?.current
    return value?.kind === 'routine' ? fields(value) : null
  }

  edit(f: RoutineFields): void { this.draft.edit(words(f)) }

  choice(f: RoutineFields) {
    return this.draft.choice(words(f))
  }

  private async check(form: RoutineForm, intent: Intent) {
    const d = this.draft.get()
    if (d?.sent.kind !== 'routine') return 'clear'
    const before = fields(d.sent)
    const sentForm = new RoutineForm(form.existing, d.phone, d.base && fields(d.base))
    const sent = sentForm.params(before, d.conversation, { offset: d.offset }).routine
    const result = await this.draft.check(intent, () => this.line.routinesNow(), r =>
      r.name.trim() === before.name.trim() && r.prompt.trim() === before.prompt.trim() && r.enabled === before.enabled &&
      r.agentId === before.agentId && r.conversationId === d.conversation && r.model === before.model && !retimed(sent.schedule, r.schedule))
    if (result.action === 'edit' || result.action === 'done') {
      const { item } = result
      const f = this.restored
      if (!f) return 'clear'
      if (this.draft.occupied(item.id)) return 'occupied'
      const right = !retimed(sent.schedule, item.schedule) && sentForm.moved(item.raw, { offset: d.offset }, before)
      if (result.action === 'done') {
        if (right) await this.correct(sentForm, before, d.conversation, sent, right, item.raw)
        if (this.status === 'occupied' || this.status === 'storage') return this.status
        this.draft.discard()
        return 'done'
      } else {
        const start = new RoutineForm(item, form.phoneOffset, null).opened(undefined,
          id => this.line.conversation?.(id)?.isChannel ?? before.place === id, [item])
        // Keep both edits since the unanswered send and fields changed in
        // that send if the server has a different version of the routine.
        const conflict = d.target !== null && result.conflict
        const base = d.base && fields(d.base)
        const current = rebased(start, f, k =>
          !deepEqual(f[k], before[k]) || (conflict && (!base || !deepEqual(before[k], base[k]))) ||
          (!!right && (k === 'time' || k === 'days')))
        this.recovered = { item, start, fields: current, conflict: result.conflict }
        this.draft.bind(item.id, words(current), 0, result.conflict, words(start))
        return 'edit'
      }
    }
    return result.action
  }

  async save(form: RoutineForm, f: RoutineFields, conversationId: string, routines: readonly Routine[], intent: Intent = 'save'): Promise<void> {
    if (!this.initialized) {
      this.draft = this.drafts.form('routine', form.existing?.id ?? null)
      this.initialized = true
    }
    this.status = null
    if (!this.draft.valid()) { this.status = 'clear'; return }
    this.edit(f)
    if (this.made !== null && intent !== 'check') {
      const { made } = this
      const now = await this.reread(made)
      if (!this.draft.valid()) { this.status = 'clear'; return }
      if (!this.draft.send(words(f), null, { conversation: conversationId, offset: made.clock.offset, phone: form.phoneOffset })) {
        this.status = this.draft.valid() ? 'storage' : 'clear'
        return
      }
      await this.putRight(made, form.params(f, conversationId, made.clock).routine, now)
      this.draft.discard()
      return
    }
    const d = this.draft.get()
    let clock = form.clock(routines)
    let clientId: string | null = null
    if (d?.pending) {
      const action = await this.check(form, intent)
      if (action === 'resend') {
        clientId = d.clientId
        clock = { offset: d.offset }
        conversationId = d.conversation
        form = new RoutineForm(null, d.phone, null)
      } else if (action !== 'save') {
        this.status = action === 'done' ? null : action
        return
      }
    } else if (intent !== 'save') { this.status = 'unknown'; return }
    if (d && !d.pending && d.target && d.base) {
      const list = await this.line.routinesNow()
      if (!this.draft.valid()) { this.status = 'clear'; return }
      const item = list.find(r => r.id === d.target)
      if (!item || !deepEqual(this.restored, f)) { this.status = 'unknown'; return }
      const base = fields(d.base)
      const start = new RoutineForm(item, form.phoneOffset, null).opened(undefined,
        id => this.line.conversation?.(id)?.isChannel ?? base.place === id, [item])
      if (!deepEqual(start, base) || !deepEqual(item.schedule, form.existing?.schedule) || !deepEqual(item.trigger, form.existing?.trigger)) {
        const current = rebased(start, f, k => !deepEqual(f[k], base[k]))
        this.recovered = { item, start, fields: current, conflict: true }
        this.draft.bind(item.id, words(current), 0, true, words(start))
        this.status = 'edit'
        return
      }
    }
    if (!clientId && !form.existing) clientId = await this.draft.begin()
    if (!this.draft.valid()) { this.status = 'clear'; return }
    if (d && !deepEqual(this.restored, f)) { this.status = 'unknown'; return }
    const routine = form.params(f, conversationId, clock).routine
    if (intent === 'retry' && this.draft.choice(words(f)) !== 'retry') { this.status = 'unknown'; return }
    const stored = intent === 'retry' ? this.draft.retain() : this.draft.send(words(f), clientId, {
      conversation: conversationId, offset: clock.offset, phone: form.phoneOffset, base: form.start && words(form.start),
    })
    if (!this.draft.valid()) { this.status = 'clear'; return }
    if (!stored) { this.status = 'storage'; return }
    let answer: JSON | null
    try {
      answer = clientId ? await this.line.request('saveRoutine', { routine, clientId }) : await this.change(routine, f)
      const id = obj(answer)?.id
      if (typeof id !== 'string' || !id || (form.existing && form.existing.id !== id)) throw new Error('Missing routine')
    } catch (error) {
      if (!this.draft.valid()) { this.status = 'clear'; return }
      if (this.draft.refused(error)) throw error
      const action = await this.check(form, 'check')
      if (action === 'done') return
      this.status = action === 'save' || action === 'resend' ? 'unknown' : action
      if (this.status === 'unknown') throw error
      return
    }
    if (!this.draft.valid()) { this.status = 'clear'; return }
    const now = obj(answer) ?? {}
    if (!deepEqual(this.restored, f) && typeof now.id === 'string') {
      this.draft.identify(now.id)
      const action = await this.check(form, 'check')
      this.status = action === 'done' ? null : action === 'save' || action === 'resend' ? 'unknown' : action
      return
    }
    const right = form.moved(answer, clock, f)
    if (right && !retimed(routine.schedule, now.schedule)) await this.correct(form, f, conversationId, routine, right, now)
    if (this.status === null) this.draft.discard()
  }

  private async correct(form: RoutineForm, f: RoutineFields, conversation: string, sent: Record<string, JSON>, clock: ServerClock, now: Record<string, JSON>) {
    const id = clock.savedId
    if (!id) return
    // The response may beat the list notification. Verify access before switching to an edit.
    if (this.line.routines && !this.line.routines.some(r => r.id === id)) {
      const list = await this.line.routinesNow()
      if (!this.draft.valid() || !list.some(r => r.id === id)) throw new Error('Unconfirmed routine')
    }
    if (this.draft.occupied(id)) {
      this.draft.identify(id)
      this.status = 'occupied'
      return
    }
    const mine = form.params(f, conversation, clock).routine
    this.made = { clock, sent, given: [mine] }
    this.draft.bind(id, words(f), 0, false)
    if (!this.draft.valid()) return
    if (!this.draft.send(words(f), null, { conversation, offset: clock.offset, phone: form.phoneOffset })) {
      this.status = this.draft.valid() ? 'storage' : 'clear'
      return
    }
    await this.putRight(this.made, mine, now)
  }

  /** One the server has already. Its model is left out while it is the one the form opened with, but for that doubt. */
  private async change(routine: Record<string, JSON>, { model }: RoutineFields): Promise<JSON | null> {
    const whole = this.modelInDoubt ? { ...routine, model } : routine
    try {
      return await this.line.request('saveRoutine', { routine: whole })
    } catch (error) {
      if (!refused(error) && 'model' in whole) this.modelInDoubt = true
      throw error
    }
  }

  /** How it is by now, or null when it isn't there: someone may have changed it since. With no answer, nothing is saved over it. */
  private async reread(made: MadeRoutine): Promise<Record<string, JSON> | null> {
    return (await this.line.routinesNow()).find((r) => r.id === made.clock.savedId)?.raw ?? null
  }

  /** Its time on the server's clock. Over the routine as it was `read`, only what this person wrote since it was made goes. */
  private async putRight({ sent, given }: MadeRoutine, mine: Record<string, JSON>, read: Record<string, JSON> | null): Promise<void> {
    const now = read ?? {}
    // Against all it may have had from here: a word put back as it was is written too, once another one may have got there.
    const wrote = (key: string): boolean => given.some((g) => !deepEqual(bare(g[key]), bare(mine[key])))
    const routine = { ...mine }
    for (const key of ['name', 'agentId', 'conversationId', 'prompt']) if (!wrote(key)) routine[key] = at(now, key) ?? mine[key]!
    if (!wrote('model')) delete routine.model
    // Another time than the one it was made with is right by now, or someone picked it.
    if (!wrote('schedule') && retimed(sent.schedule, now.schedule)) routine.schedule = at(now, 'schedule') ?? mine.schedule!
    if (wrote('enabled')) {
      delete routine.wasEnabled
      delete routine.wasSchedule
    } else {
      // To put its time right is not to pick another, which turns on again one that runs only once.
      const picked = wrote('schedule') && at(obj(now.schedule), 'once') === true && retimed(now.schedule, routine.schedule)
      if (!picked) routine.enabled = at(now, 'enabled') ?? mine.enabled!
      routine.wasEnabled = routine.enabled!
      routine.wasSchedule = picked ? now.schedule! : routine.schedule!
    }
    try {
      await this.line.request('saveRoutine', { routine })
    } catch (error) {
      if (!this.draft.valid()) return
      if (!refused(error)) {
        given.push(mine)
        const list = await this.line.routinesNow().catch(() => null)
        const item = list?.find(r => r.id === routine.id)
        if (item && this.draft.valid() && Object.entries(routine).every(([k, v]) =>
          k === 'wasEnabled' || k === 'wasSchedule' || deepEqual(bare(item.raw[k] ?? null), bare(v)))) return
      }
      else if (read === null) {
        // Deleted since: the server has said so, and the next save is of another one.
        this.made = null
        this.draft.discard()
      }
      throw error
    }
  }
}

/** Without what the server takes off a text's ends, which changes nothing in it. */
const bare = (value: JSON | undefined): JSON | undefined => (typeof value === 'string' ? value.trim() : value)
