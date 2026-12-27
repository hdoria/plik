import { inTest } from './AgentForm'
import { type Agent, type JSON, type Person, obj } from './Models'

/** Why no agent answers now: there is no AI service, or someone paused them all. */
export type AgentsOff = 'service' | 'paused'

/**
 * What this person may do with agents, as the server says it (`postgres.agents`, and the
 * `agent_access` event when it changes). It isn't their role: a member may be let manage agents,
 * and the server is who decides. Unsaid, nothing is offered.
 */
export class AgentAccess {
  constructor(
    /** May create agents and change them. */
    readonly manage: boolean = false,
    /** An AI service answers here: a draft can be asked for. Null: the server didn't say. */
    readonly answers: boolean | null = null,
  ) {}

  /**
   * What this person may do to an agent from its page. The server doesn't edit an archived one: it
   * only comes back, and one deleted for good doesn't even that.
   */
  offers(a: Agent): 'edit' | 'restore' | null {
    if (!this.manage || a.deleted || a.kind === 'tuca') return null
    return a.archived ? 'restore' : 'edit'
  }

  /**
   * Whether a new agent may start in test: with someone here to keep it from, and for whoever sees every agent (no one
   * could show the others this one before its release). Not before the app knows who this person is, and never the `first`
   * agent of all: whoever is here already would find a team without one.
   */
  testsFirst(me: Person | null, people: readonly Person[], first = false): boolean {
    return !first && this.manage && me !== null && !me.limited && people.length > 1
  }

  /** May give this agent in test to the team. */
  releases(a: Agent): boolean {
    return this.manage && inTest(a) && !a.archived && !a.deleted
  }

  /**
   * Why no agent answers now, by the page's rule (agents-off.ts). Without an AI service none would answer after the pause
   * either. Null while they answer, and where the server doesn't say: not knowing isn't that there is none.
   */
  off(paused: boolean): AgentsOff | null {
    if (this.answers === null) return null
    if (!this.answers) return 'service'
    return paused ? 'paused' : null
  }

  /**
   * The one to say over the field (PostgresAgents.tsx ReplyLines). `alone`: with an agent, which is where the missing
   * service is said. `paused`: the pause is said there (ReplyBook.pausedOver).
   */
  offOver({ alone, paused }: { alone: boolean; paused: boolean }): AgentsOff | null {
    if (this.answers === false) return alone ? 'service' : null
    return paused ? 'paused' : null
  }

  static decode(json: JSON): AgentAccess {
    const o = obj(json)
    const answers = o?.service === 'available' ? true : o?.service === 'unavailable' ? false : null
    return new AgentAccess(o?.manage === true, answers)
  }
}
