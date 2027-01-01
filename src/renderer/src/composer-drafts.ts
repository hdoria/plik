// The composer's drafts (components/Attachments.tsx, MessageDraft): one per conversation, or per thread, kept while
// the app runs, so leaving a channel doesn't lose the message being typed. Each belongs to the account that typed it
// (the workspace and the person this window is): another account opening the same conversation in this window starts
// with its own, never with what someone else typed or a send of theirs still waiting for its answer.
//
// The browser keeps them too (kept-drafts.ts), as they are written, for when the page is closed: a browser that is
// killed says nothing before. It is one draft for the person, whatever window they write it in: each one shows what the
// last one wrote, sent or erased, and keeps only what was written in it. What is kept late goes where it was written, and
// not when something newer was done there since. What waits for an answer comes back with its id, and goes when the
// server says that it has that send (rpc.ts, messageSent). The same words in the conversation don't say it: they may be
// of another one.
//
// On a server the page reloads to reconnect (src/server's bridge): the texts are kept in this tab for that moment,
// with the id of a send whose answer never came, and come back once, to the same account only. Those that the browser
// had by then are its own to bring back: another window may have sent them meanwhile, or written more. Attachments
// aren't kept, nor anything that says what they were: only how many each field had, for it to ask for them again. The
// same of the choices for one message alone: only which ones were ticked (message-choices.ts), and none comes back ticked.
import { TAB_TEXTS } from "../../shared/tab-texts";
import { MessageDraft } from "./components/Attachments";
import type { KeptDraft } from "./components/Attachments";
import {
  draftOf,
  forgetDrafts,
  holds,
  isFull,
  keyOf,
  onConversationLost,
  readDraft,
  writeDraft,
} from "./kept-drafts";
import type { Place, Stored } from "./kept-drafts";
import { sessionScope } from "./session";
import { getState, messageSent } from "./store";

const RELOAD_KEY = TAB_TEXTS.drafts;
// `fields`: of each one, the conversation (a thread's key is its first message), when it was last written here, and
// whether the browser had it as it was here.
interface Kept {
  account: string;
  drafts: Record<string, KeptDraft>;
  fields?: Record<
    string,
    { at: number; conversationId: string; isKept: boolean }
  >;
}

const isStash = (value: unknown): value is Kept =>
  typeof value === "object" &&
  value !== null &&
  "drafts" in value &&
  typeof value.drafts === "object" &&
  value.drafts !== null;

// Letters go to the browser at once, and then no more often than this: it is the most that is lost with a page that
// hears nothing as it goes, when the system kills it or the whole browser is closed.
const PAUSE_MS = 400;

// `raw`: what the browser had when this window last read it or wrote it. `text`: what the draft was then, here. `isKept`:
// the two are the same draft. `at`: when something was last written here, and 0 until then. `keptAt`: the time that the
// browser had with it. `triedAt`: when this window last had something for the browser, by the timer that nobody sets.
// `unseen`: kept-drafts.ts says it.
interface Entry extends Place {
  at: number;
  draft: MessageDraft;
  isKept: boolean;
  keptAt: number;
  raw?: string | undefined;
  text?: string | undefined;
  timer?: ReturnType<typeof setTimeout> | undefined;
  triedAt: number;
  unseen?: string | undefined;
}

const drafts = new Map<string, Entry>();
const account = (): string => JSON.stringify([sessionScope(), getState().you]);
const slot = (key: string): string => `${account()}\u0000${key}`;
const mine = (): Entry[] => {
  const start = slot("");
  return [...drafts].flatMap(([key, entry]) =>
    key.startsWith(start) ? [entry] : []
  );
};

// Until this page goes, a moment after it hears that this device was signed out: what is typed meanwhile isn't kept
// either. Signing in again opens another page, which starts without this.
let signedOut = false;

const canRead = (conversationId: string): boolean =>
  getState().conversations.some((c) => c.id === conversationId);
// Whether the browser may have this one now. When the page went on with another server (in the desktop app, a workspace
// and its person), what it has of the one before still goes there. When someone else came to this address, nothing of who
// left stays.
const mayKeep = ({ conversationId, personId, server }: Entry): boolean => {
  const { ready, you } = getState();
  return (
    !signedOut &&
    (server !== sessionScope() ||
      (ready && personId === you && canRead(conversationId)))
  );
};
const textOf = (draft: MessageDraft): string | undefined => {
  const kept = draft.kept();
  return holds(kept) ? JSON.stringify(kept) : undefined;
};

