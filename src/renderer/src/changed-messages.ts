// PostgreSQL: the messages edited or deleted since the page opened, each as it was left. A page of the history read
// before the change still brings the words it had, and nothing would put it right later.
import { TAB_TEXTS } from "../../shared/tab-texts";
import type { Message } from "../../shared/types";
import type { Edit, Line } from "./own-messages";
import { serves } from "./served";

// An editor can remain open offscreen, including while it waits for a new answer.
export const edits = new Map<string, Edit>();
export const lines = new Map<string, Line>();
export const deletions = new Map<string, Promise<boolean>>();
export const refused = new Map<string, string>();

const UNSAVED_EDITS = TAB_TEXTS.unsavedEdits;

// Older servers still restore edits within the same tab. With version-aware
// editing, the draft and its revision stay in memory together.
export function keepUnsavedEdits(account: string): void {
  const waiting = [...lines].flatMap(([id, { next }]) =>
    next === undefined ? [] : [[id, next.text] as const]
  );
  try {
    if (serves("showVersion") || (waiting.length === 0 && refused.size === 0)) {
      sessionStorage.removeItem(UNSAVED_EDITS);
    } else {
      sessionStorage.setItem(
        UNSAVED_EDITS,
        JSON.stringify({
          account,
          refused: Object.fromEntries(refused),
          waiting: Object.fromEntries(waiting),
        })
      );
    }
  } catch {
    // Storage is off or full. The editor keeps the text while open.
  }
}

export function forgetOwnMessages(
  messages: readonly Message[],
  account: string
): void {
  for (const { id } of messages) {
    edits.delete(id);
    lines.delete(id);
    refused.delete(id);
    deletions.delete(id);
  }
  keepUnsavedEdits(account);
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

// How a message that a search found was left since: null when it is gone, and undefined when nothing was heard of it.
export const leftAs = (id: string): Message | null | undefined =>
  removed.has(id) ? null : changed.get(id)?.message;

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
