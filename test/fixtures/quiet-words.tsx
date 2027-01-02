// What the page says quietly outside the person's own board, over a core that answers from a list, for a browser to
// measure (test/board-scroll-browser.test.ts): a team's board with a card open, and, with `?hours`, the settings of the
// agents, where the routines wait from one hour to another. Made-up people.
import { createRoot } from "react-dom/client";

import { SettingsPage } from "../../src/renderer/src/components/Pages";
import { TeamBoardPage } from "../../src/renderer/src/components/TeamBoard";
import { getState, navigate, start } from "../../src/renderer/src/store";
import type { Method, Request, Snapshot } from "../../src/shared/rpc";
import { DEFAULT_SKIN } from "../../src/shared/skins";
import type { TeamBoard } from "../../src/shared/team-board";

import "../../src/renderer/src/styles.css";
import "../../src/renderer/src/skins.css";
import "../../src/renderer/src/completo.css";

const hours = new URLSearchParams(location.search).has("hours");
document.documentElement.dataset.skin = DEFAULT_SKIN;
document.documentElement.dataset.theme = "light";

const garden: TeamBoard = {
  cards: [
    {
      columnId: "todo",
      comments: 1,
      createdAt: 1,
      createdBy: "raven",
      id: "hoe",
      title: "Mend the hoe",
    },
  ],
  columns: [
    { id: "todo", starting: "todo" },
    { id: "doing", starting: "doing" },
    { id: "done", starting: "done" },
  ],
  id: "garden",
  name: "Garden",
  open: {
    comments: [
      {
        createdAt: 1,
        id: "handle",
        personId: "raven",
        text: "The handle too.",
      },
    ],
    id: "hoe",
  },
  people: ["raven"],
  right: "columns",
};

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
  people: [{ about: "", id: "raven", name: "Raven", role: "owner" }],
  platform: "linux",
  routines: [],
  settings: {
    ...getState().settings,
    language: "en",
    quietHours: { from: "22:00", to: "07:00" },
    viewMode: "completo",
    workspaceName: "Raven",
  },
  skills: [],
  you: "raven",
  ...(hours
    ? {}
    : {
        postgres: {
          agents: { manage: false, service: "available" },
          methods: ["snapshot", "teamBoard", "teamBoards"],
        },
      }),
});
const ANSWERS: Partial<Record<Method, () => unknown>> = {
  snapshot,
  teamBoard: () => garden,
};

const { port1, port2 } = new MessageChannel();
port2.addEventListener("message", ({ data }: MessageEvent<Request>) => {
  const answer = ANSWERS[data.method];
  port2.postMessage(
    answer
      ? { id: data.id, result: answer() }
      : { error: `Nothing answers ${data.method}`, id: data.id }
  );
});
port2.start();
Object.assign(window, {
  tucano: {
    connect: () => {
      window.postMessage("core:port", "*", [port1]);
    },
    onNavigate: () => {
      /* No notice is touched here. */
    },
    viewing: () => null,
  },
});

await start();
const host = document.querySelector("#root");
if (host) {
  navigate(hours ? { kind: "settings" } : { kind: "board", team: "garden" });
  createRoot(host).render(
    hours ? <SettingsPage /> : <TeamBoardPage card="hoe" id="garden" />
  );
}
