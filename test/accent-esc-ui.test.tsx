// The fields that Esc closes or clears with what was written in them. The Esc that gives up on an accent, or on any
// character being composed, is the keyboard's: the words stay, and a new one does what it always did. Held down, the
// rest of it reaches no field (test/held-esc.test.ts). What the browser itself does with it: test/held-esc-browser.test.ts.
// So with the Enter that ends a character, where Enter saves: only a new one does.
import { parseHTML } from "linkedom";
import { act, useState } from "react";
import type { ComponentType, ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { State } from "../src/renderer/src/store";
import type { AgentMemoryView } from "../src/shared/agent-memories";
import type { AiSettings } from "../src/shared/ai-providers";
import { noAccess } from "../src/shared/docs";
import type { Doc, DocFolder, DocsTree } from "../src/shared/docs";
import { setLang } from "../src/shared/lang";
import type { Method } from "../src/shared/rpc";
import { personScope } from "../src/shared/types";
import type {
  Account,
  Agent,
  Conversation,
  Memory,
  Message,
  Person,
} from "../src/shared/types";
import { focusShows } from "./helpers/focus-shows";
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
Object.assign(window.HTMLElement.prototype, {
  // linkedom leaves the focus where it is.
  blur: () => {
    document.body.focus();
  },
  // It draws nothing.
  getClientRects: () => [],
  select: vi.fn<() => void>(),
  // Nor does it know of what is selected in a field, which React puts back.
  selectionEnd: 0,
  selectionStart: 0,
  setSelectionRange: vi.fn<() => void>(),
});
focusShows(window);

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
const NOTE: Memory = {
  confirmedAt: Date.now(),
  createdAt: Date.now(),
  id: "n1",
  messageIds: [],
  origin: "me",
  scope: personScope("ana"),
  state: "active",
  text: "Ana takes her coffee black",
};
const ACCOUNT: Account = {
  engine: "claude",
  id: "acc-1",
  loggedIn: true,
  name: "Work",
};
const SALES: Conversation = {
  createdBy: "ana",
  id: "c1",
  kind: "channel",
  members: [],
  name: "sales",
};
const LAYOUT = {
  groups: [{ channels: ["c1"], id: "g1", name: "Clients" }],
  loose: [],
};
const MESSAGE: Message = {
  at: 1,
  author: { id: "ana", kind: "person" },
  conversationId: "c1",
  id: "m1",
  text: "Send the invoice",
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
  addAccount: ACCOUNT,
  agentMemories: { memories: [MEMORY], more: false },
  aiSettings: ACCOUNTS,
  docs: TREE,
  loginAccount: { command: "", opened: true },
};
// What was asked of the server.
const asked = vi.fn<(method: string, params?: unknown) => void>();
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: vi.fn<(method: string, params?: unknown) => Promise<never>>(
    async (method, params) => {
      asked(method, params);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each part reads its own answer
      return ANSWERS[method] as never;
    }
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
const { useLayout } = await import("../src/renderer/src/components/DesktopBar");
const { DocFolderView } =
  await import("../src/renderer/src/components/docs/DocFolder");
const { DocStatusBanner } =
  await import("../src/renderer/src/components/docs/DocStatus");
const { AccountsCard } = await import("../src/renderer/src/components/Harness");
const { MemoryPage } = await import("../src/renderer/src/components/Memory");
const { EditMessage } =
  await import("../src/renderer/src/components/MessageMenu");
const { OrgPage } = await import("../src/renderer/src/components/OrgChart");
const { SettingsPage } = await import("../src/renderer/src/components/Pages");
const { Sidebar } = await import("../src/renderer/src/components/Sidebar");
const { setServed } = await import("../src/renderer/src/served");
const { getState } = await import("../src/renderer/src/store");

// The sidebar out of the way, and back over the page for as long as it is needed.
const SidebarOverThePage: ComponentType = () => {
  const { concentrate, peek, toggle } = useLayout(true, false);
  return (
    <>
      <button onClick={concentrate} type="button">
        Focus
      </button>
      <button onClick={toggle} type="button">
        Show
      </button>
      {peek && <Sidebar />}
    </>
  );
};
const MessageBeingEdited: ComponentType = () => {
  const [isOpen, setIsOpen] = useState(true);
  return (
    isOpen && (
      <EditMessage
        message={MESSAGE}
        onDone={() => {
          setIsOpen(false);
        }}
      />
    )
  );
};

interface Field {
  at: string;
  // What a new Esc leaves: nothing where the field was, or the field with these words.
  left: string | undefined;
  // The buttons that open it, one after the other, or the one whose menu has the next.
  opens?: (string | { menuOf: string })[];
  // What Enter asks of the server.
  saves?: [method: string, params: unknown];
  show: () => ReactNode;
  // Only where the data is in SQLite.
  sqlite?: true;
  // The browser itself clears a search field with any Esc: there, the page keeps it from the browser.
  takes?: true;
}
const FIELDS: Record<string, Field> = {
  "a memory of an agent": {
    at: "form textarea",
    left: undefined,
    opens: ["Edit"],
    show: () => (
      <MemoriesOfAgents found={false} hit={() => true} shown words="" />
    ),
  },
  "a message of mine": {
    at: ".msg-edit textarea",
    left: undefined,
    saves: ["editMessage", { messageId: "m1", text: "caf" }],
    show: () => <MessageBeingEdited />,
    sqlite: true,
  },
  "a note of mine": {
    at: "form.is-editing textarea",
    left: undefined,
    opens: ["Edit"],
    saves: ["editMemory", { id: "n1", text: "caf" }],
    show: () => <MemoryPage />,
  },
  "a search of the memory": {
    at: ".tabs-line__find input",
    left: undefined,
    opens: ["Search"],
    show: () => <MemoryPage />,
  },
  "a search of the settings": {
    at: 'input[type="search"]',
    left: "",
    show: () => <SettingsPage />,
    takes: true,
  },
  "changes asked for in a file": {
    at: ".dc-ask-changes textarea",
    left: undefined,
    opens: ["Ask for changes"],
    show: () => <DocStatusBanner doc={DOC} tree={TREE} />,
  },
  "the name of a group in the sidebar": {
    at: ".channel-group__name",
    left: undefined,
    opens: [{ menuOf: "Clients" }, "Rename"],
    saves: [
      "updateSettings",
      {
        patch: {
          channelLayout: {
            ...LAYOUT,
            groups: [{ ...LAYOUT.groups[0], name: "caf" }],
          },
        },
      },
    ],
    show: () => <Sidebar />,
    sqlite: true,
  },
  "the name of a login": {
    at: ".accounts__rename-input",
    left: undefined,
    opens: ["Rename"],
    saves: ["renameAccount", { id: "acc-1", name: "caf" }],
    show: () => <AccountsCard />,
    sqlite: true,
  },
  "the name of an AI account": {
    at: ".ai-accounts__rename input",
    left: undefined,
    opens: ["Rename"],
    show: () => <AiProvidersCard />,
  },
  "the rule of a folder": {
    at: ".dc-rule textarea",
    left: undefined,
    opens: ["Write this folder's rule"],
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

// Esc does nothing in it.
const NEW_LOGIN: Field = {
  at: ".accounts__add > input",
  left: "caf",
  saves: ["addAccount", { engine: "claude", name: "caf" }],
  show: () => <AccountsCard />,
  sqlite: true,
};
// There, Esc lets go of the agent picked, who is the one that gets what is written.
const ASKED: Field = {
  at: ".org-ask input",
  left: "caf",
  show: () => <OrgPage />,
  sqlite: true,
};
const SAVED = Object.entries({
  ...FIELDS,
  "the name of a new login": NEW_LOGIN,
}).flatMap(([name, field]) =>
  field.saves ? [[name, field, field.saves] as const] : []
);
// There, Esc closes the sidebar, whatever has the focus in it.
const OVER_THE_PAGE: Field = {
  at: ".channel-group__name",
  left: undefined,
  opens: ["Focus", "Show", { menuOf: "Clients" }, "Rename"],
  show: () => <SidebarOverThePage />,
  sqlite: true,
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
  if (typeof props === "object" && props !== null && "defaultValue" in props) {
    // The page asks for them only at the end.
    Reflect.set(el, "value", value);
    return;
  }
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
const open = async ({ at, opens = [], show, sqlite }: Field): Promise<void> => {
  const methods: Method[] = [
    "agentMemories",
    "aiSettings",
    "docDecide",
    "docFolderSave",
    "editMemory",
  ];
  setServed(sqlite === true ? {} : { postgres: { methods } });
  await settled(() => {
    root.render(show());
  });
  for (const step of opens) {
    const name = typeof step === "string" ? step : step.menuOf;
    const button = [...document.querySelectorAll("button")].find(
      (b) => b.textContent.trim().startsWith(name) || b.title === name
    );
    expect(button).toBeDefined();
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
    await settled(() => {
      button?.dispatchEvent(
        new window.Event(typeof step === "string" ? "click" : "contextmenu", {
          bubbles: true,
        })
      );
    });
  }
  const field = document.querySelector(at);
  if (field === null) {
    throw new Error("The field isn't on the page");
  }
  await focus(field);
  await write(field, "caf");
};

describe("while a character is being composed", () => {
  beforeEach(() => {
    setLang("en");
    asked.mockClear();
    const opening = getState();
    state = {
      ...opening,
      agents: [LIA],
      conversations: [SALES],
      memories: [NOTE],
      people: [ANA],
      ready: true,
      settings: {
        ...opening.settings,
        accounts: [ACCOUNT],
        channelLayout: LAYOUT,
      },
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

  it.each(Object.entries(FIELDS))(
    "%s keeps its words with the Esc that gives up on an accent, until another one",
    async (_, field) => {
      await open(field);
      await expect(press("Escape", { isComposing: true })).resolves.toBe(
        field.takes === true
      );
      expect(words(field.at)).toBe("caf");
      expect(active()).toBe(document.querySelector(field.at));

      await press("Escape");
      expect(words(field.at)).toBe(field.left);
      expect(JSON.stringify(asked.mock.calls)).not.toContain("caf");
    }
  );

  it.each(SAVED)(
    "%s isn't saved with the Enter that ends a character, but with another one",
    async (_, field, saves) => {
      await open(field);
      await expect(press("Enter", { isComposing: true })).resolves.toBeFalsy();
      expect(words(field.at)).toBe("caf");
      expect(active()).toBe(document.querySelector(field.at));
      expect(JSON.stringify(asked.mock.calls)).not.toContain("caf");

      await press("Enter");
      expect(asked).toHaveBeenCalledWith(...saves);
    }
  );

  it("a sidebar over the page stays there with what is written in it", async () => {
    await open(OVER_THE_PAGE);
    expect(document.querySelector(".sidebar")).not.toBeNull();
    await expect(press("Escape", { isComposing: true })).resolves.toBeFalsy();
    expect(words(OVER_THE_PAGE.at)).toBe("caf");
    expect(active()).toBe(document.querySelector(OVER_THE_PAGE.at));

    await press("Escape");
    expect(document.querySelector(".sidebar")).toBeNull();
  });

  it("the org chart keeps the agent picked, who is being asked something", async () => {
    // With no card picked, the box asks whoever takes what comes to the team.
    state = {
      ...state,
      agents: [
        { ...LIA, entry: true },
        { ...LIA, handle: "theo", id: "theo", name: "Theo", reportsTo: "lia" },
      ],
    };
    await open(ASKED);
    const who = (): string | null | undefined =>
      document.querySelector(ASKED.at)?.getAttribute("aria-label");
    expect(who()).toContain("Lia");
    await settled(() => {
      for (const [type, on] of [
        ["pointerdown", document.querySelector('.org-card[data-org="theo"]')],
        ["pointerup", document],
      ] as const) {
        on?.dispatchEvent(
          Object.assign(new window.Event(type, { bubbles: true }), {
            button: 0,
            clientX: 1,
            clientY: 1,
          })
        );
      }
    });
    expect(who()).toContain("Theo");
    expect(document.querySelector(".org-side")).not.toBeNull();

    await expect(press("Escape", { isComposing: true })).resolves.toBeFalsy();
    expect(who()).toContain("Theo");
    expect(document.querySelector(".org-side")).not.toBeNull();
    expect(words(ASKED.at)).toBe("caf");

    await press("Escape");
    expect(who()).toContain("Lia");
    expect(document.querySelector(".org-side")).toBeNull();
  });
});
