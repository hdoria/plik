// The messages someone wrote and has not sent, as the browser keeps them for when
// they close the page and come back (composer-drafts.ts says when): the text, and
// of a send that got no answer, what it takes to know it again. Never a file nor
// its name: only how many there were.
//
// Each is under a key of its own, so that two windows never write over each
// other's, which says whose it is: the server, which is its address with its
// folder (in the desktop app, a workspace and its person: session.ts), the person,
// the conversation and the thread. Nothing here is read before the page knows who
// it is and what they read (openDrafts, called by store.ts).
//
// Once it is sent or erased, the time of that takes its place for a day, without a
// word of it, for a window that writes late to know that it came after.
import { folderOf } from "../../shared/base-path";
import { KEPT_DRAFTS } from "../../shared/kept-drafts";
import type { KeptDraft } from "./components/Attachments";
import { choicesOf, NO_CHOICES } from "./message-choices";
import { sessionScope } from "./session";

// Whose a draft is and where it was written, whatever the page has open by the time
// it is kept. `server`: as the session says it, '' for the one of this address.
export interface Place {
  conversationId: string;
  personId: string;
  server: string;
  threadId?: string | undefined;
}
// `raw`: exactly what the browser has, to know whether it is still the same. `draft`:
// none once it was sent or erased. `unseen`: the id of a send without its answer that
// was there before, and that who wrote this had not seen.
export interface Stored {
  at: number;
  draft?: KeptDraft | undefined;
  raw: string;
  unseen?: string | undefined;
}

// Past a hundred the oldest gives its place as a page opens, and stays in the windows
// that show it. A longer one is in the page and its tab alone.
const MOST = 100;
const LONGEST = 100_000;
// Nobody came back to it.
const KEPT_MS = 30 * 24 * 60 * 60_000;
// No window has letters waiting for that long.
const OVER_MS = 24 * 60 * 60_000;

const addressOf = (server: string): string =>
  server === "" ? folderOf(location.pathname) : server;
const serverHere = (): string => addressOf(sessionScope());
export const keyOf = (place: Place): string => {
  const { conversationId, personId, server, threadId } = place;
  const names = [addressOf(server), personId, conversationId];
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
// The desktop form editors share the sign-in page's erasure rule, but do
// their own access checks. Their record is not a conversation.
export const DESKTOP_FORMS = `${KEPT_DRAFTS.start}forms${KEPT_DRAFTS.end}`;

const keys = (): Key[] =>
  namesHere()
    .filter(
      (key) =>
        key !== DESKTOP_FORMS &&
        key.startsWith(KEPT_DRAFTS.start) &&
        key.endsWith(KEPT_DRAFTS.end)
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
    const { at, unseen } = (
      typeof kept === "object" && kept !== null ? kept : {}
    ) as Partial<Record<keyof Stored, unknown>>;
    const draft = draftOf(kept);
    return typeof at === "number" &&
      Date.now() - at < (draft ? KEPT_MS : OVER_MS)
      ? {
          at,
          draft,
          raw,
          unseen: typeof unseen === "string" ? unseen : undefined,
        }
      : undefined;
  } catch {
    // Something else wrote there.
    return undefined;
  }
};

export const readDraft = (place: Place): Stored | undefined => {
  try {
    return place.personId === "" ? undefined : storedAt(keyOf(place));
  } catch {
    // Storage is off.
    return undefined;
  }
};

// The drafts of this person here, without those that were sent or erased.
const draftsOf = (personId: string): { at: number; key: string }[] =>
  keys()
    .filter((k) => k.server === serverHere() && k.personId === personId)
    .flatMap(({ key }) => {
      const kept = storedAt(key);
      return kept?.draft ? [{ at: kept.at, key }] : [];
    });
// Whether some gave their place, or are about to.
export const isFull = (personId: string): boolean =>
  draftsOf(personId).length >= MOST;
const oldestOf = (personId: string): Set<string> => {
  const dated = draftsOf(personId).toSorted((a, b) => b.at - a.at);
  return new Set(dated.slice(MOST).map(({ key }) => key));
};

// What the browser has of it now: nothing when it doesn't take it. An older one
// goes then, or it would come back in place of this one, with a send that this one
// knows of and it doesn't.
const put = (place: Place, raw: string | undefined): string | undefined => {
  if (place.personId === "") {
    return undefined;
  }
  try {
    if (raw !== undefined) {
      localStorage.setItem(keyOf(place), raw);
      return raw;
    }
  } catch {
    // Off or full: it goes on in the page and its tab.
  }
  try {
    localStorage.removeItem(keyOf(place));
  } catch {
    // Storage is off: nothing was kept.
  }
  return undefined;
};
// Without a draft, that it was sent or erased.
export const writeDraft = (
  place: Place,
  { at, draft, unseen }: Omit<Stored, "raw">
): string | undefined =>
  put(
    place,
    draft && draft.text.length > LONGEST
      ? undefined
      : JSON.stringify({ at, ...draft, unseen })
  );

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
      (server === serverHere() &&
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
      key.server === serverHere() &&
      key.personId === personId &&
      key.conversationId === conversationId
  );
};

// This device was signed out: no draft stays in it, whoever's it was. What is typed
// until this page goes is not kept either (composer-drafts.ts).
export const forgetDrafts = (): void => {
  dropKeys(() => true);
};
