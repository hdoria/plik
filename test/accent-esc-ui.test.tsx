// The fields that Esc closes or clears with what was written in them. The Esc that gives up on an accent, or on any
// character being composed, is the keyboard's: the words stay, also while that Esc is held down, and a new one does
// what it always did.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import type { AgentMemoryView } from "../src/shared/agent-memories";
import type { AiSettings } from "../src/shared/ai-providers";
import { noAccess } from "../src/shared/docs";
import type { Doc, DocFolder, DocsTree } from "../src/shared/docs";
import { setLang } from "../src/shared/lang";
import type { Agent, Person } from "../src/shared/types";
import { keyboardOf } from "./helpers/keyboard";

const dom = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
const { document, window } = dom;
class Watcher {
  disconnect = vi.fn<() => void>();
  observe = vi.fn<() => void>();
}
Object.assign(globalThis, {
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  IntersectionObserver: Watcher,
  Node: window.Node,
  ResizeObserver: Watcher,
  cancelAnimationFrame: vi.fn<() => void>(),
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
  requestAnimationFrame: vi.fn<() => number>(),
  window,
});
// React checks for it before it listens for typing.
Object.assign(document, { oninput: null });
Object.assign(window, {
  getSelection: () => ({ rangeCount: 0 }),
  tucano: {},
});
vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: () => ({
    destroy: vi.fn<() => void>(),
    update: vi.fn<() => void>(),
  }),
}));
const { active, focus, press } = keyboardOf(dom);

const ANA: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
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
const MEMORY: AgentMemoryView = {
  agentId: "lia",
  canEdit: true,
  conversationId: "dm",
  id: "m1",
  keptAt: 1,
  keptBy: "ana",
  text: "Invoices leave on the 5th",
  used: true,
};
const FOLDER: DocFolder = {
  access: { ...noAccess(), everyone: "edit" },
  createdAt: 1,
  createdBy: "person:ana",
  id: "f1",
  name: "Contracts",
  needsApproval: true,
  parentId: null,
  privateTo: null,
  rule: "",
};
const DOC: Doc = {
  catalogedAt: null,
  createdAt: 1,
  createdBy: "person:ana",
  filing: null,
  folderId: "f1",
  hash: "h".repeat(64),
  id: "d1",
  kind: "text",
  name: "contract.txt",
  officialVersion: 1,
  origin: {},
  routineId: null,
  size: 4,
  status: "review",
  statusAt: 2,
  statusBy: "person:ana",
  statusNote: "",
  summary: "",
  trashedAt: null,
  updatedAt: 2,
  updatedBy: "person:ana",
  version: 2,
};
const TREE: DocsTree = {
  can: { f1: "edit" },
  dates: [],
  docs: [],
  folders: [FOLDER],
  forAll: [],
};
const ACCOUNTS: AiSettings = {
  accounts: [
    {
      agents: 0,
      answers: "owner",
      id: "acc-1",
      mine: true,
      name: "Claude",
      owner: "Ana",
      provider: "anthropic",
      signedInAt: 1,
      signingIn: false,
      state: "ready",
    },
  ],
  connections: [],
  default: null,
};
const ANSWERS: Record<string, unknown> = {
  agentMemories: { memories: [MEMORY], more: false },
  aiSettings: ACCOUNTS,
  docs: TREE,
};
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: vi.fn<(method: string) => Promise<never>>(
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each part reads its own answer
    async (method) => ANSWERS[method] as never
  ),
}));
let state: State;
vi.mock(import("../src/renderer/src/store"), async (original) => ({
  ...(await original()),
  useStore: <T,>(select: (s: State) => T): T => select(state),
}));

const { createRoot } = await import("react-dom/client");
const { MemoriesOfAgents } =
  await import("../src/renderer/src/components/AgentMemories");
const { AiProvidersCard } =
  await import("../src/renderer/src/components/AiProviders");
const { DocFolderView } =
  await import("../src/renderer/src/components/docs/DocFolder");
const { DocStatusBanner } =
  await import("../src/renderer/src/components/docs/DocStatus");
const { SettingsPage } = await import("../src/renderer/src/components/Pages");
const { setServed } = await import("../src/renderer/src/served");
const { getState } = await import("../src/renderer/src/store");

