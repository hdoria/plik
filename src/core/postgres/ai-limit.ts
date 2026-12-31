// The month's limits on what AI services may use here, in tokens: the
// installation's (0070), each agent's and each person's (0108,
// docs/postgres-reports.md). A call takes its room before it leaves, in every
// month it counts in or in none, and gives back what it didn't use, so calls at
// the same time can't pass a limit together. Without a limit the month is
// counted all the same. What a call leaves near its limit is told of once
// (0109, ai-limit-warnings.ts).
import { and, arrayContains, eq, sql as raw } from "drizzle-orm";
import type { Pool, PoolClient } from "pg";

import type {
  LimitOf,
  LimitWarning,
  MonthlyLimit,
} from "../../shared/ai-limit";
import { roomyLimit } from "../ai/service";
import type {
  AgentService,
  ReplyOutcome,
  ReplyRequest,
  ServiceFailure,
} from "../ai/service";
import type { Tx } from "./drizzle";
import {
  aiAgentLimits,
  aiAgentMonths,
  aiLimit,
  aiMonths,
  aiPersonLimits,
  aiPersonMonths,
} from "./schema";
import { transaction } from "./transaction";

// The month on this server's clock, as the usage page has it (usageWindow).
export function monthOf(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

// How much a call may use, known only once it is over. On the high side: a
// token is about four bytes of English and three of most other languages.
const BYTES_A_TOKEN = 3;
const PICTURE_TOKENS = 5000;
// By its size, for want of its pages: a scanned page weighs far more than one
// of words. A long PDF of words alone may use more than its room.
const PDF_TOKENS = 5000;
const PDF_BYTES_A_TOKEN = 20;

export function roomFor(request: ReplyRequest, asks = 1): number {
  const { input, instructions, reads = [], tools = [] } = request;
  const words = JSON.stringify([
    instructions,
    input.map((t) => t.text),
    reads,
    tools,
  ]);
  const files = input
    .flatMap((t) => t.files ?? [])
    .map((f) =>
      f.kind === "pdf"
        ? Math.max(PDF_TOKENS, Math.ceil(f.data.length / PDF_BYTES_A_TOKEN))
        : PICTURE_TOKENS
    );
  const once = files.reduce(
    (n, v) => n + v,
    Math.ceil(Buffer.byteLength(words) / BYTES_A_TOKEN) + roomyLimit(request)
  );
  return tools.length > 0 ? once * asks : once;
}

// The service turned the call away: without a count, nothing was used.
const UNUSED: ReadonlySet<ServiceFailure> = new Set([
  "account-managed",
  "plan-limit",
  "program-missing",
  "rate-limited",
  "rejected",
  "signed-out",
]);

// It broke halfway: what was counted until then isn't all that may be billed.
const BROKEN: ReadonlySet<ServiceFailure> = new Set([
  "account-private",
  "network",
  "timeout",
  "unavailable",
]);

// Without a count, whatever may have been billed keeps its room.
export function usedBy(outcome: ReplyOutcome, room: number): number {
  const { ok, tokens } = outcome;
  if (ok) {
    return tokens ?? room;
  }
  if (outcome.unsent === true || outcome.unbilled === true) {
    return 0;
  }
  if (BROKEN.has(outcome.reason)) {
    return Math.max(tokens ?? 0, room);
  }
  return tokens ?? (UNUSED.has(outcome.reason) ? 0 : room);
}

// Whom a call counts for, besides the installation: the agent that answers, if
// any, and whoever set it going.
export type CountsFor = Partial<Record<LimitOf, string | undefined>>;

// The order the months are taken in, the installation's last. Always the same,
// so that two calls never wait for each other, and that one waiting for a person
// or an agent doesn't hold back everyone else's.
const ORDER = ["person", "agent"] as const satisfies readonly LimitOf[];

const NO_LIMIT = "9223372036854775807";

// A purge under way takes the person's rows: this waits for it, and then finds
// nobody.
const here = (of: LimitOf, id: "$1" | "$2"): string =>
  of === "agent"
    ? `SELECT id FROM agents WHERE id = ${id}`
    : `SELECT id FROM people WHERE id = ${id} AND purged_at IS NULL FOR SHARE`;

// One statement for each month: of two calls that arrive together, the second
// reads what the first took.
const MORE =
  "SET tokens = m.tokens + excluded.tokens, held = m.held + excluded.held, going = m.going + excluded.going";
const TAKE_ALL = `INSERT INTO ai_months AS m (month, tokens, held, going)
  SELECT $1, $2::bigint, $2::bigint, $2::bigint WHERE NOT EXISTS (SELECT 1 FROM ai_limit WHERE tokens < $2::bigint)
  ON CONFLICT (month) DO UPDATE ${MORE}
   WHERE m.tokens + excluded.tokens <= coalesce((SELECT tokens FROM ai_limit), ${NO_LIMIT})`;
const takeOwn = (of: LimitOf): string =>
  `INSERT INTO ai_${of}_months AS m (month, ${of}_id, tokens, held, going)
  SELECT $1, h.id, $3::bigint, $3::bigint, $3::bigint FROM (${here(of, "$2")}) h
   WHERE NOT EXISTS (SELECT 1 FROM ai_${of}_limits l WHERE l.${of}_id = h.id AND l.tokens < $3::bigint)
  ON CONFLICT (${of}_id, month) DO UPDATE ${MORE}
   WHERE m.tokens + excluded.tokens <= coalesce((SELECT l.tokens FROM ai_${of}_limits l WHERE l.${of}_id = m.${of}_id), ${NO_LIMIT})`;

interface Call {
  counts: CountsFor;
  month: string;
}

async function took(
  c: PoolClient,
  sql: string,
  values: unknown[]
): Promise<boolean> {
  const { rowCount } = await c.query(sql, values);
  return rowCount === 1;
}

// All of the room is held until the call ends, and what no count vouches for
// stays held. Says whose month had no room, or that whoever it counts for is
// gone: then nothing was taken in any.
async function take(
  pool: Pool,
  { counts, month }: Call,
  room: number
): Promise<LimitOf | "installation" | "gone" | undefined> {
  // What it says takes back all of it (transaction.ts).
  return await transaction(pool, async (c) => {
    for (const of of ORDER) {
      const id = counts[of];
      if (id !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- in that order, on one connection
        const fits = await took(c, takeOwn(of), [month, id, room]);
        if (!fits) {
          // oxlint-disable-next-line no-await-in-loop -- the last one asked
          return (await took(c, here(of, "$1"), [id])) ? of : "gone";
        }
      }
    }
    return (await took(c, TAKE_ALL, [month, room]))
      ? undefined
      : "installation";
  });
}

// Of whose month a warning is, and what it is told of: at 80% of the limit, or
// of a call that didn't fit before that. Room of calls in progress may still
// come back, so it says nothing here. Told once for each limit: another one, or
// none, has nobody told of it. Zero stops every call because someone wanted it.
const LEFT = "m.tokens - m.going";
const AT_80 = {
  mark: "near_of",
  when: `5 * (${LEFT}) >= 4 * l.tokens`,
} as const;
const warn = (
  whose: LimitWarning["of"],
  { mark, when }: { mark: "near_of" | "short_of"; when: string }
): string => {
  const [months, limits, its] =
    whose === "installation"
      ? ["ai_months", "ai_limit", ""]
      : [
          `ai_${whose}_months`,
          `ai_${whose}_limits`,
          `AND m.${whose}_id = $2 AND l.${whose}_id = m.${whose}_id`,
        ];
  return `UPDATE ${months} m SET ${mark} = l.tokens, seen_by = '{}' FROM ${limits} l
   WHERE m.month = $1 ${its} AND l.tokens > 0 AND m.near_of IS DISTINCT FROM l.tokens AND ${when}
  RETURNING l.tokens::float8 AS "limit"`;
};

async function warned(
  c: PoolClient,
  sql: string,
  { of, values }: { of: LimitWarning["of"]; values: [string, ...unknown[]] }
): Promise<LimitWarning[]> {
  const { rows } = await c.query<{ limit: number }>(sql, values);
  const [, id] = values;
  return rows.map(({ limit }) => ({
    limit,
    of,
    ...(of === "installation" ? {} : { id: String(id) }),
  }));
}

// What the call didn't use is free again, in every month it counted in. Says
// which of them it left near its limit, if nobody was told yet: the row is held
// until the end, so of two calls only one says it.
async function settle(
  pool: Pool,
  { counts, month }: Call,
  { held, room, tokens }: { held: number; room: number; tokens: number }
): Promise<LimitWarning[]> {
  // A server that starts while another ends its calls counts none in progress.
  const less =
    "SET tokens = tokens - $2, held = held - $3, going = greatest(0, going - $4) WHERE month = $1";
  const back = [month, tokens, held, room];
  return await transaction(pool, async (c) => {
    const near: LimitWarning[] = [];
    for (const of of ORDER) {
      const id = counts[of];
      if (id !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- in the order they were taken
        await c.query(`UPDATE ai_${of}_months ${less} AND ${of}_id = $5`, [
          ...back,
          id,
        ]);
        near.push(
          // oxlint-disable-next-line no-await-in-loop -- the same
          ...(await warned(c, warn(of, AT_80), {
            of,
            values: [month, id],
          }))
        );
      }
    }
    await c.query(`UPDATE ai_months ${less}`, back);
    near.push(
      ...(await warned(c, warn("installation", AT_80), {
        of: "installation",
        values: [month],
      }))
    );
    return near;
  });
}

const short = (room: "$2" | "$3"): { mark: "short_of"; when: string } => ({
  mark: "short_of",
  when: `m.short_of IS DISTINCT FROM l.tokens AND ${LEFT} + ${room}::bigint > l.tokens`,
});

// A call had no room under this limit. At 80% already, which a new limit may be
// before any call ends, that is what is told, or it would be told twice. Before
// that, it is told of a call that wouldn't have fit alone either. The month may
// have no row yet: a limit smaller than one call.
async function refused(
  pool: Pool,
  { counts, month }: Call,
  { of, room }: { of: LimitWarning["of"]; room: number }
): Promise<LimitWarning[]> {
  return await transaction(pool, async (c) => {
    if (of === "installation") {
      await c.query(
        "INSERT INTO ai_months (month, tokens) SELECT $1, 0 FROM ai_limit WHERE tokens > 0 AND tokens < $2 ON CONFLICT DO NOTHING",
        [month, room]
      );
      const near = await warned(c, warn(of, AT_80), { of, values: [month] });
      return near.length > 0
        ? near
        : await warned(c, warn(of, short("$2")), {
            of,
            values: [month, room],
          });
    }
    const id = counts[of];
    await c.query(
      `INSERT INTO ai_${of}_months (month, ${of}_id, tokens) SELECT $1, h.id, 0 FROM (${here(of, "$2")}) h
        JOIN ai_${of}_limits l ON l.${of}_id = h.id WHERE l.tokens > 0 AND l.tokens < $3 ON CONFLICT DO NOTHING`,
      [month, id, room]
    );
    const near = await warned(c, warn(of, AT_80), { of, values: [month, id] });
    return near.length > 0
      ? near
      : await warned(c, warn(of, short("$3")), {
          of,
          values: [month, id, room],
        });
  });
}

// No call is in progress as the server starts: what those of before left held
// was used, as far as anyone can tell.
export async function nothingGoing(pool: Pool): Promise<void> {
  for (const months of ["ai_person_months", "ai_agent_months", "ai_months"]) {
    // oxlint-disable-next-line no-await-in-loop -- three tables, once
    await pool.query(`UPDATE ${months} SET going = 0 WHERE going > 0`);
  }
}

// Taking the room is a wait, outside the locks the call was made under: what
// allowed it may be over by now. A subscription asks by itself, right before
// its program starts (plan-service.ts).
async function mayGo(
  service: AgentService,
  request: ReplyRequest,
  signal: AbortSignal,
  chosen: () => Promise<boolean>
): Promise<boolean> {
  const stands =
    service.account !== undefined ||
    ((await request.still?.()) === true && (await chosen()));
  return stands && !signal.aborted;
}

// The same service, within the month's limits. `failed` hears of a count that
// could not be kept: before a call, nothing is sent; after it, the call goes on
// counting for all the room it took. `chosen`: whether this is still the
// service that would answer; a subscription is not asked. `counts`: whose limits
// its calls meet, besides the installation's. `near` hears of each limit that is
// to be told of.
export function limited(
  service: AgentService,
  pool: Pool,
  failed?: (error: unknown) => void,
  chosen = async (): Promise<boolean> => await Promise.resolve(true),
  counts: CountsFor = {},
  near?: (warnings: LimitWarning[]) => void
): AgentService {
  // Whoever asked gets their answer all the same.
  const tell = async (warnings: Promise<LimitWarning[]>): Promise<void> => {
    try {
      const all = await warnings;
      if (all.length > 0) {
        near?.(all);
      }
    } catch (error) {
      failed?.(error);
    }
  };
  return {
    ...service,
    reply: async (request, signal) => {
      if (signal.aborted) {
        return { ok: false, reason: "timeout", unsent: true };
      }
      const call = { counts, month: monthOf(Date.now()) };
      const room = roomFor(request, service.asks);
      try {
        const full = await take(pool, call, room);
        if (full === "gone") {
          return { ok: false, reason: "unavailable", unsent: true };
        }
        if (full !== undefined) {
          await tell(refused(pool, call, { of: full, room }));
          return {
            ok: false,
            reason: "spending-limit",
            unsent: true,
            ...(full === "installation" ? {} : { limitOf: full }),
          };
        }
      } catch (error) {
        failed?.(error);
        return { ok: false, reason: "unavailable", unsent: true };
      }
      const outcome: ReplyOutcome = (await mayGo(
        service,
        request,
        signal,
        chosen
      ))
        ? await service.reply(request, signal)
        : {
            ok: false,
            reason: signal.aborted ? "timeout" : "unavailable",
            unsent: true,
          };
      const spent = usedBy(outcome, room);
      const held = Math.max(0, spent - (outcome.tokens ?? 0));
      await tell(
        settle(pool, call, { held: room - held, room, tokens: room - spent })
      );
      return outcome;
    },
  };
}

// The limit and what counts toward it this month.
export async function monthlyLimit(db: Tx, now: number): Promise<MonthlyLimit> {
  const [limit] = await db.select({ tokens: aiLimit.tokens }).from(aiLimit);
  const [month] = await db
    .select({ held: aiMonths.held, tokens: aiMonths.tokens })
    .from(aiMonths)
    .where(eq(aiMonths.month, monthOf(now)));
  return {
    held: month?.held ?? 0,
    limit: limit?.tokens ?? null,
    used: month?.tokens ?? 0,
  };
}

const OWN = {
  agent: { limits: aiAgentLimits, months: aiAgentMonths },
  person: { limits: aiPersonLimits, months: aiPersonMonths },
} satisfies Record<LimitOf, unknown>;

// The same for one agent or one person.
export async function monthlyLimitOf(
  db: Tx,
  { id, of }: { id: string; of: LimitOf },
  now: number
): Promise<MonthlyLimit> {
  const { limits, months } = OWN[of];
  const [limit] = await db
    .select({ tokens: limits.tokens })
    .from(limits)
    .where(eq(limits.id, id));
  const [month] = await db
    .select({ held: months.held, tokens: months.tokens })
    .from(months)
    .where(and(eq(months.id, id), eq(months.month, monthOf(now))));
  return {
    held: month?.held ?? 0,
    limit: limit?.tokens ?? null,
    used: month?.tokens ?? 0,
  };
}

export async function putLimitOf(
  db: Tx,
  { id, of }: { id: string; of: LimitOf },
  tokens: number | null
): Promise<number | null> {
  const { limits } = OWN[of];
  const [was] = await db
    .select({ tokens: limits.tokens })
    .from(limits)
    .where(eq(limits.id, id));
  await (tokens === null
    ? db.delete(limits).where(eq(limits.id, id))
    : db
        .insert(limits)
        .values({ id, tokens })
        .onConflictDoUpdate({ set: { tokens }, target: limits.id }));
  return was?.tokens ?? null;
}

// Whoever is purged leaves no limit and no count of their own, and no month says
// that they dismissed a warning. The installation's keeps what they used.
export async function forgetLimitOf(db: Tx, personId: string): Promise<void> {
  await db.delete(aiPersonLimits).where(eq(aiPersonLimits.id, personId));
  await db.delete(aiPersonMonths).where(eq(aiPersonMonths.id, personId));
  for (const months of [aiPersonMonths, aiAgentMonths, aiMonths]) {
    // oxlint-disable-next-line no-await-in-loop -- in the order a call takes them
    await db
      .update(months)
      .set({ seenBy: raw`array_remove(${months.seenBy}, ${personId})` })
      .where(arrayContains(months.seenBy, [personId]));
  }
}

// Null: no limit. Returns the one there was.
export async function putLimit(
  db: Tx,
  tokens: number | null
): Promise<number | null> {
  const [was] = await db.select({ tokens: aiLimit.tokens }).from(aiLimit);
  await (tokens === null
    ? db.delete(aiLimit)
    : db
        .insert(aiLimit)
        .values({ tokens })
        .onConflictDoUpdate({ set: { tokens }, target: aiLimit.singleton }));
  return was?.tokens ?? null;
}
