import type { Message } from './Models'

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
}
