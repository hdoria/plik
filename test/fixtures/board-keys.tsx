// The board, over a core that answers from a list, for a browser to press its keys (test/board-keys-browser.test.ts).
// With `?pg`, the board of an installation whose data is in PostgreSQL. `skin` is the look it wears. Without `?pg`, two
// agents are on one of the tasks, and only one is at work (test/avatar-names-browser.test.ts). With `?long`, more to-dos
// and more work than the columns have room for (test/board-scroll-browser.test.ts). With `?sectors`, Rowan answers to
// Cedar, who heads the only sector. With `?both`, without `?pg`, Rowan is at work too, on a task of their own. With
// `?parts`, without `?pg`, the first yes and the question that wait for the person are of tasks split in two parts, one
// of them done. `name` is what Cedar is called.
import { createRoot } from "react-dom/client";

import { BoardPage } from "../../src/renderer/src/components/Board";
import {
  getState,
  navigate,
  start,
  useStore,
} from "../../src/renderer/src/store";
import { toAgent } from "../../src/shared/agents";
import type {
  AgentReplyView,
  BoardReplyProgress,
} from "../../src/shared/agents";
import type { Doc } from "../../src/shared/docs";
import type {
  CoreEvent,
  Method,
  Params,
  Request,
  Result,
  Snapshot,
} from "../../src/shared/rpc";
import { DEFAULT_SKIN } from "../../src/shared/skins";
import type {
  Agent,
  Approval,
  Conversation,
  Delegation,
  Inbox,
  Message,
  Run,
  Task,
} from "../../src/shared/types";

import "../../src/renderer/src/styles.css";
import "../../src/renderer/src/skins.css";
import "../../src/renderer/src/completo.css";

const query = new URLSearchParams(location.search);
const pg = query.has("pg");
const MORE = query.has("long")
  ? Array.from({ length: 24 }, (_, n) => String(n + 1))
  : [];
document.documentElement.dataset.skin = query.get("skin") ?? DEFAULT_SKIN;
document.documentElement.dataset.theme = query.get("theme") ?? "light";

const NOW = Date.now();
const LATER = NOW + 3_600_000;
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
const cedar = agentOf("cedar", query.get("name") ?? "Cedar");
const dm: Conversation = {
  id: "dm",
  kind: "dm",
  members: ["cedar"],
  name: "Cedar",
  owner: "raven",
};
const rowanDm: Conversation = {
  ...dm,
  id: "rowan-dm",
  members: ["rowan"],
  name: "Rowan",
};
const taskOf = (id: string, position: number): Task => ({
  agentId: "cedar",
  createdAt: 1,
  id,
  owner: "raven",
  position,
  title: `To do: ${id}`,
});
let tasks: Task[] = ["buy", "water", ...MORE].map(taskOf);

// What was asked of the agent, and how each reply goes. In this order they wait for the person.
const REPLIES: Record<string, Partial<Run>> = {
  day: { status: "waiting_input" },
  dug: { status: "working" },
  lost: { endedAt: NOW, error: "The service is down", status: "failed" },
  one: { approvalId: "one", status: "waiting_approval" },
  sown: { endedAt: NOW, status: "done" },
  two: { approvalId: "two", status: "waiting_approval" },
};
const JOBS = MORE.map((n) => `job${n}`);
const IDS = ["one", "two", "day", "dug", "sown", "lost", ...JOBS];
const replyOf = (id: string, run: Partial<Run>): Message => ({
  at: NOW - 1000 + IDS.indexOf(id) * 2 + 1,
  author: { id: "cedar", kind: "agent" },
  conversationId: "dm",
  id,
  run: { replyTo: `q-${id}`, status: "done", steps: [], ...run },
  text: run.status === "done" ? "All done." : "",
});
const messages: Message[] = IDS.flatMap((id, n): Message[] => {
  const request: Message = {
    at: NOW - 1000 + n * 2,
    author: { id: "raven", kind: "person" },
    conversationId: "dm",
    id: `q-${id}`,
    text: `Do ${id}`,
  };
  // On PostgreSQL there is a message only once the agent answered.
  return pg
    ? [request]
    : [request, replyOf(id, REPLIES[id] ?? { status: "working" })];
});
if (query.has("both")) {
  messages.push(
    {
      at: NOW - 2000,
      author: { id: "raven", kind: "person" },
      conversationId: "rowan-dm",
      id: "q-weeds",
      text: "Do weeds",
    },
    {
      at: NOW - 1999,
      author: { id: "rowan", kind: "agent" },
      conversationId: "rowan-dm",
      id: "weeds",
      run: { replyTo: "q-weeds", status: "working", steps: [] },
      text: "",
    }
  );
}
const approvalOf = (id: string): Approval => ({
  agentId: "cedar",
  args: {},
  connectorId: "tracker",
  connectorName: "Tracker",
  conversationId: "dm",
  createdAt: NOW - 1000 + IDS.indexOf(id) * 2,
  expiresAt: LATER,
  hash: id,
  highRisk: false,
  id,
  messageId: id,
  state: "pending",
  tool: "send",
  why: `Because of ${id}.`,
});
let approvals = pg ? [] : ["one", "two"].map(approvalOf);
let questions: Inbox["questions"] = pg
  ? []
  : [
      {
        agentId: "cedar",
        askedTo: "raven",
        confirm: "yes",
        conversationId: "dm",
        createdAt: NOW - 1000 + IDS.indexOf("day") * 2,
        deadlineAt: LATER,
        decisions: [
          {
            kind: "single",
            options: [{ label: "Monday" }, { label: "Friday" }],
            question: "Which day?",
          },
        ],
        id: "day",
        requestedBy: "raven",
        state: "open",
        text: "Which day?",
      },
    ];
