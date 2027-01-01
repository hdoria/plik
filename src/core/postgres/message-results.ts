// A page of the messages that have these words (docs/postgres-search-results.md), newest first, for the search's page of
// results. Its rules on who sees what are those of searchMessages (history.ts), which "Go to" and the phones keep using.
//
// What someone doesn't see is left out before anything is looked at: the conversations they don't read, and a channel's
// messages from before the history limit. So neither a result, nor whether there are more, nor how far back a page
// looked says that something else is there. An agent they don't see answers as one that doesn't exist.
import type { Pool, PoolClient } from "pg";

import { seesAgent } from "../../shared/access";
import { foldText } from "../../shared/fold-text";
import type { SearchResults } from "../../shared/search-results";
import type { Conversation, Message, Person } from "../../shared/types";
import { snippetOf } from "../message-snippet";
import {
  authorOf,
  conversations,
  floorFor,
  namesOf,
  reader,
  whereOf,
} from "./history";
import type { Reader } from "./history";
import { mayContain } from "./message-match";
import { sees, toMessage } from "./opening";
import type { MessageRow } from "./opening";
import { SEARCH_TIME } from "./search-request";
import type { SearchAsk, SearchPlace } from "./search-request";
import { transaction } from "./transaction";

const PAGE = 30;
// How many of the messages they see one read goes through, and how many of those that may have the words it compares,
// up to so many bytes of text. A page is at most these two reads, and then says how far back it got.
const ROWS = 20_000;
const READS = [64, 512];
const BYTES = 8 * 1024 * 1024;

// As in searchMessages: places (ctid) are put in order before any text is read, and then PostgreSQL goes through the
// texts only until it has as many as asked for. Each conversation starts at its own `since`, the history limit included.
// The author counts only among those: looking for someone who wrote little would read every message there is.
// `start`: the moment of the last of so many messages, when there are as many. Their moments are all in the index, so
// no conversation has more of its messages read than those of this page. `edge`: the last message a full read got to, or
// that moment when none of them is one to look at.
const FOUND = `WITH start AS MATERIALIZED (
    SELECT m.at FROM unnest($1::text[], $2::bigint[]) AS conv (id, since) CROSS JOIN LATERAL (
      SELECT at FROM messages WHERE conversation_id = conv.id AND at >= conv.since AND at <= $3 AND (at < $3 OR $4 <> '')
       ORDER BY at DESC LIMIT ${ROWS}
    ) m ORDER BY m.at DESC OFFSET ${ROWS - 1} LIMIT 1
  ), newest AS MATERIALIZED (
    SELECT m.place, m.at, m.id FROM unnest($1::text[], $2::bigint[]) AS conv (id, since) CROSS JOIN LATERAL (
      SELECT ctid AS place, at, id FROM messages
       WHERE conversation_id = conv.id AND saved_answer IS NULL AND at >= greatest(conv.since, (SELECT at FROM start))
         AND at <= $3 AND (at, id) < ($3, $4)
       ORDER BY at DESC, id DESC LIMIT ${ROWS}
    ) m ORDER BY m.at DESC, m.id DESC LIMIT ${ROWS}
  ), found AS (
    SELECT m.*, sum(octet_length(m.text)) OVER (ORDER BY newest.at DESC, newest.id DESC) AS bytes
      FROM newest CROSS JOIN LATERAL (
        SELECT id, conversation_id, author_kind, author_id, text, at, thread_id, routine_run FROM messages
         WHERE ctid = newest.place AND ($6::text IS NULL OR (author_kind = $6 AND author_id = $7)) AND text ~ $5 OFFSET 0
      ) m ORDER BY newest.at DESC, newest.id DESC LIMIT $8
  )
  SELECT edge.at AS edge_at, edge.id AS edge_id, found.* FROM (VALUES (1)) AS one
    LEFT JOIN (
      SELECT coalesce(oldest.at, start.at) AS at, coalesce(oldest.id, '') AS id
        FROM start LEFT JOIN (SELECT at, id FROM newest ORDER BY at, id LIMIT 1) oldest ON true
    ) edge ON true
    LEFT JOIN (SELECT * FROM found WHERE bytes - octet_length(text) < $9) found ON true
   ORDER BY found.at DESC, found.id DESC`;

type FoundRow = MessageRow & { bytes: string };
type Row = { edge_at: string | null; edge_id: string | null } & (
  | FoundRow
  | { [column in keyof FoundRow]: null }
);

