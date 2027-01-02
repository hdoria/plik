// The Android app's own code (mobile/android/src), up to its Store, for a test against a real server. It is bundled
// apart, because the root's checks run without the phone's packages: what the app takes from them comes from the
// stand-in its own tests use, which keeps in memory what the app writes on the phone.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "vite";

const SOURCE = path.join(import.meta.dirname, "../../mobile/android/src");
const PHONE = path.join(SOURCE, "app/__tests__/phone.ts");
const PACKAGES = new Set([
  "@react-native-async-storage/async-storage",
  "expo-crypto",
  "expo-file-system",
  "expo-linking",
  "expo-localization",
  "expo-notifications",
  "react-native",
]);

/** What the app reads an answer as. */
export type PhoneDecoder<T> =
  | { decode: (json: never) => T }
  | ((json: never) => T);

export interface PhoneConnection {
  access: Record<string, string>;
  id: string;
  name: string;
  origin: string;
  revision?: number;
  reads: number;
  writes: number;
}

export interface PhoneConnections {
  callback: string;
  find: (id: string) => PhoneConnection | null;
  list: PhoneConnection[];
  refused: string[];
  signedIn: string[];
}

/** What came of asking for a service: connected, or a page to sign in at. */
export type PhoneOutcome =
  | { kind: "connected" }
  | { kind: "needsApp" }
  | { kind: "page"; page: string; signIn: string };

export type PhoneSignInEnd =
  | { kind: "connected"; name: string }
  | { kind: "inDoubt" }
  | { kind: "refused"; why: string }
  | { kind: "signedOut" };

export type PhoneServiceTarget =
  | { connection: PhoneConnection; entry: null; kind: "again" }
  | { connection: PhoneConnection; kind: "edit" }
  | { kind: "address" };

/** What the tests look at of the Link: the root's types don't reach the phone's packages. */
export interface PhoneLink {
  // The one without parameters first: the other would take its decoder for them.
  call: (<T>(method: string, as: PhoneDecoder<T>) => Promise<T>) &
    (<T = unknown>(
      method: string,
      params?: object,
      as?: PhoneDecoder<T>
    ) => Promise<T>);
  finishSignIn: (back: object, language: string) => Promise<PhoneSignInEnd>;
  incoming: (
    hear: (incoming: { event?: { kind: string }; kind: string }) => void
  ) => () => void;
  stop: () => void;
}

export interface PhoneHttp {
  request: (asked: { body?: unknown }) => Promise<unknown>;
  stream: (asked: { body?: unknown }) => Promise<unknown>;
}

export interface PhoneSummary {
  changed: (text: string) => object;
  text: string;
}

export interface PhoneProposal {
  decidable: boolean;
  id: string;
  status: string;
}

export interface PhoneReply {
  attempt: "continue" | "retry" | null;
  conversationId: string;
  id: string;
  proposal: PhoneProposal | null;
  refusal: "access" | "routine" | "unknown" | null;
}

export interface PhoneQuestion {
  id: string;
  text: string;
}

export interface PhoneMessage {
  result: {
    status: string;
    image?: string;
    link?: string;
    run?: number;
  } | null;
  at: number;
  author: { kind: string };
  conversationId: string;
  id: string;
  /** A routine's request whose run found nothing new. */
  noNews: boolean;
  text: string;
  threadArchivedAt: number | null;
  /** The first message of its thread, for a reply. */
  threadId: string | null;
}

/** A memory of an agent, as the app read it. */
export interface PhoneMemory {
  by: string;
  edited: boolean;
  id: string;
  text: string;
}

export interface PhoneShelf {
  /** Someone else got there first: `editing` or `removing` is how it is now. */
  changedSince: boolean;
  edit: (memory: PhoneMemory, text: string) => Promise<boolean>;
  editing: PhoneMemory | null;
  failed: boolean;
  /** Someone else deleted the one in `editing`. */
  gone: boolean;
  list: { memories: PhoneMemory[] } | null;
  load: () => Promise<void>;
  remove: (memory: PhoneMemory) => Promise<boolean>;
  removing: PhoneMemory | null;
}

