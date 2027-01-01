import { type JSON, type Routine, arr, at, deepEqual, num, obj, plain } from './Models'
import { RoutineClock } from './RoutineClock'

/** What the form of a routine holds, with the days and the time on the phone's clock. */
export interface RoutineFields {
  name: string
  agentId: string
  /** A channel's id, or "dm". */
  place: string
  prompt: string
  /** Null: its agent's. */
  model: string | null
  enabled: boolean
  once: boolean
  /** Minutes since midnight. */
  time: number
  days: Set<number>
}

export const newRoutine: Readonly<RoutineFields> = {
  name: '', agentId: '', place: 'dm', prompt: '', model: null,
  enabled: true, once: false, time: 9 * 60, days: new Set([1, 2, 3, 4, 5]),
}

/** What is picked in the form, of all that the routine's sources depend on: who does it, and where it posts. */
export interface RoutineChoice {
  readonly agentId: string
  /** Null: a direct conversation that isn't the saved one, known only when it is saved. */
  readonly conversationId: string | null
}

type IsChannel = (conversationId: string) => boolean

/**
 * The form of a routine, new or `existing`, and all it sends up. The server keeps the days and the time on its own
 * clock and never says which: `phoneOffset` is this phone's, in minutes from UTC. `start`: the fields as it opened (`opened`),
 * null until it did. (RoutineForm.swift)
 */
export class RoutineForm {
  constructor(
    readonly existing: Routine | null,
    private readonly phoneOffset: number,
    private readonly start: RoutineFields | null,
  ) {}

  /** As it opens. `routines`: any of them may tell the server's clock. */
  opened(firstAgent: string | undefined, isChannel: IsChannel, routines: readonly Routine[]): RoutineFields {
    const r = this.existing
    const f: RoutineFields = { ...newRoutine, agentId: firstAgent ?? '' }
    if (r === null) return f
    f.name = r.name
    f.agentId = r.agentId
    f.prompt = r.prompt
    f.model = r.model
    f.enabled = r.enabled
    f.place = isChannel(r.conversationId) ? r.conversationId : 'dm'
    const s = obj(r.schedule)
    if (s !== undefined) {
      const days = arr(at(s, 'days'))
      if (days !== undefined) f.days = new Set(days.map(num).filter((d) => d !== undefined).map(Math.trunc))
      const time = plain(at(s, 'time'))
      const minutes = time !== undefined ? RoutineClock.minutes(time) : null
      if (minutes !== null) {
        const here = RoutineClock.shift(f.days, minutes, this.phoneOffset - (this.knownOffset(routines) ?? this.phoneOffset))
        f.days = here.days
        f.time = here.minutes
      }
      f.once = at(s, 'once') === true
    }
    return f
  }

  /** A single weekly time can't stand for a calendar date, a monthly run or several times a day, nor for what isn't a time (a trigger): those stay as they are. */
  get keepsSchedule(): boolean {
    const s = obj(this.existing?.schedule)
    return this.existing?.trigger != null || ['date', 'monthDay', 'times'].some((key) => at(s, key) != null)
  }

  /** When a schedule that stays as it is runs next. Null while the routine is off, and until one turned on here is saved: only the server says when. */
  nextRun(f: RoutineFields): number | null {
    return f.enabled && this.existing?.enabled === true ? this.existing.nextAt : null
  }

  /**
   * The routine's own schedule goes back just as it came: the form doesn't change it, or nobody touched it there. Made
   * again from the fields, it could come out another one, and another time turns on again a routine that ran its only one.
   */
  private keeps(f: RoutineFields): boolean {
    if (this.keepsSchedule) return true
    const s = this.start
    return this.existing?.schedule != null && s !== null && f.time === s.time && f.once === s.once && deepEqual(f.days, s.days)
  }

  canSave(f: RoutineFields): boolean {
    return f.name.trim().length > 0 && f.agentId.length > 0 && f.prompt.trim().length > 0 &&
      (this.keepsSchedule || f.days.size > 0)
  }

  /**
   * Where it posts, or null for this person's direct conversation with its agent. Its own direct conversation stays:
   * an admin who changes someone else's routine doesn't move it to theirs.
   */
  conversation(f: RoutineFields, isChannel: IsChannel): string | null {
    if (f.place !== 'dm') return f.place
    const r = this.existing
    return r !== null && r.agentId === f.agentId && !isChannel(r.conversationId) ? r.conversationId : null
  }

