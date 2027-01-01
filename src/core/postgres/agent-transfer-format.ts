// The text of an agents file, written and read without a database
// (docs/agent-transfer.md). Writing names each field that goes, so a column added
// to an agent, a skill, a channel or a routine later stays home until someone adds
// it here. Reading takes the file for what it is, text from anywhere: each value
// passes the rules of what is made here, and nothing in it is a path, an id or an
// address.
import { AGENT_FILE, AGENT_FILE_STAYS } from "../../shared/agent-transfer";
import type {
  AgentFileLeft,
  AgentFileOut,
  AgentFilePreview,
  AgentFileStays,
} from "../../shared/agent-transfer";
import {
  AGENT_LIMITS,
  AgentRefusal,
  colorOf,
  HANDLE,
  handleFrom,
} from "../../shared/agents";
import type { AgentLook, AgentRecord } from "../../shared/agents";
import { L } from "../../shared/lang";
import { cleanName } from "../../shared/names";
import { CHANNEL_ANSWERS, channelName } from "../../shared/types";
import type {
  ChannelAnswers,
  RoutineInput,
  Schedule,
  Skill,
} from "../../shared/types";
import { isRecord } from "../ai/service";
import { identityOf } from "./agent-identity";
import type { Identity } from "./agent-identity";
import { Refusal } from "./refusal";
import { cleanRoutine } from "./routine-rules";
import { skillName, skillRecipe } from "./skills";

const FORMAT = "popos-agents";
// The second one adds the routines and the channels. A file with neither is still
// of the first, which an installation from before them reads.
const VERSION = 1;
const TEAM_VERSION = 2;
const FILE_FIELDS = ["agents", "format", "skills", "version"];
const TEAM_FIELDS = [...FILE_FIELDS, "channels", "routines"];
const AGENT_FIELDS = [
  "effort",
  "handle",
  "instructions",
  "look",
  "name",
  "role",
];
const SKILL_FIELDS = ["agents", "body", "description", "name"];
const CHANNEL_FIELDS = [
  "agents",
  "answers",
  "label",
  "lead",
  "name",
  "threads",
  "topic",
];
const ROUTINE_FIELDS = [
  "agent",
  "channel",
  "name",
  "prompt",
  "schedule",
  "shared",
];
const SCHEDULE_FIELDS = ["date", "days", "monthDay", "once", "time", "times"];
// The most a channel here has of each (rpc-shapes.ts).
const CHANNEL_TEXT = { label: 200, topic: 500 } as const;
// Times that no rule refuses, to tell what is wrong with a routine.
const DAILY: Schedule = { days: [0], time: "00:00" };
const IDENTITY = ["effort", "instructions", "look", "role"] as const;
const FALLBACK_HANDLE = "agent";

// `key`: what the file's skills call it by. `look`: a color at least, so that a
// preview shows the one it will have.
export interface FileAgent extends Identity {
  handle: string;
  key: string;
  look: AgentLook;
  name: string;
}

// `agents`: keys, one at least.
export type FileSkill = Pick<Skill, "agents" | "body" | "description" | "name">;

// `key`: what the file's routines call it by. `agents` and `lead`: keys. The lead
// is one of the agents.
export interface FileChannel {
  agents: string[];
  answers?: ChannelAnswers;
  key: string;
  label: string;
  lead?: string;
  name: string;
  threads: boolean;
  topic: string;
}

// `agent` and `channel`: keys. The agent is one of the channel's. Without a
// channel, it answers in the private conversation.
export interface FileRoutine {
  agent: string;
  channel?: string;
  name: string;
  prompt: string;
  schedule: Schedule;
  shared: boolean;
}

// `left`: what the file has that an import may not bring. `stays`: what of its
// routines and channels can't come, whoever asks.
// `from` and `out`: of the package of another app (agent-transfer-openclaw.ts).
export interface AgentsRead {
  agents: FileAgent[];
  channels: FileChannel[];
  from?: AgentFilePreview["from"];
  left: AgentFileLeft[];
  out?: AgentFileOut[];
  routines: FileRoutine[];
  skills: FileSkill[];
  stays: AgentFileStays[];
}