/** What a routine on the phone's screen can look up. */
export interface PhoneSourcesShelf {
  failed: boolean;
  shared: boolean;
  sources: { kinds: string[]; review: boolean } | null;
}

/** What the form of a routine keeps, of what the tests change. */
export interface PhoneRoutineFields {
  readonly days: ReadonlySet<number>;
  readonly enabled: boolean;
  readonly name: string;
  readonly once: boolean;
  readonly prompt: string;
  /** Minutes since midnight, on the phone's clock. */
  readonly time: number;
}

/** The form of a routine, new or one there is, and what it sends up. */
export interface PhoneRoutineForm {
  clock: (routines: readonly object[]) => object;
  opened: (
    firstAgent: string | undefined,
    isChannel: (conversationId: string) => boolean,
    routines: readonly object[]
  ) => PhoneRoutineFields;
  params: (
    fields: object,
    conversationId: string,
    clock: object
  ) => { routine: Record<string, unknown> };
}

/** The way of a routine's form to the server, a lost answer included. */
export interface PhoneRoutineDesk {
  save: (
    form: PhoneRoutineForm,
    fields: object,
    conversationId: string,
    routines: readonly object[],
    intent?: "retry"
  ) => Promise<void>;
  /** It is there, and its time is still to be put right. */
  readonly saved: boolean;
}

/** What a person turned on and off in a list others change too. */
export interface PhoneChoice {
  readonly add: readonly string[];
  readonly remove: readonly string[];
}

/** What the form of an agent keeps, of what the tests choose. */
export interface PhoneAgentFields {
  readonly ai: object | null;
  readonly channels: PhoneChoice;
  readonly effort: string;
  readonly handle: string;
  readonly instructions: string;
  readonly look: { readonly avatar?: unknown; readonly color: string };
  readonly name: string;
  readonly role: string;
  readonly testing: boolean;
  readonly web: boolean;
  readonly wiki: string;
}

/** What a form sent of an agent, or what the person chose to replace. */
export type PhoneKnown = Partial<PhoneAgentFields>;

/** Who asks for the desks of agents in a file: the Store, in the app. */
export interface PhoneTeam {
  agents: readonly { handle: string; id: string; name: string }[];
  reload: () => Promise<void>;
  request: PhoneLink["call"];
}

/** The routines and the channels in a file, as the app shows them. */
export interface PhoneFileTeam {
  channels: { closed: boolean; name: string }[];
  routines: { channel: string | null; name: string; prompt: string }[];
  stays: { names: string[]; why: string }[];
}

export interface PhoneExport {
  file: {
    agents: string[];
    asked: boolean;
    name: string;
    team: PhoneFileTeam | null;
    text: string;
  } | null;
  prepare: () => Promise<void>;
  /** Marks or unmarks what goes with the agents. */
  take: (what: "channels" | "routines") => void;
}

export interface PhoneImport {
  /** How many came with the agents. */
  brought: { channels: number; routines: number };
  confirm: () => Promise<void>;
  done: { id: string; name: string }[] | null;
  pick: (source: {
    bytes: () => Promise<Uint8Array>;
    size: number | null;
  }) => Promise<void>;
  preview: {
    agents: { instructions: string; name: string; was: string | null }[];
    left: string[];
    team: PhoneFileTeam | null;
  } | null;
  /** Asked again, the same import makes nothing twice. */
  repeats: boolean;
  unsure: boolean;
}

export interface PhoneAgent {
  id: string;
  name: string;
  raw: Record<string, unknown>;
}

export interface PhoneSkill {
  agents: string[];
  body: string;
  description: string;
  id: string;
  name: string;
  updatedAt: number;
}

interface PhoneSkillForm {
  body: string;
  excess: number;
  with: (written: Partial<PhoneSkill>) => PhoneSkillForm;
}

/** A form open on a phone, for a skill or for a new one. */
export interface PhoneSkillDesk {
  edit: (write: (form: PhoneSkillForm) => PhoneSkillForm) => void;
  form: PhoneSkillForm;
  notice: { kind: string; now?: PhoneSkill } | null;
  save: (intent?: "retry") => Promise<boolean>;
  saveOver: () => Promise<boolean>;
}

