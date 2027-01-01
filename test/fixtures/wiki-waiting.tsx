// The changes proposed to the wiki that wait for whoever decides them, on the wiki's own screen, over a server that
// answers from a list: for a browser to decide them by keyboard and by mouse (test/wiki-decision-focus-browser.test.ts).
// Made-up pages. `?only`: just the first one waits. `?none`: none does. `?source`: opens on the source they were written
// from. What the server does by itself, the test says (`Waiting` below).
import { createRoot } from "react-dom/client";

import { Dialogs } from "../../src/renderer/src/components/Dialogs";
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
import type { WikiChange, WikiSource } from "../../src/shared/types";

import "@fontsource-variable/inter/opsz.css";
import "../../src/renderer/src/styles.css";
import "../../src/renderer/src/skins.css";
import "../../src/renderer/src/desktop.css";

const query = new URLSearchParams(location.search);
const NAMES = ["Returns", "Opening hours", "Holidays", "Deliveries"];
const manual: WikiSource = {
  addedAt: 1,
  addedBy: "sam",
  file: "sources/manual.md",
  id: "manual",
  kind: "note",
  origin: {},
  status: "done",
  title: "Manual",
};
// Each as long as half of the window.
const written = (page: string, at: number, id = page): WikiChange => ({
  at,
  by: "sam",
  id,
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
  source: { file: manual.file, id: manual.id, title: manual.title },
  state: "pending",
});
const inList = (): number => {
  if (query.has("none")) {
    return 0;
  }
  return query.has("only") ? 1 : NAMES.length;
};
// Newest first, as the server lists them.
const changes = NAMES.slice(0, inList()).map((page, i) =>
  written(page, 10 - i)
);
const find = (id: string): WikiChange => {
  const found = changes.find((c) => c.id === id);
  if (!found) {
    throw new Error(`Nothing is proposed for ${id}`);
  }
  return found;
};

const { port1, port2 } = new MessageChannel();
const tell = (): void => {
  port2.postMessage({ event: { type: "wiki" } });
};
const decide = (id: string, state: WikiChange["state"]): void => {
  Object.assign(find(id), { decidedAt: Date.now(), state });
  tell();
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
  wikiAddFile: () => manual,
  wikiApplyChange: ({ id }: Params<"wikiApplyChange">) => {
    asked.push(`approve ${id}`);
    decide(id, moved.has(id) ? "conflict" : "applied");
    return find(id);
  },
  wikiApplyWaiting: ({ ids = [] }: Params<"wikiApplyWaiting">) => {
    asked.push(`approve all ${ids.length}`);
    for (const id of ids) {
      find(id).state = moved.has(id) ? "conflict" : "applied";
    }
    tell();
    const left = ids.filter((id) => moved.has(id)).length;
    return { applied: ids.length - left, left };
  },
  wikiChange: ({ id }: Params<"wikiChange">) => find(id),
  wikiChanges: (which: Params<"wikiChanges">) =>
    changes.filter((c) => !which?.state || c.state === which.state),
  wikiIngestAgain: ({ id }: Params<"wikiIngestAgain">) => {
    asked.push(`suggest from ${id}`);
    changes.unshift(written("Refunds", 20));
    tell();
  },
  wikiRedoChange: ({ id }: Params<"wikiRedoChange">) => {
    asked.push(`make ${id} again`);
    find(id).state = "refused";
    changes.unshift(written(id, 20, `${id} again`));
    tell();
    return 1;
  },
  wikiRefuseChange: ({ id }: Params<"wikiRefuseChange">) => {
    asked.push(`reject ${id}`);
    decide(id, "refused");
  },
  wikiSource: () => ({ ...manual, text: "Words" }),
  wikiSources: () => [manual],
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
  postgres: {
    agents: { manage: true, service: "available" },
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the keys of what this server answers
    methods: Object.keys(answers) as Method[],
  },
  routines: [],
  settings: { ...getState().settings, language: "en" },
  skills: [],
  you: "sam",
});

// `asked`: what was asked of the server here, in order. `changes`: someone else changes a page. `held`: with `holds`, what
// waits to be answered. `moves`: a page changes, and nobody here hears of it before they decide.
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
    if (waiting.holds && /^wiki(?:Apply|Ingest|Redo)/u.test(data.method)) {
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
        <Dialogs />
      </div>
    )
  );
};

await start();
navigate(
  query.has("source")
    ? { kind: "wiki", source: manual.file }
    : { kind: "wiki", tab: "pending" }
);
const host = document.querySelector("#root");
if (host) {
  createRoot(host).render(<Screen />);
}
