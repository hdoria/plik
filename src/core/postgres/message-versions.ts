// The visible request stays in messages.text. Only explicit re-asking can
// move it into history. Inactive replies cannot be retried or continued.
import type { PoolClient } from "pg";

import { mentionedHandles } from "../../shared/agents";
import { L } from "../../shared/lang";
import type { Conversation, Message, Person } from "../../shared/types";
import { replyThread } from "../message-routing";
import type { ChatAgents } from "./chat";
import type { Ended } from "./message-edits";
import { Refusal } from "./refusal";

export interface Versioned {
  count: number;
  editedAt: number;
  id: string;
  n: number;
  text: string;
}

export const staleVersion = (): never => {
  throw new Refusal(L("core.messageEdits.changed"));
};

type Choice = { n: number } | { text: string };

async function checkAnswers(
  c: PoolClient,
  id: string,
  switching: boolean
): Promise<void> {
  // A decision or a question must be settled in its own version. A file
  // or a thread rooted on an answer cannot travel as plain text.
  const { rowCount } = await c.query(
    `SELECT 1 FROM agent_replies r WHERE r.request_id = $1 AND r.stored_version IS NULL AND (
       ($2 AND r.status IN ('pending','running'))
       OR EXISTS (SELECT 1 FROM tool_approvals t WHERE t.reply_id = r.id AND t.status = 'pending')
       OR EXISTS (SELECT 1 FROM agent_questions q WHERE q.reply_id = r.id AND q.status = 'open')
       OR EXISTS (SELECT 1 FROM message_attachments f WHERE f.message_id = r.answer_id)
       OR EXISTS (SELECT 1 FROM messages child WHERE child.thread_id = r.answer_id)
    ) LIMIT 1`,
    [id, switching]
  );
  if ((rowCount ?? 0) > 0) {
    throw new Refusal(L("core.messageEdits.unsettled"));
  }
}

export interface VersionChange {
  ended: Ended[];
  hidden: string[];
  restored: string[];
}

async function hideAnswers(c: PoolClient, own: Versioned, now: number) {
  const { rows: ended } = await c.query<Ended>(
    `UPDATE agent_replies SET stored_version = $2,
       status = CASE WHEN status IN ('pending','running') THEN 'cancelled' ELSE status END,
       finished_at = CASE WHEN status IN ('pending','running') THEN $3 ELSE finished_at END
     WHERE request_id = $1 AND stored_version IS NULL
     RETURNING id, requested_by AS "requestedBy", conversation_id AS "conversationId"`,
    [own.id, own.n, now]
  );
  const { rows } = await c.query<{ id: string }>(
    `UPDATE messages m SET saved_answer = m.text, text = '', deleted_at = $2,
       version_generation = m.version_generation + 1,
       saved_picked_why = m.picked_why, picked_why = NULL,
       saved_web_pages = m.web_pages, web_pages = NULL,
       saved_web_searches = m.web_searches, web_searches = NULL
     FROM agent_replies r WHERE r.request_id = $1 AND r.stored_version = $3 AND r.answer_id = m.id
      AND m.author_kind = 'agent' AND m.deleted_at IS NULL RETURNING m.id`,
    [own.id, now, own.n]
  );
  const hidden = rows.map(({ id }) => id);
  if (hidden.length > 0) {
    await c.query("DELETE FROM unread WHERE message_id = ANY($1)", [hidden]);
    await c.query("DELETE FROM message_notices WHERE message_id = ANY($1)", [
      hidden,
    ]);
  }
  return { ended, hidden };
}

async function restoreAnswers(
  c: PoolClient,
  id: string,
  n: number
): Promise<string[]> {
  const { rows } = await c.query<{ id: string }>(
    `UPDATE messages m SET text = saved_answer, saved_answer = NULL, deleted_at = NULL,
       picked_why = saved_picked_why, saved_picked_why = NULL,
       web_pages = saved_web_pages, saved_web_pages = NULL,
       web_searches = saved_web_searches, saved_web_searches = NULL
     FROM agent_replies r WHERE r.request_id = $1 AND r.stored_version = $2 AND r.answer_id = m.id
       AND m.saved_answer IS NOT NULL RETURNING m.id`,
    [id, n]
  );
  await c.query(
    "UPDATE agent_replies SET stored_version = NULL WHERE request_id = $1 AND stored_version = $2",
    [id, n]
  );
  return rows.map((row) => row.id);
}

