// What waits for the person comes as a list, and what is answered leaves it: the
// next one comes up to its place. When the server answers between the two clicks
// of a double click, the second one lands on the next item, which the person has
// not read, and answers nothing there. A click of its own does, and so do Enter
// and Space. The real store, with the server replaced at the RPC boundary.
import { setImmediate as settled } from "node:timers/promises";

import { parseHTML } from "linkedom";
import { act, useEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import type { AgentReplyView } from "../src/shared/agents";
import type { Doc, InboxDoc, InboxDocDate } from "../src/shared/docs";
import { INBOX_NOTICES } from "../src/shared/inbox-notices";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import {
  ACCESS_REQUEST,
  CONNECT_ACCOUNT,
  personScope,
} from "../src/shared/types";
import type {
  Agent,
  Approval,
  Delegation,
  Inbox,
  InboxLimit,
  InboxNotice,
  InboxProposal,
  Memory,
  Message,
  Person,
  Routine,
  Skill,
  Task,
  TucaLeave,
  WikiChange,
  WikiFinding,
} from "../src/shared/types";
import { COFRE } from "../src/shared/vault";
import { AGAIN, fingerOf, LATER } from "./helpers/finger";
import { focusShows } from "./helpers/focus-shows";
import { keyboardOf } from "./helpers/keyboard";

// Read once: the lists order what they hold by its date, and a busy machine takes its time between two readings.
const NOW = Date.now();

const noop = (): void => {};
const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(document, { hasFocus: () => true, oninput: null });
Object.assign(window, { tucano: { onNavigate: noop, viewing: noop } });
Object.assign(window.HTMLElement.prototype, {
  animate: noop,
  getBoundingClientRect: () => ({ height: 0, left: 0, top: 0, width: 0 }),
  scrollIntoView: noop,
});
Object.assign(globalThis, {
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: class {
    observe = noop;
    unobserve = noop;
    disconnect = noop;
  },
  addEventListener: window.addEventListener.bind(window),
  cancelAnimationFrame: clearTimeout,
  document,
  getComputedStyle: () => ({ transform: "none" }),
  localStorage: { getItem: () => null, removeItem: noop, setItem: noop },
  matchMedia: () => ({
    addEventListener: noop,
    matches: false,
    removeEventListener: noop,
  }),
  removeEventListener: window.removeEventListener.bind(window),
  requestAnimationFrame: (paint: (at: number) => void) =>
    setTimeout(paint, 0, 0),
  window,
});
const { focus, press } = keyboardOf({ document, window });
const finger = fingerOf({ document, window });
focusShows(window, () => true);

const FAR = Number.MAX_SAFE_INTEGER;
const LIA: Agent = {
  archived: false,
  color: "sky",
  computer: false,
  effort: "low",
  grants: {},
  handle: "lia",
  id: "lia",
  instructions: "",
  limit: 0,
  memory: "auto",
  modelId: "sonnet",
  name: "Lia",
  role: "",
  used: 0,
};
// The first of each list is the newest, as Início orders them.
const IDS = ["one", "two"] as const;
const age = (id: string): number => (id === "one" ? 2 : 1);

const approval = (id: string, more: Partial<Approval> = {}): Approval => ({
  agentId: "lia",
  args: {},
  connectorId: "tracker",
  connectorName: "Tracker",
  conversationId: "dm",
  createdAt: age(id),
  expiresAt: FAR,
  hash: id,
  highRisk: false,
  id,
  messageId: `m-${id}`,
  state: "pending",
  tool: "zzz",
  why: `Because of ${id}.`,
  ...more,
});
const memory = (id: string, more: Partial<Memory> = {}): Memory => ({
  agentId: "lia",
  confirmedAt: age(id),
  createdAt: age(id),
  id,
  messageIds: [],
  origin: "agent",
  scope: personScope("ana"),
  state: "pending",
  text: `About ${id}`,
  ...more,
});
const skill = (id: string): Skill => ({
  agents: [],
  body: "Do it.",
  createdAt: age(id),
  description: `When ${id}.`,
  id,
  name: id,
  proposedBy: "lia",
  state: "pending",
  updatedAt: age(id),
});
const doc = (id: string): Doc => ({
  catalogedAt: null,
  createdAt: age(id),
  createdBy: "agent:lia",
  filing: null,
  folderId: "f",
  hash: id,
  id,
  kind: "pdf",
  name: `${id}.pdf`,
  officialVersion: null,
  origin: {},
  routineId: null,
  size: 1,
  status: "review",
  statusAt: null,
  statusBy: null,
  statusNote: "",
  summary: "",
  trashedAt: null,
  updatedAt: age(id),
  updatedBy: "agent:lia",
  version: 1,
});
const file = (id: string): InboxDoc => ({ doc: doc(id), folderPath: ["F"] });
const date = (id: string): InboxDocDate => ({
  date: {
    date: "2030-01-01",
    docId: `d-${id}`,
    id,
    routineId: null,
    state: "open",
    what: "Renewal",
  },
  daysLeft: 9,
  doc: doc(`d-${id}`),
  folderPath: [],
});
const question = (
  id: string,
  more: Partial<Inbox["questions"][number]> = {}
): Inbox["questions"][number] => ({
  agentId: "lia",
  askedTo: "bia",
  confirm: "pending",
  conversationId: "dm",
  createdAt: age(id),
  deadlineAt: FAR,
  id,
  requestedBy: "ana",
  state: "open",
  text: "Which day?",
  ...more,
});
const DECISIONS = [
  {
    kind: "single" as const,
    options: [{ label: "Monday" }, { label: "Friday" }],
    question: "Which day?",
  },
];
const proposal = (id: string): InboxProposal => ({
  agentId: "lia",
  at: age(id),
  by: "bia",
  id,
  proposal: { kind: "channel", members: [], name: `room-${id}` },
});
const change = (
  id: string,
  state: WikiChange["state"] = "pending"
): WikiChange => ({
  at: age(id),
  by: "auto",
  id,
  ops: [{ op: "create", page: id, text: "Text" }],
  state,
});
const finding = (id: string): WikiFinding => ({
  at: age(id),
  id,
  kind: "log",
  pages: [id],
  text: `Long ${id}`,
});
const task = (id: string, position: number): Task => ({
  agentId: "lia",
  createdAt: 1,
  id,
  owner: "ana",
  position,
  title: `Do ${id}`,
});
const routine = (id: string): Routine => ({
  agentId: "lia",
  conversationId: "dm",
  createdAt: age(id),
  enabled: true,
  id,
  name: `Report ${id}`,
  owner: "ana",
  prompt: `Send ${id}`,
  schedule: { days: [1], time: "09:00" },
});
const leave = (id: string): TucaLeave => ({
  at: age(id),
  id,
  kind: `Looking up ${id}`,
  person: "ana",
  uses: 1,
  web: true,
  what: `Look up ${id}`,
});
const notice = (id: string): InboxNotice => ({
  at: age(id),
  author: { id: "lia", kind: "agent" },
  conversationId: "dm",
  id,
  text: `About ${id}`,
  why: "mention",
});
const limit = (id: string): InboxLimit => ({
  id,
  limit: 100,
  name: id,
  of: "agent",
  used: 90,
});
const joiner = (id: string): Person => ({
  about: "",
  id,
  name: `Person ${id}`,
  role: "member",
});
const archived = (id: string): Agent => ({
  ...LIA,
  archived: true,
  handle: id,
  id,
  name: `Agent ${id}`,
});
// What an agent answered in its conversation, as the server on PostgreSQL says it.
const replyOf = (
  id: string,
  more: Partial<AgentReplyView> = {}
): AgentReplyView => ({
  agentId: id,
  conversationId: "dm",
  createdAt: age(id),
  id: `r-${id}`,
  requestId: "asked",
  status: "failed",
  ...more,
});
// One that ended by proposing a channel, which waits for the person. The first asked for is the first on the page.
const proposing = (id: (typeof IDS)[number]): AgentReplyView => ({
  ...replyOf(id, { agentId: "lia", requestId: `m-${id}`, status: "done" }),
  createdAt: 1 + IDS.indexOf(id),
  proposal: {
    channelName: `room-${id}`,
    createdAt: 1 + IDS.indexOf(id),
    expiresAt: FAR,
    id,
    state: "pending",
    status: "pending",
    tool: "create_channel",
  },
});
// A reply of the Tuca that changed two agents, each still to be undone.
const applied = (): Message => ({
  at: 1,
  author: { id: "lia", kind: "agent" },
  conversationId: "dm",
  id: "applied",
  run: {
    proposals: IDS.map((id) => ({
      agentId: id,
      changes: {},
      kind: "agent",
      state: "applied",
      undo: { until: FAR },
    })),
    status: "done",
    steps: [],
  },
  text: "",
});
// A request on the board, and its reply that waits for the person.
const asked = (
  id: string,
  at: number,
  run: Partial<Message["run"]>
): Message[] => [
  {
    at,
    author: { id: "ana", kind: "person" },
    conversationId: "dm",
    id: `q-${id}`,
    text: `Do ${id}`,
  },
  {
    at: at + 1,
    author: { id: "lia", kind: "agent" },
    conversationId: "dm",
    id,
    run: { replyTo: `q-${id}`, status: "done", steps: [], ...run },
    text: "",
  },
];

// What waits, on the server.
interface Waiting {
  // Whoever answers besides Lia, archived or not.
  agents: Agent[];
  approvals: Approval[];
  changes: WikiChange[];
  delegations: Delegation[];
  docDates: InboxDocDate[];
  documents: InboxDoc[];
  findings: WikiFinding[];
  // The wiki's pages that wait to be given to the team, by title.
  held: string[];
  joined: NonNullable<Inbox["joined"]>;
  leaves: TucaLeave[];
  limits: InboxLimit[];
  memories: Memory[];
  messages: Message[];
  notices: InboxNotice[];
  // How many of them the page is given at once.
  noticesAtOnce: number;
  proposals: InboxProposal[];
  questions: Inbox["questions"];
  // The latest first.
  replies: AgentReplyView[];
  routines: Routine[];
  skills: Skill[];
  tasks: Task[];
}
const NOTHING: Waiting = {
  agents: [],
  approvals: [],
  changes: [],
  delegations: [],
  docDates: [],
  documents: [],
  findings: [],
  held: [],
  joined: [],
  leaves: [],
  limits: [],
  memories: [],
  messages: [],
  notices: [],
  noticesAtOnce: INBOX_NOTICES,
  proposals: [],
  questions: [],
  replies: [],
  routines: [],
  skills: [],
  tasks: [],
};
let waiting = NOTHING;
let people: Person[];
let lia: Agent;
// What a server on PostgreSQL answers. None: the older installation, which answers all.
let served: Method[] | undefined;
// The page remembers the proposals it closed for as long as it is open, which here is the whole file: each test has its own.
let turn = 0;
const own = (id: string): string => `${id}-${turn}`;
const repliesNow = (): AgentReplyView[] =>
  waiting.replies.map((r) =>
    r.proposal
      ? { ...r, proposal: { ...r.proposal, id: own(r.proposal.id) } }
      : r
  );
const inboxNow = (): Inbox => ({
  approvals: waiting.approvals,
  docDates: waiting.docDates,
  documents: waiting.documents,
  joined: waiting.joined,
  limits: waiting.limits,
  ...(waiting.notices.length > waiting.noticesAtOnce && { moreNotices: true }),
  notices: waiting.notices.slice(0, waiting.noticesAtOnce),
  proposals: waiting.proposals,
  questions: waiting.questions,
  toolProposals: repliesNow().flatMap(
    ({ agentId, conversationId, proposal: p }) =>
      p?.status === "pending" ? [{ agentId, conversationId, proposal: p }] : []
  ),
});
let emit: (e: CoreEvent) => void = noop;
// What the server was told, in order.
const told = vi.fn<(method: Method, id: string, answer?: unknown) => void>();

// Answered: it waits no more, and whoever has the page open hears so.
const leaves = (
  id: string,
  list: "docDates" | "documents" | "proposals" | "questions"
): void => {
  waiting = {
    ...waiting,
    docDates: waiting.docDates.filter(
      (d) => list !== "docDates" || d.date.id !== id
    ),
    documents: waiting.documents.filter(
      (d) => list !== "documents" || d.doc.id !== id
    ),
    proposals: waiting.proposals.filter(
      (p) => list !== "proposals" || p.id !== id
    ),
    questions: waiting.questions.filter(
      (q) => list !== "questions" || q.id !== id
    ),
  };
  emit({ inbox: inboxNow(), type: "inbox" });
};
const goesOn = (id: string): void => {
  const reply = waiting.messages.find((m) => m.id === id);
  if (reply?.run) {
    emit({
      message: { ...reply, run: { ...reply.run, status: "working" } },
      type: "message",
    });
  }
};
const settleApproval = (id: string, state: Approval["state"]): void => {
  const was = waiting.approvals.find((a) => a.id === id)!;
  waiting = {
    ...waiting,
    approvals: waiting.approvals.filter((a) => a.id !== id),
  };
  emit({ approval: { ...was, state }, type: "approval" });
  emit({ inbox: inboxNow(), type: "inbox" });
  goesOn(id);
};
// Approved, and the channel made.
const settleProposal = (id: string): void => {
  waiting = {
    ...waiting,
    replies: waiting.replies.map((r) =>
      r.proposal && own(r.proposal.id) === id
        ? {
            ...r,
            proposal: { ...r.proposal, state: "approved", status: "done" },
          }
        : r
    ),
  };
  emit({ conversationId: "dm", replies: repliesNow(), type: "agent_replies" });
};
const forget = (id: string): void => {
  waiting = {
    ...waiting,
    memories: waiting.memories.filter((m) => m.id !== id),
  };
  emit({ id, type: "memory_removed" });
};
const settleChange = (id: string): void => {
  waiting = {
    ...waiting,
    changes: waiting.changes.filter((c) => c.id !== id),
  };
  emit({ type: "wiki" });
};
// The server on PostgreSQL only says that there is news, and the page reads it again.
const inboxNews = (): void => {
  emit(served ? { type: "inbox" } : { inbox: inboxNow(), type: "inbox" });
};
type Answers = {
  [M in Method]?: (params: Params<M>) => Result<M>;
};
const answers: Answers = {
  agentReplies: () => repliesNow(),
  answerKeyRequest: ({ answer }) => {
    told("answerKeyRequest", answer.id, answer.existing);
    settleApproval(answer.id, "approved");
  },
  applyProposal: ({ messageId }) => {
    told("applyProposal", messageId);
    leaves(messageId, "proposals");
    return { id: "made" };
  },
  archiveAgent: ({ archived: away, id }) => {
    told("archiveAgent", id, away);
    const was = waiting.agents.find((a) => a.id === id)!;
    emit({ agent: { ...was, archived: away }, type: "agent" });
  },
  archiveSkill: ({ archived: away, id }) => {
    told("archiveSkill", id, away);
    const was = waiting.skills.find((k) => k.id === id)!;
    emit({
      skill: { ...was, state: away ? "archived" : "active" },
      type: "skill",
    });
  },
  cancelQuestion: ({ messageId }) => {
    told("cancelQuestion", messageId);
    leaves(messageId, "questions");
    goesOn(messageId);
  },
  confirmMemory: ({ id }) => {
    told("confirmMemory", id);
    const was = waiting.memories.find((m) => m.id === id)!;
    emit({ memory: { ...was, confirmedAt: Date.now() }, type: "memory" });
  },
  confirmQuestion: ({ id, ok }) => {
    told("confirmQuestion", id, ok);
    leaves(id, "questions");
  },
  continueRun: ({ messageId }) => {
    told("continueRun", messageId);
    goesOn(messageId);
  },
  decideApproval: ({ always, askEach, decision, id }) => {
    const how = always === true ? "always" : decision;
    told("decideApproval", id, askEach === true ? "each time" : how);
    if (waiting.replies.length > 0) {
      settleProposal(id);
    } else {
      settleApproval(id, decision);
    }
  },
  decideMemory: ({ accept, id }) => {
    told("decideMemory", id, accept);
    if (accept) {
      const was = waiting.memories.find((m) => m.id === id)!;
      emit({ memory: { ...was, state: "active" }, type: "memory" });
    } else {
      forget(id);
    }
  },
  decideSkill: ({ approve, id }) => {
    told("decideSkill", id, approve);
    emit({ id, type: "skill_removed" });
  },
  dismissAiLimit: ({ id }) => {
    told("dismissAiLimit", id!);
    waiting = { ...waiting, limits: waiting.limits.filter((l) => l.id !== id) };
    inboxNews();
  },
  dismissProposal: ({ messageId }) => {
    told("dismissProposal", messageId);
    leaves(messageId, "proposals");
  },
  docDateDismiss: ({ id }) => {
    told("docDateDismiss", id);
    leaves(id, "docDates");
  },
  docDecide: ({ id, ok }) => {
    told("docDecide", id, ok);
    leaves(id, "documents");
    return doc(id);
  },
  docRemind: ({ id }) => {
    told("docRemind", id);
    leaves(id, "docDates");
    return { routineId: "r" };
  },
  forgetMemory: ({ id }) => {
    told("forgetMemory", id);
    forget(id);
  },
  inbox: () => inboxNow(),
  joinedNoticeSeen: ({ personId }) => {
    told("joinedNoticeSeen", personId);
    waiting = {
      ...waiting,
      joined: waiting.joined.filter((j) => j.personId !== personId),
    };
    inboxNews();
  },
  openPair: ({ personId }) => {
    told("openPair", personId);
    return "dm";
  },
  purgeMemory: ({ id }) => {
    told("purgeMemory", id);
    forget(id);
  },
  readNotices: ({ ids = [] }) => {
    told("readNotices", ids.join(" "));
    waiting = {
      ...waiting,
      notices: waiting.notices.filter((n) => !ids.includes(n.id)),
    };
    inboxNews();
  },
  removeRoutine: ({ id }) => {
    told("removeRoutine", id);
    waiting = {
      ...waiting,
      routines: waiting.routines.filter((r) => r.id !== id),
    };
    emit({ id, type: "routine_removed" });
  },
  removeTucaLeave: ({ id }) => {
    told("removeTucaLeave", id);
    waiting = { ...waiting, leaves: waiting.leaves.filter((l) => l.id !== id) };
    emit({ leaves: waiting.leaves, type: "leaves" });
  },
  retryRun: ({ messageId }) => {
    told("retryRun", messageId);
    goesOn(messageId);
  },
  snapshot: () => {
    const { postgres, ...snapshot } = postgresSnapshot(
      {
        agents: [lia, ...waiting.agents],
        boardReplies: [],
        conversations: [
          {
            id: "dm",
            kind: "dm",
            members: ["lia"],
            name: "lia",
            owner: "ana",
          },
        ],
        former: [],
        managesAgents: true,
        memories: waiting.memories,
        messages: waiting.messages,
        pendingDms: [],
        people,
        you: "ana",
      },
      {
        // Without it, the page asks for no replies.
        ...(served?.includes("agentReplies") === true && {
          agents: { manage: false, service: "available" },
        }),
        installation: "Casa",
        methods: served ?? [],
        name: "Ana",
        prefs: {},
      }
    );
    return {
      ...snapshot,
      ...(served && { postgres }),
      approvals: waiting.approvals,
      delegations: waiting.delegations,
      inbox: inboxNow(),
      leaves: waiting.leaves,
      routines: waiting.routines,
      skills: waiting.skills,
    };
  },
  startTask: ({ id }) => {
    told("startTask", id);
    waiting = { ...waiting, tasks: waiting.tasks.filter((t) => t.id !== id) };
    emit({ for: "ana", type: "tasks" });
    return { conversationId: "dm" };
  },
  tasks: () => waiting.tasks,
  undoProposal: ({ index }) => {
    told("undoProposal", IDS[index!]!);
    const reply = waiting.messages.find((m) => m.id === "applied")!;
    const message: Message = {
      ...reply,
      run: {
        ...reply.run!,
        proposals: reply.run!.proposals!.map((p, i) =>
          i === index ? { ...p, state: "undone" } : p
        ),
      },
    };
    waiting = { ...waiting, messages: [message] };
    emit({ message, type: "message" });
  },
  vaultKeys: () => [
    {
      agents: [],
      approve: false,
      createdAt: 1,
      hint: "",
      id: "k",
      name: "KEY",
      updatedAt: 1,
    },
  ],
  wiki: () => ({
    dir: "",
    findings: waiting.findings.length,
    graph: { edges: [], nodes: [] },
    held: waiting.held.map((title) => ({ at: 1, title })),
    kinds: [],
    log: [],
    pages: [],
    pending: waiting.changes.length,
    recent: [],
    server: true,
    sources: 0,
  }),
  wikiApplyChange: ({ id }) => {
    told("wikiApplyChange", id);
    settleChange(id);
    return { ...change(id), state: "applied" };
  },
  wikiChanges: ({ state }) => waiting.changes.filter((c) => c.state === state),
  wikiDismissFinding: ({ id }) => {
    told("wikiDismissFinding", id);
    waiting = {
      ...waiting,
      findings: waiting.findings.filter((f) => f.id !== id),
    };
    emit({ type: "wiki" });
  },
  wikiRedoChange: ({ id }) => {
    told("wikiRedoChange", id);
    settleChange(id);
    return 1;
  },
  wikiRefuseChange: ({ id }) => {
    told("wikiRefuseChange", id);
    settleChange(id);
  },
  wikiRelease: ({ title }) => {
    told("wikiRelease", title);
    waiting = { ...waiting, held: waiting.held.filter((t) => t !== title) };
    emit({ type: "wiki" });
  },
  wikiReview: () => ({ at: 1, findings: waiting.findings, running: false }),
  wikiSources: () => [],
};
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: async <M extends Method>(
    method: M,
    ...[params]: Params<M> extends undefined ? [] : [Params<M>]
  ): Promise<Result<M>> => {
    const answer: Answers[M] = answers[method];
    if (answer === undefined) {
      throw new Error(`Nothing answers ${method}`);
    }
    return await Promise.resolve(answer(params!));
  },
  connect: async (apply: typeof emit) => {
    emit = apply;
    await Promise.resolve();
  },
  disconnect: noop,
}));

