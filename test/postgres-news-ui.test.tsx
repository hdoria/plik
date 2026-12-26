// The news after an update, in the whole app over a PostgreSQL server of the
// test's own: who sees them, what is saved when they are closed, and what they
// wait for. The window's own pages and reading are test/whats-new-ui.test.tsx.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import { L } from "../src/shared/lang";
import type {
  CoreEvent,
  Method,
  Params,
  Result,
  Snapshot,
} from "../src/shared/rpc";
import type { UpdateState } from "../src/shared/types";

const noop = (): void => {};
const { document, window } = parseHTML(
  '<html><body><div id="root"></div></body></html>'
);
const field = document.createElement("textarea");
document.body.append(field);
let focused: Element | null = null;
Object.defineProperty(document, "activeElement", { get: () => focused });
Object.assign(document, { oninput: null });
Object.assign(globalThis, {
  HTMLElement: window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  Node: window.Node,
  ResizeObserver: class {
    disconnect = noop;
    observe = noop;
  },
  document,
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  localStorage: { getItem: () => null, removeItem() {}, setItem() {} },
  matchMedia: () => ({
    addEventListener() {},
    matches: false,
    removeEventListener() {},
  }),
  window,
});

let snapshot: Snapshot;
let emit: (event: CoreEvent) => void = noop;
const saving = vi.fn<() => Promise<void>>();
type Answers = {
  [M in Method]?: () => Result<M> | Promise<Result<M>>;
};
const answers: Answers = {
  markRead: noop,
  setMySeenVersion: async () => {
    await saving();
  },
  snapshot: () => snapshot,
};
const calls: [Method, unknown][] = [];
async function fakeCall<M extends Method>(
  method: M,
  ...[params]: Params<M> extends undefined ? [] : [Params<M>]
): Promise<Result<M>> {
  calls.push([method, params]);
  const answer: Answers[M] = answers[method];
  if (answer === undefined) {
    throw new Error(`Nothing answers ${method}`);
  }
  return await answer();
}
vi.mock(import("../src/renderer/src/rpc"), () => ({
  call: fakeCall,
  connect: async (apply: typeof emit) => {
    emit = apply;
    await Promise.resolve();
  },
  disconnect() {},
}));
vi.mock(import("open-bot-avatar/dom"), () => ({
  mountAvatar: vi.fn<() => { destroy: () => void; update: () => void }>(() => ({
    destroy: vi.fn<() => void>(),
    update: vi.fn<() => void>(),
  })),
}));

const { createRoot } = await import("react-dom/client");
const { App } = await import("../src/renderer/src/App");
const { setServed } = await import("../src/renderer/src/served");
const store = await import("../src/renderer/src/store");

const HISTORY = `# Changelog

## [0.10.0] - 2026-12-30

### Added

- **Later.** Not here yet.

## [0.9.0] - 2026-12-24

### Added

- **Now.** What this server brought.

## [0.8.0] - 2026-12-20

### Added

- **Older.** From before.
`;
const asked = vi.fn<typeof fetch>();
const SERVED: Method[] = ["setMySeenVersion", "setMyTheme"];