// A part of what the agent is doing, which the person may cancel on its card.
const handed: Delegation = {
  conversationId: "dm",
  createdAt: NOW,
  from: "cedar",
  id: "part",
  originConversationId: "dm",
  originMessageId: "dug",
  requestedBy: "raven",
  rootId: "q-dug",
  state: "open",
  text: "Dig the other half",
  to: "rowan",
};
const PARTS = query.has("parts")
  ? ["one", "day"].flatMap((id) =>
      (["done", "open"] as const).map((state): Delegation => ({
        ...handed,
        id: `${id}-${state}`,
        originMessageId: id,
        rootId: `q-${id}`,
        state,
      }))
    )
  : [];
let boardReplies: BoardReplyProgress[] = [
  ...JOBS.map((id) => ({
    agentId: "cedar",
    answerId: null,
    approvalUntil: null,
    conversationId: "dm",
    finishedAt: null,
    requestId: `q-${id}`,
    status: "running" as const,
  })),
  {
    agentId: "cedar",
    answerId: null,
    approvalUntil: null,
    conversationId: "dm",
    finishedAt: null,
    requestId: "q-dug",
    status: "running",
  },
  // It asks in the conversation, where it is answered.
  {
    agentId: "cedar",
    answerId: null,
    approvalUntil: LATER,
    conversationId: "dm",
    finishedAt: null,
    requestId: "q-one",
    status: "done",
  },
];
const METHODS: Method[] = [
  "snapshot",
  "tasks",
  "saveTask",
  "removeTask",
  "startTask",
];

const rowan: Agent = {
  ...agentOf("rowan", "Rowan"),
  ...(query.has("sectors") ? { reportsTo: "cedar" } : {}),
};

const snapshot = (): Snapshot => ({
  agents: pg && !query.has("sectors") ? [cedar] : [cedar, rowan],
  approvals,
  artifacts: [],
  browsers: [],
  computers: [],
  connectors: [],
  conversations: query.has("both") ? [dm, rowanDm] : [dm],
  delegations: pg ? [] : [handed, ...PARTS],
  inbox: { approvals, questions },
  isolatedComputers: false,
  memories: [],
  messages,
  packaged: false,
  people: [{ about: "", id: "raven", name: "Raven", role: "owner" }],
  platform: "linux",
  routines: [
    {
      agentId: "cedar",
      conversationId: "dm",
      createdAt: 1,
      enabled: true,
      id: "seeds",
      name: "Seeds",
      nextAt: NOW,
      prompt: "Say which seeds came in.",
      schedule: { days: [1, 2, 3, 4, 5], time: "09:00" },
    },
  ],
  settings: {
    ...getState().settings,
    language: "en",
    viewMode: "completo",
  },
  skills: [],
  you: "raven",
  ...(pg
    ? {
        postgres: {
          agents: { manage: false, service: "available" },
          boardReplies,
          keepsTaskTitle: true,
          methods: METHODS,
          pendingDms: [],
        },
      }
    : {}),
});

