import { and, eq, sql } from "drizzle-orm";
import type { PoolClient } from "pg";

import type {
  AgentReplyView,
  ReplyStage,
  ReplyStep,
} from "../../shared/agents";
import { drizzleOn } from "./drizzle";
import { agentReplies } from "./schema";

// A round can ask for several things at once. There is one clock for the
// round. In particular we do not assign the same time to every call in it.
export async function recordStage(
  c: PoolClient,
  id: string,
  steps: ReplyStep[]
): Promise<boolean> {
  const stage: ReplyStage = {
    at: Date.now(),
    kinds: [...new Set(steps.map((s) => s.kind))],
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

// Rebuild the public fields explicitly. No extra property of a stored entry
// (including the name of a service) may enter a reply snapshot.
export function stagesOf(value: unknown): ReplyStage[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const rounds = value.flatMap((item: unknown) => {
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
    return safe.length ? [{ at, kinds: safe }] : [];
  });
  // Consecutive rounds of the same kind are one continuous stage, as
  // they are on a live page that receives no new step for a repeat.
  return rounds.filter(
    (round, i) => round.kinds.join(",") !== rounds[i - 1]?.kinds.join(",")
  );
}

// Only visible participants count. A finished short answer never grows a
// card as it ages. For live work the client clock crosses showAt without
// needing another event from the provider.
export function followWork(
  replies: AgentReplyView[],
  history: ReadonlyMap<string, ReplyStage[]>
): void {
  const groups = new Map<string, AgentReplyView[]>();
  for (const reply of replies) {
    if (history.has(reply.id) && reply.picked !== "choosing") {
      const group = groups.get(reply.requestId) ?? [];
      group.push(reply);
      groups.set(reply.requestId, group);
    }
  }
  for (const group of groups.values()) {
    const start = Math.min(...group.map((r) => r.createdAt));
    const many = new Set(group.map((r) => r.agentId)).size > 1;
    const staged = group.some(
      (r) => new Set(history.get(r.id)?.flatMap((s) => s.kinds)).size > 1
    );
    const delay = staged ? 60_000 : 120_000;
    const showAt = many ? start : start + delay;
    if (
      group.every((r) => r.finishedAt !== undefined && r.finishedAt < showAt)
    ) {
      continue;
    }
    for (const reply of group) {
      reply.work = { showAt, stages: history.get(reply.id) ?? [] };
    }
  }
}
