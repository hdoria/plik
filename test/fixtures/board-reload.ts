// The app itself, from its entry (src/renderer/src/main.tsx), on the board, over a core that is not in the page: the
// test has it (`askCore`), so the page may start over and find it as it was left (test/board-reload-browser.test.ts).
// With `?pg`, the core of an installation whose data is in PostgreSQL, and `?you=` is who is signed in. With `?wiki`
// too, it has a wiki (test/wiki-reload-browser.test.ts). Made-up people, agents and to-dos.
import { getState } from "../../src/renderer/src/store";
import { toAgent } from "../../src/shared/agents";
import type {
  CoreEvent,
  Method,
  Request,
  Snapshot,
} from "../../src/shared/rpc";
import type { Agent } from "../../src/shared/types";

// What the core says to a request: nothing at all is an answer that was lost.
export type CoreAnswer =
  | { error: string }
  | { result: unknown }
  | { transport: number };
declare global {
  interface Window {
    askCore: (method: Method, params: unknown) => Promise<CoreAnswer>;
    hear: (event: CoreEvent) => void;
    toasted: () => string[];
  }
}

const query = new URLSearchParams(location.search);
const you = query.get("you") ?? "raven";
const agentOf = (id: string, name: string): Agent =>
  toAgent(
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
  );
const WIKI: Method[] = ["wiki", "wikiPage", "wikiSave"];
const METHODS: Method[] = [
  "removeTask",
  "saveTask",
  "snapshot",
  "tasks",
  ...(query.has("wiki") ? WIKI : []),
];
const snapshot = (): Snapshot => ({
  agents: [agentOf("cedar", "Cedar"), agentOf("rowan", "Rowan")],
  approvals: [],
  artifacts: [],
  browsers: [],
  computers: [],
  connectors: [],
  conversations: ["garden", "shed"].map((name) => ({
    createdAt: 1,
    createdBy: you,
    id: name,
    kind: "channel",
    members: ["cedar"],
    name,
  })),
  delegations: [],
  inbox: { approvals: [], questions: [] },
  isolatedComputers: false,
  memories: [],
  messages: [],
  packaged: false,
  people: [{ about: "", id: you, name: "Raven", role: "owner" }],
  platform: "linux",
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
  you,
  ...(query.has("pg")
    ? {
        postgres: {
          agents: { manage: false, service: "available" },
          boardReplies: [],
          keepsTaskTitle: true,
          methods: METHODS,
          pendingDms: [],
        },
      }
    : {}),
});

const { port1, port2 } = new MessageChannel();
const reply = async ({ id, method, params }: Request): Promise<void> => {
  port2.postMessage({
    id,
    ...(method === "snapshot"
      ? { result: snapshot() }
      : await window.askCore(method, params)),
  });
};
port2.addEventListener("message", ({ data }: MessageEvent<Request>) => {
  void reply(data);
});
port2.start();
const ignore = (): void => {
  // Nothing of this happens here.
};
Object.assign(window, {
  // The page of a server: the address says which screen opens.
  __TUCANO_WEB__: true,
  hear: (event: CoreEvent): void => {
    port2.postMessage({ event });
  },
  // What the page told the person at its foot.
  toasted: () => getState().toasts.map(({ text }) => text),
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
