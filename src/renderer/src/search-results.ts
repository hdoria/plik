// What the search's page of results has read, a page at a time (searchResults in src/shared/rpc.ts). The last list stays
// while its page is away, for whoever opened a result to come back to it where they left it. It is kept only in memory,
// and goes with the account (signed-out.ts).
//
// The server says who sees what, on every page. Here, what someone lost after it was read goes from the list at once: a
// conversation with its event, and what is in the wiki and in Documents as the list is read again.
import { useEffect, useSyncExternalStore } from "react";

import { snippetOf } from "../../core/message-snippet";
import type { DocHit } from "../../shared/docs";
import { foldText } from "../../shared/fold-text";
import { SEARCH_LIMITS } from "../../shared/search-results";
import type {
  SearchRequest,
  SearchResults,
  WikiFound,
} from "../../shared/search-results";
import type { MessageHit } from "../../shared/types";
import { leftAs } from "./changed-messages";
import { call } from "./rpc";
import {
  dayStart,
  isSearchAddress,
  searchFromHash,
  searchToHash,
} from "./search-address";
import type { SearchView } from "./search-address";
import { onPostgres, serves } from "./served";
import { readSession, writeSession } from "./session";
import {
  conversationRevision,
  getState,
  navigate,
  openingRevision,
  useStore,
  windowless,
} from "./store";
import type { State } from "./store";

// How long after something changed a list is read again. What was listed stays meanwhile.
const AGAIN_MS = 1000;

export type Row =
  | { key: string; kind: "documents"; hit: DocHit }
  | { key: string; kind: "messages"; hit: MessageHit; read: Read }
  | { key: string; kind: "wiki"; hit: WikiFound };

// Of which opening a message was read, and of which access to its conversation (store.ts).
interface Read {
  access: number;
  opening: number;
}

interface Found {
  key: string;
  revision: string;
  rows: Row[];
  // How many pages these are.
  pages: number;
  next?: string | undefined;
  searchedTo?: number | undefined;
}

interface Place {
  key: string;
  scroll: number;
  // The result that was opened.
  opened?: string | undefined;
}

// What the page shows now, of the search at `key`. Without `found` nor `hasFailed`, its first page is on its way.
interface Now {
  key: string;
  found?: Found | undefined;
  hasFailed?: boolean;
  // The next page.
  adding?: "failed" | "reading";
}

let now: Now = { key: "" };
let place: Place | undefined;
const listeners = new Set<() => void>();
const tell = (next: Now): void => {
  now = next;
  for (const listener of listeners) {
    listener();
  }
};
const listen = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const readNow = (): Now => now;

// Each reading from the top has its number: the answer to one that another took the place of is dropped.
let reading = 0;

export const placeIn = (view: SearchView): Place | undefined =>
  place?.key === searchToHash(view) ? place : undefined;

export const keepPlace = (
  view: SearchView,
  at: Omit<Partial<Place>, "key">
): void => {
  const key = searchToHash(view);
  place = { scroll: 0, ...(place?.key === key ? place : {}), ...at, key };
};

export const forgetFound = (): void => {
  reading += 1;
  place = undefined;
  tell({ key: "" });
};

// A new search: the same words and filters as the last one are asked again, and start at the top. When they are those of
// the page that is open, it stays as it is.
export const startSearch = (view: SearchView): void => {
  const { view: open } = getState();
  if (open?.kind !== "search" || searchToHash(open) !== searchToHash(view)) {
    forgetFound();
  }
  navigate(view);
};

// With the account: what was found, and the words and filters that the address and the desktop app keep.
export const forgetSearch = (): void => {
  forgetFound();
  if (isSearchAddress(readSession("route"))) {
    writeSession("route", "");
  }
  if (windowless() && isSearchAddress(location.hash)) {
    history.replaceState(
      history.state,
      "",
      `${location.pathname}${location.search}`
    );
  }
};

// Whether this server has the page: one that runs on PostgreSQL and knows the method.
export const searchServed = (): boolean =>
  onPostgres() && serves("searchResults");

export const isLongEnough = (q: string): boolean =>
  q.trim().length >= SEARCH_LIMITS.letters && foldText(q.trim()) !== "";

// The first day comes after the last one.
export const isBackwards = ({ from = "", to = "" }: SearchView): boolean => {
  const start = dayStart(from);
  const end = dayStart(to, 1);
  return start !== undefined && end !== undefined && start >= end;
};

// What a search asks for, or nothing while it can't be asked. Days start and end by the clock of this device.
export const requestOf = (view: SearchView): SearchRequest | undefined => {
  if (!isLongEnough(view.q) || isBackwards(view)) {
    return undefined;
  }
  const from = dayStart(view.from ?? "");
  const before = dayStart(view.to ?? "", 1);
  const period = {
    ...(from === undefined ? {} : { from }),
    ...(before === undefined ? {} : { before }),
  };
  const q = view.q.trim();
  return view.in === undefined
    ? {
        kind: "messages",
        q,
        ...period,
        ...(view.author === undefined ? {} : { author: view.author }),
        ...(view.conversation === undefined
          ? {}
          : { conversationId: view.conversation }),
      }
    : { kind: view.in, q, ...period };
};

const revisionOf = (s: State, kind: SearchView["in"]): string => {
  const revs = { documents: s.docsRev, wiki: s.wikiRev };
  return `${openingRevision()}/${kind === undefined ? "" : revs[kind]}`;
};

