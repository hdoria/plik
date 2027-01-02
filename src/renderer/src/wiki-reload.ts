// What someone wrote in the wiki's editor and the server doesn't have yet
// (wiki-unsaved.ts), through a reload. On a server the page reloads by itself to
// reconnect (src/server's bridge). For that moment it is kept in this tab, as
// what is written in the window of a routine is (form-drafts.ts), and comes back
// once, to the same account only.
//
// The answer to a save may have been lost with the line, so what comes back is
// first compared with what the server has. What it saved is over, and whoever
// may no longer read or save it gets nothing of it. The editor opens again for
// who was in it, and anyone else is told, with the way back. Nothing is sent by
// itself, and what is saved then goes over the copy it was written on.
import { TAB_TEXTS } from "../../shared/tab-texts";
import { viewToHash } from "./address";
import { getState, navigate, sameView } from "./store";
import type { View } from "./store";
import {
  askForText,
  dropUnsaved,
  emptyWikiTab,
  fateOf,
  idInEditor,
  keepBack,
  savesWiki,
  tellUnsaved,
  textsAtRisk,
  unsavedText,
  wikiAccount,
} from "./wiki-unsaved";
import type { Fate, UnsavedText, WikiCopy, WikiText } from "./wiki-unsaved";

const KEY = TAB_TEXTS.wikiTexts;

// `openAt`: the page's address with its editor open, of the one that was in it.
interface Back {
  openAt: string | undefined;
  text: Omit<UnsavedText, "id">;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isWords = (v: unknown): v is WikiText =>
  isObject(v) &&
  [v.body, v.kind, v.name].every((one) => typeof one === "string");
const isCopy = (v: unknown): v is WikiCopy =>
  isObject(v) && typeof v.hash === "string" && typeof v.title === "string";
const wordsIn = ({ body, kind, name }: WikiText): WikiText => ({
  body,
  kind,
  name,
});

// An earlier version of the page may have written what this one reads. Without
// what it was written on it stays out: it would be saved as a new page.
const readBack = (v: unknown): Back | undefined => {
  if (!isObject(v) || !isWords(v)) {
    return undefined;
  }
  const { earlier, openAt, page, refused, schema, sent, why } = v;
  const isSchema = typeof schema === "string";
  if (!(page === null || isCopy(page)) || !(isSchema || schema === undefined)) {
    return undefined;
  }
  return {
    openAt: typeof openAt === "string" ? openAt : undefined,
    text: {
      ...wordsIn(v),
      earlier: Array.isArray(earlier)
        ? earlier.filter((one) => isWords(one)).map(wordsIn)
        : [],
      page: page && { hash: page.hash, title: page.title },
      refused: refused === true,
      why: typeof why === "string" ? why : "",
      ...(isSchema ? { schema } : {}),
      ...(isWords(sent) ? { sent: wordsIn(sent) } : {}),
    },
  };
};
// Only what it needs to come back.
const written = (
  { earlier, page, refused, schema, sent, why, ...text }: UnsavedText,
  openAt: string | undefined
) => ({ ...wordsIn(text), earlier, openAt, page, refused, schema, sent, why });

// The one whose editor opens again, until it does.
let coming: { id: number; openAt: string } | undefined;
let isTaken = false;

// What the last reload kept, once the page knows who it is. Someone else's goes
// unread.
const takeBack = (): UnsavedText[] => {
  if (isTaken || getState().you === "") {
    return [];
  }
  isTaken = true;
  let kept: unknown;
  try {
    kept = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
  } catch {
    // Nothing that can be read, or storage is off: the wiki opens as it is.
  }
  emptyWikiTab();
  if (
    !isObject(kept) ||
    kept.account !== wikiAccount() ||
    !Array.isArray(kept.texts)
  ) {
    return [];
  }
  return kept.texts.flatMap((one) => {
    const back = readBack(one);
    if (back === undefined) {
      return [];
    }
    const text = keepBack(back.text);
    if (back.openAt !== undefined) {
      coming = { id: text.id, openAt: back.openAt };
    }
    return [text];
  });
};

// Whether the page opened where the editor of this one was, and they are still
// there. It is asked once.
const isWhereItWas = (id: number, landing: View | null): boolean => {
  if (coming?.id !== id) {
    return false;
  }
  const { openAt } = coming;
  coming = undefined;
  return (
    landing !== null &&
    sameView(getState().view, landing) &&
    viewToHash(landing) === openAt
  );
};

// A notice goes by itself after a moment, and the page also starts over with
// nobody at it: it waits for them.
const onceSeen = (tell: () => void): void => {
  if (document.visibilityState === "hidden") {
    document.addEventListener("visibilitychange", tell, { once: true });
  } else {
    tell();
  }
};

const comeBack = async (
  text: UnsavedText,
  landing: View | null
): Promise<void> => {
  const { id, schema } = text;
  const fate: Fate = savesWiki(getState(), schema !== undefined)
    ? await fateOf(text)
    : { is: "refused" };
  const stays = isWhereItWas(id, landing);
  // Another account came, or this one opened it, or gave it up, meanwhile.
  if (unsavedText(id) !== text || idInEditor() === id) {
    return;
  }
  if (fate.is === "refused" || fate.is === "saved") {
    dropUnsaved(wikiAccount(), id);
    if (fate.is === "saved" && stays) {
      const { page } = fate.place;
      navigate({ kind: "wiki", ...(page && { title: page.title }) });
    }
    return;
  }
  const editor = stays ? askForText(id) : undefined;
  if (editor === undefined) {
    onceSeen(() => {
      tellUnsaved(id, fate.is === "unsaved");
    });
  } else {
    navigate(editor);
  }
};

// Once the page knows who it is (App.tsx), on whatever screen it opens.
export const restoreWikiTexts = (): void => {
  const { view } = getState();
  for (const text of takeBack()) {
    void comeBack(text, view);
  }
};

// Before the page reloads: this account's only, and only what they may save.
export const stashWikiTexts = (): void => {
  const { view, you } = getState();
  if (you === "") {
    return;
  }
  takeBack();
  const open = idInEditor();
  const addressOf = (id: number): string | undefined => {
    if (id === open) {
      return view === null ? undefined : viewToHash(view);
    }
    return coming?.id === id ? coming.openAt : undefined;
  };
  const texts = textsAtRisk()
    .filter(({ schema }) => savesWiki(getState(), schema !== undefined))
    .map((text) => written(text, addressOf(text.id)));
  if (texts.length === 0) {
    emptyWikiTab();
    return;
  }
  try {
    sessionStorage.setItem(
      KEY,
      JSON.stringify({ account: wikiAccount(), texts })
    );
  } catch {
    // Storage is off or full: there is nowhere to keep them through a reload.
  }
};
