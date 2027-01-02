// What someone is writing in the wiki as the page starts over, which it also
// does by itself when its line to the server comes back: a page, a new one and
// the schema, not saved yet or with no answer to the save
// (src/renderer/src/wiki-reload.ts). With the whole app and a stand-in for the
// server, which takes a page only over the copy it has, as
// src/core/postgres/wiki.ts does. Everything is made up.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import { L, setLang } from "../src/shared/lang";
import type { Method } from "../src/shared/rpc";
import { TAB_TEXTS } from "../src/shared/tab-texts";
import type { Person } from "../src/shared/types";
import { latch } from "./helpers/latch";

const KEY = "tucano-wiki-texts";
const noop = (): void => undefined;
const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
// What the browser keeps for this tab, through a reload.
const tab = new Map<string, string>();
let isFull = false;
const location = { hash: "", pathname: "/", search: "" };
Object.assign(document, { oninput: null });
Object.assign(window, {
  __TUCANO_WEB__: true,
  tucano: { onNavigate: noop, viewing: noop },
});
// The text a textarea starts with, which linkedom leaves out.
Object.defineProperty(window.HTMLTextAreaElement.prototype, "defaultValue", {
  get(this: HTMLElement) {
    return this.textContent;
  },
  set(this: HTMLElement, text: string) {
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
  cancelAnimationFrame: noop,
  document,
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  history: {
    replaceState: (_state: unknown, _title: string, to: string) => {
      location.hash = to.slice(to.indexOf("#"));
    },
  },
  innerHeight: 840,
  innerWidth: 1200,
  localStorage: { getItem: () => null, removeItem: noop, setItem: noop },
  location,
  matchMedia: () => ({
    addEventListener: noop,
    matches: false,
    removeEventListener: noop,
  }),
  requestAnimationFrame: () => 1,
  sessionStorage: {
    getItem: (key: string) => tab.get(key) ?? null,
    removeItem: (key: string) => tab.delete(key),
    setItem: (key: string, value: string) => {
      if (isFull) {
        throw new DOMException("No room", "QuotaExceededError");
      }
      tab.set(key, value);
    },
  },
  window,
});
vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: () => ({ destroy: noop, update: noop }),
}));

interface Kept {
  body: string;
  kind: string;
  title: string;
}
interface Asked {
  body?: string;
  expectedHash?: string;
  kind?: string;
  rename?: string;
  text?: string;
  title?: string;
}

// The server's side, as it is by now.
let you = "fern";
let role: Person["role"] = "admin";
let pages = new Map<string, Kept>();
let schema = "";
// What the page asked to be saved, in the order it came.
let asked: [string, Asked][] = [];
// What becomes of a save whose answer never comes: it gets there or not.
let lost: "done" | "never" | undefined;
// Gives up on the answers that never came, as the page does once its line drops.
let giveUp: () => void = noop;
// The answers that were late come after all.
let arrive: () => void = noop;
let refusal: string | undefined;
// Why what is in the wiki doesn't come to this person.
let unread: "no answer" | "refused" | undefined;
// It only answers once this is over.
let reading: Promise<void> | undefined;
const WIKI: Method[] = [
  "snapshot",
  "wiki",
  "wikiPage",
  "wikiSave",
  "wikiSaveSchema",
  "wikiSchema",
];
const ONLY_READS = WIKI.filter((method) => method !== "wikiSave");
let methods = WIKI;

const hashOf = ({ body, kind, title }: Kept): string =>
  `hash of ${title}, ${kind}: ${body}`;
