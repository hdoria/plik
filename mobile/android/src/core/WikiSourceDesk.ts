import { type InviteLine, refusedAs } from './InviteDesk'
import { randomUUID } from './Models'

/**
 * What this person gives the wiki to read: a note, a link or a file. Each goes with an id of its own, and the same one
 * sent again before it was confirmed goes with the same id: the server saves it once. With other content it is another
 * one, and so is the same content once the first is known to be saved. (WikiSourceDesk.swift)
 */
export class WikiSourceDesk {
  /** The id of each one sent and not confirmed, by the digest of what it is: a file has megabytes. */
  private unconfirmed = new Map<string, string>()

  constructor(
    private readonly line: InviteLine,
    private readonly digest: (text: string) => Promise<string>
  ) {}

  /** These throw what the server refused, or that no answer came. */
  note(text: string, title: string): Promise<void> {
    const note = { text, ...(title.length > 0 && { title }) }
    return this.once(note, (clientId) => this.line.request('wikiAddNote', { ...note, clientId }))
  }

  link(url: string): Promise<void> {
    return this.once({ url }, (clientId) => this.line.request('wikiAddLink', { url, clientId }))
  }

  file(name: string, data: string): Promise<void> {
    return this.once({ name, data }, (clientId) => this.line.request('wikiAddFile', { name, data, clientId }))
  }

  /** Signed out: nothing of what was sent stays, and what is on its way leaves nothing. */
  left(): void {
    this.unconfirmed = new Map()
  }

  private async once(source: Record<string, string>, send: (clientId: string) => Promise<unknown>): Promise<void> {
    const { unconfirmed } = this
    const sent = await this.digest(JSON.stringify(source))
    const clientId = unconfirmed.get(sent) ?? randomUUID()
    unconfirmed.set(sent, clientId)
    try {
      await send(clientId)
    } catch (error) {
      // Saved then, and removed since: the server has said so, and the next one is another. After any other no, one sent
      // before, whose answer was lost, may still be there.
      if (refusedAs(error, 'not-found')) unconfirmed.delete(sent)
      throw error
    }
    unconfirmed.delete(sent)
  }
}
