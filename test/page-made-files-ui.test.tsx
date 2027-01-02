// The files this page makes by itself, from the button that asks for each to what the Android
// app gets when it asks the page for it (mobile/android/src/core/PageMade.ts): both halves, as
// they are. What the app does with it is in mobile/android's PageDownloads.test.ts.
import { Buffer } from "node:buffer";
import path from "node:path";
import { runInNewContext } from "node:vm";

import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { build } from "vite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import exportSkill from "../src/renderer/src/assets/tucano-export-skill.md?raw";
import { KEPT, saveFile } from "../src/renderer/src/save-file";
import { setServed } from "../src/renderer/src/served";
import { toAgent } from "../src/shared/agents";
import { L } from "../src/shared/lang";
import { MAX_WIKI_FILE } from "../src/shared/rpc-shapes";
import type { WikiSource } from "../src/shared/types";

/** What of the app's the tests use. */
interface PageMade {
  MOST: number;
  PIECE: number;
  pageFile: (
    address: string,
    server: string,
    ask: (expression: string) => Promise<string | null>
  ) => Promise<
    | {
        bring: (put: (piece: string) => void) => Promise<boolean>;
        name: string;
      }
    | { kind: string }
  >;
}

// Bundled apart, as test/helpers/phone-app.ts does: the app's tsconfig extends Expo's, which isn't here.
const bundled = await build({
  build: {
    minify: false,
    rolldownOptions: {
      input: path.join(
        import.meta.dirname,
        "../mobile/android/src/core/PageMade.ts"
      ),
      tsconfig: false,
    },
    ssr: true,
    target: "node24",
    write: false,
  },
  configFile: false,
  logLevel: "error",
  oxc: false,
  ssr: { noExternal: true },
});
const [chunk] = "output" in bundled ? bundled.output : [];
const isPageMade = (made: object): made is PageMade =>
  ["MOST", "PIECE", "pageFile"].every((name) => name in made);
const made: unknown = await import(
  `data:text/javascript;base64,${Buffer.from(chunk?.code ?? "").toString("base64")}`
);
if (typeof made !== "object" || made === null || !isPageMade(made)) {
  throw new Error("the app's side came without what the tests use");
}
const { MOST, PIECE, pageFile } = made;

const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: class {
    disconnect = vi.fn<() => void>();
    observe = vi.fn<() => void>();
    unobserve = vi.fn<() => void>();
  },
  cancelAnimationFrame: vi.fn<() => void>(),
  document,
  matchMedia: () => ({ matches: false }),
  requestAnimationFrame: () => 0,
  window,
});

/** What the server answers to each method. */
let answers: Record<string, unknown> = {};
const port = {
  onmessage: (_message: { data: object }): void => undefined,
  postMessage: (call: { id: number; method: string }): void => {
    queueMicrotask(() => {
      port.onmessage({
        data: { id: call.id, result: answers[call.method] ?? null },
      });
    });
  },
};
const arrive = (): void => {
  const event = new window.Event("message");
  Object.assign(event, { data: "core:port", ports: [port], source: window });
  window.dispatchEvent(event);
};
Object.assign(window, { tucano: { connect: arrive } });

const olivia = toAgent(
  {
    createdAt: 1,
    handle: "olivia",
    id: "a1",
    instructions: "",
    name: "Olívia",
    updatedAt: 1,
    wiki: "none",
  },
  true
);
const source: WikiSource = {
  addedAt: 1,
  addedBy: "one",
  file: "fontes/Pauta",
  id: "file-2",
  kind: "file",
  origin: { original: "fontes/arquivos/Pauta.pdf" },
  status: "done",
  title: "Pauta.pdf",
};
vi.mock(import("../src/renderer/src/store"), async (original) => {
  const real = await original();
  const state = () => ({
    ...real.getState(),
    agents: [olivia],
    people: [{ about: "", id: "one", name: "Ana", role: "owner" as const }],
    ready: true,
    view: { kind: "wiki" as const, source: source.file },
    you: "one",
  });
  return {
    ...real,
    getState: state,
    useStore: (select) => select(state()),
  };
});
const { createRoot } = await import("react-dom/client");
const { connect } = await import("../src/renderer/src/rpc");
const { setAgentAccess } = await import("../src/renderer/src/postgres-agents");
const { ExportDialog } =
  await import("../src/renderer/src/components/AgentTransfer");
const { TeamCard } = await import("../src/renderer/src/components/Pages");
const { WikiView } = await import("../src/renderer/src/components/Wiki");

const SERVER = "https://ana.example.com";
/** Each link the page clicked: where it goes, and the name it gives. */
let clicked: { address: string; name: string }[];
/** Each address the page let go of. */
let gone: string[];

// As the phone does: what the expression is worth in this page, as JSON.
const ask =
  (origin = SERVER) =>
  async (expression: string): Promise<string> => {
    const said: unknown = runInNewContext(expression, {
      location: { origin },
      tucanoFile: Reflect.get(window, "tucanoFile"),
    });
    return await Promise.resolve(JSON.stringify(said));
  };

/** What the app has of a file in the end, or why it has none. */
const inTheApp = async (
  address = "",
  origin?: string
): Promise<{ bytes: Buffer; name: string } | string> => {
  const file = await pageFile(address, SERVER, ask(origin));
  if ("kind" in file) {
    return file.kind;
  }
  const pieces: Buffer[] = [];
  const whole = await file.bring((piece) => {
    pieces.push(Buffer.from(piece, "base64"));
  });
  return whole ? { bytes: Buffer.concat(pieces), name: file.name } : "half";
};

