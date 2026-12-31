// What someone wrote in the wiki's editor (components/Wiki.tsx) and the server
// didn't save: a page, a new one or the schema. It is kept while this page is
// open, for the account that wrote it, until it is saved or given up, and opens
// again in the same editor. It goes back over the copy it was written on, so
// the server still refuses it if someone changed the page meanwhile.
import { L } from "../../shared/lang";
import type { WikiPage } from "../../shared/types";
import { call } from "./rpc";
import { FailedError, NoAnswer, RpcRejection } from "./rpc-errors";
import { sessionScope } from "./session";
import { getState } from "./store";
import type { View } from "./store";

export interface WikiText {
  body: string;
  kind: string;
  name: string;
}
// What the editor opens on.
export interface OpenedText extends WikiText {
  // Of what is written there, for when it isn't saved.
  id: number;
  // Null when there isn't one: a new page, or the schema.
  page: WikiPage | null;
  // The schema as it was read. Undefined on a page.
  schema?: string | undefined;
  // That it wasn't saved, when it wasn't.
  said: string;
}
export interface UnsavedText extends WikiText {
  // Opened from the notice that said it wasn't saved.
  asked?: boolean;
  id: number;
  page: WikiPage | null;
  refused: boolean;
  schema?: string | undefined;
  // As it went to the server the last time, which may have it.
  sent: WikiText;
  why: string;
}

// By account, the last one at the end.
const texts = new Map<string, UnsavedText[]>();
// Until this page goes, a moment after it hears that this device was signed out.
let signedOut = false;

export const wikiAccount = (): string =>
  JSON.stringify([sessionScope(), getState().you]);

const textsOf = (account: string): UnsavedText[] => texts.get(account) ?? [];

export const unsavedText = (id: number): UnsavedText | undefined =>
  textsOf(wikiAccount()).find((text) => text.id === id);

// The answer may come with another account in this window, or with more written
// in the same text since it was sent.
export const keepUnsaved = (account: string, text: UnsavedText): void => {
  if (signedOut) {
    return;
  }
  const all = textsOf(account);
  const had = all.find(({ id }) => id === text.id);
  const { body, kind, name } = had ?? text;
  texts.set(account, [
    ...all.filter((one) => one !== had),
    { ...text, body, kind, name },
  ]);
};

export const rewriteUnsaved = (id: number, words: WikiText): void => {
  const text = unsavedText(id);
  if (text !== undefined) {
    Object.assign(text, words);
  }
};

export const dropUnsaved = (account: string, id: number): void => {
  texts.set(
    account,
    textsOf(account).filter((text) => text.id !== id)
  );
};

// This device was signed out: nothing they wrote stays in it.
export const forgetUnsavedWiki = (): void => {
  signedOut = true;
  texts.clear();
};

// ---------- the editor on the screen ----------

const listeners = new Set<() => void>();
let asks = 0;
let writing: number | undefined;

// How many times a text was asked back: each one opens the editor anew.
export const timesAsked = (): number => asks;
export const onAsked = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

// The editor with something written in it, which leaving would lose.
export const holdWriting = (id: number): (() => void) => {
  writing = id;
  return () => {
    if (writing === id) {
      writing = undefined;
    }
  };
};
export const isWritingWiki = (): boolean =>
  writing !== undefined && unsavedText(writing) === undefined;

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

export const titleOfText = ({ page, schema, sent }: UnsavedText): string =>
  schema === undefined ? (page?.title ?? sent.name) : L("ui.wiki.wikiSchema");

export const saidOfText = (text: UnsavedText): string => {
  const title = titleOfText(text);
  return saidOf(title, L("ui.wiki.notSaved", { title }), text);
};

// ---------- opening ----------

// As the server keeps them.
const lines = (body: string): string =>
  body.normalize("NFC").replaceAll(/\r\n?/gu, "\n").trim();
const words = (title: string): string =>
  title.normalize("NFC").replaceAll(/\s+/gu, " ").trim();
export const isSameText = (a: WikiText, b: WikiText): boolean =>
  lines(a.body) === lines(b.body) &&
  words(a.kind) === words(b.kind) &&
  words(a.name) === words(b.name);

let ids = 0;
const newId = (): number => {
  ids += 1;
  return ids;
};
const openedOn = (page: WikiPage): OpenedText => ({
  id: newId(),
  body: page.body.replace(/^\s*\n/u, ""),
  kind: page.kind,
  name: page.title,
  page,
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
  textsOf(wikiAccount()).findLast(({ page, schema, sent }) => {
    if (title === undefined || schema !== undefined) {
      return title === undefined && schema !== undefined;
    }
    if (page !== null) {
      return page.title === (there?.page?.title ?? title);
    }
    return title === "" || (!there?.page && words(sent.name) === words(title));
  });

// What the server has where the text would have been saved, when it says.
const placeOf = async (
  { schema, sent }: UnsavedText,
  there: OpenedText | undefined
): Promise<OpenedText | undefined> => {
  if (
    there === undefined ||
    schema !== undefined ||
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

const openedUnsaved = (
  text: UnsavedText,
  place: OpenedText | undefined
): OpenedText => {
  const { body, id, kind, name, page, refused, schema } = text;
  const title = titleOfText(text);
  // With no answer to the save, what the server has now is the answer.
  const said =
    refused || place === undefined
      ? saidOfText(text)
      : L("ui.wiki.notSaved", { title });
  return { body, id, kind, name, page, said, schema };
};

// What the editor of `title` opens on: what is there, or what wasn't saved. No
// title is the schema, and an empty one, a new page.
export const openWikiText = async (title?: string): Promise<OpenedText> => {
  const account = wikiAccount();
  let there: OpenedText | undefined;
  let lost: unknown;
  try {
    there = await onServer(title);
  } catch (error) {
    // Whoever may no longer read it doesn't see what they wrote there either.
    if (!isUnsure(error)) {
      throw error;
    }
    lost = error;
  }
  const text = textFor(title, there);
  if (text === undefined || account !== wikiAccount()) {
    if (there === undefined) {
      throw lost;
    }
    return there;
  }
  const place = await placeOf(text, there);
  if (place === undefined || !isSameText(place, text.sent)) {
    return openedUnsaved(text, place);
  }
  // The server had saved it after all, though nobody heard.
  if (!isSameText(text, text.sent)) {
    Object.assign(text, { page: place.page, schema: place.schema });
    return openedUnsaved(text, place);
  }
  dropUnsaved(account, text.id);
  return text.asked === true ? place : await openWikiText(title);
};

// The server takes any schema, from whoever writes last. One that comes back
// goes only over the one it was written on, or over itself.
export const checkSchema = async (id: number): Promise<void> => {
  const text = unsavedText(id);
  if (text?.schema === undefined) {
    return;
  }
  const now = lines(await call("wikiSchema"));
  if (now !== lines(text.schema) && now !== lines(text.sent.body)) {
    throw new RpcRejection(L("ui.wiki.schemaChanged"));
  }
};
