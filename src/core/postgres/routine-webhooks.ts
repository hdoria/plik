import { createHash, randomBytes, randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

import { cut } from "../../shared/cut";
import { L } from "../../shared/lang";
import { isGitHubRepository } from "../../shared/routine-webhook";
import type {
  RoutineWebhookDelivery,
  RoutineWebhookView,
} from "../../shared/routine-webhook";
import { githubOk } from "../hook-checks";
import { isAdmin } from "../policy-people";
import { shareAdministration } from "./administration";
import { ownerIdIn, presentPerson } from "./agents";
import { conversationAt } from "./chat";
import { drizzleOn } from "./drizzle";
import type { Ended } from "./message-edits";
import { historyLimit } from "./opening";
import { Refusal } from "./refusal";
import { GITHUB_HISTORY_MS } from "./routine-webhook-deliveries";
import type {
  GithubHookRequest,
  GithubRoutineDelivery,
} from "./routine-webhook-deliveries";
import { canManageRoutine, lockRoutine, routinesFor } from "./routines";
import { routineGithubHooks, routines } from "./schema";
import type { Sealer } from "./sealing";
import { transaction } from "./transaction";

const MINUTE = 60_000;
const MAX_CLOCK_SKEW = 5 * MINUTE;
// Avoid exceeding the model's context even in a busy conversation. Store no
// sender, credentials, links, comments, or original payload.
const issueEvent = z.object({
  action: z.literal("opened"),
  issue: z.object({
    number: z.number().int().positive(),
    title: z.string(),
    body: z.string().nullable().optional(),
    created_at: z.iso.datetime(),
  }),
  repository: z.object({ full_name: z.string() }),
});
const invalid = (): Refusal =>
  new Refusal(L("shared.rpcShapes.invalidRequestField", { field: "webhook" }));
const gone = (): Refusal =>
  new Refusal(L("core.index.thatRoutineNoLongerExists"));

type Hook = typeof routineGithubHooks.$inferSelect;

function sealPlace(
  hook: Pick<Hook, "routineId" | "id" | "repository">
): string[] {
  return [hook.routineId, hook.id, hook.repository];
}

function readEvent(
  request: GithubHookRequest,
  repository: string,
  now: number
): string | undefined {
  if (request.event !== "issues") {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(request.body)
    );
  } catch {
    return undefined;
  }
  const result = issueEvent.safeParse(parsed);
  if (
    !result.success ||
    result.data.repository.full_name.toLowerCase() !== repository
  ) {
    return undefined;
  }
  const { issue } = result.data;
  // This signed timestamp also bounds replay once the delivery receipt expires.
  const createdAt = Date.parse(issue.created_at);
  if (
    !Number.isFinite(createdAt) ||
    createdAt < now - GITHUB_HISTORY_MS ||
    createdAt > now + MAX_CLOCK_SKEW
  ) {
    return undefined;
  }
  return JSON.stringify({
    repository,
    number: issue.number,
    title: cut(issue.title, 160).text,
    excerpt: cut(issue.body ?? "", 600).text,
  });
}

export class RoutineWebhooks {
  private readonly pool: Pool;
  private readonly sealer: Sealer;
  private readonly site: string;
  private readonly ended: ((replies: Ended[]) => void) | undefined;

  // `ended`: hears of the runs that a change or a removal ended, once it committed.
  constructor(
    pool: Pool,
    sealer: Sealer,
    site: string,
    ended?: (replies: Ended[]) => void
  ) {
    this.pool = pool;
    this.sealer = sealer;
    this.site = site;
    this.ended = ended;
  }

  async view(personId: string, id: string): Promise<RoutineWebhookView> {
    return await transaction(
      this.pool,
      async (c) => {
        await c.query("SET LOCAL statement_timeout = '3s'");
        return await this.readView(c, personId, id);
      },
      "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
    );
  }

  private async readView(
    c: PoolClient,
    personId: string,
    id: string
  ): Promise<RoutineWebhookView> {
    const person = await presentPerson(c, personId);
    const visible = await routinesFor(c, personId);
    const routine = visible.find((row) => row.id === id);
    if (!person || !routine) {
      throw gone();
    }
    const conversation = await conversationAt(c, routine.conversationId);
    const ownerId = await ownerIdIn(c);
    if (!conversation) {
      throw gone();
    }
    const manageable =
      isAdmin(person) &&
      (await canManageRoutine(c, person, ownerId, conversation, routine));
    const [hook] = manageable
      ? await drizzleOn(c)
          .select()
          .from(routineGithubHooks)
          .where(eq(routineGithubHooks.routineId, id))
      : [];
    const since = Math.max(
      Date.now() - GITHUB_HISTORY_MS,
      person.id === ownerId ? 0 : await historyLimit(c),
      conversation.people?.find((reader) => reader.id === personId)?.since ?? 0
    );
    const { rows } = await c.query<
      Omit<RoutineWebhookDelivery, "at" | "execution"> & {
        at: string;
        execution: RoutineWebhookDelivery["execution"] | null;
      }
    >(
      `SELECT d.delivery_id AS id, d.at, d.status,
      (SELECT r.status FROM agent_replies r WHERE r.request_id = d.request_id
         AND r.parent_reply_id IS NULL ORDER BY r.created_at DESC, r.id LIMIT 1) AS execution
     FROM routine_github_deliveries d
     WHERE d.routine_id = $1 AND d.conversation_id = $2 AND d.at >= $3
     ORDER BY d.at DESC, d.delivery_id DESC LIMIT 30`,
      [id, routine.conversationId, since]
    );
    return {
      manageable,
      ...(hook ? { hook: this.publicHook(hook) } : {}),
      deliveries: rows.map((row) => ({
        id: row.id,
        at: Number(row.at),
        status: row.status,
        ...(row.execution === undefined || row.execution === null
          ? {}
          : { execution: row.execution }),
      })),
    };
  }

