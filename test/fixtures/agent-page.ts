// The app itself, from its entry (src/renderer/src/main.tsx), over a core that answers from a list, on the page of an
// agent whose instructions are longer than the window: for a browser to lay out what the page shows when someone else
// saved the same agent meanwhile (test/agent-page-browser.test.ts). Made-up people and agents.
import { getState } from "../../src/renderer/src/store";
import { toAgent } from "../../src/shared/agents";
import type {
  CoreEvent,
  Method,
  Request,
  Snapshot,
} from "../../src/shared/rpc";
import type { Agent, Conversation } from "../../src/shared/types";

let agent: Agent = toAgent(
  {
    createdAt: 1,
    handle: "lia",
    id: "lia",
    instructions: Array.from(
      { length: 60 },
      (_, i) => `${i + 1}. Say the price before the deadline.`
    ).join("\n"),
    name: "Lia",
    role: "Greets",
    updatedAt: 1,
    wiki: "none",
  },
  true
);
const other = toAgent(
  {
    createdAt: 1,
    handle: "rui",
    id: "rui",
    instructions: "",
    name: "Rui",
    role: "Counts",
    updatedAt: 1,
    wiki: "none",
  },
  true
);
const channel = (
  name: string,
  members: string[],
  more: Partial<Conversation>
): Conversation => ({
  createdAt: 1,
  createdBy: "ana",
  id: name,
  kind: "channel",
  members,
  name,
  ...more,
});
// Lia leads the last two, one with a name that takes more than a line of a phone.
const conversations = [
  channel("stock", ["lia", "rui"], { answers: "lead", lead: "rui" }),
  channel("sales", ["lia", "rui"], { answers: "lead", lead: "lia" }),
  channel("questions-from-customers-of-the-new-store", ["lia"], {
    answers: "lead",
    lead: "lia",
  }),
];
const METHODS: Method[] = [
  "createAgent",
  "setChannelMembers",
  "snapshot",
  "updateAgent",
];
const snapshot = (): Snapshot => ({
  agents: [agent, other],
  approvals: [],
  artifacts: [],
  browsers: [],
  computers: [],
  connectors: [],
  conversations,
  delegations: [],
  inbox: { approvals: [], questions: [] },
  isolatedComputers: false,
  memories: [],
  messages: [],
  packaged: false,
  people: [{ about: "", id: "ana", name: "Ana Fictícia", role: "owner" }],
  platform: "linux",
  postgres: {
    agents: { manage: true, service: "available" },
    boardReplies: [],
    methods: METHODS,
    pendingDms: [],
  },
  routines: [],
  settings: {
    ...getState().settings,
    language: "en",
    // No window comes up on its own over the page.
    looksSeen: true,
    telemetryInvited: true,
    viewMode: "completo",
  },
  skills: [],
  you: "ana",
});
const answers: Partial<Record<Method, () => unknown>> = {
  listInvites: () => [],
  snapshot,
};

const { port1, port2 } = new MessageChannel();
let refusal: string | undefined;
// The answers to a save that wait for `answerSaves`, while they are held.
let held: (() => void)[] | undefined;
const saved = (params: unknown): Agent => {
  agent = { ...agent, ...(typeof params === "object" ? params : {}) };
  return agent;
};
const answerTo = ({ id, method, params }: Request): object => {
  if (method !== "updateAgent") {
    return { id, result: answers[method]?.() };
  }
  return refusal === undefined
    ? { id, result: saved(params) }
    : { error: refusal, id };
};
port2.addEventListener("message", ({ data }: MessageEvent<Request>) => {
  const answer = (): void => {
    port2.postMessage(answerTo(data));
  };
  if (data.method === "updateAgent" && held !== undefined) {
    held.push(answer);
  } else {
    answer();
  }
});
port2.start();
const ignore = (): void => {
  // Nothing of this happens here.
};
// Someone else saves this of the agent, and the page hears of it.
const otherSaves = (change: Partial<Agent>): void => {
  agent = { ...agent, ...change };
  const event: CoreEvent = { agent, type: "agent" };
  port2.postMessage({ event });
};
export type OtherSaves = typeof otherSaves;
// From here on, a save of this person's is refused, and this is why.
const refuseSaves = (why: string): void => {
  refusal = why;
};
export type RefuseSaves = typeof refuseSaves;
// From here on, a save waits for its answer, until they all come.
const holdSaves = (): void => {
  held = [];
};
export type HoldSaves = typeof holdSaves;
const answerSaves = (): void => {
  const late = held ?? [];
  held = undefined;
  for (const answer of late) {
    answer();
  }
};
export type AnswerSaves = typeof answerSaves;
Object.assign(window, {
  // The page of a server: the address says which screen opens.
  __TUCANO_WEB__: true,
  answerSaves,
  holdSaves,
  otherSaves,
  refuseSaves,
  tucano: {
    connect: () => {
      window.postMessage("core:port", "*", [port1]);
    },
    onNavigate: ignore,
    onUpdate: ignore,
    updateState: async () => ({ state: "idle" }),
    viewing: ignore,
  },
});

await import("../../src/renderer/src/main");