// As the server does to a title: without what comes with many emoji.
const cleaned = (title: string): string => title.replaceAll("\uFE0F", "");
const keep = (page: Kept): void => {
  const title = cleaned(page.title);
  pages.set(title, { ...page, title });
};
const pageOf = (asIs: string) => {
  const page = pages.get(cleaned(asIs));
  return page === undefined
    ? null
    : {
        ...page,
        backlinks: [],
        file: "",
        hash: hashOf(page),
        links: [],
        meta: {},
        missing: [],
        summary: "",
        updatedAt: 1,
        updatedBy: "oak",
      };
};
const savePage = ({
  body = "",
  expectedHash = "",
  kind = "",
  rename,
  title = "",
}: Asked): unknown => {
  if ((pageOf(rename ?? title)?.hash ?? "") !== expectedHash) {
    throw new Error("This page changed");
  }
  if (rename !== undefined) {
    pages.delete(rename);
  }
  keep({ body: body.trim(), kind, title });
  return pageOf(title);
};
const snapshot = () =>
  postgresSnapshot(
    {
      agents: [],
      boardReplies: [],
      conversations: [
        {
          createdAt: 1,
          createdBy: "oak",
          id: "garden",
          kind: "channel",
          members: [],
          name: "garden",
          unread: 0,
        },
      ],
      former: [],
      managesAgents: false,
      messages: [],
      pendingDms: [],
      people: [
        { about: "", id: you, name: "Fern", role },
        { about: "", id: "oak", name: "Oak", role: "owner" },
      ],
      you,
    },
    {
      agents: { manage: false, service: "available" },
      installation: "Team",
      methods,
      name: "Fern",
      prefs: { language: "en" },
    }
  );
const ANSWERS: Record<string, (params: Asked) => unknown> = {
  snapshot,
  wiki: () => ({
    dir: "",
    findings: 0,
    graph: { edges: [], nodes: [] },
    kinds: [],
    log: [],
    pages: [],
    pending: 0,
    recent: [],
    server: true,
    sources: 0,
  }),
  wikiPage: ({ title = "" }) => pageOf(title),
  wikiSave: savePage,
  wikiSaveSchema: ({ text = "" }) => {
    schema = text;
  },
  wikiSchema: () => schema,
};
const answerTo = (method: string, params: Asked): unknown =>
  ANSWERS[method]?.(params);
const call = async (method: string, params: Asked = {}): Promise<unknown> => {
  await Promise.resolve();
  // As the page's own code has them by now, which a reload starts again.
  const { NoAnswer, RpcRejection } =
    await import("../src/renderer/src/rpc-errors");
  if (!method.startsWith("wikiSave")) {
    if (method === "wikiPage") {
      await reading;
    }
    if (unread !== undefined && ["wikiPage", "wikiSchema"].includes(method)) {
      throw unread === "refused"
        ? new RpcRejection("Not for you.")
        : new NoAnswer("Nobody there.");
    }
    return answerTo(method, params);
  }
  asked.push([method, params]);
  if (refusal !== undefined) {
    throw new RpcRejection(refusal);
  }
  if (lost === undefined) {
    try {
      return answerTo(method, params);
    } catch (error) {
      throw new RpcRejection(error instanceof Error ? error.message : "");
    }
  }
  const made = lost === "done" ? answerTo(method, params) : undefined;
  return await new Promise((resolve, reject) => {
    const before = giveUp;
    giveUp = () => {
      before();
      reject(new NoAnswer("No confirmation."));
    };
    arrive = () => {
      resolve(made);
    };
  });
};
vi.mock(import("../src/renderer/src/rpc"), () => ({
  // oxlint-disable-next-line no-unsafe-type-assertion -- the test's own server answers for every method
  call: call as never,
  connect: async () => {
    await Promise.resolve();
  },
  disconnect: noop,
}));

