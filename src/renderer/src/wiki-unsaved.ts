// What someone wrote in the wiki's editor (components/Wiki.tsx) and the server
// didn't save: a page, a new one or the schema. It is kept while this page is
// open, for the account that wrote it, until it is saved or given up, and opens
// again in the same editor. It goes back over the copy it was written on, so
// the server still refuses it if someone changed the page meanwhile. What a
// reload keeps of it, and of what is still being written, is in wiki-reload.ts.
import { L } from "../../shared/lang";
import { cleanName } from "../../shared/names";
import { TAB_TEXTS } from "../../shared/tab-texts";
import type { WikiPage } from "../../shared/types";
import { call } from "./rpc";
import { FailedError, NoAnswer, RpcRejection } from "./rpc-errors";
import { serves } from "./served";
import { sessionScope } from "./session";
import {
  getState,
  navigate,
  openingRevision,
  reportAdmin,
  toast,
} from "./store";
import type { State, View } from "./store";

export interface WikiText {
  body: string;
  kind: string;
  name: string;
}
// The page that a text is written on, as it was then.
export type WikiCopy = Pick<WikiPage, "hash" | "title">;
// What the editor opens on.
export interface OpenedText extends WikiText {
  // Of what is written there, for when it isn't saved.
  id: number;
  // Null when there isn't one: a new page, or the schema.
  page: WikiCopy | null;
  // The schema as it was read. Undefined on a page.
  schema?: string | undefined;
  // That it wasn't saved, when it wasn't.
  said: string;
}
export interface UnsavedText extends WikiText {
  // Opened from the notice that said it wasn't saved.
  asked?: boolean;
  // What went to the server before `sent`, which may have it too.
  earlier: WikiText[];
  id: number;
  page: WikiCopy | null;
  refused: boolean;
  schema?: string | undefined;
  // As it went to the server the last time, which may have it. Undefined when it
  // never did: it was being written as the page started over.
  sent?: WikiText | undefined;
  why: string;
}

// By account, the last one at the end.
const texts = new Map<string, UnsavedText[]>();
// Until this page goes, a moment after it hears that this device was signed out.
let signedOut = false;

export const wikiAccount = (): string =>
  JSON.stringify([sessionScope(), getState().you]);

// The same account may open again, and what was read before isn't what it has.
export const wikiOpening = (): string =>
  JSON.stringify([wikiAccount(), openingRevision()]);

const textsOf = (account: string): UnsavedText[] => texts.get(account) ?? [];

export const unsavedText = (id: number): UnsavedText | undefined =>
  textsOf(wikiAccount()).find((text) => text.id === id);

const sendsOf = ({ earlier, sent }: UnsavedText): WikiText[] =>
  sent === undefined ? earlier : [...earlier, sent];

// Who may save it. The schema is for administrators.
export const savesWiki = (state: State, isSchema: boolean): boolean =>
  isSchema
    ? reportAdmin(state) && serves("wikiSchema", "wikiSaveSchema")
    : serves("wikiSave");

// The answer may come with another account in this window, or with more written
// in the same text since it was sent.
export const keepUnsaved = (
  account: string,
  text: Omit<UnsavedText, "earlier">
): void => {
  if (signedOut) {
    return;
  }
  const all = textsOf(account);
  const had = all.find(({ id }) => id === text.id);
  const { body, kind, name } = had ?? text;
  const earlier = had === undefined ? [] : sendsOf(had);
  texts.set(account, [
    ...all.filter((one) => one !== had),
    { ...text, body, earlier, kind, name },
  ]);
};

export const rewriteUnsaved = (id: number, part: Partial<WikiText>): void => {
  const text = unsavedText(id);
  if (text !== undefined) {
    Object.assign(text, part);
  }
};

// The tab has them only on the page's way out, which writes them again.
export const emptyWikiTab = (): void => {
  try {
    sessionStorage.removeItem(TAB_TEXTS.wikiTexts);
  } catch {
    // Storage is off: nothing was kept.
  }
};

export const dropUnsaved = (account: string, id: number): void => {
  texts.set(
    account,
    textsOf(account).filter((text) => text.id !== id)
  );
  emptyWikiTab();
};

// ---------- the editor on the screen ----------

