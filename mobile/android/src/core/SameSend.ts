import { randomUUID } from "./Models";

/**
 * The id a message goes with when it isn't in the queue: the same words, sent again to the same conversation, keep it
 * until the server says that it has them. Asked again with it, the server writes the message once.
 */
export class SameSend {
  private readonly ids = new Map<string, string>();

  id(conversationId: string, text: string): string {
    const key = keyOf(conversationId, text);
    const id = this.ids.get(key) ?? randomUUID();
    this.ids.set(key, id);
    return id;
  }

  pending(conversationId: string, text: string): boolean {
    return this.ids.has(keyOf(conversationId, text));
  }

  /** The server has it: the same words are another message from here on. */
  went(conversationId: string, text: string): void {
    this.ids.delete(keyOf(conversationId, text));
  }

  /** What is sent next is written from the start, or by someone else. */
  clear(): void {
    this.ids.clear();
  }
}

const keyOf = (conversationId: string, text: string): string =>
  JSON.stringify([conversationId, text]);
