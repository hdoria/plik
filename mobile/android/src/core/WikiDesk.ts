import { refused } from './InviteDesk'
import { type JSON, type WikiChange, type WikiDecision, WikiPage, WikiVersion, decodeWith } from './Models'
import { Turns } from './Turns'

export interface WikiServer {
  request(method: string, params: Record<string, JSON>): Promise<JSON | null>
}

/** The page changed after this person saw it, and nothing was done: how it is now, or null when it is gone. */
export class PageChanged {
  constructor(readonly now: WikiPage | null) {}
}

/** A page and what happened to it, read together: null when no page has that title any more. */
export interface WikiHistory {
  readonly page: WikiPage | null
  readonly versions: readonly WikiVersion[]
}

/** The states a change is decided from: while it is in one of them, what was asked of it hasn't happened. */
const BEFORE: Record<WikiDecision, readonly string[]> = { apply: ['pending'], refuse: ['pending', 'conflict'], undo: ['applied'], redo: ['conflict'] }

/**
 * Deleting a page and going back to one of its versions, over the copy this person saw: the server refuses either on a
 * page that moved on since. It says so in a sentence, and an answer that was lost says nothing, so after any failure the
 * page itself tells what became of it. 'unsure': it doesn't, and the server may still be at it. (WikiDesk.swift)
 */
export class WikiDesk {
  private readonly turns = new Turns()

  constructor(private readonly server: WikiServer) {}

  /** The page first: a change that lands between the two is in the history, and is asked about. */
  async history(title: string): Promise<WikiHistory> {
    const page = await this.page(title)
    const versions = await this.server.request('wikiHistory', { title })
    return { page, versions: WikiVersion.list(versions ?? []).sort((a, b) => b.at - a.at) }
  }

  /** 'done' once the page is gone, and null while a change of it is on its way already. Throws what the server refused. */
  remove(seen: WikiPage): Promise<'done' | 'unsure' | PageChanged | null> {
    return this.change(seen.title, seen, (now) => now === null, () => this.server.request('wikiRemove', { title: seen.title, expectedHash: seen.hash }))
  }

  /** The same for putting a version's text back. `seen`: null when the page was gone, and it is made again. */
  restore(title: string, version: WikiVersion, seen: WikiPage | null): Promise<'done' | 'unsure' | PageChanged | null> {
    return this.change(title, seen, (now) => now !== null && now.body === version.after, () => this.server.request('wikiRestore', { id: version.id, expectedHash: seen?.hash ?? '' }))
  }

  /**
   * Writes the wiki's model: 'done' once the server has `text`. A lost answer doesn't say, so the model is read again, and
   * 'unsure' is when that doesn't tell either: the server may still be at it. Throws what the server refused.
   */
  async saveModel(text: string): Promise<'done' | 'unsure'> {
    try {
      await this.server.request('wikiSaveSchema', { text })
      return 'done'
    } catch (failed) {
      if (refused(failed)) throw failed
      try {
        const now = await this.server.request('wikiSchema', {})
        return now === text ? 'done' : 'unsure'
      } catch {
        return 'unsure'
      }
    }
  }

  /**
   * What a change is once `what` was asked of it: null when it is gone. A lost answer doesn't say whether it was decided,
   * and a refusal may be because somebody decided it first, so after any failure it is read before anything is said.
   * Throws that failure while the change still waits for the decision, or when it can't be read either.
   */
  static async decided(what: WikiDecision, ask: () => Promise<WikiChange | null>, read: () => Promise<WikiChange | null>): Promise<WikiChange | null> {
    try {
      return await ask()
    } catch (failed) {
      // Redo creates a replacement. The old change alone cannot confirm that it did.
      if (what === 'redo') throw failed
      let now: WikiChange | null
      try {
        now = await read()
      } catch {
        throw failed
      }
      if (now !== null && BEFORE[what].includes(now.state)) throw failed
      return now
    }
  }

  private change(title: string, seen: WikiPage | null, isDone: (now: WikiPage | null) => boolean, send: () => Promise<unknown>): Promise<'done' | 'unsure' | PageChanged | null> {
    return this.turns.run(title, async () => {
      try {
        await send()
        return 'done'
      } catch (failed) {
        let now: WikiPage | null
        try {
          now = await this.page(title)
        } catch {
          if (refused(failed)) throw failed
          return 'unsure'
        }
        // It may be this very change, whose answer was lost: what was asked for is so.
        if (isDone(now)) return 'done'
        if (now?.hash === seen?.hash) {
          if (refused(failed)) throw failed
          return 'unsure'
        }
        return new PageChanged(now)
      }
    })
  }

  private async page(title: string): Promise<WikiPage | null> {
    const page = await this.server.request('wikiPage', { title })
    return page === null ? null : decodeWith(page, WikiPage)
  }
}
