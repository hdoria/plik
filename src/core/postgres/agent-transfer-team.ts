// The routines and the channels of the agents in a file (docs/agent-transfer.md):
// which of them someone may take out, and how they come in. Only what that person
// sees today goes, and nobody is told of the rest. Here each channel is a new one,
// closed, with whoever imports alone in it, and each routine is theirs and off.
import { randomUUID } from "node:crypto";

import { and, asc, eq, inArray, or } from "drizzle-orm";
import type { PoolClient } from "pg";

import type {
  AgentFileChannel,
  AgentFileRoutine,
  AgentFileStays,
} from "../../shared/agent-transfer";
import { AGENT_FILE } from "../../shared/agent-transfer";
import { missingFor, refuseAgent } from "../../shared/agents";
import type { AgentRecord } from "../../shared/agents";
import { freeChannelName } from "../../shared/free-names";
import { L } from "../../shared/lang";
import type { Conversation, Person } from "../../shared/types";
import { isAdmin } from "../policy-people";
import { permissionsIn } from "./administration";
import { routineWork, stayingBy, tooMuchTeam } from "./agent-transfer-format";
import type {
  AgentsRead,
  FileChannel,
  FileRoutine,
  Staying,
} from "./agent-transfer-format";
import { ownerIdIn, presentPerson, reserveDm } from "./agents";
import { systemLine } from "./channel-keeper";
import { makeChannel } from "./channels";
import { conversationAt, conversationEvents } from "./chat";
import type { ChatDelivery } from "./chat";
import { drizzleOn } from "./drizzle";
import { sees } from "./opening";
import { insertRoutine, routinesFor } from "./routines";
import { conversationPeople, conversations, routines } from "./schema";

// What goes, or what would come in. `closed`: only on the way out.
export interface AgentTeam {
  channels: (FileChannel & { closed?: true; was?: string })[];
  routines: FileRoutine[];
  stays: AgentFileStays[];
}
export const NO_TEAM: AgentTeam = { channels: [], routines: [], stays: [] };

interface Place {
  // Who reads it, as far as the rule of who sees a conversation asks.
  conversation: Conversation;
  row: Pick<
    typeof conversations.$inferSelect,
    | "agentIds"
    | "answers"
    | "archived"
    | "closed"
    | "label"
    | "leadAgentId"
    | "name"
    | "threads"
    | "topic"
  >;
}

// The channels this person reads and their private conversations with agents,
// oldest first.
async function placesOf(c: PoolClient, person: Person): Promise<Place[]> {
  const ownerId = await ownerIdIn(c);
  const rows = await drizzleOn(c)
    .select({
      agentIds: conversations.agentIds,
      answers: conversations.answers,
      archived: conversations.archived,
      closed: conversations.closed,
      id: conversations.id,
      joined: conversationPeople.joinedAt,
      kind: conversations.kind,
      label: conversations.label,
      leadAgentId: conversations.leadAgentId,
      name: conversations.name,
      owner: conversations.owner,
      threads: conversations.threads,
      topic: conversations.topic,
    })
    .from(conversations)
    .leftJoin(
      conversationPeople,
      and(
        eq(conversationPeople.conversationId, conversations.id),
        eq(conversationPeople.personId, person.id)
      )
    )
    .where(
      and(
        eq(conversations.pair, false),
        or(
          eq(conversations.kind, "channel"),
          eq(conversations.owner, person.id)
        )
      )
    )
    .orderBy(asc(conversations.createdAt), asc(conversations.id));
  return rows.flatMap(({ id, joined, kind, owner, ...row }) => {
    const conversation: Conversation = {
      id,
      kind,
      members: row.agentIds,
      name: row.name,
      ...(owner === null ? {} : { owner }),
      ...(row.closed
        ? { people: joined === null ? [] : [{ id: person.id, since: joined }] }
        : {}),
    };
    return sees(person, conversation, ownerId) ? [{ conversation, row }] : [];
  });
}