let root: Root;
// The app around the page tells its version: read once, whoever opens first.
let updated: (state: UpdateState) => void = noop;
const wait = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
// The page as the server sends it to this person, opened from the start.
const open = async (
  prefs: Record<string, unknown>,
  more: Partial<NonNullable<Snapshot["postgres"]>> = {}
): Promise<void> => {
  snapshot = postgresSnapshot(
    {
      agents: [],
      boardReplies: [],
      conversations: [
        { id: "general", kind: "channel", members: [], name: "general" },
        { id: "sales", kind: "channel", members: [], name: "sales" },
      ],
      former: [],
      managesAgents: true,
      messages: [],
      pendingDms: [],
      people: [{ about: "", id: "me", name: "Ana Prado", role: "owner" }],
      you: "me",
    },
    {
      agents: { manage: true, service: "unavailable" },
      installation: "Team",
      methods: SERVED,
      name: "Ana Prado",
      prefs: { language: "en", ...prefs },
    }
  );
  Object.assign(snapshot.postgres ?? {}, more);
  root = createRoot(document.querySelector("#root")!);
  await store.start();
  store.navigate({ id: "general", kind: "conversation" });
  await act(async () => {
    root.render(<App />);
    await Promise.resolve();
  });
};
const leave = async (): Promise<void> => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
};
const news = (): Element | null => document.querySelector(".whats-new");
const close = async (): Promise<void> => {
  const button = [...document.querySelectorAll(".whats-new button")].find(
    (one) => one.textContent === L("ui.update.gotIt")
  );
  await act(async () => {
    button?.dispatchEvent(new window.Event("click", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
  });
};
const seen = (): unknown[] =>
  calls.filter(([method]) => method === "setMySeenVersion");

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", asked);
  asked.mockImplementation(
    async () => await Promise.resolve(new Response(HISTORY))
  );
  // A server's page: what it came with, and the app around it.
  Object.assign(window, {
    tucano: {
      onNavigate() {},
      onUpdate(apply: typeof updated) {
        updated = apply;
      },
      serverVersion: "0.9.0",
      updateState: async () =>
        await Promise.resolve({ status: "off", version: "0.9.0" }),
      viewing() {},
    },
  });
  saving.mockResolvedValue();
  calls.length = 0;
  focused = null;
});
afterEach(async () => {
  await leave();
  updated({ status: "off", version: "0.9.0" });
  setServed({});
  field.value = "";
  for (const other of document.querySelectorAll("body > .modal")) {
    other.remove();
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("the news after an update, on PostgreSQL", () => {
  it("open once over the conversation, and closing them saves the version alone", async () => {
    await open({ seenVersion: "0.8.0" });
    await wait(1000);
    expect(news()?.textContent).toContain("Now. What this server brought.");
    expect(news()?.textContent).not.toContain("From before.");
    expect(seen()).toStrictEqual([]);
    await close();
    await wait(60_000);
    expect(news()).toBeNull();
    expect(seen()).toStrictEqual([["setMySeenVersion", { version: "0.9.0" }]]);
    expect(calls.map(([method]) => method)).not.toContain("updateSettings");
  });

  it("show only the version that is running to whoever has none saved", async () => {
    await open({});
    await wait(1000);
    expect(news()?.textContent).toContain("Now. What this server brought.");
    expect(news()?.textContent).not.toContain("From before.");
    expect(news()?.textContent).not.toContain("Not here yet.");
  });

  it.each(["0.9.0", "0.10.0"])(
    "ask for nothing when %s was already seen",
    async (seenVersion) => {
      await open({ seenVersion });
      await wait(60_000);
      expect(news()).toBeNull();
      expect(asked).not.toHaveBeenCalled();
      expect(seen()).toStrictEqual([]);
    }
  );

  it("are the server's in a desktop app newer than it", async () => {
    await open({ seenVersion: "0.8.0" });
    await act(async () => {
      updated({ status: "idle", version: "0.10.0" });
      await Promise.resolve();
    });
    await wait(1000);
    expect(news()?.textContent).toContain("Now. What this server brought.");
    await close();
    expect(seen()).toStrictEqual([["setMySeenVersion", { version: "0.9.0" }]]);
  });

  it("stay away on a server from before it keeps the version", async () => {
    await open({}, { methods: ["setMyTheme"] });
    await wait(60_000);
    expect(news()).toBeNull();
    expect(asked).not.toHaveBeenCalled();
    expect(seen()).toStrictEqual([]);
  });

  it("close without a word when it isn't saved, and come back at the next opening", async () => {
    saving.mockRejectedValue(new Error("Your access ended"));
    await open({ seenVersion: "0.8.0" });
    await wait(1000);
    await close();
    // What the server still has reaches the page with any other choice.
    await act(async () => {
      emit({ settings: snapshot.settings, type: "settings" });
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(news()).toBeNull();
    expect(store.getState().toasts).toStrictEqual([]);
    await leave();
    await open({ seenVersion: "0.8.0" });
    await wait(1000);
    expect(news()).not.toBeNull();
  });

  it("wait for whoever is writing", async () => {
    field.value = "Half a sentence";
    focused = field;
    await open({ seenVersion: "0.8.0" });
    await wait(60_000);
    expect(news()).toBeNull();
    field.value = "";
    await wait(1500);
    expect(news()).not.toBeNull();
  });

  it("wait for another window to close", async () => {
    const other = document.createElement("div");
    other.className = "modal";
    document.body.append(other);
    await open({ seenVersion: "0.8.0" });
    await wait(60_000);
    expect(news()).toBeNull();
    other.remove();
    await wait(1500);
    expect(news()).not.toBeNull();
  });

  it("don't open over the first setup", async () => {
    await open({}, { firstSetup: { later: false } });
    await wait(60_000);
    expect(news()).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });

  it("don't open over the card of whoever an invite brought, only where it isn't", async () => {
    await open({}, { arrival: { agentIds: [] } });
    await wait(60_000);
    expect(document.querySelector(".arrival-card")).not.toBeNull();
    expect(news()).toBeNull();
    expect(asked).not.toHaveBeenCalled();
    // They only read, and never closed it.
    await act(async () => {
      store.navigate({ id: "sales", kind: "conversation" });
      await Promise.resolve();
    });
    await wait(1500);
    expect(news()).not.toBeNull();
  });
});
