// The steps of one run of a routine, for its card in the conversation (docs/postgres-reply-work.md, "The steps of a
// routine's run"). Everyone who reads the run may open them, so what comes out is what all of them may know: the kind of
// each thing it looked up, when, and how it went. Access is read with the steps, in one snapshot, each time they open.
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Pool, PoolClient } from "pg";

import { seesAgent } from "../../shared/access";
import { L } from "../../shared/lang";
import type { RoutineStep, RoutineSteps } from "../../shared/routine-steps";
import type { ProposalStatus } from "../../shared/tool-approvals";
import type { Conversation } from "../../shared/types";
import { visibleAt } from "../message-routing";
import { drizzleOn } from "./drizzle";
import { conversations, reader } from "./history";
import { sees, SNAPSHOT } from "./opening";
import { Refusal } from "./refusal";
import { roundsOf } from "./reply-work";
import type { Kept } from "./reply-work";
import { routinesFor } from "./routines";
import {
  agentReplies,
  messages,
  people as teammates,
  toolApprovals,
} from "./schema";
import { transaction } from "./transaction";

// More than a run may have (AGENT_LIMITS.steps), starting over included. The last ones stay.
const MOST = 40;

// A run that isn't there, one this person doesn't read, one of a routine they don't see and one by an agent they don't
// see get the same answer: which of them it was is not theirs to know.
const gone = (): never => {
  throw new Refusal(L("core.routineSteps.gone"), "not-found");
};

interface Ran {
  answerId: string | null;
  createdAt: number;
  finishedAt: number | null;
  reason: string | null;
  startedAt: number | null;
  status: "cancelled" | "done" | "failed" | "pending" | "refused" | "running";
}

// How it ended. That it failed, never why: the note in the conversation says what everyone there may know of it.
const endOf = ({
  answerId,
  reason,
  status,
}: Ran): (RoutineStep & { what: "end" })["state"] => {
  if (status === "done") {
    // As quietRun reads it (routine-quiet.ts).
    return answerId === null ? "quiet" : "answered";
  }
  if (status === "cancelled") {
    return "stopped";
  }
  return reason === "interrupted" ? "interrupted" : "failed";
};

// A round that the server knows nothing more of stays without a word on how it went, even in a run that ended well.
const roundState = (
  { went }: Kept,
  last: boolean,
  { reason, status }: Ran
): (RoutineStep & { what: "work" })["state"] => {
  if (went !== "open") {
    return went;
  }
  if (!last) {
    return undefined;
  }
  if (status === "running") {
    return "working";
  }
  return status === "cancelled" || reason === "interrupted"
    ? "stopped"
    : undefined;
};

const decided = (
  status: ProposalStatus,
  late: boolean
): (RoutineStep & { what: "approval" })["state"] => {
  if (status === "pending") {
    return late ? "closed" : "waiting";
  }
  if (status === "refused") {
    return "refused";
  }
  return status === "done" || status === "running" ? "approved" : "closed";
};

// From when this person is in the team and, in a closed channel, among its people.
const cameIn = async (
  c: PoolClient,
  personId: string,
  { people }: Pick<Conversation, "people">
): Promise<number> => {
  const [joined] = await drizzleOn(c)
    .select({ at: teammates.createdAt })
    .from(teammates)
    .where(eq(teammates.id, personId));
  return Math.max(
    joined?.at ?? 0,
    people?.find(({ id }) => id === personId)?.since ?? 0
  );
};

