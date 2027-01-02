// "For you", a person's day on PostgreSQL (docs/postgres-notices.md, "O dia"):
// the requests and the routines' runs under way and ended, and the cards of a
// team's board that are on them. It reads what the chat, the board and the
// routines already keep, and keeps nothing of its own.
//
// Everything is one read-only snapshot. Who the person is now, the conversations
// they read and the agents they see come first, and every read below takes only
// those: what they may not see is in no title, in no link and in no count, and
// doesn't say that there is more.
//
// How work goes is told only to whoever asked for it (reply-work.ts). Of a
// channel's routine that answers to someone else, its readers get the runs whose
// answer is in the channel, which they read there already, and never that one is
// under way, failed without a word or is being tried again.
import type { Pool, PoolClient } from "pg";

import { seesAgent } from "../../shared/access";
import { missingFor } from "../../shared/agents";
import { DAY_RECENT, DAY_ROWS } from "../../shared/day-work";
import type {
  DayCard,
  DayGroup,
  DayPart,
  DayRequest,
  DayState,
  DayWork,
} from "../../shared/day-work";
import { teamBoardRight } from "../../shared/team-board";
import { shortTitle } from "../../shared/titles";
import { permissionsIn } from "./administration";
import { conversations, reader } from "./history";
import type { Reader } from "./history";
import { sees } from "./opening";
import { quietRun } from "./routine-quiet";
import { transaction } from "./transaction";

// Each query has its own time, so a slow one is missing and not the whole day.
const READ =
  "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout = '5s'";
// What is read of a message to find its title: one may have a million characters.
const WORDS = 1000;

// The midnight of the installation's clock that `now` is after, or the one
// `days` from it. A day is 23 or 25 hours long when the clock changes.
export const midnight = (now: number, days = 0): number => {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
};

// What the person reads now. `cut`: the channels where the history limit holds
// for them, as visibleAt (message-routing.ts) has it. `waiting`: the requests
// that wait on a decision of theirs.
interface Reach {
  agents: string[];
  cut: string[];
  limit: number;
  me: string;
  read: string[];
  waiting: string[];
}

// What the inbox shows a person to decide (inbox.ts) is there, and nowhere in the
// day, whatever other agents do meanwhile. One that it keeps from them, for want
// of a permission or from before they came back to a channel, stays in the day.
const waitingOn = async (
  c: PoolClient,
  me: string,
  places: string[],
  agents: string[],
  now: number
): Promise<string[]> => {
  const { rows } = await c.query<{ id: string }>(
    `SELECT DISTINCT r.request_id AS id
       FROM (SELECT p.reply_id FROM tool_approvals p WHERE p.requested_by = $1 AND p.status = 'pending' AND p.expires_at > $4
             UNION SELECT q.reply_id FROM agent_questions q WHERE q.requested_by = $1 AND q.status = 'open' AND q.expires_at > $4) w
       JOIN agent_replies r ON r.id = w.reply_id AND r.requested_by = $1
       JOIN messages m ON m.id = r.request_id AND m.conversation_id = r.conversation_id
       LEFT JOIN conversation_people back ON back.conversation_id = r.conversation_id AND back.person_id = $1
      WHERE r.conversation_id = ANY($2) AND r.agent_id = ANY($3)
        AND (back.joined_after_seq IS NULL OR back.kept_access OR m.seq > back.joined_after_seq)`,
    [me, places, agents, now]
  );
  return rows.map(({ id }) => id);
};

const reachOf = async (
  c: PoolClient,
  r: Reader,
  now: number
): Promise<Reach> => {
  const all = await conversations(c);
  const read = all.filter(
    (conv) => conv.archived !== true && sees(r.person, conv, r.ownerId)
  );
  const { rows } = await c.query<{ id: string }>(
    "SELECT id FROM agents WHERE archived_at IS NULL"
  );
  const agents = rows
    .map(({ id }) => id)
    .filter((id) => seesAgent(r.person, [], id));
  const held = await permissionsIn(c, r.person.id);
  const decide = read.filter(
    (conv) => missingFor(conv.kind, held).length === 0
  );
  return {
    agents,
    cut:
      r.person.role === "owner" || r.limit === 0
        ? []
        : read.filter((conv) => conv.kind === "channel").map(({ id }) => id),
    limit: r.limit,
    me: r.person.id,
    read: read.map(({ id }) => id),
    waiting: await waitingOn(
      c,
      r.person.id,
      decide.map(({ id }) => id),
      agents,
      now
    ),
  };
};

// Every query below starts with these: $1 the person, $2 the conversations they
// read, $3 the agents they see, $4 and $5 where the history limit holds, $6 what
// waits on them.
const reachArgs = (reach: Reach): unknown[] => [
  reach.me,
  reach.read,
  reach.agents,
  reach.cut,
  reach.limit,
  reach.waiting,
];