// One that stays: what its list calls it, and why.
export interface Staying {
  name: string;
  why: AgentFileStays["why"];
}

export const refuse = (
  key: string,
  values?: Record<string, number | string>
): never => {
  throw new Refusal(L(key, { ...values }));
};
export const cut = (text: string, most: number): string =>
  text
    .slice(0, most)
    .replace(/\p{Cs}$/u, "")
    .trim();
// Of what goes on one line, the most that is cleaned: marks piled on one letter take
// the square of how many they are, and no name here is near as long.
const LINE_MOST = 2000;
const short = (text: string): string =>
  text.length > LINE_MOST ? cut(text, LINE_MOST) : text;
// What the file calls something, inside a sentence of the app.
const quoted = (text: string): string => cut(cleanName(short(text)), 40);
// A refusal that says a name the file has, for the page. `unnamed`: the same words
// without it, for a command that repeats nothing of the file.
export class NamingRefusal extends Refusal {
  readonly unnamed: string;
  constructor(message: string, unnamed: string) {
    super(message);
    this.unnamed = unnamed;
  }
}
export const refuseNaming = (
  key: string,
  what: "name" | "part",
  text: string
): never => {
  throw new NamingRefusal(
    L(key, { [what]: quoted(text) }),
    L(key, { [what]: "(not shown)" })
  );
};
const broken = (): never => refuse("core.agentTransfer.broken");
export const badAgent = (n: number, part: string): never =>
  refuse("core.agentTransfer.badAgent", { n, part });
export const badSkill = (n: number, part: string): never =>
  refuse("core.agentTransfer.badSkill", { n, part });
const badChannel = (n: number, part: string): never =>
  refuse("core.agentTransfer.badChannel", { n, part });
const badRoutine = (n: number, part: string): never =>
  refuse("core.agentTransfer.badRoutine", { n, part });

export const tooMany = (): never =>
  refuse("core.agentTransfer.tooMany", {
    agents: AGENT_FILE.agents,
    skills: AGENT_FILE.skills,
  });
export const tooMuchTeam = (): never =>
  refuse("core.agentTransfer.tooMuchTeam", {
    channels: AGENT_FILE.channels,
    routines: AGENT_FILE.routines,
  });
export const tooLong = (): never => refuse("shared.agentTransfer.tooLong");

// By reason, in the order of the list, each name once.
export const stayingBy = (all: readonly Staying[]): AgentFileStays[] =>
  AGENT_FILE_STAYS.flatMap((why) => {
    const names = all.filter((one) => one.why === why).map(({ name }) => name);
    return names.length === 0 ? [] : [{ names: [...new Set(names)], why }];
  });

// What may have been written on several lines, on one.
export const oneLine = (value: unknown): string =>
  typeof value === "string"
    ? cleanName(short(seenText(value).replaceAll(/\s+/gu, " ")))
    : "";

// A routine's name, request and times by the rule of one made here, or nothing
// when it breaks it. The rest of that rule is of a person and a place, asked when
// they are known. It is off, so a date that passed is no reason to refuse it. The
// name is measured as it is read, which can make it longer: one that fits here and
// wouldn't fit there stays, instead of having the whole file refused.
export function routineWork(
  name: unknown,
  prompt: unknown,
  schedule: unknown
): Pick<RoutineInput, "name" | "prompt" | "schedule"> | undefined {
  if (typeof prompt !== "string" || !isRecord(schedule)) {
    return undefined;
  }
  try {
    const clean = cleanRoutine(
      {
        agentId: "agent",
        conversationId: "conversation",
        enabled: false,
        name: oneLine(name),
        prompt: seenText(prompt),
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the rule checks each part of it
        schedule: schedule as unknown as Schedule,
      },
      0
    );
    return { name: clean.name, prompt: clean.prompt, schedule: clean.schedule };
  } catch (error) {
    if (error instanceof Refusal) {
      return undefined;
    }
    throw error;
  }
}

// ---------- Writing ----------

