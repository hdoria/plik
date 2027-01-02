import { type InviteLine, refused, unanswered } from './InviteDesk'
import { type Agent, type JSON, Decodable, keyed, listOf } from './Models'
import { Reread } from './Reread'

// Where agents run code (docs/agent-computers.md), as the web page shows it (AgentComputers.tsx): the
// computers connected to this server and the agents that may use one. The server decides again on every call.

/** A computer connected to this server, with its isolated environments by how the last check went. */
export class Runner {
  constructor(
    readonly id: string,
    readonly name: string,
    readonly connected: boolean,
    /** Isolated: the only ones used. */
    readonly ready: number,
    /** Reaching something they shouldn't. */
    readonly refused: number,
    readonly silent: number
  ) {}

  static decode(json: JSON): Runner {
    const c = keyed(json)
    const count = (name: string): number => c.need(name, Decodable.int)
    return new Runner(
      c.need('id', Decodable.string), c.need('name', Decodable.string), c.need('connected', Decodable.bool),
      count('ready'), count('refused'), count('silent')
    )
  }

  get standing(): 'on' | 'off' | 'refused' {
    if (!this.connected) return 'off'
    return this.ready > 0 || this.refused === 0 ? 'on' : 'refused'
  }

  /** An agent could use it now. */
  get well(): boolean {
    return this.connected && this.ready > 0
  }
}

/** What the owner and administrators see. An answer without one of its lists can't be read: it isn't an empty one. */
export class ComputersView {
  constructor(readonly runners: readonly Runner[], readonly agents: readonly string[]) {}

  static decode(json: JSON): ComputersView {
    const c = keyed(json)
    return new ComputersView(c.need('runners', listOf(Runner)), c.need('agents', listOf(Decodable.string)))
  }
}

/** The agents a switch is shown for. Not the Store's `team`: the page leaves out only the archived ones. */
export const mayBeGiven = (agents: readonly Agent[]): Agent[] => agents.filter((a) => !a.archived)

/** The computer of an agent that was given one: ready, or why it isn't (none connected, none isolated, none that answers). */
export type ComputerStanding = 'ready' | 'off' | 'refused' | 'empty'

/** What came of a change. Failed: refused, or a doubt (`refused` tells). Busy: it wasn't sent. Stale: the person signed out meanwhile, and there is no one to tell. */
export type ComputerChange =
  | { readonly kind: 'done' | 'busy' | 'stale' }
  | { readonly kind: 'failed'; readonly error: unknown }

/** Who asks the server, and for whom (the Store). */
export interface ComputerLine extends InviteLine {
  readonly isAdmin: boolean
  serves(...need: string[]): boolean
}

/** Everything, for an administrator. For anyone else, the ids of the agents they could have use one now. */
type Said = ComputersView | readonly string[]

/** What to wait before a reading that the network lost goes again: the page's (read-again.ts). After the last one, it failed. */
const AGAIN_MS = [1000, 3000, 9000]

/**
 * The agents' computers as the server last said them, and the changes to who may use one. (Computers.swift)
 */
export class ComputerBook {
  /** The last reading failed: what was said before stays, unless the server said no to it. */
  lost = false

  private said: Said | null = null
  /** What was said before the last `doubt`, until the server answers again: what the option to send files goes by meanwhile. */
  private before: Said | null = null
  /** The last reading ended well. */
  private answered = false
  /** What the server last said still counts for the option to send files: nothing was lost since, or another reading comes by itself. */
  private stood = false
  /** A screen asked: from then on the news brings it again. */
  private wanted = false
  private reads = new Reread()
  private reading: Promise<void> = Promise.resolve()
  /** The fields with files waiting to go: while there is one, a reading that the network lost goes again. */
  private fields = new Set<object>()
  /** Until it does. */
  private resting: ReturnType<typeof setTimeout> | undefined
  /** The changes on their way, by agent: what each asks for. */
  private changing = new Map<string, boolean>()
  /** Goes up when the person signs out: an answer asked before is no one's. */
  private session = 0

  constructor(private readonly line: ComputerLine, private readonly changed: () => void) {}

  /** null until the server says, and for whoever isn't an administrator now. */
  get view(): ComputersView | null {
    return this.line.isAdmin && this.said instanceof ComputersView ? this.said : null
  }

  allows(agentId: string): boolean {
    return this.changing.get(agentId) ?? this.view?.agents.includes(agentId) ?? false
  }

  /** A change to this agent is on its way. */
  holds(agentId: string): boolean {
    return this.changing.has(agentId)
  }

  /** null: this agent has none, or nobody said. */
  standing(a: Agent): ComputerStanding | null {
    return this.standingBy(this.said, a)
  }

  private standingBy(said: Said | null, a: Agent): ComputerStanding | null {
    if (a.archived || said === null) return null
    if (!(said instanceof ComputersView)) return !this.line.isAdmin && said.includes(a.id) ? 'ready' : null
    if (!this.line.isAdmin || !said.agents.includes(a.id)) return null
    const here = said.runners.filter((r) => r.connected)
    if (here.length === 0) return 'off'
    if (here.some((r) => r.well)) return 'ready'
    return here.some((r) => r.standing === 'refused') ? 'refused' : 'empty'
  }