const { createRoot } = await import("react-dom/client");
const store = await import("../src/renderer/src/store");
const { BoardPage } = await import("../src/renderer/src/components/Board");
const { MemoryNotes, RoutineNotes } =
  await import("../src/renderer/src/components/Conversation");
const { Dialogs } = await import("../src/renderer/src/components/Dialogs");
const { JoinedNotice } =
  await import("../src/renderer/src/components/InviteFlow");
const { MemoryPage } = await import("../src/renderer/src/components/Memory");
const { TucaLeavesMenu } =
  await import("../src/renderer/src/components/Onboarding");
const { InboxPage } = await import("../src/renderer/src/components/Pages");
const { AgentReplyStatus } =
  await import("../src/renderer/src/components/PostgresAgents");
const { SkillsPage } = await import("../src/renderer/src/components/Skills");
const { WikiView } = await import("../src/renderer/src/components/Wiki");
const { Sending } = await import("../src/renderer/src/components/docs/doc-ui");
const { useInboxUpload } =
  await import("../src/renderer/src/components/docs/upload");
const { Decide } = await import("../src/renderer/src/components/leve/Decide");
const { Files } = await import("../src/renderer/src/components/leve/Files");
const { Home } = await import("../src/renderer/src/components/leve/Home");
const { LeveArranged } =
  await import("../src/renderer/src/components/leve/Message");
