import { type InviteLine, refused, refusedAs } from './InviteDesk'
import { type JSON, type Routine, at, deepEqual, obj, randomUUID } from './Models'
import { type RoutineFields, type RoutineForm, type ServerClock, retimed } from './RoutineForm'

/** A new routine as it went up: asked again, it goes just as it was, whatever the list says of the server's clock by then. */
interface SentRoutine {
  readonly fields: RoutineFields
  readonly conversationId: string
  readonly clock: ServerClock
  readonly routine: Record<string, JSON>
  /** Its own: the server answers a second request that has it with the routine the first one made. */
  readonly clientId: string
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
  routinesNow(): Promise<readonly Routine[]>
}

/**
 * The way to the server of a routine being written, in one form. A new one whose answer was lost is asked for again as it
 * was sent, and only then put right on the server's clock (`RoutineForm.moved`). (RoutineDesk.swift)
 */
export class RoutineDesk {
  /** New ones sent and never answered: each may be there. */
  private unanswered: SentRoutine[] = []
  private made: MadeRoutine | null = null
  /** A change that took a model never got its answer: the routine may have it by now. */
  private modelInDoubt = false

  constructor(private readonly line: RoutineServer) {}

  /** The routine is there, and only its time is still to be put right. */
  get saved(): boolean {
    return this.made !== null
  }

  /** Throws what the server refused, or that no answer came. */
  async save(form: RoutineForm, f: RoutineFields, conversationId: string, routines: readonly Routine[]): Promise<void> {
    if (this.made !== null) {
      const { made } = this
      return this.putRight(made, form.params(f, conversationId, made.clock).routine, await this.reread(made))
    }
    const sent = form.existing === null ? this.sending(form, f, conversationId, routines) : null
    const again = sent !== null && this.unanswered.includes(sent)
    const clock = sent?.clock ?? form.clock(routines)
    const routine = sent?.routine ?? form.params(f, conversationId, clock).routine
    const answer = sent === null ? await this.change(routine, f) : await this.create(sent)
    const now = obj(answer) ?? {}
    // Someone picked another time meanwhile, on the server's own clock: it stays.
    if (again && retimed(routine.schedule, now.schedule)) return
    const right = form.moved(answer, clock, f)
    if (right === null) return
    const mine = form.params(f, conversationId, right).routine
    this.made = { clock: right, sent: routine, given: [mine] }
    await this.putRight(this.made, mine, now)
  }

  /** The same new routine, sent and never answered, or this one, never sent. With other words it is another routine. */
  private sending(form: RoutineForm, f: RoutineFields, conversationId: string, routines: readonly Routine[]): SentRoutine {
    const before = this.unanswered.find((s) => s.conversationId === conversationId && deepEqual(tidy(s.fields), tidy(f)))
    if (before !== undefined) return before
    const clock = form.clock(routines)
    return { fields: f, conversationId, clock, routine: form.params(f, conversationId, clock).routine, clientId: randomUUID() }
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

  private async create(sent: SentRoutine): Promise<JSON | null> {
    try {
      return await this.line.request('saveRoutine', { routine: sent.routine, clientId: sent.clientId })
    } catch (error) {
      if (!refused(error)) {
        if (!this.unanswered.includes(sent)) this.unanswered.push(sent)
      } else if (refusedAs(error, 'not-found')) {
        // Made then, and deleted since: the server has said so, and the next save is of another one.
        this.unanswered = this.unanswered.filter((s) => s !== sent)
      }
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
      if (!refused(error)) given.push(mine)
      else if (read === null) {
        // Deleted since: the server has said so, and the next save is of another one.
        this.made = null
        this.unanswered = this.unanswered.filter((s) => s.routine !== sent)
      }
      throw error
    }
  }
}

/** Without what the server takes off a text's ends, which changes nothing in it. */
const bare = (value: JSON | undefined): JSON | undefined => (typeof value === 'string' ? value.trim() : value)

/** Without what the server takes off, which makes it no other routine. */
const tidy = (f: RoutineFields): RoutineFields => ({ ...f, name: f.name.trim(), prompt: f.prompt.trim() })