// The answers of the server that isn't there, and what the page asks after each.
const settled = async (): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
};

const press = async (label: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].find(
    ({ textContent }) => textContent.trim() === label
  );
  if (button === undefined) {
    throw new Error(`no button ${label}`);
  }
  await act(async () => {
    button.dispatchEvent(new window.Event("click", { bubbles: true }));
    await settled();
  });
};

beforeEach(() => {
  clicked = [];
  gone = [];
  let count = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
    count += 1;
    return `blob:${SERVER}/${count}`;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((address) => {
    gone.push(address);
  });
  vi.spyOn(window.HTMLElement.prototype, "click").mockImplementation(
    function click(this: HTMLAnchorElement) {
      clicked.push({ address: this.href, name: this.download });
    }
  );
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("a file the page made, asked for by its button", () => {
  let root: Root;
  const show = async (what: ReactNode): Promise<void> => {
    await act(async () => {
      root.render(what);
      await settled();
    });
    // The wiki first, and then the source.
    await act(settled);
  };

  beforeEach(async () => {
    await connect(vi.fn<() => void>());
    const at = document.querySelector("#root");
    if (at === null) {
      throw new Error("no root");
    }
    root = createRoot(at);
    setServed({
      postgres: {
        methods: [
          "exportAgents",
          "exportTeam",
          "wiki",
          "wikiAddFile",
          "wikiOpenOriginal",
          "wikiSource",
          "wikiSources",
        ],
      },
    });
    setAgentAccess({ manage: true, service: "available" });
  });
  afterEach(async () => {
    await act(async () => {
      root.unmount();
      await settled();
    });
    setAgentAccess(undefined);
    setServed({});
  });

  it("is the agent taken out", async () => {
    const text = '{"agents":[{"name":"Olívia"}]}';
    answers = {
      exportAgents: {
        agents: ["Olívia"],
        findings: [],
        more: false,
        skills: [],
        text,
      },
    };
    await show(<ExportDialog agent={olivia} onClose={vi.fn<() => void>()} />);
    await press(L("ui.agentTransfer.prepare"));
    await press(L("ui.agentTransfer.download"));
    await expect(inTheApp(clicked[0]?.address)).resolves.toStrictEqual({
      bytes: Buffer.from(text),
      name: "agent-olivia.json",
    });
  });

  it("is the whole team, and the skill for another app", async () => {
    answers = { exportTeam: "# Equipe\n\nOlívia\n" };
    await show(<TeamCard />);
    await press(L("ui.pages.exportTeam"));
    await press(L("ui.pages.skillForGrokBotExperimental"));
    const [team, skill] = clicked;
    await expect(inTheApp(team?.address)).resolves.toStrictEqual({
      bytes: Buffer.from("# Equipe\n\nOlívia\n"),
      name: team?.name,
    });
    expect(team?.name).toMatch(/\.md$/u);
    await expect(inTheApp(skill?.address)).resolves.toStrictEqual({
      bytes: Buffer.from(exportSkill),
      name: "SKILL.md",
    });
  });

  it("is the original of a wiki source", async () => {
    const bytes = Buffer.from([0x25, 0x50, 0, 0xff, 0x80]);
    answers = {
      wiki: {
        dir: "",
        findings: 0,
        graph: { edges: [], nodes: [] },
        kinds: [],
        log: [],
        pages: [],
        pending: 0,
        recent: [],
        server: true,
        sources: 1,
      },
      wikiOpenOriginal: { data: bytes.toString("base64"), name: "Pauta.pdf" },
      wikiSource: { ...source, text: "# Pauta" },
      wikiSources: [source],
    };
    await show(<WikiView />);
    await press(L("ui.wiki.openTheOriginalFile"));
    await expect(inTheApp(clicked[0]?.address)).resolves.toStrictEqual({
      bytes,
      name: "Pauta.pdf",
    });
  });
});

describe("what the page keeps for the app", () => {
  const address = `blob:${SERVER}/1`;

  it("comes whole in pieces, whatever is in it", async () => {
    const bytes = Uint8Array.from(
      { length: 2 * PIECE + 1 },
      (_, at) => (at * 7) % 256
    );
    saveFile("a.bin", bytes);
    const came = await inTheApp(address);
    expect(typeof came === "string" ? came : came.name).toBe("a.bin");
    expect(
      typeof came === "string" ? came : Buffer.compare(came.bytes, bytes)
    ).toBe(0);
  });

  it("is only of the page that made it, and only what it made", async () => {
    saveFile("a.txt", "abc");
    await expect(
      inTheApp(address, "https://5173-ana.example.com")
    ).resolves.toBe("failed");
    await expect(inTheApp(`${address}0`)).resolves.toBe("failed");
  });

  it("is let go of a while later, and its address too", async () => {
    vi.useFakeTimers();
    try {
      saveFile("a.txt", "abc");
      vi.advanceTimersByTime(KEPT - 1);
      await expect(inTheApp(address)).resolves.toMatchObject({ name: "a.txt" });
      expect(gone).toStrictEqual([]);
      vi.advanceTimersByTime(1);
      await expect(inTheApp(address)).resolves.toBe("failed");
      expect(gone).toStrictEqual([address]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("can be as big as a wiki source, and one over the app’s limit is told apart", async () => {
    expect(MOST).toBeGreaterThanOrEqual(MAX_WIKI_FILE);
    saveFile("a.bin", new Uint8Array(MOST + 1));
    await expect(inTheApp(address)).resolves.toBe("tooBig");
  });
});