// What these agents have that this person sees, by the rule of the screens where
// they are. A channel goes with the routines that answer in it, asked for or not.
// Another agent of it isn't said, and neither is its lead when it stays.
export async function teamOf(
  c: PoolClient,
  person: Person,
  going: readonly AgentRecord[],
  asked: { channels: boolean; routines: boolean }
): Promise<AgentTeam> {
  const handles = new Map(going.map(({ handle, id }) => [id, handle]));
  const seen = asked.routines ? await routinesFor(c, person.id) : [];
  const theirs = seen.filter((r) => handles.has(r.agentId));
  const working = new Set(theirs.map((r) => r.conversationId));
  const all = await placesOf(c, person);
  const places = new Map(
    all
      .filter(
        ({ conversation: { id }, row }) =>
          !row.archived &&
          (working.has(id) ||
            (asked.channels &&
              row.agentIds.some((agent) => handles.has(agent))))
      )
      .map((place) => [place.conversation.id, place])
  );
  const taken: string[] = [];
  const channels = new Map(
    [...places].flatMap(([id, { conversation, row }]) => {
      if (conversation.kind !== "channel") {
        return [];
      }
      const key = freeChannelName(row.name, taken);
      taken.push(key);
      const lead = handles.get(row.leadAgentId ?? "");
      const answers =
        row.answers === "lead" && lead === undefined ? null : row.answers;
      const channel: AgentTeam["channels"][number] = {
        agents: row.agentIds.flatMap((agent) => handles.get(agent) ?? []),
        ...(answers === null ? {} : { answers }),
        ...(row.closed ? { closed: true } : {}),
        key,
        label: row.label ?? "",
        ...(lead === undefined ? {} : { lead }),
        name: key,
        threads: row.threads,
        topic: row.topic ?? "",
      };
      return [[id, channel]] as const;
    })
  );
  const staying: Staying[] = [];
  const work = theirs.flatMap((r): FileRoutine[] => {
    const place = places.get(r.conversationId);
    const agent = handles.get(r.agentId);
    const clean = routineWork(r.name, r.prompt, r.schedule);
    if (place === undefined || agent === undefined || clean === undefined) {
      staying.push({ name: r.name, why: "unfit" });
      return [];
    }
    const channel = channels.get(r.conversationId);
    return [
      {
        agent,
        ...(channel === undefined ? {} : { channel: channel.key }),
        ...clean,
        shared: r.scope === "channel",
      },
    ];
  });
  if (
    channels.size > AGENT_FILE.channels ||
    work.length > AGENT_FILE.routines
  ) {
    tooMuchTeam();
  }
  return {
    channels: [...channels.values()],
    routines: work,
    stays: stayingBy(staying),
  };
}

// The names a new channel can't have. `settled`: at the import, under their lock,
// every one counts, as when someone makes a channel by hand. A preview counts only
// the ones this person reads: it keeps nothing, and could be asked for one name
// after another to learn which closed channels there are.
async function takenNames(
  c: PoolClient,
  person: Person,
  settled: boolean
): Promise<string[]> {
  if (!settled) {
    const places = await placesOf(c, person);
    return places
      .filter(({ conversation }) => conversation.kind === "channel")
      .map(({ row }) => row.name);
  }
  const rows = await drizzleOn(c)
    .select({ name: conversations.name })
    .from(conversations)
    .where(eq(conversations.kind, "channel"));
  return rows.map(({ name }) => name);
}

// What of the file's this person may have here now: a channel, for whoever creates
// them, and a routine, for whoever calls an agent where it answers. A channel's own
// routine is for whoever administers.
export async function plannedTeam(
  c: PoolClient,
  person: Person,
  file: AgentsRead,
  settled: boolean
): Promise<AgentTeam> {
  const held = await permissionsIn(c, person.id);
  const creates = held.includes("create_channels");
  const why = ({
    channel,
    shared,
  }: FileRoutine): Staying["why"] | undefined => {
    if (channel !== undefined && !creates) {
      return "no-channels";
    }
    if (missingFor(channel === undefined ? "dm" : "channel", held).length > 0) {
      return "no-routines";
    }
    return shared && !isAdmin(person) ? "shared" : undefined;
  };
  const taken = await takenNames(c, person, settled);
  const channels = (creates ? file.channels : []).map((channel) => {
    const name = freeChannelName(channel.name, taken);
    taken.push(name);
    return {
      ...channel,
      name,
      ...(name === channel.name ? {} : { was: channel.name }),
    };
  });
  const staying = [
    ...(creates
      ? []
      : file.channels.map(({ name }): Staying => ({
          name: `#${name}`,
          why: "no-channels",
        }))),
    ...file.routines.flatMap((routine): Staying[] => {
      const reason = why(routine);
      return reason === undefined ? [] : [{ name: routine.name, why: reason }];
    }),
  ];
  return {
    channels,
    routines: file.routines.filter((routine) => why(routine) === undefined),
    stays: [...file.stays, ...stayingBy(staying)],
  };
}

