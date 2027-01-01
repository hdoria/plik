import { type Conversation, Decodable, DecodingError, type JSON, keyed, listOf } from './Models'
import type { Event } from './Wire'

/** How a piece of work is going. One a newer server adds is left out, and never shown as another. */
const STATES = ['done', 'failed', 'queued', 'stopped', 'working'] as const
export type DayState = (typeof STATES)[number]
const PARTS = ['asked', 'ended', 'cards'] as const
export type DayPart = (typeof PARTS)[number]

const oneOf = <T extends string>(all: readonly T[], value: string): T => {
  const found = all.find((each) => each === value)
  if (found === undefined) throw new DecodingError(`not known: ${value}`)
  return found
}

/** One piece of work (src/shared/day-work.ts): the message that asked for it, however many agents and attempts it took. */
export class DayRequest {
  constructor(
    readonly id: string,
    readonly title: string,
    readonly state: DayState,
    readonly agents: readonly string[],
    readonly at: number,
    readonly conversationId: string,
    /** Where it opens: the answer, once there is one, or what was asked. */
    readonly messageId: string,
    readonly routine: boolean,
  ) {}

  static decode(json: JSON): DayRequest {
    const c = keyed(json)
    const id = c.need('id', Decodable.string)
    return new DayRequest(
      id, c.str('title') ?? '', oneOf(STATES, c.need('state', Decodable.string)), c.strs('agents'), c.dbl('at', 0),
      c.need('conversationId', Decodable.string), c.str('messageId') ?? id, c.str('kind') === 'routine',
    )
  }
}

/** A card on a team's board that is on this person and being done. */
export class DayCard {
  constructor(readonly id: string, readonly title: string, readonly teamId: string, readonly teamName: string) {}

  static decode(json: JSON): DayCard {
    const c = keyed(json)
    const team = keyed(c.need('team', (value: JSON) => value))
    return new DayCard(c.need('id', Decodable.string), c.str('title') ?? '', team.need('id', Decodable.string), team.str('name') ?? '')
  }
}

export interface DayGroup<Item> {
  readonly items: readonly Item[]
  /** There are others past these. */
  readonly more: boolean
}

/** A group, without the lines that can't be read: those count as others, and never as nothing. */
function group<Item>(read: (json: JSON) => Item): (json: JSON) => DayGroup<Item> {
  return (json) => {
    const c = keyed(json)
    const all = c.need('items', listOf((value: JSON) => value))
    const items = all.flatMap((value) => {
      try {
        return [read(value)]
      } catch (e) {
        if (e instanceof DecodingError) return []
        throw e
      }
    })
    return { items, more: c.bool('more', false) || items.length < all.length }
  }
}

export interface DayWork {
  readonly underway: DayGroup<DayRequest>
  readonly cards: DayGroup<DayCard>
  readonly today: DayGroup<DayRequest>
  /** Of the days before today, newest first. */
  readonly earlier: DayGroup<DayRequest>
  /** What the server couldn't read. */
  readonly missing: ReadonlySet<DayPart>
  /** How long until today is over, by the server's clock. */
  readonly refreshInMs: number
}

export function decodeDay(json: JSON): DayWork {
  const c = keyed(json)
  const requests = group((value) => DayRequest.decode(value))
  const missing = c.strs('missing')
  return {
    underway: c.need('underway', requests),
    cards: c.need('cards', group((value) => DayCard.decode(value))),
    today: c.need('today', requests),
    earlier: c.need('earlier', requests),
    missing: new Set(PARTS.filter((part) => missing.includes(part))),
    refreshInMs: c.dbl('refreshInMs', 0),
  }
}

export interface DayServer {
  readonly servesDay: boolean
  /** The line is open. When it opens again, the Store has the shelf `load`. */
  readonly isLive: boolean
  request(method: string, params?: Record<string, JSON>): Promise<JSON | null>
}

/** Work changes at every step of an agent: this long between two reads. */
const APART = 3_000
/** A read that failed is made again after this, twice as long each time. */
const AGAIN = 5_000
const AGAIN_MOST = 60_000
/** No timer is set for longer: a day that isn't over by then is only read once more. */
const LONGEST_TIMER = 3_600_000

type News = 'access' | 'changed'

/** What an event is to the day, as on the page (heardForDay in src/renderer/src/day-work.ts). null: nothing. */
function newsOf(e: Event, before: Conversation | null): News | null {
  switch (e.kind) {
    case 'people':
    case 'agentAccess':
    case 'conversationRemoved': return 'access'
    case 'agent':
    case 'agentReplies':
    case 'messageChanged':
    case 'messagesRemoved':
    case 'routine':
    case 'routineRemoved':
    case 'routinesChanged': return 'changed'
    // This comes with every message and every read: only a change of who reads it counts.
    case 'conversation': return before?.audienceLike(e.conversation) === true ? null : 'changed'
    // What a person says is no work of an agent's.
    case 'message': return e.message.author.kind === 'agent' || e.message.author.kind === 'routine' ? 'changed' : null
    case 'other': return e.type === 'agent_removed' ? 'access' : e.type === 'team_board' ? 'changed' : null
    default: return null
  }
}

/**
 * This person's day, read while a screen shows it and never kept on the phone's disk. One read at a time, and never two
 * closer than APART unless they ask. After a change of access the cards go at once, and the rest goes too unless the next
 * read says it again.
 * (DayWork.swift)
 */
