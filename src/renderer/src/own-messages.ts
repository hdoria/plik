// PostgreSQL: a message of mine, changed after it was sent. What changed comes back as an event (`message_changed`), to
// this page as to every other. Each answers whether the server made the change; when it didn't, a toast says why.
import { useCallback, useSyncExternalStore } from "react";

import { L } from "../../shared/lang";
import { TAB_TEXTS } from "../../shared/tab-texts";
import type { Message } from "../../shared/types";
import { edits } from "./changed-messages";
import { readHistory } from "./history-pages";
import { call } from "./rpc";
import { NoAnswer, FailedError } from "./rpc-errors";
import { serves } from "./served";
import { conversationRevision, getState, messageById, toast } from "./store";

// How long a change with no answer may still be made. The page gives its request up after 120 s (`ask`,
// src/server/index.ts), and the server may hold one that came for 30 s more before it runs it (`lineWaitMs`,
// src/server/opening-room.ts). The rest is for the change itself. Any less, and it could go over the one that waited.
const ANSWER_MS = 160_000;

// Keep the answer to this request separate from later events from other tabs.
type SaveOutcome<T> =
  | { result: T; failure?: never }
  | { result?: never; failure: { error: unknown } };

const settleSave = async <T>(asked: Promise<T>): Promise<SaveOutcome<T>> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      asked,
      // oxlint-disable-next-line promise/avoid-new -- a timer has a callback, not a promise
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new NoAnswer(L("ui.rpc.noConfirmation")));
        }, ANSWER_MS);
      }),
    ]);
    return { result };
  } catch (error) {
    return { failure: { error } };
  } finally {
    clearTimeout(timer);
  }
};

const acknowledgedAt = (result: unknown): number | undefined =>
  typeof result === "number" && Number.isSafeInteger(result) && result >= 0
    ? result
    : undefined;

