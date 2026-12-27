// Whether approving what an agent proposed would go ahead now. One rule, asked twice: by the approval, under its locks
// (ToolApprovals.decide), and by what whoever asked reads, so that no page offers an approval that would only end the
// proposal (AgentReplies.replies and inbox.ts). What was offered is never trusted: the approval asks again.
//
// A proposal that can't be approved now isn't over: a role, an agent or a service may be given back, and then it can.
// Only the approval, or a change of the channel (proposal-standing.ts), ends it.
//
// Not told here, because only saving tells: a name or a title taken meanwhile, a board, a list or a wiki that is full, a
// day that passed, or a page that someone changed. Nor what is only to be waited for, where nothing is lost by trying and
// the approval says which it is: that agents are paused, which every page hears by itself, and for the internet that no
// computer is free, that the AI service is away, that there is no room for one more answer or that the message is too
// long.
import { inArray } from "drizzle-orm";
import type { PoolClient } from "pg";

import { NO_PLACES } from "../../shared/tool-approvals";
import type { Proposal } from "../../shared/tool-approvals";
import { askedMessages, askedReads, stillAsked } from "./agent-access";
import type { Asked } from "./agent-access";
import { activeAgentsOf } from "./agent-rows";
import { conversationsAt } from "./chat";
import type { PostgresComputers } from "./computers";
import { keptActReads, mayAct } from "./connector-use";
import type { ActReads, ConnectorUse } from "./connector-use";
import { openTo, stillPlaced } from "./document-proposals";
import type { Open } from "./document-proposals";
import { drizzleOn } from "./drizzle";
import { askable, toolsWith } from "./offered-tools";
import { proposedReads, REPLY_ASKED, stillProposed } from "./proposal-standing";
import type { Proposed, ProposedReads } from "./proposal-standing";
import { agentReplies } from "./schema";

// What carries out an approval that its own transaction can't. Unset: nothing does, and such a proposal, left over, can't
// be approved.
export interface Carriers {
  computers?: Pick<PostgresComputers, "onlineFor">;
  services?: ConnectorUse;
}

type Verdict = Awaited<ReturnType<typeof mayAct>>;
export type Ruling =
  | { asked: Asked; may: "yes"; personal: boolean }
  | { may: Exclude<Verdict, "yes"> };

interface ApprovalReads extends ProposedReads {
  acts?: ActReads;
  // The folders of a document. Unset: the approval looks at them as it saves, once it holds them, by the same rule
  // (DocumentProposals.keep).
  folders?: (a: Asked, personal: boolean) => Promise<Open | undefined>;
  // The agents that may have the internet on their computer for this person.
  online: (personId: string) => Promise<string[]>;
}

const approvalReads = (c: PoolClient, by: Carriers): ApprovalReads => ({
  ...proposedReads(c),
  online: async (personId) =>
    (await by.computers?.onlineFor(c, personId)) ?? [],
});

// What the tool itself takes, besides what every proposal does.
async function toolStands(
  c: PoolClient,
  proposal: Proposal,
  still: NonNullable<Awaited<ReturnType<typeof stillProposed>>>,
  by: Carriers,
  at: ApprovalReads
): Promise<Verdict> {
  const { asked, reply } = still;
  if (proposal.tool === "service_propose") {
    return by.services
      ? await mayAct(c, asked, proposal.args, at.acts)
      : "revoked";
  }
  if (proposal.tool === "use_network") {
    // It starts that answer again, so what a new attempt at it takes has to hold too.
    const online = await at.online(asked.person.id);
    return online.includes(asked.agent.id) &&
      (await stillAsked(c, reply, "attempt", at)) !== undefined
      ? "yes"
      : "revoked";
  }
  if (proposal.tool === "create_document" && askable(asked, proposal.tool)) {
    return at.folders === undefined ||
      stillPlaced(await at.folders(asked, still.personal), proposal.args)
      ? "yes"
      : "changed";
  }
  return toolsWith(
    await at.permissions(asked.person.id),
    asked,
    NO_PLACES
  ).includes(proposal.tool)
    ? "yes"
    : "revoked";
}

export async function rulingOn(
  c: PoolClient,
  row: Proposed,
  proposal: Proposal,
  by: Carriers,
  at: ApprovalReads = approvalReads(c, by)
): Promise<Ruling> {
  const still = await stillProposed(c, row, at);
  if (still === undefined) {
    return { may: "revoked" };
  }
  const may = await toolStands(c, proposal, still, by, at);
  return may === "yes"
    ? { asked: still.asked, may, personal: still.personal }
    : { may };
}

// What is read of one thing, once.
const once = <T>(read: () => Promise<T>): (() => Promise<T>) => {
  let had: Promise<T> | undefined;
  return async () => {
    had ??= read();
    return await had;
  };
};
const onceEach = <T>(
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

// All that these proposals of one person take, read at once: as many queries for a hundred as for one, but for the
// services that some of them call, read once for each agent, routine and service, the routine that asked for one, which
// has one waiting at a time, and the folders of a document, once for each agent in each conversation.
async function readTogether(
  c: PoolClient,
  personId: string,
  rows: readonly Proposed[],
  by: Carriers
): Promise<ApprovalReads> {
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
    await conversationsAt(
      c,
      rows.map((r) => r.conversationId)
    )
  );
  const messages = byId(
    await askedMessages(
      c,
      personId,
      [...replies.values()].map((r) => r.request_id)
    )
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
  const live = askedReads(c, false);
  const folders = new Map<string, Promise<Open | undefined>>();
  return {
    ...live,
    acts: keptActReads(c),
    agent: async (id) => await Promise.resolve(agents.get(id)),
    conversation: async (id) => await Promise.resolve(conversations.get(id)),
    folders: async (a, personal) => {
      const key = JSON.stringify([a.agent.id, a.conversation.id, personal]);
      const open = folders.get(key) ?? openTo(c, a, personal);
      folders.set(key, open);
      return await open;
    },
    historyLimit: once(live.historyLimit),
    message: async (_personId, id) => await Promise.resolve(messages.get(id)),
    online: onceEach(approvalReads(c, by).online),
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

// Which of these, still waiting for this person, an approval would only end now. In the snapshot of what they read.
export async function unapprovable(
  c: PoolClient,
  personId: string,
  waiting: readonly { proposal: Proposal; row: Proposed }[],
  by: Carriers
): Promise<ReadonlySet<string>> {
  const held = new Set<string>();
  if (waiting.length === 0) {
    return held;
  }
  const rows = waiting.map(({ row }) => row);
  const at = await readTogether(c, personId, rows, by);
  for (const { proposal, row } of waiting) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, on the transaction's connection
    const { may } = await rulingOn(c, row, proposal, by, at);
    if (may !== "yes") {
      held.add(row.id);
    }
  }
  return held;
}