// Leaves the browser with what was written here. True when it has it, and so what it has later is this draft too.
function keep(entry: Entry): boolean {
  clearTimeout(entry.timer);
  entry.timer = undefined;
  if (!mayKeep(entry)) {
    return false;
  }
  const text = textOf(entry.draft);
  const { pressedAt } = entry.draft;
  if (entry.isKept && text === entry.text && pressedAt <= entry.keptAt) {
    return true;
  }
  entry.triedAt = performance.now();
  const there = readDraft(entry);
  // A send is as new as the press: what another window wrote before that, and keeps late, doesn't undo it.
  const at = Math.max(entry.at, pressedAt);
  if (there && there.raw !== entry.raw) {
    // Another window wrote more after this one's last word, or sent or erased it. A send or erase also wins a clock tie.
    if (there.draft ? there.at > entry.at : there.at >= at) {
      entry.isKept = false;
      return false;
    }
    // Its own send asked again from here is one that this window knows.
    entry.unseen = [there.draft?.clientId, there.unseen].find(
      (id) => id !== undefined && !entry.draft.knows(id)
    );
  }
  const { unseen } = entry;
  if (text !== undefined) {
    entry.raw = writeDraft(entry, { at, draft: entry.draft.kept(), unseen });
  } else if (there || entry.raw !== undefined) {
    entry.raw = writeDraft(entry, { at, unseen });
  }
  entry.keptAt = at;
  entry.text = text;
  entry.isKept = text === undefined || entry.raw !== undefined;
  return entry.isKept;
}

function keepSoon(entry: Entry): void {
  const left = entry.triedAt + PAUSE_MS - performance.now();
  if (left > 0 || !keep(entry)) {
    entry.timer ??= setTimeout(
      () => {
        keep(entry);
      },
      left > 0 ? left : PAUSE_MS
    );
  }
}

// Of a send that comes back without its answer, asks the server whether it got there. Until it says so the text stays,
// and sent again it goes with the same id.
async function settle({ conversationId, draft }: Entry): Promise<void> {
  const { clientId } = draft.kept();
  if (clientId === undefined) {
    return;
  }
  try {
    if (await messageSent(conversationId, clientId)) {
      draft.wasSent(clientId);
    }
  } catch {
    // It doesn't say, as one from before this question.
  }
}

// Whether a send waits here for its answer, and the other window wrote, sent or erased something else without seeing it:
// the same words too, in a message of their own.
const isApart = (draft: MessageDraft, { unseen }: Stored): boolean =>
  unseen !== undefined && unseen === draft.kept().clientId;

// Changes a draft without that being taken for something written here.
function quietly(draft: MessageDraft, change: () => void): void {
  const { onChange } = draft;
  draft.onChange = undefined;
  change();
  draft.onChange = onChange;
}

// The draft becomes what the browser has, as old as it is there: sent with nothing more written, it is kept with that.
function take(
  entry: Entry,
  there: Stored | undefined,
  change: () => void
): void {
  quietly(entry.draft, change);
  entry.at = there?.at ?? entry.at;
  entry.keptAt = Math.max(entry.at, entry.draft.pressedAt);
  entry.raw = there?.raw;
  entry.unseen = there?.unseen;
  entry.isKept = true;
  entry.text = textOf(entry.draft);
}

// The sends that were waiting as this tab reloaded, a moment ago.
const reloaded = new Set<string>();

// What the browser has for a field that opens.
function bringBack(entry: Entry): void {
  if (!mayKeep(entry)) {
    return;
  }
  const there = readDraft(entry);
  take(entry, there, () => {
    if (there?.draft) {
      const { clientId = "" } = there.draft;
      entry.draft.restore(there.draft, !reloaded.has(clientId));
    }
  });
  void settle(entry);
}

// What another window did to this draft since. What was written here and isn't kept yet stays.
function follow(entry: Entry): void {
  if (signedOut) {
    return;
  }
  const there = readDraft(entry);
  const now = textOf(entry.draft);
  if (
    there?.raw === entry.raw ||
    (now !== undefined && (!entry.isKept || now !== entry.text))
  ) {
    return;
  }
  // It gave its place to newer ones, and no window sent it or erased it: it stays here. So does a send without its
  // answer that the other window had not seen.
  if (there ? isApart(entry.draft, there) : isFull(entry.personId)) {
    entry.isKept = false;
    entry.raw = undefined;
    return;
  }
  take(entry, there, () => {
    entry.draft.follow(there?.draft);
  });
}

