import type { Pool, PoolClient } from "pg";

import { refuseAgent } from "../../shared/agents";
import type { AgentLimits, ReplyStatus } from "../../shared/agents";
import { cut } from "../../shared/cut";
import { L } from "../../shared/lang";
import type { ReplyTurn } from "../ai/service";
import { stillAsked } from "./agent-access";
import { refuseWhilePaused } from "./agent-pause";
import type { Picked } from "./channel-routing";
import { BY_ROUTINE } from "./routine-runs";

export const MAX_DIRECTIONS = 3;

interface Target {
  agent_id: string;
  by_routine: boolean;
  conversation_id: string;
  id: string;
  parent_reply_id: string | null;
  picked: Picked | null;
  request_id: string;
  requested_by: string;
  status: ReplyStatus;
  thread_id: string | null;
}

export function steerable(row: Target): boolean {
  return (
    (row.status === "pending" || row.status === "running") &&
    row.picked === null &&
    row.parent_reply_id === null &&
    !row.by_routine
  );
}

// The chat write holds the conversation lock. A direction and an answer
// both take the reply lock under it, so one of them sees the other's commit.
export async function steerThread(
  c: PoolClient,
  personId: string,
  conversationId: string,
  replyId: string
): Promise<string | null> {
  const {
    rows: [row],
  } = await c.query<Target>(
    `SELECT id, agent_id, request_id, requested_by, conversation_id, thread_id, status,
      picked, parent_reply_id, ${BY_ROUTINE} AS by_routine
      FROM agent_replies WHERE id = $1 AND requested_by = $2 AND conversation_id = $3 FOR UPDATE`,
    [replyId, personId, conversationId]
  );
  if (!row || !steerable(row) || !(await stillAsked(c, row, "attempt"))) {
    return refuseAgent("not-found");
  }
  await refuseWhilePaused(c);
  const { rows } = await c.query(
    "SELECT 1 FROM messages WHERE steer_reply_id = $1 LIMIT $2",
    [replyId, MAX_DIRECTIONS]
  );
  if (rows.length >= MAX_DIRECTIONS) {
    return refuseAgent("limit");
  }
  return row.thread_id;
}

export interface Direction {
  id: string;
  text: string;
}

interface DirectionsRead {
  directions?: Direction[];
  redirected?: boolean;
}

async function readDirections(
  c: PoolClient | Pool,
  row: Target
): Promise<Direction[]> {
  if (!steerable(row)) {
    return [];
  }
  const { rows } = await c.query<Direction>(
    `SELECT id, text FROM messages
       WHERE steer_reply_id = $1 AND conversation_id = $2 AND author_id = $3
         AND author_kind = 'person' AND deleted_at IS NULL
       ORDER BY seq LIMIT $4`,
    [row.id, row.conversation_id, row.requested_by, MAX_DIRECTIONS]
  );
  return rows;
}

// Once given to the provider, a direction is a source for later rounds and
// publication. An addition supersedes the round. An edit or removal revokes it.
function directionsStand(state: DirectionsRead, current: Direction[]): boolean {
  return (state.directions ?? []).every(
    (old, i) => old.id === current[i]?.id && old.text === current[i]?.text
  );
}

export async function directionsCurrent(
  c: PoolClient | Pool,
  row: Target,
  state: DirectionsRead
): Promise<boolean> {
  const current = await readDirections(c, row);
  if (!directionsStand(state, current)) {
    return false;
  }
  state.redirected = current.length !== (state.directions?.length ?? 0);
  return !state.redirected;
}

export async function directions(
  c: PoolClient,
  row: Target,
  state: DirectionsRead
): Promise<Direction[] | null> {
  const current = await readDirections(c, row);
  if (!directionsStand(state, current)) {
    return null;
  }
  state.directions = current;
  state.redirected = false;
  return current;
}

function recent(input: ReplyTurn[], room: number, count: number): ReplyTurn[] {
  const last = input.at(-1);
  if (!last || room <= 0 || count <= 0) {
    return [];
  }
  if (last.text.length > room) {
    return [{ ...last, text: cut(last.text, room).text }];
  }
  let first = input.length - 1;
  let remaining = room - last.text.length;
  while (first > 0 && input.length - first < count) {
    const size = input[first - 1]?.text.length ?? 0;
    if (size > remaining) {
      break;
    }
    remaining -= size;
    first -= 1;
  }
  return input.slice(first);
}

export function directedInput(
  original: ReplyTurn[],
  current: Direction[],
  limits: AgentLimits
): { input: ReplyTurn[]; steerRule: string } {
  if (current.length === 0) {
    return { input: original, steerRule: "" };
  }
  // Reserve room for directions before fitting the original request and history.
  const additions = recent(
    current.map(({ text }): ReplyTurn => ({ role: "user", text })),
    limits.context,
    limits.contextMessages
  );
  const room =
    limits.context -
    additions.reduce((size, turn) => size + turn.text.length, 0);
  return {
    input: [
      ...recent(original, room, limits.contextMessages - additions.length),
      ...additions,
    ],
    steerRule:
      additions.length === 0 ? "" : `\n${L("core.replyDirections.useLatest")}`,
  };
}
