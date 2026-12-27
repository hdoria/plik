// The news after an update, in the whole app over a PostgreSQL server of the
// test's own: who sees them, what is saved when they are closed, and what they
// wait for. The window's own pages and reading are test/whats-new-ui.test.tsx.
import { parseHTML } from "linkedom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postgresSnapshot } from "../src/server/postgres-chat";
import { defaultBrand } from "../src/shared/brand";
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
const { applyBrand, paintBrandEarly } =
  await import("../src/renderer/src/brand");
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
// Of all this version brought, the server has one thing.
const MIXED = `# Changelog

## [0.9.0] - 2026-12-24

> **Em português:**
> - **Novo:** mude o tema do Tucano em Configurações. <!-- sqlite -->
> - **Melhorado:** o Tucano abre mais rápido.
>
> Obrigado à Ana!

### Added

- **Eight looks.** Tucano has them in Settings. More of it here. <!-- sqlite -->

### Changed

- **Sooner.** Tucano opens faster, and \`tucano.json\` stays. More of it here.
`;
// And of all this one brought, nothing.
const NOTHING = `# Changelog

## [0.9.0] - 2026-12-24

> **Em português:**
> Nesta versão:
> - **Novo:** mude o tema em Configurações. <!-- sqlite -->
>
> Obrigado à Ana!

### Added

- **Eight looks.** They are in Settings. <!-- sqlite -->
`;
const PAGE = "https://github.com/hdoria/popos/releases/tag/v0.9.0";
const asked = vi.fn<typeof fetch>();
const comes = (history: string): void => {
  asked.mockImplementation(
    async () => await Promise.resolve(new Response(history))
  );
};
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
// The app is seen first, then the history comes, and then the window has its turn.
const arrive = async (): Promise<void> => {
  await wait(1000);
  await wait(0);
  await wait(0);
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
// Whether the window kept a key from what is under it.
const taken = async (key: string): Promise<boolean> => {
  const event = new window.Event("keydown", {
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    window.dispatchEvent(Object.assign(event, { key }));
    await Promise.resolve();
  });
  return event.defaultPrevented;
};
const seen = (): unknown[] =>
  calls.filter(([method]) => method === "setMySeenVersion");

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", asked);
  comes(HISTORY);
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
  paintBrandEarly();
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
    await arrive();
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
    await arrive();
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
    await arrive();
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
    await arrive();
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
    await arrive();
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
    await arrive();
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
    await arrive();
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
    await arrive();
    expect(news()).not.toBeNull();
  });

  it.each([
    ["pt", "Melhorado: o Acme abre mais rápido.", "Configurações"],
    ["en", "Sooner. Acme opens faster, and tucano.json stays.", "Settings"],
  ])(
    "leave out what the server doesn't have, and call it by its name (%s)",
    async (language, there, missing) => {
      comes(MIXED);
      applyBrand({ ...defaultBrand(), custom: true, name: "Acme" });
      await open({ language, seenVersion: "0.8.0" });
      await arrive();
      const text = news()?.textContent ?? "";
      expect(text).toContain(there);
      expect(text).toContain(
        L("ui.update.whatsNewInTucanoVersion", {
          app: "Acme",
          version: "0.9.0",
        })
      );
      expect(text).not.toContain(missing);
      expect(text).not.toMatch(/Tucano|PopOS|sqlite/u);
    }
  );

  it.each(["pt", "en"])(
    "never open when the server has nothing of them, and the version is saved (%s)",
    async (language) => {
      comes(NOTHING);
      await open({ language, seenVersion: "0.8.0" });
      const windows: unknown[] = [];
      for (const ms of [1000, 0, 0, 60_000]) {
        // oxlint-disable-next-line no-await-in-loop -- one moment after the other
        await wait(ms);
        windows.push(news());
      }
      expect(windows).toStrictEqual([null, null, null, null]);
      expect(seen()).toStrictEqual([
        ["setMySeenVersion", { version: "0.9.0" }],
      ]);
      expect(asked).toHaveBeenCalledOnce();
    }
  );

  it("don't open before they are here, nor over what was begun meanwhile", async () => {
    let send: (answer: Response) => void = noop;
    asked.mockReturnValueOnce(
      // oxlint-disable-next-line promise/avoid-new -- it answers when the test says so
      new Promise((resolve) => {
        send = resolve;
      })
    );
    await open({ seenVersion: "0.8.0" });
    await arrive();
    expect(asked).toHaveBeenCalledOnce();
    expect(news()).toBeNull();
    field.value = "Half a sentence";
    focused = field;
    send(new Response(HISTORY));
    await wait(10_000);
    expect(news()).toBeNull();
    field.value = "";
    await wait(1500);
    await wait(1500);
    expect(news()?.textContent).toContain("Now. What this server brought.");
  });

  it("leave the arrow keys to whoever is writing, and take them once they open", async () => {
    const items = Array.from({ length: 5 }, (_, i) => `- **Item ${i + 1}.**`);
    comes(`# Changelog\n\n## [0.9.0]\n\n### Added\n\n${items.join("\n")}\n`);
    await open({ seenVersion: "0.8.0" });
    // The history is on its way when they begin to write.
    await wait(1000);
    field.value = "Half a sentence";
    focused = field;
    await wait(10_000);
    expect(asked).toHaveBeenCalledOnce();
    expect(news()).toBeNull();
    await expect(taken("ArrowLeft")).resolves.toBeFalsy();
    field.value = "";
    await wait(1500);
    await wait(1500);
    expect(news()?.textContent).toContain("Item 1.");
    await expect(taken("ArrowRight")).resolves.toBeTruthy();
    expect(news()?.textContent).toContain("Item 5.");
  });

  it("stay for the next opening when the network loses them", async () => {
    asked.mockImplementation(
      async () => await Promise.reject(new TypeError("Failed to fetch"))
    );
    await open({ seenVersion: "0.8.0" });
    await arrive();
    await wait(60_000);
    expect(asked.mock.calls.length).toBeGreaterThan(1);
    expect(news()).toBeNull();
    expect(seen()).toStrictEqual([]);
  });

  it("offer the full notes only of a version whose page is written down", async () => {
    await open({ seenVersion: "0.8.0" });
    await arrive();
    expect(news()).not.toBeNull();
    expect(news()?.querySelector("a")).toBeNull();
    await leave();
    comes(`${HISTORY}\n[0.9.0]: ${PAGE}\n`);
    await open({ seenVersion: "0.8.0" });
    await arrive();
    expect(news()?.querySelector("a")?.getAttribute("href")).toBe(PAGE);
  });

  it("have no way to PopOS's releases in a company's own app, nor has the version that is ready there", async () => {
    comes(`${HISTORY}\n[0.9.0]: ${PAGE}\n`);
    await open({ seenVersion: "0.8.0" });
    const ready = {
      next: "0.10.0",
      status: "ready",
      version: "0.9.0",
    } as const;
    await act(async () => {
      updated({ ...ready, appName: "Acme Works", onReleases: false });
      await Promise.resolve();
    });
    await arrive();
    expect(news()?.textContent).toContain("Now. What this server brought.");
    expect(document.querySelector(".update-note")?.textContent).toContain(
      "Acme Works 0.10.0 is ready"
    );
    const releases = '.whats-new a, .update-note a, a[href*="releases"]';
    expect(document.querySelectorAll(releases)).toHaveLength(0);
    // The same page in PopOS has both.
    await act(async () => {
      updated({ ...ready, onReleases: true });
      await Promise.resolve();
    });
    expect(
      [...document.querySelectorAll(releases)].map((link) =>
        link.getAttribute("href")
      )
    ).toStrictEqual([PAGE.replace("0.9.0", "0.10.0"), PAGE]);
  });
});