function make(key: string, conversationId: string): Entry {
  const draft = new MessageDraft();
  const entry: Entry = {
    at: 0,
    conversationId,
    draft,
    isKept: false,
    keptAt: 0,
    personId: getState().you,
    server: sessionScope(),
    threadId: key === conversationId ? undefined : key,
    triedAt: Number.NEGATIVE_INFINITY,
  };
  draft.onChange = (by) => {
    if (by !== "send") {
      entry.at = Date.now();
    }
    // Only letters wait, and not for a text that the person erased.
    if (by === "typing" && draft.read().text.trim() !== "") {
      keepSoon(entry);
    } else {
      keep(entry);
    }
  };
  drafts.set(slot(key), entry);
  return entry;
}

// What the last reload kept, read once an account is known: dropped unread when it was someone else's.
let stashed = true;
const unstash = (): Partial<Kept> => {
  const raw = sessionStorage.getItem(RELOAD_KEY);
  sessionStorage.removeItem(RELOAD_KEY);
  const kept: unknown = JSON.parse(raw ?? "null");
  return isStash(kept) && kept.account === account() ? kept : {};
};
function restoreOnce(): void {
  if (!stashed || !getState().you) {
    return;
  }
  stashed = false;
  try {
    const kept = unstash();
    for (const [key, d] of Object.entries(kept.drafts ?? {})) {
      const draft = draftOf(d);
      // A page of before this said nothing of each one: draftFor says later of which conversation a thread is.
      const field = kept.fields?.[key];
      const {
        at = Date.now(),
        conversationId = key,
        isKept = false,
      } = field ?? {};
      if (isKept && draft?.clientId !== undefined) {
        reloaded.add(draft.clientId);
      }
      // The browser brings it back, or the person no longer reads that conversation.
      const isLost =
        field !== undefined && getState().ready && !canRead(conversationId);
      if (!draft || isKept || isLost) {
        continue;
      }
      const entry = make(key, conversationId);
      quietly(entry.draft, () => {
        entry.draft.restore(draft);
      });
      entry.at = at;
      keepSoon(entry);
      void settle(entry);
    }
  } catch {
    // Storage is off, or what is there is something else.
  }
}

// `conversationId`: of the thread, when it is a thread's.
export function draftFor(key: string, conversationId = key): MessageDraft {
  restoreOnce();
  let entry = drafts.get(slot(key));
  if (!entry) {
    entry = make(key, conversationId);
    bringBack(entry);
  } else if (entry.conversationId === key && conversationId !== key) {
    entry.conversationId = conversationId;
    entry.threadId = key;
    keepSoon(entry);
  }
  return entry.draft;
}

// What a conversation's field starts with next time it opens (the introduction leaves the first message there, unsent).
export const setComposerDraft = (key: string, text: string): void => {
  draftFor(key).setText(text);
};
export const composerDraft = (key: string): string => draftFor(key).read().text;

// This device was signed out: nothing they wrote stays in it.
export function forgetComposerDrafts(): void {
  signedOut = true;
  stashed = false;
  drafts.clear();
  forgetDrafts();
  try {
    sessionStorage.removeItem(RELOAD_KEY);
  } catch {
    // Storage is off: nothing was kept.
  }
}

onConversationLost((conversationId) => {
  for (const entry of mine()) {
    if (entry.conversationId === conversationId) {
      clearTimeout(entry.timer);
      entry.draft.onChange = undefined;
      drafts.delete(slot(entry.threadId ?? conversationId));
    }
  }
});

// Before the page reloads: this account's texts, the sends among them still waiting for an answer, and how many
// attachments and which choices go with the page.
export function keepForReload(): void {
  if (signedOut || !getState().you) {
    return;
  }
  restoreOnce();
  const kept: Required<Kept> = { account: account(), drafts: {}, fields: {} };
  for (const entry of mine()) {
    const { at, conversationId, threadId = conversationId } = entry;
    const draft = entry.draft.kept();
    const isKept = keep(entry);
    if (holds(draft)) {
      kept.drafts[threadId] = draft;
      kept.fields[threadId] = { at, conversationId, isKept };
    }
  }
  try {
    sessionStorage.setItem(RELOAD_KEY, JSON.stringify(kept));
  } catch {
    // Off or full: what the browser has still comes back.
  }
}

const hear = ({ key }: StorageEvent): void => {
  for (const entry of mine()) {
    if (key === null || key === keyOf(entry)) {
      follow(entry);
    }
  }
};
const turn = (): void => {
  for (const entry of mine()) {
    if (document.hidden) {
      keep(entry);
    } else {
      follow(entry);
    }
  }
};

// With the page open (App.tsx): what another window writes shows here, and a page put away leaves what it has, for the
// system may not wake it again.
export function shareDrafts(): () => void {
  window.addEventListener("storage", hear);
  document.addEventListener("visibilitychange", turn);
  return () => {
    window.removeEventListener("storage", hear);
    document.removeEventListener("visibilitychange", turn);
  };
}
