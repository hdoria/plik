// Which of a person's replies in a conversation their pages and phones get
// (AgentReplies.replies, docs/postgres-agents.md, "Which replies come"). A
// routine leaves thousands behind, and all of them went out at each opening of
// the conversation and at each change of one.
import type { PoolClient } from "pg";

import { seesAgent } from "../../shared/access";
import type { Person } from "../../shared/types";
import { WORDLESS } from "./channel-routing";
import { OPENING_PAGE } from "./opening";

// How long one that ended still comes for having ended, however old it is: a
// page or a phone that was following it hears how. As long as a decision waits.
const LATELY = 24 * 60 * 60 * 1000;

// Those of the person $2 in the conversation $1, but for the agents they don't
// see, $3. The one a choice holds says nothing of itself (viewFor). Inside the
// count: one they may not see never takes the place of one they may.
const THEIRS = `r.conversation_id = $1 AND r.requested_by = $2 AND r.stored_version IS NULL
  AND (r.agent_id <> ALL ($3::text[]) OR r.picked = 'choosing')
  AND NOT EXISTS (SELECT 1 FROM agent_replies child WHERE child.parent_reply_id = r.id) AND NOT ${WORDLESS}`;

// The messages whose replies come: of the latest $4 replies and of the latest
// $4 that proposed something, of all that go on, of what ended since $5, and of
// the proposals and questions whose time wasn't over by then: what still waits
// and, as it is decided or answered within its time, how that ended.
const ASKED = `
  (SELECT r.request_id FROM agent_replies r WHERE ${THEIRS} ORDER BY r.created_at DESC, r.id LIMIT $4)
  UNION
  (SELECT r.request_id FROM agent_replies r WHERE ${THEIRS}
      AND r.id IN (SELECT p.reply_id FROM tool_approvals p WHERE p.requested_by = $2 AND p.conversation_id = $1)
    ORDER BY r.created_at DESC, r.id LIMIT $4)
  UNION
  SELECT r.request_id FROM agent_replies r WHERE ${THEIRS} AND r.status IN ('pending', 'running')
  UNION
  (SELECT r.request_id FROM agent_replies r WHERE ${THEIRS} AND r.finished_at > $5 ORDER BY r.finished_at DESC, r.id LIMIT $4)
  UNION
  SELECT r.request_id FROM agent_replies r WHERE ${THEIRS} AND r.id IN (
    SELECT p.reply_id FROM tool_approvals p WHERE p.requested_by = $2 AND p.conversation_id = $1 AND p.expires_at > $5
    UNION ALL
    SELECT q.reply_id FROM agent_questions q WHERE q.requested_by = $2 AND q.conversation_id = $1 AND q.expires_at > $5)`;

// Their ids. Each message comes with the reply of every agent it called: what
// can be done about the latest one is said of all of them together.
export const shownReplies = async (
  c: PoolClient,
  person: Person,
  conversationId: string,
  now: number
): Promise<string[]> => {
  const agents = await c.query<{ id: string }>("SELECT id FROM agents");
  const unseen = agents.rows
    .map(({ id }) => id)
    .filter((id) => !seesAgent(person, [], id));
  const { rows } = await c.query<{ id: string }>(
    `SELECT r.id FROM agent_replies r WHERE r.request_id IN (${ASKED}) AND ${THEIRS}`,
    [conversationId, person.id, unseen, OPENING_PAGE, now - LATELY]
  );
  return rows.map(({ id }) => id);
};
