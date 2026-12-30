// One store read can take several replies from the server. Do not publish a
// prefix or move the reading place until the last one arrives.
import type { Params } from "../../shared/rpc";
import type { Message } from "../../shared/types";
import { call } from "./rpc";
import { NoAnswer } from "./rpc-errors";
import { historyPages } from "./served";

// The request limit in shared/rpc-shapes.ts. A thread may have 100,000 replies
// plus the root, even if only one message fits in each response.
const CURSOR_LIMIT = 1000;
const PAGE_LIMIT = 100_001;

type Query = Params<"olderMessages"> | Params<"threadMessages">;
interface Page {
  messages: Message[];
  since: number;
  far?: true;
  next?: string;
}

const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isMessage = (m: unknown): m is Message =>
  record(m) &&
  typeof m.id === "string" &&
  m.id.length > 0 &&
  typeof m.conversationId === "string" &&
  m.conversationId.length > 0 &&
  typeof m.text === "string" &&
  Number.isSafeInteger(m.at) &&
  record(m.author) &&
  (m.author.kind === "system" ||
    (typeof m.author.id === "string" &&
      (m.author.kind === "agent" ||
        m.author.kind === "person" ||
        m.author.kind === "routine")));

const isCursor = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= CURSOR_LIMIT;

const pageOf = (raw: unknown, older: boolean, first: boolean): Page => {
  // A legacy thread is always the whole answer, never a continuation.
  const page = !older && first && Array.isArray(raw) ? { messages: raw } : raw;
  if (
    !record(page) ||
    !Array.isArray(page.messages) ||
    (!first && page.messages.length === 0) ||
    !page.messages.every(isMessage)
  ) {
    throw new NoAnswer();
  }
  const { messages, next, far } = page;
  const since = older ? page.since : 0;
  if (
    typeof since !== "number" ||
    !Number.isSafeInteger(since) ||
    (far !== undefined &&
      (far !== true || !older || !first || messages.length > 0)) ||
    (next !== undefined && (!isCursor(next) || messages.length === 0))
  ) {
    throw new NoAnswer();
  }
  return { messages, since, next, far };
};

export const readHistory = async (
  query: Query,
  current: (id: string) => boolean,
  firstOnly = false
): Promise<Page> => {
  const pages = historyPages();
  const seen = new Set<string>();
  const messages: Message[] = [];
  let id = "conversationId" in query ? query.conversationId : undefined;
  const read = async (cursor: string): Promise<Page> => {
    const params = pages ? { cursor } : {};
    const raw: unknown = await ("conversationId" in query
      ? call("olderMessages", { ...query, ...params })
      : call("threadMessages", { ...query, ...params }));
    const page = pageOf(raw, "conversationId" in query, cursor === "");
    id ??= page.messages[0]?.conversationId;
    if (id !== undefined && !current(id)) {
      throw new NoAnswer();
    }
    for (const message of page.messages) {
      if (message.conversationId !== id) {
        throw new NoAnswer();
      }
      messages.push(message);
    }
    if (page.next === undefined || firstOnly) {
      return { ...page, messages };
    }
    if (!pages || seen.has(page.next) || seen.size + 1 >= PAGE_LIMIT) {
      throw new NoAnswer();
    }
    seen.add(page.next);
    return await read(page.next);
  };
  return await read("");
};
