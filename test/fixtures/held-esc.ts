// The app itself, from its entry (src/renderer/src/main.tsx), over a core that answers from a list, for a browser to
// hold Esc down in it (test/held-esc-browser.test.ts), to press the shortcuts of its searches
// (test/search-shortcuts-browser.test.ts), what leads to another screen (test/screen-shortcuts-browser.test.ts) and the
// keys of the wiki, of the routines and of the report (test/wiki-keys-browser.test.ts,
// test/routine-keys-browser.test.ts). An installation whose data is in PostgreSQL, which
// has the report with `?report`, or with `?sqlite` one where it is in SQLite, which shows the org chart to who runs it.
// That one opens in Leve with `leve` too, has a routine of each agent with `routine`, and with `member` is seen by someone
// who doesn't run it. What comes up over any page by itself, a call and the word that the program stopped, comes when the
// test says (test/window-strips-browser.test.ts), and so does what opens beside a conversation. A thread can be archived
// with `archive`, a file of a message kept in the documents with `keep`, an agent waits for an answer with `question`, and
// with `former` there is a conversation with one that is archived, which is only read. A new channel is
// #harvest, which the page knows of with `harvest` (test/late-channel-browser.test.ts). With `closed`, only two people
// read #sales, and either can leave it. With `capture`, an AI can read #sales to propose changes to the wiki, and with
// `capture=on` it does (test/wiki-capture-browser.test.ts). With `curator`, the skills and the wiki have what is only for
// who manages, and something there for each (test/role-goes-browser.test.ts). With `team`, a team has a board with a card.
import { openedWithCalls } from "../../src/renderer/src/calls";
import { getState, openPanel } from "../../src/renderer/src/store";
import { toAgent } from "../../src/shared/agents";
import type { ChangeOffer } from "../../src/shared/file-change";
import type {
  CoreEvent,
  Method,
  Params,
  Request,
  Result,
  Snapshot,
} from "../../src/shared/rpc";
import type { TeamBoard } from "../../src/shared/team-board";
import type {
  Agent,
  Conversation,
  Message,
  Report,
  Routine,
  Skill,
  WikiChange,
  WikiPage,
  WikiReview,
  WikiSource,
} from "../../src/shared/types";

