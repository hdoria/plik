// PostgreSQL: a message of mine, changed after it was sent. What changed comes back as an event (`message_changed`), to
// this page as to every other. Each answers whether the server made the change; when it didn't, a toast says why.
import { useCallback, useSyncExternalStore } from "react";

import { L } from "../../shared/lang";
import { TAB_TEXTS } from "../../shared/tab-texts";
import type { Message } from "../../shared/types";
import { call } from "./rpc";
import { NoAnswer } from "./rpc-errors";
import { getState, toast } from "./store";

// How long an answer is waited for. The page gives a request up after 120 s (`ask`, src/server/index.ts), and the server
// may hold one that came for 30 s more before it runs it (`lineWaitMs`, src/server/opening-room.ts). The rest is for the
// change itself. Any less, and a change given up on could still be made, over the one that waited for it.
const ANSWER_MS = 160_000;

// Why the server didn't do it, or undefined when it did. An answer lost on its way back counts as a no: nothing else ever
// says so, and what waits for it would wait for good.
const failureOf = async (
  asked: Promise<void>
): Promise<{ error: unknown } | undefined> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      asked,
      // oxlint-disable-next-line promise/avoid-new -- a timer has a callback, not a promise
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new NoAnswer(L("ui.rpc.noConfirmation")));
        }, ANSWER_MS);
      }),
    ]);
    return undefined;
  } catch (error) {
    return { error };
  } finally {
    clearTimeout(timer);
  }
};

const say = (failed: string, error?: unknown): void => {
  if (!getState().coreDown) {
    const why =
      error instanceof Error && error.message !== ""
        ? error.message
        : L("ui.store.tryAgain");
    toast(`${failed} ${why}`);
  }
};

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

// A message's changes on their way, one at a time: the server keeps the last to arrive, and two sent together may arrive
// in either order.
interface Line {
  // Saved since, and the last there is: it goes once `sent` is answered for.
  next?: Save;
  sent: Save;
}

const edits = new Map<string, Edit>();
const listeners = new Set<() => void>();
const lines = new Map<string, Line>();
// Those being deleted.
const deletions = new Map<string, Promise<boolean>>();
// Those the server refused with no field open to keep them in. "Edit" brings them back.
const refused = new Map<string, string>();

const KEY = TAB_TEXTS.waitingEdits;

// What waits its turn has not left this page, which may start over before it does, also by itself, to reconnect. So it is
// kept in the tab meanwhile.
const keepWaiting = (): void => {
  const words = [...lines].flatMap(([id, { next }]) =>
    next === undefined ? [] : [[id, next.text] as const]
  );
  try {
    if (words.length === 0) {
      sessionStorage.removeItem(KEY);
    } else {
      sessionStorage.setItem(
        KEY,
        JSON.stringify({
          account: getState().you,
          words: Object.fromEntries(words),
        })
      );
    }
  } catch {
    // Storage is off or full: it lasts while the page is open.
  }
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

let isRestored = false;

// What the page before this one had waiting, once this one knows whose it is (App.tsx). It never went: "Edit" has it, and
// its person hears so. Someone else's goes unread.
export const restoreWaitingEdits = (): void => {
  const { you } = getState();
  if (isRestored || you === "") {
    return;
  }
  isRestored = true;
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    sessionStorage.removeItem(KEY);
    if (!isObject(kept) || kept.account !== you || !isObject(kept.words)) {
      return;
    }
    for (const [id, text] of Object.entries(kept.words)) {
      if (typeof text === "string") {
        refused.set(id, text);
      }
    }
    say(L("ui.store.iCouldntEditTheMessage"));
  } catch {
    // Nothing kept, or storage is off.
  }
};

// This device was signed out: what waits its turn goes nowhere, and none of it stays here.
export const forgetMessageEdits = (): void => {
  edits.clear();
  lines.clear();
  refused.clear();
  keepWaiting();
};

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

// The last words saved for it that the server is still to answer for, sent or not.
const lastSaved = (messageId: string): string | undefined => {
  const line = lines.get(messageId);
  return (line?.next ?? line?.sent)?.text;
};

// It starts from the last words saved, also while the server is to answer for them: that is what the message is about to
// say, and refused, they are still here.
export const openEdit = ({ id, text }: Message): void => {
  const last = lastSaved(id) ?? refused.get(id) ?? text;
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
  const edit = edits.get(messageId);
  if (edit === undefined) {
    if (!isMade) {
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

const send = async (messageId: string, save: Save): Promise<void> => {
  const line: Line = { sent: save };
  lines.set(messageId, line);
  keepWaiting();
  const failure = await failureOf(
    call("editMessage", { messageId, text: save.text })
  );
  // Deleted, a message has no more changes to make, and its person none to hear of. Not deleted after all, they go on.
  await deletions.get(messageId);
  if (lines.get(messageId) !== line) {
    return;
  }
  if (line.next !== undefined) {
    // Whatever came of these words, others took their place. What its person hears of is the last.
    await send(messageId, line.next);
    return;
  }
  lines.delete(messageId);
  if (failure !== undefined) {
    say(L("ui.store.iCouldntEditTheMessage"), failure.error);
  }
  answered(messageId, save, failure === undefined);
};

export const saveEdit = async ({ id, text }: Message): Promise<void> => {
  const edit = edits.get(id);
  if (edit === undefined || edit.save !== undefined) {
    return;
  }
  const save = { text: edit.text.trim() };
  if (save.text === (lastSaved(id) ?? text).trim()) {
    closeEdit(id);
    return;
  }
  keep(id, { ...edit, save });
  const line = lines.get(id);
  if (line === undefined) {
    await send(id, save);
  } else {
    line.next = save;
    keepWaiting();
  }
};

const erase = async (messageId: string): Promise<boolean> => {
  const failure = await failureOf(call("deleteMessage", { messageId }));
  deletions.delete(messageId);
  if (failure !== undefined) {
    say(L("ui.store.iCouldntDeleteTheMessage"), failure.error);
    return false;
  }
  lines.delete(messageId);
  keepWaiting();
  return true;
};

export const deleteMessage = async (messageId: string): Promise<boolean> => {
  const deletion = erase(messageId);
  deletions.set(messageId, deletion);
  return await deletion;
};