  private publicHook(
    hook: Pick<Hook, "id" | "repository">
  ): NonNullable<RoutineWebhookView["hook"]> {
    return {
      id: hook.id,
      repository: hook.repository,
      url: `${this.site}/routine-webhook/${hook.id}`,
    };
  }

  private async manage<T>(
    personId: string,
    id: string,
    expected: string | undefined,
    change: (c: PoolClient, revision: number) => Promise<T>
  ): Promise<T> {
    const { done, ended } = await transaction(this.pool, async (c) => {
      await c.query("SET LOCAL statement_timeout = '3s'");
      await shareAdministration(c);
      const person = await presentPerson(c, personId);
      if (!person || !isAdmin(person)) {
        throw gone();
      }
      const { row, conversation } = await lockRoutine(c, personId, id);
      if (
        !(await canManageRoutine(
          c,
          person,
          await ownerIdIn(c),
          conversation,
          row
        ))
      ) {
        throw gone();
      }
      const [hook] = await drizzleOn(c)
        .select()
        .from(routineGithubHooks)
        .where(eq(routineGithubHooks.routineId, id))
        .for("update");
      if (hook?.id !== expected) {
        throw invalid();
      }
      // Queued replies must show the revocation even when no AI can claim them.
      const revoked = hook
        ? await c.query<Ended>(
            `UPDATE agent_replies r SET status = 'refused', reason = 'revoked', finished_at = $3
             FROM routine_github_deliveries d
             WHERE d.routine_id = $1 AND d.generation = $2
               AND r.request_id = d.request_id AND r.status = 'pending'
             RETURNING r.id, r.requested_by AS "requestedBy", r.conversation_id AS "conversationId"`,
            [id, hook.id, Date.now()]
          )
        : undefined;
      return {
        done: await change(c, row.revision),
        ended: revoked?.rows ?? [],
      };
    });
    this.ended?.(ended);
    return done;
  }

  async configure(
    personId: string,
    id: string,
    repository: string,
    expected?: string
  ): Promise<{ view: RoutineWebhookView; secret: string }> {
    const repo = repository.trim().toLowerCase();
    if (!isGitHubRepository(repo)) {
      throw invalid();
    }
    const secret = randomBytes(32).toString("hex");
    const hook = { routineId: id, id: randomUUID(), repository: repo };
    return await this.manage(personId, id, expected, async (c, revision) => {
      const fields = {
        ...hook,
        revision,
        secret: this.sealer.seal(sealPlace(hook), secret),
      };
      await drizzleOn(c)
        .insert(routineGithubHooks)
        .values(fields)
        .onConflictDoUpdate({
          target: routineGithubHooks.routineId,
          set: fields,
        });
      return { view: await this.readView(c, personId, id), secret };
    });
  }

  async remove(
    personId: string,
    id: string,
    expected: string
  ): Promise<RoutineWebhookView> {
    return await this.manage(personId, id, expected, async (c) => {
      await drizzleOn(c)
        .delete(routineGithubHooks)
        .where(eq(routineGithubHooks.routineId, id));
      return await this.readView(c, personId, id);
    });
  }

  // Verify before reading the body as JSON or entering any conversation lock.
  // The transaction will recheck this exact generation and revision.
  async authenticate(
    request: GithubHookRequest
  ): Promise<GithubRoutineDelivery | undefined> {
    const [entry] = await transaction(
      this.pool,
      async (c) => {
        await c.query("SET LOCAL statement_timeout = '3s'");
        return await drizzleOn(c)
          .select({
            hook: routineGithubHooks,
            owner: routines.owner,
            conversationId: routines.conversationId,
          })
          .from(routineGithubHooks)
          .innerJoin(routines, eq(routines.id, routineGithubHooks.routineId))
          .where(eq(routineGithubHooks.id, request.id));
      },
      "BEGIN READ ONLY"
    );
    if (entry === undefined || entry.owner === null) {
      return undefined;
    }
    const { hook, owner } = entry;
    const secret = this.sealer.open(sealPlace(hook), hook.secret);
    if (
      secret === undefined ||
      !githubOk(secret, request.body, request.signature)
    ) {
      return undefined;
    }
    const context = readEvent(request, hook.repository, Date.now());
    return {
      routineId: hook.routineId,
      conversationId: entry.conversationId,
      owner,
      revision: hook.revision,
      generation: hook.id,
      delivery: request.delivery,
      digest: createHash("sha256").update(request.body).digest("hex"),
      ...(context === undefined ? {} : { context }),
    };
  }
}

export async function pruneGithubDeliveries(
  pool: Pool,
  now: number
): Promise<void> {
  await transaction(pool, async (c) => {
    await c.query("SET LOCAL statement_timeout = '3s'");
    await c.query(
      `DELETE FROM routine_github_deliveries d WHERE at < $1
       AND NOT EXISTS (
         SELECT 1 FROM agent_replies r LEFT JOIN tool_approvals p ON p.reply_id = r.id
         WHERE r.request_id = d.request_id AND (
           r.status IN ('pending', 'running') OR p.status = 'running'
           OR (p.status = 'pending' AND p.expires_at > $2)
         )
       )`,
      [now - GITHUB_HISTORY_MS - MAX_CLOCK_SKEW, now]
    );
  });
}