const lookToFile = ({
  avatar,
  avatarFinish,
  color,
  customColor,
}: AgentLook): AgentLook => ({
  ...(avatar === undefined ? {} : { avatar }),
  ...(avatarFinish === undefined ? {} : { avatarFinish }),
  color,
  ...(customColor === undefined ? {} : { customColor }),
});

const scheduleToFile = ({
  date,
  days,
  monthDay,
  once,
  time,
  times,
}: Schedule): Schedule => ({
  ...(date === undefined ? {} : { date }),
  days,
  ...(monthDay === undefined ? {} : { monthDay }),
  ...(once === undefined ? {} : { once }),
  time,
  ...(times === undefined ? {} : { times }),
});

interface FileTeam {
  channels: readonly FileChannel[];
  routines: readonly FileRoutine[];
}
const NO_FILE_TEAM: FileTeam = { channels: [], routines: [] };

// `skills`: with the ids of their agents, or none when every agent has them. The
// file says which of its own agents use each, and nothing of the others.
// `team`: channels and routines of these agents, by their handles.
export function writeAgentFile(
  agents: readonly AgentRecord[],
  skills: readonly FileSkill[],
  team: FileTeam = NO_FILE_TEAM
): string {
  const hasTeam = team.channels.length + team.routines.length > 0;
  const text = JSON.stringify(
    {
      agents: agents.map((a) => ({
        effort: a.effort ?? "low",
        handle: a.handle,
        instructions: a.instructions,
        look: lookToFile({ color: colorOf(a.id), ...a.look }),
        name: a.name,
        role: a.role ?? "",
      })),
      ...(hasTeam
        ? {
            channels: team.channels.map((ch) => ({
              agents: ch.agents,
              ...(ch.answers === undefined ? {} : { answers: ch.answers }),
              label: ch.label,
              ...(ch.lead === undefined ? {} : { lead: ch.lead }),
              name: ch.key,
              threads: ch.threads,
              topic: ch.topic,
            })),
          }
        : {}),
      format: FORMAT,
      ...(hasTeam
        ? {
            routines: team.routines.map((r) => ({
              agent: r.agent,
              ...(r.channel === undefined ? {} : { channel: r.channel }),
              name: r.name,
              prompt: r.prompt,
              schedule: scheduleToFile(r.schedule),
              shared: r.shared,
            })),
          }
        : {}),
      skills: skills.map((k) => ({
        agents: agents
          .filter((a) => k.agents.length === 0 || k.agents.includes(a.id))
          .map((a) => a.handle),
        body: k.body,
        description: k.description,
        name: k.name,
      })),
      version: hasTeam ? TEAM_VERSION : VERSION,
    },
    null,
    2
  );
  return text.length > AGENT_FILE.text ? tooLong() : text;
}

// ---------- Reading ----------

// Whoever imports reads the text before it comes in, so it may hold nothing they
// can't see: controls, direction marks, blanks of no width, tags, the place of an
// object that isn't there. The joiners and the selectors that emoji and scripts
// need stay, but not enough of them together to spell a message.
const UNSEEN =
  /(?!\t|\n|\u200C|\u200D|\uFE0E|\uFE0F)[\p{Cc}\p{Default_Ignorable_Code_Point}\uFFF9-\uFFFC]/gu;
const JOINED = /(?:\u200C|\u200D|\uFE0E|\uFE0F){3,}/gu;
// What leaves a place empty: every space, the two signs drawn as nothing, what
// Unicode gives to no character, and what stays of the above. Many together, in
// a line or as lines of their own, would leave what comes after them out of
// sight.
const EMPTY = String.raw`(?:[\t\p{Zs}\p{Cn}\u2800\u{1D159}]|\u200C|\u200D|\uFE0E|\uFE0F)`;
const EMPTY_LINE = new RegExp(`^${EMPTY}+$`, "gmu");
const LONG_GAP = new RegExp(`${EMPTY}{80,}`, "gu");
export const seenText = (text: string): string =>
  text
    .replaceAll(/\r\n?|\u2028|\u2029/gu, "\n")
    .replaceAll(UNSEEN, "")
    .replaceAll(JOINED, "")
    .replaceAll(LONG_GAP, " ")
    .replaceAll(EMPTY_LINE, "")
    .replaceAll(/\n{4,}/gu, "\n\n\n");