const { JoinedCards } =
  await import("../src/renderer/src/components/leve/team/Arrival");
const { SharedWaiting } =
  await import("../src/renderer/src/components/leve/team/SharedWaiting");

let root: Root;
const button = (label: string): Element | undefined =>
  [...document.querySelectorAll("button")].find(
    // An icon says what it does only to who can't see it.
    (b) =>
      (b.textContent.trim() ||
        (b.getAttribute("aria-label") ?? b.getAttribute("title"))) === label
  );
// `count`: which click of the same burst it is, as the browser tells it.
const click = async (el: Element | undefined, count: number): Promise<void> => {
  await act(async () => {
    el!.dispatchEvent(
      Object.assign(new window.Event("click", { bubbles: true }), {
        detail: count,
      })
    );
    await settled();
  });
};
const tap = async (el: Element | undefined, after: number): Promise<void> => {
  await act(async () => {
    const says = finger(el!, after);
    el!.dispatchEvent(
      Object.assign(new window.Event("click", { bubbles: true }), says)
    );
    await settled();
  });
};

interface List {
  // The agent, when something of its own is needed for the card.
  agent?: Partial<Agent>;
  // The button that answers, and what it tells the server.
  answer: () => string;
  // What opens the list on that page.
  first?: () => string;
  // What settles both, before: only what is over can be closed.
  settles?: () => string;
  // The window that has the list.
  dialog?: Parameters<typeof store.openDialog>[0];
  // What the button also tells the server of the item, before that.
  before?: Method;
  // Which of them are still on the page, where the server hears nothing.
  left?: () => string[];
  page: ReactNode;
  // Whoever is there besides Ana.
  others?: Person[];
  says?: [method: Method, answer?: unknown];
  // On PostgreSQL, with what its server answers.
  serves?: Method[];
  view?: Parameters<typeof store.navigate>[0];
  waits: Partial<Waiting>;
  what: string;
}
const show = async (list: List): Promise<void> => {
  const {
    agent,
    dialog,
    first,
    others = [],
    page,
    settles,
    view,
    waits,
  } = list;
  // Without either, nothing here would tell what the second click did.
  expect(list.says ?? list.left).toBeDefined();
  served = list.serves;
  waiting = { ...NOTHING, ...waits };
  people = [{ about: "", id: "ana", name: "Ana", role: "owner" }, ...others];
  lia = { ...LIA, ...agent };
  await act(async () => {
    await store.start();
  });
  await act(async () => {
    if (view) {
      store.navigate(view);
    }
    if (dialog) {
      store.openDialog(dialog);
    }
    root.render(page);
    await settled();
  });
  if (first) {
    await click(button(first()), 1);
  }
  if (settles) {
    await click(button(settles()), 1);
    await click(button(settles()), 1);
    expect(list.left?.()).toStrictEqual([...IDS]);
    told.mockClear();
  }
};
const saidOf = ({ before, says }: List, ids: readonly string[]) =>
  says === undefined
    ? []
    : ids.flatMap((id) => [
        ...(before ? [[before, id]] : []),
        [says[0], id, ...says.slice(1)],
      ]);