// What the sidebar's foot says of the app around the page.
const tells = async (state: UpdateState): Promise<string | undefined> => {
  await act(async () => {
    updated(state);
    await Promise.resolve();
  });
  return document.querySelector(".sidebar__foot .update-note")?.textContent;
};

// Settings, where the app's updates are, don't open on PostgreSQL yet.
describe("a newer desktop app that couldn't be put in, on PostgreSQL", () => {
  const failed = {
    errorKind: "other",
    next: "0.10.0",
    status: "error",
    version: "0.9.0",
  } as const;

  it("is said at the sidebar's foot, with what to do", async () => {
    await open({ language: "pt", seenVersion: "0.9.0" });
    await expect(
      tells({ ...failed, appName: "PopOS", onReleases: true })
    ).resolves.toBe(
      "PopOS 0.10.0 Não deu pra atualizar sozinho. Baixe a versão nova em Releases.Baixar em Releases"
    );
    await expect(
      tells({ ...failed, appName: "Acme Works", onReleases: false })
    ).resolves.toBe(
      "Acme Works 0.10.0 Não deu pra atualizar sozinho. Peça a versão nova a quem te passou este app."
    );
  });

  it("is left out when the app only failed to look, or has no internet", async () => {
    await open({ seenVersion: "0.9.0" });
    await expect(tells(failed)).resolves.toContain("0.10.0");
    await expect(
      tells({ errorKind: "other", status: "error", version: "0.9.0" })
    ).resolves.toBeUndefined();
    await expect(
      tells({ ...failed, errorKind: "offline" })
    ).resolves.toBeUndefined();
  });
});
