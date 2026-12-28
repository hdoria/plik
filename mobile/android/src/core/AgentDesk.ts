import type { JSON as Json } from './Models'
import { Unconfirmed } from './Unconfirmed'

type Params = Record<string, Json>

/** The agents this person asks for, each made once (Unconfirmed.ts), also when they can't see the one that was made. (AgentDesk.swift) */
export class AgentDesk {
  private readonly unconfirmed = new Unconfirmed<string>()

  /** `ask`: sends `createAgent`, and gives the id of the agent it made. */
  constructor(private readonly ask: (params: Params) => Promise<string>) {}

  /**
   * The id of the agent `asked` for (`creation`): the one an earlier try made, when its answer was lost. Throws what the
   * server refused, or that no answer came. `first`: the first of all, which the server itself makes once.
   */
  make(asked: Params, first: boolean): Promise<string> {
    if (first) return this.ask({ ...asked, first })
    return this.unconfirmed.send(asked, (clientId) => this.ask({ ...asked, clientId }))
  }

  /** The agent `asked` for was found among the others: the next one asked for the same way is another. */
  found(asked: Params): void {
    this.unconfirmed.confirmed(asked)
  }

  /** Signed out: nothing of what was sent stays, and what is on its way leaves nothing. */
  left(): void {
    this.unconfirmed.left()
  }
}
