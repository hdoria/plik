// The changes proposed to the wiki that wait for whoever decides them
// (docs/postgres-wiki-changes.md, "Who is told"): the few listed "For you", and
// the wiki that opens on the one a notice or that list led to. The real pages and
// store, with the server replaced at the RPC boundary.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import { WIKI_CHANGE_METHODS } from "../src/server/postgres-wiki-changes";
import { L } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import type { Inbox, InboxWiki, Role, WikiChange } from "../src/shared/types";

const noop = (): void => {};
const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
Object.assign(document, { oninput: null });
Object.assign(window, { tucano: { onNavigate: noop, viewing: noop } });
// linkedom has no focus of its own, and nothing to scroll.
let active: unknown = null;
const focusOn = (el: unknown): void => {
  active = el;
};
Object.defineProperty(document, "activeElement", { get: () => active });
const seen = vi.fn<(first: string | null | undefined) => void>();
Object.assign(window.HTMLElement.prototype, {
  focus(this: unknown) {
    focusOn(this);
  },
  // What was brought in sight, by the first proposal in it.
  scrollIntoView(this: HTMLElement) {
    seen(this.querySelector(".wiki-change__why")?.textContent);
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

const empty: Inbox = { approvals: [], questions: [] };
const waiting: InboxWiki = {
  newest: [
    { at: 3, id: "w3", pages: ["Holidays"], source: "Payroll policy" },
    { at: 2, conflict: true, id: "w2", pages: ["Travel", "Meals"] },
    { at: 1, id: "w1", more: 2, pages: ["A", "B", "C"] },
  ],
  total: 3,
};
const proposal = (id: string, state: WikiChange["state"]): WikiChange => ({
  at: 1,
  by: "me",
  id,
  ops: [{ op: "create", page: `Page ${id}`, text: "Words" }],
  reason: id,
  state,
});

let emit: (e: CoreEvent) => void = noop;
let snapshot: Result<"snapshot">;
let proposals: WikiChange[] = [];
const inbox = vi.fn<() => Promise<Inbox>>();
type Answers = {
  [M in Method]?: (params: Params<M>) => Promise<Result<M>>;
};
const answers: Answers = {
  inbox,
  snapshot: async () => await Promise.resolve(snapshot),
  wiki: async () =>
    await Promise.resolve({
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
  wikiChanges: async (asked) =>
    await Promise.resolve(
      proposals.filter((c) => !asked?.state || c.state === asked.state)
    ),
};
vi.mock(import("../src/renderer/src/rpc"), () => ({
  call: async <M extends Method>(
    method: M,
    ...[params]: Params<M> extends undefined ? [] : [Params<M>]
  ): Promise<Result<M>> => {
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
const { InboxPage } = await import("../src/renderer/src/components/Pages");
const { WikiView } = await import("../src/renderer/src/components/Wiki");
const { time } = await import("../src/renderer/src/components/ui");
const store = await import("../src/renderer/src/store");

let root: Root;
beforeEach(() => {
  active = null;
  seen.mockReset();
  inbox.mockReset().mockResolvedValue(empty);
  proposals = [
    proposal("w4", "pending"),
    proposal("w3", "pending"),
    proposal("w2", "conflict"),
  ];
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => {
    await Promise.resolve();
    root.unmount();
  });
});

// Whatever was asked meanwhile is answered and drawn.
const settled = async (change: () => void): Promise<void> => {
  await act(async () => {
    change();
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  });
};
// Alone on the installation, as whoever begins is.
async function open(
  page: ReactNode,
  { role = "owner", wiki }: { role?: Role; wiki?: InboxWiki } = {}
): Promise<void> {
  snapshot = {
    ...postgresSnapshot(
      {
        agents: [],
        boardReplies: [],
        conversations: [],
        former: [],
        managesAgents: true,
        messages: [],
        pendingDms: [],
        people: [{ about: "", id: "me", name: "Alex", role }],
        you: "me",
      },
      {
        installation: "Team",
        methods: ["inbox", "wiki", ...WIKI_CHANGE_METHODS],
        name: "Alex",
        prefs: { language: "en" },
      }
    ),
    inbox: { ...empty, ...(wiki === undefined ? {} : { wiki }) },
  };
  await act(async () => {
    await store.start();
  });
  await settled(() => {
    store.navigate({ kind: "wiki" });
    root.render(page);
  });
}
const text = (): string => document.body.textContent ?? "";
const rows = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(".to-read__open"),
];
const listed = (): (string | null)[] =>
  [...document.querySelectorAll(".wiki-change__why")].map((b) => b.textContent);
const nothing = (): string => L("ui.pages.whenAnAgentNeedsYourApproval");
const others = (count: number): HTMLElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent === L("ui.wikiWaiting.others", { count })
  );

test("says which pages each changes and where it came from, and counts them among what waits", async () => {
  await open(<InboxPage />, { wiki: waiting });
  expect(text()).toContain(L("ui.wikiWaiting.title", { count: 3 }));
  expect(text()).not.toContain(nothing());
  expect(rows().map((r) => r.textContent)).toStrictEqual([
    `Holidays${L("ui.wikiWaiting.from", { source: "Payroll policy" })} · ${time(3)}`,
    `Travel, Meals${L("ui.wiki.pageChangedSince")} · ${time(2)}`,
    `${L("ui.wikiWaiting.pages", { more: 2, pages: "A, B, C" })}${time(1)}`,
  ]);
  expect(others(0)).toBeUndefined();
  expect(store.inboxCount(store.getState())).toBe(3);
});

test("opens each in the wiki, and the ones that aren't listed where all of them are", async () => {
  await open(<InboxPage />, { wiki: { ...waiting, total: 20 } });
  expect(store.inboxCount(store.getState())).toBe(20);
  await settled(() => {
    rows()[1]?.click();
  });
  expect(store.getState().view).toStrictEqual({
    change: "w2",
    kind: "wiki",
    tab: "pending",
  });
  await settled(() => {
    others(17)?.click();
  });
  expect(store.getState().view).toStrictEqual({ kind: "wiki", tab: "pending" });
});

test("lets go of one as someone decides it, and keeps the keyboard's place once the last one leaves", async () => {
  await open(<InboxPage />, { wiki: waiting });
  const [one] = waiting.newest;
  inbox.mockResolvedValueOnce({ ...empty, wiki: { newest: [one!], total: 1 } });
  await settled(() => {
    emit({ type: "inbox" });
  });
  expect(rows()).toHaveLength(1);
  rows()[0]?.focus();
  await settled(() => {
    emit({ type: "inbox" });
  });
  expect(rows()).toHaveLength(0);
  expect(text()).toContain(nothing());
  expect(store.inboxCount(store.getState())).toBe(0);
  expect(active).toBe(document.querySelector(".answer-place"));
});

test("keeps the keyboard's place when all that still wait fit in the list", async () => {
  await open(<InboxPage />, { wiki: { ...waiting, total: 4 } });
  others(1)?.focus();
  inbox.mockResolvedValueOnce({ ...empty, wiki: waiting });
  await settled(() => {
    emit({ type: "inbox" });
  });
  expect(others(1)).toBeUndefined();
  expect(rows()).toHaveLength(3);
  expect(active).toBe(document.querySelector(".answer-place"));
});

test("asks for them again only on the news that is for whoever decides, not at each change of a page", async () => {
  await open(<InboxPage />, { wiki: waiting });
  await settled(() => {
    emit({ type: "wiki" });
  });
  expect(inbox).not.toHaveBeenCalled();
  await settled(() => {
    emit({ type: "inbox" });
  });
  expect(inbox).toHaveBeenCalledOnce();
});

test("shows nothing where nothing waits", async () => {
  await open(<InboxPage />);
  expect(document.querySelector(".answer-place")).toBeNull();
  expect(text()).toContain(nothing());
});

const go = async (change?: string): Promise<void> => {
  await settled(() => {
    store.navigate({
      kind: "wiki",
      tab: "pending",
      ...(change === undefined ? {} : { change }),
    });
  });
};

test("the wiki opens on the one that was asked for, also when its list is already open", async () => {
  await open(<WikiView />);
  await go();
  expect(listed()).toStrictEqual(["w4", "w3", "w2"]);
  expect(seen).not.toHaveBeenCalled();
  await go("w2");
  expect(listed()).toStrictEqual(["w2", "w4", "w3"]);
  // Another one touched with the list further down is brought in sight.
  await go("w3");
  expect(listed()).toStrictEqual(["w3", "w4", "w2"]);
  expect(seen.mock.calls).toStrictEqual([["w2"], ["w3"]]);
  await settled(store.goBack);
  expect(listed()).toStrictEqual(["w2", "w4", "w3"]);
  await settled(store.goForward);
  expect(listed()).toStrictEqual(["w3", "w4", "w2"]);
});

test("the wiki opens on the ones that still wait once that one was decided, without an error", async () => {
  await open(<WikiView />);
  await go("gone");
  expect(listed()).toStrictEqual(["w4", "w3", "w2"]);
  expect(document.querySelector(".field__error")).toBeNull();
  expect(seen).not.toHaveBeenCalled();
});

test("the wiki finds one that arrives after its address was opened", async () => {
  await open(<WikiView />);
  await go("w5");
  proposals = [proposal("w5", "pending"), ...proposals];
  await settled(() => {
    emit({ type: "wiki" });
  });
  expect(listed()[0]).toBe("w5");
  expect(seen).toHaveBeenCalledOnce();
});

test("whoever doesn't decide is told so, and sees none of them", async () => {
  await open(<WikiView />, { role: "member" });
  await go("w2");
  expect(listed()).toStrictEqual([]);
  expect(text()).toContain(L("ui.wiki.onlyAnAdminDecidesTheCurators"));
});
