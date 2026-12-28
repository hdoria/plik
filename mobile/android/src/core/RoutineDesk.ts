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

/**
 * The way to the server of a routine being written, in one form. A new one whose answer was lost is asked for again as it
 * was sent, and only then put right on the server's clock (`RoutineForm.moved`). (RoutineDesk.swift)
 */
export class RoutineDesk {
  /** New ones sent and never answered: each may be there. */
  private unanswered: SentRoutine[] = []
  /** The server has the routine, which is still to go once more by this clock. */
  private partial: ServerClock | null = null
  /** Of one asked for again: as it was sent, and as it came back. */
  private found: { readonly sent: Record<string, JSON>; readonly now: Record<string, JSON> } | null = null

  constructor(private readonly line: InviteLine) {}

  /** The routine is there, and only its time is still to be put right. */
  get saved(): boolean {
    return this.partial !== null
  }

  /** Throws what the server refused, or that no answer came. */
  async save(form: RoutineForm, f: RoutineFields, conversationId: string, routines: readonly Routine[]): Promise<void> {
    const sent = this.partial === null && form.existing === null ? this.sending(form, f, conversationId, routines) : null
    const again = sent !== null && this.unanswered.includes(sent)
    const clock = this.partial ?? sent?.clock ?? form.clock(routines)
    const answer = sent === null ? await this.change(form.params(f, conversationId, clock)) : await this.create(sent)
    if (sent !== null && again) {
      const now = obj(answer) ?? {}
      // Someone picked another time meanwhile, on the server's own clock: it stays.
      if (retimed(sent.routine.schedule, now.schedule)) return
      this.found = { sent: sent.routine, now }
    }
    const moved = form.moved(answer, clock, f)
    if (moved === null) return
    this.partial = moved
    await this.change(form.params(f, conversationId, moved))
  }

  /** The same new routine, sent and never answered, or this one, never sent. With other words it is another routine. */
  private sending(form: RoutineForm, f: RoutineFields, conversationId: string, routines: readonly Routine[]): SentRoutine {
    const before = this.unanswered.find((s) => s.conversationId === conversationId && deepEqual(tidy(s.fields), tidy(f)))
    if (before !== undefined) return before
    const clock = form.clock(routines)
    return { fields: f, conversationId, clock, routine: form.params(f, conversationId, clock).routine, clientId: randomUUID() }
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

  /** Over what someone else changed in the one found, only what this person wrote since goes. */
  private change({ routine }: { routine: Record<string, JSON> }): Promise<JSON | null> {
    const mine = { ...routine }
    if (this.found !== null) {
      const { sent, now } = this.found
      for (const key of ['name', 'agentId', 'conversationId', 'prompt', 'enabled']) {
        if (deepEqual(bare(mine[key]), bare(sent[key]))) mine[key] = at(now, key) ?? mine[key]!
      }
    }
    return this.line.request('saveRoutine', { routine: mine })
  }
}

/** Without what the server takes off a text's ends, which changes nothing in it. */
const bare = (value: JSON | undefined): JSON | undefined => (typeof value === 'string' ? value.trim() : value)

/** Without what the server takes off, which makes it no other routine. */
const tidy = (f: RoutineFields): RoutineFields => ({ ...f, name: f.name.trim(), prompt: f.prompt.trim() })
