// The wiki, a page of it, its history and the editor when the server doesn't
// answer or refuses (src/renderer/src/components/Wiki.tsx): each says so where it
// would be, and asks again there; what was already on the screen stays; and the
// editor never saves over a page it couldn't read. The real pages and store, with
// the server replaced at the RPC boundary. Every page is made up.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import { FailedError, NoAnswer, Refused } from "../src/renderer/src/rpc-errors";
import { postgresSnapshot } from "../src/server/postgres-chat";
import { WIKI_METHODS } from "../src/server/postgres-wiki";
import { WIKI_SOURCE_METHODS } from "../src/server/postgres-wiki-sources";
import { L } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import type { WikiPage, WikiVersion } from "../src/shared/types";
import { focusShows } from "./helpers/focus-shows";
import { latch } from "./helpers/latch";

const noop = (): void => {};
const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
Object.assign(document, { oninput: null });
Object.assign(window, { tucano: { onNavigate: noop, viewing: noop } });
// linkedom has no focus of its own.
let active: unknown = null;
const focusOn = (el: unknown): void => {
  active = el;
};
Object.defineProperty(document, "activeElement", { get: () => active });
Object.assign(window.HTMLElement.prototype, {
  focus(this: unknown) {
    focusOn(this);
  },
  getBoundingClientRect: () => ({ bottom: 320, left: 0, top: 300, width: 90 }),
});
// What a field opens with, which linkedom doesn't show in it.
Object.defineProperty(window.HTMLTextAreaElement.prototype, "defaultValue", {
  get(this: Element) {
    return this.textContent;
  },
  set(this: Element, text: string) {
    this.textContent = text;
  },
});
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: class {
    disconnect = noop;
    observe = noop;
    unobserve = noop;
  },
  cancelAnimationFrame: clearTimeout,
  document,
  localStorage: { getItem: () => null, removeItem: noop, setItem: noop },
  matchMedia: () => ({
    addEventListener: noop,
    matches: false,
    removeEventListener: noop,
  }),
  requestAnimationFrame: () => 0,
  window,
});
focusShows(window);

const PAGE: WikiPage = {
  backlinks: [],
  body: "Bought from [[Prices]] every month.\n",
  file: "",
  hash: "hash-of-the-copy",
  kind: "Topic",
  links: ["Prices"],
  meta: {},
  missing: [],
  summary: "Bought from Prices every month.",
  title: "Suppliers",
  updatedAt: 1,
  updatedBy: "me",
};
const VERSION: WikiVersion = {
  action: "create",
  after: "The first text.",
  at: 1,
  before: null,
  by: "me",
  id: 7,
  reason: "Told in a meeting",
  title: "Suppliers",
};
const wikiOf = (...titles: string[]): Result<"wiki"> => ({
  dir: "",
  findings: 0,
  graph: {
    edges: [],
    nodes: titles.map((title) => ({ kind: "Topic", links: 0, title })),
  },
  kinds: ["Recipe"],
  log: [],
  pages: titles.map((title) => ({
    kind: "Topic",
    summary: "",
    title,
    updatedAt: 1,
    updatedBy: "me",
  })),
  pending: 0,
  recent: [],
  server: true,
  sources: 3,
});

let emit: (e: CoreEvent) => void = noop;
type Answers = {
  [M in Method]?: (params: Params<M>) => Promise<Result<M>>;
};
let answers: Answers = {};
const asked = vi.fn<(method: Method, params: unknown) => void>();
vi.mock(import("../src/renderer/src/rpc"), () => ({
  call: async <M extends Method>(
    method: M,
    ...[params]: Params<M> extends undefined ? [] : [Params<M>]
  ): Promise<Result<M>> => {
    asked(method, params);
    const answer: Answers[M] = answers[method];
    if (answer === undefined) {
      throw new Error(`Nothing answers ${method}`);
    }
    return await answer(params!);
  },
  connect: async (apply: typeof emit) => {
    emit = apply;
    await Promise.resolve();
  },
  disconnect: noop,
}));
const { createRoot } = await import("react-dom/client");
const { WikiView } = await import("../src/renderer/src/components/Wiki");
const store = await import("../src/renderer/src/store");

