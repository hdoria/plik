import type { PoolClient } from "pg";

import type { ReplyStatus } from "../../shared/agents";
import type { Asked } from "./agent-access";
import { quietRun } from "./routine-quiet";

const RESULTS: Record<ReplyStatus, string> = {
  cancelled: "was cancelled",
  done: "published a response",
  failed: "failed",
  pending: "was still queued",
  refused: "was refused",
  running: "was still running",
};

export async function previousRun(
  c: PoolClient,
  { agent, conversation, routine, seq }: Asked
): Promise<string> {
  const query = {
    query_timeout: 5000,
    text: `SELECT m.at, r.status, coalesce(r.reason = 'interrupted', false) AS interrupted, ${quietRun("r")} AS quiet
       FROM messages m
       JOIN agent_replies r ON r.request_id = m.id AND r.parent_reply_id IS NULL
         AND r.conversation_id = m.conversation_id AND r.agent_id = $3
      WHERE m.author_kind = 'routine' AND (m.author_id, m.conversation_id) = ($1, $2)
        AND m.seq < $4
      ORDER BY m.at DESC, m.seq DESC LIMIT 1`,
    values: [routine?.id, conversation.id, agent.id, seq],
  };
  const {
    rows: [run],
  } = await c.query<{
    at: string;
    interrupted: boolean;
    quiet: boolean;
    status: ReplyStatus;
  }>(query);
  if (!run) {
    return "This is the first run of this routine in this conversation for this agent.";
  }
  const at = new Date(Number(run.at)).toISOString();
  const result = run.interrupted
    ? "was interrupted"
    : run.quiet
      ? "finished without posting (nothing new)"
      : RESULTS[run.status];
  return `Previous run requested at ${at}: ${result}.`;
}
