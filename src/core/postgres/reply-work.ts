import { and, eq, sql } from "drizzle-orm";
import type { PoolClient } from "pg";

import type {
  AgentReplyView,
  ReplyStage,
  ReplyStep,
} from "../../shared/agents";
import { drizzleOn } from "./drizzle";
import { agentReplies } from "./schema";

// What a round came to, as far as the server could tell: everything it asked
// for came whole, some of it, or none.
export type Went = "done" | "failed" | "partly";
// A round as `work_stages` keeps it. "open" until what it found goes to the
// model, or for good when the reply ends before that. The ones kept before
// #1616 don't say.
export interface Kept extends ReplyStage {
  went?: Went | "open";
}

// A round can ask for several things at once. There is one clock for the
// round. In particular we do not assign the same time to every call in it.
export async function recordStage(
  c: PoolClient,
  id: string,
  steps: ReplyStep[]
): Promise<boolean> {
  const stage: Kept = {
    at: Date.now(),
    kinds: [...new Set(steps.map((s) => s.kind))],
    went: "open",
  };
  const rows = await drizzleOn(c)
    .update(agentReplies)
    .set({
      workStages: sql`coalesce(${agentReplies.workStages}, '[]'::jsonb) || ${JSON.stringify(stage)}::jsonb`,
    })
    .where(and(eq(agentReplies.id, id), eq(agentReplies.status, "running")))
    .returning({ id: agentReplies.id });
  return rows.length === 1;
}

// Written with the read that hands the round's results to the model. Only on
// the round still open: one that had no step to show opened none.
export async function endRound(
  c: PoolClient,
  id: string,
  went: Went
): Promise<void> {
  await drizzleOn(c)
    .update(agentReplies)
    .set({
      workStages: sql`jsonb_set(${agentReplies.workStages}, '{-1,went}', ${JSON.stringify(went)}::jsonb)`,
    })
    .where(
      and(
        eq(agentReplies.id, id),
        eq(agentReplies.status, "running"),
        sql`${agentReplies.workStages} -> -1 ->> 'went' = 'open'`
      )
    );
}

const kinds = new Set<string>([
  "computer",
  "documents",
  "file",
  "memories",
  "search",
  "service",
  "skills",
  "threads",
  "web",
  "wiki",
]);
function category(value: unknown): value is ReplyStep["kind"] {
  return typeof value === "string" && kinds.has(value);
}

const WENT = new Set<unknown>(["done", "failed", "open", "partly"]);
const isWent = (value: unknown): value is Went | "open" => WENT.has(value);

// Rebuild the public fields explicitly. No extra property of a stored entry
// (including the name of a service) may leave the server.
export function roundsOf(value: unknown): Kept[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item: unknown): Kept[] => {
    if (
      item === null ||
      typeof item !== "object" ||
      !("at" in item && "kinds" in item)
    ) {
      return [];
    }
    const { at, kinds: names } = item;
    if (
      typeof at !== "number" ||
      !Number.isSafeInteger(at) ||
      !Array.isArray(names)
    ) {
      return [];
    }
    const safe = names.filter(category);
    const went = "went" in item ? item.went : undefined;
    return safe.length
      ? [{ at, kinds: safe, ...(isWent(went) ? { went } : {}) }]
      : [];
  });
}

// What the card of whoever asked has of them: when each began, and its kinds.
export function stagesOf(value: unknown): ReplyStage[] {
  const rounds = roundsOf(value).map(({ at, kinds: names }) => ({
    at,
    kinds: names,
  }));
  // Consecutive rounds of the same kind are one continuous stage, as
  // they are on a live page that receives no new step for a repeat.
  return rounds.filter(
    (round, i) => round.kinds.join(",") !== rounds[i - 1]?.kinds.join(",")
  );
}

// Only requests that overlapped for the same agent belong together. Merge
// overlaps through a request that called several agents or spanned two jobs.
function parallelRequests(replies: AgentReplyView[]): Map<string, string> {
  const ordered = replies.toSorted(
    (a, b) =>
      a.createdAt - b.createdAt || a.requestId.localeCompare(b.requestId)
  );
  const related = new Map<string, Set<string>>();
  const open = new Map<string, AgentReplyView[]>();
  for (const reply of ordered) {
    const earlier = (open.get(reply.agentId) ?? []).filter(
      (r) => r.finishedAt === undefined || r.finishedAt > reply.createdAt
    );
    for (const other of earlier) {
      if (other.requestId === reply.requestId) {
        continue;
      }
      const group = related.get(reply.requestId);
      const previous =
        related.get(other.requestId) ?? new Set([other.requestId]);
      previous.add(reply.requestId);
      for (const id of group ?? []) {
        previous.add(id);
      }
      for (const id of previous) {
        related.set(id, previous);
      }
    }
    earlier.push(reply);
    open.set(reply.agentId, earlier);
  }
  const batchIds = new Map<Set<string>, string>();
  const result = new Map<string, string>();
  for (const { requestId } of ordered) {
    const group = related.get(requestId);
    if (group !== undefined) {
      const first = batchIds.get(group) ?? requestId;
      batchIds.set(group, first);
      result.set(requestId, first);
    }
  }
  return result;
}

// Only visible participants count. A finished short answer never grows a
// card as it ages. For live work the client clock crosses showAt without
// needing another event from the provider.
export function followWork(
  replies: AgentReplyView[],
  history: ReadonlyMap<string, ReplyStage[]>,
  titles: ReadonlyMap<string, string> = new Map()
): void {
  const groups = new Map<string, AgentReplyView[]>();
  for (const reply of replies) {
    if (history.has(reply.id) && reply.picked !== "choosing") {
      const group = groups.get(reply.requestId) ?? [];
      group.push(reply);
      groups.set(reply.requestId, group);
    }
  }
  const batches = parallelRequests(
    [...groups.values()]
      .flat()
      .filter((r) => titles.has(r.id) && r.picked === undefined)
  );
  for (const [requestId, group] of groups) {
    const start = Math.min(...group.map((r) => r.createdAt));
    const many = new Set(group.map((r) => r.agentId)).size > 1;
    const staged = group.some(
      (r) => new Set(history.get(r.id)?.flatMap((s) => s.kinds)).size > 1
    );
    const delay = staged ? 60_000 : 120_000;
    const batch = batches.get(requestId);
    const showAt = many || batch !== undefined ? start : start + delay;
    if (
      group.every((r) => r.finishedAt !== undefined && r.finishedAt < showAt)
    ) {
      continue;
    }
    for (const reply of group) {
      const requestText = titles.get(reply.id);
      reply.work = {
        showAt,
        stages: history.get(reply.id) ?? [],
        ...(requestText === undefined ? {} : { requestText }),
        ...(batch === undefined ? {} : { batch }),
      };
    }
  }
}