// Whatever was asked meanwhile is answered and drawn.
const settled = async (change: () => void): Promise<void> => {
  await act(async () => {
    change();
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  });
};
let root: Root;
beforeEach(async () => {
  active = null;
  asked.mockReset();
  answers = {
    snapshot: async () =>
      await Promise.resolve(
        postgresSnapshot(
          {
            agents: [],
            boardReplies: [],
            conversations: [],
            former: [],
            managesAgents: true,
            messages: [],
            pendingDms: [],
            people: [{ about: "", id: "me", name: "Alex", role: "owner" }],
            you: "me",
          },
          {
            installation: "Team",
            methods: [...WIKI_METHODS, ...WIKI_SOURCE_METHODS],
            name: "Alex",
            prefs: { language: "en" },
          }
        )
      ),
    wiki: async () => await Promise.resolve(wikiOf("Suppliers", "Prices")),
    wikiHistory: async () => await Promise.resolve([VERSION]),
    wikiPage: async () => await Promise.resolve(PAGE),
    wikiSave: async () => await Promise.resolve(PAGE),
    wikiSchema: async () => await Promise.resolve("How the team writes."),
    wikiSources: async () => await Promise.resolve([]),
  };
  root = createRoot(document.querySelector("#root")!);
  await act(async () => {
    await store.start();
  });
});
afterEach(async () => {
  await act(async () => {
    await Promise.resolve();
    root.unmount();
  });
});

type View = Parameters<typeof store.navigate>[0];
const MAP: View = { kind: "wiki" };
const PAGE_OPEN: View = { kind: "wiki", title: "Suppliers" };
const WRITING: View = { edit: true, kind: "wiki", title: "Suppliers" };
const NEW_PAGE: View = { edit: true, kind: "wiki", title: "" };
const SCHEMA: View = { edit: true, kind: "wiki" };
const go = async (view: View): Promise<void> => {
  await settled(() => {
    store.navigate(view);
    root.render(<WikiView />);
  });
};
const changed = async (): Promise<void> => {
  await settled(() => {
    emit({ type: "wiki" });
  });
};
const text = (): string => document.body.textContent ?? "";
const alerts = (): (string | null)[] =>
  [...document.querySelectorAll('[role="alert"]')].map((el) => el.textContent);
const button = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label
  );
const press = async (label: string): Promise<void> => {
  const pressed = button(label);

  expect(pressed).toBeDefined();

  await settled(() => {
    pressed?.focus();
    pressed?.click();
  });
};
const again = async (): Promise<void> => {
  await press(L("ui.wiki.tryAgain"));
};
const calls = (method: Method): unknown[] =>
  asked.mock.calls.filter(([m]) => m === method).map(([, params]) => params);
const field = (css: string): HTMLInputElement | null =>
  document.querySelector(css);