const passed = async (ms: number): Promise<void> => {
  if (ms > 0) {
    // oxlint-disable-next-line promise/avoid-new -- a timer has a callback, not a promise
    await new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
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
  expectedAt?: number;
  text: string;
}

// A message of mine open to be changed, until it is saved or left. Kept out of its row, which goes from the page with the
// scroll, or with another conversation, and comes back to the field as it is by then.
type Review = Pick<Message, "text" | "editedAt" | "version">;

export interface Edit {
  expectedAt?: number;
  // A read can show what is selected without proving which request wrote it.
  review?: Review | null;
  versioned?: boolean;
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

const listeners = new Set<() => void>();
const lines = new Map<string, Line>();
// Those being deleted.
const deletions = new Map<string, Promise<boolean>>();
// Those the server refused with no field open to keep them in. "Edit" brings them back.
const refused = new Map<string, string>();

const KEY = TAB_TEXTS.unsavedEdits;

// What waits its turn has not left this page, which may start over before it does, also by itself, to reconnect. So it is
// kept in the tab meanwhile, and so is what was refused, until "Edit" opens with it.
const keepUnsaved = (): void => {
  const waiting = [...lines].flatMap(([id, { next }]) =>
    next === undefined ? [] : [[id, next.text] as const]
  );
  try {
    if (waiting.length === 0 && refused.size === 0) {
      sessionStorage.removeItem(KEY);
    } else {
      sessionStorage.setItem(
        KEY,
        JSON.stringify({
          account: getState().you,
          refused: Object.fromEntries(refused),
          waiting: Object.fromEntries(waiting),
        })
      );
    }
  } catch {
    // Storage is off or full: it lasts while the page is open.
  }
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// Its words, by message, but not those of a message deleted since.
const wordsIn = (kept: unknown): [string, string][] => {
  const deleted = new Set(
    Object.values(getState().messages)
      .flat()
      .filter(({ deletedAt }) => deletedAt !== undefined)
      .map(({ id }) => id)
  );
  return Object.entries(isObject(kept) ? kept : {}).filter(
    (entry): entry is [string, string] =>
      typeof entry[1] === "string" && !deleted.has(entry[0])
  );
};

let isRestored = false;

// What the page before this one had unsaved, once this one knows whose it is (App.tsx): "Edit" has it. Of what waited,
// which never went, nobody has heard yet. Someone else's goes unread.
export const restoreUnsavedEdits = (): void => {
  const { you } = getState();
  if (isRestored || you === "") {
    return;
  }
  isRestored = true;
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (isObject(kept) && kept.account === you) {
      const waiting = wordsIn(kept.waiting);
      for (const [id, text] of [...wordsIn(kept.refused), ...waiting]) {
        refused.set(id, text);
      }
      if (waiting.length > 0) {
        say(L("ui.store.iCouldntEditTheMessage"));
      }
    }
  } catch {
    // Nothing kept, or storage is off.
  }
  keepUnsaved();
};

// This device was signed out: what waits its turn goes nowhere, and none of it stays here.
export const forgetMessageEdits = (): void => {
  edits.clear();
  lines.clear();
  refused.clear();
  keepUnsaved();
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
export const openEdit = ({ id, text, editedAt, version }: Message): void => {
  const last = lastSaved(id) ?? refused.get(id) ?? text;
  refused.delete(id);
  keepUnsaved();
  keep(id, {
    text: last,
    expectedAt: editedAt ?? 0,
    versioned: version !== undefined,
  });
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
interface Answered {
  made: boolean;
  recordedAt?: number;
  review?: Review | null;
  versioned?: boolean;
}

const answered = (
  messageId: string,
  save: Save,
  { made, recordedAt, review, versioned }: Answered
): void => {
  const edit = edits.get(messageId);
  if (edit === undefined) {
    if (!made) {
      refused.set(messageId, save.text);
      keepUnsaved();
    }
  } else if (edit.save === save) {
    if (made && edit.text.trim() === save.text) {
      closeEdit(messageId);
    } else {
      keep(messageId, {
        text: edit.text,
        expectedAt: recordedAt ?? edit.expectedAt,
        versioned: versioned ?? edit.versioned,
        review,
      });
    }
  }
};

function stillHere(message: Message): () => boolean {
  const { id, conversationId } = message;
  const revision = conversationRevision(conversationId);
  return () => {
    const here = messageById(getState(), id, conversationId);
    return (
      here !== undefined &&
      !getState().coreDown &&
      window.tucano.isSignedOut?.() !== true &&
      conversationRevision(conversationId) === revision &&
      here.deletedAt === undefined
    );
  };
}

const lostAnswer = (failure?: { error: unknown }): boolean =>
  failure?.error instanceof NoAnswer || failure?.error instanceof FailedError;

async function selectedMessage(
  message: Message,
  current: () => boolean
): Promise<Message | undefined> {
  const { id, threadId, conversationId } = message;
  const page = await readHistory(
    { rootId: threadId ?? id },
    (here) => here === conversationId && current()
  ).catch(() => null);
  return page?.messages.find(
    (m) => m.id === id && m.conversationId === conversationId
  );
}

const reviewOf = (selected?: Message): Review | null =>
  selected && selected.deletedAt === undefined
    ? {
        text: selected.text,
        editedAt: selected.editedAt,
        version: selected.version,
      }
    : null;

export async function reviewEdit(message: Message): Promise<void> {
  const edit = edits.get(message.id);
  const current = stillHere(message);
  if (edit?.review === undefined || !current()) {
    return;
  }
  if (edit.review === null) {
    const selected = await selectedMessage(message, current);
    if (edits.get(message.id) === edit && current()) {
      keep(message.id, { ...edit, review: reviewOf(selected) });
    }
    return;
  }
  // Saving still checks this exact revision at the server.
  keep(message.id, {
    text: edit.text,
    expectedAt: edit.review.editedAt ?? 0,
    versioned: edit.review.version !== undefined,
  });
}

async function uncertainCorrection(
  message: Message,
  save: Save,
  line: Line,
  current: () => boolean
): Promise<void> {
  const selected = await selectedMessage(message, current);
  if (lines.get(message.id) !== line) {
    return;
  }
  lines.delete(message.id);
  keepUnsaved();
  if (!current()) {
    return;
  }
  const last = line.next ?? save;
  const made =
    line.next === undefined &&
    selected?.deletedAt === undefined &&
    selected?.text === save.text &&
    selected.version?.n === message.version?.n;
  // A matching text is useful to confirm the display. It does not identify
  // this request against other tabs, so require review before saving again.
  if (!made) {
    toast(L("ui.ownMessage.unconfirmed"));
  }
  answered(message.id, last, { made, review: reviewOf(selected) });
}

const send = async (
  message: Message,
  save: Save,
  current: () => boolean,
  expectedAt = save.expectedAt
): Promise<void> => {
  const { id: messageId } = message;
  const line: Line = { sent: save };
  lines.set(messageId, line);
  keepUnsaved();
  const until = Date.now() + ANSWER_MS;
  const { failure, result } = await settleSave(
    call("editMessage", {
      messageId,
      text: save.text,
      ...(serves("showVersion")
        ? {
            answerAgain: false,
            ...(expectedAt === undefined ? {} : { expectedAt }),
          }
        : {}),
    })
  );
  if (
    expectedAt === undefined &&
    line.next !== undefined &&
    failure?.error instanceof NoAnswer
  ) {
    // The network lost it on the way there or back, and it may still be made.
    await passed(until - Date.now());
  }
  // Deleted, a message has no more changes to make, and its person none to hear of. Not deleted after all, they go on.
  await deletions.get(messageId);
  if (lines.get(messageId) !== line) {
    return;
  }
  if (expectedAt !== undefined && !current()) {
    lines.delete(messageId);
    keepUnsaved();
    return;
  }
  if (expectedAt !== undefined && lostAnswer(failure)) {
    await uncertainCorrection(message, save, line, current);
    return;
  }
  const recordedAt = acknowledgedAt(result);
  if (line.next !== undefined) {
    // Advance only work based on the same revision, using this call's own result.
    const nextAt =
      line.next.expectedAt === save.expectedAt
        ? (recordedAt ?? expectedAt)
        : line.next.expectedAt;
    await send(message, line.next, current, nextAt);
    return;
  }
  lines.delete(messageId);
  if (failure !== undefined) {
    say(L("ui.store.iCouldntEditTheMessage"), failure.error);
  }
  answered(messageId, save, {
    made: failure === undefined,
    recordedAt: recordedAt ?? expectedAt,
  });
};

export const saveEdit = async (message: Message): Promise<void> => {
  const { id, text } = message;
  const edit = edits.get(id);
  if (
    edit === undefined ||
    edit.save !== undefined ||
    edit.review !== undefined
  ) {
    return;
  }
  const save = {
    text: edit.text.trim(),
    expectedAt: edit.versioned === true ? edit.expectedAt : undefined,
  };
  if (save.text === (lastSaved(id) ?? text).trim()) {
    closeEdit(id);
    return;
  }
  keep(id, { ...edit, save });
  const line = lines.get(id);
  if (line === undefined) {
    await send(message, save, stillHere(message));
  } else {
    line.next = save;
    keepUnsaved();
  }
};

const erase = async (messageId: string): Promise<boolean> => {
  const { failure } = await settleSave(call("deleteMessage", { messageId }));
  deletions.delete(messageId);
  if (failure !== undefined) {
    say(L("ui.store.iCouldntDeleteTheMessage"), failure.error);
    return false;
  }
  lines.delete(messageId);
  refused.delete(messageId);
  keepUnsaved();
  return true;
};

export const deleteMessage = async (messageId: string): Promise<boolean> => {
  const deletion = erase(messageId);
  deletions.set(messageId, deletion);
  return await deletion;
};

async function versionResult(
  message: Message,
  choice: { text: string } | { n: number },
  failure: { error: unknown } | undefined,
  current: () => boolean
): Promise<Answered> {
  if (lostAnswer(failure)) {
    const now = await selectedMessage(message, current);
    if (!current()) {
      return { made: false };
    }
    const n = "n" in choice ? choice.n : (message.version?.of ?? 1) + 1;
    const made =
      now?.version?.n === n && ("n" in choice || now.text === choice.text);
    if (!made) {
      toast(L("ui.ownMessage.unconfirmed"));
    }
    return { made, review: reviewOf(now) };
  }
  if (failure) {
    say(L("ui.store.iCouldntEditTheMessage"), failure.error);
  }
  return { made: failure === undefined };
}

// A new reply is conditional on the exact edit shown. Even if the response
// is lost and the person clicks again, that edit can only be used once.
export async function requestVersion(
  message: Message,
  choice: { text: string } | { n: number }
): Promise<void> {
  const { id: messageId } = message;
  const expectedAt = edits.get(messageId)?.expectedAt ?? message.editedAt ?? 0;
  const current = stillHere(message);
  if (!current() || lines.has(messageId) || deletions.has(messageId)) {
    return;
  }
  const edit = edits.get(messageId);
  if (edit?.save || edit?.review !== undefined) {
    return;
  }
  const save = "text" in choice ? { text: choice.text } : undefined;
  if (save && edit) {
    keep(messageId, { ...edit, save });
  }
  const { failure, result } = await settleSave<unknown>(
    "text" in choice
      ? call("editMessage", {
          messageId,
          expectedAt,
          text: choice.text,
          answerAgain: true,
        })
      : call("showVersion", { messageId, expectedAt, n: choice.n })
  );
  if (!current()) {
    return;
  }
  const answer = await versionResult(message, choice, failure, current);
  if (!current()) {
    return;
  }
  if (save && edits.has(messageId)) {
    answered(messageId, save, {
      ...answer,
      recordedAt: acknowledgedAt(result),
      versioned: answer.made ? true : undefined,
    });
  }
}
