// The changes proposed to the wiki that wait for whoever decides them
// (docs/postgres-wiki-changes.md, "Who is told"): the few listed "For you", the
// wiki that opens on the one a notice or that list led to, and deciding there one
// that somebody else decided first. The real pages and store, with the server
// replaced at the RPC boundary.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { answerQuestion, questionNow } from "../src/renderer/src/confirm";
import { NoAnswer } from "../src/renderer/src/rpc-errors";
import { postgresSnapshot } from "../src/server/postgres-chat";
import { WIKI_CHANGE_METHODS } from "../src/server/postgres-wiki-changes";
import { WIKI_SOURCE_METHODS } from "../src/server/postgres-wiki-sources";
import { L } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import type {
  Inbox,
  InboxWiki,
  Role,
  WikiChange,
  WikiSource,
} from "../src/shared/types";
import { focusShows } from "./helpers/focus-shows";
import { Gate } from "./helpers/gate";

const noop = (): void => {};
const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
Object.assign(document, { hasFocus: () => true, oninput: null });
const isReloading = vi.fn<() => boolean>(() => false);
Object.assign(window, {
  tucano: { isReloading, onNavigate: noop, viewing: noop },
});
// linkedom has no focus of its own, and nothing to scroll.
let active: unknown = null;
const focusOn = (el: unknown): void => {
  active = el;
};
// As in a browser, what is off the page or `disabled` hasn't it any more.
Object.defineProperty(document, "activeElement", {
  get: () =>
    active instanceof window.HTMLElement &&
    (!active.isConnected || active.hasAttribute("disabled"))
      ? document.body
      : active,
});
const seen = vi.fn<(first: string | null | undefined) => void>();
Object.assign(window.HTMLElement.prototype, {
  focus(this: HTMLElement) {
    // As in a browser, nothing happens on what can't have it.
    if (this.matches("button, [tabindex]")) {
      focusOn(this);
    }
  },
  // What was brought in sight, by the first proposal in it.
  scrollIntoView(this: HTMLElement) {
    seen(this.querySelector(".wiki-change__why")?.textContent);
  },
});
focusShows(window);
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
// Decided on the server, with nothing told to this page yet.
const elsewhere = (id: string, state: WikiChange["state"]): void => {
  proposals = proposals.map((c) => (c.id === id ? { ...c, state } : c));
};
const onServer = (id: string): WikiChange | undefined =>
  proposals.find((c) => c.id === id);
// As the server does: it decides what still waits and tells everyone. Anything
// else stays as it is, and nobody hears.
const decide = (
  id: string,
  state: WikiChange["state"],
  waits: WikiChange["state"][]
): void => {
  const found = onServer(id);
  if (found && waits.includes(found.state)) {
    elsewhere(id, state);
    emit({ type: "wiki" });
  }
};
// The pages that changed since: what was proposed for them no longer fits.
let moved: string[] = [];
const approveShown = (ids: string[] = []): Result<"wikiApplyWaiting"> => {
  for (const id of ids) {
    elsewhere(id, moved.includes(id) ? "conflict" : "applied");
  }
  emit({ type: "wiki" });
  const left = ids.filter((id) => moved.includes(id)).length;
  return { applied: ids.length - left, left };
};
// The AI writes a proposal, in the place of another when one is made again.
const propose = (id: string, inPlaceOf?: string): void => {
  if (inPlaceOf !== undefined) {
    elsewhere(inPlaceOf, "refused");
  }
  proposals = [{ ...proposal(id, "pending"), at: 2 }, ...proposals];
  emit({ type: "wiki" });
};
const manual: WikiSource = {
  addedAt: 1,
  addedBy: "me",
  file: "sources/manual.md",
  id: "s1",
  kind: "note",
  origin: {},
  status: "done",
  title: "Manual",
};
const approveAll =
  vi.fn<(ids?: string[]) => Promise<Result<"wikiApplyWaiting">>>();