  chosen(f: RoutineFields, isChannel: IsChannel): RoutineChoice {
    return { agentId: f.agentId, conversationId: this.conversation(f, isChannel) }
  }

  /**
   * The server's clock, for a save to go by, taken before it goes. With no routine to say it, it is taken for the
   * phone's, and `moved` tells from the answer when it isn't.
   */
  clock(routines: readonly Routine[]): ServerClock {
    return { offset: this.knownOffset(routines) ?? this.phoneOffset }
  }

  /** Read from a routine's next run: this one's, else any other's. Null when none says. */
  private knownOffset(routines: readonly Routine[]): number | null {
    for (const r of [...(this.existing !== null ? [this.existing] : []), ...routines]) {
      if (!r.enabled || r.trigger != null || arr(at(obj(r.schedule), 'times'))) continue
      const time = plain(at(obj(r.schedule), 'time'))
      if (time === undefined || r.nextAt == null) continue
      const offset = RoutineClock.serverOffset(time, r.nextAt)
      if (offset !== null) return offset
    }
    return null
  }

  /**
   * What saveRoutine takes. A change also says whether the routine was on, and its times, as the form opened, on the
   * server's own clock: one that ran its only time since, or that someone turned off, then stays off.
   */
  params(f: RoutineFields, conversationId: string, clock: ServerClock): { routine: Record<string, JSON> } {
    const r: Record<string, JSON> = {
      name: f.name.trim(), agentId: f.agentId, conversationId, prompt: f.prompt, enabled: f.enabled,
    }
    const id = clock.savedId ?? this.existing?.id
    if (id !== undefined) r.id = id
    // Left out while it is the one it opened with, so that another one saved meanwhile stays. Of a routine this form
    // already made it always goes, and RoutineDesk takes out what didn't change since.
    if (f.model !== (this.existing?.model ?? null) || clock.savedId !== undefined) r.model = f.model
    const { enabled, schedule, trigger } = this.existing ?? {}
    if (!this.keeps(f)) r.schedule = this.schedule(f, clock.offset)
    else if (schedule != null) r.schedule = schedule
    if (trigger != null) r.trigger = trigger
    if (enabled !== undefined) r.wasEnabled = enabled
    if (schedule != null) r.wasSchedule = schedule
    return { routine: r }
  }

  /** The answer of a save tells another clock than the one its time went by: it goes once more by this one, for it to run when it was picked here. */
  moved(answer: JSON | null, clock: ServerClock, f: RoutineFields): ServerClock | null {
    if (this.keeps(f)) return null
    const back = obj(answer)
    const [id, time, nextAt] = [plain(at(back, 'id')), plain(at(obj(at(back, 'schedule')), 'time')), num(at(back, 'nextAt'))]
    if (id === undefined || time === undefined || nextAt === undefined) return null
    const offset = RoutineClock.serverOffset(time, nextAt)
    return offset === null || offset === clock.offset ? null : { offset, savedId: id }
  }

  /** The days and the time as they were picked, on a clock `offset` minutes from UTC. */
  private schedule(f: RoutineFields, offset: number): JSON {
    const there = RoutineClock.shift(f.days, f.time, offset - this.phoneOffset)
    return { days: [...there.days].sort((a, b) => a - b), time: RoutineClock.time(there.minutes), ...(f.once && { once: true }) }
  }
}

/** In minutes from UTC. `savedId`: of the routine whose save told it, which the server has already. */
export interface ServerClock {
  readonly offset: number
  readonly savedId?: string
}

/** The schedule that came back isn't the one sent: someone picked another. */
export const retimed = (sent: JSON | undefined, now: JSON | undefined): boolean =>
  ['days', 'time', 'once', 'date', 'monthDay', 'times'].some((key) => !deepEqual(at(obj(sent), key) ?? null, at(obj(now), key) ?? null))

/** A routine turned on or off: saveRoutine takes it whole. */
export function turned(r: Routine, on: boolean): { routine: Record<string, JSON> } {
  return {
    routine: {
      id: r.id, name: r.name, agentId: r.agentId, conversationId: r.conversationId, prompt: r.prompt, enabled: on,
      ...(r.schedule != null && { schedule: r.schedule }), ...(r.trigger != null && { trigger: r.trigger }),
    },
  }
}