// A reply `r` to a message `m` that is still there, in `x` the routine that
// asked, if one did. A thread started before the limit opens only for the owner.
const WORK = `agent_replies r
  JOIN messages m ON m.id = r.request_id AND m.conversation_id = r.conversation_id
    AND m.saved_answer IS NULL AND m.deleted_at IS NULL
  LEFT JOIN messages start ON start.id = m.thread_id
  LEFT JOIN routines x ON m.author_kind = 'routine' AND x.id = m.author_id`;
const SEEN = `r.stored_version IS NULL AND r.conversation_id = ANY($2) AND r.agent_id = ANY($3)
  AND NOT (m.conversation_id = ANY($4) AND least(m.at, start.at) < $5)
  AND m.id <> ALL($6)`;
// The latest attempt at what this person asked for. An agent nobody mentioned
// has no work here until it answers, as on the board.
const mine = (r: string): string => `(${r}.requested_by = $1
  AND NOT EXISTS (SELECT 1 FROM agent_replies child WHERE child.parent_reply_id = ${r}.id)
  AND (${r}.picked IS NULL OR ${r}.parent_reply_id IS NOT NULL OR ${r}.answer_id IS NOT NULL))`;
// A run is called what its routine was called when it ran, as in the chat.
const NAMED = `m.author_kind = 'routine' AS routine, m.routine_run->>'name' AS name, left(m.text, ${WORDS}) AS text`;

interface WorkRow {
  agents: string[];
  answer_id?: string | null;
  answer_thread?: string | null;
  at: string;
  conversation_id: string;
  id: string;
  name: string | null;
  routine: boolean;
  state: DayState;
  text: string;
  thread_id: string | null;
  today?: boolean;
}

const requestOf = (row: WorkRow): DayRequest => {
  const answered = typeof row.answer_id === "string";
  const thread = answered ? row.answer_thread : row.thread_id;
  return {
    agents: row.agents,
    at: Number(row.at),
    conversationId: row.conversation_id,
    id: row.id,
    kind: row.routine ? "routine" : "request",
    messageId: row.answer_id ?? row.id,
    state: row.state,
    title: row.name ?? shortTitle(row.text),
    ...(typeof thread === "string" ? { threadId: thread } : {}),
  };
};

// One more than what is shown is read, to know whether there is more.
const grouped = <Row, Item>(
  rows: Row[],
  toItem: (row: Row) => Item
): DayGroup<Item> => ({
  items: rows.slice(0, DAY_ROWS).map(toItem),
  ...(rows.length > DAY_ROWS ? { more: true as const } : {}),
});

// What they asked for that waits its turn or is being worked on. What happened
// last is its latest step, or its start.
const underway = async (
  c: PoolClient,
  reach: Reach
): Promise<DayGroup<DayRequest>> => {
  const { rows } = await c.query<WorkRow>(
    `SELECT m.id, m.conversation_id, m.thread_id, ${NAMED},
            array_agg(r.agent_id ORDER BY r.created_at, r.id) AS agents,
            CASE WHEN bool_or(r.status = 'running') THEN 'working' ELSE 'queued' END AS state,
            max(greatest(r.created_at, r.started_at, (r.work_stages->-1->>'at')::bigint)) AS at
       FROM ${WORK}
      WHERE r.status IN ('pending', 'running') AND ${mine("r")} AND ${SEEN}
      GROUP BY m.id
      ORDER BY at DESC, m.id LIMIT $7`,
    [...reachArgs(reach), DAY_ROWS + 1]
  );
  return grouped(rows, requestOf);
};

// What a routine of the channel left there for its readers, by its last answer: a
// run that failed and was tried again is what it came to. The routine itself is
// in a conversation they read, as its history asks (routine-history.ts).
const DELIVERED = `(r.requested_by <> $1 AND x.scope = 'channel' AND x.conversation_id = ANY($2) AND said.id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM agent_replies later WHERE later.request_id = m.id AND later.agent_id = r.agent_id
    AND later.answer_id IS NOT NULL AND later.finished_at > r.finished_at))`;