const parsed = (text: string): Record<string, unknown> => {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return broken();
  }
  return isRecord(value) ? value : broken();
};

// `last`: the newest that this kind of file has.
const checkVersion = (version: unknown, last: number): void => {
  if (version === VERSION || version === last) {
    return;
  }
  if (typeof version === "number" && version > last) {
    refuse("core.agentTransfer.newer");
  }
  broken();
};

const onlyFields = (
  value: unknown,
  fields: readonly string[]
): Record<string, unknown> => {
  const record = isRecord(value) ? value : broken();
  const extra = Object.keys(record).find((key) => !fields.includes(key));
  return extra === undefined
    ? record
    : refuseNaming("core.agentTransfer.unknownPart", "part", extra);
};

const listOf = (
  value: unknown,
  most: number,
  over: () => never = tooMany
): unknown[] => {
  const list = Array.isArray(value) ? value : broken();
  return list.length > most ? over() : list;
};

const oneName = (value: unknown): string =>
  typeof value === "string" ? cleanName(short(value)) : "";

// `undefined` for what an agent here could not have.
export const identityPart = (
  part: keyof Identity,
  value: unknown
): Partial<Identity> | undefined => {
  try {
    return { [part]: identityOf({ [part]: value })[part] };
  } catch (error) {
    if (error instanceof AgentRefusal) {
      return undefined;
    }
    throw error;
  }
};

function agentFrom(value: unknown, n: number): FileAgent {
  const a = onlyFields(value, AGENT_FIELDS);
  const name = oneName(a.name);
  if (name === "" || name.length > AGENT_LIMITS.name) {
    badAgent(n, "name");
  }
  const handle =
    typeof a.handle === "string" && HANDLE.test(a.handle)
      ? a.handle
      : badAgent(n, "handle");
  const instructions =
    typeof a.instructions === "string"
      ? seenText(a.instructions)
      : badAgent(n, "instructions");
  const role = typeof a.role === "string" ? short(a.role) : a.role;
  const said: Record<string, unknown> = { ...a, instructions, role };
  const identity = identityOf({});
  for (const part of IDENTITY) {
    Object.assign(
      identity,
      identityPart(part, said[part]) ?? badAgent(n, part)
    );
  }
  const look = identity.look ?? { color: colorOf(handle) };
  return { ...identity, handle, key: handle, look, name };
}

export const skillFrom = (
  value: Record<string, unknown>,
  n: number,
  agents: string[]
): FileSkill => {
  const textOf = (part: "body" | "description" | "name"): string => {
    const written = value[part];
    const text = typeof written === "string" ? seenText(written).trim() : "";
    return text === "" ? badSkill(n, part) : text;
  };
  return skillRecipe({
    agents,
    body: textOf("body"),
    description: textOf("description"),
    name: skillName(short(textOf("name"))) || badSkill(n, "name"),
  });
};

// What a channel says of itself, on one line each.
const channelText = (
  value: Record<string, unknown>
): Pick<FileChannel, "label" | "topic"> => ({
  label: cut(oneLine(value.label), CHANNEL_TEXT.label),
  topic: cut(oneLine(value.topic), CHANNEL_TEXT.topic),
});

const answersOf = (value: unknown): ChannelAnswers | undefined =>
  CHANNEL_ANSWERS.find((one) => one === value);

function channelFrom(
  value: unknown,
  n: number,
  keys: ReadonlySet<string>
): FileChannel {
  const ch = onlyFields(value, CHANNEL_FIELDS);
  const key = typeof ch.name === "string" ? ch.name : badChannel(n, "name");
  const name = channelName(short(key)) || badChannel(n, "name");
  for (const part of ["label", "topic"] as const) {
    if (typeof ch[part] !== "string") {
      badChannel(n, part);
    }
  }
  const threads =
    typeof ch.threads === "boolean" ? ch.threads : badChannel(n, "threads");
  const agents = [...new Set(listOf(ch.agents, AGENT_FILE.agents))].map(
    (agent) =>
      typeof agent === "string" && keys.has(agent)
        ? agent
        : badChannel(n, "agents")
  );
  const answers = answersOf(ch.answers);
  if (ch.answers !== undefined && answers === undefined) {
    badChannel(n, "answers");
  }
  const lead = agents.find((agent) => agent === ch.lead);
  if ((answers === "lead") !== (lead !== undefined) || ch.lead !== lead) {
    badChannel(n, "lead");
  }
  return {
    agents,
    ...(answers === undefined ? {} : { answers }),
    key,
    ...channelText(ch),
    ...(lead === undefined ? {} : { lead }),
    name,
    threads,
  };
}

