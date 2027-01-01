// The channels an agent is fixed in, the skills it uses and what it may do with
// each connected service, as its page changes them (components/AgentPicks.tsx,
// #286). Each one changed and not saved is a key among the page's edits
// (agent-edits.ts). Who may change what is the server's rule, asked here as the
// channel's window, the Skills page and People and roles ask it: what this person
// may not change is only shown, and a channel they don't see never reaches this
// page.
import { isConnectionLevel } from "../../shared/connections";
import type { ConnectionLevel, ConnectionView } from "../../shared/connections";
import { placeOf } from "../../shared/destinations";
import { isReleased, lastFollowerError } from "../../shared/types";
import type { Agent, Skill } from "../../shared/types";
import { answersAlone } from "./components/ChannelAnswers";
import { NoAnswer } from "./rpc-errors";
import { serves } from "./served";
import {
  agentById,
  canEditChannel,
  getState,
  keepSkill,
  reportAdmin,
  saveSkill,
  setChannelMembers,
  setServiceLevel,
} from "./store";
import type { State } from "./store";

// A channel or a skill has the agent or not. A service has one of three levels,
// so it keeps the level itself.
type SwitchKey = `channel:${string}` | `skill:${string}`;
type ServiceKey = `service:${string}`;
export type PickKey = ServiceKey | SwitchKey;
export type Picks = Partial<Record<ServiceKey, ConnectionLevel>> &
  Partial<Record<SwitchKey, boolean>>;
export type Picked = [PickKey, ConnectionLevel | boolean];

export interface PickRow {
  // It is in this channel, and without it no agent answers there without an @.
  answersAlone: boolean;
  // Everyone has it, so it can't be given to one agent or taken from it.
  everyone: boolean;
  id: string;
  key: SwitchKey;
  // No other agent is left there: an empty list would open the skill to all.
  last: boolean;
  may: boolean;
  name: string;
  on: boolean;
}

export interface ServiceRow {
  id: string;
  key: ServiceKey;
  may: boolean;
  name: string;
  // What it may do there.
  on: ConnectionLevel;
  // No agent uses it until someone sees to it.
  stopped: boolean;
}
export type AnyRow = PickRow | ServiceRow;

export type Seen = Pick<
  State,
  "agents" | "conversations" | "people" | "services" | "skills" | "you"
>;

export const isService = (key: string): key is ServiceKey =>
  key.startsWith("service:");

export const isPick = (key: string): key is PickKey =>
  isService(key) || key.startsWith("channel:") || key.startsWith("skill:");

// Only what its kind of thing can be set to.
export const picksOf = (edits: object): Picked[] =>
  Object.entries(edits).flatMap(([key, on]: [string, unknown]): Picked[] => {
    if (isService(key)) {
      return isConnectionLevel(on) ? [[key, on]] : [];
    }
    return isPick(key) && typeof on === "boolean" ? [[key, on]] : [];
  });

export const asPicks = (some: Picked[]): Picks => {
  const picks: Picks = {};
  for (const [key, on] of some) {
    Object.assign(picks, { [key]: on });
  }
  return picks;
};

export const channelRows = (
  s: Pick<Seen, "agents" | "conversations" | "people" | "you">,
  agent: Agent
): PickRow[] => {
  // The server fixes no agent in test or archived in a channel.
  const open = isReleased(agent) && serves("setChannelMembers");
  return s.conversations.flatMap((c): PickRow[] => {
    if (c.kind !== "channel" || c.pair === true || c.archived === true) {
      return [];
    }
    const on = c.members.includes(agent.id);
    const may = open && canEditChannel(s, c);
    return on || may
      ? [
          {
            answersAlone: on && answersAlone(s, c, agent.id),
            everyone: false,
            id: c.id,
            key: `channel:${c.id}`,
            last: false,
            may,
            name: `#${c.name}`,
            on,
          },
        ]
      : [];
  });
};

export const skillRows = (
  s: Pick<Seen, "agents" | "people" | "skills" | "you">,
  agent: Agent
): PickRow[] => {
  const open = !agent.archived && serves("saveSkill") && reportAdmin(s);
  // Who is still here, as the Skills page counts them.
  const here = new Set(
    s.agents.filter((a) => a.deleted !== true).map((a) => a.id)
  );
  return s.skills.flatMap((k): PickRow[] => {
    const everyone = k.agents.length === 0;
    // One in test has only what names it, until its release.
    const on = everyone ? agent.testing !== true : k.agents.includes(agent.id);
    const may = open && !everyone;
    return k.state === "active" && (on || may)
      ? [
          {
            answersAlone: false,
            everyone,
            id: k.id,
            key: `skill:${k.id}`,
            last:
              on &&
              !everyone &&
              !k.agents.some((id) => id !== agent.id && here.has(id)),
            may,
            name: k.name,
            on,
          },
        ]
      : [];
  });
};

// Its sign-in ended or waits for a check, or the team's list leaves it out. One
// left out only where its sign-in is renewed still works.
const isStopped = (c: ConnectionView): boolean =>
  c.state !== "ready" ||
  (c.blocked?.includes(placeOf(new URL(c.origin))) ?? false);

// Nobody else is told of a connector, nor asks what is connected.
export const seesServices = (s: Pick<Seen, "people" | "you">): boolean =>
  serves("connections") && reportAdmin(s);

