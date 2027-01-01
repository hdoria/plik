// The messages someone wrote and has not sent, as the browser keeps them for when
// they close the page and come back (composer-drafts.ts says when): the text, and
// of a send that got no answer, what it takes to know it again. Never a file nor
// its name: only how many there were.
//
// Each is under a key of its own, so that two windows never write over each
// other's, which says whose it is: this server, which is its address with its
// folder (in the desktop app, a workspace and its person: session.ts), the person,
// the conversation and the thread. Nothing here is read before the page knows who
// it is and what they read (openDrafts, called by store.ts).
import { folderOf } from "../../shared/base-path";
import { KEPT_DRAFTS } from "../../shared/kept-drafts";
import type { KeptDraft } from "./components/Attachments";
import { choicesOf, NO_CHOICES } from "./message-choices";
import { sessionScope } from "./session";

export interface Field {
  conversationId: string;
  threadId?: string | undefined;
}
// `raw`: exactly what the browser has, to know whether it is still the same.
export interface Stored {
  at: number;
  draft: KeptDraft;
  raw: string;
}

// Past these a draft stays in the page and its tab alone. The oldest gives its place,
// as a page opens: not as another is written, or the windows that show it would take
// it for sent.
const MOST = 100;
const LONGEST = 100_000;
// Nobody came back to it.
const KEPT_MS = 30 * 24 * 60 * 60_000;

// Until this page goes, which is a moment after it hears that this device was
// signed out: it writes once more on its way.
let signedOut = false;

const ofServer = (): string =>
  sessionScope() === "" ? folderOf(location.pathname) : sessionScope();
export const keyOf = (personId: string, field: Field): string => {
  const { conversationId, threadId } = field;
  const names = [ofServer(), personId, conversationId];
  return `${KEPT_DRAFTS.start}${JSON.stringify(threadId === undefined ? names : [...names, threadId])}${KEPT_DRAFTS.end}`;
};

interface Key {
  conversationId?: string | undefined;
  key: string;
  personId?: string | undefined;
  server?: string | undefined;
}
const namesHere = (): string[] => {
  try {
    return Object.keys(localStorage);
  } catch {
    // Storage is off: nothing was kept.
    return [];
  }
};
const keys = (): Key[] =>
  namesHere()
    .filter(
      (key) =>
        key.startsWith(KEPT_DRAFTS.start) && key.endsWith(KEPT_DRAFTS.end)
    )
    .map((key) => {
      try {
        const names: unknown = JSON.parse(
          key.slice(KEPT_DRAFTS.start.length, -KEPT_DRAFTS.end.length)
        );
        const [server, personId, conversationId] = Array.isArray(names)
          ? names.map(String)
          : [];
        return { conversationId, key, personId, server };
      } catch {
        return { key };
      }
    });

// Whether there is anything for the page to bring back.
export const holds = ({
  lost = 0,
  lostChoices = NO_CHOICES,
  text,
  uploadHash,
}: KeptDraft): boolean =>
  text.trim() !== "" ||
  uploadHash !== undefined ||
  lost > 0 ||
  lostChoices.length > 0;

// How many attachments there were: none, unless it is a number of them.
const countOf = (kept: unknown): number =>
  typeof kept === "number" && Number.isSafeInteger(kept)
    ? Math.max(0, kept)
    : 0;

// What was kept, in the browser or in the tab, as far as it can be one of these.
export const draftOf = (value: unknown): KeptDraft | undefined => {
  const kept = (
    typeof value === "object" && value !== null ? value : {}
  ) as Partial<Record<keyof KeptDraft, unknown>>;
  if (typeof kept.text !== "string") {
    return undefined;
  }
  const draft: KeptDraft = {
    text: kept.text,
    ...(typeof kept.clientId === "string" ? { clientId: kept.clientId } : {}),
    ...(typeof kept.askedAt === "number" ? { askedAt: kept.askedAt } : {}),
    ...(typeof kept.askedBy === "number" ? { askedBy: kept.askedBy } : {}),
    ...(typeof kept.uploadHash === "string"
      ? { uploadHash: kept.uploadHash }
      : {}),
    ...(kept.personalDocs === true ? { personalDocs: true } : {}),
    ...(kept.searchWeb === true ? { searchWeb: true } : {}),
    ...(typeof kept.chosen === "string" ? { chosen: kept.chosen } : {}),
    lost: countOf(kept.lost),
    lostChoices: choicesOf(kept.lostChoices),
  };
  return holds(draft) ? draft : undefined;
};