/** A file attached to a message: its bytes in base64. */
export interface PhoneFile {
  data: string;
  mime: string;
  name: string;
  size: number;
}

export interface PhoneMedia {
  docs: PhoneFile[];
  images: PhoneFile[];
}

/** The person let the agents a message calls have its files. */
export interface PhoneLeave {
  any: boolean;
  // With documents: which of them get the files on a computer.
  there?: readonly string[];
  to: readonly string[];
  zip?: boolean;
}

export interface PhoneSend extends PhoneMedia {
  /** It may be in the conversation already. */
  doubt?: boolean;
  id: string;
  state: "failed" | "queued" | "sending";
  text: string;
}

export interface PhoneReleases {
  release: (id: string) => Promise<boolean>;
}

/** A wiki page as the app read it. */
export interface PhoneWikiPage {
  readonly body: string;
  readonly hash: string;
}

/** What became of a change of a page: `now` is how the page is, when someone got there first. */
export type PhoneWikiEnd = "done" | { now: PhoneWikiPage | null } | null;

export interface PhoneWikiDesk {
  history: (title: string) => Promise<{
    page: PhoneWikiPage | null;
    versions: readonly { after: string | null; id: number }[];
  }>;
  remove: (seen: PhoneWikiPage) => Promise<PhoneWikiEnd>;
  restore: (
    title: string,
    version: { after: string | null; id: number },
    seen: PhoneWikiPage | null
  ) => Promise<PhoneWikiEnd>;
}

/** Where the first message of a thread is, for the app. */
export type PhoneThreadStanding = "gone" | "here" | "looking" | "unsure";

interface PhoneWorkReply {
  id: string;
  requestId: string;
  status: string;
  work: { showAt: number; batch?: string; requestText?: string };
}