const listeners = new Set<() => void>();
let asks = 0;
// The last that the server saved from there, and what the rest goes over since.
export interface Landed extends Pick<OpenedText, "page" | "schema"> {
  sent: WikiText;
}
// What it opened on, and what was written over that.
interface Editor {
  goOver: (landed: Landed) => void;
  landed: { readonly current: Landed | undefined };
  opened: OpenedText;
  written: { readonly current: Partial<WikiText> };
}
let editor: Editor | undefined;

// How many times a text was asked back: each one opens the editor anew.
export const timesAsked = (): number => asks;
export const onAsked = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const holdEditor = (held: Editor): (() => void) => {
  editor = held;
  return () => {
    if (editor === held) {
      editor = undefined;
    }
  };
};
export const idInEditor = (): number | undefined => editor?.opened.id;
// The same text may be in another one, opened again since.
export const isInEditor = (written: Editor["written"]): boolean =>
  editor?.written === written;
// The editor with this text goes over what was just saved of it, also when it
// was opened again since.
export const landInEditor = (id: number, landed: Landed): void => {
  if (editor?.opened.id === id) {
    editor.goOver(landed);
  }
};

// What is written there that leaving would lose, over what was saved from there:
// of that, nothing is left to hear. What was saved as the page started over is
// still on the screen.
const writing = (): UnsavedText | undefined => {
  if (
    editor === undefined ||
    Object.keys(editor.written.current).length === 0 ||
    unsavedText(editor.opened.id) !== undefined
  ) {
    return undefined;
  }
  const { said: _, ...opened } = editor.opened;
  const landed = editor.landed.current;
  const text = { ...opened, ...landed?.sent, ...editor.written.current };
  const isSaved = landed !== undefined && isSameText(text, landed.sent);
  return {
    ...text,
    ...landed,
    earlier: [],
    refused: false,
    sent: isSaved ? landed.sent : undefined,
    why: "",
  };
};

const editorOf = ({ page, schema }: UnsavedText): View => {
  if (schema !== undefined) {
    return { edit: true, kind: "wiki" };
  }
  return { edit: true, kind: "wiki", title: page?.title ?? "" };
};

// Where to open it. It goes ahead of the others that would open there.
export const askForText = (id: number): View | undefined => {
  const account = wikiAccount();
  const text = unsavedText(id);
  if (text === undefined) {
    return undefined;
  }
  texts.set(account, [
    ...textsOf(account).filter((one) => one !== text),
    { ...text, asked: true },
  ]);
  asks += 1;
  for (const listener of listeners) {
    listener();
  }
  return editorOf(text);
};

// ---------- a save with no answer yet ----------

interface Waiting {
  account: string;
  text: () => Omit<UnsavedText, "earlier">;
}
const waiting = new Set<Waiting>();

// `text`: as it is to be kept if the page goes before the answer. What it gives
// back is called once the answer comes.
export const awaitAnswer = (
  account: string,
  text: Waiting["text"]
): (() => void) => {
  const one = { account, text };
  waiting.add(one);
  return () => {
    waiting.delete(one);
  };
};

// What this account would lose with the page. No answer reaches this page any
// more: the server may have what went to it, or not.
export const textsAtRisk = (): UnsavedText[] => {
  for (const { account, text } of waiting) {
    keepUnsaved(account, text());
  }
  waiting.clear();
  const being = writing();
  const isNew =
    being !== undefined &&
    editor !== undefined &&
    (editor.landed.current !== undefined || !isSameText(being, editor.opened));
  return [...textsOf(wikiAccount()), ...(isNew ? [being] : [])];
};

// This device was signed out: nothing they wrote stays in it.
export const forgetUnsavedWiki = (): void => {
  signedOut = true;
  texts.clear();
  waiting.clear();
  emptyWikiTab();
};

// ---------- what isn't known ----------

// Nobody said no: it may have been done.
export const isUnsure = (error: unknown): boolean =>
  error instanceof NoAnswer || error instanceof FailedError;

// `what`: the sentence for when it surely wasn't done.
export const saidOf = (
  title: string,
  what: string,
  { refused, why }: Pick<UnsavedText, "refused" | "why">
): string => (refused ? `${what} ${why}` : L("ui.wiki.unsure", { title, why }));