const { port1, port2 } = new MessageChannel();
// What waits for the test to let it be answered, while it holds one kind of request.
let held: { method: Method; waiting: (() => void)[] } | undefined;
const tell = (event: CoreEvent): void => {
  port2.postMessage({ event });
};
const goesOn = (id: string, run: Partial<Run>): void => {
  tell({
    inbox: { approvals, questions },
    type: "inbox",
  });
  tell({ message: replyOf(id, run), type: "message" });
};
// The same news from a server on PostgreSQL, which says how each reply goes, all of them at once.
const replyViewOf = (reply: BoardReplyProgress): AgentReplyView => ({
  agentId: reply.agentId,
  conversationId: reply.conversationId,
  createdAt: NOW,
  id: `reply-${reply.requestId}`,
  requestId: reply.requestId,
  status: reply.status,
  ...(reply.finishedAt === null ? {} : { finishedAt: reply.finishedAt }),
  ...(reply.approvalUntil === null
    ? {}
    : {
        proposal: {
          createdAt: NOW,
          expiresAt: reply.approvalUntil,
          id: `proposal-${reply.requestId}`,
          state: "pending",
          status: "pending",
          title: "A to-do",
          tool: "create_task",
        },
      }),
});
const replies = (id: string, status: "failed" | "running"): void => {
  const endedAt = Date.now();
  if (pg) {
    boardReplies = boardReplies.map((r) =>
      r.requestId === `q-${id}`
        ? { ...r, finishedAt: status === "failed" ? endedAt : null, status }
        : r
    );
    tell({
      conversationId: "dm",
      replies: boardReplies.map(replyViewOf),
      type: "agent_replies",
    });
  } else {
    goesOn(
      id,
      status === "failed"
        ? { endedAt, error: "The service is down", status }
        : { status: "working" }
    );
  }
};
const dropTask = (id: string): void => {
  tasks = tasks.filter((t) => t.id !== id);
  tell({ for: "raven", type: "tasks" });
};
const answered = (id: string): void => {
  approvals = approvals.filter((a) => a.id !== id);
  questions = questions.filter((q) => q.id !== id);
  goesOn(id, { status: "working" });
};

// What the core was told, in order.
const told: string[] = [];
// Why what is asked of a to-do is refused. With `only`, just that is.
let refusal: { only: Method | undefined; why: string } | undefined;
const mayRefuse = (method: Method): void => {
  if (refusal && (refusal.only ?? method) === method) {
    throw new Error(refusal.why);
  }
};
// What the agent made for each request, kept in Documents.
const delivered: string[] = [];
const docOf = (id: string): Doc => ({
  catalogedAt: null,
  createdAt: NOW,
  createdBy: "cedar",
  filing: null,
  folderId: "seeds",
  hash: id,
  id,
  kind: "text",
  name: `${id}.txt`,
  officialVersion: null,
  origin: {},
  routineId: null,
  size: 1,
  status: null,
  statusAt: null,
  statusBy: null,
  statusNote: "",
  summary: "",
  trashedAt: null,
  updatedAt: NOW,
  updatedBy: "cedar",
  version: 1,
});
const answers: { [M in Method]?: (params: Params<M>) => Result<M> } = {
  answerDecision: ({ answer, messageId }) => {
    told.push(`choose ${messageId} ${JSON.stringify(answer)}`);
  },
  cancelRequest: ({ id }) => {
    told.push(`cancel ${id}`);
  },
  decideApproval: ({ decision, id }) => {
    told.push(`${decision} ${id}`);
    answered(id);
  },
  docByArtifact: () =>
    Object.fromEntries(
      delivered.map((id) => [id, { docId: id, folderId: "seeds" }])
    ),
  docs: () => ({
    can: {},
    dates: [],
    docs: delivered.map(docOf),
    folders: [],
    forAll: [],
  }),
  retryRun: ({ messageId }) => {
    told.push(`again ${messageId}`);
    goesOn(messageId, { status: "working" });
  },
  saveTask: ({ task }) => {
    const before = tasks.find((t) => t.id === task.id);
    if (!before) {
      throw new Error("There is no such to-do");
    }
    mayRefuse("saveTask");
    const after: Task = { ...before, ...task, id: before.id };
    told.push(`save ${after.title}`);
    tasks = tasks.map((t) => (t === before ? after : t));
    tell({ for: "raven", type: "tasks" });
    return after;
  },
  snapshot,
  startTask: ({ id }) => {
    told.push(`start ${id}`);
    mayRefuse("startTask");
    dropTask(id);
    return { conversationId: "dm" };
  },
  submitDecisions: ({ messageId }) => {
    told.push(`send ${messageId}`);
    answered(messageId);
  },
  tasks: () => tasks,
};
const answer = ({ method, params }: Request): unknown =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what this method is asked with (src/shared/rpc.ts)
  (answers[method] as ((p: unknown) => unknown) | undefined)?.(params);