/** What the app holds and shows, live. */
export interface PhoneStore {
  agent: (id: string) => PhoneAgent | null;
  agents: PhoneAgent[];
  /** Why no agent answers now: what the routines, the arrival and the @ say. */
  agentsOff: "paused" | "service" | null;
  allowComputer: (agentId: string, allowed: boolean) => Promise<boolean>;
  archiveThread: (root: PhoneMessage, archived: boolean) => Promise<void>;
  openHit: (conversationId: string, id: string) => Promise<void>;
  readonly toOpen: readonly { readonly route: unknown }[];
  arrival: { agentIds: string[]; byId: string | null } | null;
  /** The questions in Today that wait for this person. */
  asked: PhoneQuestion[];
  /** Puts agents in a channel and takes others out of it. */
  changeAgents: (id: string, choice: PhoneChoice) => Promise<void>;
  close: () => void;
  computers: {
    allows: (agentId: string) => boolean;
    lost: boolean;
    read: () => Promise<void>;
    standing: (agent: PhoneAgent) => string | null;
    view: {
      agents: readonly string[];
      runners: readonly { name: string; ready: number; standing: string }[];
    } | null;
  };
  conversation: (id: string) => object | null;
  conversations: {
    id: string;
    isChannel: boolean;
    members: string[];
    name: string;
  }[];
  createAgent: (
    fields: Record<string, unknown>,
    handleTyped: boolean,
    first: boolean,
    known?: readonly PhoneKnown[]
  ) => Promise<string | null>;
  decideProposal: (
    reply: PhoneReply,
    approve: boolean
  ) => Promise<PhoneProposal | "unconfirmed" | null>;
  directReply: (reply: PhoneWorkReply, text: string) => Promise<boolean>;
  goingReplies: (
    conversationId: string,
    thread: string | null
  ) => PhoneWorkReply[];
  dismissQuestion: (question: PhoneQuestion) => Promise<void>;
  draft: (conversationId: string, thread: string | null) => string;
  endArrival: () => Promise<void>;
  enqueue: (
    conversationId: string,
    thread: string | null,
    text: string,
    media: PhoneMedia,
    leave: PhoneLeave | null
  ) => boolean;
  fileOffer: (
    text: string,
    conversationId: string,
    files: readonly PhoneFile[]
  ) => { leave: PhoneLeave | null } | null;
  firstSetup: { agentId: string | null; later: boolean } | null;
  isAdmin: boolean;
  keepDraft: (
    text: string,
    conversationId: string,
    thread: string | null
  ) => void;
  keepInWiki: (message: PhoneMessage) => Promise<boolean>;
  keepsInWiki: (message: PhoneMessage) => boolean;
  lacksFirstAgent: boolean;
  language: string | null;
  leftStep: (step: string, later?: boolean) => Promise<void>;
  library: { active: readonly PhoneSkill[]; standing: string };
  /** Brings the page before what is here. */
  loadOlder: (conversationId: string) => Promise<boolean>;
  /** Asks the server for a thread whose first message isn't here. */
  lookForThread: (
    conversationId: string,
    rootId: string
  ) => Promise<PhoneThreadStanding>;
  managesAgents: boolean;
  managesComputers: boolean;
  me: { about: string; name: string; picture: string | null } | null;
  artifactsOf: (
    id: string
  ) => { id: string; name: string; kind: string | null; path: string }[];
  fetch: (path: string) => Promise<Uint8Array>;
  messageById: (id: string) => PhoneMessage | null;
  messages: ReadonlyMap<string, PhoneMessage>;
  notice: string | null;
  offline: { pending: PhoneSend[] };
  /** Why no agent answers here, when it is said over the field. */
  offOver: (
    conversationId: string,
    thread: string | null
  ) => "paused" | "service" | null;
  /** This conversation came on screen. */
  opened: (conversationId: string) => void;
  /** The app goes out of sight. */
  pause: () => void;
  paused: boolean;
  phase: string;
  problem: string | null;
  proposals: (conversationId?: string) => PhoneReply[];
  putOffFirstSetup: () => Promise<void>;
  reload: () => Promise<void>;
  archiveSkill: (skill: PhoneSkill, archived: boolean) => Promise<boolean>;
  removeSkill: (skill: PhoneSkill) => Promise<boolean>;
  replyWork: (
    conversationId: string,
    requestId: string,
    batch?: string
  ) => PhoneWorkReply[];
  /** What shows a button to try again or to go on. */
  replyAttempts: (
    conversationId: string,
    thread: string | null
  ) => PhoneReply[];
  /** What ended badly, with nothing to try: only said. */
  replyOver: (
    conversationId: string,
    thread: string | null
  ) => PhoneReply | null;
  request: (
    method: string,
    params?: Record<string, unknown>
  ) => Promise<unknown>;
  /** The person comes back to the app. */
  resume: () => void;
  /** As they are by now, asked for. Throws when no answer comes. */
  routinesNow: () => Promise<readonly object[]>;
  retryPending: (item: PhoneSend) => void;
  /** What a conversation's screen shows, or a thread's. */
  rows: (conversationId: string, thread: string | null) => PhoneMessage[];
  send: (
    text: string,
    conversationId: string,
    same: object
  ) => Promise<boolean>;
  setLanguage: (language: string) => Promise<void>;
  setLook: (look: string, keepBlack: (black: boolean) => void) => Promise<void>;
  setMyName: (name: string) => Promise<void>;
  setMyPicture: (picture: string | null) => Promise<void>;
  setPaused: (paused: boolean) => Promise<void>;
  servesSources: boolean;
  settings: { raw: Record<string, unknown> };
  skillDesk: (existing: PhoneSkill | null) => PhoneSkillDesk;
  skillVersions: (id: string) => Promise<{ body: string }[]>;
  /** Reads it now, and again with the news. Returns how to end it. */
  showsSources: (shelf: PhoneSourcesShelf) => () => void;
  start: () => void;
  stop: () => void;
  team: { id: string; name: string }[];
  tellAbout: (name: string, about: string) => Promise<void>;
  threadStanding: (
    conversationId: string,
    rootId: string
  ) => PhoneThreadStanding;
  theme: string;
  /** The ids of what Today asks. */
  todaySends: object;
  updateAgent: (
    agent: PhoneAgent,
    was: PhoneAgentFields,
    now: PhoneAgentFields,
    mayBeSaved?: (sent: PhoneKnown) => void,
    known?: readonly PhoneKnown[]
  ) => Promise<void>;
  /** The person this phone is. */
  you: string | null;
}