const redoOne = vi.fn<(id: string) => Promise<void>>();
const suggestOne = vi.fn<(id: string) => Promise<void>>();
const readLists = vi.fn<() => Promise<void>>();
const readOne = vi.fn<(id: string) => Promise<WikiChange | null>>();
const refuseOne = vi.fn<(id: string) => Promise<void>>();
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
  // One in conflict stays so: the page it was written for has moved on.
  wikiApplyChange: async ({ id }) => {
    decide(id, "applied", ["pending"]);
    return await Promise.resolve(onServer(id)!);
  },
  wikiApplyWaiting: async ({ ids }) => await approveAll(ids),
  wikiChange: async ({ id }) => await readOne(id),
  wikiChanges: async (asked) => {
    await readLists();
    return proposals
      .filter((c) => !asked?.state || c.state === asked.state)
      .toSorted((a, b) => b.at - a.at)
      .slice(0, 200);
  },
  wikiIngestAgain: async ({ id }) => {
    await suggestOne(id);
  },
  wikiRedoChange: async ({ id }) => {
    await redoOne(id);
    return 1;
  },
  wikiRefuseChange: async ({ id }) => {
    await refuseOne(id);
  },
  wikiSource: async () => await Promise.resolve({ ...manual, text: "Words" }),
  wikiUndoChange: async ({ id }) => {
    decide(id, "undone", ["applied"]);
    await Promise.resolve();
  },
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
const { Toasts } = await import("../src/renderer/src/components/Toast");
const { WikiView } = await import("../src/renderer/src/components/Wiki");
const { time } = await import("../src/renderer/src/components/ui");
const store = await import("../src/renderer/src/store");