const titleOfText = ({ name, page, schema, sent }: UnsavedText): string => {
  if (schema !== undefined) {
    return L("ui.wiki.wikiSchema");
  }
  const title = page?.title ?? sent?.name ?? name;
  return title.trim() === "" ? L("ui.wiki.newPage") : title;
};

// `isAsItWas`: what it was written on is still there, so it surely wasn't done.
const saidOfText = (text: UnsavedText, isAsItWas: boolean): string => {
  const title = titleOfText(text);
  if (text.sent === undefined) {
    return L("ui.wiki.unfinished", { title });
  }
  const what = L("ui.wiki.notSaved", { title });
  return isAsItWas && !text.refused ? what : saidOf(title, what, text);
};

// To who is somewhere else. What they are writing in another editor of the wiki
// isn't lost to it.
export const tellUnsaved = (id: number, isAsItWas = false): void => {
  const text = unsavedText(id);
  if (text === undefined) {
    return;
  }
  toast(saidOfText(text, isAsItWas), {
    label: L("ui.wiki.backToText"),
    run: () => {
      if (writing() !== undefined) {
        toast(L("ui.wiki.textWaits", { title: titleOfText(text) }));
        return;
      }
      const view = askForText(id);
      if (view !== undefined) {
        navigate(view);
      }
    },
  });
};

// ---------- opening ----------

// As the server keeps them.
const lines = (body: string): string =>
  body.normalize("NFC").replaceAll(/\r\n?/gu, "\n").trim();
const words = (title: string): string =>
  title.normalize("NFC").replaceAll(/\s+/gu, " ").trim();
// The server also takes out of a title what nobody sees, as in many emoji.
export const isSameText = (a: WikiText, b: WikiText): boolean =>
  lines(a.body) === lines(b.body) &&
  cleanName(a.kind) === cleanName(b.kind) &&
  cleanName(a.name) === cleanName(b.name);
const isSent = (text: UnsavedText, there: WikiText): boolean =>
  sendsOf(text).some((one) => isSameText(one, there));