const agentOf = (id: string, name: string, reportsTo?: string): Agent => ({
  ...toAgent(
    {
      createdAt: 1,
      handle: id,
      id,
      instructions: "",
      name,
      updatedAt: 1,
      wiki: "none",
    },
    false
  ),
  ...(reportsTo === undefined ? {} : { reportsTo }),
});
const asked = new URLSearchParams(location.search);
const prices: WikiPage = {
  backlinks: [],
  body: "Seeds go up in March.",
  file: "prices.md",
  hash: "1",
  kind: "note",
  links: [],
  meta: {},
  missing: [],
  summary: "Seeds go up in March.",
  title: "Prices",
  updatedAt: 1,
  updatedBy: "raven",
};
const sales: Conversation = {
  createdBy: "raven",
  id: "sales",
  kind: "channel",
  members: [],
  name: "sales",
  ...(asked.get("capture") === "on" ? { wikiCapture: true } : {}),
};
const harvest: Conversation = { ...sales, id: "harvest", name: "harvest" };
const former: Conversation = {
  id: "former",
  kind: "dm",
  members: ["birch"],
  name: "",
  threads: true,
};
const question: Message = {
  at: 2,
  author: { id: "cedar", kind: "agent" },
  conversationId: "sales",
  id: "question",
  run: {
    endedAt: 2,
    job: "question",
    question: "Which day?",
    startedAt: 1,
    status: "waiting_input",
    steps: [],
  },
  text: "",
};
// Started by something other than the clock: it is over the week, whatever the day.
const quiet: Routine = {
  agentId: "cedar",
  conversationId: "sales",
  createdAt: 1,
  enabled: true,
  id: "quiet",
  name: "Look again",
  prompt: "See what is left to do.",
  schedule: { days: [], time: "09:00" },
  trigger: { kind: "quiet", minutes: 60 },
};
const routines: Routine[] = [
  quiet,
  { ...quiet, agentId: "fern", id: "water", name: "Water" },
];
const soil: Skill = {
  agents: [],
  body: "Dig a little, and feel it.",
  createdAt: 1,
  description: "Before it is watered",
  id: "soil",
  name: "Check the soil",
  state: "active",
  updatedAt: 1,
};
const proposal: WikiChange = {
  at: 1,
  by: "auto",
  id: "cheaper",
  ops: [{ op: "append", page: prices.title, text: "They go down in May." }],
  reason: "They said so in the channel",
  state: "pending",
};
const review: WikiReview = {
  at: 1,
  findings: [
    {
      at: 1,
      id: "alone",
      kind: "orphan",
      pages: [prices.title],
      text: "Nothing links to it.",
    },
  ],
  running: false,
};
const manual: WikiSource = {
  addedAt: 1,
  addedBy: "raven",
  file: "manual",
  id: "manual",
  kind: "note",
  origin: {},
  status: "done",
  title: "Manual",
};
const garden: TeamBoard = {
  cards: [{ columnId: "todo", createdAt: 1, id: "hoe", title: "Mend the hoe" }],
  columns: [{ id: "todo", starting: "todo" }],
  id: "garden",
  name: "Garden",
  open: { comments: [], id: "hoe" },
  people: ["raven"],
  right: "columns",
};
const CURATES: Method[] = [
  "archiveSkill",
  "importSkills",
  "saveSkill",
  "skillVersions",
  "wikiAddFile",
  "wikiApplyChange",
  "wikiChanges",
  "wikiDismissFinding",
  "wikiIngestAgain",
  "wikiReview",
  "wikiRunReview",
  "wikiSaveSchema",
  "wikiSchema",
  "wikiSource",
  "wikiSources",
];
const METHODS: Method[] = [
  ...(asked.has("curator") ? CURATES : []),
  ...(asked.has("archive") ? (["archiveThread"] as const) : []),
  ...(asked.has("team") ? (["teamBoard", "teamBoards"] as const) : []),
  ...(asked.has("closed")
    ? (["leaveChannel", "setChannelPeople"] as const)
    : []),
  "createChannel",
  "deleteConversation",
  "docHistory",
  ...(asked.has("keep") ? (["docSaveArtifact"] as const) : []),
  "docText",
  "docs",
  "fileChange",
  // With what the menus of the account and of the workspace offer.
  ...(asked.has("report")
    ? (["report", "myDevices", "removeDevice", "pauseAgents"] as const)
    : []),
  "removeTask",
  "renameChannel",
  "saveTask",
  "searchMessages",
  "setTopic",
  ...(asked.has("capture") ? (["setWikiCapture"] as const) : []),
  "snapshot",
  "tasks",
  "updateAgent",
  "wiki",
  "wikiHistory",
  "wikiPage",
  "wikiRemove",
  "wikiSave",
  "wikiSearch",
];
// What the search comes up over, and a question that comes up over the search.
const { ask, docs, messages, task } = await import("./behind-search");
const farewell: Message[] = messages.map((message) => ({
  ...message,
  conversationId: former.id,
  id: `former-${message.id}`,
  ...(message.threadId === undefined
    ? { attachments: [] }
    : { threadId: `former-${message.threadId}` }),
}));
const snapshot = (): Snapshot => ({
  agents: [
    agentOf("cedar", "Cedar"),
    agentOf("fern", "Fern", "cedar"),
    ...(asked.has("former")
      ? [{ ...agentOf("birch", "Birch"), archived: true }]
      : []),
  ],
  approvals: [],
  artifacts: [],
  browsers: [],
  computers: [],
  connectors: [],
  conversations: [
    asked.has("closed")
      ? {
          ...sales,
          people: [
            { id: "raven", since: 1 },
            { id: "wren", since: 1 },
          ],
        }
      : sales,
    ...(asked.has("former") ? [former] : []),
    ...(asked.has("harvest") ? [harvest] : []),
  ].filter(({ id }) => id !== heldEsc.missingConversation),
  delegations: [],
  inbox: { approvals: [], questions: [] },
  isolatedComputers: false,
  memories: [],
  messages: [
    ...messages,
    ...(asked.has("question") ? [question] : []),
    ...(asked.has("former") ? farewell : []),
  ],
  packaged: false,
  people: [
    {
      about: "",
      id: "raven",
      name: "Raven",
      role: asked.has("member") ? "member" : "owner",
    },
  ],
  platform: navigator.platform.startsWith("Mac") ? "mac" : "linux",
  routines: asked.has("routine") ? routines : [],
  settings: {
    ...getState().settings,
    language: "en",
    // No window comes up on its own over what is being closed.
    looksSeen: true,
    telemetryInvited: true,
    viewMode: asked.has("leve") ? "leve" : "completo",
  },
  skills: asked.has("curator") ? [soil] : [],
  you: "raven",
  ...(asked.has("sqlite")
    ? {}
    : {
        postgres: {
          agents: { manage: true, service: "available" },
          boardReplies: [],
          methods: METHODS,
          pendingDms: [],
        },
      }),
});
// The week, from Monday, that has the moment asked for.
const WEEK = 7 * 86_400_000;
const FIRST_MONDAY = Date.UTC(1970, 0, 5);
const report = ({ week = Date.now() }: Params<"report">): Report => {
  const since = week - ((week - FIRST_MONDAY) % WEEK);
  return {
    agents: [],
    since,
    skills: [],
    tools: [],
    until: since + WEEK,
    work: [],
  };
};
const wiki = (): Result<"wiki"> => ({
  dir: "",
  findings: asked.has("curator") ? review.findings.length : 0,
  graph: { edges: [], nodes: [{ kind: "note", links: 0, title: "Prices" }] },
  kinds: ["note"],
  log: [],
  pages: [prices],
  pending: 0,
  recent: [],
  server: true,
  sources: 0,
});
// A file of Cedar's can be changed by asking, line by line.
const offer: ChangeOffer = {
  agentId: "cedar",
  code: "price = 3",
  computer: false,
  pauseRevision: 0,
  paused: false,
  sent: false,
  supported: true,
  versions: [],
};
const answers: Partial<Record<Method, (params: never) => unknown>> = {
  createChannel: () => harvest.id,
  docHistory: () => ({ events: [], versions: [] }),
  docText: () => ({ text: "Signed." }),
  docs: () => docs,
  fileChange: () => offer,
  listInvites: () => [],
  report,
  saveTask: ({ task: words }: Params<"saveTask">) => ({ ...task, ...words }),
  searchMessages: () => [],
  skillVersions: () => [],
  snapshot: () => {
    heldEsc.snapshotReads += 1;
    return snapshot();
  },
  tasks: () => [task],
  teamBoard: () => garden,
  teamBoards: () => [{ id: garden.id, name: garden.name }],
  threadMessages: () => messages,
  vaultLogins: () => [],
  wiki,
  wikiChanges: (which?: Params<"wikiChanges">) =>
    asked.has("curator") && which?.state !== "conflict" ? [proposal] : [],
  wikiHistory: () => [],
  wikiPage: ({ title }: Params<"wikiPage">) =>
    title === prices.title ? prices : null,
  wikiReview: () => review,
  wikiSchema: () => "Short pages.",
  wikiSearch: () => [],
  wikiSource: () => ({ ...manual, text: "Words" }),
  wikiSources: () => [],
};