let root: Root;
beforeEach(() => {
  active = null;
  seen.mockReset();
  moved = [];
  approveAll
    .mockReset()
    .mockImplementation(
      async (ids) => await Promise.resolve(approveShown(ids))
    );
  redoOne.mockReset().mockImplementation(async (id) => {
    propose(`${id} again`, id);
    await Promise.resolve();
  });
  suggestOne.mockReset().mockImplementation(async () => {
    propose("new");
    await Promise.resolve();
  });
  readLists.mockReset().mockResolvedValue();
  inbox.mockReset().mockResolvedValue(empty);
  readOne
    .mockReset()
    .mockImplementation(
      async (id) => await Promise.resolve(onServer(id) ?? null)
    );
  refuseOne.mockReset().mockImplementation(async (id) => {
    decide(id, "refused", ["conflict", "pending"]);
    await Promise.resolve();
  });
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
  for (const { id } of store.getState().toasts) {
    store.dismissToast(id);
  }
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
  {
    language = "en",
    role = "owner",
    wiki,
  }: { language?: string; role?: Role; wiki?: InboxWiki } = {}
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
        agents: { manage: true, service: "available" },
        installation: "Team",
        methods: [
          "inbox",
          "wiki",
          ...WIKI_CHANGE_METHODS,
          ...WIKI_SOURCE_METHODS,
        ],
        name: "Alex",
        prefs: { language },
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

// The wiki on what waits, with the short notes at the bottom of the window.
const openToDecide = async (language = "en"): Promise<void> => {
  await open(
    <>
      <WikiView />
      <Toasts />
    </>,
    { language }
  );
  await go();
};
// Those a screen reader says by itself.
const notes = (): (string | null)[] =>
  [
    ...document.querySelectorAll(
      '[role="status"] > .toast:not(.is-leaving) .toast__text'
    ),
  ].map((note) => note.textContent);
const card = (id: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>(".wiki-change")].find(
    (c) => c.querySelector(".wiki-change__why")?.textContent === id
  );
const answer = (id: string, words: string): HTMLElement =>
  [...card(id)!.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === words
  )!;
const press = async (id: string, words: string): Promise<void> => {
  await settled(() => {
    const button = answer(id, words);
    button.focus();
    button.click();
  });
};
// How it stands among the ones decided lately, once those are open.
const standsAs = async (id: string): Promise<string | null | undefined> => {
  await settled(() => {
    document.querySelector<HTMLElement>(".wk-more")?.click();
  });
  return card(id)?.querySelector(".wiki-change__state")?.textContent;
};

test.each([
  ["en", "applied", "That change was already decided: it was approved."],
  ["pt", "applied", "Essa mudança já foi decidida: ela foi aprovada."],
  ["tr", "applied", "Bu değişiklik zaten karara bağlandı: onaylandı."],
  ["en", "undone", "That change was already decided: it was undone."],
] as const)(
  "in %s, rejecting one that is already %s says so, and shows it as it stands",
  async (language, state, words) => {
    await openToDecide(language);
    elsewhere("w4", state);
    await press("w4", L("ui.wiki.reject"));
    expect(notes()).toStrictEqual([words]);
    expect(listed()).toStrictEqual(["w3", "w2"]);
    await expect(standsAs("w4")).resolves.toBe(L(`ui.wiki.${state}`));
  }
);

test.each([
  ["en", "That change was already decided: it was rejected."],
  ["pt", "Essa mudança já foi decidida: ela foi recusada."],
  ["tr", "Bu değişiklik zaten karara bağlandı: reddedildi."],
] as const)(
  "in %s, approving one that is already rejected says so, and shows it as it stands",
  async (language, words) => {
    await openToDecide(language);
    elsewhere("w4", "refused");
    await press("w4", L("ui.wiki.approve"));
    expect(notes()).toStrictEqual([words]);
    expect(listed()).toStrictEqual(["w3", "w2"]);
    await expect(standsAs("w4")).resolves.toBe(L("ui.wiki.rejected"));
  }
);

test("a decision that holds says nothing more, whoever made it", async () => {
  await openToDecide();
  await press("w4", L("ui.wiki.approve"));
  await press("w2", L("ui.wiki.reject"));
  expect(listed()).toStrictEqual(["w3"]);
  elsewhere("w3", "refused");
  await press("w3", L("ui.wiki.reject"));
  expect(listed()).toStrictEqual([]);
  expect(notes()).toStrictEqual([]);
  expect(document.querySelector(".field__error")).toBeNull();
});

test("one that no longer fits its page says that, and not that it was decided", async () => {
  await openToDecide();
  elsewhere("w4", "conflict");
  await press("w4", L("ui.wiki.approve"));
  expect(notes()).toStrictEqual([]);
  expect(card("w4")?.querySelector(".wiki-change__state")?.textContent).toBe(
    L("ui.wiki.pageChangedSince")
  );
});

test("one that is gone was decided, with no word on how", async () => {
  await openToDecide();
  proposals = proposals.filter((c) => c.id !== "w4");
  await press("w4", L("ui.wiki.reject"));
  expect(notes()).toStrictEqual(["That change was already decided."]);
  expect(listed()).toStrictEqual(["w3", "w2"]);
});

test("with no answer on how it stands, it says that alone, also once the card is gone", async () => {
  await openToDecide();
  elsewhere("w4", "applied");
  let lose: (why: Error) => void = noop;
  readOne.mockReturnValueOnce(
    new Promise((_resolve, reject) => {
      lose = reject;
    })
  );
  await press("w4", L("ui.wiki.reject"));
  // The news of the other's decision comes first, and takes the card.
  await settled(() => {
    emit({ type: "wiki" });
  });
  expect(card("w4")).toBeUndefined();
  await settled(() => {
    lose(new NoAnswer("Not confirmed"));
  });
  expect(notes()).toStrictEqual(["Not confirmed"]);
  expect(listed()).toStrictEqual(["w3", "w2"]);
});

test("one that waited behind many newer ones shows among those decided lately", async () => {
  await openToDecide();
  const newer = Array.from({ length: 12 }, (_, n) => ({
    ...proposal(`n${n}`, "applied"),
    at: 5,
    decidedAt: 6,
  }));
  proposals = [
    ...newer,
    ...proposals.map((c) =>
      c.id === "w4" ? { ...c, decidedAt: 7, state: "applied" as const } : c
    ),
  ];
  await settled(() => {
    emit({ type: "wiki" });
  });
  await expect(standsAs("w4")).resolves.toBe(L("ui.wiki.applied"));
});

test("shows an old decision beyond the list limit and verifies it again on refresh", async () => {
  const newer = Array.from({ length: 200 }, (_, n) => ({
    ...proposal(`n${n}`, "applied"),
    at: 5,
    decidedAt: 6,
  }));
  proposals = [...newer, ...proposals];
  await openToDecide();
  proposals = proposals.map((c) =>
    c.id === "w4" ? { ...c, decidedAt: 4, state: "applied" as const } : c
  );
  await press("w4", L("ui.wiki.reject"));
  expect(notes()).toStrictEqual([
    "That change was already decided: it was approved.",
  ]);
  await expect(standsAs("w4")).resolves.toBe(L("ui.wiki.applied"));

  readOne.mockRejectedValueOnce(new NoAnswer("Not confirmed"));
  await settled(() => {
    emit({ type: "wiki" });
  });
  expect(card("w4")?.querySelector(".wiki-change__state")?.textContent).toBe(
    L("ui.wiki.applied")
  );
  expect(document.querySelector(".wk-pane .field__error")?.textContent).toBe(
    "Not confirmed"
  );

  await settled(someoneJoins);
  expect(card("w4")?.querySelector(".wiki-change__state")?.textContent).toBe(
    L("ui.wiki.applied")
  );
  elsewhere("w4", "undone");
  await settled(() => {
    emit({ type: "wiki" });
  });
  expect(card("w4")?.querySelector(".wiki-change__state")?.textContent).toBe(
    L("ui.wiki.undone")
  );

  readOne.mockClear();
  await settled(() => {
    changeRole("member");
    changeRole("admin");
  });
  await expect(standsAs("w4")).resolves.toBeUndefined();
  expect(readOne).not.toHaveBeenCalled();
});

const changeRole = (role: Role): void => {
  emit({
    people: [{ about: "", id: "me", name: "Alex", role }],
    type: "people",
  });
};

const someoneJoins = (): void => {
  emit({
    people: [
      ...store.getState().people,
      { about: "", id: "new", name: "Jamie", role: "member" },
    ],
    type: "people",
  });
};

test("finishes reading a decision when the roster changes without changing the viewer's role", async () => {
  await openToDecide();
  elsewhere("w4", "applied");
  const read = new Gate();
  readOne.mockImplementationOnce(async (id) => {
    await read.passed();
    return onServer(id) ?? null;
  });
  await press("w4", L("ui.wiki.reject"));
  await settled(() => {
    someoneJoins();
    read.open();
  });
  expect(notes()).toStrictEqual([
    "That change was already decided: it was approved.",
  ]);
});

test("does not read back a refusal answered after the right to decide was lost", async () => {
  await openToDecide();
  elsewhere("w4", "applied");
  const answered = new Gate();
  refuseOne.mockImplementationOnce(async () => {
    await answered.passed();
  });
  await press("w4", L("ui.wiki.reject"));
  const before = store.getState().wikiRev;
  await settled(() => {
    changeRole("member");
  });
  await settled(() => {
    answered.open();
  });
  expect(readOne).not.toHaveBeenCalled();
  expect(notes()).toStrictEqual([]);
  expect(store.getState().wikiRev).toBe(before);
});

test("ignores a decision read from before a demotion even when access returns at once", async () => {
  await openToDecide();
  elsewhere("w4", "applied");
  const read = new Gate();
  readOne.mockImplementationOnce(async (id) => {
    await read.passed();
    return onServer(id) ?? null;
  });
  await press("w4", L("ui.wiki.reject"));
  expect(readOne).toHaveBeenCalledExactlyOnceWith("w4");
  const before = store.getState().wikiRev;
  await settled(() => {
    changeRole("member");
    changeRole("admin");
    read.open();
  });
  expect(notes()).toStrictEqual([]);
  expect(store.getState().wikiRev).toBe(before);
});

test("the keyboard goes on from the next one, and from the word that nothing waits after the last", async () => {
  await openToDecide();
  elsewhere("w4", "applied");
  await press("w4", L("ui.wiki.reject"));
  expect(active).toBe(card("w3"));
  await press("w2", L("ui.wiki.reject"));
  expect(active).toBe(card("w3"));
  await press("w3", L("ui.wiki.approve"));
  expect(active).toBe(document.querySelector(".wk-calm"));
});

test.each([
  { ids: ["w4", "w3", "w2"], left: ["w3", "w4", "w2"], where: "among others" },
  { ids: ["w4"], left: ["w4"], where: "alone" },
])(
  "one that no longer fits its page keeps the keyboard on its card $where, which says so",
  async ({ ids, left }) => {
    proposals = proposals.filter((c) => ids.includes(c.id));
    await openToDecide();
    elsewhere("w4", "conflict");
    await press("w4", L("ui.wiki.approve"));
    expect(listed()).toStrictEqual(left);
    expect(active).toBe(card("w4"));
    expect(card("w4")?.getAttribute("role")).toBe("group");
    expect(card("w4")?.getAttribute("aria-label")).toBe(
      `${L("ui.wiki.pageChangedSince")}, w4, Page w4`
    );
  }
);

test("one whose page changes under the keyboard keeps it, and nowhere else", async () => {
  await openToDecide();
  answer("w4", L("ui.wiki.approve")).focus();
  await settled(() => {
    elsewhere("w4", "conflict");
    emit({ type: "wiki" });
  });
  expect(active).toBe(card("w4"));
  const reject = answer("w3", L("ui.wiki.reject"));
  reject.focus();
  await settled(() => {
    elsewhere("w3", "conflict");
    emit({ type: "wiki" });
  });
  expect(active).toBe(reject);
});

test("whoever went on elsewhere before the answer stays there", async () => {
  await openToDecide();
  const answered = new Gate();
  const apply = answers.wikiApplyChange!;
  answers.wikiApplyChange = async (params) => {
    await answered.passed();
    return await apply(params);
  };
  elsewhere("w4", "conflict");
  await press("w4", L("ui.wiki.approve"));
  const other = answer("w3", L("ui.wiki.approve"));
  other.focus();
  await settled(() => {
    answered.open();
  });
  answers.wikiApplyChange = apply;
  expect(card("w4")?.querySelector(".wiki-change__state")?.textContent).toBe(
    L("ui.wiki.pageChangedSince")
  );
  expect(active).toBe(other);
});

test("one undone among those decided lately keeps the keyboard on its card", async () => {
  await openToDecide();
  await press("w4", L("ui.wiki.approve"));
  await standsAs("w4");
  await press("w4", L("ui.wiki.undo"));
  expect(card("w4")?.querySelector(".wiki-change__state")?.textContent).toBe(
    L("ui.wiki.undone")
  );
  expect(active).toBe(card("w4"));
});

// A button by what it says, wherever it is on the page.
const named = (words: string): HTMLElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === words
  );
const approvesAll = (): HTMLElement | undefined =>
  named(L("ui.wiki.approveAllListcount", { listCount: 2 }));
const pressOn = async (button: HTMLElement | undefined): Promise<void> => {
  await settled(() => {
    button?.focus();
    button?.click();
  });
};
const isWorking = (button: HTMLElement | undefined): boolean =>
  button?.getAttribute("aria-disabled") === "true";
// Whether an Enter still held down presses it again.
const isPressedAgain = (button: HTMLElement | undefined): boolean =>
  button!.dispatchEvent(
    Object.assign(
      new window.Event("keydown", { bubbles: true, cancelable: true }),
      { key: "Enter", repeat: true }
    )
  );
const answerAs = async (sure: boolean): Promise<void> => {
  await settled(() => {
    answerQuestion(questionNow()!, sure);
  });
};
// What has the keyboard: a proposal by its name, or what else it is.
const has = (): string | null | undefined => {
  const here = document.activeElement;
  return (
    here?.querySelector(":scope > header > .wiki-change__why")?.textContent ??
    here?.className
  );
};
// On the page, and not in what is decided there.
const somewhereElse = (): HTMLElement =>
  document.querySelector<HTMLElement>(".wk-foot .text-btn")!;

// What approving all of w4 and w3 leaves, by the pages that changed since.
const outcomes = [
  { changed: [], ids: ["w4", "w3", "w2"], left: ["w2"], next: "w2" },
  { changed: ["w3"], ids: ["w4", "w3"], left: ["w3"], next: "w3" },
  { changed: [], ids: ["w4", "w3"], left: [], next: "wk-calm" },
];

test.each(outcomes)(
  "approving all holds the keyboard until the new list comes, asks once, and goes on from $next",
  async ({ changed, ids, left, next }) => {
    proposals = proposals.filter((c) => ids.includes(c.id));
    moved = changed;
    await openToDecide();
    const [answered, read] = [new Gate(), new Gate()];
    approveAll.mockImplementationOnce(async (shown) => {
      await answered.passed();
      return approveShown(shown);
    });
    const all = approvesAll();
    await pressOn(all);
    expect(document.activeElement).toBe(all);
    expect(isWorking(all)).toBeTruthy();
    await pressOn(all);
    readLists.mockImplementation(async () => {
      await read.passed();
    });
    await settled(() => {
      answered.open();
    });
    // Those were answered already: asked again, they would be refused.
    expect(document.activeElement).toBe(all);
    await pressOn(all);
    expect(approveAll).toHaveBeenCalledExactlyOnceWith(["w4", "w3"]);
    await settled(() => {
      read.open();
    });
    expect(approvesAll()).toBeUndefined();
    expect(listed()).toStrictEqual(left);
    expect(has()).toBe(next);
  }
);

test.each(outcomes)(
  "approving all goes on from $next also when the new list comes before the answer",
  async ({ changed, ids, left, next }) => {
    proposals = proposals.filter((c) => ids.includes(c.id));
    moved = changed;
    await openToDecide();
    const answered = new Gate();
    approveAll.mockImplementationOnce(async (shown) => {
      const said = approveShown(shown);
      await answered.passed();
      return said;
    });
    await pressOn(approvesAll());
    expect(listed()).toStrictEqual(left);
    expect(has()).toBe(next);
    await settled(() => {
      answered.open();
    });
    expect(listed()).toStrictEqual(left);
    expect(has()).toBe(next);
  }
);

test("approving all, refused, says why and can be asked again from there", async () => {
  await openToDecide();
  approveAll.mockRejectedValueOnce(new Error("The list changed"));
  const all = approvesAll();
  await pressOn(all);
  expect(document.activeElement).toBe(all);
  expect(isWorking(all)).toBeFalsy();
  expect(isPressedAgain(all)).toBeFalsy();
  expect(text()).toContain("The list changed");
  await pressOn(all);
  expect(approveAll).toHaveBeenCalledTimes(2);
  expect(listed()).toStrictEqual(["w2"]);
});

test("approving all with more behind them goes on from the first card, and not from the button for the rest", async () => {
  await openToDecide();
  approveAll.mockImplementationOnce(async (ids) => {
    proposals = [
      ...proposals,
      { ...proposal("w1", "pending"), at: 0 },
      { ...proposal("w0", "pending"), at: 0 },
    ];
    return await Promise.resolve(approveShown(ids));
  });
  await pressOn(approvesAll());
  expect(listed()).toStrictEqual(["w1", "w0", "w2"]);
  expect(has()).toBe("w1");
  const rest = approvesAll();
  expect(isWorking(rest)).toBeFalsy();
  await pressOn(rest);
  expect(approveAll).toHaveBeenLastCalledWith(["w1", "w0"]);
  expect(listed()).toStrictEqual(["w2"]);
  expect(has()).toBe("w2");
});

test("approving all with the new list unread says so, and the button reads it, asking nothing again", async () => {
  await openToDecide();
  readLists.mockRejectedValue(new NoAnswer("Not read"));
  const all = approvesAll();
  await pressOn(all);
  expect(text()).toContain("Not read");
  expect(document.activeElement).toBe(all);
  expect(isWorking(all)).toBeFalsy();
  readLists.mockResolvedValue();
  await pressOn(all);
  expect(approveAll).toHaveBeenCalledOnce();
  expect(listed()).toStrictEqual(["w2"]);
  expect(has()).toBe("w2");
});

test("approving all asks once also when the list is read again on the way", async () => {
  await openToDecide();
  const [answered, read] = [new Gate(), new Gate()];
  approveAll.mockImplementationOnce(async (ids) => {
    await answered.passed();
    return approveShown(ids);
  });
  const all = approvesAll();
  await pressOn(all);
  // Somebody saves another page: the same proposals come, in a list of their own.
  await settled(() => {
    emit({ type: "wiki" });
  });
  readLists.mockImplementation(async () => {
    await read.passed();
  });
  await settled(() => {
    answered.open();
  });
  expect(document.activeElement).toBe(all);
  await pressOn(all);
  expect(approveAll).toHaveBeenCalledOnce();
  await settled(() => {
    read.open();
  });
  expect(has()).toBe("w2");
});

test("whoever went on elsewhere while all are approved stays there", async () => {
  await openToDecide();
  const answered = new Gate();
  approveAll.mockImplementationOnce(async (ids) => {
    await answered.passed();
    return approveShown(ids);
  });
  await pressOn(approvesAll());
  const other = somewhereElse();
  other.focus();
  await settled(() => {
    answered.open();
  });
  expect(listed()).toStrictEqual(["w2"]);
  expect(document.activeElement).toBe(other);
});

// What asks before it sends a source to the AI: a change made again, on its card, and
// a page suggested, on the source's own screen.
const redoes = (): HTMLElement | undefined =>
  named(L("ui.wiki.regenerateChange"));
const suggests = (): HTMLElement | undefined => named(L("ui.wiki.suggestPage"));
const goToSource = async (): Promise<void> => {
  await openToDecide();
  await settled(() => {
    store.navigate({ kind: "wiki", source: manual.file });
  });
};
const goToRedo = async (): Promise<void> => {
  const { file, id, title } = manual;
  proposals = [
    ...proposals.filter((c) => c.state === "pending"),
    { ...proposal("w2", "conflict"), source: { file, id, title } },
  ];
  await openToDecide();
};
const both = [
  {
    ask: redoOne,
    button: redoes,
    reach: goToRedo,
    what: "a change made again",
  },
  { ask: suggestOne, button: suggests, reach: goToSource, what: "a page" },
];

test.each(both)(
  "$what: it holds the keyboard for whoever gives up, while it works, and when it is refused",
  async ({ ask, button, reach }) => {
    await reach();
    const one = button();
    await pressOn(one);
    expect(document.activeElement).toBe(one);
    await answerAs(false);
    expect(document.activeElement).toBe(one);
    expect(isWorking(one)).toBeFalsy();
    expect(isPressedAgain(one)).toBeFalsy();
    expect(ask).not.toHaveBeenCalled();

    const answered = new Gate();
    ask.mockImplementationOnce(async () => {
      await answered.passed();
      throw new Error("The AI is busy");
    });
    await pressOn(one);
    await answerAs(true);
    expect(named(L("ui.wiki.sendingSource"))).toBe(one);
    expect(document.activeElement).toBe(one);
    expect(isWorking(one)).toBeTruthy();
    await pressOn(one);
    expect(questionNow()).toBeNull();
    expect(ask).toHaveBeenCalledOnce();
    await settled(() => {
      answered.open();
    });
    expect(text()).toContain("The AI is busy");
    expect(button()).toBe(one);
    expect(document.activeElement).toBe(one);
    expect(isWorking(one)).toBeFalsy();
  }
);

test.each(both)(
  "$what: whoever went on elsewhere before the answer stays there",
  async ({ ask, button, reach }) => {
    await reach();
    const answered = new Gate();
    const asUsual = ask.getMockImplementation()!;
    ask.mockImplementationOnce(async (id) => {
      await answered.passed();
      await asUsual(id);
    });
    await pressOn(button());
    await answerAs(true);
    const other = somewhereElse();
    other.focus();
    await settled(() => {
      answered.open();
    });
    expect(listed()[0]).toBe(proposals[0]?.id);
    expect(proposals[0]?.state).toBe("pending");
    expect(document.activeElement).toBe(other);
  }
);

test.each([
  { among: "alone", kept: [], left: ["w2 again"], next: "w2 again" },
  {
    among: "among others",
    kept: ["w4", "w3"],
    left: ["w2 again", "w4", "w3"],
    next: "w3",
  },
])(
  "a change made again, $among, hands the keyboard to a card as it takes the place of the old one",
  async ({ kept, left, next }) => {
    proposals = proposals.filter((c) => kept.includes(c.id));
    await goToRedo();
    await pressOn(redoes());
    await answerAs(true);
    expect(listed()).toStrictEqual(left);
    expect(has()).toBe(next);
  }
);

test.each([
  { first: "the answer", kept: ["w4"], next: "w4", last: "w4" },
  { first: "the answer", kept: [], next: "wk-calm", last: "new" },
  { first: "the new list", kept: ["w4"], next: "new", last: "new" },
  { first: "the new list", kept: [], next: "new", last: "new" },
])(
  "a page suggested, with $first first and $kept waiting, takes the keyboard to the ones that wait",
  async ({ first, kept, last, next }) => {
    proposals = proposals.filter((c) => kept.includes(c.id));
    await goToSource();
    const [answered, read] = [new Gate(), new Gate()];
    suggestOne.mockImplementationOnce(async () => {
      propose("new");
      await answered.passed();
    });
    if (first === "the answer") {
      readLists.mockImplementation(async () => {
        await read.passed();
      });
    }
    await pressOn(suggests());
    await answerAs(true);
    await settled(() => {
      answered.open();
    });
    expect(store.getState().view).toStrictEqual({
      kind: "wiki",
      tab: "pending",
    });
    expect(has()).toBe(next);
    await settled(() => {
      read.open();
    });
    expect(listed()).toStrictEqual(["new", ...kept]);
    expect(has()).toBe(last);
  }
);

test("a page suggested with the list unread takes the keyboard to why, and then to the list", async () => {
  readLists.mockRejectedValue(new NoAnswer("Not read"));
  await goToSource();
  await pressOn(suggests());
  await answerAs(true);
  expect(document.activeElement?.textContent).toBe("Not read");
  readLists.mockResolvedValue();
  await settled(() => {
    emit({ type: "wiki" });
  });
  expect(has()).toBe("new");
});

test.each(["tucano:reloading", "tucano:signed-out"])(
  "discards an outstanding wiki decision as soon as %s begins",
  async (event) => {
    await openToDecide();
    const reply = new Gate();
    refuseOne.mockImplementationOnce(async () => {
      await reply.passed();
    });
    await press("w4", L("ui.wiki.reject"));
    expect(refuseOne).toHaveBeenCalledExactlyOnceWith("w4");
    const before = store.getState().wikiRev;
    await settled(() => {
      window.dispatchEvent(new window.Event(event));
      reply.open();
    });
    expect(readOne).not.toHaveBeenCalled();
    expect(notes()).toStrictEqual([]);
    expect(store.getState().wikiRev).toBe(before);
    expect(card("w4")).toBeUndefined();
  }
);

test("a reload before startup keeps the first snapshot from showing proposals", async () => {
  isReloading.mockReturnValueOnce(true);
  await openToDecide();
  expect(readLists).not.toHaveBeenCalled();
  expect(listed()).toStrictEqual([]);
});

test.each(["tucano:reloading", "tucano:signed-out"])(
  "the first snapshot cannot reopen proposals after %s",
  async (event) => {
    const pending = vi
      .spyOn(answers, "snapshot")
      .mockImplementationOnce(async () => {
        window.dispatchEvent(new window.Event(event));
        return await Promise.resolve(snapshot);
      });
    try {
      await openToDecide();
      expect(readLists).not.toHaveBeenCalled();
      expect(listed()).toStrictEqual([]);
    } finally {
      pending.mockRestore();
    }
  }
);