const storedAt = (key: string): Stored | undefined => {
  const raw = localStorage.getItem(key);
  if (raw === null) {
    return undefined;
  }
  try {
    const kept: unknown = JSON.parse(raw);
    const draft = draftOf(kept);
    const at =
      typeof kept === "object" && kept !== null && "at" in kept
        ? Number(kept.at)
        : Number.NaN;
    return draft && Date.now() - at < KEPT_MS ? { at, draft, raw } : undefined;
  } catch {
    // Something else wrote there.
    return undefined;
  }
};

export const readDraft = (
  personId: string,
  field: Field
): Stored | undefined => {
  try {
    return personId === "" ? undefined : storedAt(keyOf(personId, field));
  } catch {
    // Storage is off.
    return undefined;
  }
};

export const dropDraft = (personId: string, field: Field): void => {
  try {
    localStorage.removeItem(keyOf(personId, field));
  } catch {
    // Storage is off: nothing was kept.
  }
};

const keysOf = (personId: string): Key[] =>
  keys().filter((k) => k.server === ofServer() && k.personId === personId);
// Whether some gave their place, or are about to.
export const isFull = (personId: string): boolean =>
  keysOf(personId).length >= MOST;
const oldestOf = (personId: string): Set<string> => {
  const dated = keysOf(personId)
    .map(({ key }) => ({ at: storedAt(key)?.at ?? 0, key }))
    .toSorted((a, b) => b.at - a.at);
  return new Set(dated.slice(MOST).map(({ key }) => key));
};

// What the browser has of it now: nothing when it doesn't take it. An older one
// goes then, or it would come back in place of this one, with a send that this one
// knows of and it doesn't.
export const writeDraft = (
  personId: string,
  field: Field,
  draft: KeptDraft,
  at: number
): string | undefined => {
  if (signedOut || personId === "") {
    return undefined;
  }
  const raw = JSON.stringify({ at, ...draft });
  try {
    if (draft.text.length <= LONGEST) {
      localStorage.setItem(keyOf(personId, field), raw);
      return raw;
    }
  } catch {
    // Off or full: it goes on in the page and its tab.
  }
  dropDraft(personId, field);
  return undefined;
};

const dropKeys = (gone: (key: Key) => boolean): void => {
  try {
    for (const key of keys()) {
      if (gone(key)) {
        localStorage.removeItem(key.key);
      }
    }
  } catch {
    // Storage is off: nothing was kept.
  }
};

// As soon as the page knows who it is and what they read: with a link, someone may
// sign in after another person without the page to sign in between them, and a
// conversation may have been lost while this was closed.
export const openDrafts = (
  personId: string,
  conversations: { id: string }[]
): void => {
  const here = new Set(conversations.map(({ id }) => id));
  dropKeys(
    ({ conversationId, key, personId: whose, server }) =>
      server === undefined ||
      storedAt(key) === undefined ||
      (server === ofServer() &&
        (whose !== personId || !here.has(conversationId ?? "")))
  );
  const oldest = oldestOf(personId);
  dropKeys(({ key }) => oldest.has(key));
};

// The fields on this page that are of a conversation the person lost let go of
// their text too (composer-drafts.ts).
const lettingGo = new Set<(conversationId: string) => void>();
export const onConversationLost = (
  letGo: (conversationId: string) => void
): void => {
  lettingGo.add(letGo);
};

// The person doesn't read this conversation any more.
export const forgetDraftsOf = (
  personId: string,
  conversationId: string
): void => {
  for (const letGo of lettingGo) {
    letGo(conversationId);
  }
  dropKeys(
    (key) =>
      key.server === ofServer() &&
      key.personId === personId &&
      key.conversationId === conversationId
  );
};

// This device was signed out: no draft stays in it, whoever's it was.
export const forgetDrafts = (): void => {
  signedOut = true;
  dropKeys(() => true);
};
