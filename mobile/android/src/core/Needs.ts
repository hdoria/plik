import type { NearLimit, NearRoom, Question, WaitingDocument, WaitingWiki } from './Models'
import type { AgentReply } from './Replies'

/** Something that waits on this person, as a card on Hoje. (Needs.swift) */
export type Need =
  | { readonly kind: 'ask'; readonly q: Question }
  | { readonly kind: 'proposal'; readonly r: AgentReply }
  | { readonly kind: 'document'; readonly d: WaitingDocument }
  | { readonly kind: 'wiki'; readonly w: WaitingWiki }
  | { readonly kind: 'limits'; readonly all: readonly NearLimit[] }
  | { readonly kind: 'room'; readonly near: NearRoom }

export interface Waiting {
  readonly asked: readonly Question[]
  readonly proposals: readonly AgentReply[]
  readonly documents: readonly WaitingDocument[]
  readonly wiki: WaitingWiki | null
  readonly limits: readonly NearLimit[]
  readonly room: NearRoom | null
}

/**
 * All of it, in the order it is shown. Questions first: an agent is paused until someone answers. Documents, the wiki, the
 * limits on AI use and the room for files last: nothing waits on them to go on. The changes of the wiki are one card,
 * however many they are, and so are the limits.
 */
export function needsOf({ asked, proposals, documents, wiki, limits, room }: Waiting): Need[] {
  return [
    ...asked.map((q): Need => ({ kind: 'ask', q })),
    ...proposals.map((r): Need => ({ kind: 'proposal', r })),
    ...documents.map((d): Need => ({ kind: 'document', d })),
    ...(wiki === null ? [] : [{ kind: 'wiki', w: wiki } as const]),
    ...(limits.length === 0 ? [] : [{ kind: 'limits', all: limits } as const]),
    ...(room === null ? [] : [{ kind: 'room', near: room } as const]),
  ]
}

/** The wiki's stays the same while its changes come and go, and so do the limits', so the card on screen stays there. */
export function needId(n: Need): string {
  switch (n.kind) {
    case 'ask':
      return 'k' + n.q.id
    case 'proposal':
      return 'm' + n.r.id
    case 'document':
      return 'd' + n.d.id
    case 'wiki':
      return 'w'
    case 'limits':
      return 'l'
    case 'room':
      return 'r'
  }
}

/** How many things wait, as the tab's number says: each change of the wiki's card is one, and each limit of theirs. */
export function countOf(needs: readonly Need[]): number {
  return needs.reduce((sum, n) => sum + (n.kind === 'wiki' ? n.w.total : n.kind === 'limits' ? n.all.length : 1), 0)
}