const { createRoot } = await import("react-dom/client");
const at = document.querySelector<HTMLElement>("#root")!;
let root: Root;
let store: typeof import("../src/renderer/src/store");
// What the page listens to goes with it.
let heeding: [string, EventListener][] = [];
const listen = window.addEventListener.bind(window);
Object.assign(window, {
  addEventListener: (
    type: string,
    heed: EventListener,
    options?: AddEventListenerOptions
  ) => {
    heeding.push([type, heed]);
    listen(type, heed, options);
  },
});
const settle = async (work: () => void = noop): Promise<void> => {
  await act(async () => {
    work();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};
const settled = async (): Promise<void> => {
  await settle();
  await settle();
  await settle();
};
const hear = async (name: string): Promise<void> => {
  await settle(() => {
    window.dispatchEvent(new window.Event(name));
  });
};
// The page's own code, which a reload starts again from nothing.
const start = async (): Promise<void> => {
  vi.resetModules();
  store = await import("../src/renderer/src/store");
  const { App } = await import("../src/renderer/src/App");
  const { closeWithAccess } = await import("../src/renderer/src/signed-out");
  // The page of the app that comes on its own.
  await import("../src/renderer/src/components/Wiki");
  root = createRoot(at);
  closeWithAccess(root);
  await settle(() => {
    root.render(<App />);
  });
  await act(store.start);
  await settled();
};
// The page goes, with nothing left of it but its tab.
const goAway = async (): Promise<void> => {
  await hear("pagehide");
  const left = new Map(tab);
  for (const [type, heed] of heeding) {
    window.removeEventListener(type, heed);
  }
  heeding = [];
  await settle(() => {
    root.unmount();
  });
  tab.clear();
  for (const [key, value] of left) {
    tab.set(key, value);
  }
  lost = undefined;
  giveUp = noop;
  arrive = noop;
};
// `meanwhile`: what happens before the page is back.
const reload = async (meanwhile: () => void = noop): Promise<void> => {
  await hear("tucano:reloading");
  await goAway();
  meanwhile();
  await start();
};

type View = Parameters<typeof store.navigate>[0];
const PAGE: View = { kind: "wiki", title: "Suppliers" };
const MAP: View = { kind: "wiki" };
const WRITING: View = { edit: true, kind: "wiki", title: "Suppliers" };
const NEW_PAGE: View = { edit: true, kind: "wiki", title: "" };
const SCHEMA: View = { edit: true, kind: "wiki" };
const CONVERSATION: View = { id: "garden", kind: "conversation" };
const AT_PAGE = "#/wiki/page/Suppliers";
const AT_CONVERSATION = "#/c/garden";
const SUPPLIERS: Kept = {
  body: "About the suppliers.",
  kind: "Topic",
  title: "Suppliers",
};
const THEIRS = "Someone else's.";
const WORDS = "What only this person knows.";
const MORE = `${WORDS} And more.`;

const go = async (view: View): Promise<void> => {
  await settle(() => {
    store.navigate(view);
  });
  await settled();
};
const view = (): unknown => store.getState().view;
type Part = "text" | "title";
const field = (part: Part): HTMLInputElement | null =>
  at.querySelector<HTMLInputElement>(`.wiki-editor__${part}`);
// What React has just drawn has its words only as the ones it starts with.
const valueOf = (part: Part): string | undefined => {
  const found = field(part);
  return found?.value === "" ? (found.defaultValue ?? "") : found?.value;
};
const write = async (value: string, part: Part = "text"): Promise<void> => {
  const el = field(part);
  if (el === null) {
    throw new Error(`no ${part}`);
  }
  await settle(() => {
    if (el.localName === "input" && !el.hasAttribute("type")) {
      el.setAttribute("type", "text");
    }
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(el),
      "value"
    )!.set!.call(el, value);
    el.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
const press = async (label: string): Promise<void> => {
  const found = [...at.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label
  );
  if (found === undefined) {
    throw new Error(`no button ${label}`);
  }
  await settle(() => {
    found.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
  await settled();
};
const save = async (): Promise<void> => {
  await press(L("ui.wiki.save2"));
};
const said = (): string | null | undefined =>
  at.querySelector(".field__error")?.textContent;
const look = (visibilityState: string): void => {
  Object.assign(document, { visibilityState });
};
const notices = (): string[] => store.getState().toasts.map(({ text }) => text);
const backToText = async (): Promise<void> => {
  const notice = store.getState().toasts.at(-1);

  expect(notice?.action?.label).toBe(L("ui.wiki.backToText"));

  await settle(() => {
    notice?.action?.run();
  });
  await settled();
};
// All that someone may read on the page, and what the tab keeps.
const everywhere = (): string =>
  [at.textContent, valueOf("text"), ...notices(), ...tab.values()].join("\n");
setLang("en");

interface Case {
  // What the page says once someone else saved the same.
  changed: string | undefined;
  from: View;
  // What goes to the server as it is saved.
  goes: [string, Asked];
  // Where whoever saved it is taken to.
  lands: View;
  name?: string;
  // Someone else saves the same.
  theirs: () => void;
  title: string;
}
const A_PAGE: Case = {
  changed: L("ui.wiki.pageChanged"),
  from: WRITING,
  goes: [
    "wikiSave",
    {
      body: WORDS,
      expectedHash: hashOf(SUPPLIERS),
      kind: "Topic",
      rename: "Suppliers",
      title: "Suppliers",
    },
  ],
  lands: PAGE,
  theirs: () => {
    keep({ ...SUPPLIERS, body: THEIRS });
  },
  title: "Suppliers",
};
const A_NEW_PAGE: Case = {
  changed: undefined,
  from: NEW_PAGE,
  goes: [
    "wikiSave",
    {
      body: WORDS,
      expectedHash: "",
      kind: L("ui.wiki.topic"),
      title: "Prices",
    },
  ],
  lands: { kind: "wiki", title: "Prices" },
  name: "Prices",
  theirs: () => {
    keep({ ...SUPPLIERS, body: THEIRS, title: "Prices" });
  },
  title: "Prices",
};
const THE_SCHEMA: Case = {
  changed: L("ui.wiki.schemaChanged"),
  from: SCHEMA,
  goes: ["wikiSaveSchema", { text: WORDS }],
  lands: MAP,
  theirs: () => {
    schema = THEIRS;
  },
  title: L("ui.wiki.wikiSchema"),
};
const KINDS: [string, Case][] = [
  ["a page", A_PAGE],
  ["a new page", A_NEW_PAGE],
  ["the schema", THE_SCHEMA],
];
const begin = async ({ from, name }: Case): Promise<void> => {
  await go(from);
  await write(WORDS);
  if (name !== undefined) {
    await write(name, "title");
  }
};
const inEditor = () => ({
  name: valueOf("title"),
  text: valueOf("text"),
  view: view(),
});
const asWritten = ({ from, name = "Suppliers" }: Case, text = WORDS) => ({
  name: from === SCHEMA ? undefined : name,
  text,
  view: from,
});

// All there is to find of a text: as the page opens, in the editor of the page,
// and in the tab once the page goes again.
const whatIsLeft = async (): Promise<string> => {
  const opened = everywhere();
  await go(WRITING);
  const edited = everywhere();
  await hear("tucano:reloading");
  await hear("pagehide");
  return [opened, edited, everywhere()].join("\n");
};

beforeEach(async () => {
  you = "fern";
  role = "admin";
  pages = new Map();
  keep(SUPPLIERS);
  schema = "How the team writes.";
  asked = [];
  refusal = undefined;
  unread = undefined;
  reading = undefined;
  methods = WIKI;
  isFull = false;
  tab.clear();
  location.hash = "";
  await start();
});
afterEach(goAway);

describe.each(KINDS)("%s being written as the page starts over", (_w, kind) => {
  it("comes back as it was, and nothing is sent by itself", async () => {
    await begin(kind);
    await reload();
    expect(inEditor()).toStrictEqual(asWritten(kind));
    expect(said()).toBeUndefined();
    expect(notices()).toStrictEqual([]);
    expect(asked).toStrictEqual([]);
    await save();
    expect(asked).toStrictEqual([kind.goes]);
    expect(view()).toStrictEqual(kind.lands);
  });

  it("never goes over what someone saved since", async () => {
    await begin(kind);
    await reload(kind.theirs);
    expect(inEditor()).toStrictEqual(asWritten(kind));
    expect(said()).toBe(kind.changed);
    const theirs = [new Map(pages), schema];
    await save();
    expect([pages, schema]).toStrictEqual(theirs);
    expect(valueOf("text")).toBe(WORDS);
    expect(said()).toBeTruthy();
  });

  it("comes back once more when nothing was done with it", async () => {
    await begin(kind);
    await reload();
    await reload();
    expect(inEditor()).toStrictEqual(asWritten(kind));
    expect(said()).toBeUndefined();
  });

  it("is over once it is given up", async () => {
    await begin(kind);
    await reload();
    expect(tab.has(KEY)).toBeFalsy();
    await press(L("ui.wiki.cancel"));
    await reload();
    expect(field("text")).toBeNull();
    expect(everywhere()).not.toContain(WORDS);
  });

  it("is over once it is saved", async () => {
    await begin(kind);
    await reload();
    await save();
    await hear("tucano:reloading");
    await hear("pagehide");
    expect(tab.has(KEY)).toBeFalsy();
  });
});

describe.each(KINDS)("%s saved with no answer", (_what, kind) => {
  it("comes back to who stayed, as not saved, when it never got there", async () => {
    await begin(kind);
    lost = "never";
    await save();
    await reload();
    expect(inEditor()).toStrictEqual(asWritten(kind));
    expect(said()).toBe(L("ui.wiki.notSaved", { title: kind.title }));
    expect(asked).toHaveLength(1);
  });

  it("takes who stayed to where the server saved it", async () => {
    await begin(kind);
    lost = "done";
    await save();
    await reload();
    expect(view()).toStrictEqual(kind.lands);
    expect(field("text")).toBeNull();
    expect(notices()).toStrictEqual([]);
    await go(kind.from);
    expect(said()).toBeUndefined();
    expect(valueOf("text")).toBe(kind.from === NEW_PAGE ? "" : WORDS);
  });

  it("is told to who left, with the way back, when it never got there", async () => {
    await begin(kind);
    lost = "never";
    await save();
    await go(CONVERSATION);
    await reload();
    expect(view()).toStrictEqual(CONVERSATION);
    expect(notices()).toStrictEqual([
      L("ui.wiki.notSaved", { title: kind.title }),
    ]);
    await backToText();
    expect(inEditor()).toStrictEqual(asWritten(kind));
  });

  it("isn't told to who left once the server has it", async () => {
    await begin(kind);
    lost = "done";
    await save();
    await go(CONVERSATION);
    await reload();
    expect(view()).toStrictEqual(CONVERSATION);
    expect(notices()).toStrictEqual([]);
  });

  // The page gives up on the answer only after it told the app that it goes.
  it("comes back also when the failure is heard as the page goes", async () => {
    await begin(kind);
    lost = "never";
    await save();
    await hear("tucano:reloading");
    await settle(giveUp);
    await goAway();
    await start();
    expect(inEditor()).toStrictEqual(asWritten(kind));
    expect(said()).toBe(L("ui.wiki.notSaved", { title: kind.title }));
  });

  it("is told to who left also when the failure is heard as the page goes", async () => {
    await begin(kind);
    lost = "never";
    await save();
    await go(CONVERSATION);
    await hear("tucano:reloading");
    await settle(giveUp);
    await goAway();
    await start();
    expect(notices()).toStrictEqual([
      L("ui.wiki.notSaved", { title: kind.title }),
    ]);
  });

  it("is over also when the answer is heard as the page goes", async () => {
    await begin(kind);
    lost = "done";
    await save();
    await hear("tucano:reloading");
    await settle(arrive);
    await goAway();
    await start();
    expect(view()).toStrictEqual(kind.lands);
    expect(field("text")).toBeNull();
    expect(notices()).toStrictEqual([]);
  });

  it("isn't said not to be saved, when the answer was heard and the server says no more", async () => {
    await begin(kind);
    lost = "done";
    await save();
    await hear("tucano:reloading");
    await settle(arrive);
    await goAway();
    unread = "no answer";
    location.hash = AT_CONVERSATION;
    await start();
    expect(view()).toStrictEqual(CONVERSATION);
    expect(notices()).not.toContain(
      L("ui.wiki.unfinished", { title: kind.title })
    );
  });

  it("comes back with what was written since, over what the server saved", async () => {
    await begin(kind);
    lost = "done";
    await save();
    await write(MORE);
    await reload();
    expect(valueOf("text")).toBe(MORE);
    await save();
    expect(asked).toHaveLength(2);
    expect(field("text")).toBeNull();
  });
});

// What came back goes over what was saved before it.
const isSaved = async (): Promise<void> => {
  lost = undefined;
  await save();
  expect(asked).toHaveLength(2);
  expect([said(), field("text")]).toStrictEqual([undefined, null]);
};
describe.each(KINDS)("what was typed in %s since it was saved", (_w, kind) => {
  const typed = async (): Promise<void> => {
    await begin(kind);
    lost = "done";
    await save();
    await write(MORE);
  };

  it("comes back in its editor, over what the server saved", async () => {
    await typed();
    await settle(arrive);
    await reload();
    expect(valueOf("text")).toBe(MORE);
    expect([said(), notices()]).toStrictEqual([undefined, []]);
    await isSaved();
  });

  it("comes back also when the answer is heard as the page goes", async () => {
    await typed();
    await hear("tucano:reloading");
    await settle(arrive);
    await goAway();
    await start();
    expect(valueOf("text")).toBe(MORE);
    expect([said(), notices()]).toStrictEqual([undefined, []]);
    await isSaved();
  });

  it("is told to who left also when the answer is heard as the page goes", async () => {
    await typed();
    await go(CONVERSATION);
    await hear("tucano:reloading");
    await settle(arrive);
    await goAway();
    await start();
    expect(view()).toStrictEqual(CONVERSATION);
    expect(notices()).toStrictEqual([
      L("ui.wiki.unfinished", { title: kind.title }),
    ]);
    await backToText();
    expect(valueOf("text")).toBe(MORE);
    await isSaved();
  });

  it("comes back also when its editor was opened anew before the answer", async () => {
    await begin(kind);
    lost = "never";
    await save();
    await go(CONVERSATION);
    await settle(giveUp);
    await go(kind.from);
    lost = "done";
    await save();
    await write(MORE);
    await backToText();
    await settle(arrive);
    await reload();
    expect(valueOf("text")).toBe(MORE);
    expect([said(), notices()]).toStrictEqual([undefined, []]);
    await save();
    expect([said(), field("text")]).toStrictEqual([undefined, null]);
  });

  it("comes back also when it is what was there before the save", async () => {
    await go(kind.from);
    const before = valueOf("text") ?? "";
    await begin(kind);
    lost = "done";
    await save();
    await write(before);
    await settle(arrive);
    await reload();
    expect(field("text")).not.toBeNull();
    expect(valueOf("text")).toBe(before);
    await isSaved();
  });
});

describe("a text of the wiki, as the page starts over", () => {
  it("has what was written while the server was away", async () => {
    await begin(A_PAGE);
    await hear("tucano:reloading");
    await write(MORE);
    await goAway();
    await start();
    expect(valueOf("text")).toBe(MORE);
  });

  it("is told again when it had been refused, with why", async () => {
    await begin(A_PAGE);
    refusal = "Not now.";
    await save();
    await go(CONVERSATION);
    await reload();
    expect(notices()).toStrictEqual([
      `${L("ui.wiki.notSaved", { title: "Suppliers" })} Not now.`,
    ]);
    await backToText();
    expect(inEditor()).toStrictEqual(asWritten(A_PAGE));
  });

  it("isn't said not to be saved while the server doesn't say", async () => {
    await begin(A_PAGE);
    lost = "never";
    await save();
    await reload(() => {
      unread = "no answer";
    });
    expect(inEditor()).toStrictEqual(asWritten(A_PAGE));
    expect(said()).toBe(
      L("ui.wiki.unsure", {
        title: "Suppliers",
        why: L("ui.rpc.changeNotConfirmed"),
      })
    );
  });

  it("waits, and says so, when the page opens somewhere else", async () => {
    await begin(A_PAGE);
    await reload(() => {
      location.hash = AT_CONVERSATION;
    });
    expect(view()).toStrictEqual(CONVERSATION);
    expect(notices()).toStrictEqual([
      L("ui.wiki.unfinished", { title: "Suppliers" }),
    ]);
    await backToText();
    expect(inEditor()).toStrictEqual(asWritten(A_PAGE));
  });

  it("waits for someone to see it when the page starts over out of sight", async () => {
    await begin(A_PAGE);
    look("hidden");
    await reload(() => {
      location.hash = AT_CONVERSATION;
    });
    expect(notices()).toStrictEqual([]);
    look("visible");
    await settle(() => {
      document.dispatchEvent(new window.Event("visibilitychange"));
    });
    expect(notices()).toStrictEqual([
      L("ui.wiki.unfinished", { title: "Suppliers" }),
    ]);
  });

  it("comes back with another one that waited, each in its place", async () => {
    await begin(A_PAGE);
    refusal = "Not now.";
    await save();
    await begin(A_NEW_PAGE);
    await reload();
    expect(inEditor()).toStrictEqual(asWritten(A_NEW_PAGE));
    expect(notices()).toStrictEqual([
      `${L("ui.wiki.notSaved", { title: "Suppliers" })} Not now.`,
    ]);
    await backToText();
    expect(inEditor()).toStrictEqual(asWritten(A_PAGE));
  });

  it("doesn't bring back a page that someone deleted", async () => {
    await begin(A_PAGE);
    await reload(() => {
      pages.clear();
    });
    expect(valueOf("text")).toBe(WORDS);
    await save();
    expect(pages.size).toBe(0);
    expect(valueOf("text")).toBe(WORDS);
    expect(said()).toBeTruthy();
  });

  // The server takes out of a title what nobody sees.
  it("is over when the server saved it with its title cleaned", async () => {
    await begin({ ...A_NEW_PAGE, name: "\u2699\uFE0F Prices" });
    lost = "done";
    await save();
    await reload();
    expect(view()).toStrictEqual({ kind: "wiki", title: "\u2699 Prices" });
    expect(field("text")).toBeNull();
  });

  it("doesn't take them from where they went while the server was asked", async () => {
    await begin(A_PAGE);
    const answered = latch();
    await reload(() => {
      reading = answered.opened;
    });
    expect(view()).toStrictEqual(PAGE);
    await go(CONVERSATION);
    await settle(answered.open);
    expect(view()).toStrictEqual(CONVERSATION);
    expect(notices()).toStrictEqual([
      L("ui.wiki.unfinished", { title: "Suppliers" }),
    ]);
  });

  it("comes back also when the page started over once more before the server said", async () => {
    await begin(A_PAGE);
    await reload(() => {
      reading = latch().opened;
    });
    await reload(() => {
      reading = undefined;
    });
    expect(inEditor()).toStrictEqual(asWritten(A_PAGE));
  });

  it("is a new page while it has no title", async () => {
    await go(NEW_PAGE);
    await write(WORDS);
    await reload(() => {
      location.hash = AT_CONVERSATION;
    });
    expect(notices()).toStrictEqual([
      L("ui.wiki.unfinished", { title: L("ui.wiki.newPage") }),
    ]);
  });

  it("isn't kept once it reads as it did before", async () => {
    await begin(A_PAGE);
    await write(SUPPLIERS.body);
    await reload();
    expect(view()).toStrictEqual(PAGE);
    expect(field("text")).toBeNull();
  });

  it("is over when the server came to have the same words", async () => {
    await begin(A_PAGE);
    await reload(() => {
      keep({ ...SUPPLIERS, body: WORDS });
    });
    expect(view()).toStrictEqual(PAGE);
    expect(field("text")).toBeNull();
    expect(notices()).toStrictEqual([]);
  });

  it("is all that the tab keeps, with what it was written on", async () => {
    await begin(A_PAGE);
    await hear("pagehide");
    expect(JSON.parse(tab.get(KEY) ?? "null")).toStrictEqual({
      account: JSON.stringify(["", "fern"]),
      texts: [
        {
          body: WORDS,
          earlier: [],
          kind: "Topic",
          name: "Suppliers",
          openAt: AT_PAGE,
          page: { hash: hashOf(SUPPLIERS), title: "Suppliers" },
          refused: false,
          why: "",
        },
      ],
    });
  });

  // A browser may bring back the page it had put away, as it was.
  it("leaves the tab as it is saved, also when the page didn't go after all", async () => {
    await begin(A_PAGE);
    await hear("pagehide");
    expect(tab.has(KEY)).toBeTruthy();
    await save();
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("stays on the screen when the tab has no room for it", async () => {
    await begin(A_PAGE);
    isFull = true;
    await hear("tucano:reloading");
    await hear("pagehide");
    expect(inEditor()).toStrictEqual(asWritten(A_PAGE));
  });
});

describe("a text of the wiki that the tab kept", () => {
  it.each(KINDS)("is nothing to another account: %s", async (_what, kind) => {
    await begin(kind);
    lost = "never";
    await save();
    await reload(() => {
      you = "moss";
    });
    await expect(whatIsLeft()).resolves.not.toContain(WORDS);
  });

  it("is nothing to who can't read the page any more", async () => {
    await begin(A_PAGE);
    await reload(() => {
      unread = "refused";
    });
    await expect(whatIsLeft()).resolves.not.toContain(WORDS);
  });

  it.each([A_PAGE, A_NEW_PAGE])(
    "is nothing to who can't write in the wiki any more ($title)",
    async (kind) => {
      await begin(kind);
      await reload(() => {
        methods = ONLY_READS;
      });
      await expect(whatIsLeft()).resolves.not.toContain(WORDS);
    }
  );

  it("of the schema is nothing to who is no administrator any more", async () => {
    await begin(THE_SCHEMA);
    await reload(() => {
      role = "member";
    });
    await expect(whatIsLeft()).resolves.not.toContain(WORDS);
  });

  it("is nothing once the access ended before the page started over", async () => {
    await begin(A_PAGE);
    lost = "never";
    await save();
    methods = ONLY_READS;
    await act(store.start);
    await settle(giveUp);
    await reload(() => {
      methods = WIKI;
    });
    await expect(whatIsLeft()).resolves.not.toContain(WORDS);
  });

  it("is gone once this device is signed out, and no more is kept", async () => {
    await begin(A_PAGE);
    lost = "never";
    await save();
    await hear("tucano:reloading");
    expect(tab.get(KEY)).toContain(WORDS);
    await hear("tucano:signed-out");
    expect(tab.has(KEY)).toBeFalsy();
    await settle(giveUp);
    await hear("pagehide");
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("is on the list of what the page to sign in takes out", () => {
    expect(Object.values(TAB_TEXTS)).toContain(KEY);
  });

  const KEPT = {
    body: WORDS,
    earlier: [],
    kind: "Topic",
    name: "Suppliers",
    openAt: AT_PAGE,
    page: { hash: "hash of before", title: "Suppliers" },
    refused: false,
    why: "",
  };
  const account = JSON.stringify(["", "fern"]);

  it.each<[string, string]>([
    ["nothing to read", "{"],
    ["no account", JSON.stringify({ texts: [KEPT] })],
    ["no list", JSON.stringify({ account, texts: 7 })],
    ["no text", JSON.stringify({ account, texts: [null, "text", 7, []] })],
    ["no words", JSON.stringify({ account, texts: [{ ...KEPT, body: 7 }] })],
    // It would go as a new page.
    [
      "no copy",
      JSON.stringify({ account, texts: [{ ...KEPT, page: undefined }] }),
    ],
    [
      "a copy with no hash",
      JSON.stringify({
        account,
        texts: [{ ...KEPT, page: { title: "Suppliers" } }],
      }),
    ],
    [
      "a schema that is none",
      JSON.stringify({ account, texts: [{ ...KEPT, page: null, schema: {} }] }),
    ],
  ])("opens nothing when it has %s", async (_what, kept) => {
    await reload(() => {
      tab.set(KEY, kept);
      location.hash = AT_PAGE;
    });
    expect(view()).toStrictEqual(PAGE);
    expect(at.textContent).toContain(SUPPLIERS.body);
    expect(notices()).toStrictEqual([]);
    expect(tab.has(KEY)).toBeFalsy();
  });

  it("is read for the rest when part of it is broken", async () => {
    await reload(() => {
      tab.set(
        KEY,
        JSON.stringify({
          account,
          texts: [{ ...KEPT, earlier: [7], sent: "words", why: 7 }],
        })
      );
      location.hash = AT_PAGE;
    });
    expect(inEditor()).toStrictEqual(asWritten(A_PAGE));
    expect(said()).toBe(L("ui.wiki.pageChanged"));
  });
});
