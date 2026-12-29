// The app itself, from its entry (src/renderer/src/main.tsx), over a core that answers from a list, for a browser to
// hold Esc down in it (test/held-esc-browser.test.ts), to press the shortcuts of its searches
// (test/search-shortcuts-browser.test.ts) and the keys of the wiki, of the routines and of the report
// (test/wiki-keys-browser.test.ts, test/routine-keys-browser.test.ts). An installation whose data is in PostgreSQL, which
// has the report with `?report`, or with `?sqlite` one where it is in SQLite, which shows the org chart to who runs it.
// That one opens in Leve with `leve` too, has a routine of each agent with `routine`, and with `member` is seen by someone
// who doesn't run it. What comes up over any page by itself, a call and the word that the program stopped, comes when the
// test says (test/window-strips-browser.test.ts).
import { openedWithCalls } from "../../src/renderer/src/calls";
import { getState } from "../../src/renderer/src/store";
import { toAgent } from "../../src/shared/agents";
import type {
  Method,
  Params,
  Request,
  Result,
  Snapshot,
} from "../../src/shared/rpc";
import type {
  Agent,
  Conversation,
  Report,
  Routine,
  WikiPage,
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
const asked = new URLSearchParams(location.search);
const METHODS: Method[] = [
  "createChannel",
  "deleteConversation",
  "docHistory",
  "docText",
  "docs",
  // With what the menus of the account and of the workspace offer.
  ...(asked.has("report")
    ? (["report", "myDevices", "removeDevice", "pauseAgents"] as const)
    : []),
  "removeTask",
  "renameChannel",
  "saveTask",
  "searchMessages",
  "setTopic",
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
const snapshot = (): Snapshot => ({
  agents: [agentOf("cedar", "Cedar"), agentOf("fern", "Fern", "cedar")],
  approvals: [],
  artifacts: [],
  browsers: [],
  computers: [],
  connectors: [],
  conversations: [sales],
  delegations: [],
  inbox: { approvals: [], questions: [] },
  isolatedComputers: false,
  memories: [],
  messages,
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
  skills: [],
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
  findings: 0,
  graph: { edges: [], nodes: [{ kind: "note", links: 0, title: "Prices" }] },
  kinds: ["note"],
  log: [],
  pages: [prices],
  pending: 0,
  recent: [],
  server: true,
  sources: 0,
});
const answers: Partial<Record<Method, (params: never) => unknown>> = {
  docHistory: () => ({ events: [], versions: [] }),
  docText: () => ({ text: "Signed." }),
  docs: () => docs,
  listInvites: () => [],
  report,
  searchMessages: () => [],
  snapshot,
  tasks: () => [task],
  threadMessages: () => messages,
  vaultLogins: () => [],
  wiki,
  wikiChanges: () => [],
  wikiHistory: () => [],
  wikiPage: ({ title }: Params<"wikiPage">) =>
    title === prices.title ? prices : null,
  wikiSearch: () => [],
  wikiSources: () => [],
};

const { port1, port2 } = new MessageChannel();
type Asked = Request & { params: never };
const answer = ({ id, method, params }: Asked): void => {
  port2.postMessage({ id, result: answers[method]?.(params) });
};
port2.addEventListener("message", ({ data }: MessageEvent<Asked>) => {
  answer(data);
});
port2.start();
const ignore = (): void => {
  // Nothing of this happens here.
};
// `heard`: how many times what is behind everything on the page heard Esc. `copies`: the next key is the one before, said
// again, as a Mac says the Esc that gives up on an accent. `holds`: what the core is asked for and doesn't answer until each
// of `held` is called. `rings`: someone calls. `stops`: the program behind the page stops.
const heldEsc: {
  ask: typeof ask;
  copies: boolean;
  heard: number;
  held: (() => void)[];
  holds?: Method;
  rings: () => void;
  stops: () => void;
} = {
  ask,
  copies: false,
  heard: 0,
  held: [],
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
};
export type HeldEsc = typeof heldEsc;
// Hears it before the one that answers.
port2.addEventListener(
  "message",
  (event: MessageEvent<Asked>) => {
    if (heldEsc.holds === event.data.method) {
      event.stopImmediatePropagation();
      heldEsc.held.push(() => {
        answer(event.data);
      });
    }
  },
  true
);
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
