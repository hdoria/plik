import type { InviteLine } from './InviteDesk'
import { Unconfirmed } from './Unconfirmed'

/** What this person gives the wiki to read: a note, a link, a file or a message, each saved once (Unconfirmed.ts). (WikiSourceDesk.swift) */
export class WikiSourceDesk {
  private readonly unconfirmed = new Unconfirmed()

  constructor(
    private readonly line: InviteLine,
    private readonly digest: (text: string) => Promise<string>
  ) {}

  /** These throw what the server refused, or that no answer came. */
  async note(text: string, title: string): Promise<void> {
    const note = { text, ...(title.length > 0 && { title }) }
    await this.unconfirmed.send(note, (clientId) => this.line.request('wikiAddNote', { ...note, clientId }))
  }

  async link(url: string): Promise<void> {
    await this.unconfirmed.send({ url }, (clientId) => this.line.request('wikiAddLink', { url, clientId }))
  }

  async file(name: string, data: string): Promise<void> {
    await this.unconfirmed.send({ name, data }, (clientId) => this.line.request('wikiAddFile', { name, data, clientId }), this.digest)
  }

  /** `text`: as the person sees it. One edited since is another: what they see now is what they ask to keep. */
  async message(messageId: string, text: string): Promise<void> {
    await this.unconfirmed.send({ messageId, text }, (clientId) => this.line.request('wikiKeepMessage', { messageId, clientId }))
  }

  /** Signed out: nothing of what was sent stays, and what is on its way leaves nothing. */
  left(): void {
    this.unconfirmed.left()
  }
}