/** The AI accounts connected, as one of the two readings brings them. */
export interface PhoneAiHere {
  accounts: { id: string; name: string; state: string }[];
}

/** A sign-in to a subscription, open on a phone. */
export interface PhoneSignInDesk {
  connect: (provider: string, base: string) => Promise<void>;
  finish: (code: string) => Promise<void>;
  leave: () => Promise<void>;
  name: string;
  step: { kind: string; url?: string; why?: string };
}

/** An invite no one used yet, as the phone lists it. */
export interface PhoneInvite {
  id: string;
  /** What its row marks. */
  marks: readonly string[];
  name: string | null;
  needsAnother: boolean;
  /** What its row says at its end, to someone who can make another link or not. */
  note: (renews: boolean) => string | null;
  teams: readonly string[];
}

/** The link of an invite, ready to send. */
export interface PhoneMadeInvite {
  link: string;
  name: string;
  summary: { teams: readonly string[] };
}

/** Where a phone makes and takes back invites. */
export interface PhoneInviteDesk {
  link: PhoneMadeInvite | null;
  list: readonly PhoneInvite[] | null;
  lost: boolean;
  make: (
    draft: object,
    opened: object,
    now: object,
    here: { agents: never[]; channels: never[]; teams: readonly object[] }
  ) => Promise<PhoneMadeInvite | null>;
  read: () => Promise<void>;
  renew: (invite: PhoneInvite) => Promise<unknown>;
  revoke: (
    invite: PhoneInvite
  ) => Promise<string | { joined: readonly string[] } | null>;
}

/** The link that lets several people in, as the phone reads it. */
export interface PhoneSharedInvite {
  createdBy: string;
  id: string;
  joined: number;
  status: string;
  teams: readonly string[];
}

/** Where a phone makes and turns off the link for several people. */
export interface PhoneSharedInviteDesk {
  follow: (rights: object | null) => void;
  lost: boolean;
  make: (
    draft: object,
    opened: object,
    now: object,
    here: { agents: never[]; channels: never[]; teams: readonly object[] },
    seen: PhoneSharedInvite | null
  ) => Promise<{ link: string } | null>;
  read: () => Promise<void>;
  state: {
    available: boolean;
    ended: string | null;
    link: PhoneSharedInvite | null;
  } | null;
  turnOff: (link: PhoneSharedInvite) => Promise<string | null>;
}

/** What the server says to someone coming in by an invite. */
export type PhoneJoinDoor = Record<
  "ask" | "askMember" | "join" | "joinOne" | "read" | "use",
  (...asked: never[]) => Promise<unknown>
>;

/** An invite's link opened on a phone. */
export interface PhoneJoinDesk {
  change: () => void;
  close: () => void;
  /** The address an invite for one was made for, in part. */
  codeTo: string | null;
  confirm: () => Promise<void>;
  email: string;
  enter: (code: string) => Promise<{ joined: boolean; key: string } | null>;
  invited: { by: string | null; joinsAs: string | null } | null;
  join: (name: string) => Promise<{ joined: boolean; key: string } | null>;
  joinOne: (name: string) => Promise<{ joined: boolean; key: string } | null>;
  open: () => Promise<void>;
  problem: { kind: string } | null;
  sendCode: (email: string) => Promise<void>;
  /** It is a link for several people, and not an invite for one. */
  several: boolean;
  step: string;
  suggested: string | null;
}

