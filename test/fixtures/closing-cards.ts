// The app itself, from its entry (src/renderer/src/main.tsx), where an agent proposes things in its conversation, each on a
// card, over a core that answers from a list: for a browser to close the cards (test/closing-cards-browser.test.ts), over
// the field and in "For you". `?asked` says how many it proposed, and with `more` two other things wait in "For you",
// each in a section of its own: the room for files, nearly full, and a message to read.
import { getState } from "../../src/renderer/src/store";
import { toAgent } from "../../src/shared/agents";
import type { AgentReplyView } from "../../src/shared/agents";
import type {
  CoreEvent,
  Method,
  Params,
  Request,
  Snapshot,
} from "../../src/shared/rpc";
import type { ToolProposalView } from "../../src/shared/tool-approvals";
import type { Agent, Inbox } from "../../src/shared/types";

const DM = "dm";
const asked = new URLSearchParams(location.search);
const cedar: Agent = toAgent(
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
// The oldest first, as the cards are: their words can be changed before they are approved.
let proposals = Array.from(
  { length: Number(asked.get("asked")) },
  (_, at): ToolProposalView => {
    const name = `room-${at + 1}`;
    return {
      channelName: name,
      createdAt: at + 1,
      editable: { args: { name }, tool: "create_channel" },
      expiresAt: Number.MAX_SAFE_INTEGER,
      id: name,
      state: "pending",
      status: "pending",
      tool: "create_channel",
    };
  }
);
const replies = (): AgentReplyView[] =>
  proposals
    .map((proposal): AgentReplyView => ({
      agentId: cedar.id,
      conversationId: DM,
      createdAt: proposal.createdAt,
      id: `reply-${proposal.id}`,
      proposal,
      requestId: `request-${proposal.id}`,
      status: "done",
    }))
    .toReversed();
const more: Pick<Inbox, "fileRoom" | "notices"> = {
  fileRoom: { limit: 1000, since: 1, used: 900 },
  notices: [
    {
      at: 1,
      author: { id: cedar.id, kind: "agent" },
      conversationId: DM,
      id: "notice",
      text: "The seeds came in.",
      why: "mention",
    },
  ],
};
const inbox = (): Inbox => ({
  approvals: [],
  ...(asked.has("more") ? more : {}),
  questions: [],
  toolProposals: proposals
    .filter(({ status }) => status === "pending")
    .map((proposal) => ({
      agentId: cedar.id,
      conversationId: DM,
      proposal,
    })),
});
const METHODS: Method[] = [
  "agentReplies",
  "decideApproval",
  "inbox",
  "readNotices",
  "sendMessage",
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
  inbox: inbox(),
  isolatedComputers: false,
  memories: [],
  messages: [],
  packaged: false,
  people: [{ about: "", id: "raven", name: "Raven", role: "owner" }],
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
    // No window comes up on its own over the cards.
    looksSeen: true,
    telemetryInvited: true,
    viewMode: "completo",
  },
  skills: [],
  you: "raven",
});

const { port1, port2 } = new MessageChannel();
const tell = (event: CoreEvent): void => {
  port2.postMessage({ event });
};
const change = (next: ToolProposalView[]): void => {
  proposals = next;
  tell({ conversationId: DM, replies: replies(), type: "agent_replies" });
};
// What the page sent as messages.
const sent: string[] = [];
const answers: Partial<Record<Method, (params: never) => unknown>> = {
  agentReplies: replies,
  // Nothing it proposes is done here: each is refused.
  decideApproval: ({ id }: Params<"decideApproval">) => {
    change(
      proposals.map((one) =>
        one.id === id ? { ...one, state: "refused", status: "refused" } : one
      )
    );
  },
  inbox,
  sendMessage: ({ text }: Params<"sendMessage">) => {
    sent.push(text);
  },
  snapshot,
};
type Asked = Request & { params: never };
port2.addEventListener("message", ({ data }: MessageEvent<Asked>) => {
  port2.postMessage({
    id: data.id,
    result: answers[data.method]?.(data.params),
  });
});
port2.start();
const ignore = (): void => {
  // Nothing of this happens here.
};
// `remove`: the message that asked for one is deleted, and its card goes by itself.
const closingCards = {
  remove: (id: string): void => {
    change(proposals.filter((one) => one.id !== id));
  },
  sent,
};
export type ClosingCards = typeof closingCards;
Object.assign(window, {
  // The page of a server: the address says which screen opens.
  __TUCANO_WEB__: true,
  closingCards,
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
