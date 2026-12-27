import { delay } from './L'
import type { Author, Message } from './Models'

/**
 * How a send ended. 'unsure': its answer was lost or the server failed, and it may be in the conversation. 'unsent': its
 * line went before it did, and nothing was written.
 */
export type SendEnd = 'sent' | 'refused' | 'unsure' | 'unsent'

/**
 * Where a message of the queue is. `doubt`: it may be in the conversation already. It stays until the message goes: a
 * refusal is only about the last try. `sure`: the person said to send it even so.
 */
export interface QueueState {
  readonly state: 'queued' | 'sending' | 'failed'
  readonly doubt?: boolean
  readonly sure?: boolean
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

/**
 * How long the server knows a send asked for again with its id (RECEIPT_RETENTION_MS, src/core/postgres/message-receipts.ts),
 * less an hour for what the way there takes. Past it, the same request writes another message.
 */
const RECEIPT_MS = (7 * 24 - 1) * 60 * 60_000
export const receiptStands = (since: number): boolean => Date.now() - since < RECEIPT_MS

/** Sent again, it may be there twice: it may have arrived, and the server knows its id no more. Only the person says to. */
export const mayRepeat = (send: { readonly doubt?: boolean; readonly created: number }): boolean => send.doubt === true && !receiptStands(send.created)

/**
 * The app, for a send that is looked for. `here`: the messages on this phone. `read`: the last ones the server has.
 * `again`: asks for the same send once more, with its id, and says whether the server has it; null for a server that keeps
 * no id, which would write another. `reload`: the whole state again, and whether it came. `left`: this phone was signed out.
 */
export interface Looking {
  readonly isMine: (author: Author) => boolean
  readonly here: () => Iterable<Message>
  readonly read: () => Promise<readonly Message[]>
  readonly again: (() => Promise<boolean>) | null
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
   * Looks for it for ten seconds: on this phone, and once in what the server has, which may have told no one of it. The
   * same words may be another send's, and only its id tells them apart: once some are found, the server is asked for this
   * one again, a single time. What is read is never put in the conversation: the messages between it and what is here
   * would be missing, and nothing would ask for them. The whole state shows it, also when it is found late. Sent only once
   * it can be seen here: gone from the queue and nowhere else, it would be written again.
   */
  async lookedFor(phone: Looking): Promise<'sent' | 'unsure'> {
    // Once the server says that it has this one, those that were here with its words may be the others.
    const others = new Set<string>()
    const like = (messages: Iterable<Message>): Message[] => [...messages].filter((m) => this.matches(m) && phone.isMine(m.author))
    const has = (messages: Iterable<Message>): boolean => like(messages).some((m) => !others.has(m.id))
    const found = { there: false, late: false }
    void phone.read().then((last) => {
      found.there = has(last)
      // The person was told, and may have changed it or thrown it away: it is only shown.
      if (found.late && found.there && !phone.left()) void phone.reload()
    }, () => {})
    const { again } = phone
    let known = again === null
    for (let i = 0; i < 20; i++) {
      if (found.there || has(phone.here())) {
        if (!known && again !== null) {
          // An app that slept through the search may wake up when the server knows its id no more.
          known = receiptStands(this.since) && (await again())
          if (phone.left()) break
          if (!known) {
            if (found.there) void phone.reload()
            break
          }
          found.there = true
          for (const m of like(phone.here())) others.add(m.id)
        }
        if (!found.there) return 'sent'
        found.there = false
        const came = await phone.reload()
        if (phone.left()) break
        if (came || has(phone.here())) return 'sent'
      }
      await delay(500)
      if (phone.left()) break
    }
    found.late = true
    return 'unsure'
  }
}