  /**
   * The server said who has one: who doesn't have one, by `opens`, has none. While it is asked again this is its last
   * answer, as on the page, so that a choice isn't taken back with nothing changed.
   */
  get known(): boolean {
    return this.answered && this.theirs
  }

  /** This agent has one, on and isolated, that opens any file. By the same answer. */
  opens(a: Agent): boolean {
    return this.known && this.hasOne(a)
  }

  /**
   * As `known`, for the option to send files: also while a reading that the network lost goes again. What leaves by
   * itself goes by `known`, and waits for no other.
   */
  get stands(): boolean {
    return this.stood && this.theirs
  }

  /** As `opens`, for that option. */
  stillOpens(a: Agent): boolean {
    return this.stands && this.hasOne(a)
  }

  /** What was said last was said to who this person is now. */
  private get theirs(): boolean {
    const said = this.said ?? this.before
    return said === null || said instanceof ComputersView === this.line.isAdmin
  }

  private hasOne(a: Agent): boolean {
    return this.standingBy(this.said ?? this.before, a) === 'ready'
  }

  /** A screen shows them. It ends when what is here is from after it was asked for. */
  read(): Promise<void> {
    this.wanted = true
    this.go(0)
    return this.reading
  }

  /** A field has files waiting to go: reads now, and again by itself while the network loses it. Returns what ends that. */
  keepAsking(): () => void {
    const field = {}
    this.fields.add(field)
    void this.read()
    return () => {
      if (!this.fields.delete(field) || this.fields.size > 0 || this.resting === undefined) return
      this.rested()
      this.stood = false
      this.before = null
    }
  }

  /** `lost`: how many readings the network lost in a row before this one. */
  private go(lost: number): void {
    if (!this.reads.ask()) return
    this.rested()
    this.reading = this.take(lost)
  }

  /** The wait is over, or is no longer needed. */
  private rested(): void {
    clearTimeout(this.resting)
    this.resting = undefined
  }

  /** After a reading that the network lost: whether another comes by itself. */
  private goesAgain(lost: number): boolean {
    const wait = AGAIN_MS[lost]
    if (wait === undefined || this.fields.size === 0) return false
    this.resting = setTimeout(() => this.go(lost + 1), wait)
    return true
  }

  /** The server says that something changed, and no more than that. */
  news(): void {
    if (this.wanted) void this.read()
  }

  /** What this person may see may have changed (a snapshot came, the people or a pause did): an answer from before doesn't count. */
  doubt(): void {
    this.reads.told()
    // An administrator's stays while they are one (`view`). The rest hangs on a permission nobody says here.
    if (this.said !== null && this.view === null) {
      this.before = this.said
      this.said = null
      this.changed()
    }
    this.news()
  }

  /** Signed out: nothing stays, nor what is still on its way. */
  left(): void {
    this.session += 1
    this.said = this.before = null
    this.lost = this.wanted = this.answered = this.stood = false
    this.reads = new Reread()
    this.fields = new Set()
    this.rested()
    this.changing = new Map()
    this.changed()
  }

  /** One at a time for each agent. */
  async allow(agentId: string, allowed: boolean): Promise<ComputerChange> {
    const { changing, session } = this
    if (this.view === null || changing.has(agentId)) return { kind: 'busy' }
    changing.set(agentId, allowed)
    this.changed()
    let end: ComputerChange = { kind: 'done' }
    try {
      await this.line.request('setComputerAccess', { agentId, allowed })
    } catch (error) {
      end = { kind: 'failed', error }
    }
    if (session !== this.session) return { kind: 'stale' }
    if (end.kind === 'failed' && !refused(end.error)) {
      // It may have been done: what the server has now says so.
      await this.read()
      if (session !== this.session) return { kind: 'stale' }
      if (!this.lost && this.view?.agents.includes(agentId) === allowed) end = { kind: 'done' }
      changing.delete(agentId)
      this.changed()
      return end
    }
    changing.delete(agentId)
    if (end.kind === 'failed') void this.read()
    else this.keep(agentId, allowed)
    this.changed()
    return end
  }

  /** Done, whatever a reading asked before it says. */
  private keep(agentId: string, allowed: boolean): void {
    this.reads.told()
    if (!(this.said instanceof ComputersView)) return
    const others = this.said.agents.filter((id) => id !== agentId)
    this.said = new ComputersView(this.said.runners, allowed ? [...others, agentId] : others)
  }

  private async take(lost: number): Promise<void> {
    const { session } = this
    for (;;) {
      let found: Said | null = null
      let failure: unknown = null
      try {
        found = await this.ask()
      } catch (e) {
        failure = e ?? new Error()
      }
      if (session !== this.session) return
      const { keep, again } = this.reads.ended()
      if (keep) {
        this.lost = failure !== null
        this.answered = failure === null
        if (!unanswered(failure) || !(again || this.goesAgain(lost))) {
          this.stood = this.answered
          this.before = null
        }
        if (failure === null || refused(failure)) this.said = found
        this.changed()
      }
      if (!again || !this.reads.ask()) return
      lost = 0
    }
  }

  /** null: this server has no computers for agents. */
  private async ask(): Promise<Said | null> {
    const { line } = this
    if (line.isAdmin) return line.serves('agentComputers') ? ComputersView.decode(await line.request('agentComputers', {})) : null
    return line.serves('agentsWithComputer') ? listOf(Decodable.string)(await line.request('agentsWithComputer', {})) : null
  }
}
