// What is nearly used up, "For you": the month's limits on AI use
// (docs/postgres-reports.md#monthly-limit) and the room for files
// (docs/server.md, "When it is nearly full"). The real page, sidebar and store,
// with the server replaced at the RPC boundary.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import { L } from "../src/shared/lang";
import type { CoreEvent, Method, Params, Result } from "../src/shared/rpc";
import type { Inbox, InboxFileRoom, InboxLimit } from "../src/shared/types";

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
  requestAnimationFrame: (paint: (at: number) => void) =>
    setTimeout(paint, 0, 0),
  window,
});

const here: InboxLimit = {
  limit: 1_000_000,
  of: "installation",
  used: 856_000,
};
const agents: InboxLimit = {
  id: "desk",
  limit: 20_000,
  name: "Desk",
  of: "agent",
  used: 9000,
  short: true,
};
const persons: InboxLimit = {
  id: "noa",
  limit: 5000,
  name: "Noa",
  of: "person",
  used: 5400,
};
const empty: Inbox = { approvals: [], questions: [] };

let emit: (e: CoreEvent) => void = noop;
let snapshot: Result<"snapshot">;
const dismiss = vi.fn<(asked: Params<"dismissAiLimit">) => Promise<void>>();
const dismissRoom =
  vi.fn<(asked: Params<"dismissAttachmentRoom">) => Promise<void>>();
const inbox = vi.fn<() => Promise<Inbox>>();
type Answers = {
  [M in Method]?: (params: Params<M>) => Promise<Result<M>>;
};
const answers: Answers = {
  dismissAiLimit: async (asked) => {
    await dismiss(asked);
  },
  dismissAttachmentRoom: async (asked) => {
    await dismissRoom(asked);
  },
  inbox,
  snapshot: async () => await Promise.resolve(snapshot),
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
const store = await import("../src/renderer/src/store");

let root: Root;
beforeEach(() => {
  active = null;
  dismiss.mockReset().mockResolvedValue(undefined);
  dismissRoom.mockReset().mockResolvedValue(undefined);
  inbox.mockReset().mockResolvedValue(empty);
  root = createRoot(document.querySelector("#root")!);
});
afterEach(async () => {
  await act(async () => {
    await Promise.resolve();
    root.unmount();
  });
});

async function show(
  limits?: InboxLimit[],
  fileRoom?: InboxFileRoom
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
        people: [
          { about: "", id: "me", name: "Alex", role: "owner" },
          { about: "", id: "noa", name: "Noa", role: "member" },
        ],
        you: "me",
      },
      {
        installation: "Team",
        methods: ["inbox", "dismissAiLimit", "usage"],
        name: "Alex",
        prefs: { language: "en" },
      }
    ),
    inbox: {
      ...empty,
      ...(limits === undefined ? {} : { limits }),
      ...(fileRoom === undefined ? {} : { fileRoom }),
    },
  };
  await act(async () => {
    await store.start();
  });
  await act(async () => {
    await Promise.resolve();
    store.navigate({ kind: "approvals" });
    root.render(<InboxPage />);
  });
}
const text = (): string => document.body.textContent ?? "";
const rows = (): Element[] => [...document.querySelectorAll(".to-read")];
const button = (label: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === label
  );
const press = async (el: HTMLElement | null | undefined): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
    el!.focus();
    el!.click();
  });
};
// What the page says with nothing on it.
const nothing = (): string => L("ui.pages.whenAnAgentNeedsYourApproval");
const usedHere = (): string => L("ui.limitsNear.usedHere", { percent: 85 });
const amount = (used: string, limit: string): string =>
  L("ui.limitsNear.amount", { limit, used });
const dismissal = (what: string): string =>
  L("ui.limitsNear.dismissOne", { what });

test("says whose each is and how much of it is used, and counts them among what waits", async () => {
  await show([here, agents, persons]);
  expect(text()).toContain(L("ui.limitsNear.title", { count: 3 }));
  expect(text()).not.toContain(nothing());
  expect(
    rows().map((r) => r.querySelector(".to-read__open")?.textContent)
  ).toStrictEqual([
    usedHere() + amount("856k", "1M"),
    // Not yet at 80%: what didn't fit is what it says.
    L("ui.limitsNear.short", { name: "Desk" }) + amount("9k", "20k"),
    // Never more than all of it.
    L("ui.limitsNear.used", { name: "Noa", percent: 100 }) +
      amount("5.4k", "5k"),
  ]);
  expect(store.inboxCount(store.getState())).toBe(3);
});

test("opens where each limit is changed", async () => {
  await show([here, agents, persons]);
  const went: unknown[] = [];
  for (const i of [0, 1, 2]) {
    // oxlint-disable-next-line no-await-in-loop -- one at a time, as a hand does
    await press(rows()[i]?.querySelector<HTMLElement>(".to-read__open"));
    went.push(store.getState().view);
  }
  expect(went).toMatchObject([
    { kind: "usage" },
    { id: "desk", kind: "agent" },
    { kind: "people" },
  ]);
});