// What was answered so far, and what it is once these were.
const answered = ({ left }: List) => ({
  left: left?.(),
  told: told.mock.calls,
});
const once = (list: List, ids: readonly string[]) => ({
  left: list.left && IDS.filter((id) => !ids.includes(id)),
  told: saidOf(list, ids),
});

// What got arranged in a reply, with the reply as the page has it now.
const Arranged = ({ run }: Pick<Message, "run">): ReactNode => {
  const message = store.useStore((s) =>
    store.messagesIn(s, "dm").find((m) => m.id === "applied")
  );
  return <LeveArranged message={message ?? { ...applied(), run }} />;
};
const arranged: Message["run"] = { status: "done", steps: [] };

const whoJoined: Pick<List, "others" | "says" | "waits"> = {
  others: IDS.map(joiner),
  says: ["joinedNoticeSeen"],
  waits: { joined: IDS.map((id) => ({ at: age(id), personId: id })) },
};
const leve: List[] = [
  {
    answer: () => L("ui.leve.home.goAhead2"),
    page: <Home />,
    says: ["decideApproval", "approved"],
    waits: { approvals: IDS.map((id) => approval(id)) },
    what: "In Leve, allowing a request",
  },
  {
    answer: () => L("ui.leve.home.no"),
    page: <Home />,
    says: ["decideApproval", "refused"],
    waits: { approvals: IDS.map((id) => approval(id, { highRisk: true })) },
    what: "In Leve, refusing a request with no way back",
  },
  {
    answer: () => L("ui.leve.home.notNow"),
    page: <Home />,
    says: ["decideApproval", "refused"],
    waits: {
      approvals: IDS.map((id) =>
        approval(id, { account: "ana", tool: CONNECT_ACCOUNT })
      ),
    },
    what: "In Leve, not connecting an account",
  },
  {
    answer: () => L("ui.leve.home.keep"),
    page: <Home />,
    says: ["decideMemory", true],
    waits: { memories: IDS.map((id) => memory(id)) },
    what: "In Leve, keeping what a colleague noticed",
  },
  {
    answer: () => L("ui.leve.home.noNeed"),
    page: <Home />,
    says: ["decideMemory", false],
    waits: { memories: IDS.map((id) => memory(id)) },
    what: "In Leve, leaving what a colleague noticed",
  },
  {
    answer: () => L("ui.leve.home.keepItForNextTime"),
    page: <Home />,
    says: ["decideSkill", true],
    waits: { skills: IDS.map(skill) },
    what: "In Leve, keeping a way of doing it",
  },
  {
    answer: () => L("ui.leve.home.noNeed"),
    page: <Home />,
    says: ["decideSkill", false],
    waits: { skills: IDS.map(skill) },
    what: "In Leve, leaving a way of doing it",
  },
  {
    answer: () => L("ui.leve.files.keep"),
    page: <Files tab="sabe" />,
    says: ["decideMemory", true],
    waits: { memories: IDS.map((id) => memory(id)) },
    what: "In Leve's Files, keeping what the team noticed",
  },
  {
    answer: () => L("ui.leve.files.no"),
    page: <Files tab="sabe" />,
    says: ["decideMemory", false],
    waits: { memories: IDS.map((id) => memory(id)) },
    what: "In Leve's Files, leaving what the team noticed",
  },
  {
    answer: () => L("ui.leve.files.forget"),
    page: <Files tab="sabe" />,
    says: ["forgetMemory"],
    waits: { memories: IDS.map((id) => memory(id, { state: "active" })) },
    what: "In Leve's Files, forgetting what the team knows",
  },
  {
    answer: () => L("ui.leve.team.sharedWaiting.approve"),
    page: <SharedWaiting />,
    says: ["docDecide", true],
    waits: { documents: IDS.map(file) },
    what: "In Leve's Files, approving a file",
  },
  {
    answer: () => L("ui.leve.message.undo"),
    page: <Arranged run={{ ...arranged, routineIds: [...IDS] }} />,
    says: ["removeRoutine"],
    waits: { routines: IDS.map(routine) },
    what: "In Leve, undoing a routine from a reply",
  },
  {
    answer: () => L("ui.leve.message.undo"),
    page: <Arranged run={{ ...arranged, memoryIds: [...IDS] }} />,
    says: ["forgetMemory"],
    waits: { memories: IDS.map((id) => memory(id, { state: "active" })) },
    what: "In Leve, undoing what a reply noted",
  },
  {
    answer: () => L("ui.leve.message.undo"),
    page: <Arranged run={arranged} />,
    says: ["undoProposal"],
    waits: { messages: [applied()] },
    what: "In Leve, undoing a change the Tuca made",
  },
  {
    ...whoJoined,
    answer: () => L("ui.leve.team.arrival.seeInPeople"),
    page: <JoinedCards />,
    what: "In Leve, seeing who joined in People",
  },
  {
    ...whoJoined,
    answer: () => L("ui.leve.team.arrival.sayHi"),
    before: "joinedNoticeSeen",
    page: <JoinedCards />,
    says: ["openPair"],
    what: "In Leve, saying hi to who joined",
  },
];

