// Whether what an agent proposed (tool-approvals.ts) may still be approved, as far as whoever asked, the place, their
// message and the agent go. One rule for the approval, for the call that leaves after it and for a change of who is in
// a channel or answers there (channels.ts): what could be approved until that change, and no longer can, ends with it,
// as when the agent is archived. What could be approved neither before nor after isn't its doing: whoever asked
// may call agents again by then, and an @ called that one from outside the channel too. It waits, within its time. So does
// what the only agent of someone alone proposed, while another agent or person is there: it ends once that agent leaves or
// another way of answering leaves it out.
import { and, eq, inArray, sql } from "drizzle-orm";
import type { PoolClient } from "pg";

import { askedReads, stillAsked } from "./agent-access";
import type { Asked, AskedReads } from "./agent-access";
import { drizzleOn } from "./drizzle";
import type { Ended } from "./message-edits";
import { agentReplies, toolApprovals } from "./schema";

export type Proposed = Pick<
  typeof toolApprovals.$inferSelect,
  "agentId" | "conversationId" | "id" | "replyId" | "requestedBy"
>;

// The answer that proposed it, as stillAsked takes one.
export const REPLY_ASKED = {
  agent_id: agentReplies.agentId,
  conversation_id: agentReplies.conversationId,
  id: agentReplies.id,
  parent_reply_id: agentReplies.parentReplyId,
  personal: agentReplies.sharesPersonalDocs,
  picked: agentReplies.picked,
  request_id: agentReplies.requestId,
  requested_by: agentReplies.requestedBy,
};
const replyAt = async (c: PoolClient, id: string) => {
  const [reply] = await drizzleOn(c)
    .select(REPLY_ASKED)
    .from(agentReplies)
    .where(eq(agentReplies.id, id));
  return reply;
};
type AskedReply = NonNullable<Awaited<ReturnType<typeof replyAt>>>;

export interface ProposedReads extends AskedReads {
  reply: (id: string) => Promise<AskedReply | undefined>;
}
export const proposedReads = (c: PoolClient): ProposedReads => ({
  ...askedReads(c, true),
  reply: async (id) => await replyAt(c, id),
});

// Whoever asked, where and the agent, as they are now, with that answer and whether it read what the agent knows of
// them in private: while the proposal may still be approved.
export async function stillProposed(
  c: PoolClient,
  row: Proposed,
  at: ProposedReads = proposedReads(c)
): Promise<{ asked: Asked; personal: boolean; reply: AskedReply } | undefined> {
  const reply = await at.reply(row.replyId);
  if (reply === undefined) {
    return undefined;
  }
  const asked = await stillAsked(
    c,
    {
      agent_id: row.agentId,
      conversation_id: row.conversationId,
      request_id: reply.request_id,
      requested_by: row.requestedBy,
    },
    undefined,
    at
  );
  return asked && { asked, personal: reply.personal, reply };
}

// As if nobody but whoever asked and that agent had come where nobody chose who answers: what it proposed there could be
// approved again once they go.
const asIfAlone = (at: ProposedReads, agentId: string): ProposedReads => ({
  ...at,
  others: async () => await Promise.resolve(false),
  soleAgent: async (members) =>
    await Promise.resolve(members.includes(agentId) ? agentId : undefined),
});

// The proposals waiting in that channel that may be approved now, or could once whoever came goes, held until the
// commit: those of these agents, or of any. In the transaction of the change, before it, which holds the administration lock and the conversation's row, as
// an approval does before it takes the proposal.
export async function standingIn(
  c: PoolClient,
  conversationId: string,
  agents: readonly string[] | "any"
): Promise<Proposed[]> {
  if (agents.length === 0) {
    return [];
  }
  const waiting = await drizzleOn(c)
    .select()
    .from(toolApprovals)
    .where(
      and(
        eq(toolApprovals.conversationId, conversationId),
        eq(toolApprovals.status, "pending"),
        agents === "any"
          ? undefined
          : inArray(toolApprovals.agentId, [...agents])
      )
    )
    .for("update");
  const at = proposedReads(c);
  const standing: Proposed[] = [];
  for (const row of waiting) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, on the transaction's connection
    const still = await stillProposed(c, row, asIfAlone(at, row.agentId));
    if (still !== undefined) {
      standing.push(row);
    }
  }
  return standing;
}

// After the change: of those, the ones it took from whoever asked. Returns the replies whose person has news of it.
export async function endLost(
  c: PoolClient,
  standing: readonly Proposed[],
  now = Date.now()
): Promise<Ended[]> {
  const lost: string[] = [];
  for (const row of standing) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, on the transaction's connection
    if ((await stillProposed(c, row)) === undefined) {
      lost.push(row.id);
    }
  }
  if (lost.length === 0) {
    return [];
  }
  return await drizzleOn(c)
    .update(toolApprovals)
    .set({
      decidedAt: now,
      status: sql`CASE WHEN ${toolApprovals.expiresAt} <= ${now} THEN 'expired' ELSE 'revoked' END`,
    })
    .where(inArray(toolApprovals.id, lost))
    .returning({
      conversationId: toolApprovals.conversationId,
      id: toolApprovals.replyId,
      requestedBy: toolApprovals.requestedBy,
    });
}