const isFound = (row: Row): row is Row & FoundRow => row.id !== null;

interface Read {
  found: Message[];
  // Where it stopped short of the last message, if it did.
  stopped?: SearchPlace | undefined;
  // It stopped for having compared enough, with more of its messages left to compare.
  more: boolean;
  // How many bytes of text it compared.
  bytes: number;
}

// The author nobody is. One that the reader doesn't see is looked for as this one, for the answer to be the same.
const NOBODY = { id: "", kind: "" };

const readFrom = async (
  c: PoolClient,
  ask: SearchAsk,
  convs: { ids: string[]; since: number[] },
  author: { id: string; kind: string } | undefined,
  after: SearchPlace,
  most: number,
  room: number
): Promise<Read> => {
  const { rows } = await c.query<Row>(FOUND, [
    convs.ids,
    convs.since,
    after.at,
    after.id,
    mayContain(ask.q),
    author?.kind ?? null,
    author?.id ?? null,
    most,
    room,
  ]);
  const words = foldText(ask.q);
  const may = rows.filter(isFound);
  const found = may
    .filter((row) => foldText(row.text).includes(words))
    .map(toMessage);
  const last = may.at(-1);
  const bytes = Number(last?.bytes ?? 0);
  if (last !== undefined && (may.length === most || bytes >= room)) {
    return {
      bytes,
      found,
      more: true,
      stopped: { at: Number(last.at), id: last.id },
    };
  }
  const [edge] = rows;
  return {
    bytes,
    found,
    more: false,
    stopped:
      edge === undefined || edge.edge_at === null || edge.edge_id === null
        ? undefined
        : { at: Number(edge.edge_at), id: edge.edge_id },
  };
};

const pageOf = async (
  c: PoolClient,
  r: Reader,
  convs: Conversation[],
  ask: SearchAsk
): Promise<{
  messages: Message[];
  next?: SearchPlace | undefined;
  searchedTo?: number | undefined;
}> => {
  const read = {
    ids: convs.map(({ id }) => id),
    since: convs.map((conv) => Math.max(ask.from, floorFor(r, conv))),
  };
  const { author } = ask;
  const wrote =
    author?.kind === "agent" && !seesAgent(r.person, [], author.id)
      ? NOBODY
      : author;
  const messages: Message[] = [];
  let after: SearchPlace | undefined = ask.after ?? { at: ask.before, id: "" };
  let room = BYTES;
  for (const most of READS) {
    // oxlint-disable-next-line no-await-in-loop -- It reads on only when the page isn't full yet.
    const { bytes, found, more, stopped } = await readFrom(
      c,
      ask,
      read,
      wrote,
      after,
      most,
      room
    );
    messages.push(...found);
    after = stopped;
    room -= bytes;
    if (after === undefined || !more || room <= 0 || messages.length > PAGE) {
      break;
    }
  }
  const last = messages[PAGE - 1];
  return last !== undefined && messages.length > PAGE
    ? { messages: messages.slice(0, PAGE), next: { at: last.at, id: last.id } }
    : { messages, next: after, searchedTo: after?.at };
};

export const messageResults = async (
  pool: Pool,
  who: Pick<Person, "id">,
  ask: SearchAsk
): Promise<SearchResults> =>
  await transaction(
    pool,
    async (c) => {
      const r = await reader(c, who.id);
      const all = await conversations(c, ask.conversationId);
      const convs = all.filter((conv) => sees(r.person, conv, r.ownerId));
      if (convs.length === 0) {
        return { hits: [], kind: "messages" };
      }
      const { messages, next, searchedTo } = await pageOf(c, r, convs, ask);
      const byId = new Map(convs.map((conv) => [conv.id, conv]));
      const names = await namesOf(c, r.person, byId, messages);
      return {
        hits: messages.map((m) => {
          const conv = byId.get(m.conversationId);
          return {
            at: m.at,
            author: authorOf(m, names),
            conversationId: m.conversationId,
            messageId: m.id,
            snippet: snippetOf(m.text, ask.q),
            where: conv === undefined ? "" : whereOf(r, conv, names),
            ...(m.threadId === undefined ? {} : { threadId: m.threadId }),
          };
        }),
        kind: "messages",
        ...(next === undefined ? {} : { next: ask.next(next) }),
        ...(searchedTo === undefined ? {} : { searchedTo }),
      };
    },
    `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; ${SEARCH_TIME}`
  );
