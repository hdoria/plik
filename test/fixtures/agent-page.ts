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
import type { Agent } from "../../src/shared/types";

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
const METHODS: Method[] = ["createAgent", "snapshot", "updateAgent"];
const snapshot = (): Snapshot => ({
  agents: [agent],
  approvals: [],
  artifacts: [],
  browsers: [],
  computers: [],
  connectors: [],
  conversations: [],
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
port2.addEventListener("message", ({ data }: MessageEvent<Request>) => {
  port2.postMessage(
    data.method === "updateAgent" && refusal !== undefined
      ? { error: refusal, id: data.id }
      : { id: data.id, result: answers[data.method]?.() }
  );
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
Object.assign(window, {
  // The page of a server: the address says which screen opens.
  __TUCANO_WEB__: true,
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
