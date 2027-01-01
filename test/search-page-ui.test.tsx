// The search's page of results: what "Go to" hands over to it, what it asks for, what it says while it looks, when it
// fails and when nothing matches, and the way to a result and back. The page, the window of "Go to" and the store are
// the real ones; only the server is simulated.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deferred } from "../src/runner/browser/deferred";
import type { Deferred } from "../src/runner/browser/deferred";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent, Method } from "../src/shared/rpc";
import type {
  SearchRequest,
  SearchResults,
} from "../src/shared/search-results";
import type { Conversation, MessageHit, Person } from "../src/shared/types";
import { focusShows } from "./helpers/focus-shows";
import { keyboardOf } from "./helpers/keyboard";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
const address = {
  hash: "",
  pathname: "/",
  search: "",
};
Object.assign(globalThis, {
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  history: {
    replaceState: (_state: unknown, _title: string, url: string) => {
      address.hash = url.includes("#") ? url.slice(url.indexOf("#")) : "";
    },
    state: null,
  },
  location: address,
  matchMedia: () => ({
    addEventListener: vi.fn<() => void>(),
    matches: false,
    removeEventListener: vi.fn<() => void>(),
  }),
  window,
});
Object.assign(window, {
  // React looks at it as a key goes up or down in a field.
  getSelection: () => ({
    anchorNode: null,
    anchorOffset: 0,
    focusNode: null,
    focusOffset: 0,
  }),
  tucano: { onNavigate: vi.fn<() => void>(), viewing: vi.fn<() => void>() },
});
Object.assign(window.HTMLElement.prototype, {
  scrollIntoView: vi.fn<() => void>(),
});
Object.assign(document, { hasFocus: () => true, oninput: null });
const { active, focus, press } = keyboardOf({ document, window });
focusShows({
  document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
});

const ANA: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
const room = (id: string, name: string): Conversation => ({
  createdBy: "ana",
  id,
  kind: "channel",
  members: [],
  name,
});
const SALES = room("c1", "sales");
const BOARD = room("c2", "board");
const SEARCHES: Method[] = ["wikiSearch", "docSearch", "searchMessages"];
const METHODS: Method[] = [
  ...SEARCHES,
  "docs",
  "inbox",
  "searchResults",
  "wiki",
];
const opening = (methods: Method[]): unknown => ({
  agents: [],
  approvals: [],
  artifacts: [],
  browsers: [],
  computers: [],
  connectors: [],
  conversations: [SALES, BOARD],
  inbox: { approvals: [], questions: [] },
  memories: [],
  messages: [],
  people: [ANA],
  postgres: { agents: { manage: true, service: "available" }, methods },
  routines: [],
  settings: { language: "en", theme: "system", workspaceName: "Ana" },
  skills: [],
  you: "ana",
});
let served: Method[] = [];

const hit = (n: number, more: Partial<MessageHit> = {}): MessageHit => ({
  at: 1_700_000_000_000 - n,
  author: "Ana",
  conversationId: "c1",
  messageId: `m${n}`,
  snippet: `budget ${n}`,
  where: "#sales",
  ...more,
});
const found = (
  hits: MessageHit[],
  rest: { next?: string; searchedTo?: number } = {}
): SearchResults => ({ hits, kind: "messages", ...rest });

const answer = vi.fn<(asked: SearchRequest) => Promise<SearchResults>>();
const calls = vi.fn<(method: string, params: unknown) => void>();
let emit: (event: CoreEvent) => void = vi.fn<() => void>();
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: vi.fn<(method: string, params?: unknown) => Promise<never>>(
    async (method, params) => {
      calls(method, params);
      const given =
        method === "searchResults"
          ? // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what the page asks this method for
            await answer(params as SearchRequest)
          : new Map([["snapshot", opening(served)]]).get(method);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each other list the page reads is empty
      return (given ?? []) as never;
    }
  ),
  connect: vi.fn<(apply: typeof emit) => Promise<void>>(async (apply) => {
    emit = apply;
    await Promise.resolve();
  }),
  disconnect: vi.fn<() => void>(),
}));

const { createRoot } = await import("react-dom/client");
const { Dialogs } = await import("../src/renderer/src/components/Dialogs");
const { BackToResults } =
  await import("../src/renderer/src/components/BackToResults");
const { SearchPage } =
  await import("../src/renderer/src/components/SearchPage");
