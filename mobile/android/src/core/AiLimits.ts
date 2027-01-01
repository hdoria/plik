import { type InviteLine, refused } from './InviteDesk'
import { type JSON, Decodable, at, keyed, obj } from './Models'
import { Reread } from './Reread'

// The month's limit on AI use of one agent or of one person (docs/postgres-reports.md#monthly-limit), as the
// page shows it (AiLimitOf.tsx, AiLimit.tsx). The server decides again on every call. (AiLimits.swift)

/** The most a limit takes (src/shared/ai-limit.ts). */
export const MAX_AI_LIMIT = 1_000_000_000_000

/** The shortest call takes more than this: with less left, none is sent (src/shared/ai-limit.ts). */
export const LEAST_ROOM = 5120

export interface LimitWhose {
  readonly of: 'agent' | 'person'
  readonly id: string
}

export class MonthlyLimit {
  constructor(
    /** In tokens. null: no limit. Zero stops every call. */
    readonly limit: number | null,
    /** What counts toward it so far this month, with or without a limit. */
    readonly used: number,
    /** The part of `used` that is only room: of calls in progress, and of those that ended without a count. */
    readonly held: number
  ) {}

  /** An answer that doesn't say the limit can't be read: it isn't one that says there is none. */
  static decode(json: JSON): MonthlyLimit {
    const c = keyed(json)
    const limit = at(obj(json), 'limit') === null ? null : c.need('limit', Decodable.double)
    return new MonthlyLimit(limit, c.need('used', Decodable.double), c.need('held', Decodable.double))
  }

  /** No other call fits. */
  get full(): boolean {
    return this.limit !== null && this.limit - this.used < LEAST_ROOM
  }

  /** How much of it is gone, never 100 while there is still some left. null: there is no limit to be part of. */
  get percent(): number | null {
    return this.limit === null ? null : this.used >= this.limit ? 100 : Math.floor((this.used / this.limit) * 100)
  }

  get left(): number | null {
    return this.limit === null ? null : Math.max(0, this.limit - this.used)
  }
}

/** The number written in the field. null: not one the server takes, which wants it whole and from zero to the most. */
export function limitWritten(text: string): number | null {
  const digits = text.trim()
  const asked = /^\d+$/.test(digits) ? Number(digits) : MAX_AI_LIMIT + 1
  return asked <= MAX_AI_LIMIT ? asked : null
}

/** What came of a change, as a computer's (Computers.ts). Busy: it wasn't sent. Stale: the person signed out meanwhile, and there is no one to tell. */
export type LimitChange =
  | { readonly kind: 'done' | 'busy' | 'stale' }
  | { readonly kind: 'failed'; readonly error: unknown }

/** Who asks the server, and for whom (the Store). */
export interface LimitLine extends InviteLine {
  readonly you: string | null
  readonly isAdmin: boolean
  serves(...need: string[]): boolean
}

/** One limit on some screen. */
interface Open {
  readonly whose: LimitWhose
  screens: number
  said: MonthlyLimit | null
  lost: boolean
  /** Which reading is here: each that comes has the next number. */
  came: number
  reads: Reread
  reading: Promise<void>
}

const keyOf = ({ of, id }: LimitWhose): string => `${of} ${id}`

/** The limits on the screens now, as the server last said each, and the changes to them. (AiLimits.swift) */
export class AiLimitBook {
  private readonly open = new Map<string, Open>()
  /** The changes on their way, by whose limit it is. */
  private saving = new Set<string>()
  /** Goes up when the person signs out: an answer asked before is no one's. */
  private session = 0
  private readings = 0

  constructor(private readonly line: LimitLine, private readonly changed: () => void) {}

  /** Theirs, and anyone's for who runs the installation. The page of an older server has neither method. */
  reads(whose: LimitWhose): boolean {
    const { line } = this
    return line.you !== null && line.serves('aiLimitOf') && (line.isAdmin || (whose.of === 'person' && whose.id === line.you))
  }

  get changes(): boolean {
    const { line } = this
    return line.you !== null && line.isAdmin && line.serves('aiLimitOf', 'setAiLimitOf')
  }

  /** null until the server says, and for whoever may not read it now. */
  view(whose: LimitWhose): MonthlyLimit | null {
    return this.reads(whose) ? (this.open.get(keyOf(whose))?.said ?? null) : null
  }

  /** The last reading failed: what was said before stays, unless the server said no to it. */
  lost(whose: LimitWhose): boolean {
    return this.reads(whose) && this.open.get(keyOf(whose))?.lost === true
  }