const BIA: Person = { about: "", id: "bia", name: "Bia", role: "member" };
const forYou = (
  what: string,
  answer: List["answer"],
  says: List["says"],
  waits: Partial<Waiting>,
  more: Partial<List> = {}
): List => ({ answer, page: <InboxPage />, says, waits, what, ...more });
const approvals = (more?: Partial<Approval>): Partial<Waiting> => ({
  approvals: IDS.map((id) => approval(id, more)),
});
const access = (args: Approval["args"]) =>
  approvals({ args, tool: ACCESS_REQUEST });
const asksFirst: Partial<List> = { agent: { askFirst: ["tracker"] } };
const withBia: Partial<List> = { others: [BIA] };
const refused: List["says"] = ["decideApproval", "refused"];
const approved: List["says"] = ["decideApproval", "approved"];
const always: List["says"] = ["decideApproval", "always"];
// The board puts first what has waited longest.
const boardAge = (id: (typeof IDS)[number]): number => 1 + IDS.indexOf(id) * 2;
const boardApprovals = (more?: Partial<Approval>): Partial<Waiting> => ({
  approvals: IDS.map((id) =>
    approval(id, { createdAt: boardAge(id) + 1, ...more })
  ),
});
const waitingReply = (status: "waiting_approval" | "waiting_input") =>
  IDS.flatMap((id) => asked(id, boardAge(id), { approvalId: id, status }));
// And, of what stopped, the last to stop.
const stopped = (status: "failed" | "paused"): Partial<Waiting> => ({
  messages: IDS.flatMap((id, i) =>
    asked(id, 1 + i * 2, { endedAt: NOW + age(id), status })
  ),
});
const joined: Omit<List, "answer" | "what"> = {
  ...whoJoined,
  page: <JoinedNotice />,
  serves: ["inbox", "joinedNoticeSeen", "openPair", "setPersonAccess"],
};
const toRead: Partial<List> = { serves: ["inbox", "readNotices"] };
const dismiss = (): string => L("ui.postgresAgents.dismiss");
// Both decided on the page, which goes on saying how each one ended.
const decided: Pick<List, "answer" | "left" | "serves" | "settles" | "waits"> =
  {
    answer: dismiss,
    left: () =>
      IDS.filter((id) =>
        document.querySelector(`[data-proposal="${own(id)}"]`)
      ),
    serves: ["agentReplies", "decideApproval", "inbox"],
    settles: () => L("ui.conversation.approve"),
    waits: { replies: IDS.map(proposing).toReversed() },
  };