// A page keeps its place when only the case of its title changes, or a sign
// that a file's name can't have (pageKey in core/postgres/wiki-rules.ts).
const isSamePage = (a: string, b: string): boolean => {
  const [one, other] = [a, b].map((title) =>
    words(title)
      .replaceAll(/[\\/:*?"<>|]/gu, "-")
      .toLowerCase()
  );
  return one === other;
};

let ids = 0;
const newId = (): number => {
  ids += 1;
  return ids;
};
// What the tab kept through a reload.
export const keepBack = (kept: Omit<UnsavedText, "id">): UnsavedText => {
  const text = { ...kept, id: newId() };
  const account = wikiAccount();
  texts.set(account, [...textsOf(account), text]);
  return text;
};

const openedOn = (page: WikiPage): OpenedText => ({
  id: newId(),
  body: page.body.replace(/^\s*\n/u, ""),
  kind: page.kind,
  name: page.title,
  page: { hash: page.hash, title: page.title },
  said: "",
});

const onServer = async (title: string | undefined): Promise<OpenedText> => {
  const blank = { body: "", id: newId(), kind: "", name: "", said: "" };
  if (title === undefined) {
    const schema = await call("wikiSchema");
    return { ...blank, body: schema, page: null, schema };
  }
  const page = title === "" ? null : await call("wikiPage", { title });
  return page === null ? { ...blank, name: title, page } : openedOn(page);
};

// Which text opens in the editor of `title`, with what the server has there. A
// new page never opens in the editor of one that exists.
const textFor = (
  title: string | undefined,
  there: OpenedText | undefined
): UnsavedText | undefined =>
  textsOf(wikiAccount()).findLast(({ name, page, schema, sent }) => {
    if (title === undefined || schema !== undefined) {
      return title === undefined && schema !== undefined;
    }
    if (page !== null) {
      return isSamePage(page.title, title);
    }
    const called = sent?.name ?? name;
    return title === "" || (!there?.page && words(called) === words(title));
  });

// What the server has where the text would have been saved, when it says.
const placeOf = async (
  { schema, sent }: UnsavedText,
  there: OpenedText | undefined
): Promise<OpenedText | undefined> => {
  if (
    there === undefined ||
    schema !== undefined ||
    sent === undefined ||
    words(there.name) === words(sent.name)
  ) {
    return there;
  }
  try {
    return await onServer(sent.name);
  } catch {
    return undefined;
  }
};

// With no answer to the save, only what it was written on, still as it was, says
// that it wasn't done.
const isStillAsItWas = (
  { page, schema }: UnsavedText,
  there: OpenedText | undefined,
  place: OpenedText | undefined
): boolean => {
  if (schema !== undefined) {
    return there?.schema !== undefined && lines(there.schema) === lines(schema);
  }
  return page === null ? place?.page === null : there?.page?.hash === page.hash;
};

// Why it isn't saved, by what the server has now where it was opened and where
// it would have been saved. Nothing of one that never went there, over what is
// still as it was.
const saidNow = (
  text: UnsavedText,
  there: OpenedText | undefined,
  place: OpenedText | undefined
): string => {
  const isAsItWas = isStillAsItWas(text, there, place);
  if (!isAsItWas && text.schema !== undefined && there !== undefined) {
    return L("ui.wiki.schemaChanged");
  }
  if (!isAsItWas && text.page !== null && there?.page) {
    return L("ui.wiki.pageChanged");
  }
  return text.sent === undefined ? "" : saidOfText(text, isAsItWas);
};

const openedUnsaved = (
  text: UnsavedText,
  there: OpenedText | undefined,
  place: OpenedText | undefined
): OpenedText => {
  const { body, id, kind, name, page, schema } = text;
  const said = saidNow(text, there, place);
  return { body, id, kind, name, page, said, schema };
};

// What the editor of `title` opens on: what is there, or what wasn't saved. No
// title is the schema, and an empty one, a new page. After each answer of the
// server it looks at who is here, and starts over when it isn't who asked.
export const openWikiText = async (title?: string): Promise<OpenedText> => {
  const opening = wikiOpening();
  let there: OpenedText | undefined;
  let lost: unknown;
  try {
    there = await onServer(title);
  } catch (error) {
    lost = error;
  }
  if (opening !== wikiOpening()) {
    return await openWikiText(title);
  }
  // Whoever may no longer read it doesn't see what they wrote there either.
  const found =
    lost === undefined || isUnsure(lost) ? textFor(title, there) : undefined;
  if (found === undefined) {
    if (there === undefined) {
      throw lost;
    }
    return there;
  }
  const place = await placeOf(found, there);
  // Saved, sent again or given up meanwhile, too.
  const text = opening === wikiOpening() ? unsavedText(found.id) : undefined;
  if (text === undefined || text.sent !== found.sent) {
    return await openWikiText(title);
  }
  if (place === undefined || !isSent(text, place)) {
    return openedUnsaved(text, there, place);
  }
  // The server had saved it after all, though nobody heard.
  if (!isSameText(text, place)) {
    const { page, schema } = place;
    Object.assign(text, { page, refused: false, schema });
    return openedUnsaved(text, place, place);
  }
  dropUnsaved(wikiAccount(), text.id);
  return text.asked === true ? place : await openWikiText(title);
};

// What became of a text while the page was away, by what the server has: it has
// it all, at `place`, or surely not, or doesn't say. Or this person may no
// longer read it.
export type Fate =
  | { is: "refused" | "unknown" | "unsaved" }
  | { is: "saved"; place: OpenedText };
export const fateOf = async (text: UnsavedText): Promise<Fate> => {
  const title =
    text.schema === undefined ? (text.page?.title ?? "") : undefined;
  let there: OpenedText | undefined;
  try {
    there = await onServer(title);
  } catch (error) {
    return { is: isUnsure(error) ? "unknown" : "refused" };
  }
  const place = await placeOf(text, there);
  if (place !== undefined && isSameText(text, place)) {
    return { is: "saved", place };
  }
  return { is: isStillAsItWas(text, there, place) ? "unsaved" : "unknown" };
};

// The server takes any schema, from whoever writes last. One that comes back
// goes only over the one it was written on, or over itself.
export const checkSchema = async (id: number): Promise<void> => {
  const text = unsavedText(id);
  if (text?.schema === undefined) {
    return;
  }
  const now = lines(await call("wikiSchema"));
  const sent = sendsOf(text).map(({ body }) => body);
  const known = [text.schema, ...sent];
  if (!known.some((one) => lines(one) === now)) {
    throw new RpcRejection(L("ui.wiki.schemaChanged"));
  }
};
