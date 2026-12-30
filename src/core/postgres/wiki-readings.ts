// One reader per installation. The chat holds the same conversation lock while
// adding work or withdrawing permission. No connection waits on the provider.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Pool, PoolClient } from "pg";

import type { WikiChange } from "../../shared/types";
import { askOnce } from "../ai/call-time";
import type { AgentService, ReplyOutcome } from "../ai/service";
import { NAME_BYTES, NAME_CHARACTERS } from "../clip";
import { isAdmin } from "../policy-people";
import { shareAdministration } from "./administration";
import { presentPerson } from "./agents";
import type { AiServices } from "./ai-services";
import { measured } from "./ai-usage";
import { drizzleOn } from "./drizzle";
import { historyLimit } from "./opening";
import {
  conversations,
  wikiCaptures as grants,
  wikiReadings as queue,
} from "./schema";
import { still, transaction } from "./transaction";
import { everyoneReads } from "./wiki-audience";
import { proposeWikiChange } from "./wiki-changes";
import {
  due,
  FULL,
  proposedText,
  QUIET_MS,
  readingRequest,
} from "./wiki-reading-rules";
import { cleanBody, clip, pageKey, WIKI_LIMITS } from "./wiki-rules";
import { wikiPages } from "./wiki-schema";
import { lockWiki, wikiInstructionsFor } from "./wiki-sources";

interface Line {
  at: string;
  id: string;
  text: string;
}

interface Reading {
  actor: string;
  channel: string;
  instructions: string;
  lines: Line[];
  page: { title: string; hash: string } | undefined;
  title: string;
}

// For a new batch, and again with its own id before dispatch and completion.
// Deleted messages and unsuccessful agent answers cannot enter the excerpt.
async function material(
  c: PoolClient,
  channel: string,
  batch: string | null
): Promise<Reading | undefined> {
  const db = drizzleOn(c);
  const [grant] = await db
    .select()
    .from(grants)
    .where(eq(grants.conversationId, channel));
  if (grant === undefined) {
    return undefined;
  }
  const actor = await presentPerson(c, grant.authorizedBy);
  const [target] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, channel));
  if (actor === undefined || !isAdmin(actor) || target === undefined) {
    return undefined;
  }
  const { rows: lines } = await c.query<Line>(
    `SELECT m.id, m.at, m.text FROM wiki_readings q
       JOIN messages m ON m.id=q.message_id AND m.conversation_id=q.conversation_id
      WHERE q.conversation_id=$1 AND q.batch IS NOT DISTINCT FROM $2::text
        AND m.deleted_at IS NULL AND btrim(m.text) <> ''
        AND (m.author_kind='person' OR (m.author_kind='agent' AND EXISTS (
          SELECT 1 FROM agent_replies r WHERE r.answer_id=m.id AND r.agent_id=m.author_id
            AND r.conversation_id=m.conversation_id AND r.status='done')))
      ORDER BY m.seq LIMIT $3 FOR SHARE OF m`,
    [channel, batch, FULL]
  );
  const first = Math.min(...lines.map(({ at }) => Number(at)));
  if (
    lines.length === 0 ||
    !(await everyoneReads(c, target, first, Date.now()))
  ) {
    return undefined;
  }
  await lockWiki(db);
  const title = clip(`#${target.name}`);
  const [page] = await db
    .select({ hash: wikiPages.hash, title: wikiPages.title })
    .from(wikiPages)
    .where(eq(wikiPages.key, pageKey(title)));
  return {
    actor: actor.id,
    channel,
    instructions: await wikiInstructionsFor(db),
    lines,
    page,
    title: page?.title ?? title,
  };
}

async function lock(c: PoolClient, id: string): Promise<void> {
  await shareAdministration(c);
  await c.query(
    "SELECT id FROM conversations WHERE id = $1 FOR NO KEY UPDATE",
    [id]
  );
}

// The first query is a hint. A thirteenth message, an edit or a withdrawal
// can commit before the lock. Recount under it, including the time of the last send.
async function claim(
  c: PoolClient,
  services: AiServices
): Promise<
  { batch: string; initial: Reading; service: AgentService } | undefined
> {
  const now = Date.now();
  const {
    rows: [next],
  } = await c.query<{ id: string }>(
    `SELECT q.conversation_id AS id FROM wiki_readings q
       JOIN wiki_captures g USING (conversation_id)
      WHERE q.batch IS NULL AND g.retry_at <= $1
      GROUP BY q.conversation_id
      HAVING count(*) >= $2 OR max(q.queued_at) <= $3
      ORDER BY min(q.queued_at), q.conversation_id LIMIT 1`,
    [now, FULL, now - QUIET_MS]
  );
  if (next === undefined) {
    return undefined;
  }
  const { id } = next;
  await lock(c, id);
  const db = drizzleOn(c);
  const waiting = and(eq(queue.conversationId, id), isNull(queue.batch));
  // The first invite can move the history boundary through a waiting batch.
  // Drop only the ineligible lines before checking either trigger again.
  await c.query(
    `DELETE FROM wiki_readings q USING messages m WHERE q.message_id=m.id
    AND q.conversation_id=$1 AND q.batch IS NULL
    AND (m.deleted_at IS NOT NULL OR btrim(m.text)='' OR m.at < $2)`,
    [id, await historyLimit(c)]
  );
  const {
    rows: [pending],
  } = await c.query<{ n: number; last: string }>(
    `SELECT count(*)::int AS n, max(q.queued_at) AS last FROM wiki_readings q
      JOIN wiki_captures g USING (conversation_id)
      WHERE q.conversation_id=$1 AND q.batch IS NULL AND g.retry_at <= $2`,
    [id, now]
  );
  if (!pending || !due(pending.n, Number(pending.last), now)) {
    return undefined;
  }
  const initial = await material(c, id, null);
  if (initial === undefined) {
    await db.delete(queue).where(waiting);
    return undefined;
  }
  const { actor } = initial;
  // A channel is a team request, even when its administrator owns the default subscription.
  const found = await services.resolve(db, null, [actor, null], undefined);
  if (typeof found === "string") {
    await db
      .update(grants)
      .set({ retryAt: now + QUIET_MS })
      .where(eq(grants.conversationId, id));
    return undefined;
  }
  const service = measured(
    found,
    { personId: actor, purpose: "wiki" },
    async (use) => {
      await services.spent(use);
    }
  );
  const batch = randomUUID();
  await db
    .update(queue)
    .set({ batch })
    .where(
      and(
        waiting,
        inArray(
          queue.messageId,
          initial.lines.map((line) => line.id)
        )
      )
    );
  return { batch, initial, service };
}