function routineFrom(
  value: unknown,
  n: number,
  keys: ReadonlySet<string>,
  channels: readonly FileChannel[]
): FileRoutine {
  const r = onlyFields(value, ROUTINE_FIELDS);
  const agent =
    typeof r.agent === "string" && keys.has(r.agent)
      ? r.agent
      : badRoutine(n, "agent");
  const channel = channels.find(
    ({ agents, key }) => key === r.channel && agents.includes(agent)
  );
  if (r.channel !== undefined && channel === undefined) {
    badRoutine(n, "channel");
  }
  // Only a channel has routines of its own.
  const shared =
    typeof r.shared === "boolean" && !(r.shared && channel === undefined)
      ? r.shared
      : badRoutine(n, "shared");
  const schedule = isRecord(r.schedule)
    ? r.schedule
    : badRoutine(n, "schedule");
  onlyFields(schedule, SCHEDULE_FIELDS);
  // One part at a time, to say which one is wrong.
  if (routineWork(r.name, "Work.", DAILY) === undefined) {
    badRoutine(n, "name");
  }
  if (routineWork(r.name, r.prompt, DAILY) === undefined) {
    badRoutine(n, "prompt");
  }
  const work =
    routineWork(r.name, r.prompt, schedule) ?? badRoutine(n, "schedule");
  return {
    agent,
    ...(channel === undefined ? {} : { channel: channel.key }),
    ...work,
    shared,
  };
}

export const checkOnce = (names: string[], key: string): void => {
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice !== undefined) {
    refuseNaming(key, "name", twice);
  }
};

// What only someone who is shown it may bring.
const teamLeft = (routines: boolean, channels: boolean): AgentFileLeft[] => [
  ...(routines ? (["routines"] as const) : []),
  ...(channels ? (["channels"] as const) : []),
];

function readOwn(text: string): AgentsRead {
  const raw = parsed(text);
  if (raw.format !== FORMAT) {
    refuse("core.agentTransfer.notOne");
  }
  checkVersion(raw.version, TEAM_VERSION);
  const hasTeam = raw.version === TEAM_VERSION;
  const file = onlyFields(raw, hasTeam ? TEAM_FIELDS : FILE_FIELDS);
  const agents = listOf(file.agents, AGENT_FILE.agents).map((a, i) =>
    agentFrom(a, i + 1)
  );
  const keys = new Set(agents.map((a) => a.key));
  const skills = listOf(file.skills, AGENT_FILE.skills).map((value, i) => {
    const k = onlyFields(value, SKILL_FIELDS);
    const of = listOf(k.agents, AGENT_FILE.agents).filter(
      (key): key is string => typeof key === "string" && keys.has(key)
    );
    // A skill of none would be a skill of everyone's (skills.ts).
    return of.length === 0 ||
      !Array.isArray(k.agents) ||
      of.length !== k.agents.length
      ? badSkill(i + 1, "agents")
      : skillFrom(k, i + 1, of);
  });
  const channels = hasTeam
    ? listOf(file.channels, AGENT_FILE.channels, tooMuchTeam).map((ch, i) =>
        channelFrom(ch, i + 1, keys)
      )
    : [];
  const routines = hasTeam
    ? listOf(file.routines, AGENT_FILE.routines, tooMuchTeam).map((r, i) =>
        routineFrom(r, i + 1, keys, channels)
      )
    : [];
  return {
    agents,
    channels,
    left: teamLeft(routines.length > 0, channels.length > 0),
    routines,
    skills,
    stays: [],
  };
}

