// PostgreSQL: the messages edited or deleted since the page opened, each as it was left. A page of the history read
// before the change still brings the words it had, and nothing would put it right later.
import type { Message } from "../../shared/types";
import type { Edit } from "./own-messages";

// An editor can remain open offscreen, including while it waits for a new answer.
export const edits = new Map<string, Edit>();

export function forgetOwnMessages(messages: readonly Message[]): void {
  for (const { id } of messages) {
    edits.delete(id);
  }
}

const removed = new Map<string, string>();

export const noteRemoved = (conversationId: string, ids: string[]): void => {
  for (const id of ids) {
    removed.set(id, conversationId);
    changed.delete(id);
  }
};

export const noteRestored = (message: Message, at: number): void => {
  if (removed.delete(message.id)) {
    noteChanged(message, at);
  }
};

const changed = new Map<string, { at: number; message: Message }>();

// `at`: the store's own clock, which also dates each read of the history.
export const noteChanged = (message: Message, at: number): void => {
  changed.set(message.id, { at, message });
};

// A page of the history whose read started at `read`, with the messages that changed while it was on its way.
export const asChanged = (page: Message[], read: number): Message[] =>
  page
    .filter((m) => !removed.has(m.id))
    .map((message) => {
      const later = changed.get(message.id);
      return later && later.at > read ? later.message : message;
    });

// A new opening replaces the whole history. A revocation drops that conversation alone.
export const forgetChanged = (conversationId?: string): void => {
  if (conversationId === undefined) {
    removed.clear();
    changed.clear();
    return;
  }
  for (const [id, conversation] of removed) {
    if (conversation === conversationId) {
      removed.delete(id);
    }
  }
  for (const [id, { message }] of changed) {
    if (message.conversationId === conversationId) {
      changed.delete(id);
    }
  }
};
