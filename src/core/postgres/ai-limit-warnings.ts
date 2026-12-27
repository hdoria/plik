// The month's limits on AI use that are near, for whoever runs the installation
// (docs/postgres-reports.md#monthly-limit): read "For you" and before a notice
// leaves, and dismissed by each of them apart. The calls mark them, as they end
// (ai-limit.ts). One stands while its limit is the one that was told of: a new
// limit, none, or the month's turn leaves nothing to tell.
import type { Pool, PoolClient } from "pg";

import { isAiLimit, isLimitOf } from "../../shared/ai-limit";
import type { LimitWarning } from "../../shared/ai-limit";
import type { Inbox, InboxLimit } from "../../shared/types";
import { refuse, shareAdministration } from "./administration";
import { administrator } from "./ai-administration";
import { monthOf } from "./ai-limit";
import { transaction } from "./transaction";

interface Row {
  id: string | null;
  limit: number;
  name: string | null;
  near: boolean;
  of: LimitWarning["of"];
  used: number;
}

// Room of calls in progress isn't used yet.
const COUNTS = `l.tokens::float8 AS "limit", (m.tokens - m.going)::float8 AS used, 5 * (m.tokens - m.going) >= 4 * l.tokens AS near`;
const STANDS =
  "m.month = $1 AND l.tokens IN (m.near_of, m.short_of) AND NOT $2 = ANY (m.seen_by)";
// An agent set aside and someone who can't come in make no call.
const STANDING = `
  SELECT 'installation' AS "of", NULL AS id, NULL AS name, ${COUNTS}
    FROM ai_months m JOIN ai_limit l ON ${STANDS}
  UNION ALL
  SELECT 'agent', a.id, a.name, ${COUNTS}
    FROM ai_agent_months m JOIN ai_agent_limits l ON l.agent_id = m.agent_id AND ${STANDS}
    JOIN agents a ON a.id = m.agent_id AND a.archived_at IS NULL AND a.deleted_at IS NULL
  UNION ALL
  SELECT 'person', p.id, p.name, ${COUNTS}
    FROM ai_person_months m JOIN ai_person_limits l ON l.person_id = m.person_id AND ${STANDS}
    JOIN people p ON p.id = m.person_id AND p.active
  ORDER BY 3 NULLS FIRST, 2`;

// What this administrator hasn't dismissed. Whoever asks for it checked that
// they are one, in the same transaction.
export async function limitsNear(
  c: PoolClient,
  adminId: string,
  now: number
): Promise<InboxLimit[]> {
  const { rows } = await c.query<Row>(STANDING, [monthOf(now), adminId]);
  return rows.map(({ id, limit, name, near, of, used }) => ({
    limit,
    of,
    used,
    ...(id === null ? {} : { id }),
    ...(name === null ? {} : { name }),
    ...(near ? {} : { short: true as const }),
  }));
}

// What `inbox` answers of them: nothing at all to anyone else.
export async function limitsForYou(
  c: PoolClient,
  { admin, id }: { admin: boolean; id: string },
  now: number
): Promise<Pick<Inbox, "limits">> {
  const limits = admin ? await limitsNear(c, id, now) : [];
  return limits.length > 0 ? { limits } : {};
}

export const sameLimit = (a: LimitWarning, b: LimitWarning): boolean =>
  a.of === b.of && a.id === b.id && a.limit === b.limit;

// Dismissed by this administrator, on every device of theirs, and by nobody
// else. A page left open can't dismiss what it doesn't show: another limit is
// another warning. One already dismissed has the same answer as one that never
// was.
export async function dismissLimit(
  pool: Pool,
  actorId: string,
  { id, limit, of }: { id?: unknown; limit: unknown; of: unknown },
  now: number
): Promise<boolean> {
  const own = isLimitOf(of) && typeof id === "string" ? of : undefined;
  if (
    !isAiLimit(limit) ||
    (own === undefined && (of !== "installation" || id !== undefined))
  ) {
    refuse("invalid");
  }
  const [months, limits] =
    own === undefined
      ? ["ai_months", "ai_limit"]
      : [`ai_${own}_months`, `ai_${own}_limits`];
  const its =
    own === undefined
      ? ""
      : `AND m.${own}_id = $4 AND l.${own}_id = m.${own}_id`;
  return await transaction(pool, async (c) => {
    await shareAdministration(c);
    await administrator(c, actorId);
    const { rowCount } = await c.query(
      `UPDATE ${months} m SET seen_by = array_append(m.seen_by, $2) FROM ${limits} l
        WHERE ${STANDS} AND l.tokens = $3 ${its}`,
      [monthOf(now), actorId, limit, ...(own === undefined ? [] : [id])]
    );
    return rowCount === 1;
  });
}

// Whoever has the warnings "For you".
export async function administratorIds(pool: Pool): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    "SELECT id FROM people WHERE active AND role IN ('owner', 'admin')"
  );
  return rows.map(({ id }) => id);
}