// ---------- Tucano's team file ----------

// Markdown for a person, and the same team as JSON in a block of its own
// (src/core/team.ts). It has no list of what changed since: a field this reader
// doesn't know stays out, and what it knows and doesn't bring is said.
const OPENING = /```json (?:tucano-team|agent-desk-team)\n/u;
const EFFORTS: Record<string, string> = { max: "high", xhigh: "high" };

const listIn = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];
const holds = (value: unknown): boolean =>
  isRecord(value) && Object.keys(value).length > 0;

// A drawing this version can't show leaves the color, and then any color.
const tucanoLook = (a: Record<string, unknown>, key: string): AgentLook => {
  const { avatar, avatarFinish, color, customColor } = a;
  const looks = [{ avatar, avatarFinish, color, customColor }, { color }];
  for (const look of looks) {
    const read = identityPart("look", look);
    if (read?.look) {
      return read.look;
    }
  }
  return { color: colorOf(key) };
};

function tucanoAgent(value: unknown, n: number): FileAgent {
  const a = isRecord(value) ? value : broken();
  const name = cut(oneName(a.name), AGENT_LIMITS.name) || badAgent(n, "name");
  const key =
    typeof a.handle === "string" && a.handle !== ""
      ? a.handle
      : badAgent(n, "handle");
  const handle = [key.toLowerCase(), handleFrom(name)].find((h) =>
    HANDLE.test(h)
  );
  const effort = typeof a.effort === "string" ? a.effort : "";
  const instructions =
    typeof a.instructions === "string" ? seenText(a.instructions) : "";
  return {
    ...identityOf({}),
    ...identityPart("effort", EFFORTS[effort] ?? effort),
    ...(identityPart("instructions", instructions) ??
      badAgent(n, "instructions")),
    handle: handle ?? FALLBACK_HANDLE,
    key,
    look: tucanoLook(a, key),
    name,
    role: cut(oneName(a.role), AGENT_LIMITS.role),
  };
}

const tucanoLeft = (
  team: Record<string, unknown>,
  agents: Record<string, unknown>[]
): AgentFileLeft[] => {
  const left: [AgentFileLeft, boolean][] = [
    [
      "access",
      agents.some(
        (a) => holds(a.grants) || a.web !== false || a.computer === true
      ),
    ],
    ["models", agents.length > 0],
    ["routines", listIn(team.routines).length > 0],
    ["channels", listIn(team.channels).length > 0],
    [
      "structure",
      agents.some((a) =>
        [a.reportsTo, a.sectorName, a.sectorDoes, a.entry].some(Boolean)
      ),
    ],
  ];
  return left.flatMap(([what, there]) => (there ? [what] : []));
};

// Its channels, by the rules of the ones made here. One that breaks them stays, by
// its name, and refuses nothing else of the file.
function tucanoChannels(
  listed: unknown[],
  keys: ReadonlySet<string>,
  staying: Staying[]
): FileChannel[] {
  const channels: FileChannel[] = [];
  for (const [i, value] of listed.entries()) {
    const ch = isRecord(value) ? value : {};
    const key = typeof ch.name === "string" ? ch.name : "";
    const name = channelName(short(key));
    if (
      name === "" ||
      channels.length === AGENT_FILE.channels ||
      channels.some((other) => other.key === key)
    ) {
      staying.push({ name: `#${quoted(key) || i + 1}`, why: "unfit" });
    } else {
      const members = listIn(ch.members);
      channels.push({
        agents: [...keys].filter((agent) => members.includes(agent)),
        key,
        ...channelText(ch),
        name,
        threads: false,
      });
    }
  }
  return channels;
}

// One of its routines, or nothing for one that breaks the rules here.
function tucanoRoutine(
  r: Record<string, unknown>,
  keys: ReadonlySet<string>,
  channels: readonly FileChannel[]
): FileRoutine | undefined {
  const agent = typeof r.agent === "string" ? r.agent : "";
  const channel = channels.find(({ key }) => r.where === `#${key}`);
  const work = routineWork(r.name, r.prompt, r.schedule);
  return work === undefined ||
    !keys.has(agent) ||
    (r.where !== "dm" && channel === undefined)
    ? undefined
    : {
        agent,
        ...(channel === undefined ? {} : { channel: channel.key }),
        ...work,
        shared: false,
      };
}