const { port1, port2 } = new MessageChannel();
type Asked = Request & { params: never };
port2.addEventListener("message", ({ data }: MessageEvent<Asked>) => {
  const answer = (): void => {
    if (heldEsc.refuses === data.method) {
      port2.postMessage({ error: "Not now.", id: data.id });
      return;
    }
    const result = answers[data.method]?.(data.params);
    port2.postMessage({ id: data.id, result });
  };
  if (heldEsc.holds === data.method) {
    heldEsc.held.push(answer);
  } else {
    answer();
  }
});
port2.start();
const ignore = (): void => {
  // Nothing of this happens here.
};
// `beside`: something opens beside the conversation. `heard`: how many times what is behind everything on the page heard Esc. `copies`: the next key is the one before, said
// again, as a Mac says the Esc that gives up on an accent. `holds`: what the core is asked for and doesn't answer until each
// of `held` is called. `refuses`: what it says no to. `rings`: someone calls. `stops`: the program behind the page stops. `swipes`: someone swipes
// the page on a Mac, which only the desktop app hears. `tells`: the core says what happened, as it does of what someone
// else did.
const heldEsc: {
  ask: typeof ask;
  beside: typeof openPanel;
  copies: boolean;
  heard: number;
  held: (() => void)[];
  holds?: Method;
  missingConversation?: string;
  refuses?: Method;
  rings: () => void;
  stops: () => void;
  snapshotReads: number;
  swipes: (direction: "left" | "right") => void;
  tells: (event: CoreEvent) => void;
} = {
  ask,
  beside: openPanel,
  copies: false,
  heard: 0,
  held: [],
  snapshotReads: 0,
  rings: () => {
    openedWithCalls([
      {
        conversationId: "sales",
        id: "call",
        people: [{ id: "raven", ringsUntil: Date.now() + 45_000 }],
        startedAt: Date.now(),
        startedBy: "wren",
      },
    ]);
  },
  stops: ignore,
  swipes: ignore,
  tells: (event) => {
    port2.postMessage({ event });
  },
};
export type HeldEsc = typeof heldEsc;
Object.assign(window, {
  // The page of a server: the address says which screen opens.
  __TUCANO_WEB__: true,
  heldEsc,
  tucano: {
    connect: () => {
      window.postMessage("core:port", "*", [port1]);
    },
    onCoreDown: (tell: () => void) => {
      heldEsc.stops = tell;
    },
    onNavigate: ignore,
    onSwipe: (hear: typeof heldEsc.swipes) => {
      heldEsc.swipes = hear;
      return ignore;
    },
    onUpdate: ignore,
    updateState: async () => ({ state: "idle" }),
    viewing: ignore,
  },
});

// On a Mac both are the same press, at the very same time. A test can't ask the browser for that: it works the time out anew
// for each key, from two clocks read one after the other, and now and then the second comes 0.1 ms off. So the second gets
// the time of the first here, before the app hears it.
let saidAt = 0;
window.addEventListener(
  "keydown",
  (event) => {
    if (heldEsc.copies) {
      Object.defineProperty(event, "timeStamp", { value: saidAt });
      heldEsc.copies = false;
    }
    saidAt = event.timeStamp;
  },
  true
);

await import("../../src/renderer/src/main");
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    heldEsc.heard += 1;
  }
});