// For a page: the agents by name, and each channel by the name it has there.
// `names`: of the agents, by what the file calls each.
export function shownTeam(
  { channels, routines: work, stays }: AgentTeam,
  names: ReadonlyMap<string, string>
): {
  channels: AgentFileChannel[];
  routines: AgentFileRoutine[];
  stays: AgentFileStays[];
} {
  const nameOf = (key: string): string => names.get(key) ?? key;
  const channelNames = new Map(channels.map(({ key, name }) => [key, name]));
  return {
    channels: channels.map((ch) => ({
      agents: ch.agents.map(nameOf),
      ...(ch.answers === undefined ? {} : { answers: ch.answers }),
      ...(ch.closed === undefined ? {} : { closed: ch.closed }),
      label: ch.label,
      ...(ch.lead === undefined ? {} : { lead: nameOf(ch.lead) }),
      name: ch.name,
      threads: ch.threads,
      topic: ch.topic,
      ...(ch.was === undefined ? {} : { was: ch.was }),
    })),
    routines: work.map((r) => ({
      agent: nameOf(r.agent),
      ...(r.channel === undefined
        ? {}
        : { channel: channelNames.get(r.channel) ?? r.channel }),
      name: r.name,
      prompt: r.prompt,
      schedule: r.schedule,
      shared: r.shared,
    })),
    stays,
  };
}

export interface TeamMade {
  channels: string[];
  // By conversation, for the queue of each.
  out: { events: ChatDelivery[]; id: string }[];
  routines: string[];
}

// The planned ones, in the import's transaction, after their agents are in. An
// agent in test can't be fixed in a channel, so each comes in with none, and a line
// in it says who to put there once released: only then do the routines that answer
// in it show, still off (`visible` in routines.ts).
export async function bringTeam(
  c: PoolClient,
  personId: string,
  { channels, routines: work }: AgentTeam,
  agents: ReadonlyMap<string, { id: string; name: string }>,
  now: number
): Promise<TeamMade> {
  // Read again: the agents that just came in are theirs to see.
  const person =
    (await presentPerson(c, personId)) ?? refuseAgent("not-allowed");
  const agentAt = (key: string): { id: string; name: string } =>
    agents.get(key) ?? refuseAgent("invalid");
  const out: TeamMade["out"] = [];
  const rooms = new Map<string, string>();
  /* oxlint-disable no-await-in-loop -- a transaction runs one query at a time */
  for (const { answers, key, label, name, threads, topic, ...ch } of channels) {
    const made = await makeChannel(
      c,
      person,
      {
        label,
        name,
        people: [],
        threads,
        topic,
        ...(answers === undefined || answers === "lead" ? {} : { answers }),
      },
      now
    );
    rooms.set(key, made.id);
    if (ch.agents.length > 0) {
      const names = ch.agents.map((agent) => agentAt(agent).name).join(", ");
      const text = [
        L("core.agentTransfer.channelCameIn", { names }),
        ...(work.some(({ channel }) => channel === key)
          ? [L("core.agentTransfer.channelRoutines")]
          : []),
      ].join(" ");
      const message = await systemLine(c, made.id, text, now);
      made.events.push({ event: { message, type: "message" }, to: person.id });
    }
    out.push({ events: made.events, id: made.id });
  }
  const dms = new Map<string, string>();
  const rows: string[] = [];
  for (const { agent, channel, name, prompt, schedule, shared } of work) {
    const agentId = agentAt(agent).id;
    if (channel === undefined && !dms.has(agentId)) {
      const { id } = await reserveDm(c, person, agentId, randomUUID(), now);
      dms.set(agentId, id);
      const dm = (await conversationAt(c, id)) ?? refuseAgent("invalid");
      out.push({ events: await conversationEvents(c, dm, [person]), id });
    }
    const conversationId =
      channel === undefined ? dms.get(agentId) : rooms.get(channel);
    const { id } = await insertRoutine(
      drizzleOn(c),
      person.id,
      {
        agentId,
        conversationId: conversationId ?? refuseAgent("invalid"),
        // Whatever the file says. Turning it on is a save, with the whole rule.
        enabled: false,
        name,
        prompt,
        schedule,
        scope: shared ? "channel" : "me",
      },
      now
    );
    rows.push(id);
  }
  /* oxlint-enable no-await-in-loop */
  return { channels: [...rooms.values()], out, routines: rows };
}

// How many of these are still here.
export async function teamLeftOf(
  c: PoolClient,
  made: readonly string[]
): Promise<{ channels: number; routines: number }> {
  const db = drizzleOn(c);
  return {
    channels: await db.$count(
      conversations,
      inArray(conversations.id, [...made])
    ),
    routines: await db.$count(routines, inArray(routines.id, [...made])),
  };
}