  /** A change to it is on its way. */
  holds(whose: LimitWhose): boolean {
    return this.saving.has(keyOf(whose))
  }

  /** A screen shows it, until what comes back is called. Out of every screen, nothing of it stays. */
  show(whose: LimitWhose): () => void {
    const key = keyOf(whose)
    const its = this.open.get(key) ?? { whose, screens: 0, said: null, lost: false, came: 0, reads: new Reread(), reading: Promise.resolve() }
    this.open.set(key, its)
    its.screens += 1
    void this.ask(its)
    let here = true
    return () => {
      if (!here) return
      here = false
      its.screens -= 1
      if (its.screens === 0) this.open.delete(key)
    }
  }

  /** Again, by hand. It ends when what is here is from after it was asked for. */
  read(whose: LimitWhose): Promise<void> {
    const its = this.open.get(keyOf(whose))
    return its === undefined ? Promise.resolve() : this.ask(its)
  }

  /** The server says that something changed, and no more than that. */
  news(): void {
    for (const its of this.open.values()) void this.ask(its)
  }

  /** Who may read them may have changed (a snapshot came, or the people did): an answer from before doesn't count. */
  doubt(): void {
    for (const its of this.open.values()) {
      its.reads.told()
      if (!this.reads(its.whose)) {
        its.said = null
        its.lost = false
      }
    }
    this.changed()
    this.news()
  }

  /** Signed out: nothing stays, nor what is still on its way. */
  left(): void {
    this.session += 1
    this.saving = new Set()
    for (const its of this.open.values()) {
      its.said = null
      its.lost = false
      its.reads = new Reread()
    }
    this.changed()
  }

  /** null takes the limit away. One change at a time for each. */
  async set(whose: LimitWhose, tokens: number | null): Promise<LimitChange> {
    const { saving, session } = this
    const key = keyOf(whose)
    if (!this.changes || saving.has(key)) return { kind: 'busy' }
    saving.add(key)
    this.changed()
    const since = this.open.get(key)?.came
    let end: LimitChange = { kind: 'done' }
    try {
      await this.line.request('setAiLimitOf', { of: whose.of, id: whose.id, tokens })
      if (session === this.session) await this.settle(whose, since, (now) => new MonthlyLimit(tokens, now.used, now.held))
    } catch (error) {
      // It may have been done: what the server has now says so.
      const done = session === this.session && !refused(error) && (await this.has(whose, tokens))
      end = done ? { kind: 'done' } : { kind: 'failed', error }
    }
    if (session !== this.session) return { kind: 'stale' }
    saving.delete(key)
    this.changed()
    if (end.kind === 'failed') void this.read(whose)
    return end
  }

  private async has(whose: LimitWhose, tokens: number | null): Promise<boolean> {
    const { session } = this
    const since = this.open.get(keyOf(whose))?.came
    try {
      const now = await this.fetch(whose)
      if (session === this.session) await this.settle(whose, since, () => now)
      return now.limit === tokens
    } catch {
      return false
    }
  }

  /**
   * Known now, whatever a reading asked before it says. A reading that came `since` this was asked may be of a newer limit:
   * it stays, and the server is asked again which one it has.
   */
  private async settle(whose: LimitWhose, since: number | undefined, next: (now: MonthlyLimit) => MonthlyLimit): Promise<void> {
    const its = this.open.get(keyOf(whose))
    if (its?.said == null) return
    its.reads.told()
    if (its.came === since) its.said = next(its.said)
    else await this.ask(its)
  }

  private ask(its: Open): Promise<void> {
    if (this.reads(its.whose) && its.reads.ask()) its.reading = this.take(its)
    return its.reading
  }

  private async take(its: Open): Promise<void> {
    const { session } = this
    for (;;) {
      let found: MonthlyLimit | null = null
      let failure: unknown = null
      try {
        found = await this.fetch(its.whose)
      } catch (e) {
        failure = e ?? new Error()
      }
      if (session !== this.session) return
      const { keep, again } = its.reads.ended()
      if (keep) {
        its.lost = failure !== null
        if (failure === null || refused(failure)) {
          its.said = found
          its.came = ++this.readings
        }
        this.changed()
      }
      if (!again || !this.reads(its.whose) || !its.reads.ask()) return
    }
  }

  private async fetch({ of, id }: LimitWhose): Promise<MonthlyLimit> {
    return MonthlyLimit.decode((await this.line.request('aiLimitOf', { of, id })) ?? null)
  }
}
