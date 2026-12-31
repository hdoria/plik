// Asking the documents by the button, from the keyboard. The button waits for the
// answer without being disabled, which would drop the focus to the top of the
// page: it holds the keyboard's place, asks nothing meanwhile, and looks as a
// disabled one did. "Try again" is in try-again-everywhere-ui.test.tsx.
import { readFileSync } from "node:fs";

import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Doc, DocAnswer, DocsTree } from "../src/shared/docs";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import { keyboardOf } from "./helpers/keyboard";

const dom = parseHTML(
  '<!doctype html><html><body><button id="elsewhere"></button><div id="root"></div></body></html>'
);
const { document, window } = dom;
Object.assign(document, { oninput: null });
Object.assign(window, {
  tucano: {
    onNavigate: vi.fn<() => void>(),
    viewing: vi.fn<() => void>(),
  },
});
Object.assign(globalThis, {
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  localStorage: {
    getItem: () => null,
    removeItem: vi.fn<() => void>(),
    setItem: vi.fn<() => void>(),
  },
  matchMedia: () => ({
    addEventListener: vi.fn<() => void>(),
    matches: false,
    removeEventListener: vi.fn<() => void>(),
  }),
  window,
});
const { active, focus, press } = keyboardOf(dom);

const contract: Doc = {
  catalogedAt: null,
  createdAt: 1,
  createdBy: "person:ana",
  filing: null,
  folderId: "sales",
  hash: "h",
  id: "contract",
  kind: "text",
  name: "Contract.txt",
  officialVersion: null,
  origin: {},
  routineId: null,
  size: 12,
  status: null,
  statusAt: null,
  statusBy: null,
  statusNote: "",
  summary: "",
  trashedAt: null,
  updatedAt: 2,
  updatedBy: "person:ana",
  version: 1,
};
const tree: DocsTree = {
  can: { sales: "edit" },
  dates: [],
  docs: [contract],
  folders: [
    {
      access: null,
      createdAt: 1,
      createdBy: "person:ana",
      id: "sales",
      name: "Sales papers",
      needsApproval: false,
      parentId: null,
      privateTo: null,
      rule: "",
    },
  ],
  forAll: ["sales"],
};
const QUESTION = "When does it renew?";
const ANSWER: DocAnswer = {
  answer: "Next April [1]",
  found: true,
  sources: [{ doc: contract, n: 1, snippet: "April" }],
};

