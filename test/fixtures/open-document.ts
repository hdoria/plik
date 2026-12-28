// The app itself, from its entry (src/renderer/src/main.tsx), over a core that answers from a list, with a document
// open: for a browser to lay out the bar over it (test/document-bar-browser.test.ts). `?lang=` says in which language
// and `?folder=` how the folder it is in is called. Made-up people and files.
import { getState } from "../../src/renderer/src/store";
import type { DocsTree } from "../../src/shared/docs";
import type { Method, Request, Snapshot } from "../../src/shared/rpc";

const query = new URLSearchParams(location.search);
const AT = Date.UTC(2026, 0, 5, 12, 40);
const ME = "person:ana";
const docs: DocsTree = {
  can: { folder: "edit" },
  dates: [],
  docs: [
    {
      catalogedAt: null,
      createdAt: AT,
      createdBy: ME,
      filing: null,
      folderId: "folder",
      hash: "hash",
      id: "doc",
      kind: "markdown",
      name: "Plano da loja.md",
      officialVersion: null,
      origin: {},
      routineId: null,
      size: 48_200,
      status: null,
      statusAt: null,
      statusBy: null,
      statusNote: "",
      summary: "",
      trashedAt: null,
      updatedAt: AT,
      updatedBy: ME,
      version: 1,
    },
  ],
  folders: [
    {
      access: { agents: {}, everyone: "edit", people: {}, sectors: {} },
      createdAt: AT,
      createdBy: ME,
      id: "folder",
      name: query.get("folder") ?? "Contratos",
      needsApproval: false,
      parentId: null,
      privateTo: null,
      rule: "",
    },
  ],
  forAll: ["folder"],
};
const METHODS: Method[] = [
  "docHistory",
  "docMove",
  "docRename",
  "docText",
  "docTrash",
  "docs",
  "snapshot",
];
const snapshot = (): Snapshot => ({
  agents: [],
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
    boardReplies: [],
    methods: METHODS,
    pendingDms: [],
    timeZone: "America/Sao_Paulo",
  },
  routines: [],
  settings: {
    ...getState().settings,
    language: query.get("lang") ?? "en",
    // No window comes up on its own over the document.
    looksSeen: true,
    telemetryInvited: true,
    viewMode: "completo",
  },
  skills: [],
  you: "ana",
});
const answers: Partial<Record<Method, () => unknown>> = {
  docHistory: () => ({ events: [], versions: [] }),
  docText: () => ({
    text: Array.from(
      { length: 12 },
      (_, i) => `${i + 1}. Medir a vitrine antes de pedir o vidro.`
    ).join("\n"),
  }),
  docs: () => docs,
  listInvites: () => [],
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
Object.assign(window, {
  // The page of a server: the address says which document opens.
  __TUCANO_WEB__: true,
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
