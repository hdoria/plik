import type { Question, WaitingDocument, WaitingWiki } from './Models'
import type { AgentReply } from './Replies'

/** Something that waits on this person, as a card on Hoje. (Needs.swift) */
export type Need =
  | { readonly kind: 'ask'; readonly q: Question }
  | { readonly kind: 'proposal'; readonly r: AgentReply }
  | { readonly kind: 'document'; readonly d: WaitingDocument }
  | { readonly kind: 'wiki'; readonly w: WaitingWiki }

export interface Waiting {
  readonly asked: readonly Question[]
  readonly proposals: readonly AgentReply[]
  readonly documents: readonly WaitingDocument[]
  readonly wiki: WaitingWiki | null
}

/**
 * All of it, in the order it is shown. Questions first: an agent is paused until someone answers. Documents and the wiki
 * last: nothing waits on them to go on. The changes of the wiki are one card, however many they are.
 */
export function needsOf({ asked, proposals, documents, wiki }: Waiting): Need[] {
  return [
    ...asked.map((q): Need => ({ kind: 'ask', q })),
    ...proposals.map((r): Need => ({ kind: 'proposal', r })),
    ...documents.map((d): Need => ({ kind: 'document', d })),
    ...(wiki === null ? [] : [{ kind: 'wiki', w: wiki } as const]),
  ]
}

/** The wiki's stays the same while its changes come and go, so the card on screen stays there. */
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
  }
}

/** How many things wait, as the tab's number says: each change of the wiki's card is one. */
export function countOf(needs: readonly Need[]): number {
  return needs.reduce((sum, n) => sum + (n.kind === 'wiki' ? n.w.total : 1), 0)
}