// Undefined while nobody knows what is connected.
export const serviceRows = (
  s: Pick<Seen, "people" | "services" | "you">,
  agent: Agent
): ServiceRow[] | undefined => {
  if (!seesServices(s)) {
    return [];
  }
  const may = !agent.archived && serves("setConnectionAccess");
  return s.services?.flatMap((c): ServiceRow[] => {
    const on = c.access.find((a) => a.agentId === agent.id)?.level ?? "none";
    return on !== "none" || may
      ? [
          {
            id: c.id,
            key: `service:${c.id}`,
            may,
            name: c.name,
            on,
            stopped: isStopped(c),
          },
        ]
      : [];
  });
};

const rowsOf = (s: Seen, agent: Agent): PickRow[] => [
  ...channelRows(s, agent),
  ...skillRows(s, agent),
];

// Whether the server has it so. One that isn't here has the agent no more, but of
// a service nobody can tell before what is connected came.
export const hasPick = (s: Seen, agent: Agent, [key, on]: Picked): boolean => {
  if (isService(key)) {
    const service = s.services?.find((c) => `service:${c.id}` === key);
    const access = service?.access.find((a) => a.agentId === agent.id);
    return s.services !== null && (access?.level ?? "none") === on;
  }
  return (rowsOf(s, agent).find((row) => row.key === key)?.on ?? false) === on;
};

const seenRows = (agent: Agent, s: Seen): AnyRow[] => [
  ...rowsOf(s, agent),
  ...(serviceRows(s, agent) ?? []),
];

const asSeen = (rows: AnyRow[]): Picks =>
  asPicks(rows.map((row) => [row.key, row.on]));

// What the server has now, of what this person may change.
export const picksNow = (agent: Agent, s: Seen = getState()): Picks =>
  asSeen(seenRows(agent, s).filter((row) => row.may));

// And of all they see. One that isn't here is not known: the skills leave the page
// while they are read again, and what is connected comes after the rest.
export const picksSeen = (agent: Agent, s: Seen = getState()): Picks =>
  asSeen(seenRows(agent, s));

const skillWith = async (
  k: Skill,
  agentId: string,
  on: boolean
): Promise<void> => {
  const { body, description, id, name } = k;
  const others = k.agents.filter((a) => a !== agentId);
  const agents = on ? [...others, agentId] : others;
  // The revision this list came from: the server refuses it over another one.
  keepSkill(
    await saveSkill({ agents, body, description, id, name }, k.updatedAt)
  );
};

// The whole of it is what was picked, so it goes even when the page doesn't know
// what is there now: it says so beside it when it does.
const sendLevel = async (
  agentId: string,
  key: ServiceKey,
  level: ConnectionLevel
): Promise<boolean> => {
  const s = getState();
  const agent = agentById(s, agentId);
  if (
    agent === undefined ||
    agent.archived ||
    !serves("setConnectionAccess") ||
    !reportAdmin(s)
  ) {
    return false;
  }
  await setServiceLevel(key.slice("service:".length), agentId, level);
  return true;
};

// What someone else changed since the click stays: a channel gets only this
// agent, in or out, and a skill its list as the server said it last, right
// before it goes. False when there is nothing here to send it to: the skills
// leave the page for a moment whenever they are read again (syncSkills in
// store.ts), and it may no longer be theirs to change.
const sendSwitch = async (
  agentId: string,
  key: SwitchKey,
  on: boolean,
  again: boolean
): Promise<boolean> => {
  const s = getState();
  const agent = agentById(s, agentId);
  const row = agent && rowsOf(s, agent).find((r) => r.key === key);
  if (agent === undefined || row === undefined) {
    return false;
  }
  if (row.on === on && !again) {
    return true;
  }
  if (!row.may) {
    return false;
  }
  const channel = s.conversations.find((c) => `channel:${c.id}` === key);
  if (channel !== undefined) {
    await setChannelMembers(
      channel.id,
      on ? { add: [agentId] } : { remove: [agentId] }
    );
    return true;
  }
  // Someone took the others off after the click.
  if (row.last && !on) {
    throw new Error(lastFollowerError(agent.name, row.name));
  }
  const skill = s.skills.find((k) => k.id === row.id);
  if (skill === undefined) {
    return false;
  }
  await skillWith(skill, agentId, on);
  return true;
};

const sendPick = async (
  agentId: string,
  [key, on]: Picked,
  again: boolean
): Promise<boolean> => {
  if (isService(key)) {
    return isConnectionLevel(on) && (await sendLevel(agentId, key, on));
  }
  return typeof on === "boolean" && (await sendSwitch(agentId, key, on, again));
};

export interface PicksAnswer {
  // What is not here nor in `failed` never left, and is still to save.
  done: Picks;
  failed: { error: unknown; key: PickKey }[];
  // The network went with this one, which may be saved, and the rest never left.
  lost?: PickKey;
}

// One at a time: a refusal keeps only its own from being saved. What an earlier
// save got no answer for (`unanswered`) goes even if it seems to change nothing.
export const sendPicks = async (
  agentId: string,
  picks: Picked[],
  unanswered: Picks
): Promise<PicksAnswer> => {
  const answer: PicksAnswer = { done: {}, failed: [] };
  for (const pick of picks) {
    const [key] = pick;
    try {
      // oxlint-disable-next-line no-await-in-loop -- in turn, so a lost network ends it at the first
      if (await sendPick(agentId, pick, Object.hasOwn(unanswered, key))) {
        Object.assign(answer.done, asPicks([pick]));
      }
    } catch (error) {
      answer.failed.push({ error, key });
      if (error instanceof NoAnswer) {
        answer.lost = key;
        break;
      }
    }
  }
  return answer;
};