export async function changeVersion(
  c: PoolClient,
  own: Versioned,
  choice: Choice,
  now: number
): Promise<VersionChange> {
  const switching = "n" in choice;
  const n = switching ? choice.n : own.count + 1;
  if (
    !Number.isSafeInteger(n) ||
    n < 1 ||
    (switching && (n > own.count || n === own.n))
  ) {
    return staleVersion();
  }
  await checkAnswers(c, own.id, switching);
  const { ended, hidden } = await hideAnswers(c, own, now);
  // Move, don't copy. In particular a later correction has no duplicate
  // in the selected slot. Selecting a version never enqueues work.
  await c.query(
    `UPDATE messages SET version_texts[$2] = text, version_n = $3,
       version_generation = version_generation + 1,
       text = CASE WHEN $4::text IS NULL THEN version_texts[$3] ELSE $4 END,
       version_handles[$2] = coalesce(sent_with_handles, $7),
       edited_at = $5, sent_with_handles = CASE WHEN $4::text IS NULL THEN version_handles[$3] ELSE $6 END
     WHERE id = $1`,
    [
      own.id,
      own.n,
      n,
      switching ? null : choice.text,
      now,
      !switching && mentionedHandles(choice.text).length > 0,
      mentionedHandles(own.text).length > 0,
    ]
  );
  await c.query(
    "UPDATE messages SET version_texts[$2] = NULL, version_handles[$2] = NULL WHERE id = $1",
    [own.id, n]
  );
  const restored = switching ? await restoreAnswers(c, own.id, n) : [];
  return { ended, hidden, restored };
}

export async function askAgain(
  c: PoolClient,
  agents: ChatAgents | undefined,
  context: {
    conversation: Conversation;
    message: Message;
    person: Person;
    ownerId: string;
  },
  now: number
): Promise<void> {
  const { conversation, message } = context;
  const people = await c.query(
    "SELECT 1 FROM people WHERE active OFFSET 1 LIMIT 1"
  );
  const team = people.rowCount === 1;
  if (agents && conversation.pair !== true) {
    await agents.sent(
      c,
      {
        ...context,
        replyThreadId: replyThread(conversation, message, team),
        team,
      },
      now
    );
  }
  const { rowCount } = await c.query(
    "SELECT 1 FROM agent_replies WHERE request_id = $1 AND stored_version IS NULL AND status = 'pending' LIMIT 1",
    [message.id]
  );
  if ((rowCount ?? 0) === 0) {
    throw new Refusal(L("core.messageEdits.notCalled"));
  }
}

export async function eraseVersions(
  c: PoolClient,
  id: string,
  now: number
): Promise<string[]> {
  // Keep only a tombstone for calls that already read this request.
  await c.query(
    "UPDATE agent_replies SET stored_version = 0 WHERE request_id = $1",
    [id]
  );
  const { rows } = await c.query<{ id: string }>(
    `UPDATE messages m SET text = '', saved_answer = NULL, deleted_at = $2,
    thread_summary = NULL, thread_summary_at = NULL, thread_summary_until = NULL, thread_summary_through = NULL,
    picked_why = NULL, web_pages = NULL, web_searches = NULL,
    saved_picked_why = NULL, saved_web_pages = NULL, saved_web_searches = NULL
   FROM agent_replies r WHERE r.request_id = $1 AND r.answer_id = m.id AND m.author_kind = 'agent'
   RETURNING m.id`,
    [id, now]
  );
  const ids = rows.map((row) => row.id);
  await c.query("DELETE FROM message_attachments WHERE message_id = ANY($1)", [
    ids,
  ]);
  await c.query("DELETE FROM message_notices WHERE message_id = ANY($1)", [
    ids,
  ]);
  await c.query("DELETE FROM unread WHERE message_id = ANY($1)", [ids]);
  await c.query("DELETE FROM message_reactions WHERE message_id = ANY($1)", [
    ids,
  ]);
  return ids;
}
