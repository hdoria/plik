// The app itself, from its entry (src/renderer/src/main.tsx), where an agent proposes things in its conversation, each on a
// card, over a core that answers from a list: for a browser to close the cards (test/closing-cards-browser.test.ts), over
// the field and in "For you". `?asked` says how many it proposed, and with `more` two other things wait in "For you",
// each in a section of its own: the room for files, nearly full, and a message to read. `lines` says, one after the
// other, what else came to nothing there (LINES), each on a line over the field. `question` says how the agent asks this
// person something there (ASKED). With `later`, a decision on a card waits for `take`.
import { getState } from "../../src/renderer/src/store";
import type { AgentQuestionView } from "../../src/shared/agent-questions";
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
const ASKED = {
  // A button for each choice.
  one: { choices: ["Sales", "Costs"], question: "Which report?" },
  // Read over before they are sent.
  several: {
    choices: [],
    decisions: [
      {
        kind: "multiple",
        options: [{ label: "Sales" }, { label: "Costs" }],
        question: "Which report?",
      },
      { kind: "text", question: "For when?" },
    ],
    question: "Which report?",
  },
} satisfies Record<string, Partial<AgentQuestionView>>;
const isAsked = (kind: string): kind is keyof typeof ASKED =>
  Object.hasOwn(ASKED, kind);
// The same again, with another number.
const ask = (kind: string, number: number): AgentQuestionView[] =>
  isAsked(kind)
    ? [
        {
          createdAt: number,
          expiresAt: Date.now() + 86_400_000,
          id: `question-${number}`,
          messageId: `message-${number}`,
          status: "open",
          ...ASKED[kind],
        },
      ]
    : [];
const howAsked = asked.get("question") ?? "";
let questions = ask(howAsked, 1);
const asking = (): AgentReplyView[] =>
  questions.map((question) => ({
    agentId: cedar.id,
    conversationId: DM,
    createdAt: question.createdAt,
    id: `reply-${question.id}`,
    question,
    requestId: `request-${question.id}`,
    status: "done",
  }));
const replies = (): AgentReplyView[] => [...lines, ...asking(), ...proposed()];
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
  "answerDecision",
  "cancelQuestion",
  "continueAgentReply",
  "decideApproval",
  "inbox",
  "readNotices",
  "retryAgentReply",
  "sendMessage",
  "snapshot",
  "submitDecisions",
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
const askInstead = (next: AgentQuestionView[]): void => {
  questions = next;
  change(proposals);
};
// The question got its answer, as the server says it to each page this person has open.
const closeQuestion = (): void => {
  askInstead(
    questions.map((one) => ({ ...one, closedAt: 2, status: "answered" }))
  );
};
// What the page sent as messages.
const sent: string[] = [];
// The answers to a question and, with `later`, the decisions on a card, each on its way until `take` says whether the
// server took it.
const answered: string[] = [];
const onItsWay: { take?: (isTaken: boolean) => void } = {};
const untilTaken = async (words: string): Promise<void> => {
  answered.push(words);
  const isTaken = await new Promise<boolean>((resolve) => {
    onItsWay.take = resolve;
  });
  if (!isTaken) {
    throw new Error("Not now.");
  }
};
const takeAnswer = async (words: string): Promise<void> => {
  await untilTaken(words);
  closeQuestion();
};
const answers: Partial<Record<Method, (params: never) => unknown>> = {
  agentReplies: replies,
  cancelQuestion: async () => {
    await takeAnswer("cancelled");
  },
  continueAgentReply: askAgain,
  // Nothing it proposes is done here: each is refused.
  decideApproval: async ({ decision, id }: Params<"decideApproval">) => {
    if (asked.has("later")) {
      await untilTaken(`${decision} ${id}`);
    }
    change(
      proposals.map((one) =>
        one.id === id ? { ...one, state: "refused", status: "refused" } : one
      )
    );
  },
  inbox,
  retryAgentReply: askAgain,
  sendMessage: async ({ clientId, text }: Params<"sendMessage">) => {
    if (clientId?.startsWith("agent-question:") === true) {
      await takeAnswer(text);
    } else {
      sent.push(text);
    }
  },
  snapshot,
  submitDecisions: async () => {
    await takeAnswer("reviewed");
  },
};
type Asked = Request & { params: never };
const answer = async ({ id, method, params }: Asked): Promise<void> => {
  try {
    port2.postMessage({ id, result: await answers[method]?.(params) });
  } catch (error) {
    port2.postMessage({ error: String(error), id });
  }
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
// `end`: a proposal is over, decided on another device or out of time. `answerElsewhere`, `runOut` and `askNext`: how the
// question goes, the last with another in its place. `take`: whether what was on its way, an answer to it or a decision,
// got there.
const closingCards = {
  answer: (): void => {
    again.answer?.();
  },
  answerElsewhere: closeQuestion,
  answered,
  askNext: (): void => {
    askInstead(ask(howAsked, 2));
  },
  end: (id: string, status: "expired" | "refused"): void => {
    change(
      proposals.map((one) =>
        one.id === id ? { ...one, state: status, status } : one
      )
    );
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
  // The page itself counts the time, with no word from the server.
  runOut: (): void => {
    askInstead(
      questions.map((one) => ({ ...one, expiresAt: Date.now() + 50 }))
    );
  },
  sent,
  take: (isTaken: boolean): void => {
    onItsWay.take?.(isTaken);
  },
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
