import { eq } from "drizzle-orm";
import type { PoolClient } from "pg";

import { drizzleOn } from "./drizzle";
import { routineGithubHooks } from "./schema";

const MINUTE = 60_000;
export const GITHUB_HISTORY_MS = 7 * 24 * 60 * MINUTE;
const MAX_PER_MINUTE = 20;
const MAX_DELIVERIES = 4000;

export interface GithubHookRequest {
  id: string;
  delivery: string;
  event: string;
  signature: string | undefined;
  body: Buffer;
}

export interface GithubRoutineDelivery {
  routineId: string;
  conversationId: string;
  owner: string;
  generation: string;
  revision: number;
  delivery: string;
  digest: string;
  context?: string;
}

export type GithubHookOutcome =
  | "accepted"
  | "duplicate"
  | "gone"
  | "ignored"
  | "limited"
  | "unavailable";
// Called only with the routine row already locked by the chat transaction.
export async function receiveGithubDelivery(
  c: PoolClient,
  delivery: GithubRoutineDelivery,
  conversation: string,
  now: number,
  allowed: boolean
): Promise<{ outcome: GithubHookOutcome; fresh?: true }> {
  const [hook] = await drizzleOn(c)
    .select({ id: routineGithubHooks.id })
    .from(routineGithubHooks)
    .where(eq(routineGithubHooks.routineId, delivery.routineId))
    .for("share");
  if (hook?.id !== delivery.generation) {
    return { outcome: "gone" };
  }
  const prior = await c.query(
    "SELECT 1 FROM routine_github_deliveries WHERE routine_id = $1 AND (delivery_id = $2 OR digest = $3) LIMIT 1",
    [delivery.routineId, delivery.delivery, delivery.digest]
  );
  if ((prior.rowCount ?? 0) > 0) {
    return { outcome: "duplicate" };
  }
  const status =
    allowed && delivery.context !== undefined ? "accepted" : "ignored";
  // Ordinary GitHub issue activity has its own storage budget. It cannot
  // spend the allowance reserved for deliveries that start a routine.
  const { rows: limits } = await c.query<{ recent: boolean; full: boolean }>(
    `SELECT count(*) FILTER (WHERE d.at >= $2) >= $3 AS recent,
            count(*) FILTER (WHERE d.at >= $5 OR EXISTS (
              SELECT 1 FROM agent_replies r WHERE r.request_id = d.request_id AND r.status IN ('pending','running')
            )) >= $4 AS full
     FROM routine_github_deliveries d WHERE d.routine_id = $1 AND d.status = $6`,
    [
      delivery.routineId,
      now - MINUTE,
      MAX_PER_MINUTE,
      MAX_DELIVERIES,
      now - GITHUB_HISTORY_MS,
      status,
    ]
  );
  const [limit] = limits;
  if (limit?.recent === true || limit?.full === true) {
    return { outcome: delivery.context === undefined ? "ignored" : "limited" };
  }
  await c.query(
    `INSERT INTO routine_github_deliveries (routine_id, delivery_id, digest, conversation_id, generation, at, status, event)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      delivery.routineId,
      delivery.delivery,
      delivery.digest,
      conversation,
      delivery.generation,
      now,
      status,
      status === "accepted" ? delivery.context : null,
    ]
  );
  return { outcome: status, fresh: true };
}