const reply = (data: Request): void => {
  try {
    port2.postMessage({ id: data.id, result: answer(data) });
  } catch (error) {
    port2.postMessage({
      error: error instanceof Error ? error.message : "",
      id: data.id,
    });
  }
};
port2.addEventListener("message", ({ data }: MessageEvent<Request>) => {
  if (held?.method === data.method) {
    // A list says what there was when it was asked for, however late it comes.
    const list = data.method === "tasks" ? tasks : undefined;
    held.waiting.push(() => {
      if (list) {
        port2.postMessage({ id: data.id, result: list });
      } else {
        reply(data);
      }
    });
  } else {
    reply(data);
  }
});
port2.start();

const board = {
  // Another to-do, from another page, before the one that is in this place.
  add: (id: string, place: number): void => {
    tasks = [...tasks, taskOf(id, place - 0.5)];
    tell({ for: "raven", type: "tasks" });
  },
  // Someone else answers it, from another page.
  answered,
  // The to-do goes, from another page.
  dropTask,
  // The agent is done with it, and the file that it made is in Documents.
  delivers: (id: string): void => {
    delivered.push(id);
    goesOn(id, { artifactIds: [id], endedAt: Date.now(), status: "done" });
  },
  // The agent stops on it, and it goes on.
  goesAgain: (id: string): void => {
    replies(id, "running");
  },
  stops: (id: string): void => {
    replies(id, "failed");
  },
  // The to-do goes before the one that is in this place, from another page.
  move: (id: string, place: number): void => {
    tasks = tasks.map((t) =>
      t.id === id ? { ...t, position: place - 0.5 } : t
    );
    tell({ for: "raven", type: "tasks" });
  },
  // What had stopped asks for a yes.
  asks: (id: string): void => {
    approvals = [...approvals, approvalOf(id)];
    goesOn(id, { approvalId: id, status: "waiting_approval" });
  },
  // The to-do has nobody on it. In a channel that is gone, nobody can take it.
  free: (id: string, conversationId = ""): void => {
    tasks = tasks.map((t) =>
      t.id === id ? { ...t, agentId: "", conversationId } : t
    );
    tell({ for: "raven", type: "tasks" });
  },
  // The to-do as the core has it.
  kept: (
    id: string
  ): Pick<Task, "agentId" | "position" | "title"> | undefined => {
    const task = tasks.find((t) => t.id === id);
    return (
      task && {
        agentId: task.agentId ?? "",
        position: task.position,
        title: task.title,
      }
    );
  },
  // The to-do gets another title, or other words, from another page.
  rename: (id: string, title: string): void => {
    board.rewrite(id, { title });
  },
  rewrite: (
    id: string,
    words: Pick<Partial<Task>, "notes" | "title">
  ): void => {
    tasks = tasks.map((t) => (t.id === id ? { ...t, ...words } : t));
    tell({ for: "raven", type: "tasks" });
  },
  // What the to-do says, as the core has it.
  words: (id: string): (string | undefined)[] => {
    const task = tasks.find((t) => t.id === id);
    return [task?.title, task?.notes];
  },
  // From now on a start waits for its answer, or what else is said, until they are let go.
  hold: (method: Method = "startTask"): void => {
    held = { method, waiting: [] };
  },
  letGo: (): void => {
    const waiting = held?.waiting ?? [];
    held = undefined;
    for (const go of waiting) {
      go();
    }
  },
  // Only the first one that waits is.
  letOneGo: (): void => {
    held?.waiting.shift()?.();
  },
  // From now on what is asked of a to-do is refused, all of it or only this, or no longer.
  refuse: (why?: string, only?: Method): void => {
    refusal = why === undefined ? undefined : { only, why };
  },
  // What the page told the person at its foot.
  said: (): string[] => getState().toasts.map(({ text }) => text),
  told,
  view: (): string | undefined => getState().view?.kind,
  // How many wait for the test to let them be answered.
  waits: (): number => held?.waiting.length ?? 0,
};
export type BoardKeys = typeof board;
Object.assign(window, {
  board,
  tucano: {
    connect: () => {
      window.postMessage("core:port", "*", [port1]);
    },
    onNavigate: () => {
      /* No notice is touched here. */
    },
    viewing: () => null,
    workspaces: { list: async () => ({ list: [], selected: "garden" }) },
  },
});

const Screen = () => {
  const kind = useStore((s) => s.view?.kind);
  return kind === "conversation" ? <p>The conversation</p> : <BoardPage />;
};

await start();
const host = document.querySelector("#root");
if (host) {
  navigate({ kind: "board" });
  createRoot(host).render(<Screen />);
}
