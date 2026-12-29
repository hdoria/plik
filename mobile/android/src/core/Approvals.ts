import { type Agent, type Conversation, at } from './Models'
import type { Event } from './Wire'

/** Why what waits can't be approved for now, only refused: something it depends on changed, or agents are paused. (Approvals.swift) */
export type Held = 'changed' | 'paused'

/**
 * Whether something that approving a proposal may take changed, by the page's rule (store.ts mayMoveApprovals): what
 * someone may do and who is here, an agent, a service, a computer or a folder, or who answers in a channel. The server
 * says nothing of what waits then, so this phone asks. `agent` and `conversation`: the one it is about, as it was here.
 */
export function movesApprovals(e: Event, agent: Agent | null, conversation: Conversation | null): boolean {
  switch (e.kind) {
    case 'people': case 'connections': case 'agentComputers': case 'docs': return true
    // It comes with every message and every read.
    case 'conversation': return conversation?.audienceLike(e.conversation) !== true || !conversation.answersLike(e.conversation)
    // A role that changes brings every agent again. Of one, only what it may do with the wiki is in what it may propose.
    case 'agent': return agent === null || at(agent.raw, 'wiki') !== at(e.agent.raw, 'wiki')
    default: return false
  }
}

/** The same words of many cards at once, as when a pause holds them all or one is in two places: only the first are said. */
export class Echo {
  private words = ''
  private at = -Infinity

  /** Whether to say them. `now`, in milliseconds. */
  first(words: string, now: number): boolean {
    const echo = words === this.words && now - this.at < 1000
    this.words = words
    this.at = now
    return !echo
  }
}