async function unchanged(
  c: PoolClient,
  initial: Reading,
  batch: string
): Promise<boolean> {
  await lock(c, initial.channel);
  return isDeepStrictEqual(initial, await material(c, initial.channel, batch));
}

// Under the wiki lock, leave a page already awaiting approval to its reviewer.
// Two decisions must be independently approvable, in either order. Never edit
// another proposal or append to an unrelated page with a numbered title.
async function destination(c: PoolClient, initial: Reading, text: string) {
  const { title, page } = initial;
  const key = pageKey(title);
  const pending = await c.query(
    "SELECT 1 FROM wiki_changes WHERE state='pending' AND base ? $1 LIMIT 1",
    [key]
  );
  if (pending.rowCount === 0) {
    if (page === undefined) {
      return { op: "create", page: title } as const;
    }
    const {
      rows: [current],
    } = await c.query<{ body: string }>(
      "SELECT body FROM wiki_pages WHERE key=$1",
      [key]
    );
    // Leave room for the same paragraph break and final newline as an append.
    if (
      current !== undefined &&
      cleanBody(`${current.body.trimEnd()}\n\n${text}`).length <=
        WIKI_LIMITS.body
    ) {
      return { op: "append", page: title } as const;
    }
  }
  // Reserve room for a space, parentheses and the decimal suffix.
  const stem = clip(key, NAME_CHARACTERS - 14, NAME_BYTES - 14);
  const { rows } = await c.query<{ key: string }>(
    `SELECT key FROM wiki_pages WHERE starts_with(key, $1)
     UNION SELECT k FROM wiki_changes CROSS JOIN LATERAL jsonb_object_keys(base) AS k
     WHERE state='pending' AND starts_with(k, $1)`,
    [stem]
  );
  const occupied = new Set(rows.map((row) => row.key));
  let n = 2;
  while (occupied.has(pageKey(`${stem} (${n})`))) {
    n += 1;
  }
  return { op: "create", page: `${stem} (${n})` } as const;
}

async function finish(
  c: PoolClient,
  initial: Reading,
  batch: string,
  result: ReplyOutcome
): Promise<WikiChange | undefined> {
  const db = drizzleOn(c);
  const same = await unchanged(c, initial, batch);
  const which = and(
    eq(queue.conversationId, initial.channel),
    eq(queue.batch, batch)
  );
  if (
    same &&
    !result.ok &&
    (result.unsent === true || result.unbilled === true)
  ) {
    // Only one retry of a request the provider says failed before billing.
    // A local limit or an unavailable key has not sent anything.
    if (result.unbilled === true) {
      await db.delete(queue).where(and(which, eq(queue.retried, true)));
    }
    await db
      .update(queue)
      .set({
        batch: null,
        dispatched: false,
        ...(result.unbilled === true ? { retried: true } : {}),
      })
      .where(which);
    await db
      .update(grants)
      .set({ retryAt: Date.now() + QUIET_MS })
      .where(eq(grants.conversationId, initial.channel));
    return undefined;
  }
  if (same && !result.ok) {
    // An unknown outcome cannot safely be retried.
    return undefined;
  }
  await db.delete(queue).where(which);
  const text = proposedText(result);
  if (!same || text === undefined) {
    return undefined;
  }
  return await proposeWikiChange(db, initial.actor, {
    ops: [{ ...(await destination(c, initial, text)), text }],
  });
}

// Startup holds the installation lock. A batch interrupted while still waiting
// for a place in the monthly budget is safe to put back with its original times.
export async function resumeWikiReadings(pool: Pool): Promise<void> {
  await pool.query(
    "UPDATE wiki_readings SET batch=NULL WHERE batch IS NOT NULL AND NOT dispatched"
  );
}

export async function readForWiki(
  pool: Pool,
  services: AiServices
): Promise<WikiChange | undefined> {
  const task = await transaction(pool, async (c) => await claim(c, services));
  if (task === undefined) {
    return undefined;
  }
  const { batch, initial, service } = task;
  const request = readingRequest(
    initial.instructions,
    initial.lines.map((line) => line.text)
  );
  request.still = still(pool, async (c) => {
    if (!(await unchanged(c, initial, batch))) {
      return false;
    }
    await drizzleOn(c)
      .update(queue)
      .set({ dispatched: true })
      .where(
        and(eq(queue.conversationId, initial.channel), eq(queue.batch, batch))
      );
    return true;
  });
  const result = await askOnce(service, request);
  return await transaction(
    pool,
    async (c) => await finish(c, initial, batch, result)
  );
}