// Its channels and routines. A routine that starts from outside stays: its address
// and its secret are of the installation it was made in.
function tucanoTeam(
  team: Record<string, unknown>,
  keys: ReadonlySet<string>
): Pick<AgentsRead, "channels" | "routines" | "stays"> {
  const staying: Staying[] = [];
  const channels = tucanoChannels(listIn(team.channels), keys, staying);
  const routines: FileRoutine[] = [];
  for (const [i, value] of listIn(team.routines).entries()) {
    const r = isRecord(value) ? value : {};
    const triggered = r.trigger !== undefined && r.trigger !== null;
    const routine =
      triggered || routines.length === AGENT_FILE.routines
        ? undefined
        : tucanoRoutine(r, keys, channels);
    if (routine === undefined) {
      staying.push({
        name: quoted(oneLine(r.name)) || String(i + 1),
        why: triggered ? "trigger" : "unfit",
      });
    } else {
      // There, an agent posts in a channel it isn't one of. Here it has to be.
      const channel = channels.find(({ key }) => key === routine.channel);
      if (channel !== undefined && !channel.agents.includes(routine.agent)) {
        channel.agents.push(routine.agent);
      }
      routines.push(routine);
    }
  }
  return { channels, routines, stays: stayingBy(staying) };
}

function readTucano(json: string): AgentsRead {
  const team = parsed(json);
  checkVersion(team.version, VERSION);
  const listed = listOf(team.agents, AGENT_FILE.agents);
  const agents = listed.map((a, i) => tucanoAgent(a, i + 1));
  const keys = agents.map((a) => a.key);
  const skills = listOf(team.skills ?? [], AGENT_FILE.skills).flatMap(
    (value, i) => {
      const k = isRecord(value) ? value : broken();
      const named = listIn(k.agents);
      // None is every agent there: here, every agent of the file. One whose
      // agents didn't come has no one to use it.
      const of =
        named.length === 0 ? keys : keys.filter((key) => named.includes(key));
      const described =
        typeof k.description === "string" && k.description.trim() !== "";
      return of.length === 0
        ? []
        : [skillFrom(described ? k : { ...k, description: k.name }, i + 1, of)];
    }
  );
  return {
    agents,
    left: tucanoLeft(team, listed.filter(isRecord)),
    skills,
    ...tucanoTeam(team, new Set(keys)),
  };
}

// The head of an OpenClaw Template, out of its package. Alone it has no AGENTS.md
// and no skills, and the agent would come in by half.
const TEMPLATE_HEAD = /^---\n(?:(?!---\n).*\n)*?schemaVersion:/u;

// What a file holds, or a Refusal that says what is wrong with it.
export function readAgentFile(file: string): AgentsRead {
  if (file.length > AGENT_FILE.text) {
    tooLong();
  }
  const text = file
    .replace(/^\uFEFF/u, "")
    .replaceAll("\r\n", "\n")
    .trim();
  let read: AgentsRead;
  if (text.startsWith("{")) {
    read = readOwn(text);
  } else {
    const opening =
      OPENING.exec(text) ??
      refuse(
        TEMPLATE_HEAD.test(text)
          ? "core.agentTransfer.openclaw.alone"
          : "core.agentTransfer.notOne"
      );
    const start = opening.index + opening[0].length;
    const end = text.indexOf("\n```", start);
    read = end === -1 ? broken() : readTucano(text.slice(start, end));
  }
  if (read.agents.length === 0) {
    refuse("core.agentTransfer.none");
  }
  checkOnce(
    read.agents.map((a) => a.key),
    "core.agentTransfer.sameHandle"
  );
  checkOnce(
    read.skills.map((k) => k.name),
    "core.agentTransfer.sameSkill"
  );
  checkOnce(
    read.channels.map((ch) => ch.key),
    "core.agentTransfer.sameChannel"
  );
  return read;
}