// The lines over the field, of replies that didn't come.
const lines: Pick<List, "answer" | "left" | "page" | "serves"> = {
  answer: dismiss,
  left: () => {
    const said = [...document.querySelectorAll(".agent-status__line")];
    return IDS.filter((id) =>
      said.some((line) => line.textContent.includes(`Agent ${id}`))
    );
  },
  page: <AgentReplyStatus conversationId="dm" />,
  serves: ["agentReplies", "inbox", "retryAgentReply"],
};
const answering = IDS.map((id) => ({ ...archived(id), archived: false }));
// Files the page itself refuses, as they are sent.
const Refused = (): ReactNode => {
  const upload = useInboxUpload();
  const { send } = upload;
  const sent = useRef(false);
  useEffect(() => {
    if (!sent.current) {
      sent.current = true;
      void send(IDS.map((id) => new File([], `${id}.pdf`)));
    }
  }, [send]);
  return <Sending upload={upload} />;
};
const completo: List[] = [
  forYou(
    "Approving a call",
    () => L("ui.conversation.approve"),
    approved,
    approvals()
  ),
  forYou(
    "Approving a call for good",
    () => L("ui.conversation.approveAndAlwaysAllow"),
    always,
    approvals()
  ),
  forYou(
    "Approving a service's action for good",
    () =>
      L("ui.conversation.approveAndAlwaysAllowForgood", {
        forGood: "GMAIL_SEND_EMAIL",
      }),
    always,
    approvals({
      args: { tools: [{ arguments: {}, tool_slug: "GMAIL_SEND_EMAIL" }] },
      connectorId: "composio",
      tool: "COMPOSIO_MULTI_EXECUTE_TOOL",
    })
  ),
  forYou(
    "Allowing one use",
    () => L("ui.conversation.allowThisOnce"),
    approved,
    approvals(),
    asksFirst
  ),
  forYou(
    "Refusing one use",
    () => L("ui.conversation.notNow"),
    refused,
    approvals(),
    asksFirst
  ),
  forYou(
    "Allowing every use",
    () => L("ui.conversation.allowAlways"),
    always,
    approvals(),
    asksFirst
  ),
  forYou(
    "Giving a service to read",
    () => L("ui.conversation.allowReading"),
    approved,
    access({ level: "read" })
  ),
  forYou(
    "Giving a service",
    () => L("ui.conversation.allowAlways"),
    approved,
    access({ level: "read_write" })
  ),
  forYou(
    "Giving a service, asking each time",
    () => L("ui.conversation.askEachUse"),
    ["decideApproval", "each time"],
    access({ level: "read_write" })
  ),
  forYou(
    "Refusing a service",
    () => L("ui.conversation.notNow"),
    refused,
    access({ level: "read" })
  ),
  forYou(
    "Leaving an account for later",
    () => L("ui.connectorStore.notNow"),
    refused,
    approvals({ account: "ana", tool: CONNECT_ACCOUNT })
  ),
  forYou(
    "Giving a saved key",
    () => L("ui.vault.giveItToWho", { who: "Lia" }),
    ["answerKeyRequest", "k"],
    approvals({ args: { name: "KEY" }, connectorId: COFRE })
  ),
  forYou(
    "Refusing a key",
    () => L("ui.vault.refuse"),
    refused,
    approvals({ args: { name: "KEY" }, connectorId: COFRE })
  ),
  forYou(
    "Letting an agent ask someone",
    () => L("ui.conversation.goAheadAndAskName", { name: "Bia" }),
    ["confirmQuestion", true],
    { questions: IDS.map((id) => question(id)) },
    withBia
  ),
  forYou(
    "Not letting an agent ask someone",
    () => L("ui.conversation.dontAsk"),
    ["confirmQuestion", false],
    { questions: IDS.map((id) => question(id)) },
    withBia
  ),
  forYou(
    "Letting an agent ask someone to choose",
    () => L("ui.conversation.goAheadAndAskName", { name: "Bia" }),
    ["confirmQuestion", true],
    { questions: IDS.map((id) => question(id, { decisions: DECISIONS })) },
    withBia
  ),
  forYou(
    "Not letting an agent ask someone to choose",
    () => L("ui.conversation.dontAsk"),
    ["confirmQuestion", false],
    { questions: IDS.map((id) => question(id, { decisions: DECISIONS })) },
    withBia
  ),
  forYou(
    "Applying what someone asked for",
    () => L("ui.tuca.apply"),
    ["applyProposal"],
    { proposals: IDS.map(proposal) },
    withBia
  ),
  forYou(
    "Discarding what someone asked for",
    () => L("ui.tuca.discard"),
    ["dismissProposal"],
    { proposals: IDS.map(proposal) },
    withBia
  ),
  forYou(
    "Approving a document",
    () => L("ui.docs.docStatus.approve"),
    ["docDecide", true],
    { documents: IDS.map(file) }
  ),
  forYou(
    "Making a reminder of a date",
    () => L("ui.docs.docInbox.createReminder"),
    ["docRemind"],
    { docDates: IDS.map(date) }
  ),
  forYou(
    "Ignoring a date",
    () => L("ui.docs.docInbox.ignore"),
    ["docDateDismiss"],
    { docDates: IDS.map(date) }
  ),
  {
    answer: () => L("ui.memory.keep"),
    first: () => L("ui.memory.review"),
    page: <MemoryPage />,
    says: ["decideMemory", true],
    waits: { memories: IDS.map((id) => memory(id)) },
    what: "Keeping a memory",
  },
  {
    answer: () => L("ui.memory.discard"),
    first: () => L("ui.memory.review"),
    page: <MemoryPage />,
    says: ["decideMemory", false],
    waits: { memories: IDS.map((id) => memory(id)) },
    what: "Discarding a memory",
  },
  {
    answer: () => L("ui.memory.stillTrue2"),
    first: () => L("ui.memory.review"),
    page: <MemoryPage />,
    says: ["confirmMemory"],
    waits: { memories: IDS.map((id) => memory(id, { state: "active" })) },
    what: "Saying an old memory is still true",
  },
  {
    answer: () => L("ui.memory.forget"),
    first: () => L("ui.memory.review"),
    page: <MemoryPage />,
    says: ["forgetMemory"],
    waits: { memories: IDS.map((id) => memory(id, { state: "active" })) },
    what: "Forgetting an old memory",
  },
  {
    answer: () => L("ui.memory.forget"),
    page: <MemoryPage />,
    says: ["forgetMemory"],
    waits: {
      memories: IDS.map((id) =>
        memory(id, { confirmedAt: NOW + age(id), state: "active" })
      ),
    },
    what: "Forgetting a memory",
  },
  {
    answer: () => L("ui.memory.deletePermanently"),
    first: () => L("ui.memory.forgotten"),
    page: <MemoryPage />,
    says: ["purgeMemory"],
    waits: { memories: IDS.map((id) => memory(id, { state: "forgotten" })) },
    what: "Deleting a forgotten memory for good",
  },
  {
    answer: () => L("ui.conversation.keep"),
    page: <MemoryNotes ids={[...IDS]} />,
    says: ["decideMemory", true],
    waits: { memories: IDS.map((id) => memory(id)) },
    what: "Keeping a memory from a reply",
  },
  {
    answer: () => L("ui.conversation.discard"),
    page: <MemoryNotes ids={[...IDS]} />,
    says: ["decideMemory", false],
    waits: { memories: IDS.map((id) => memory(id)) },
    what: "Discarding a memory from a reply",
  },
  {
    answer: () => L("ui.skills.skillProposal.approve"),
    first: () => L("ui.skills.review"),
    page: <SkillsPage />,
    says: ["decideSkill", true],
    waits: { skills: IDS.map(skill) },
    what: "Approving a skill",
  },
  {
    answer: () => L("ui.skills.skillProposal.refuse"),
    first: () => L("ui.skills.review"),
    page: <SkillsPage />,
    says: ["decideSkill", false],
    waits: { skills: IDS.map(skill) },
    what: "Refusing a skill",
  },
  {
    answer: () => L("ui.wiki.approve"),
    page: <WikiView />,
    says: ["wikiApplyChange"],
    view: { kind: "wiki", tab: "pending" },
    waits: { changes: IDS.map((id) => change(id)) },
    what: "Approving a change to the wiki",
  },
  {
    answer: () => L("ui.wiki.reject"),
    page: <WikiView />,
    says: ["wikiRefuseChange"],
    view: { kind: "wiki", tab: "pending" },
    waits: { changes: IDS.map((id) => change(id)) },
    what: "Rejecting a change to the wiki",
  },
  {
    answer: () => L("ui.wiki.regenerateChange"),
    page: <WikiView />,
    says: ["wikiRedoChange"],
    view: { kind: "wiki", tab: "pending" },
    waits: { changes: IDS.map((id) => change(id, "conflict")) },
    what: "Making a change to the wiki again",
  },
  {
    answer: () => L("ui.wiki.releaseToTheTeam"),
    page: <WikiView />,
    says: ["wikiRelease"],
    view: { kind: "wiki" },
    waits: { held: [...IDS] },
    what: "Giving a page of the wiki to the team",
  },
  {
    answer: () => L("ui.wiki.dismiss"),
    page: <WikiView />,
    says: ["wikiDismissFinding"],
    view: { kind: "wiki", tab: "review" },
    waits: { findings: IDS.map(finding) },
    what: "Dismissing what the wiki's review found",
  },
  {
    answer: () => L("ui.board.approve"),
    page: <BoardPage />,
    says: approved,
    waits: { ...boardApprovals(), messages: waitingReply("waiting_approval") },
    what: "Approving on the board",
  },
  {
    answer: () => L("ui.board.refuse"),
    page: <BoardPage />,
    says: refused,
    waits: { ...boardApprovals(), messages: waitingReply("waiting_approval") },
    what: "Refusing on the board",
  },
  {
    answer: () => L("ui.board.notNow"),
    page: <BoardPage />,
    says: refused,
    waits: {
      ...boardApprovals({ account: "ana", tool: CONNECT_ACCOUNT }),
      messages: waitingReply("waiting_approval"),
    },
    what: "Leaving an account for later on the board",
  },
  {
    answer: () => L("ui.board.cancel"),
    page: <BoardPage />,
    says: ["cancelQuestion"],
    waits: {
      messages: waitingReply("waiting_input"),
      questions: IDS.map((id) =>
        question(id, {
          askedTo: "ana",
          confirm: "yes",
          createdAt: boardAge(id) + 1,
          decisions: DECISIONS,
        })
      ),
    },
    what: "Cancelling a question on the board",
  },
  {
    // The button also says its key.
    answer: () => `${L("ui.board.start")} S`,
    page: <BoardPage />,
    says: ["startTask"],
    waits: { tasks: IDS.map(task) },
    what: "Starting a task on the board",
  },
  {
    answer: () => L("ui.board.continue"),
    page: <BoardPage />,
    says: ["continueRun"],
    waits: stopped("paused"),
    what: "Going on with a reply on the board",
  },
  {
    answer: () => L("ui.board.tryAgain"),
    page: <BoardPage />,
    says: ["retryRun"],
    waits: stopped("failed"),
    what: "Trying a reply again on the board",
  },
  {
    answer: () => L("ui.conversation.undo"),
    first: () => L("ui.conversation.scheduledNRoutines", { n: IDS.length }),
    page: <RoutineNotes ids={[...IDS]} />,
    says: ["removeRoutine"],
    waits: { routines: IDS.map(routine) },
    what: "Undoing a routine from a reply",
  },
  {
    answer: () => L("ui.onboarding.takeBack"),
    first: () => L("ui.onboarding.allowedListcount", { listCount: IDS.length }),
    page: <TucaLeavesMenu />,
    says: ["removeTucaLeave"],
    waits: { leaves: IDS.map(leave) },
    what: "Taking back what the Tuca may do himself",
  },
  {
    ...joined,
    answer: () => L("ui.modal.close"),
    what: "Closing the notice of who joined",
  },
  {
    // There the notice leaves before the server answers.
    ...whoJoined,
    answer: () => L("ui.modal.close"),
    page: <JoinedNotice />,
    what: "Closing the notice of who joined, on SQLite",
  },
  {
    ...joined,
    answer: () => L("ui.invite.sayHi"),
    before: "openPair",
    what: "Saying hi to who joined",
  },
  {
    ...joined,
    answer: () => L("ui.invite.seeTheirAccess"),
    what: "Seeing the access of who joined",
  },
  forYou(
    "Marking a message as read",
    () => L("ui.notices.markRead"),
    ["readNotices"],
    { notices: IDS.map(notice) },
    toRead
  ),
  forYou(
    // The page lists only the newest, and the older ones come up once those are read.
    "Marking all messages as read, with more to come",
    () => L("ui.notices.markAll"),
    ["readNotices"],
    { notices: IDS.map(notice), noticesAtOnce: 1 },
    toRead
  ),
  forYou(
    "Dismissing a limit that is near",
    () => L("ui.limitsNear.dismiss"),
    ["dismissAiLimit"],
    { limits: IDS.map(limit) },
    { serves: ["dismissAiLimit", "inbox"] }
  ),
  {
    ...decided,
    page: <InboxPage />,
    what: "Closing a proposal that is over, in For you",
  },
  {
    ...decided,
    page: <AgentReplyStatus conversationId="dm" />,
    what: "Closing a proposal that is over, over the field",
  },
  {
    ...lines,
    waits: {
      agents: answering,
      replies: IDS.map((id) => replyOf(id, { reason: "timeout" })),
    },
    what: "Closing a reply to try again",
  },
  {
    ...lines,
    waits: {
      agents: answering,
      // The last one can't be tried again: its line comes under the other's.
      replies: [
        replyOf("two", { attemptUnavailable: true, reason: "timeout" }),
        replyOf("one", { reason: "timeout" }),
      ],
    },
    what: "Closing a reply to try again, with how the last one ended under it",
  },
  {
    answer: () => L("ui.dialogs.reactivate"),
    dialog: { kind: "archived" },
    page: <Dialogs />,
    says: ["archiveAgent", false],
    waits: { agents: IDS.map(archived) },
    what: "Bringing back an archived agent",
  },
  {
    answer: () => L("ui.skills.reactivate"),
    first: () => `${L("ui.skills.archived")} (${IDS.length}) ▸`,
    page: <SkillsPage />,
    says: ["archiveSkill", false],
    waits: { skills: IDS.map((id) => ({ ...skill(id), state: "archived" })) },
    what: "Bringing back an archived skill",
  },
  {
    answer: () => L("ui.docs.docUi.closeNotice"),
    left: () => {
      const said = [...document.querySelectorAll(".dc-refused")];
      return IDS.filter((id) =>
        said.some((line) => line.textContent.includes(`${id}.pdf`))
      );
    },
    page: <Refused />,
    waits: {},
    what: "Closing why a file was refused, in Documents",
  },
];