interface Field {
  at: string;
  // What a new Esc leaves: nothing where the field was, or the field with no words.
  left: "" | undefined;
  // The button that opens it.
  opens?: string;
  show: () => ReactNode;
  // What the page keeps from the browser: the Esc still held down, or each one that isn't new. A search field is
  // cleared by the browser itself, with any Esc.
  takes?: "each" | "held";
}
const FIELDS: Record<string, Field> = {
  "a memory of an agent": {
    at: "form textarea",
    left: undefined,
    opens: "Edit",
    show: () => (
      <MemoriesOfAgents found={false} hit={() => true} shown words="" />
    ),
  },
  "a search of the settings": {
    at: 'input[type="search"]',
    left: "",
    show: () => <SettingsPage />,
    takes: "each",
  },
  "changes asked for in a file": {
    at: ".dc-ask-changes textarea",
    left: undefined,
    opens: "Ask for changes",
    show: () => <DocStatusBanner doc={DOC} tree={TREE} />,
  },
  "the name of an AI account": {
    at: ".ai-accounts__rename input",
    left: undefined,
    opens: "Rename",
    show: () => <AiProvidersCard />,
    takes: "held",
  },
  "the rule of a folder": {
    at: ".dc-rule textarea",
    left: undefined,
    opens: "Write this folder's rule",
    show: () => (
      <DocFolderView
        folder={FOLDER}
        tree={TREE}
        upload={{
          dismiss: vi.fn<() => void>(),
          refused: [],
          send: vi.fn<() => Promise<void>>(),
          sending: [],
        }}
        words={{ long: () => "", short: () => "" }}
      />
    ),
  },
};

let root: Root;
const settled = async (what: () => void): Promise<void> => {
  await act(async () => {
    what();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};
const isField = (v: unknown): v is { onChange: (e: unknown) => void } =>
  typeof v === "object" &&
  v !== null &&
  "onChange" in v &&
  typeof v.onChange === "function";
// The test's own document tells React of no typing: what the field does with it is called instead.
const write = async (el: Element, value: string): Promise<void> => {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps"));
  const props: unknown = Reflect.get(el, key ?? "");
  if (!isField(props)) {
    throw new Error("The field takes no words");
  }
  await settled(() => {
    props.onChange({ target: { value } });
  });
};
// What the field has written, or nothing when it isn't there.
const words = (at: string): unknown => {
  const el = document.querySelector(at);
  return el === null ? undefined : Reflect.get(el, "value");
};
const open = async ({ at, opens, show }: Field): Promise<void> => {
  await settled(() => {
    root.render(show());
  });
  if (opens !== undefined) {
    const button = [...document.querySelectorAll("button")].find((b) =>
      b.textContent.trim().startsWith(opens)
    );
    expect(button).toBeDefined();
    await settled(() => {
      button?.dispatchEvent(new window.Event("click", { bubbles: true }));
    });
  }
  const field = document.querySelector(at);
  if (field === null) {
    throw new Error("The field isn't on the page");
  }
  await focus(field);
  await write(field, "caf");
};

describe.each(Object.entries(FIELDS))("%s", (_, field) => {
  beforeEach(() => {
    setLang("en");
    setServed({
      postgres: {
        methods: ["agentMemories", "aiSettings", "docDecide", "docFolderSave"],
      },
    });
    state = {
      ...getState(),
      agents: [LIA],
      people: [ANA],
      ready: true,
      you: "ana",
    };
    const place = document.querySelector("#root");
    if (place === null) {
      throw new Error("The page has no root");
    }
    root = createRoot(place);
  });
  afterEach(async () => {
    await settled(() => {
      root.unmount();
    });
    setServed({});
    setLang("pt");
  });

  it("keeps its words with the Esc that gives up on an accent, held too, until another one", async () => {
    await open(field);
    await expect(press("Escape", { isComposing: true })).resolves.toBe(
      field.takes === "each"
    );
    expect(words(field.at)).toBe("caf");
    await press("Escape", { repeat: true });
    await expect(press("Escape", { repeat: true })).resolves.toBe(
      field.takes !== undefined
    );
    expect(words(field.at)).toBe("caf");
    expect(active()).toBe(document.querySelector(field.at));

    await press("Escape");
    expect(words(field.at)).toBe(field.left);
  });
});
