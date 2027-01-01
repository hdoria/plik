// A search that fails is not one that found nothing: "Go to" says that some
// results didn't come, and asks for the same words again. The window, its search
// and the store are the real ones; only the server is simulated.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deferred } from "../src/runner/browser/deferred";
import type { Deferred } from "../src/runner/browser/deferred";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent, Method } from "../src/shared/rpc";
import type { Conversation, Person } from "../src/shared/types";
import { focusShows } from "./helpers/focus-shows";
import { keyboardOf } from "./helpers/keyboard";

const { document, window } = parseHTML(
  '<!doctype html><html><body><div id="root"></div></body></html>'
);
Object.assign(globalThis, {
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  document,
  matchMedia: () => ({
    addEventListener: vi.fn<() => void>(),
    matches: false,
    removeEventListener: vi.fn<() => void>(),
  }),
  window,
});
Object.assign(window, {
  tucano: { onNavigate: vi.fn<() => void>(), viewing: vi.fn<() => void>() },
});
Object.assign(window.HTMLElement.prototype, {
  scrollIntoView: vi.fn<() => void>(),
});
Object.assign(document, { oninput: null });
const { active, focus, press } = keyboardOf({ document, window });
focusShows({
  document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
});

const ANA: Person = { about: "", id: "ana", name: "Ana", role: "owner" };
const ROOM: Conversation = {
  createdBy: "ana",
  id: "c1",
  kind: "channel",
  members: [],
  name: "budget",
};
type Search = "docSearch" | "searchMessages" | "wikiSearch";
const SEARCHES: Search[] = ["wikiSearch", "docSearch", "searchMessages"];
const FOUND = {
  docSearch: [
    { doc: { folderId: "f1", id: "d1", name: "Budget.pdf" }, snippet: "" },
  ],
  searchMessages: [
    {
      at: 1,
      author: "Ana",
      conversationId: "c1",
      messageId: "m1",
      snippet: "the budget is ready",
      where: "#budget",
    },
  ],
  wikiSearch: [{ kind: "note", snippet: "", title: "How we budget" }],
};
const LABEL = {
  docSearch: "Budget.pdf",
  searchMessages: "the budget is ready",
  wikiSearch: "How we budget",
};
const opening = (methods: Method[]): unknown => ({
  agents: [],
  approvals: [],
  artifacts: [],
  browsers: [],
  computers: [],
  connectors: [],
  conversations: [ROOM],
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

const answer = vi.fn<(search: Search, q: string) => Promise<unknown>>();
const asked = (): string[] => answer.mock.calls.map((one) => one.join(" "));
let emit: (event: CoreEvent) => void = vi.fn<() => void>();
const wordsOf = (params: unknown): string =>
  typeof params === "object" &&
  params !== null &&
  "q" in params &&
  typeof params.q === "string"
    ? params.q
    : "";
const isSearch = (method: string): method is Search =>
  SEARCHES.some((one) => one === method);
vi.mock(import("../src/renderer/src/rpc"), async (original) => ({
  ...(await original()),
  call: vi.fn<(method: string, params?: unknown) => Promise<never>>(
    async (method, params) => {
      const given = isSearch(method)
        ? await answer(method, wordsOf(params))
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
const closed = vi.fn<(how: string) => void>();
vi.mock(import("../src/renderer/src/usage"), async (original) => ({
  ...(await original()),
  searchClosed: closed,
}));

const { createRoot } = await import("react-dom/client");
const { Dialogs } = await import("../src/renderer/src/components/Dialogs");
const { getState, openDialog, start } =
  await import("../src/renderer/src/store");

setLang("en");
const MISSING = L("ui.dialogs.someResultsDidntCome");
const AGAIN = L("ui.dialogs.tryAgain");
const SEARCHING = L("ui.dialogs.searching");
const NOTHING = L("ui.dialogs.nothingMatching");

const field = (): HTMLInputElement => document.querySelector("input")!;
const said = (): string =>
  document.querySelector('[role="status"]')!.textContent.trim();
const list = (): Element => document.querySelector('[role="listbox"]')!;
const rows = (): string[] =>
  [...list().querySelectorAll('[role="option"] .grow')].map(
    (one) => one.textContent
  );
const chosen = (): string | undefined =>
  list().querySelector('[aria-selected="true"] .grow')?.textContent;
const again = (): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (one) => one.textContent === AGAIN
  );

const write = async (text: string): Promise<void> => {
  await act(async () => {
    // linkedom gives a field without a type none, and React hears only a text one.
    field().setAttribute("type", "text");
    // Past what React keeps of the field, or it hears no change.
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!.call(field(), text);
    field().dispatchEvent(new window.Event("input", { bubbles: true }));
  });
};
const wait = async (ms = 1000): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
const search = async (text: string): Promise<void> => {
  await write(text);
  await wait();
};
// As a browser does: as the mouse goes down the focus goes to the button that is
// pressed, or to nothing with any other part of the page, unless the page says no.
const click = async (on: Element, detail = 1): Promise<void> => {
  const down = Object.assign(
    new window.Event("mousedown", { bubbles: true, cancelable: true }),
    { detail }
  );
  await act(async () => {
    on.dispatchEvent(down);
  });
  if (!down.defaultPrevented) {
    await focus(on.matches("button") ? on : undefined);
  }
  await act(async () => {
    on.dispatchEvent(
      Object.assign(new window.Event("click", { bubbles: true }), { detail })
    );
  });
};

const fail = async (): Promise<never> => {
  await Promise.resolve();
  throw new Error("no answer");
};
const bring = async (one: Search): Promise<unknown> =>
  await Promise.resolve(FOUND[one]);
// The searches in `failing` fail; the others bring what they have.
const failing = (...which: Search[]): void => {
  answer.mockImplementation(async (one) =>
    which.includes(one) ? await fail() : await bring(one)
  );
};

// The messages answer when the test says so, and the others find nothing.
const late = (): Deferred<unknown[]>[] => {
  const answers: Deferred<unknown[]>[] = [];
  answer.mockImplementation(async (one) => {
    if (one !== "searchMessages") {
      return [];
    }
    const messages = deferred<unknown[]>();
    answers.push(messages);
    return await messages.promise;
  });
  return answers;
};

let root: Root;
const open = async (
  methods: Method[] = ["inbox", ...SEARCHES],
  conversationId?: string
): Promise<void> => {
  served = methods;
  await start();
  await act(async () => {
    root.render(<Dialogs />);
  });
  await act(async () => {
    openDialog({
      kind: "search",
      ...(conversationId === undefined ? {} : { conversationId }),
    });
  });
};
beforeEach(() => {
  vi.useFakeTimers();
  answer.mockReset().mockImplementation(bring);
  closed.mockClear();
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => {
    openDialog(null);
    root.unmount();
  });
  vi.useRealTimers();
});

describe("a search that fails", () => {
  it.each(SEARCHES)(
    "says that some results didn't come, and keeps the others: %s",
    async (one) => {
      await open();
      failing(one);
      await search("budget");
      expect(said()).toBe(`${MISSING} ${AGAIN}`);
      expect(rows()).toStrictEqual([
        "#budget",
        ...SEARCHES.filter((other) => other !== one).map(
          (other) => LABEL[other]
        ),
      ]);
      expect(list().textContent).not.toContain(NOTHING);
    }
  );

  it("never says that nothing matches, with the three of them", async () => {
    await open();
    failing(...SEARCHES);
    await search("invoice");
    expect(said()).toBe(`${MISSING} ${AGAIN}`);
    // Only what can be picked goes in the list, so the notice isn't in it.
    expect(list().childNodes).toHaveLength(0);
    await search("budget");
    expect(said()).toBe(`${MISSING} ${AGAIN}`);
    expect(rows()).toStrictEqual(["#budget"]);
  });

  it("says it of the messages held back twice", async () => {
    await open();
    answer.mockImplementation(async (one) => {
      await Promise.resolve();
      if (one === "searchMessages") {
        throw new Error("busy");
      }
      return [];
    });
    await search("invoice");
    expect(asked().filter((one) => one.startsWith("searchM"))).toHaveLength(2);
    expect(said()).toBe(`${MISSING} ${AGAIN}`);
  });

  it("is not told as one that matched nothing", async () => {
    await open();
    answer.mockImplementation(async (one) =>
      one === "searchMessages" ? await fail() : []
    );
    await search("invoice");
    await press("Escape");
    expect(closed).toHaveBeenCalledExactlyOnceWith("left");
  });
});

describe("no failure", () => {
  it("says that nothing matches, as before", async () => {
    await open();
    answer.mockResolvedValue([]);
    await search("invoice");
    expect(said()).toBe("");
    expect(list().textContent).toBe(`${NOTHING} “invoice”.`);
    await press("Escape");
    expect(closed).toHaveBeenCalledExactlyOnceWith("nothing");
  });

  it("is a search that this server doesn't have", async () => {
    await open(["inbox", "searchMessages"]);
    answer.mockImplementation(async (one) =>
      one === "searchMessages" ? [] : await fail()
    );
    await search("invoice");
    expect(asked()).toStrictEqual(["searchMessages invoice"]);
    expect(said()).toBe("");
    expect(list().textContent).toBe(`${NOTHING} “invoice”.`);
  });

  it("is a single letter, which isn't looked for in the messages", async () => {
    await open();
    answer.mockImplementation(async (one) =>
      one === "searchMessages" ? await fail() : []
    );
    await search("z");
    expect(said()).toBe("");
    expect(list().textContent).toBe(`${NOTHING} “z”.`);
  });

  it("is the search in one conversation, which has no pages and no documents", async () => {
    await open(undefined, "c1");
    answer.mockImplementation(async (one) =>
      one === "searchMessages" ? [] : await fail()
    );
    await search("invoice");
    expect(asked()).toStrictEqual(["searchMessages invoice"]);
    expect(said()).toBe("");
    expect(list().textContent).toBe(`${NOTHING} “invoice”.`);
  });
});

describe("trying again", () => {
  it("asks for the same words, keeps what came and brings the rest", async () => {
    await open();
    failing("wikiSearch");
    await search("budget");
    answer.mockClear().mockImplementation(bring);
    const left = vi.fn<() => void>();
    field().addEventListener("focusout", left);
    await click(again()!);
    expect(active()).toBe(field());
    expect(left).not.toHaveBeenCalled();
    expect(said()).toBe(SEARCHING);
    expect(rows()).toStrictEqual([
      "#budget",
      LABEL.docSearch,
      LABEL.searchMessages,
    ]);
    await wait();
    expect(asked()).toStrictEqual(SEARCHES.map((one) => `${one} budget`));
    expect(said()).toBe("");
    expect(rows()).toStrictEqual([
      "#budget",
      ...SEARCHES.map((one) => LABEL[one]),
    ]);
  });

  it("keeps what had come when that is what fails now", async () => {
    await open();
    failing("wikiSearch");
    await search("budget");
    failing("docSearch", "searchMessages");
    await click(again()!);
    await wait();
    expect(rows()).toStrictEqual([
      "#budget",
      ...SEARCHES.map((one) => LABEL[one]),
    ]);
    expect(said()).toContain(MISSING);
    expect(again()).not.toBeNull();
  });

  it("asks once for a double click, also when it fails between the two", async () => {
    await open();
    failing(...SEARCHES);
    await search("budget");
    answer.mockClear();
    await click(again()!);
    await wait(400);
    await click(again()!, 2);
    expect(said()).toBe(`${MISSING} ${AGAIN}`);
    await wait();
    expect(asked()).toHaveLength(SEARCHES.length);
  });

  it("leaves the field and the results alone with the second click of a double one", async () => {
    await open();
    failing("wikiSearch");
    await search("budget");
    answer.mockImplementation(bring);
    await click(again()!);
    await click(document.querySelector('[role="status"] p')!, 2);
    expect(active()).toBe(field());
    await wait();
    // By then, what came may be where the button was.
    await click(list().querySelector('[role="option"]')!, 2);
    expect(active()).toBe(field());
    expect(getState().dialog).not.toBeNull();
  });

  it("gives the keyboard back to the field, from the button", async () => {
    await open();
    failing("searchMessages");
    await search("budget");
    await press("Tab");
    expect(active()).toBe(again());
    await press("Enter");
    expect(active()).toBe(field());
    expect(said()).toBe(SEARCHING);
  });

  it("takes the keyboard to the field also after a click beside it", async () => {
    await open();
    failing("searchMessages");
    await search("budget");
    await click(document.querySelector(".search__input")!);
    expect(active()).toBe(document.body);
    await click(again()!);
    expect(active()).toBe(field());
  });

  it("gives it back too when a change searches again by itself", async () => {
    await open();
    failing("searchMessages");
    await search("budget");
    await press("Tab");
    expect(active()).toBe(again());
    await act(async () => {
      emit({ type: "docs" });
    });
    expect(said()).toBe(SEARCHING);
    expect(active()).toBe(field());
  });

  it("leaves the arrows on the same result, and Enter opens it", async () => {
    await open();
    failing("wikiSearch");
    await search("budget");
    await press("ArrowDown");
    expect(chosen()).toBe(LABEL.docSearch);
    answer.mockImplementation(bring);
    await click(again()!);
    await wait();
    expect(rows()[1]).toBe(LABEL.wikiSearch);
    expect(chosen()).toBe(LABEL.docSearch);
    await press("Enter");
    expect(getState().dialog).toBeNull();
    expect(getState().view).toStrictEqual({
      doc: "d1",
      folder: "f1",
      kind: "documents",
    });
  });
});

describe("an answer that comes late", () => {
  const LOST = new Error("no answer");

  it("says nothing of the words of before", async () => {
    await open();
    const messages = late();
    await search("invoice");
    await search("invoices");
    await act(async () => {
      messages[0]!.reject(LOST);
    });
    expect(said()).toBe("");
    expect(list().textContent).toBe(SEARCHING);
    await act(async () => {
      messages[1]!.resolve([]);
    });
    expect(said()).toBe("");
    expect(list().textContent).toBe(`${NOTHING} “invoices”.`);
  });

  it("says nothing of what could be seen before", async () => {
    await open();
    const messages = late();
    await search("invoice");
    await act(async () => {
      emit({ type: "docs" });
    });
    await wait();
    await act(async () => {
      messages[0]!.reject(LOST);
    });
    expect(said()).toBe("");
    expect(list().textContent).toBe(SEARCHING);
  });

  it("doesn't take the notice away and bring it back with each letter", async () => {
    await open();
    failing(...SEARCHES);
    await search("invo");
    const messages = late();
    const type = async (text: string): Promise<void> => {
      await write(text);
      expect(said()).toBe(SEARCHING);
      expect(list().textContent).toBe("");
      await wait(100);
      expect(said()).toBe(SEARCHING);
    };
    await type("invoi");
    await type("invoic");
    await type("invoice");
    await wait();
    await act(async () => {
      messages[0]!.resolve([]);
    });
    expect(asked().slice(-1)).toStrictEqual(["searchMessages invoice"]);
    expect(said()).toBe("");
    expect(list().textContent).toBe(`${NOTHING} “invoice”.`);
  });
});
