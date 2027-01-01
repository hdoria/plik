// The search's page of results (searchResults in rpc.ts): one kind of thing at a time, a page at a time. What "Go to"
// shows while someone types stays with searchMessages, wikiSearch and docSearch.
import type { DocHit } from "./docs";
import type { MessageHit, WikiHit } from "./types";

// Where the page is in the browser's address. What follows has the words that someone searched for.
export const SEARCH_ADDRESS = "#/search";

export type SearchKind = "messages" | "wiki" | "documents";

// What a search takes at most, and the fewest letters it looks for.
export const SEARCH_LIMITS = { letters: 2, words: 200 } as const;

// Who wrote a message, in a filter: "person:<id>" or "agent:<id>".
export interface SearchAuthor {
  id: string;
  kind: "agent" | "person";
}

export const authorFilter = ({ id, kind }: SearchAuthor): string =>
  `${kind}:${id}`;

export const authorOfFilter = (filter: string): SearchAuthor | undefined => {
  const [kind, ...rest] = filter.split(":");
  const id = rest.join(":");
  return (kind === "agent" || kind === "person") && id !== ""
    ? { id, kind }
    : undefined;
};

export interface SearchRequest {
  kind: SearchKind;
  q: string;
  // From this moment on, and before that one: when a message was written, and when a page or a document last changed.
  from?: number;
  before?: number;
  // Of messages only.
  author?: string;
  conversationId?: string;
  // `next` of the page before, with everything else the same.
  cursor?: string;
}

// `at`: when it last changed.
export type WikiFound = WikiHit & { at: number };

export type SearchResults = (
  | { kind: "documents"; hits: DocHit[] }
  | { kind: "messages"; hits: MessageHit[] }
  | { kind: "wiki"; hits: WikiFound[] }
) & {
  // There may be more, asked for with this. Without it, that was all.
  next?: string;
  // The search stopped before its page was full, having read back to this moment. It is not the end.
  searchedTo?: number;
};
