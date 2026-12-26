// What the routines ran before the messages an opening brings (opening.ts), for the pages that draw runs by day
// (docs/postgres-opening.md, "Older runs"). It gives out what the conversation's older pages would: only runs in the
// conversations this person reads, and from the history limit on. And only of the routines they see, which are the ones a
// page draws: that a run is missing here must not tell that someone else's personal routine was deleted or moved.
import type { Pool, PoolClient } from "pg";

import { seesAgent } from "../../shared/access";
import type { RoutineRuns } from "../../shared/routine-runs";
import { withAttachments } from "./attachment-store";
import { conversations, MESSAGE, reader } from "./history";
import {
  boardProgress,
  KIND_COLUMNS,
  sees,
  SNAPSHOT,
  threadSummaryColumn,
  toMessage,
} from "./opening";
import type { MessageRow } from "./opening";
import { withReactions } from "./reaction-store";
import { transaction } from "./transaction";

// The most runs of a stretch one answer brings, plus any others of the oldest one's millisecond: the next stretch
// starts before it.
export const RUNS = 500;
// How many of its last runs a routine's card draws (Routines.tsx).
const LAST_RUNS = 14;

interface Ran {
  at: string;
  conversation_id: string;
  id: string;
}

// The requests this person ($4) reads: $1 the conversations, $2 those of them cut at the history limit, $3.
const READ = `a.author_kind = 'routine' AND a.conversation_id = ANY($1) AND NOT (a.conversation_id = ANY($2) AND a.at < $3)`;
// The routines they see, the only ones whose requests come.
const SEEN = `x.conversation_id = ANY($1) AND (x.scope = 'channel' OR x.owner = $4)`;

// The last $5 requests of each routine. A routine may have run in more than one conversation, so it goes to each one
// where it did, from one to the next in messages_by_routine, and takes the last ones of those this person reads. What
// it reads doesn't grow with how many times the routines ran, not even where this person can't read them or before their
// history limit, where the search ends.
//
// The pairs are compared as a whole, never each column with "=", because only that index has them in order. With "=",
// where there are few routines, the planner can take messages_routine_asks instead, which has the conversation without
// the routine, and go through every run of an hourly routine to find the few of a monthly one.
const LAST = `WITH RECURSIVE place AS (
    SELECT x.id AS routine_id, '' AS conversation_id FROM routines x WHERE ${SEEN}
    UNION ALL
    SELECT place.routine_id, further.conversation_id FROM place CROSS JOIN LATERAL (
      SELECT m.author_id, m.conversation_id FROM messages m
       WHERE m.author_kind = 'routine' AND (m.author_id, m.conversation_id) > (place.routine_id, place.conversation_id)
       ORDER BY m.author_id, m.conversation_id LIMIT 1
    ) further WHERE further.author_id = place.routine_id
  )
  SELECT id, conversation_id, at FROM (
    SELECT ran.*, row_number() OVER (PARTITION BY place.routine_id ORDER BY ran.at DESC, ran.seq DESC) AS nth
      FROM place CROSS JOIN LATERAL (
        SELECT a.id, a.conversation_id, a.at, a.seq FROM messages a
         WHERE (a.author_id, a.conversation_id, a.at) >= (place.routine_id, place.conversation_id,
                 CASE WHEN place.conversation_id = ANY($2) THEN $3::bigint ELSE ${Number.MIN_SAFE_INTEGER} END)
           AND (a.author_id, a.conversation_id) <= (place.routine_id, place.conversation_id) AND ${READ}
         ORDER BY a.author_id DESC, a.conversation_id DESC, a.at DESC, a.seq DESC LIMIT $5
      ) ran
     WHERE place.conversation_id = ANY($1)
  ) last WHERE nth <= $5`;

const runsOf = async (
  c: PoolClient,
  personId: string,
  { before, from }: { before?: number; from: number },
  most: number
): Promise<RoutineRuns> => {
  const { limit, ownerId, person } = await reader(c, personId);
  const all = await conversations(c);
  const read = all.filter((conv) => sees(person, conv, ownerId));
  const cut =
    person.role === "owner" || limit === 0
      ? []
      : read.filter((conv) => conv.kind === "channel");
  const reach = [
    read.map((conv) => conv.id),
    cut.map((conv) => conv.id),
    limit,
    person.id,
  ];
  const { rows: stretch } = await c.query<Ran>(
    `SELECT a.id, a.conversation_id, a.at FROM messages a WHERE ${READ} AND a.at >= $5 AND a.at < $6
        AND EXISTS (SELECT 1 FROM routines x WHERE x.id = a.author_id AND ${SEEN})
      ORDER BY a.at DESC FETCH FIRST $7 ROWS WITH TIES`,
    [...reach, from, before ?? Number.MAX_SAFE_INTEGER, most]
  );
  const oldest = stretch.length < most ? undefined : stretch.at(-1)?.at;
  const last =
    before === undefined
      ? await c.query<Ran>(LAST, [...reach, LAST_RUNS])
      : { rows: [] };
  const ran = new Map(
    [...stretch, ...last.rows].map((r) => [r.id, r.conversation_id])
  );
  const ids = [...ran.keys()];
  // Each with its whole thread, where its reply is, and only what was said in its own conversation.
  const { rows } = await c.query<MessageRow>(
    `WITH ran AS (SELECT * FROM unnest($1::text[], $2::text[]) AS r(id, conversation_id))
     SELECT ${MESSAGE}, ${KIND_COLUMNS}, ${threadSummaryColumn("$3", "$4")} FROM messages m
      WHERE m.id IN (
        SELECT ran.id FROM ran
        UNION ALL SELECT t.id FROM ran JOIN messages t ON t.thread_id = ran.id AND t.conversation_id = ran.conversation_id
      )
      ORDER BY m.at, m.seq`,
    [ids, [...ran.values()], person.id, limit]
  );
  const messages = await withReactions(
    c,
    await withAttachments(c, rows.map(toMessage))
  );
  const replies = await boardProgress(c, person.id, ids);
  return {
    messages,
    // As the opening: none by an agent this person doesn't see.
    replies: replies.filter((r) => seesAgent(person, [], r.agentId)),
    since: oldest === undefined ? from : Number(oldest),
  };
};

export const routineRuns = async (
  pool: Pool,
  personId: string,
  span: { before?: number; from: number },
  most = RUNS
): Promise<RoutineRuns> =>
  await transaction(
    pool,
    async (c) => await runsOf(c, personId, span, most),
    SNAPSHOT
  );
