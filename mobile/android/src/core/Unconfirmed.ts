import { refusedAs } from './InviteDesk'
import { type JSON as Json, randomUUID } from './Models'

/** One on its way: what tells it from another, which for a file is still being worked out at first, and how it ends. */
interface UnderWay<Answer> {
  readonly sent: string | Promise<string>
  readonly ended: Promise<Answer>
}

/**
 * What this person asked the server to make, and it didn't confirm. Each goes with an id of its own, and the same one
 * sent again before it was confirmed goes with the same id: the server makes it once. With other content it is another
 * one, and so is the same content once the first is known to be made. Asked for while the same one is on its way, it
 * doesn't go: both hear the one answer. (Unconfirmed.swift)
 */
export class Unconfirmed<Answer = unknown> {
  /** The id of each one sent and not confirmed, by what it is. */
  private ids = new Map<string, string>()
  private underWay = new Set<UnderWay<Answer>>()

  /**
   * `content`: what tells it from another. `digest`: for a file, which has megabytes, to be held by its digest alone.
   * Gives what `ask` does. Throws what the server refused, or that no answer came.
   */
  async send(content: Json, ask: (clientId: string) => Promise<Answer>, digest?: (text: string) => Promise<string>): Promise<Answer> {
    const { ids, underWay } = this
    // The ones on their way as this one is asked for, even when they are answered before its digest is known.
    const before = [...underWay]
    const said = JSON.stringify(content)
    const sent = digest === undefined ? said : digest(said)
    const going = { sent, ended: this.follow(ids, before, sent, ask) }
    underWay.add(going)
    try {
      return await going.ended
    } finally {
      underWay.delete(going)
    }
  }

  /** Known by another way to be made (one sent without a digest): the next one with this content is another. */
  confirmed(content: Json): void {
    this.ids.delete(JSON.stringify(content))
  }

  /** Signed out: nothing of what was sent stays, and what is on its way leaves nothing. */
  left(): void {
    this.ids = new Map()
    this.underWay = new Set()
  }

  private async follow(
    ids: Map<string, string>,
    before: readonly UnderWay<Answer>[],
    asked: string | Promise<string>,
    ask: (clientId: string) => Promise<Answer>
  ): Promise<Answer> {
    const sent = typeof asked === 'string' ? asked : await asked
    for (const other of before) {
      const same = await Promise.resolve(other.sent).then((its) => its === sent, () => false)
      if (same) return other.ended
    }
    const clientId = ids.get(sent) ?? randomUUID()
    ids.set(sent, clientId)
    let answer: Answer
    try {
      answer = await ask(clientId)
    } catch (error) {
      // Made then, and removed since: the server has said so, and the next one is another. After any other no, one sent
      // before, whose answer was lost, may still be there.
      if (refusedAs(error, 'not-found')) ids.delete(sent)
      throw error
    }
    ids.delete(sent)
    return answer
  }
}