export interface PhoneApp {
  Agent: { decode: (json: unknown) => PhoneAgent };
  AgentReply: { list: (json: unknown) => PhoneReply[] };
  AiHere: {
    installation: PhoneDecoder<PhoneAiHere>;
    own: PhoneDecoder<PhoneAiHere>;
  };
  AgentReleases: new (
    server: { request: PhoneLink["call"] },
    changed: () => void
  ) => PhoneReleases;
  ChannelSummary: PhoneDecoder<object>;
  ConnectionTool: { list: PhoneDecoder<{ name: string; reads: boolean }[]> };
  Connections: PhoneDecoder<PhoneConnections>;
  ExportDesk: new (team: PhoneTeam, first: string) => PhoneExport;
  ImportDesk: new (team: PhoneTeam) => PhoneImport;
  Inbox: {
    decode: (json: unknown) => { serverNow: number | null };
  } & (new () => object);
  InviteDesk: new (
    line: Pick<PhoneStore, "request">,
    origin: string
  ) => PhoneInviteDesk;
  InviteDraft: new (fields: { name?: string; teams?: string[] }) => object;
  InviteRights: { decode: (json: unknown) => object };
  InviteTeam: { list: (json: unknown) => readonly object[] };
  JoinDesk: new (door: PhoneJoinDoor) => PhoneJoinDesk;
  /** Between a line that ended and the next: the longest wait, in seconds. */
  LineWait: { LONGEST: number };
  Link: {
    Failure: { Refused: new (why: string) => Error };
    /** How long it waits for the server to take a line, in milliseconds. */
    OPENING: number;
    new (
      origin: string,
      token: string,
      pin: null,
      opening: undefined,
      http: PhoneHttp
    ): PhoneLink;
  };
  MemoryShelf: new (
    server: Pick<PhoneStore, "agent" | "conversation" | "request" | "you">,
    agentId: string | null
  ) => PhoneShelf;
  Pairing: {
    parse: (link: string) => { invite: string | null; origin: string } | null;
    join: (origin: string, invite: string, name: string) => Promise<string>;
    redeem: (origin: string, code: string, name: string) => Promise<string>;
  };
  SharedInviteDesk: new (
    line: Pick<PhoneStore, "request">,
    origin: string
  ) => PhoneSharedInviteDesk;
  SignInDesk: new (line: {
    request: (method: string, params: object) => Promise<unknown>;
  }) => PhoneSignInDesk;
  SignInReturn: { parse: (link: string) => object | null };
  SourcesShelf: new (store: PhoneStore, routine: object) => PhoneSourcesShelf;
  OpenSummary: { channel: (id: string, summary: object) => PhoneSummary };
  Routine: {
    decode: (json: unknown) => object;
    list: PhoneDecoder<object[]>;
  };
  RoutineDesk: new (
    line: Pick<PhoneStore, "request" | "routinesNow">
  ) => PhoneRoutineDesk;
  /** `phoneOffset`: the phone's clock, in minutes from UTC. `start`: the fields as it opened, null until it did. */
  RoutineForm: new (
    existing: object | null,
    phoneOffset: number,
    start: object | null
  ) => PhoneRoutineForm;
  Snapshot: PhoneDecoder<{
    conversations: { id: string; isChannel: boolean }[];
    served: {
      all: (...need: string[]) => boolean;
      has: (area: "memory" | "routines" | "skills" | "wiki") => boolean;
      methods: Set<string> | null;
    };
  }>;
  Store: new (
    server: { id: string; origin: string; pin: null },
    token: string
  ) => PhoneStore;
  agentFields: (agent: PhoneAgent) => PhoneAgentFields;
  changes: (
    id: string,
    was: PhoneAgentFields,
    now: PhoneAgentFields
  ) => Record<string, unknown> | null;
  creation: (
    fields: PhoneAgentFields,
    handleTyped: boolean
  ) => Record<string, unknown>;
  WikiDesk: new (server: {
    request: (method: string, params: object) => Promise<unknown>;
  }) => PhoneWikiDesk;
  connectOutcome: (json: unknown) => PhoneOutcome;
  connectParams: (
    target: PhoneServiceTarget,
    typed: Record<string, string>
  ) => Record<string, unknown>;
  serverJoinDoor: (
    origin: string,
    invite: string,
    phone: { device: string; lang: () => string }
  ) => PhoneJoinDoor;
  /** Every file the app wrote, by its path. */
  disk: Map<string, string>;
  fetchHttp: PhoneHttp;
  firstAsked: PhoneAgentFields;
  newAgent: Record<string, unknown>;
  knownOf: (fields: PhoneAgentFields, named: readonly string[]) => PhoneKnown;
  /** What saving would replace that someone else changed: the form asks before it. */
  overwritten: (
    was: PhoneAgentFields,
    now: PhoneAgentFields,
    current: PhoneAgent,
    known?: readonly PhoneKnown[]
  ) => string[];
  /** Whether two texts of a memory differ only in what the server tidies. */
  sameWords: (one: string, other: string) => boolean;
  /** What it keeps outside the files: the texts not sent yet. */
  storage: Map<string, string>;
  signInWait: (
    waited: { page: string; signIn: string; since: number },
    now: {
      now: number;
      refused: null;
      signedIn: string[];
      turnedDown: string[];
    }
  ) => { kind: string };
  withWiki: (fields: PhoneAgentFields, on: boolean) => PhoneAgentFields;
}