beforeEach(() => {
  turn += 1;
  setLang("pt");
  told.mockClear();
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await focus(undefined);
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
});

const KEYS = ["Enter", " "];
describe.each([...leve, ...completo])("$what", (list) => {
  it("answers one with a double click, and leaves the one that came up", async () => {
    await show(list);
    await click(button(list.answer()), 1);
    expect(answered(list)).toStrictEqual(once(list, ["one"]));
    await click(button(list.answer()), 2);
    expect(answered(list)).toStrictEqual(once(list, ["one"]));
    expect(button(list.answer())).toBeDefined();
    // Nor does the click open the one that came up, on the board.
    expect(document.querySelector(".bd-side")).toBeNull();
  });

  it("answers one with a double tap on an iPhone, and both with a tap of its own on each", async () => {
    await show(list);
    await tap(button(list.answer()), LATER);
    await tap(button(list.answer()), AGAIN);
    expect(answered(list)).toStrictEqual(once(list, ["one"]));
    expect(document.querySelector(".bd-side")).toBeNull();
    await tap(button(list.answer()), LATER);
    expect(answered(list)).toStrictEqual(once(list, IDS));
  });

  it("answers both with a click of its own on each", async () => {
    await show(list);
    await click(button(list.answer()), 1);
    await click(button(list.answer()), 1);
    expect(answered(list)).toStrictEqual(once(list, IDS));
  });

  it.each(KEYS)("answers with the key %j", async (key) => {
    await show(list);
    await focus(button(list.answer()));
    await press(key);
    await focus(button(list.answer()));
    await press(key);
    expect(answered(list)).toStrictEqual(once(list, IDS));
  });
});

