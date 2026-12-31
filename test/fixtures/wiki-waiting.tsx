// The changes proposed to the wiki that wait for whoever decides them, on the wiki's own screen, over a server that
// answers from a list: for a browser to decide them by keyboard and by mouse (test/wiki-decision-focus-browser.test.ts).
// Made-up pages. `?only`: just the first one waits. What the server does by itself, the test says (`Waiting` below).
import { createRoot } from "react-dom/client";

import { Toasts } from "../../src/renderer/src/components/Toast";
import { WikiView } from "../../src/renderer/src/components/Wiki";
import {
  getState,
  navigate,
  start,
  useStore,
} from "../../src/renderer/src/store";
import type {
  Method,
  Params,
  Request,
  Result,
  Snapshot,
} from "../../src/shared/rpc";
import type { WikiChange } from "../../src/shared/types";

import "@fontsource-variable/inter/opsz.css";
import "../../src/renderer/src/styles.css";
import "../../src/renderer/src/skins.css";
import "../../src/renderer/src/desktop.css";

const query = new URLSearchParams(location.search);
const NAMES = ["Returns", "Opening hours", "Holidays", "Deliveries"];
// Newest first, as the server lists them, each as long as half of the window.
const changes: WikiChange[] = NAMES.slice(
  0,
  query.has("only") ? 1 : NAMES.length
).map((page, i) => ({
  at: 10 - i,
  by: "sam",
  id: page,
  ops: [
    {
      op: "append",
      page,
      text: Array.from(
        { length: 7 },
        (_, line) => `${page}, rule ${line + 1}.`
      ).join("\n\n"),
    },
  ],
  state: "pending",
}));
const find = (id: string): WikiChange => {
  const found = changes.find((c) => c.id === id);
  if (!found) {
    throw new Error(`Nothing is proposed for ${id}`);
  }
  return found;
};

const { port1, port2 } = new MessageChannel();
const decide = (id: string, state: WikiChange["state"]): void => {
  Object.assign(find(id), { decidedAt: Date.now(), state });
  port2.postMessage({ event: { type: "wiki" } });
};
// Pages that changed since: what was proposed for them no longer fits.
const moved = new Set<string>();
const asked: string[] = [];
const answers = {
  wiki: () => ({
    dir: "",
    findings: 0,
    graph: { edges: [], nodes: [{ kind: "note", links: 0, title: "Prices" }] },
    kinds: [],
    log: [],
    pages: [],
    pending: 0,
    recent: [],
    server: true,
    sources: 0,
  }),
  wikiApplyChange: ({ id }: Params<"wikiApplyChange">) => {
    asked.push(`approve ${id}`);
    decide(id, moved.has(id) ? "conflict" : "applied");
    return find(id);
  },
  wikiChange: ({ id }: Params<"wikiChange">) => find(id),
  wikiChanges: (which: Params<"wikiChanges">) =>
    changes.filter((c) => !which?.state || c.state === which.state),
  wikiRefuseChange: ({ id }: Params<"wikiRefuseChange">) => {
    asked.push(`reject ${id}`);
    decide(id, "refused");
  },
  wikiUndoChange: ({ id }: Params<"wikiUndoChange">) => {
    asked.push(`undo ${id}`);
    decide(id, "undone");
  },
} satisfies {
  [M in Method]?: (params: Params<M>) => Awaited<Result<M>>;
};
const served = new Map<string, (params: never) => unknown>(
  Object.entries(answers)
);

const snapshot = (): Snapshot => ({
  agents: [],
  approvals: [],
  artifacts: [],
  browsers: [],
  computers: [],
  connectors: [],
  conversations: [],
  inbox: { approvals: [], questions: [] },
  isolatedComputers: false,
  memories: [],
  messages: [],
  packaged: false,
  people: [{ about: "", id: "sam", name: "Sam", role: "owner" }],
  platform: "linux",
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the keys of what this server answers
  postgres: { methods: Object.keys(answers) as Method[] },
  routines: [],
  settings: { ...getState().settings, language: "en" },
  skills: [],
  you: "sam",
});

// `asked`: what was decided here, in order. `changes`: someone else changes a page. `held`: with `holds`, the decisions
// that wait to be answered. `moves`: a page changes, and nobody here hears of it before they decide.
const waiting: {
  asked: string[];
  changes: (id: string) => void;
  held: (() => void)[];
  holds: boolean;
  moves: (id: string) => void;
} = {
  asked,
  changes: (id) => {
    decide(id, "conflict");
  },
  held: [],
  holds: false,
  moves: (id) => {
    moved.add(id);
  },
};
export type Waiting = typeof waiting;

port2.addEventListener(
  "message",
  ({ data }: MessageEvent<Request & { params: never }>) => {
    const answer = (): void => {
      const result =
        data.method === "snapshot"
          ? snapshot()
          : served.get(data.method)?.(data.params);
      port2.postMessage({ id: data.id, result });
    };
    if (waiting.holds && data.method === "wikiApplyChange") {
      waiting.held.push(answer);
    } else {
      answer();
    }
  }
);
port2.start();
Object.assign(window, {
  tucano: {
    connect: () => {
      window.postMessage("core:port", "*", [port1]);
    },
    onNavigate: () => null,
    viewing: () => null,
  },
  waiting,
  // oxlint-disable-next-line sort-keys -- a server's page, which has no computer of its own
  __TUCANO_WEB__: true,
});

const Screen = () => {
  const ready = useStore((s) => s.ready);
  return (
    ready && (
      <div className="app">
        <main className="main">
          <WikiView />
        </main>
        <Toasts />
      </div>
    )
  );
};

await start();
navigate({ kind: "wiki", tab: "pending" });
const host = document.querySelector("#root");
if (host) {
  createRoot(host).render(<Screen />);
}
