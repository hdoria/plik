import { refusedAs } from './InviteDesk'
import { type JSON as Json, randomUUID } from './Models'

/**
 * What this person asked the server to make, and it didn't confirm. Each goes with an id of its own, and the same one
 * sent again before it was confirmed goes with the same id: the server makes it once. With other content it is another
 * one, and so is the same content once the first is known to be made. (Unconfirmed.swift)
 */
export class Unconfirmed {
  /** The id of each one sent and not confirmed, by what it is. */
  private ids = new Map<string, string>()

  /**
   * `content`: what tells it from another. `digest`: for a file, which has megabytes, to be held by its digest alone.
   * Throws what the server refused, or that no answer came.
   */
  async send(content: Json, ask: (clientId: string) => Promise<unknown>, digest?: (text: string) => Promise<string>): Promise<void> {
    const { ids } = this
    const said = JSON.stringify(content)
    const sent = digest === undefined ? said : await digest(said)
    const clientId = ids.get(sent) ?? randomUUID()
    ids.set(sent, clientId)
    try {
      await ask(clientId)
    } catch (error) {
      // Made then, and removed since: the server has said so, and the next one is another. After any other no, one sent
      // before, whose answer was lost, may still be there.
      if (refusedAs(error, 'not-found')) ids.delete(sent)
      throw error
    }
    ids.delete(sent)
  }

  /** Signed out: nothing of what was sent stays, and what is on its way leaves nothing. */
  left(): void {
    this.ids = new Map()
  }
}