// What ended since $7, in two: today, from $8 on, and before. One that is still
// worked on by another agent is under way. An agent they may no longer see keeps
// nothing out of here: what it does shows in neither.
const ENDED = `WITH ended AS (
    SELECT m.id, m.conversation_id, m.thread_id, ${NAMED},
           array_agg(DISTINCT r.agent_id) AS agents,
           CASE WHEN bool_or(r.status IN ('failed', 'refused')) THEN 'failed'
                WHEN bool_or(r.status = 'done') THEN 'done' ELSE 'stopped' END AS state,
           (array_agg(said.id ORDER BY r.finished_at DESC, r.id) FILTER (WHERE said.id IS NOT NULL))[1] AS answer_id,
           (array_agg(said.thread_id ORDER BY r.finished_at DESC, r.id) FILTER (WHERE said.id IS NOT NULL))[1] AS answer_thread,
           max(r.finished_at) AS at
      FROM ${WORK}
      LEFT JOIN messages said ON said.id = r.answer_id AND said.conversation_id = r.conversation_id
        AND said.saved_answer IS NULL AND said.deleted_at IS NULL
     WHERE r.finished_at >= $7 AND ${SEEN}
       AND (${mine("r")} OR ${DELIVERED})
       AND NOT (m.author_kind = 'routine' AND ${quietRun("r")})
       AND NOT EXISTS (SELECT 1 FROM agent_replies o WHERE o.request_id = m.id AND o.agent_id = ANY($3) AND o.status IN ('pending', 'running') AND ${mine("o")})
     GROUP BY m.id
  ), placed AS (
    SELECT ended.*, ended.at >= $8 AS today,
           row_number() OVER (PARTITION BY ended.at >= $8 ORDER BY ended.at DESC, ended.id) AS nth FROM ended
  )
  SELECT * FROM placed WHERE nth <= $9 ORDER BY at DESC, id`;

const ended = async (
  c: PoolClient,
  reach: Reach,
  now: number
): Promise<Pick<DayWork, "earlier" | "today">> => {
  const { rows } = await c.query<WorkRow>(ENDED, [
    ...reachArgs(reach),
    midnight(now, -DAY_RECENT),
    midnight(now),
    DAY_ROWS + 1,
  ]);
  return {
    earlier: grouped(
      rows.filter((row) => row.today !== true),
      requestOf
    ),
    today: grouped(
      rows.filter((row) => row.today === true),
      requestOf
    ),
  };
};

interface CardRow {
  id: string;
  team_id: string;
  team_name: string;
  title: string;
}

// The cards they are on in the column a team started with for what is being
// done, whatever it is called by now, on the boards they see. The board keeps no
// time of a card's moves, so they come in its order and with none.
const cards = async (
  c: PoolClient,
  { person }: Reader
): Promise<DayGroup<DayCard>> => {
  const { rows: teams } = await c.query<{
    id: string;
    manager: boolean | null;
  }>(
    `SELECT t.id, tp.manager FROM teams t
       LEFT JOIN team_people tp ON tp.team_id = t.id AND tp.person_id = $1`,
    [person.id]
  );
  const seen = teams.filter(
    ({ manager }) => teamBoardRight(person.role, manager) !== undefined
  );
  const { rows } = await c.query<CardRow>(
    `SELECT k.id, k.title, t.id AS team_id, t.name AS team_name FROM team_cards k
       JOIN team_columns col ON col.id = k.column_id AND col.starting = 'doing'
       JOIN teams t ON t.id = k.team_id
      WHERE k.person_id = $1 AND k.team_id = ANY($2)
      ORDER BY t.name, t.id, k.position, k.id LIMIT $3`,
    [person.id, seen.map(({ id }) => id), DAY_ROWS + 1]
  );
  return grouped(rows, (row) => ({
    id: row.id,
    kind: "card" as const,
    team: { id: row.team_id, name: row.team_name },
    title: row.title,
  }));
};

// `failed` hears why a part is missing. The rest of the day still comes, from
// the same snapshot. A connection that is gone takes the whole read with it.
export const dayWork = async (
  pool: Pool,
  personId: string,
  now: number,
  failed: (part: DayPart, error: unknown) => void
): Promise<DayWork> =>
  await transaction(
    pool,
    async (c) => {
      const who = await reader(c, personId);
      const reach = await reachOf(c, who, now);
      const missing: DayPart[] = [];
      const part = async <T>(
        name: DayPart,
        read: () => Promise<T>,
        none: T
      ): Promise<T> => {
        await c.query("SAVEPOINT day_part");
        try {
          const found = await read();
          await c.query("RELEASE SAVEPOINT day_part");
          return found;
        } catch (error) {
          await c.query("ROLLBACK TO SAVEPOINT day_part");
          failed(name, error);
          missing.push(name);
          return none;
        }
      };
      const day: DayWork = {
        refreshInMs: midnight(now, 1) - now,
        underway: await part("asked", async () => await underway(c, reach), {
          items: [],
        }),
        cards: await part("cards", async () => await cards(c, who), {
          items: [],
        }),
        ...(await part("ended", async () => await ended(c, reach, now), {
          earlier: { items: [] },
          today: { items: [] },
        })),
      };
      return missing.length === 0 ? day : { ...day, missing };
    },
    READ
  );
