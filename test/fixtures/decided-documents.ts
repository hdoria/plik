// The app itself, from its entry (src/renderer/src/main.tsx), where documents wait for this person's yes and dates found
// in them are coming up, over a core that answers from a list: for a browser to settle them
// (test/decided-documents-browser.test.ts), in "For you" and over the open document. `?docs=` and `?dates=` say how many
// there are, and with `draft` the documents are drafts someone asked to change. What the page asks for is on its way until
// `take` says whether the core did it, and only `tell` has the page read again what is left. Made-up people and files.
import { getState } from "../../src/renderer/src/store";
import { toAgent } from "../../src/shared/agents";
import type { Doc, DocDate, DocFolder, DocsTree } from "../../src/shared/docs";
import type {
  CoreEvent,
  Method,
  Params,
  Request,
  Snapshot,
} from "../../src/shared/rpc";
import type { Agent, Inbox } from "../../src/shared/types";

const query = new URLSearchParams(location.search);
const AT = Date.UTC(2026, 0, 5, 12, 40);
const ME = "person:raven";
const many = (what: string): number[] =>
  Array.from({ length: Number(query.get(what) ?? 0) }, (_, at) => at + 1);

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
const folder: DocFolder = {
  access: { agents: {}, everyone: "edit", people: {}, sectors: {} },
  createdAt: AT,
  createdBy: ME,
  id: "folder",
  name: "Contracts",
  needsApproval: true,
  parentId: null,
  privateTo: null,
  rule: "",
};
let docs = many("docs").map((n): Doc => ({
  catalogedAt: null,
  createdAt: AT,
  createdBy: ME,
  filing: null,
  folderId: folder.id,
  hash: `hash-${n}`,
  id: `doc-${n}`,
  kind: "markdown",
  name: `Plan ${n}.md`,
  officialVersion: null,
  origin: {},
  routineId: null,
  size: 48_200,
  status: query.has("draft") ? "draft" : "review",
  statusAt: AT,
  statusBy: ME,
  statusNote: "",
  summary: "",
  trashedAt: null,
  updatedAt: AT - n,
  updatedBy: ME,
  version: 1,
}));
let dates = many("dates").map((n): DocDate => ({
  date: `2027-04-1${n}`,
  docId: "lease",
  id: `date-${n}`,
  routineId: null,
  state: "open",
  what: `Rent ${n}`,
}));

const inbox = (): Inbox => ({
  approvals: [],
  docDates: dates.map((date) => ({
    date,
    daysLeft: 5,
    doc: {
      folderId: folder.id,
      id: date.docId,
      kind: "pdf",
      name: "Lease.pdf",
    },
    folderPath: [folder.name],
  })),
  documents: docs
    .filter(({ status }) => status === "review")
    .map((doc) => ({ doc, folderPath: [folder.name] })),
  questions: [],
});
const tree = (): DocsTree => ({
  can: { [folder.id]: "edit" },
  dates,
  docs,
  folders: [folder],
  forAll: [folder.id],
});
const METHODS: Method[] = [
  "docDateDismiss",
  "docDecide",
  "docHistory",
  "docMakeOfficial",
  "docRemind",
  "docText",
  "docs",
  "inbox",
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
    {
      id: "dm",
      kind: "dm",
      members: [cedar.id],
      name: cedar.id,
      owner: "raven",
    },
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
    timeZone: "America/Sao_Paulo",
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
  you: "raven",
});

// What the page asked for, in order, each on its way until `take`.
const asked: string[] = [];
const onItsWay: { take?: (isTaken: boolean) => void } = {};
const untilTaken = async (words: string, settle: () => void): Promise<void> => {
  asked.push(words);
  const isTaken = await new Promise<boolean>((resolve) => {
    onItsWay.take = resolve;
  });
  if (!isTaken) {
    throw new Error("Not now.");
  }
  settle();
};
const stands = (id: string, status: Doc["status"], statusNote = ""): void => {
  docs = docs.map((one) =>
    one.id === id ? { ...one, status, statusNote } : one
  );
};
const without = (id: string): void => {
  dates = dates.filter((one) => one.id !== id);
};
const answers: Partial<Record<Method, (params: never) => unknown>> = {
  docDateDismiss: async ({ id }: Params<"docDateDismiss">) => {
    await untilTaken(`ignore ${id}`, () => {
      without(id);
    });
  },
  docDecide: async ({ id, note = "", ok }: Params<"docDecide">) => {
    await untilTaken(ok ? `approve ${id}` : `change ${id}: ${note}`, () => {
      stands(id, ok ? "official" : "draft", note);
    });
  },
  docHistory: () => ({ events: [], versions: [] }),
  docMakeOfficial: async ({ id }: Params<"docMakeOfficial">) => {
    await untilTaken(`official ${id}`, () => {
      stands(id, "official");
    });
  },
  docRemind: async ({ conversationId, id }: Params<"docRemind">) => {
    await untilTaken(`remind ${id} in ${conversationId ?? "none"}`, () => {
      without(id);
    });
    return { routineId: "routine" };
  },
  docText: () => ({ text: "1. Measure the shop window." }),
  docs: tree,
  inbox,
  snapshot,
};

const { port1, port2 } = new MessageChannel();
const say = (event: CoreEvent): void => {
  port2.postMessage({ event });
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
// `settleElsewhere`: someone else decided about that document, or that date.
const decidedDocuments = {
  asked,
  settleElsewhere: (id: string): void => {
    stands(id, "official");
    without(id);
    say({ type: "docs" });
  },
  take: (isTaken: boolean): void => {
    onItsWay.take?.(isTaken);
  },
  tell: (): void => {
    say({ type: "docs" });
  },
};
export type DecidedDocuments = typeof decidedDocuments;
Object.assign(window, {
  // The page of a server: the address says which screen opens.
  __TUCANO_WEB__: true,
  decidedDocuments,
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
