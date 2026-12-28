import type { InviteLine } from './InviteDesk'
import { Unconfirmed } from './Unconfirmed'

/** What this person gives the wiki to read: a note, a link or a file, each saved once (Unconfirmed.ts). (WikiSourceDesk.swift) */
export class WikiSourceDesk {
  private readonly unconfirmed: Unconfirmed

  constructor(
    private readonly line: InviteLine,
    digest: (text: string) => Promise<string>
  ) {
    this.unconfirmed = new Unconfirmed(digest)
  }

  /** These throw what the server refused, or that no answer came. */
  note(text: string, title: string): Promise<void> {
    const note = { text, ...(title.length > 0 && { title }) }
    return this.unconfirmed.send(note, (clientId) => this.line.request('wikiAddNote', { ...note, clientId }))
  }

  link(url: string): Promise<void> {
    return this.unconfirmed.send({ url }, (clientId) => this.line.request('wikiAddLink', { url, clientId }))
  }

  file(name: string, data: string): Promise<void> {
    return this.unconfirmed.send({ name, data }, (clientId) => this.line.request('wikiAddFile', { name, data, clientId }))
  }

  /** Signed out: nothing of what was sent stays, and what is on its way leaves nothing. */
  left(): void {
    this.unconfirmed.left()
  }
}
