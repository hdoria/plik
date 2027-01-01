// What a page of the search's results is asked for with (searchResults in src/shared/rpc.ts), checked before the
// database reads anything, and the cursor that goes from one page to the next.
//
// A cursor says where the last page stopped, and which search it was of: its words and filters, which the next page must
// have too. It holds no access and no count. Who reads what is asked of the database again on every page, so a made-up
// one only starts somewhere else. Where it stopped is a message, a page or a document that its reader sees, by its time
// and its id, and never by `seq`: that one counts the messages of every conversation, closed ones too.
import { createHash } from "node:crypto";

import { foldText } from "../../shared/fold-text";
import { L } from "../../shared/lang";
import { authorOfFilter, SEARCH_LIMITS } from "../../shared/search-results";
import type {
  SearchAuthor,
  SearchKind,
  SearchRequest,
} from "../../shared/search-results";
import { Refusal } from "./refusal";

// No statement of a page holds the database for longer than this: the page fails then, and never says that there is
// nothing. jit: as in SNAPSHOT (opening.ts).
export const SEARCH_TIME =
  "SET LOCAL jit = off; SET LOCAL statement_timeout = '10s'";

export interface SearchPlace {
  at: number;
  id: string;
  // Of the wiki: how many of the words its title has, and whether pages with only some of the words are being listed.
  some?: boolean;
  titled?: number;
}

export interface SearchAsk {
  kind: SearchKind;
  q: string;
  // All of time, when no period was asked for.
  from: number;
  before: number;
  author?: SearchAuthor | undefined;
  conversationId?: string | undefined;
  after?: SearchPlace | undefined;
  // The cursor of the page after the one that stops here.
  next: (place: SearchPlace) => string;
}

const refuse = (why: string): never => {
  throw new Refusal(why);
};

const signed = (parts: unknown[]): string =>
  createHash("sha256")
    .update(JSON.stringify(parts))
    .digest("base64url")
    .slice(0, 22);

const isPlace = (value: unknown): value is SearchPlace & { of: string } =>
  typeof value === "object" &&
  value !== null &&
  "of" in value &&
  typeof value.of === "string" &&
  "at" in value &&
  Number.isSafeInteger(value.at) &&
  "id" in value &&
  typeof value.id === "string" &&
  !value.id.includes("\0") &&
  (!("titled" in value) || Number.isSafeInteger(value.titled)) &&
  (!("some" in value) || typeof value.some === "boolean");

const read = (cursor: string): unknown => {
  try {
    return JSON.parse(Buffer.from(cursor, "base64url").toString("utf-8"));
  } catch {
    return undefined;
  }
};

const placeOf = (cursor: string, of: string): SearchPlace => {
  const place = read(cursor);
  if (!isPlace(place) || place.of !== of) {
    return refuse(L("core.searchResults.startAgain"));
  }
  const { at, id, some, titled } = place;
  return {
    at,
    id,
    ...(some === undefined ? {} : { some }),
    ...(titled === undefined ? {} : { titled }),
  };
};

const periodOf = (
  p: Pick<SearchRequest, "before" | "from">
): { before: number; from: number } => {
  const from = p.from ?? Number.MIN_SAFE_INTEGER;
  const before = p.before ?? Number.MAX_SAFE_INTEGER;
  return Number.isSafeInteger(from) &&
    Number.isSafeInteger(before) &&
    from < before
    ? { before, from }
    : refuse(L("core.searchResults.period"));
};

const authorOf = (author: string | undefined): SearchAuthor | undefined =>
  author === undefined
    ? undefined
    : (authorOfFilter(author) ??
      refuse(L("shared.rpcShapes.invalidRequestField", { field: "author" })));

// The types of the fields were checked at the door (paramsError). A field that came as null is one left out.
export const searchAsk = (
  request: {
    [field in keyof SearchRequest]: SearchRequest[field] | null;
  } & Pick<SearchRequest, "kind" | "q">
): SearchAsk => {
  const { kind } = request;
  const q = request.q.trim();
  const conversationId = request.conversationId ?? undefined;
  const filter = request.author ?? undefined;
  const cursor = request.cursor ?? undefined;
  if (
    [q, conversationId, filter].some((text) => text?.includes("\0") === true)
  ) {
    return refuse(L("core.postgresTasks.invalid"));
  }
  if (q.length < SEARCH_LIMITS.letters || foldText(q) === "") {
    return refuse(L("shared.searchResults.tooShort"));
  }
  if (kind !== "messages" && (conversationId ?? filter) !== undefined) {
    return refuse(L("core.searchResults.onlyMessages"));
  }
  const { before, from } = periodOf({
    before: request.before ?? undefined,
    from: request.from ?? undefined,
  });
  const author = authorOf(filter);
  const of = signed([kind, q, from, before, filter, conversationId]);
  return {
    after: cursor === undefined ? undefined : placeOf(cursor, of),
    author,
    before,
    conversationId,
    from,
    kind,
    next: (place) =>
      Buffer.from(JSON.stringify({ of, ...place })).toString("base64url"),
    q,
  };
};