export class DayShelf {
  /** Null until an answer comes. */
  day: DayWork | null = null
  /** How many reads failed since one came whole. */
  lost = 0
  /** What they may see changed since `day` was read: the cards are out of it until the next one comes. */
  unsure = false
  private screens = 0
  private waiting = ''
  /** The read on its way. Another number when its answer says nothing any more. */
  private visit = 0
  private reading = false
  private again = false
  private asked = -Infinity
  private due = Infinity
  private timer: ReturnType<typeof setTimeout> | undefined
  private turn: ReturnType<typeof setTimeout> | undefined
  private version = 0
  private readonly listeners = new Set<() => void>()

  constructor(private readonly server: DayServer, private readonly now: () => number) {}

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l)
    return () => { this.listeners.delete(l) }
  }
  getVersion = (): number => this.version

  /** A screen shows it, until it calls what this returns. */
  shown(): () => void {
    this.screens++
    // What was heard with no screen in sight has already counted.
    if (this.screens === 1) this.take('changed')
    return () => {
      this.screens--
      if (this.screens === 0) this.rest()
    }
  }

  /** The line opened: access may have changed while it was down. */
  load(): void { this.take('access') }

  /** They ask for it. */
  retry(): void { this.read() }

  /** This phone was signed out: nothing read stays, nor comes in with an answer still on its way. */
  forget(): void {
    this.rest()
    this.day = null
    this.lost = 0
    this.waiting = ''
    this.show()
  }

  /** The server's news. `before`: the conversation it brings, as it was here. Goes before the Store takes it in. */
  heard(e: Event, before: Conversation | null): void {
    const news = newsOf(e, before)
    if (news !== null) this.take(news)
  }

  /** What waits on a decision of theirs. Decided, here or elsewhere, or out of time, it is work of the day again. */
  waits(waiting: string): void {
    if (waiting === this.waiting) return
    this.waiting = waiting
    this.soon(this.asked + APART)
  }

  private take(news: News): void {
    if (news === 'access') {
      // What is on its way may be from before it, and is never shown.
      this.unsure = true
      this.visit++
      this.reading = false
      if (this.day !== null) this.day = withoutTeams(this.day)
      this.show()
    }
    this.soon(this.asked + APART)
  }

  /** Nothing more is asked, and an answer still on its way changes nothing. */
  private rest(): void {
    this.visit++
    this.reading = this.again = false
    this.due = Infinity
    clearTimeout(this.timer)
    clearTimeout(this.turn)
  }

  private soon(at: number): void {
    if (this.screens === 0 || !this.server.servesDay) return
    if (this.reading) {
      this.again = true
      return
    }
    // News comes before a later try of what failed.
    if (at >= this.due) return
    this.due = at
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.read(), Math.max(0, at - this.now()))
  }

  private read(): void {
    clearTimeout(this.timer)
    this.due = Infinity
    // With the line down the Store says when it is back.
    if (this.screens === 0 || !this.server.servesDay || !this.server.isLive) return
    if (this.reading) {
      this.again = true
      return
    }
    void this.once(++this.visit)
  }

  private async once(mine: number): Promise<void> {
    this.reading = true
    this.again = false
    this.asked = this.now()
    let found: DayWork | null = null
    try {
      found = decodeDay((await this.server.request('dayWork')) ?? null)
    } catch { /* What is here stays, and the screen says that it may be old. */ }
    if (mine !== this.visit) return
    this.reading = false
    this.took(found)
    if (this.again) this.soon(this.asked + APART)
    else if (this.lost > 0) this.soon(this.now() + Math.min(AGAIN_MOST, AGAIN * 2 ** (this.lost - 1)))
  }

  private took(found: DayWork | null): void {
    const had = this.unsure ? null : this.day
    this.day = found === null ? had : withKept(found, had)
    this.unsure = false
    this.lost = found === null || found.missing.size > 0 ? this.lost + 1 : 0
    if (found !== null) {
      // The day is over by the server's clock, whatever this phone's says.
      clearTimeout(this.turn)
      this.turn = setTimeout(() => this.soon(this.asked + APART), Math.min(LONGEST_TIMER, found.refreshInMs))
    }
    this.show()
  }

  private show(): void {
    this.version++
    for (const l of [...this.listeners]) l()
  }
}

/** What only the server can say is still theirs goes: the cards of a team's board, and that a group has others. This phone
 * knows by itself which conversations and agents are theirs, and lets go of the lines of the others (TodayDay.tsx). */
function withoutTeams(day: DayWork): DayWork {
  const alone = <Item>({ items }: DayGroup<Item>): DayGroup<Item> => ({ items, more: false })
  return { ...day, cards: { items: [], more: false }, underway: alone(day.underway), today: alone(day.today), earlier: alone(day.earlier) }
}

/** The parts a read missed stay as they were last read, still named as missing. */
function withKept(now: DayWork, had: DayWork | null): DayWork {
  if (had === null) return now
  return {
    ...now,
    ...(now.missing.has('asked') && { underway: had.underway }),
    ...(now.missing.has('cards') && { cards: had.cards }),
    ...(now.missing.has('ended') && { earlier: had.earlier, today: had.today }),
  }
}