const FROM = {
  "app/Store.ts": ["Store"],
  "app/__tests__/phone.ts": ["disk", "storage"],
  "core/AgentForm.ts": [
    "agentFields",
    "changes",
    "creation",
    "firstAsked",
    "knownOf",
    "newAgent",
    "overwritten",
    "withWiki",
  ],
  "core/AgentRelease.ts": ["AgentReleases"],
  "core/AiAccounts.ts": ["AiHere"],
  "core/InviteDesk.ts": ["InviteDesk"],
  "core/Invites.ts": ["InviteDraft", "InviteRights", "InviteTeam"],
  "core/JoinDesk.ts": ["JoinDesk"],
  "core/JoinDoor.ts": ["serverJoinDoor"],
  "core/LineWait.ts": ["LineWait"],
  "core/RoutineDesk.ts": ["RoutineDesk"],
  "core/RoutineForm.ts": ["RoutineForm"],
  "core/SharedInviteDesk.ts": ["SharedInviteDesk"],
  "core/SignInDesk.ts": ["SignInDesk"],
  "core/index.ts": [
    "Agent",
    "AgentReply",
    "ChannelSummary",
    "ConnectionTool",
    "Connections",
    "ExportDesk",
    "ImportDesk",
    "Inbox",
    "Link",
    "MemoryShelf",
    "OpenSummary",
    "Pairing",
    "Routine",
    "SignInReturn",
    "Snapshot",
    "SourcesShelf",
    "WikiDesk",
    "connectOutcome",
    "connectParams",
    "fetchHttp",
    "sameWords",
    "signInWait",
  ],
};
const NAMES = Object.values(FROM).flat();

const ENTRY = Object.entries(FROM)
  .map(
    ([file, names]) =>
      `export { ${names.join(", ")} } from ${JSON.stringify(path.join(SOURCE, file))}`
  )
  .join("\n");

const isApp = (made: object): made is PhoneApp =>
  NAMES.every((name) => name in made);

export const phoneApp = async (): Promise<PhoneApp> => {
  const outDir = mkdtempSync(path.join(tmpdir(), "phone-app-"));
  await build({
    build: {
      minify: false,
      outDir,
      rolldownOptions: {
        input: "phone-app",
        output: { codeSplitting: false, entryFileNames: "phone-app.mjs" },
        // The app's own extends Expo's, which isn't here.
        tsconfig: false,
      },
      ssr: true,
      target: "node24",
    },
    configFile: false,
    logLevel: "error",
    oxc: false,
    plugins: [
      {
        enforce: "pre",
        load: (id) => (id === "\0phone-app" ? ENTRY : null),
        name: "phone-app",
        resolveId: (id) => {
          if (id === "phone-app") {
            return "\0phone-app";
          }
          return PACKAGES.has(id) ? PHONE : null;
        },
      },
    ],
    ssr: { noExternal: true },
  });
  const made: unknown = await import(
    pathToFileURL(path.join(outDir, "phone-app.mjs")).href
  );
  if (typeof made !== "object" || made === null || !isApp(made)) {
    throw new Error("the phone's app came without what the tests use");
  }
  return made;
};
