// What a routine can look up by itself (docs/postgres-routines.md, "What a run looks up"), as whoever opens it reads it.
// The run decides: this asks the functions it goes through, for the person the clock runs it for, and only reads.
import type { Pool, PoolClient } from "pg";

import type { ReadTool } from "../../shared/agent-knowledge-tools";
import { L } from "../../shared/lang";
import type { RoutineSource, RoutineSources } from "../../shared/types";
import { isAdmin } from "../policy-people";
import type { Asked } from "./agent-access";
import { knowledgeFor } from "./agent-knowledge";
import { activeAgent, ownerIdIn, presentPerson } from "./agents";
import { conversationAt } from "./chat";
import { availableServices } from "./connector-use";
import type { Service } from "./connector-use";
import { blockedPlace } from "./destinations";
import { Refusal } from "./refusal";
import { canManageRoutine, routinesFor } from "./routines";
import { transaction } from "./transaction";

// The tools of a source are offered together: one of them tells.
const TOLD_BY: readonly (readonly [RoutineSource, ReadTool])[] = [
  ["wiki", "wiki_read"],
  ["documents", "docs_read"],
  ["skills", "read_skill"],
  ["threads", "search_threads"],
];

// The next request has no place in the conversation yet: it comes after every message there is, and a routine's opens
// its own thread. So every thread of today is an earlier one.
const NOT_ASKED_YET = {
  joinedAfter: null,
  requestThreadId: null,
  seq: "9223372036854775807",
} as const;

// One that isn't there and one this person doesn't see get the same answer.
const gone = (): never => {
  throw new Refusal(L("core.index.thatRoutineNoLongerExists"));
};

// What a run gets from a service: nothing from an address the team blocks (ConnectorUse.serve), something to look up
// with a tool that only reads, and a change to ask for with any other, where the agent may write.
const givenBy = async (
  c: PoolClient,
  { level, row }: Service
): Promise<{ changes: boolean; reads: boolean }> => {
  const { rows } = await c.query<{ reads: boolean }>(
    "SELECT DISTINCT reads FROM connector_tools WHERE connector_id = $1",
    [row.id]
  );
  const open =
    rows.length > 0 && (await blockedPlace(c, row.origin)) === undefined;
  return {
    changes: open && level === "write" && rows.some((tool) => !tool.reads),
    reads: open && rows.some((tool) => tool.reads),
  };
};

async function sourcesOf(
  c: PoolClient,
  viewerId: string,
  id: string
): Promise<RoutineSources> {
  const seen = await routinesFor(c, viewerId);
  const {
    agentId,
    conversationId,
    name: called,
    owner,
    scope,
  } = seen.find((r) => r.id === id) ?? gone();
  const viewer = (await presentPerson(c, viewerId)) ?? gone();
  const agent = (await activeAgent(c, agentId)) ?? gone();
  const conversation = (await conversationAt(c, conversationId)) ?? gone();
  // As the clock asks before a run (takeRoutine).
  const writer = await presentPerson(c, owner);
  if (
    writer === undefined ||
    !(await canManageRoutine(c, writer, await ownerIdIn(c), conversation, {
      agentId,
      conversationId,
      owner: writer.id,
      scope,
    }))
  ) {
    return { kinds: [], review: true };
  }
  const run: Asked = {
    ...NOT_ASKED_YET,
    agent,
    conversation,
    person: writer,
    routine: { id, name: called, owner: writer.id, scope: scope ?? "me" },
  };
  const knowledge = await knowledgeFor(c, run, false, []);
  const offered: readonly ReadTool[] = knowledge?.offered ?? [];
  const kinds = TOLD_BY.flatMap(([kind, tool]) =>
    offered.includes(tool) ? [kind] : []
  );
  const services: string[] = [];
  let asks = false;
  for (const service of await availableServices(c, run)) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one connection, and a handful of services
    const { changes, reads } = await givenBy(c, service);
    asks ||= changes;
    if (reads) {
      services.push(service.name);
    }
  }
  const changes = asks ? { changes: true as const } : {};
  if (services.length === 0) {
    return { kinds, ...changes };
  }
  // A service's name goes to whoever already reads it: the administrators, who see every connector, and the person the
  // routine runs for, who sees the one an answer of theirs is using (reply-steps.ts). Anyone else in the channel reads
  // only that there is one, as an agent's note there names none.
  const named = isAdmin(viewer) || viewer.id === writer.id;
  return {
    kinds: [...kinds, "services"],
    ...changes,
    ...(named ? { services } : {}),
  };
}

export const routineSources = async (
  pool: Pool,
  viewerId: string,
  id: string
): Promise<RoutineSources> =>
  await transaction(
    pool,
    async (c) => await sourcesOf(c, viewerId, id),
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
  );
