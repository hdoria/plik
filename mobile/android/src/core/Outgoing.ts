import { delay } from './L'
import type { Author, Message } from './Models'

/**
 * How a send ended. 'unsure': its answer was lost or the server failed, and it may be in the conversation. 'unsent': its
 * line went before it did, and nothing was written.
 */
export type SendEnd = 'sent' | 'refused' | 'unsure' | 'unsent'

/** Where a message of the queue is. `doubt`: it may be in the conversation already. It stays until the message goes: a refusal is only about the last try. */
export interface QueueState {
  readonly state: 'queued' | 'sending' | 'failed'
  readonly doubt?: boolean
}

/** What becomes of it once it was sent. `lost`: the person lost the conversation, and nothing for it stays here. `checked`: it was already checked again. */
export function afterSend(end: SendEnd, lost: boolean, checked: boolean): 'over' | QueueState {
  if (end === 'sent' || lost) return 'over'
  if (end === 'unsent' && !checked) return { state: 'queued' }
  return { state: 'failed', ...(end === 'unsure' && { doubt: true }) }
}

/** The app closed as it went: no one knows whether it arrived, and the person looks before it goes again. */
export function reopened(state: QueueState['state']): QueueState {
  return state === 'sending' ? { state: 'failed', doubt: true } : { state }
}

/** The app, for a send that is looked for. `here`: the messages on this phone. `read`: the last ones the server has. `reload`: the whole state again, and whether it came. `left`: this phone was signed out. */
export interface Looking {
  readonly isMine: (author: Author) => boolean
  readonly here: () => Iterable<Message>
  readonly read: () => Promise<readonly Message[]>
  readonly reload: () => Promise<boolean>
  readonly left: () => boolean
}

/** A recent message already on screen cannot confirm a new send after a lost RPC answer. */
export class Outgoing {
  private readonly since = Date.now() - 60_000
  private readonly previous = new Set<string>()

  constructor(
    private readonly conversation: string,
    private readonly thread: string | null,
    private readonly text: string,
    existing: Iterable<Message>,
  ) {
    for (const message of existing) {
      if (message.conversationId === conversation && message.text === text) this.previous.add(message.id)
    }
  }

  matches(message: Message): boolean {
    return message.conversationId === this.conversation && message.threadId === this.thread &&
      message.text === this.text && message.at >= this.since && !this.previous.has(message.id)
  }

  /**
   * Looks for it for ten seconds: on this phone, and once in what the server has, which may have told no one of it. What
   * is read is never put in the conversation: the messages between it and what is here would be missing, and nothing
   * would ask for them. The whole state shows it, also when it is found late. Sent only once it can be seen here: gone from
   * the queue and nowhere else, it would be written again.
   */
  async lookedFor(phone: Looking): Promise<'sent' | 'unsure'> {
    const has = (messages: Iterable<Message>): boolean => {
      for (const m of messages) if (this.matches(m) && phone.isMine(m.author)) return true
      return false
    }
    const found: { shown?: Promise<boolean> } = {}
    void phone.read().then((last) => {
      if (!phone.left() && has(last)) found.shown = phone.reload()
    }, () => {})
    for (let i = 0; i < 20; i++) {
      if (found.shown !== undefined) {
        const came = await found.shown
        if (phone.left()) return 'unsure'
        if (came) return 'sent'
      }
      if (has(phone.here())) return 'sent'
      await delay(500)
      if (phone.left()) return 'unsure'
    }
    return 'unsure'
  }
}