test("dismisses one, and keeps the keyboard's place when the last one leaves", async () => {
  await show([here, agents]);
  await press(button(dismissal(usedHere())));
  expect(dismiss.mock.calls).toStrictEqual([
    [{ limit: here.limit, of: "installation" }],
  ]);
  expect(rows()).toHaveLength(1);
  const place = document.querySelector(".answer-place");
  expect(place?.getAttribute("aria-label")).toBe(L("ui.limitsNear.place"));
  expect(active).toBe(place);

  await press(button(dismissal(L("ui.limitsNear.short", { name: "Desk" }))));
  expect(dismiss.mock.calls[1]).toStrictEqual([
    { id: "desk", limit: agents.limit, of: "agent" },
  ]);
  expect(rows()).toHaveLength(0);
  expect(active).toBe(document.querySelector(".answer-place"));
  expect(text()).not.toContain(L("ui.limitsNear.title", { count: 0 }));
  expect(store.inboxCount(store.getState())).toBe(0);
});

test("keeps it and says so when it could not be dismissed, and sends one at a time", async () => {
  await show([here]);
  let fail: (why: Error) => void = noop;
  dismiss.mockReturnValueOnce(
    new Promise((_resolve, reject) => {
      fail = reject;
    })
  );
  await press(button(dismissal(usedHere())));
  await press(button(dismissal(usedHere())));
  expect(dismiss).toHaveBeenCalledOnce();
  await act(async () => {
    fail(new Error("Offline"));
    await Promise.resolve();
  });
  expect(store.getState().toasts.at(-1)?.text).toBe(L("ui.limitsNear.failed"));
  expect(rows()).toHaveLength(1);
  await press(button(dismissal(usedHere())));
  expect(rows()).toHaveLength(0);
});

test("hears of one while the page is open, and lets go of it once the limit changes", async () => {
  await show();
  expect(rows()).toHaveLength(0);
  expect(document.querySelector(".answer-place")).toBeNull();
  inbox.mockResolvedValueOnce({ ...empty, limits: [persons] });
  await act(async () => {
    emit({ type: "inbox" });
    await Promise.resolve();
  });
  expect(rows()).toHaveLength(1);
  // What every change to a limit sends, with who is here.
  await act(async () => {
    emit({ people: store.getState().people, type: "people" });
    await Promise.resolve();
  });
  expect(rows()).toHaveLength(0);
});

const GIB = 1024 ** 3;
const files: InboxFileRoom = { limit: 4 * GIB, since: 7, used: 3.31 * GIB };
const roomSays = (percent: number): string =>
  L("ui.roomNear.used", { percent });

test("says how much of the room for files is used, counts it among what waits, and opens where some is freed", async () => {
  await show([here], files);
  expect(text()).not.toContain(nothing());
  expect(store.inboxCount(store.getState())).toBe(2);
  const [, row] = rows();
  expect(row?.querySelector(".to-read__open")?.textContent).toBe(
    roomSays(82) + L("ui.roomNear.amount", { limit: "4 GB", used: "3.3 GB" })
  );
  await press(row?.querySelector<HTMLElement>(".to-read__open"));
  expect(store.getState().view).toMatchObject({ kind: "usage" });
});

test("dismisses the rise it shows, says so when it can't, and keeps the keyboard's place", async () => {
  await show(undefined, files);
  expect(text()).not.toContain(nothing());
  dismissRoom.mockRejectedValueOnce(new Error("Offline"));
  await press(button(dismissal(roomSays(82))));
  expect(store.getState().toasts.at(-1)?.text).toBe(L("ui.limitsNear.failed"));
  expect(rows()).toHaveLength(1);

  await press(button(dismissal(roomSays(82))));
  expect(dismissRoom.mock.calls).toStrictEqual([
    [{ since: 7 }],
    [{ since: 7 }],
  ]);
  expect(rows()).toHaveLength(0);
  const place = document.querySelector(".answer-place");
  expect(place?.getAttribute("aria-label")).toBe(L("ui.attachmentRoom.title"));
  expect(active).toBe(place);
  expect(text()).toContain(nothing());
  expect(store.inboxCount(store.getState())).toBe(0);
});

test("keeps another rise that came while the first was being dismissed", async () => {
  await show(undefined, files);
  const later = { ...files, since: 9, used: 5 * GIB };
  dismissRoom.mockImplementationOnce(async () => {
    inbox.mockResolvedValueOnce({ ...empty, fileRoom: later });
    emit({ type: "inbox" });
    await Promise.resolve();
  });
  await press(button(dismissal(roomSays(82))));
  // Never more than all of it.
  expect(button(dismissal(roomSays(100)))).toBeDefined();
  expect(store.getState().inbox.fileRoom).toStrictEqual(later);
});

test("keeps the keyboard's place when somebody else frees the room", async () => {
  await show(undefined, files);
  button(dismissal(roomSays(82)))?.focus();
  await act(async () => {
    emit({ type: "inbox" });
    await Promise.resolve();
  });
  expect(rows()).toHaveLength(0);
  expect(active).toBe(document.querySelector(".answer-place"));
});
