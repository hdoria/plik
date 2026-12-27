// PostgreSQL: a message of mine, changed after it was sent. What changed comes back as an event (`message_changed`), to
// this page as to every other. Each answers whether the server made the change; when it didn't, a toast says why.
import { useCallback, useSyncExternalStore } from "react";

import { L } from "../../shared/lang";
import type { Message } from "../../shared/types";
import { call } from "./rpc";
import { getState, toast } from "./store";

const change = async (
  failed: string,
  made: Promise<void>
): Promise<boolean> => {
  try {
    await made;
    return true;
  } catch (error) {
    if (!getState().coreDown) {
      const why =
        error instanceof Error && error.message !== ""
          ? error.message
          : L("ui.store.tryAgain");
      toast(`${failed} ${why}`);
    }
    return false;
  }
};

const editMessage = async (messageId: string, text: string): Promise<boolean> =>
  await change(
    L("ui.store.iCouldntEditTheMessage"),
    call("editMessage", { messageId, text })
  );

export const deleteMessage = async (messageId: string): Promise<boolean> =>
  await change(
    L("ui.store.iCouldntDeleteTheMessage"),
    call("deleteMessage", { messageId })
  );

// One sending of a message's new words. Its answer is told by it from the answer to any other.
interface Save {
  text: string;
}

// A message of mine open to be changed, until it is saved or left. Kept out of its row, which goes from the page with the
// scroll, or with another conversation, and comes back to the field as it is by then.
export interface Edit {
  // What the server is still to answer for. More can be typed meanwhile.
  save?: Save;
  text: string;
}

const edits = new Map<string, Edit>();
const listeners = new Set<() => void>();
// The last words sent for each message, until they are answered for.
const onTheirWay = new Map<string, Save>();
// Those the server refused with no field open to keep them in. "Edit" brings them back.
const refused = new Map<string, string>();

const changed = (): void => {
  for (const listener of listeners) {
    listener();
  }
};

const keep = (messageId: string, edit: Edit): void => {
  edits.set(messageId, edit);
  changed();
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useEdit = (messageId: string): Edit | undefined => {
  const read = useCallback(() => edits.get(messageId), [messageId]);
  return useSyncExternalStore(subscribe, read, read);
};

// For its row, which is not drawn again with each letter.
export const useIsEditing = (messageId: string): boolean => {
  const read = useCallback(() => edits.has(messageId), [messageId]);
  return useSyncExternalStore(subscribe, read, read);
};

// It starts from the last words sent, also while the server is to answer for them: that is what the message is about to
// say, and refused, they are still here.
export const openEdit = ({ id, text }: Message): void => {
  const last = onTheirWay.get(id)?.text ?? refused.get(id) ?? text;
  refused.delete(id);
  keep(id, { text: last });
};

export const typeEdit = (messageId: string, text: string): void => {
  const edit = edits.get(messageId);
  if (edit !== undefined) {
    keep(messageId, { ...edit, text });
  }
};

export const closeEdit = (messageId: string): void => {
  edits.delete(messageId);
  changed();
};

// An answer is only for the words it was asked with. The field they were sent from may have closed by now, and another
// be open in its place, or it may have more in it.
const answered = (messageId: string, save: Save, isMade: boolean): void => {
  const isLast = onTheirWay.get(messageId) === save;
  if (isLast) {
    onTheirWay.delete(messageId);
  }
  const edit = edits.get(messageId);
  if (edit === undefined) {
    if (isLast && !isMade) {
      refused.set(messageId, save.text);
    }
  } else if (edit.save === save) {
    if (isMade && edit.text.trim() === save.text) {
      closeEdit(messageId);
    } else {
      keep(messageId, { text: edit.text });
    }
  }
};

export const saveEdit = async ({ id, text }: Message): Promise<void> => {
  const edit = edits.get(id);
  if (edit === undefined || edit.save !== undefined) {
    return;
  }
  const save = { text: edit.text.trim() };
  if (save.text === (onTheirWay.get(id)?.text ?? text).trim()) {
    closeEdit(id);
    return;
  }
  onTheirWay.set(id, save);
  keep(id, { ...edit, save });
  answered(id, save, await editMessage(id, save.text));
};
