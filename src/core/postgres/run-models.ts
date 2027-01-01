// Which model a routine's run used (docs/postgres-routines.md, "A model of its
// own"), for whoever reads its request. It comes from what each call left when
// it was made (reply_receipts) and from the answer itself, never from what the
// routine or its agent is set to now.
import type { ReplyFailure } from "../../shared/agents";
import type { RunModels } from "../../shared/types";
import { isRecord } from "../ai/service";

// Decided here before anything went out: with no call recorded, none was made.
// Any other end without one says nothing of it, as does a run from before calls
// were recorded.
const BEFORE_A_CALL = [
  "not-configured",
  "provider-unavailable",
  "model-unavailable",
  "files-unsupported",
  "signed-out",
  "account-private",
  "spending-limit",
  "plan-limit",
  "program-missing",
  "account-managed",
  "approval-late",
  "files-removed",
] as const satisfies readonly ReplyFailure[];

const REASONS = BEFORE_A_CALL.map((reason) => `'${reason}'`).join(", ");

// SQL over the id of a routine's request. Null while it waits or is under way,
// and for a request no one was to answer. In the order they were first called,
// over every attempt: an alternative of the installation comes after the one
// that failed.
export const ranWith = (request: string): string => `(
  SELECT jsonb_build_object(
    'models', coalesce((
      SELECT jsonb_agg(one.model ORDER BY one.at) FROM (
        SELECT called.model, min(called.at) AS at FROM (
          SELECT c.model, t.created_at * 1000 + c.round AS at
            FROM agent_replies t JOIN reply_receipts c ON c.reply_id = t.id
           WHERE t.request_id = ${request}
          UNION ALL
          SELECT w.answer_model, t.created_at * 1000 + 999
            FROM agent_replies t JOIN messages w ON w.id = t.answer_id
           WHERE t.request_id = ${request} AND w.answer_model IS NOT NULL
        ) called GROUP BY called.model
      ) one
    ), '[]'::jsonb),
    'unknown', bool_or(ran.started_at IS NOT NULL AND (ran.reason IN (${REASONS})) IS NOT TRUE)
  )
  FROM agent_replies ran WHERE ran.request_id = ${request}
  HAVING bool_and(ran.status NOT IN ('pending', 'running')))`;

export function runModelsOf(raw: unknown): RunModels | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.models)) {
    return undefined;
  }
  const models = (raw.models as unknown[]).filter((m) => typeof m === "string");
  return models.length === 0 && raw.unknown === true
    ? { models, unknown: true }
    : { models };
}
