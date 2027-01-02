// The app itself, from its entry (src/renderer/src/main.tsx), over a core that answers from a list, with two places that
// open a window drawn at the end of the page and not inside the app: the card of a routine, which has the one of its
// webhook, and a conversation where an answer came to nothing, which asks what should be different. For a browser to use
// what comes up over it all meanwhile (test/over-every-window-browser.test.ts): a note, someone calling, and the word that
// the program stopped. With `?server` in the address, the page of a server that is older is over this one, which keeps a
// bar at the top for it. Made-up people and agents.
import { noCallIn, openedWithCalls } from "../../src/renderer/src/calls";
import { getState, holdToasts, toast } from "../../src/renderer/src/store";
import { toAgent } from "../../src/shared/agents";
import type { AgentReplyView } from "../../src/shared/agents";
import type { Method, Request, Snapshot } from "../../src/shared/rpc";

const DM = "dm";
const cedar = toAgent(
  {
    createdAt: 1,
    handle: "cedar",
    id: "cedar",
    instructions: "",
    name: "Cedar",
    updatedAt: 1,
    wiki: "none",
  },
  false
);
const failed: AgentReplyView = {
  agentId: cedar.id,
  conversationId: DM,
  createdAt: 2,
  id: "failed",
  reason: "timeout",
  requestId: "asked",
  status: "failed",
};
const METHODS: Method[] = [
  "agentReplies",
  "configureRoutineWebhook",
  "declineCall",
  "listRoutines",
  "removeRoutineWebhook",
  "retryAgentReply",
  "routineRuns",
  "routineWebhook",
  "saveRoutine",
  "snapshot",
];
const snapshot = (): Snapshot => ({
  agents: [cedar],
  approvals: [],
  artifacts: [],
  browsers: [],
  computers: [],
  connectors: [],
  conversations: [
    { id: DM, kind: "dm", members: [cedar.id], name: "Cedar", owner: "raven" },
  ],
  delegations: [],
  inbox: { approvals: [], questions: [] },
  isolatedComputers: false,
  memories: [],
  messages: [],
  packaged: false,
  people: [
    { about: "", id: "raven", name: "Raven", role: "owner" },
    { about: "", id: "wren", name: "Wren", role: "member" },
  ],
  platform: "linux",
  postgres: {
    agents: { manage: true, service: "available" },
    boardReplies: [],
    methods: METHODS,
    pendingDms: [],
  },
  routines: [
    {
      agentId: cedar.id,
      conversationId: DM,
      createdAt: 1,
      enabled: true,
      id: "water",
      name: "Water the beds",
      owner: "raven",
      prompt: "See what is dry.",
      schedule: { days: [1], time: "09:00" },
      scope: "me",
    },
  ],
  settings: {
    ...getState().settings,
    language: "en",
    // No window comes up on its own over the page.
    looksSeen: true,
    telemetryInvited: true,
    viewMode: "completo",
  },
  skills: [],
  you: "raven",
});
const answers: Partial<Record<Method, () => unknown>> = {
  agentReplies: () => [failed],
  declineCall: () => {
    overEvery.declined += 1;
    noCallIn(DM);
  },
  listInvites: () => [],
  listRoutines: () => snapshot().routines,
  routineRuns: () => ({ messages: [], replies: [], since: 0 }),
  routineWebhook: () => ({ deliveries: [], manageable: true }),
  snapshot,
};

const { port1, port2 } = new MessageChannel();
port2.addEventListener("message", ({ data }: MessageEvent<Request>) => {
  port2.postMessage({ id: data.id, result: answers[data.method]?.() });
});
port2.start();
const ignore = (): void => {
  // Nothing of this happens here.
};
// `declined`: how many calls the page turned down. `pressed`: how many times the button of a note was. `rings`: someone
// calls. `says`: a note comes up, and waits there until the pointer has come and gone. `stops`: the program behind the
// page stops.
const overEvery = {
  declined: 0,
  pressed: 0,
  rings: (): void => {
    openedWithCalls([
      {
        conversationId: DM,
        id: "call",
        people: [{ id: "raven", ringsUntil: Date.now() + 600_000 }],
        startedAt: Date.now(),
        startedBy: "wren",
      },
    ]);
  },
  says: (): void => {
    holdToasts(true);
    toast("The seeds are in.", {
      label: "See them",
      run: () => {
        overEvery.pressed += 1;
      },
    });
  },
  stops: ignore,
};
export type OverEvery = typeof overEvery;
Object.assign(window, {
  // The page of a server: the address says which screen opens.
  __TUCANO_WEB__: true,
  overEvery,
  tucano: {
    connect: () => {
      window.postMessage("core:port", "*", [port1]);
    },
    onCoreDown: (tell: () => void) => {
      overEvery.stops = tell;
    },
    onNavigate: ignore,
    onUpdate: ignore,
    ...(location.search === "?server" && {
      servers: {
        list: async () => [{ id: "garden", name: "Garden", open: true }],
        onChanged: () => ignore,
      },
    }),
    updateState: async () => ({ state: "idle" }),
    viewing: ignore,
  },
});

await import("../../src/renderer/src/main");
