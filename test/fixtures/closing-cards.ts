// The app itself, from its entry (src/renderer/src/main.tsx), where an agent proposes things in its conversation, each on a
// card, over a core that answers from a list: for a browser to close the cards (test/closing-cards-browser.test.ts), over
// the field and in "For you". `?asked` says how many it proposed, and with `more` two other things wait in "For you",
// each in a section of its own: the room for files, nearly full, and a message to read. `lines` says, one after the
// other, what else came to nothing there (LINES), each on a line over the field.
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
const LINES = {
  // Cut at the limit: it can go on.
  cut: { status: "done", truncated: true },
  failed: { reason: "timeout", status: "failed" },
  // Nothing to press but its X.
  final: { attemptUnavailable: true, reason: "timeout", status: "failed" },
  // Why the one that answers there leaves messages without an answer.
  lead: {
    leadOut: true,
    picked: "lead",
    reason: "timeout",
    status: "failed",
  },
} satisfies Record<string, Partial<AgentReplyView>>;
const isLine = (kind: string): kind is keyof typeof LINES =>
  Object.hasOwn(LINES, kind);
// All of the same message, which called several agents: the page has a line for each.
let lines = (asked.get("lines") ?? "")
  .split(",")
  .filter(isLine)
  .map((kind, at): AgentReplyView => ({
    agentId: cedar.id,
    conversationId: DM,
    createdAt: 100,
    id: `line-${at + 1}`,
    requestId: "request-lines",
    ...LINES[kind],
  }));
const proposed = (): AgentReplyView[] =>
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
const replies = (): AgentReplyView[] => [...lines, ...proposed()];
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
  "continueAgentReply",
  "decideApproval",
  "inbox",
  "readNotices",
  "retryAgentReply",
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
// Asked for again, a reply is over, and its line goes. Only once `answer` says so.
const again: { answer?: () => void } = {};
const askAgain = async ({ id }: { id: string }): Promise<void> => {
  await new Promise<void>((resolve) => {
    again.answer = resolve;
  });
  lines = lines.filter((one) => one.id !== id);
};
// What the page sent as messages.
const sent: string[] = [];
const answers: Partial<Record<Method, (params: never) => unknown>> = {
  agentReplies: replies,
  continueAgentReply: askAgain,
  // Nothing it proposes is done here: each is refused.
  decideApproval: ({ id }: Params<"decideApproval">) => {
    change(
      proposals.map((one) =>
        one.id === id ? { ...one, state: "refused", status: "refused" } : one
      )
    );
  },
  inbox,
  retryAgentReply: askAgain,
  sendMessage: ({ text }: Params<"sendMessage">) => {
    sent.push(text);
  },
  snapshot,
};
type Asked = Request & { params: never };
const answer = async ({ id, method, params }: Asked): Promise<void> => {
  port2.postMessage({ id, result: await answers[method]?.(params) });
};
port2.addEventListener("message", ({ data }: MessageEvent<Asked>) => {
  void answer(data);
});
port2.start();
const ignore = (): void => {
  // Nothing of this happens here.
};
// `remove`: the message that asked for one is deleted, and its card goes by itself, or another device asked for a reply
// again, and its line does. `settle`: a reply can't be asked for again any more. `answer`: the core takes the one that was.
const closingCards = {
  answer: (): void => {
    again.answer?.();
  },
  remove: (id: string): void => {
    lines = lines.filter((one) => one.id !== id);
    change(proposals.filter((one) => one.id !== id));
  },
  settle: (id: string): void => {
    lines = lines.map((one) =>
      one.id === id ? { ...one, attemptUnavailable: true } : one
    );
    change(proposals);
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