const { forgetFound } = await import("../src/renderer/src/search-results");
const { closeWithAccess } = await import("../src/renderer/src/signed-out");
const {
  changeSearch,
  getState,
  goBack,
  navigate,
  openDialog,
  start,
  useStore,
} = await import("../src/renderer/src/store");

setLang("en");
const SEARCHING = L("ui.dialogs.searching");
const AGAIN = L("ui.dialogs.tryAgain");
const MORE = L("ui.searchPage.more");

const Screen = (): ReactNode => {
  const view = useStore((s) => s.view);
  return (
    <>
      <BackToResults />
      {view?.kind === "search" && <SearchPage view={view} />}
      <Dialogs />
    </>
  );
};

const page = (): Element => document.querySelector(".search-page")!;
const said = (): string => page().querySelector('[role="status"]')!.textContent;
const alarm = (): string =>
  page().querySelector('[role="alert"]')?.textContent ?? "";
const rows = (): string[] =>
  [...page().querySelectorAll(".search-page__words")].map(
    (one) => one.textContent
  );
const results = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(".search-page__hit"),
];
const named = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (one) => one.textContent.trim() === name
  );
const scroller = (): Element => document.querySelector(".page__scroll")!;
const asked = (): SearchRequest[] => answer.mock.calls.map(([one]) => one);