const TITLE = ".wiki-editor__title";
const TEXT = ".wiki-editor__text";
const KIND = ".wiki-editor__kind";
const write = async (css: string, words: string): Promise<void> => {
  await settled(() => {
    const el = field(css)!;
    // Read by React to know that this field takes text.
    if (el.localName === "input" && !el.type) {
      el.type = "text";
    }
    // Past what React keeps of the field, or it hears no change.
    const { prototype } =
      el.localName === "input"
        ? window.HTMLInputElement
        : window.HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(el, words);
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};

const UNANSWERED = (): Error => new NoAnswer(L("ui.rpc.notAnswered"));
const BROKEN = (): Error => new FailedError("Something went wrong here.");
const NOT_YOURS = (): Error => new Refused("This is not yours.", "no-access");
const lose = (method: Method, why: () => Error): (() => void) => {
  const before = answers[method];
  Object.assign(answers, {
    [method]: async () => await Promise.reject(why()),
  });
  return () => {
    Object.assign(answers, { [method]: before });
  };
};

const PLACES: [
  string,
  { method: Method; name: string; shows: () => boolean; view: View },
][] = [
  [
    "the wiki",
    {
      method: "wiki",
      name: "Wiki",
      shows: () => document.querySelector(".wk-canvas") !== null,
      view: MAP,
    },
  ],
  [
    "a page",
    {
      method: "wikiPage",
      name: "Suppliers",
      shows: () => document.querySelector(".wk-page") !== null,
      view: PAGE_OPEN,
    },
  ],
  [
    "the editor of a page",
    {
      method: "wikiPage",
      name: "Suppliers",
      shows: () => field(TEXT)?.value === PAGE.body,
      view: WRITING,
    },
  ],
  [
    "the editor of the schema",
    {
      method: "wikiSchema",
      name: "Wiki schema",
      shows: () => field(TEXT)?.value === "How the team writes.",
      view: SCHEMA,
    },
  ],
];

describe.each(PLACES)("%s", (_what, { method, name, shows, view }) => {
  it.each([
    ["doesn't answer", UNANSWERED],
    ["couldn't", BROKEN],
    ["refuses", NOT_YOURS],
  ])("says so when the server %s, and asks again there", async (_how, why) => {
    const back = lose(method, why);
    await go(view);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toContain(why().message);
    expect(shows()).toBeFalsy();
    expect(text()).not.toContain(L("ui.wiki.thisPageDoesntExistYet"));
    await again();
    expect(alerts()).toHaveLength(1);
    expect(button(L("ui.wiki.tryAgain"))).toBeDefined();
    back();
    await again();
    expect(alerts()).toStrictEqual([]);
    expect(shows()).toBeTruthy();
    // The button left with the focus: what came has it, by its name.
    expect(active).toBe(document.querySelector('[role="status"][tabindex]'));
    expect(active).toMatchObject({
      textContent: L("ui.agentPage.loaded", { names: name }),
    });
  });
});

test("a wiki that couldn't be read isn't taken for an empty one", async () => {
  lose("wiki", UNANSWERED);
  await go(MAP);
  expect(text()).not.toContain(L("ui.wiki.writeTheFirstPage"));
  expect(document.querySelector(".wk-foot")?.textContent).toContain(
    L("ui.wiki.sources")
  );
  expect(text()).not.toContain(L("ui.wiki.sourcesSources", { sources: 0 }));
});

// The map, a page of it, its history, and how many sources there are.
const there = (): boolean[] => [
  document.querySelector(".wk-canvas") !== null,
  text().includes("every month"),
  text().includes("Told in a meeting"),
  text().includes(L("ui.wiki.sourcesSources", { sources: 3 })),
];

describe("what was already on the screen", () => {
  it.each([
    ["never came", UNANSWERED],
    ["failed", BROKEN],
  ])("stays when a newer reading %s, until one comes", async (_how, why) => {
    await go(PAGE_OPEN);
    await press(L("ui.wiki.history"));
    expect(there()).toStrictEqual([true, true, true, true]);
    const back = (["wiki", "wikiPage", "wikiHistory"] as const).map((method) =>
      lose(method, why)
    );
    await changed();
    expect(there()).toStrictEqual([true, true, true, true]);
    expect(alerts()).toHaveLength(3);
    for (const answer of back) {
      answer();
    }
    await changed();
    expect(alerts()).toStrictEqual([]);
    expect(there()).toStrictEqual([true, true, true, true]);
  });

  // It may be that this person no longer sees it.
  it("goes on a refusal, and a lost answer after it brings nothing back", async () => {
    await go(PAGE_OPEN);
    lose("wiki", NOT_YOURS);
    lose("wikiPage", NOT_YOURS);
    await changed();
    expect(document.querySelector(".wk-canvas")).toBeNull();
    expect(text()).not.toContain("every month");
    lose("wiki", UNANSWERED);
    lose("wikiPage", UNANSWERED);
    await changed();
    expect(document.querySelector(".wk-canvas")).toBeNull();
    expect(text()).not.toContain("every month");
  });
});

describe("the history of a page", () => {
  it("says when it couldn't be read, and asks again there", async () => {
    await go(PAGE_OPEN);
    const back = lose("wikiHistory", UNANSWERED);
    await press(L("ui.wiki.history"));
    expect(alerts()).toStrictEqual([
      `${L("ui.rpc.notAnswered")} ${L("ui.wiki.tryAgain")}`,
    ]);
    back();
    await again();
    expect(alerts()).toStrictEqual([]);
    expect(text()).toContain("Told in a meeting");
  });

  it("stays hidden when its answer comes after the person hid it", async () => {
    await go(PAGE_OPEN);
    const { open, opened } = latch();
    answers.wikiHistory = async () => {
      await opened;
      return [VERSION];
    };
    await press(L("ui.wiki.history"));
    await press(L("ui.wiki.hideHistory"));
    await settled(open);
    expect(text()).not.toContain("Told in a meeting");
    expect(button(L("ui.wiki.history"))).toBeDefined();
  });
});

test("a page that isn't there says so, and not that the server didn't answer", async () => {
  answers.wikiPage = async () => await Promise.resolve(null);
  await go(PAGE_OPEN);
  expect(text()).toContain(L("ui.wiki.thisPageDoesntExistYet"));
  expect(alerts()).toStrictEqual([]);
});

test("an answer that was on its way doesn't write on the page opened after it", async () => {
  const { open, opened } = latch();
  answers.wikiPage = async ({ title }) => {
    if (title === "Suppliers") {
      await opened;
      return PAGE;
    }
    return { ...PAGE, body: "Ten a box.", title };
  };
  await go(PAGE_OPEN);
  await go({ kind: "wiki", title: "Prices" });
  await settled(open);
  expect(document.querySelector(".wk-page__title")?.textContent).toBe("Prices");
  expect(text()).not.toContain("every month");
});

describe("the editor", () => {
  it("saves nothing over a page it couldn't read, and over the copy it read once it did", async () => {
    const back = lose("wikiPage", UNANSWERED);
    await go(WRITING);
    expect(field(TITLE)).toBeNull();
    expect(field(TEXT)).toBeNull();
    expect(button(L("ui.wiki.save2"))?.disabled).toBeTruthy();
    await press(L("ui.wiki.save2"));
    expect(calls("wikiSave")).toStrictEqual([]);
    back();
    await again();
    await write(TEXT, "Bought twice a month.");
    await press(L("ui.wiki.save2"));
    expect(calls("wikiSave")).toStrictEqual([
      {
        body: "Bought twice a month.",
        expectedHash: PAGE.hash,
        kind: "Topic",
        rename: "Suppliers",
        title: "Suppliers",
      },
    ]);
  });

  it("saves nothing over a schema it couldn't read", async () => {
    lose("wikiSchema", UNANSWERED);
    await go(SCHEMA);
    expect(field(TEXT)).toBeNull();
    await press(L("ui.wiki.save2"));
    expect(calls("wikiSaveSchema")).toStrictEqual([]);
  });

  it("goes back to the page it couldn't read", async () => {
    lose("wikiPage", UNANSWERED);
    await go(WRITING);
    expect(text()).toContain(L("ui.wiki.editing"));
    await press(L("ui.wiki.cancel"));
    expect(store.getState().view).toStrictEqual(PAGE_OPEN);
  });

  it("keeps all that was written when the reading of the wiki is lost", async () => {
    const { open, opened } = latch();
    answers.wiki = async () => {
      await opened;
      throw UNANSWERED();
    };
    await go(NEW_PAGE);
    await write(TITLE, "Holidays");
    await write(KIND, "Rule");
    await write(TEXT, "Closed in July.");
    await settled(open);
    await changed();
    expect(alerts()).toStrictEqual([]);
    expect([TITLE, KIND, TEXT].map((css) => field(css)?.value)).toStrictEqual([
      "Holidays",
      "Rule",
      "Closed in July.",
    ]);
    await press(L("ui.wiki.save2"));
    expect(calls("wikiSave")).toStrictEqual([
      {
        body: "Closed in July.",
        expectedHash: "",
        kind: "Rule",
        title: "Holidays",
      },
    ]);
  });

  // Pressed twice, both may be answered, and the person writes after the first one.
  it("never puts a second answer over what was written after the first", async () => {
    lose("wikiPage", UNANSWERED);
    await go(WRITING);
    const { open, opened } = latch();
    let turn = 0;
    answers.wikiPage = async () => {
      turn += 1;
      const hash = `hash-of-answer-${turn}`;
      if (turn === 1) {
        await opened;
      }
      return { ...PAGE, hash };
    };
    await settled(() => {
      button(L("ui.wiki.tryAgain"))?.click();
    });
    await again();
    await write(TEXT, "Mine.");
    await settled(open);
    expect(field(TEXT)?.value).toBe("Mine.");
    // And it's saved over the copy it was written on, which is the one that was on the screen.
    await press(L("ui.wiki.save2"));
    expect(calls("wikiSave")).toMatchObject([
      { body: "Mine.", expectedHash: "hash-of-answer-2" },
    ]);
  });

  it("offers the wiki's own kinds again with the page", async () => {
    const pageBack = lose("wikiPage", UNANSWERED);
    const wikiBack = lose("wiki", UNANSWERED);
    await go(WRITING);
    pageBack();
    wikiBack();
    await again();
    expect(button("Recipe")).toBeDefined();
  });
});

test("a link asks again for the page it couldn't show", async () => {
  await go(PAGE_OPEN);
  const link = document.querySelector(".wiki-link")!;
  const rest = async (): Promise<void> => {
    link.dispatchEvent(new window.Event("mouseover", { bubbles: true }));
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 420);
      });
    });
  };
  const leave = async (): Promise<void> => {
    await settled(() => {
      link.dispatchEvent(new window.Event("mouseout", { bubbles: true }));
    });
  };
  const back = lose("wikiPage", UNANSWERED);
  await rest();
  expect(document.querySelector(".wk-peek")).toBeNull();
  await leave();
  back();
  await rest();
  expect(document.querySelector(".wk-peek")?.textContent).toContain(
    PAGE.summary
  );
});
