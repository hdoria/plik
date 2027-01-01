/**
 * Why the upkeep of the wiki isn't this person's: their access to the server ended, or they don't administer. The upkeep
 * is to have a source read again, run the review, ignore what it found and write the model. Everyone reads all of it.
 */
export type NoWikiUpkeep = 'signedOut' | 'member'

/**
 * null: it is theirs. The server decides in the end, by the same rule (src/core/postgres/wiki-review.ts, wiki-sources.ts
 * and wiki-curation.ts). The access comes first: without it the app forgets the people, and nobody seems to administer.
 */
export function noWikiUpkeep(signedOut: boolean, admin: boolean): NoWikiUpkeep | null {
  if (signedOut) return 'signedOut'
  return admin ? null : 'member'
}

/** How the wiki's model is on the screen: a field, read-only text, a draft to copy, or no content after access ends. */
export type WikiModelShown = 'write' | 'read' | 'unsaved' | 'unavailable'

/** `changed`: the text isn't the one the server has. `moved`: it was written over a model that somebody changed since. */
export function wikiModelShown(no: NoWikiUpkeep | null, changed: boolean, moved = false): WikiModelShown {
  if (no === 'signedOut') return 'unavailable'
  if (no === null && !moved) return 'write'
  return changed ? 'unsaved' : 'read'
}

/** A text of the model that went to the server and isn't saved, or may not be, when the person was no longer at its screen. */
export interface UnsavedModel {
  readonly text: string
  /** The model it was written over. */
  readonly over: string
  /** Why the server refused it. null: nobody knows if it did. */
  readonly why: string | null
  /** What the person was told of it, wherever they were. */
  readonly told: string
}

/** What the model's screen opens with. */
export interface OpenedModel {
  readonly text: string
  readonly why: string | null
  /** Nobody knows if the server has it. */
  readonly unsure: boolean
  /** Somebody changed the model since it was written: saving it would undo that. */
  readonly moved: boolean
}

/**
 * The saves of the wiki's model, for who leaves its screen before the answer: the text that isn't saved waits here, only in
 * memory, until the screen opens again. The last save is the one that counts. (WikiUpkeep.swift)
 */
export class ModelSaves {
  private last = 0
  private waiting: UnsavedModel | null = null
  /** What this person sent: the server may have any of it, and that is nobody else's change. */
  private readonly sent = new Set<string>()

  get unsaved(): UnsavedModel | null { return this.waiting }

  /** `text` goes out. What waited was promised to the person, and goes on waiting. Returns the number of this save. */
  send(text: string): number {
    this.sent.add(text)
    return ++this.last
  }

  /** That one isn't saved, and nobody is at its screen. false when another went out since: what comes of that one is what counts. */
  keep(save: number, unsaved: UnsavedModel): boolean {
    if (save !== this.last) return false
    this.waiting = unsaved
    return true
  }

  /** The server has `there`. What waited is the screen's from here on, unless it is what the server has. */
  open(there: string): OpenedModel {
    const mine = this.waiting
    this.waiting = null
    if (mine === null || mine.text === there) return { text: there, why: null, unsure: false, moved: false }
    return { text: mine.text, why: mine.why, unsure: mine.why === null, moved: mine.over !== there && !this.sent.has(there) }
  }

  /** The access ended: nothing of it stays, and no answer on its way counts. */
  left(): void {
    this.waiting = null
    this.sent.clear()
    this.last++
  }
}
