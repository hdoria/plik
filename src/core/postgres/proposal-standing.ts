// Whether what an agent proposed (tool-approvals.ts) may still be approved, as far as whoever asked, the place, their
// message and the agent go. One rule for the approval, for the call that leaves after it and for a change of who is in
// a channel or answers there (channels.ts): what could be approved until that change, and no longer can, ends with it,
// as when the agent is archived. What could be approved neither before nor after isn't its doing: whoever asked
// may call agents again by then, and an @ called that one from outside the channel too. It waits, within its time. So does
// what the only agent of someone alone proposed, while another agent or person is there: it ends once that agent leaves or
// another way of answering leaves it out.
import { and, eq, inArray, sql } from "drizzle-orm";
import type { PoolClient } from "pg";

import type { Person } from "../../shared/types";
import { permissionsOfEveryone } from "./administration";
import { askedMessages, askedReads, stillAsked } from "./agent-access";
import type { Asked, AskedReads } from "./agent-access";
import { activeAgentsOf } from "./agent-rows";
import { conversationsAt } from "./chat";
import { drizzleOn } from "./drizzle";
import type { Ended } from "./message-edits";
import { agentReplies, toolApprovals } from "./schema";

export type Proposed = Pick<
  typeof toolApprovals.$inferSelect,
  "agentId" | "conversationId" | "id" | "replyId" | "requestedBy"
>;

// The answer that proposed it, as stillAsked takes one.
const REPLY_ASKED = {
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

// What is read of one thing, once.
const once = <T>(read: () => Promise<T>): (() => Promise<T>) => {
  let had: Promise<T> | undefined;
  return async () => {
    had ??= read();
    return await had;
  };
};
export const onceEach = <T>(
  read: (key: string) => Promise<T>
): ((key: string) => Promise<T>) => {
  const had = new Map<string, Promise<T>>();
  return async (key) => {
    const one = had.get(key) ?? read(key);
    had.set(key, one);
    return await one;
  };
};
const byId = <T extends { id: string }>(
  found: readonly T[]
): ReadonlyMap<string, T> => new Map(found.map((one) => [one.id, one]));

// What these proposals take, read at once: as many queries for a hundred as for one, but for each person who asked, read
// once, and for the routine that asked for one, which has one waiting at a time. `locks`: that routine is held until the
// commit. The conversations are not: whoever needs them held holds them already.
export async function proposedTogether(
  c: PoolClient,
  rows: readonly Proposed[],
  locks: boolean
): Promise<ProposedReads> {
  const replies = byId(
    await drizzleOn(c)
      .select(REPLY_ASKED)
      .from(agentReplies)
      .where(
        inArray(
          agentReplies.id,
          rows.map((r) => r.replyId)
        )
      )
  );
  const conversations = byId(
    await conversationsAt(c, [...new Set(rows.map((r) => r.conversationId))])
  );
  const asking = rows.flatMap(({ replyId, requestedBy }) => {
    const reply = replies.get(replyId);
    return reply ? [{ id: reply.request_id, personId: requestedBy }] : [];
  });
  const read = await askedMessages(c, asking);
  const messages = new Map(
    read.map((one) => [JSON.stringify([one.asked_by, one.id]), one])
  );
  // Those proposing, and those fixed in a channel where nobody chose who answers: the only one there does.
  const agents = byId(
    await activeAgentsOf(c, [
      ...rows.map((r) => r.agentId),
      ...[...conversations.values()].flatMap((one) =>
        one.answers === undefined ? one.members : []
      ),
    ])
  );
  const live = askedReads(c, locks);
  return {
    ...live,
    agent: async (id) => await Promise.resolve(agents.get(id)),
    conversation: async (id) => await Promise.resolve(conversations.get(id)),
    historyLimit: once(live.historyLimit),
    message: async (personId, id) =>
      await Promise.resolve(messages.get(JSON.stringify([personId, id]))),
    others: onceEach(live.others),
    ownerId: once(live.ownerId),
    permissions: onceEach(live.permissions),
    person: onceEach(live.person),
    reply: async (id) => await Promise.resolve(replies.get(id)),
    soleAgent: async (members) => {
      const among =
        members.length < 2 ? members : members.filter((id) => agents.has(id));
      return await Promise.resolve(among.length === 1 ? among[0] : undefined);
    },
  };
}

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

// Those of these proposals in one channel that may still be approved, as `reads` has it for each. `everyone`: who is here,
// whom the administration lock keeps as they are.
async function stillStanding(
  c: PoolClient,
  rows: readonly Proposed[],
  everyone: readonly Person[],
  reads: (at: ProposedReads, row: Proposed) => ProposedReads = (at) => at
): Promise<Proposed[]> {
  if (rows.length === 0) {
    return [];
  }
  const people = byId(everyone);
  const permissions = await permissionsOfEveryone(c);
  const at: ProposedReads = {
    ...(await proposedTogether(c, rows, true)),
    others: async (id) =>
      await Promise.resolve(everyone.some((one) => one.id !== id)),
    permissions: async (id) => await Promise.resolve(permissions.get(id) ?? []),
    person: async (id) => await Promise.resolve(people.get(id)),
  };
  const standing: Proposed[] = [];
  for (const row of rows) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, on the transaction's connection
    if ((await stillProposed(c, row, reads(at, row))) !== undefined) {
      standing.push(row);
    }
  }
  return standing;
}

// The proposals waiting in that channel that may be approved now, or could once whoever came goes, held until the
// commit: those of these agents, or of any. In the transaction of the change, before it, which holds the administration
// lock and the conversation's row, as an approval does before it takes the proposal.
export async function standingIn(
  c: PoolClient,
  conversationId: string,
  agents: readonly string[] | "any",
  everyone: readonly Person[]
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
  return await stillStanding(c, waiting, everyone, (at, row) =>
    asIfAlone(at, row.agentId)
  );
}

// After the change: of those, the ones it took from whoever asked. Returns the replies whose person has news of it.
export async function endLost(
  c: PoolClient,
  standing: readonly Proposed[],
  everyone: readonly Person[],
  now = Date.now()
): Promise<Ended[]> {
  const kept = byId(await stillStanding(c, standing, everyone));
  const lost = standing.flatMap(({ id }) => (kept.has(id) ? [] : [id]));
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