describe("Bringing back an archived agent", () => {
  it("asks once with a double click, before the server says it is back", async () => {
    const list = completo.find(
      ({ what }) => what === "Bringing back an archived agent"
    )!;
    await show(list);
    emit = noop;
    await click(button(list.answer()), 1);
    await click(button(list.answer()), 2);
    expect(told.mock.calls).toStrictEqual(saidOf(list, ["one"]));
  });
});

// Over the field, a request that waits is above the replies that failed, and comes down as one of those closes: on a
// phone its buttons are as wide as the card.
describe("A request that comes to the place of a line just closed", () => {
  it.each([
    { decision: "approved", label: () => L("ui.conversation.approve") },
    { decision: "refused", label: () => L("ui.conversation.refuse") },
  ])(
    "is not $decision by the second click, only by another",
    async ({ decision, label }) => {
      await show({
        ...lines,
        serves: [...lines.serves!, "decideApproval"],
        waits: {
          agents: answering,
          replies: [replyOf("two", { reason: "timeout" }), proposing("one")],
        },
        what: "",
      });
      await click(button(dismiss()), 1);
      expect(document.querySelector(".agent-status__line")).toBeNull();
      await click(button(label()), 2);
      expect(told).not.toHaveBeenCalled();
      await click(button(label()), 1);
      expect(told.mock.calls).toStrictEqual([
        ["decideApproval", own("one"), decision],
      ]);
    }
  );
});

describe("What opens with the access of who joined", () => {
  it("stays on the one clicked, with a double click", async () => {
    const list = completo.find(
      ({ what }) => what === "Seeing the access of who joined"
    )!;
    const ofOne = { kind: "person-access", personId: "one" };
    await show(list);
    await click(button(list.answer()), 1);
    expect(store.getState().dialog).toStrictEqual(ofOne);
    await click(button(list.answer()), 2);
    expect(store.getState().dialog).toStrictEqual(ofOne);
  });
});

// The board's cards listen to the keyboard too: Space opens the one that has the
// focus, and Enter the one the arrows are on.
const onBoard = completo.filter(
  ({ says, what }) =>
    says !== undefined &&
    what.endsWith("on the board") &&
    ["cancelQuestion", "decideApproval"].includes(says[0])
);
const cards = (): Element[] => [...document.querySelectorAll("[data-card]")];
const opened = (): Element | null => document.querySelector(".bd-side");
describe.each(onBoard)("$what, from the keyboard", (list) => {
  it.each(KEYS)("does not open the card with the key %j", async (key) => {
    await show(list);
    await press("ArrowDown");
    await focus(button(list.answer()));
    await press(key);
    expect(told.mock.calls).toStrictEqual(saidOf(list, ["one"]));
    expect(opened()).toBeNull();
    // Nor does the key held down, once the card is gone from under it.
    await press(key, { repeat: true });
    expect(told.mock.calls).toStrictEqual(saidOf(list, ["one"]));
    expect(opened()).toBeNull();
  });
});

describe("A card of the board, from the keyboard", () => {
  const board = onBoard.find(({ what }) => what === "Approving on the board")!;

  it("opens with Space, and answers nothing", async () => {
    await show(board);
    await focus(cards()[0]);
    // The page does not scroll with it.
    await expect(press(" ")).resolves.toBeTruthy();
    expect(opened()).not.toBeNull();
    expect(told).not.toHaveBeenCalled();
  });

  it("opens with Enter where the arrows are, and answers nothing", async () => {
    await show(board);
    await press("ArrowDown");
    await press("Enter");
    expect(opened()).not.toBeNull();
    expect(told).not.toHaveBeenCalled();
  });

  // A task split in parts is one card. Once a part is answered, the next one asks
  // there, and its button is the one that already has the focus.
  it.each(["Enter", "a"])(
    "answers one part of its task with the key %j held down",
    async (key) => {
      await show({
        ...board,
        waits: {
          // The card shows what was asked first.
          approvals: IDS.map((id, i) => approval(id, { createdAt: 4 + i * 2 })),
          delegations: IDS.map((id, i) => ({
            conversationId: "dm",
            createdAt: 3 + i * 2,
            from: "lia",
            id: `part-${id}`,
            originConversationId: "dm",
            originMessageId: "whole",
            requestedBy: "ana",
            rootId: `q-${id}`,
            state: "open",
            text: `Do ${id}`,
            to: "lia",
          })),
          messages: [
            ...asked("whole", 1, {}),
            ...IDS.flatMap((id, i) =>
              asked(id, 3 + i * 2, {
                approvalId: id,
                handed: `part-${id}`,
                status: "waiting_approval",
              })
            ),
          ],
        },
      });
      expect(cards()).toHaveLength(1);
      await press("ArrowDown");
      await focus(button(board.answer()));
      await press(key);
      await press(key, { repeat: true });
      expect(told.mock.calls).toStrictEqual(saidOf(board, ["one"]));
      expect(opened()).toBeNull();
      // Pressed again, it answers the other.
      await press(key);
      expect(told.mock.calls).toStrictEqual(saidOf(board, IDS));
    }
  );
});

// A request with a page of its own: the button that opens the page and the ones that
// decide can be at the same place.
const Leve = (): ReactNode => {
  const view = store.useStore((s) => s.view);
  return view?.kind === "decide" ? <Decide id={view.id} /> : <Home />;
};
const yes = (): string => L("ui.leve.decide.goAhead2");
const no = (): string => L("ui.leve.decide.no");
const see = (): string => L("ui.leve.home.see");
const seeAndDecide = (): string => L("ui.leve.home.seeAndDecide");
describe.each([
  { answer: yes, more: {}, opens: see, state: "approved" },
  { answer: no, more: {}, opens: see, state: "refused" },
  {
    answer: yes,
    more: { highRisk: true },
    opens: seeAndDecide,
    state: "approved",
  },
  {
    answer: no,
    more: { highRisk: true },
    opens: seeAndDecide,
    state: "refused",
  },
  {
    answer: () => L("ui.leve.connect.notNow"),
    more: { account: "ana", tool: CONNECT_ACCOUNT },
    opens: () => L("ui.leve.home.seeAndConnect"),
    state: "refused",
  },
])("In Leve, the page of a request, $more", (request) => {
  const { answer, more, opens, state } = request;

  it(`opens with a double click, and is ${state} only with another`, async () => {
    await show({
      answer,
      page: <Leve />,
      says: ["decideApproval", state],
      view: { kind: "home" },
      waits: { approvals: [approval("one", more)] },
      what: "",
    });
    await click(button(opens()), 1);
    expect(button(opens())).toBeUndefined();
    await click(button(answer()), 2);
    expect(told).not.toHaveBeenCalled();
    await click(button(answer()), 1);
    expect(told.mock.calls).toStrictEqual([["decideApproval", "one", state]]);
  });
});