const stepsOf = async (
  c: PoolClient,
  personId: string,
  requestId: string,
  now: number
): Promise<RoutineSteps> => {
  const { limit, ownerId, person } = await reader(c, personId);
  const db = drizzleOn(c);
  const [asked] = await db
    .select({
      at: messages.at,
      conversationId: messages.conversationId,
      routineId: messages.authorId,
    })
    .from(messages)
    .where(
      and(
        eq(messages.id, requestId),
        eq(messages.authorKind, "routine"),
        isNull(messages.deletedAt)
      )
    );
  if (asked === undefined) {
    return gone();
  }
  const [conversation] = await conversations(c, asked.conversationId);
  if (
    conversation === undefined ||
    !sees(person, conversation, ownerId) ||
    !visibleAt(person, conversation, asked.at, limit)
  ) {
    return gone();
  }
  const routines = await routinesFor(c, person.id);
  if (!routines.some(({ id }) => id === asked.routineId)) {
    return gone();
  }
  // The latest attempt at it, as its card and the routines page take it (boardProgress).
  const [ran] = await db
    .select({
      agentId: agentReplies.agentId,
      answerId: agentReplies.answerId,
      approvalAt: toolApprovals.createdAt,
      approvalUntil: toolApprovals.expiresAt,
      createdAt: agentReplies.createdAt,
      decision: toolApprovals.status,
      finishedAt: agentReplies.finishedAt,
      reason: agentReplies.reason,
      requestedBy: agentReplies.requestedBy,
      startedAt: agentReplies.startedAt,
      status: agentReplies.status,
      workStages: agentReplies.workStages,
    })
    .from(agentReplies)
    .leftJoin(toolApprovals, eq(toolApprovals.replyId, agentReplies.id))
    .where(
      and(
        eq(agentReplies.requestId, requestId),
        isNull(agentReplies.storedVersion),
        sql`NOT EXISTS (SELECT 1 FROM agent_replies child WHERE child.parent_reply_id = ${agentReplies.id})`
      )
    )
    .orderBy(desc(agentReplies.createdAt))
    .limit(1);
  // Nobody was there to answer it: the request is all there is.
  if (ran === undefined) {
    return { going: false, recorded: false, steps: [] };
  }
  if (!seesAgent(person, [], ran.agentId)) {
    return gone();
  }
  const going = ran.status === "pending" || ran.status === "running";
  // A source that a run used and the next ones don't any more may have gone because of who just came in, and nobody tells
  // them (docs/postgres-routines.md, "A source that went"). Of a run from before they came, no round says its kinds.
  const before = asked.at < (await cameIn(c, person.id, conversation));
  const rounds = roundsOf(ran.workStages);
  const steps: RoutineStep[] = [
    ran.status === "pending"
      ? { at: ran.createdAt, state: "waiting", what: "start" }
      : { at: ran.startedAt ?? ran.createdAt, what: "start" },
    ...rounds.map((round, i): RoutineStep => {
      const state = roundState(round, i === rounds.length - 1, ran);
      return {
        at: round.at,
        kinds: before ? [] : round.kinds,
        what: "work",
        ...(state === undefined ? {} : { state }),
      };
    }),
    ...(ran.finishedAt === null
      ? []
      : [{ at: ran.finishedAt, state: endOf(ran), what: "end" } as const]),
    // Whoever reads the channel is told that something was asked of whoever saved the routine (docs/postgres-routines.md,
    // "A change it asks for"), and nothing of what they decide: that stays between them and the card.
    ...(ran.approvalAt === null ||
    ran.approvalUntil === null ||
    ran.decision === null
      ? []
      : [
          {
            at: ran.approvalAt,
            what: "approval",
            ...(ran.requestedBy === person.id
              ? { state: decided(ran.decision, now >= ran.approvalUntil) }
              : {}),
          } as const,
        ]),
  ];
  return {
    going,
    // One that never started had nothing to keep.
    recorded: ran.workStages !== null || ran.startedAt === null,
    steps: steps.slice(-MOST),
  };
};

export const routineSteps = async (
  pool: Pool,
  personId: string,
  requestId: string,
  now = Date.now()
): Promise<RoutineSteps> =>
  await transaction(
    pool,
    async (c) => await stepsOf(c, personId, requestId, now),
    SNAPSHOT
  );