// Each question waits for the test to say what comes of it.
const server = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  asked: [] as {
    fails: (reason: Error) => void;
    question: unknown;
    says: (answer: unknown) => void;
  }[],
  tell: (_event: CoreEvent): void => undefined,
}));
vi.mock(import("../src/renderer/src/rpc"), () => ({
  call: async <M extends Method>(
    method: M,
    ...params: Params<M> extends undefined ? [] : [Params<M>]
  ): Promise<Result<M>> => {
    if (method === "docAsk") {
      // oxlint-disable-next-line promise/avoid-new -- the test says when it ends
      return await new Promise<Result<M>>((resolve, reject) => {
        server.asked.push({
          fails: reject,
          question: params[0],
          says: (answer) => {
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the answer is written above, as the page reads it
            resolve(structuredClone(answer) as Result<M>);
          },
        });
      });
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the answers are written below, as each page reads them
    return structuredClone(server.answers[method]) as Result<M>;
  },
  connect: async (tell: typeof server.tell): Promise<void> => {
    server.tell = tell;
    await Promise.resolve();
  },
  disconnect: vi.fn<() => void>(),
}));

const { createRoot } = await import("react-dom/client");
const { DocumentsView } =
  await import("../src/renderer/src/components/docs/Documents");
const { LeveSearch } =
  await import("../src/renderer/src/components/leve/Folder");
const { setServed } = await import("../src/renderer/src/served");
const { getState, navigate, start } = await import("../src/renderer/src/store");

setLang("en");
const { settings } = getState();

let root: Root;
const doing = async (change: () => void): Promise<void> => {
  await act(async () => {
    change();
    await vi.advanceTimersByTimeAsync(300);
  });
};
const draw = async (part: ReactNode): Promise<void> => {
  await doing(() => {
    root.render(part);
  });
};
const dialog = (): Element | null => document.querySelector('[role="dialog"]');
const askButton = (): HTMLButtonElement => {
  const button = document.querySelector<HTMLButtonElement>(".dc-ask-btn");
  if (button === null) {
    throw new Error("nothing asks the documents");
  }
  return button;
};
const inDialog = (words: string): HTMLButtonElement => {
  const button = [...(dialog()?.querySelectorAll("button") ?? [])].find(
    (b) => b.textContent === words
  );
  if (button === undefined) {
    throw new Error(`no "${words}" to press`);
  }
  return button;
};
// Two presses with nothing drawn in between.
const twice = async (button: HTMLButtonElement): Promise<void> => {
  await doing(() => {
    button.click();
    button.click();
  });
};
const comes = async (): Promise<void> => {
  await doing(() => {
    server.asked.at(-1)?.says(ANSWER);
  });
};
const page = (): string => document.querySelector("#root")?.textContent ?? "";

// The two servers. On PostgreSQL a window shows the question before it is sent.
const SERVERS = [
  { name: "on PostgreSQL", postgres: true },
  { name: "without PostgreSQL", postgres: false },
];
// Everywhere the same box is.
const PLACES = [
  { at: {}, name: "in Documents" },
  { at: { folder: "sales" }, name: "in a folder" },
  { at: { doc: "contract", folder: "sales" }, name: "in an open file" },
];
const EVERYWHERE = SERVERS.flatMap((one) =>
  PLACES.map((place) => ({
    ...place,
    name: `${place.name}, ${one.name}`,
    postgres: one.postgres,
  }))
);

const opens = async (
  postgres: boolean,
  at: { doc?: string; folder?: string } = {}
): Promise<void> => {
  setServed(
    postgres
      ? {
          postgres: {
            methods: ["docs", "docAsk", "docHistory", "docSearch", "docText"],
            timeZone: "UTC",
          },
        }
      : {}
  );
  await doing(() => {
    server.tell({
      access: { manage: false, service: "available" },
      type: "agent_access",
    });
    navigate({ kind: "documents", ...at });
    root.render(<DocumentsView />);
  });
  const field = document.querySelector<HTMLInputElement>(".dc-search input")!;
  await doing(() => {
    field.type = "text";
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set?.call(field, QUESTION);
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
const confirms = async (): Promise<void> => {
  const send = inDialog(L("ui.docs.docAsk.send"));
  await focus(send);
  await press("Enter");
};
const asks = async (postgres: boolean): Promise<void> => {
  await focus(askButton());
  await press("Enter");
  if (postgres) {
    expect(server.asked).toHaveLength(0);
    await confirms();
  }
  expect(server.asked).toHaveLength(1);
  expect(page()).toContain(L("ui.docs.docAsk.readingTheFiles"));
};

beforeEach(async () => {
  vi.useFakeTimers();
  server.asked = [];
  server.answers = {
    docHistory: {
      events: [],
      versions: [{ at: 1, by: "person:ana", n: 1 }],
    },
    docSearch: [{ doc: contract, snippet: "" }],
    docText: { text: "Contract text" },
    docs: tree,
    snapshot: {
      agents: [],
      approvals: [],
      artifacts: [],
      browsers: [],
      computers: [],
      connectors: [],
      conversations: [],
      delegations: [],
      inbox: { approvals: [], questions: [] },
      memories: [],
      messages: [],
      people: [{ about: "", id: "ana", name: "Ana", role: "member" }],
      platform: "mac",
      routines: [],
      settings: { ...settings, language: "en" },
      skills: [],
      you: "ana",
    },
  };
  await start();
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await doing(() => {
    root.unmount();
  });
  setServed({});
  vi.useRealTimers();
});

describe("the button that asks the documents", () => {
  it.each(EVERYWHERE)(
    "holds the keyboard's place while the answer comes and after it, $name",
    async ({ at, postgres }) => {
      await opens(postgres, at);
      await asks(postgres);
      expect(dialog()).toBeNull();
      expect(active()).toBe(askButton());
      expect(askButton().getAttribute("aria-disabled")).toBe("true");
      await comes();
      expect(page()).toContain("Next April");
      expect(active()).toBe(askButton());
      expect(askButton().getAttribute("aria-disabled")).toBeNull();
    }
  );

  it.each(SERVERS)(
    "holds it when no answer came, and asks again, $name",
    async ({ postgres }) => {
      await opens(postgres);
      await asks(postgres);
      await doing(() => {
        server.asked[0]?.fails(new Error("The disk is full."));
      });
      expect(document.querySelector('[role="alert"]')?.textContent).toBe(
        "The disk is full."
      );
      expect(active()).toBe(askButton());
      await press("Enter");
      if (postgres) {
        await confirms();
      }
      expect(server.asked).toHaveLength(2);
    }
  );

  it.each(SERVERS)(
    "asks nothing more until the answer comes, $name",
    async ({ postgres }) => {
      await opens(postgres);
      await asks(postgres);
      await press("Enter");
      await press(" ");
      await doing(() => {
        askButton().click();
      });
      expect(dialog()).toBeNull();
      expect(server.asked).toHaveLength(1);
      await comes();
      expect(page()).toContain("Next April");
      await press("Enter");
      expect(dialog() !== null).toBe(postgres);
      expect(server.asked).toHaveLength(postgres ? 1 : 2);
    }
  );

  it.each(SERVERS)(
    "asks once for two presses before the page is drawn again, $name",
    async ({ postgres }) => {
      await opens(postgres);
      await twice(askButton());
      if (postgres) {
        await twice(inDialog(L("ui.docs.docAsk.send")));
      }
      expect(dialog()).toBeNull();
      expect(server.asked).toHaveLength(1);
    }
  );

  it.each(SERVERS)(
    "leaves alone whoever went elsewhere meanwhile, $name",
    async ({ postgres }) => {
      await opens(postgres);
      await asks(postgres);
      const elsewhere = document.querySelector("#elsewhere")!;
      await focus(elsewhere);
      await comes();
      expect(page()).toContain("Next April");
      expect(active()).toBe(elsewhere);
    }
  );

  it("has the keyboard back when the question isn't sent", async () => {
    await opens(true);
    await focus(askButton());
    await press("Enter");
    expect(active().textContent).toBe(L("ui.dialogs.cancel"));
    await press("Enter");
    expect(dialog()).toBeNull();
    expect(active()).toBe(askButton());
    expect(server.asked).toHaveLength(0);
  });

  it("isn't pressed again by an Enter still held down as the answer comes", async () => {
    await opens(false);
    await asks(false);
    await comes();
    await press("Enter", { repeat: true });
    expect(server.asked).toHaveLength(1);
    await press("Enter");
    expect(server.asked).toHaveLength(2);
  });
});

// What the sheets say of the button, in the order the app brings them.
const SHEETS = new URL("../src/renderer/src/", import.meta.url);
const read = (name: string): string =>
  readFileSync(new URL(name, SHEETS), "utf-8").replaceAll(
    /\/\*[\s\S]*?\*\//gu,
    ""
  );
const RULES = [
  ...read("main.tsx").matchAll(/^import '\.\/(?<sheet>[\w-]+\.css)'/gmu),
]
  .flatMap(({ groups }) => [
    ...read(groups?.sheet ?? "").matchAll(
      /^(?<selectors>[.:][^{}]*)\{(?<body>[^{}]*)\}/gmu
    ),
  ])
  .flatMap(({ groups }) =>
    (groups?.selectors ?? "")
      .split(/,(?![^(]*\))/u)
      .map((one) => one.trim())
      .filter((selector) => /\.(?:btn|dc-ask-btn)(?![\w-])/u.test(selector))
      .map((selector) => ({
        body: groups?.body ?? "",
        selector,
        // Classes, attributes and states: what these selectors are made of.
        weight: selector.match(/\.[a-z]|\[|:(?!is\(|not\()/gu)?.length ?? 0,
      }))
  )
  .toSorted((a, b) => a.weight - b.weight);
const LOOK = /^(?:background|box-shadow|cursor|opacity|transform)$/u;
// How it is drawn, with the pointer on it in these ways.
const look = (...pointer: string[]): Record<string, string> =>
  Object.fromEntries(
    RULES.flatMap(({ body, selector }) => {
      const rest = selector.replaceAll(/:(?:active|hover)/gu, (state) =>
        pointer.includes(state) ? "" : state
      );
      const isIt =
        !/:(?!disabled|is\(|not\()/u.test(rest) && askButton().matches(rest);
      return isIt ? body.split(";") : [];
    })
      .map((line) => line.split(":").map((part) => part.trim()))
      .filter(([name = ""]) => LOOK.test(name))
      .map(([name = "", ...value]) => [name, value.join(":")])
  );

describe("the look of the button that asks the documents", () => {
  it("is what it was while it was disabled, also under the mouse", async () => {
    await opens(true);
    const classes = askButton().className;
    expect(look()).toStrictEqual({ background: "var(--accent-soft)" });
    expect(look(":hover")).toStrictEqual({
      background: "var(--accent-soft)",
      "box-shadow": "inset 0 0 0 1px var(--accent)",
    });
    expect(look(":hover", ":active").transform).toBe("scale(0.97)");
    await asks(true);
    const busy = { cursor: "default", opacity: "0.45" };
    expect(askButton().className).toBe(classes);
    expect(look()).toStrictEqual({ ...busy, background: "var(--accent-soft)" });
    expect(look(":hover")).toStrictEqual({
      ...busy,
      background: "var(--hover)",
    });
    expect(look(":hover", ":active")).toStrictEqual({
      ...busy,
      background: "var(--hover)",
      transform: "none",
    });
  });
});

describe("a question in the Leve's files", () => {
  it("is asked too when it comes before the answer to the last one", async () => {
    await draw(<LeveSearch q={QUESTION} tree={tree} />);
    await draw(<LeveSearch q="Who signed the contract?" tree={tree} />);
    expect(server.asked.map(({ question }) => question)).toStrictEqual([
      { q: QUESTION },
      { q: "Who signed the contract?" },
    ]);
    await comes();
    expect(page()).toContain("Next April");
  });
});