const rowsOf = (page: SearchResults, read: (id: string) => Read): Row[] => {
  if (page.kind === "messages") {
    return page.hits.map((hit) => ({
      hit,
      key: `message-${hit.messageId}`,
      kind: page.kind,
      read: read(hit.conversationId),
    }));
  }
  return page.kind === "wiki"
    ? page.hits.map((hit) => ({
        hit,
        key: `wiki-${hit.title}`,
        kind: page.kind,
      }))
    : page.hits.map((hit) => ({
        hit,
        key: `document-${hit.doc.id}`,
        kind: page.kind,
      }));
};

// One more page. What changed between the two may come again in the second.
const readPage = async (
  request: SearchRequest,
  before: Pick<Found, "key" | "next" | "pages" | "revision" | "rows">
): Promise<Found> => {
  const opening = openingRevision();
  const access = new Map(
    getState().conversations.map(({ id }) => [id, conversationRevision(id)])
  );
  const page = await call("searchResults", {
    ...request,
    ...(before.next === undefined ? {} : { cursor: before.next }),
  });
  const had = new Set(before.rows.map(({ key }) => key));
  const came = rowsOf(page, (id) => ({
    access: access.get(id) ?? opening,
    opening,
  }));
  return {
    key: before.key,
    next: page.next,
    pages: before.pages + 1,
    revision: before.revision,
    rows: [...before.rows, ...came.filter(({ key }) => !had.has(key))],
    searchedTo: page.searchedTo,
  };
};

const readPages = async (
  request: SearchRequest,
  key: string,
  revision: string,
  pages: number
): Promise<Found> => {
  let found = await readPage(request, { key, pages: 0, revision, rows: [] });
  while (found.pages < pages && found.next !== undefined) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- each page says where the next one starts
    found = await readPage(request, found);
  }
  return found;
};

// A result as it can be shown now, or nothing: a message of a conversation lost since it was read, one deleted, and one
// that no longer has the words.
export const shown = (row: Row, q: string): Row | undefined => {
  if (row.kind !== "messages") {
    return row;
  }
  const { hit, read } = row;
  const { conversationId, messageId } = hit;
  const isLost =
    !getState().conversations.some(({ id }) => id === conversationId) ||
    (read.opening === openingRevision() &&
      read.access !== conversationRevision(conversationId));
  const left = leftAs(messageId);
  if (isLost || left === null || left?.deletedAt !== undefined) {
    return undefined;
  }
  if (left === undefined) {
    return row;
  }
  return foldText(left.text).includes(foldText(q.trim()))
    ? { ...row, hit: { ...hit, snippet: snippetOf(left.text, q.trim()) } }
    : undefined;
};

const readFromTop = async (
  key: string,
  revision: string,
  pages: number
): Promise<void> => {
  reading += 1;
  const mine = reading;
  const request = requestOf(searchFromHash(key));
  let found: Found | undefined;
  try {
    found = request && (await readPages(request, key, revision, pages));
  } catch {
    // The page says that it failed.
  }
  // Neither an answer to other words, nor one that came after the account was left.
  if (mine === reading) {
    tell({
      found,
      hasFailed: request !== undefined && found === undefined,
      key,
    });
  }
};

// The page after the last one that is here. A double click asks for it once.
const readMore = async (key: string): Promise<void> => {
  const { adding, found } = now;
  const request = requestOf(searchFromHash(key));
  if (
    request === undefined ||
    now.key !== key ||
    found?.next === undefined ||
    adding === "reading"
  ) {
    return;
  }
  tell({ adding: "reading", found, key });
  let next: Found | undefined;
  try {
    next = await readPage(request, found);
  } catch {
    // The page says that it failed, and keeps what it has.
  }
  // The list may have been read again meanwhile, or be of other words by now.
  if (now.found === found) {
    tell(
      next === undefined
        ? { adding: "failed", found, key }
        : { found: next, key }
    );
  }
};

// Reads what there is to read for this page: all of it the first time, and again some time after something changed. Gives
// back what stops it.
const follow = (key: string, revision: string): (() => void) => {
  const had = now.key === key ? now.found : undefined;
  if (had === undefined) {
    tell({ key });
  }
  const timer =
    had?.revision === revision
      ? undefined
      : setTimeout(
          () => {
            void readFromTop(key, revision, had?.pages ?? 1);
          },
          had === undefined ? 0 : AGAIN_MS
        );
  return () => {
    reading += 1;
    clearTimeout(timer);
  };
};

export interface Results {
  // Nothing to show yet: the first page is on its way, or it failed. Neither says that nothing was found.
  isReading: boolean;
  hasFailed: boolean;
  // The next page.
  isAdding: boolean;
  hasFailedToAdd: boolean;
  found?: Found | undefined;
  more: () => void;
  // All of it again, from the top.
  again: () => void;
}

export const useResults = (view: SearchView): Results => {
  const key = searchToHash(view);
  const revision = useStore((s) => revisionOf(s, view.in));
  const latest = useSyncExternalStore(listen, readNow);

  useEffect(() => follow(key, revision), [key, revision]);

  const {
    adding,
    found,
    hasFailed = false,
  }: typeof latest = latest.key === key ? latest : { key };
  return {
    again: () => {
      forgetFound();
      tell({ key });
      void readFromTop(key, revision, 1);
    },
    found,
    hasFailed,
    hasFailedToAdd: adding === "failed",
    isAdding: adding === "reading",
    isReading:
      requestOf(view) !== undefined && found === undefined && !hasFailed,
    more: () => {
      void readMore(key);
    },
  };
};
