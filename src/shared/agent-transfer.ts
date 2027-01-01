// The file that carries agents, their skills and, when asked, their routines and
// channels from one installation to another (docs/agent-transfer.md): how much it
// holds, what it may bring that stays out, and what a page shows of it. The server
// alone writes and reads one (src/core/postgres/agent-transfer.ts).
import type { AgentLook } from "./agents";
import type { AgentEffort } from "./effort";
import type { ChannelAnswers, Schedule } from "./types";

// `text`: characters of the whole file. What is exported always fits what is
// imported.
export const AGENT_FILE = {
  agents: 40,
  channels: 100,
  routines: 200,
  skills: 100,
  text: 1_000_000,
} as const;

// The package of another app is bytes. It goes where the text of a file does, as
// base64 after this, and a server from before it says that it isn't an agents file.
// `bytes`: as it comes, the most that OpenClaw takes of one too.
export const AGENT_FILE_PACKED = {
  bytes: 1_048_576,
  start: "data:application/gzip;base64,",
} as const;
// The most characters a call takes, for a text or for a package.
export const AGENT_FILE_SENT = Math.max(
  AGENT_FILE.text,
  AGENT_FILE_PACKED.start.length + Math.ceil(AGENT_FILE_PACKED.bytes / 3) * 4
);
// What a file names and an import never brings.
export const AGENT_FILE_LEFT = [
  "access",
  "models",
  "routines",
  "channels",
  "structure",
  "skills",
] as const;
export type AgentFileLeft = (typeof AGENT_FILE_LEFT)[number];

// Why some routines and channels stay where they are, while others go or come in.
export const AGENT_FILE_STAYS = [
  // Something other than the clock starts them.
  "trigger",
  // They break a rule of the ones made here.
  "unfit",
  // Whoever imports can't create channels: those, and the routines in them.
  "no-channels",
  // Whoever imports can't call an agent where they answer.
  "no-routines",
  // A channel's own, which only the owner or an administrator makes.
  "shared",
] as const;
// `names`: a channel's with its #.
export interface AgentFileStays {
  names: string[];
  why: (typeof AGENT_FILE_STAYS)[number];
}

// What the package of another app has and an import doesn't bring, by what the
// agent goes without (src/core/postgres/agent-transfer-openclaw.ts).
export const AGENT_FILE_OUT = [
  // The services it used.
  "connections",
  "plugins",
  // What made it work by itself.
  "routines",
  // Skills that it only names, with no text.
  "skills",
  // Skills that came in, of which a file or a setting didn't.
  "skill-parts",
  "files",
  // What it asks in its first conversation.
  "first-run",
  "settings",
  // Nobody here knows what it does.
  "unknown",
] as const;
// `names`: never what is in them. `more`: how many there are besides.
export interface AgentFileOut {
  more?: number;
  names: string[];
  what: (typeof AGENT_FILE_OUT)[number];
}

// A channel in the file, as a page shows it. `agents` and `lead`: by their names.
export interface AgentFileChannel {
  agents: string[];
  // Unset: as a channel nobody chose it for.
  answers?: ChannelAnswers;
  // Only its people read it, where it comes from. An export says it and the file
  // doesn't: every channel comes in closed.
  closed?: true;
  label: string;
  lead?: string;
  name: string;
  threads: boolean;
  topic: string;
  was?: string;
}

// `channel`: the name it has on the same page. Without one, it answers in the
// private conversation with the agent.
export interface AgentFileRoutine {
  agent: string;
  channel?: string;
  name: string;
  prompt: string;
  schedule: Schedule;
  // The channel's own, and not of the person who made it.
  shared: boolean;
}

// The routines and the channels, for a page that asked for them. A server from
// before them never says any of it.
interface AgentFileTeam {
  channels?: AgentFileChannel[];
  routines?: AgentFileRoutine[];
  stays?: AgentFileStays[];
}

// What someone should look at before giving the file to anyone.
export const AGENT_FILE_FINDINGS = [
  "secret",
  "email",
  "number",
  "link",
  "person",
] as const;
// How many the list holds.
export const AGENT_FILE_FINDINGS_MOST = 50;
export interface AgentFileFinding {
  kind: (typeof AGENT_FILE_FINDINGS)[number];
  // A few of its characters when it looks like a secret, all of it otherwise.
  text: string;
  // The name of the agent, the skill, the routine or the #channel.
  where: string;
}

export interface AgentFileExport extends AgentFileTeam {
  agents: string[];
  findings: AgentFileFinding[];
  // The list may not hold all there is.
  more: boolean;
  skills: string[];
  text: string;
}

// `was`: what the file calls it, when something here already has that name.
export interface AgentFilePreviewAgent {
  effort: AgentEffort;
  handle: string;
  instructions: string;
  look: AgentLook;
  name: string;
  role: string;
  // By the names they will have here.
  skills: string[];
  was?: string;
}

export interface AgentFilePreviewSkill {
  body: string;
  description: string;
  name: string;
  was?: string;
}

// The refusal of an import that would bring something else than its preview showed,
// by its code. Nothing came in, and a new preview says what would now.
export const AGENT_FILE_CHANGED = "plan-changed";

export interface AgentFilePreview extends AgentFileTeam {
  agents: AgentFilePreviewAgent[];
  // The other app whose package it is, and what of it stays out.
  from?: "openclaw";
  left: AgentFileLeft[];
  // What all of this goes by. The import says it back, and brings this or nothing.
  plan: string;
  // An import asked again with the same clientId makes nothing twice. A server
  // from before that doesn't say it, and there an app looks before it asks again.
  once: true;
  out?: AgentFileOut[];
  skills: AgentFilePreviewSkill[];
}

// `channels` and `routines`: how many came in. A server from before them says none.
export interface AgentFileImport {
  agents: { id: string; name: string }[];
  // Nothing came in: on the first setup, `agents` is the one another page made.
  before?: true;
  channels?: number;
  routines?: number;
  skills: number;
}
