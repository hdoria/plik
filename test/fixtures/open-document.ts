// The app itself, from its entry (src/renderer/src/main.tsx), over a core that answers from a list, with a document
// open, or the folder it is in: for a browser to lay out the bar over the one and the head of the other
// (test/document-bar-browser.test.ts). `?lang=` says in which language, `?folder=` how the folder is called, `?inside=`
// what folder it is in, `?only=` who else sees it, instead of the whole team, `?private=` that it is personal and
// `?can=view` that it can only be read. The address may also open the board, one's own or a team's, which `?team=`
// names (test/board-focus-browser.test.ts), and which has as many more cards in each column as `?cards=` says
// (test/board-mark-browser.test.ts), or another page. `?call=` puts the person in a call, in the channel it names
// (test/call-focus-browser.test.ts): what carries its sound isn't here. Made-up people, files and to-dos.
import { enterCall } from "../../src/renderer/src/call-room";
import { getState, subscribe } from "../../src/renderer/src/store";
import type { Call } from "../../src/shared/calls";
import type { DocFolder, DocsTree } from "../../src/shared/docs";
import type { Method, Request, Snapshot } from "../../src/shared/rpc";
import type { TeamBoard } from "../../src/shared/team-board";
import type { Task } from "../../src/shared/types";

const query = new URLSearchParams(location.search);
const AT = Date.UTC(2026, 0, 5, 12, 40);
const ME = "person:ana";
const only = query.get("only");
const inside = query.get("inside");
const folder: DocFolder = {
  access: {
    agents: {},
    everyone: only === null ? "edit" : undefined,
    people: only === null ? {} : { rui: "edit" },
    sectors: {},
  },
  createdAt: AT,
  createdBy: ME,
  id: "folder",
  name: query.get("folder") ?? "Contratos",
  needsApproval: false,
  parentId: inside === null ? null : "above",
  privateTo: query.has("private") ? "ana" : null,
  rule: "",
};
const docs: DocsTree = {
  can: { above: "edit", folder: query.get("can") === "view" ? "view" : "edit" },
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
    ...(inside === null
      ? []
      : [{ ...folder, id: "above", name: inside, parentId: null }]),
    folder,
  ],
  forAll: ["folder"],
};
const tasks: Task[] = [
  { createdAt: AT, id: "task", owner: "ana", position: 0, title: "Medir" },
];
const MORE = Array.from(
  { length: Number(query.get("cards") ?? 0) },
  (_, n) => n + 1
);
const team: TeamBoard = {
  cards: [
    { columnId: "todo", createdAt: AT, id: "card", title: "Medir" },
    ...["todo", "done"].flatMap((columnId) =>
      MORE.map((n) => ({
        columnId,
        createdAt: AT,
        id: `${columnId}-${n}`,
        title: `Medir a vitrine ${n}`,
      }))
    ),
  ],
  columns: [
    { id: "todo", starting: "todo" },
    { id: "done", starting: "done" },
  ],
  id: "team",
  name: query.get("team") ?? "Loja",
  people: ["ana"],
  right: "columns",
};
const channel = query.get("call");
const calls: Call[] =
  channel === null
    ? []
    : [
        {
          conversationId: "room",
          id: "call",
          people: [
            { id: "ana", joinedAt: AT },
            { id: "bia", joinedAt: AT },
          ],
          startedAt: AT,
          startedBy: "bia",
        },
      ];
const METHODS: Method[] = [
  "docHistory",
  "docMove",
  "docRename",
  "docText",
  "docTrash",
  "docs",
  "removeTask",
  "saveTask",
  "snapshot",
  "tasks",
  "teamBoard",
  "teamBoards",
  ...(channel === null
    ? []
    : ([
        "declineCall",
        "joinCall",
        "leaveCall",
        "startCall",
        "updateSettings",
      ] as const)),
];
const snapshot = (): Snapshot => ({
  agents: [],
  approvals: [],
  artifacts: [],
  browsers: [],
  calls,
  computers: [],
  connectors: [],
  conversations:
    channel === null
      ? []
      : [{ id: "room", kind: "channel", members: [], name: channel }],
  delegations: [],
  inbox: { approvals: [], questions: [] },
  isolatedComputers: false,
  memories: [],
  messages: [],
  packaged: false,
  people: [
    { about: "", id: "ana", name: "Ana Fictícia", role: "owner" },
    ...(only === null
      ? []
      : [{ about: "", id: "rui", name: only, role: "member" as const }]),
    ...(channel === null
      ? []
      : [
          {
            about: "",
            id: "bia",
            name: "Bia Fictícia",
            role: "member" as const,
          },
        ]),
  ],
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
  joinCall: () => ({ ...calls[0], entry: "entry" }),
  listInvites: () => [],
  snapshot,
  tasks: () => tasks,
  teamBoard: () => team,
  teamBoards: () => [{ id: team.id, name: team.name }],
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

if (channel !== null) {
  // Once the page is open: what it opens with says which calls there are.
  const stop = subscribe(() => {
    if (getState().ready) {
      stop();
      void enterCall({ callId: "call" }, { camera: false, microphone: false });
    }
  });
}