const write = async (input: Element, text: string): Promise<void> => {
  await act(async () => {
    // linkedom knows no type of field but text, and React hears only that one.
    const type = input.getAttribute("type");
    input.setAttribute("type", "text");
    // Past what React keeps of the field, or it hears no change.
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!.call(input, text);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    if (type !== null) {
      input.setAttribute("type", type);
    }
  });
};
const wait = async (ms = 1000): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
const click = async (on: Element | undefined): Promise<void> => {
  await focus(on);
  await act(async () => {
    on!.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
};
const tell = async (event: CoreEvent): Promise<void> => {
  await act(async () => {
    emit(event);
  });
};
const goTo = async (conversationId?: string): Promise<void> => {
  await act(async () => {
    openDialog({
      kind: "search",
      ...(conversationId === undefined ? {} : { conversationId }),
    });
  });
};
const box = (): Element => document.querySelector(".search input")!;
const changed = (id: string, text: string, deletedAt?: number): CoreEvent => ({
  message: {
    at: 1,
    author: { id: "ana", kind: "person" },
    conversationId: "c1",
    id,
    text,
    ...(deletedAt === undefined ? {} : { deletedAt }),
  },
  type: "message_changed",
});
// The answers come when the test says so.
const late = (): Deferred<SearchResults>[] => {
  const answers: Deferred<SearchResults>[] = [];
  answer.mockImplementation(async () => {
    const one = deferred<SearchResults>();
    answers.push(one);
    return await one.promise;
  });
  return answers;
};

let root: Root;
const open = async (methods = METHODS): Promise<void> => {
  served = methods;
  await start();
  // Away from the page of the test before.
  navigate({ id: "c1", kind: "conversation" });
  await act(async () => {
    root.render(<Screen />);
  });
};
type Searched = Omit<
  Extract<ReturnType<typeof getState>["view"], { kind: "search" }>,
  "kind"
>;
const search = async (view: Searched): Promise<void> => {
  await act(async () => {
    navigate({ kind: "search", ...view });
  });
  await wait(0);
};
beforeEach(async () => {
  vi.useFakeTimers();
  answer.mockReset().mockResolvedValue(found([]));
  calls.mockClear();
  forgetFound();
  root = createRoot(document.querySelector("#root")!);
  await open();
});
afterEach(async () => {
  await act(async () => {
    openDialog(null);
    root.unmount();
  });
  vi.useRealTimers();
});

describe("from Go to", () => {
  const ALL = L("ui.searchPage.all", { q: "budget" });

  it("opens with the words that were written there, from the last line of the list", async () => {
    await goTo();
    await write(box(), " budget ");
    await wait();
    const options = [...document.querySelectorAll('[role="option"]')];
    expect(options.at(-1)?.textContent).toBe(ALL);
    // The line isn't a result: nothing else matches, and the list still says so.
    expect(document.querySelector('[role="listbox"]')!.textContent).toContain(
      L("ui.dialogs.nothingMatching")
    );
    await press("Enter");
    await wait(0);
    expect(getState().view).toStrictEqual({ kind: "search", q: "budget" });
    expect(asked()).toStrictEqual([{ kind: "messages", q: "budget" }]);
    expect(active()).toBe(page().querySelector("input"));
  });

  it("is offered only once the answers are in, for nobody to open it for a result", async () => {
    await goTo();
    await write(box(), "budget");
    expect(named(ALL)).toBeUndefined();
    await press("Enter");
    expect(getState().view).toMatchObject({ kind: "conversation" });
    await wait();
    expect(named(ALL)).toBeDefined();
  });

  it("keeps the page as it is when it is asked for the search it has", async () => {
    answer.mockResolvedValue(found([hit(1), hit(2)]));
    await search({ q: "budget" });
    await goTo();
    await write(box(), "budget");
    await wait();
    await click(named(ALL));
    await wait();
    expect(rows()).toStrictEqual(["budget 1", "budget 2"]);
    expect(said()).toBe(L("ui.searchPage.many", { n: 2 }));
  });

  it("takes along the conversation that was being searched", async () => {
    await goTo("c1");
    await write(box(), "budget");
    await wait();
    await click(named(ALL));
    await wait(0);
    expect(getState().view).toStrictEqual({
      conversation: "c1",
      kind: "search",
      q: "budget",
    });
    expect(asked()).toStrictEqual([
      { conversationId: "c1", kind: "messages", q: "budget" },
    ]);
    expect(page().textContent).toContain("#sales");
  });

  it("asks the server for what it always did", async () => {
    await goTo();
    await write(box(), "budget");
    await wait();
    expect(
      calls.mock.calls.filter(([method]) => method.includes("earch"))
    ).toStrictEqual(SEARCHES.map((method) => [method, { q: "budget" }]));
  });

  it("isn't offered for one letter, nor by a server that doesn't have the page", async () => {
    await goTo();
    await write(box(), "b");
    await wait();
    expect(named(L("ui.searchPage.all", { q: "b" }))).toBeUndefined();
    await act(async () => {
      openDialog(null);
    });
    await open(SEARCHES);
    await goTo();
    await write(box(), "budget");
    await wait();
    expect(named(ALL)).toBeUndefined();
  });
});

describe("what it asks for", () => {
  it("is the words once someone stops writing, and only their answer shows", async () => {
    const answers = late();
    await search({ q: "bud" });
    const field = page().querySelector("input")!;
    await write(field, "budg");
    await wait(100);
    await write(field, "budget");
    await wait(299);
    expect(asked().map(({ q }) => q)).toStrictEqual(["bud"]);
    await wait(1);
    await wait(1);
    expect(asked().map(({ q }) => q)).toStrictEqual(["bud", "budget"]);
    expect(said()).toBe(SEARCHING);
    await act(async () => {
      answers[1]!.resolve(found([hit(2)]));
    });
    await act(async () => {
      answers[0]!.resolve(found([hit(1, { snippet: "the buddy list" })]));
    });
    expect(rows()).toStrictEqual(["budget 2"]);
    expect(said()).toBe(L("ui.searchPage.one"));
  });

  it("is the days by this device's clock, the last one whole", async () => {
    await search({
      author: "person:ana",
      conversation: "c2",
      from: "2026-03-01",
      q: "budget",
      to: "2026-03-31",
    });
    expect(asked()).toStrictEqual([
      {
        author: "person:ana",
        before: new Date(2026, 3, 1).getTime(),
        conversationId: "c2",
        from: new Date(2026, 2, 1).getTime(),
        kind: "messages",
        q: "budget",
      },
    ]);
    expect(page().textContent).toContain(
      new Intl.DateTimeFormat().resolvedOptions().timeZone
    );
  });

  it("is a day once it is whole, and not each digit of its year", async () => {
    await search({ q: "budget" });
    const [from] = page().querySelectorAll('input[type="date"]');
    await write(from!, "0002-03-01");
    await wait(500);
    await write(from!, "2026-03-01");
    await wait();
    expect(asked().slice(1)).toStrictEqual([
      {
        from: new Date(2026, 2, 1).getTime(),
        kind: "messages",
        q: "budget",
      },
    ]);
  });

  it("leaves out of the wiki and of Documents the filters that are only for messages, and says so", async () => {
    await search({ author: "person:ana", conversation: "c1", q: "budget" });
    await click(named(L("ui.searchPage.wiki")));
    await wait(0);
    expect(asked().at(-1)).toStrictEqual({ kind: "wiki", q: "budget" });
    expect(page().textContent).toContain(
      "Author and conversation filter only messages."
    );
    // They are still there for whoever goes back to the messages.
    await click(named(L("ui.searchPage.messages")));
    await wait(0);
    expect(asked().at(-1)).toStrictEqual({
      author: "person:ana",
      conversationId: "c1",
      kind: "messages",
      q: "budget",
    });
  });

  it("is nothing with one letter, or with the first day after the last one", async () => {
    await search({ q: "b" });
    expect(said()).toBe(L("shared.searchResults.tooShort"));
    await search({ from: "2026-03-02", q: "budget", to: "2026-03-01" });
    expect(alarm()).toBe(L("ui.searchPage.backwards"));
    expect(said()).toBe("");
    expect(answer).not.toHaveBeenCalled();
    // One day alone is a period.
    await search({ from: "2026-03-01", q: "budget", to: "2026-03-01" });
    expect(answer).toHaveBeenCalledOnce();
  });
});

describe("what it says", () => {
  it("never takes a failure for nothing found, and asks again", async () => {
    answer.mockRejectedValue(new Error("no answer"));
    await search({ q: "budget" });
    expect(alarm()).toContain(L("ui.searchPage.failed"));
    expect(said()).toBe("");
    const answers = late();
    await click(named(AGAIN));
    expect(said()).toBe(SEARCHING);
    expect(alarm()).toBe("");
    await act(async () => {
      answers[0]!.resolve(found([]));
    });
    expect(said()).toBe(L("ui.searchPage.nothing", { q: "budget" }));
  });

  it("says how far back it looked when it stopped early, and goes on from there", async () => {
    const at = new Date(2026, 1, 3).getTime();
    answer.mockResolvedValueOnce(found([], { next: "older", searchedTo: at }));
    await search({ q: "budget" });
    // Once, and where a screen reader hears it.
    expect(said()).toContain("February 03, 2026");
    expect(page().textContent.split("February 03, 2026")).toHaveLength(2);
    expect(page().textContent).not.toContain("Nothing matches");
    answer.mockResolvedValueOnce(found([hit(1)]));
    await click(named(L("ui.searchPage.further")));
    expect(asked().at(-1)).toStrictEqual({
      cursor: "older",
      kind: "messages",
      q: "budget",
    });
    expect(rows()).toStrictEqual(["budget 1"]);
    expect(named(L("ui.searchPage.further"))).toBeUndefined();
  });

  it("offers to clear the filters when nothing matches with them", async () => {
    await search({ from: "2026-03-01", in: "documents", q: "budget" });
    await click(named(L("ui.searchPage.clear")));
    await wait(0);
    expect(asked().at(-1)).toStrictEqual({ kind: "documents", q: "budget" });
    expect(named(L("ui.searchPage.clear"))).toBeUndefined();
    expect(
      page().querySelector<HTMLInputElement>('input[type="date"]')!.value
    ).toBe("");
  });
});

describe("the next page", () => {
  it("is asked once, and adds only what isn't there yet", async () => {
    answer.mockResolvedValueOnce(found([hit(1), hit(2)], { next: "two" }));
    await search({ q: "budget" });
    expect(said()).toBe(L("ui.searchPage.soFar", { n: 2 }));
    const answers = late();
    const more = named(MORE);
    await click(more);
    await click(more);
    expect(answers).toHaveLength(1);
    await act(async () => {
      answers[0]!.resolve(found([hit(2), hit(3)]));
    });
    expect(rows()).toStrictEqual(["budget 1", "budget 2", "budget 3"]);
    expect(said()).toBe(L("ui.searchPage.many", { n: 3 }));
    expect(named(MORE)).toBeUndefined();
    // The button went: the keyboard goes on from what it brought.
    expect(active()).toBe(results()[2]);
  });

  it("leaves the keyboard where it went meanwhile", async () => {
    answer.mockResolvedValueOnce(found([hit(1)], { next: "two" }));
    await search({ q: "budget" });
    const answers = late();
    await click(named(MORE));
    await focus(results()[0]);
    await act(async () => {
      answers[0]!.resolve(found([hit(2)]));
    });
    expect(active()).toBe(results()[0]);
  });

  it("keeps what was there when it fails, and can be asked again", async () => {
    answer.mockResolvedValueOnce(found([hit(1)], { next: "two" }));
    await search({ q: "budget" });
    answer.mockRejectedValueOnce(new Error("no answer"));
    await click(named(MORE));
    expect(rows()).toStrictEqual(["budget 1"]);
    expect(page().textContent).toContain(L("ui.searchPage.moreFailed"));
    expect(active()).toBe(named(AGAIN));
    answer.mockResolvedValueOnce(found([hit(2)]));
    await click(named(AGAIN));
    expect(asked().at(-1)?.cursor).toBe("two");
    expect(rows()).toStrictEqual(["budget 1", "budget 2"]);
    expect(active()).toBe(results()[1]);
  });

  it("isn't added to other words, when it comes too late", async () => {
    answer.mockResolvedValueOnce(found([hit(1)], { next: "two" }));
    await search({ q: "budget" });
    const answers = late();
    await click(named(MORE));
    await search({ q: "invoice" });
    await act(async () => {
      answers[1]!.resolve(found([hit(5, { snippet: "invoice 5" })]));
    });
    await act(async () => {
      answers[0]!.resolve(found([hit(2)]));
    });
    expect(rows()).toStrictEqual(["invoice 5"]);
  });
});

describe("a result", () => {
  const REPLY = hit(2, { threadId: "m0" });

  it("opens in its thread, and the way back finds the list as it was left", async () => {
    answer.mockResolvedValueOnce(found([hit(1), REPLY], { next: "two" }));
    answer.mockResolvedValueOnce(found([hit(3)]));
    await search({ author: "person:ana", from: "2026-03-01", q: "budget" });
    await click(named(MORE));
    scroller().scrollTop = 420;
    await click(results()[1]);
    expect(getState().view).toStrictEqual({
      id: "c1",
      kind: "conversation",
      message: "m0",
    });
    expect(getState().panel).toMatchObject({
      focus: "m2",
      id: "m0",
      kind: "thread",
    });
    await click(named(`‹ ${L("ui.searchPage.back")}`));
    await wait();
    expect(getState().view).toStrictEqual({
      author: "person:ana",
      from: "2026-03-01",
      kind: "search",
      q: "budget",
    });
    expect(rows()).toStrictEqual(["budget 1", "budget 2", "budget 3"]);
    expect(answer).toHaveBeenCalledTimes(2);
    expect(scroller().scrollTop).toBe(420);
    expect(active()).toBe(results()[1]);
  });

  it("leaves with the conversation that was lost, also before the click, and doesn't come back with it", async () => {
    answer.mockResolvedValue(
      found([hit(1), hit(2, { conversationId: "c2", where: "#board" })])
    );
    await search({ q: "budget" });
    const [, lost] = results();
    // The click and the event in the same breath: what is on the screen is still the list of before.
    await act(async () => {
      emit({ id: "c2", type: "conversation_removed" });
      lost!.dispatchEvent(new window.Event("click", { bubbles: true }));
    });
    expect(getState().view?.kind).toBe("search");
    expect(rows()).toStrictEqual(["budget 1"]);
    expect(said()).toBe(L("ui.searchPage.one"));
    await tell({ conversation: BOARD, type: "conversation" });
    expect(rows()).toStrictEqual(["budget 1"]);
  });

  it("isn't there any more for who lost it while it was open somewhere else", async () => {
    answer.mockResolvedValue(
      found([hit(1), hit(2, { conversationId: "c2", where: "#board" })])
    );
    await search({ q: "budget" });
    await click(results()[0]);
    await tell({ id: "c2", type: "conversation_removed" });
    await act(async () => {
      goBack();
    });
    await wait();
    expect(rows()).toStrictEqual(["budget 1"]);
  });

  it("goes with its message, and shows the words it has now", async () => {
    answer.mockResolvedValue(found([hit(1), hit(2), hit(3)]));
    await search({ q: "budget" });
    await tell(changed("m1", "", 9));
    await tell(changed("m2", "the Budget, in short"));
    await tell(changed("m3", "something else"));
    expect(rows()).toStrictEqual(["the Budget, in short"]);
  });

  it("of the wiki or of Documents is read again as they change, without the list going away", async () => {
    answer.mockResolvedValueOnce({
      hits: [
        { at: 1, kind: "note", snippet: "the **budget**", title: "Money" },
        { at: 1, kind: "note", snippet: "a **budget**", title: "Secret" },
      ],
      kind: "wiki",
    });
    await search({ in: "wiki", q: "budget" });
    expect(rows()).toStrictEqual(["the budget", "a budget"]);
    answer.mockResolvedValueOnce({
      hits: [
        { at: 2, kind: "note", snippet: "the **budget**", title: "Money" },
      ],
      kind: "wiki",
    });
    await tell({ type: "wiki" });
    expect(rows()).toHaveLength(2);
    await wait();
    expect(rows()).toStrictEqual(["the budget"]);
    await click(results()[0]);
    expect(getState().view).toStrictEqual({ kind: "wiki", title: "Money" });
  });
});

describe("a conversation in the address that isn't there", () => {
  it("has no name, and can be taken out", async () => {
    await search({ conversation: "secret-room", q: "budget" });
    expect(page().textContent).toContain(L("ui.searchPage.conversationGone"));
    expect(page().textContent).not.toContain("secret-room");
    await click(named(L("ui.searchPage.clear")));
    expect(getState().view).toStrictEqual({ kind: "search", q: "budget" });
  });
});

describe("the keyboard", () => {
  it("goes from the field into the list, along it and back", async () => {
    answer.mockResolvedValue(found([hit(1), hit(2), hit(3)]));
    await search({ q: "budget" });
    const field = page().querySelector("input")!;
    expect(active()).toBe(field);
    const on = (): number =>
      results().findIndex((one) => one.isSameNode(active()));
    await press("ArrowDown");
    expect(on()).toBe(0);
    await press("End");
    expect(on()).toBe(2);
    await press("ArrowDown");
    expect(on()).toBe(2);
    await press("ArrowUp");
    expect(on()).toBe(1);
    await press("Home");
    await press("ArrowUp");
    expect(active()).toBe(field);
  });

  it("finds each control by Tab, in the order of the screen", async () => {
    answer.mockResolvedValue(found([hit(1)], { next: "two" }));
    await search({ q: "budget" });
    const stops: string[] = [];
    for (let i = 0; i < 7; i += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one Tab after the other
      await press("Tab");
      const el = active();
      stops.push(
        el.getAttribute("aria-label") ??
          el.closest("label")?.textContent ??
          el.textContent
      );
    }
    expect(stops).toStrictEqual([
      L("ui.searchPage.messages"),
      L("ui.searchPage.author"),
      L("ui.searchPage.conversation"),
      L("ui.searchPage.from"),
      L("ui.searchPage.to"),
      results()[0]!.textContent,
      MORE,
    ]);
  });

  it("asks again for the same words with Enter, and not while the key is held down", async () => {
    await search({ q: "budget" });
    await press("Enter", { repeat: true });
    await wait();
    expect(answer).toHaveBeenCalledOnce();
    await press("Enter");
    await wait();
    expect(answer).toHaveBeenCalledTimes(2);
  });
});

describe("leaving the account", () => {
  it("clears what was found, and the words in the address", async () => {
    answer.mockResolvedValue(found([hit(1)]));
    await search({ q: "budget" });
    address.hash = "#/search?q=budget";
    closeWithAccess({ unmount: vi.fn<() => void>() });
    // Only in a browser is the address the page's own.
    Object.assign(window, { __TUCANO_WEB__: true });
    await act(async () => {
      window.dispatchEvent(new window.Event("tucano:signed-out"));
    });
    Object.assign(window, { __TUCANO_WEB__: undefined });
    expect(address.hash).toBe("");
    expect(rows()).toStrictEqual([]);
  });

  it("drops an answer that was on its way", async () => {
    const answers = late();
    await search({ q: "budget" });
    closeWithAccess({ unmount: vi.fn<() => void>() });
    await act(async () => {
      window.dispatchEvent(new window.Event("tucano:signed-out"));
    });
    await act(async () => {
      answers[0]!.resolve(found([hit(1)]));
    });
    expect(rows()).toStrictEqual([]);
  });
});

describe("two searches in the history", () => {
  it("each have their words in the field, and one changed in place is no step", async () => {
    await search({ q: "budget" });
    await act(async () => {
      changeSearch({ kind: "search", q: "budgets" });
    });
    await search({ q: "invoice" });
    const field = page().querySelector("input")!;
    expect(field.value).toBe("invoice");
    await act(async () => {
      goBack();
    });
    await wait();
    expect(field.value).toBe("budgets");
    expect(getState().view).toStrictEqual({ kind: "search", q: "budgets" });
  });
});
