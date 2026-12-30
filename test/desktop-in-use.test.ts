// What counts as in sight in the desktop app (docs/postgres-push.md): the page
// on screen in the window the person is in. Behind another window, or
// minimized, Chromium still calls a page visible, so the app says it: which one
// is in use (src/main/servers.ts), and what the page's bridge (WEB in
// src/server/index.ts) tells the server then. And where a click on a notice goes.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SERVER = readFileSync(
  path.join(import.meta.dirname, "../src/server/index.ts"),
  "utf-8"
);
const OPENS = "const WEB = `";
const FROM = SERVER.indexOf(OPENS) + OPENS.length;
const BRIDGE = String(
  // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func, typescript/no-unsafe-call -- reads the template as the server does
  new Function(
    "INSECURE_CONTEXT_SHIM",
    "ACCESS_SHIM",
    "RELOAD_SHIM",
    "version",
    "BOOT_SLOW_MS",
    "changeSpaceUrl",
    `return \`${SERVER.slice(FROM, SERVER.indexOf("\n`\n", FROM))}\``
  )(
    "",
    "const access = { answer: () => false }",
    "const reloader = { nudge() {} }",
    "0.0.0",
    8000,
    ""
  )
);

interface Bridge {
  onNavigate: (hear: (...where: unknown[]) => void) => void;
  onNavigateDocument: (hear: (...where: unknown[]) => void) => void;
  onNavigatePage: (hear: (...where: unknown[]) => void) => void;
  onNavigateWikiChange: (hear: (...where: unknown[]) => void) => void;
  viewing: (id: string | null) => void;
}

const start = async (desktop?: object) => {
  const said: unknown[] = [];
  const hears = new Map<string, (event: { data: string }) => void>();
  const document = Object.assign(new EventTarget(), {
    documentElement: { lang: "en" },
    hasFocus: () => true,
    querySelector: () => null,
    readyState: "complete",
    visibilityState: "visible",
  });
  const window: EventTarget & { tucano?: Bridge } = Object.assign(
    new EventTarget(),
    desktop && { tucanoDesktop: desktop }
  );
  const browser = {
    EventSource: function EventSource() {
      return {
        addEventListener: (
          name: string,
          hear: (event: { data: string }) => void
        ) => {
          hears.set(name, hear);
        },
      };
    },
    document,
    fetch: async (url: string, { body }: { body: string }) => {
      if (url.startsWith("./viewing")) {
        const word: Record<"conversationId" | "hidden", unknown> =
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what the page itself wrote
          JSON.parse(body) as Record<"conversationId" | "hidden", unknown>;
        said.push([word.conversationId, word.hidden]);
      }
      return await Promise.resolve({ ok: true, status: 204 });
    },
    navigator: {},
    setInterval: () => 0,
    setTimeout: () => 0,
    window,
  };
  // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func, typescript/no-unsafe-call -- runs the page's own script, as the browser does
  new Function(...Object.keys(browser), BRIDGE)(...Object.values(browser));
  hears.get("hello")?.({ data: "line" });
  await Promise.resolve();
  const { tucano } = window;
  if (tucano === undefined) {
    throw new Error("The page has no bridge");
  }
  return { document, said, tucano };
};

describe("the conversation a page says it has on screen", () => {
  it("is read in the desktop app only while its window is the one in use", async () => {
    const app: Partial<Record<"answer" | "tell", (front: boolean) => void>> =
      {};
    const { document, said, tucano } = await start({
      front: async () =>
        await new Promise((resolve) => {
          app.answer = resolve;
        }),
      onFront: (hear: (front: boolean) => void) => {
        app.tell = hear;
      },
      onOpen() {},
    });
    tucano.viewing("c1");
    // Not said yet: nothing counts as read before the app answers.
    expect(said).toStrictEqual([["c1", true]]);
    app.answer?.(true);
    await vi.waitFor(() => {
      expect(said.at(-1)).toStrictEqual(["c1", false]);
    });
    app.tell?.(false);
    expect(said.at(-1)).toStrictEqual(["c1", true]);
    app.tell?.(false);
    expect(said).toHaveLength(3);
    app.tell?.(true);
    expect(said.at(-1)).toStrictEqual(["c1", false]);
    Object.assign(document, { visibilityState: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(said.at(-1)).toStrictEqual(["c1", true]);
  });

  it("goes by the page alone in a browser and in an app from before", async () => {
    for (const desktop of [undefined, { onOpen() {} }]) {
      // oxlint-disable-next-line no-await-in-loop -- one page after the other
      const { said, tucano } = await start(desktop);
      tucano.viewing("c1");
      expect(said).toStrictEqual([["c1", false]]);
    }
  });
});

describe("a click on a notice of the desktop app", () => {
  it.each([
    [{ conversationId: "c1", threadId: "t1" }, ["conversation", "c1", "t1"]],
    [{ documentId: "d1", folderId: "f1" }, ["document", "f1", "d1"]],
    [{ changeId: "w1" }, ["change", "w1"]],
    [{ page: "approvals" }, ["page", "approvals"]],
    [{ page: "connectors" }, ["page", "connectors"]],
  ])("opens %o", async (touched, where) => {
    const app: { open?: (to: object) => void } = {};
    const { tucano } = await start({
      onOpen: (hear: (to: object) => void) => {
        app.open = hear;
      },
    });
    const went: unknown[] = [];
    const goes =
      (kind: string) =>
      (...to: unknown[]): void => {
        went.push([kind, ...to]);
      };
    tucano.onNavigate(goes("conversation"));
    tucano.onNavigateDocument(goes("document"));
    tucano.onNavigatePage(goes("page"));
    tucano.onNavigateWikiChange(goes("change"));
    app.open?.(touched);
    expect(went).toStrictEqual([where]);
  });
});

interface Page {
  emit: (event: string) => boolean;
  sent: unknown[][];
}
const { state, views } = vi.hoisted(() => ({
  // The window, and whether its page is still loading.
  state: { focused: true, loading: false, minimized: false, visible: true },
  views: [] as { webContents: Page }[],
}));
vi.mock(import("electron"), async () => {
  const { EventEmitter } = await import("node:events");
  const nothing = vi.fn<() => void>();
  const page = () => {
    const sent: unknown[][] = [];
    // oxlint-disable-next-line unicorn/prefer-event-target -- as Electron's own is
    return Object.assign(new EventEmitter(), {
      close: nothing,
      focus: nothing,
      isDestroyed: () => false,
      isLoading: () => state.loading,
      loadURL: async () => {
        await Promise.resolve();
      },
      send: (...said: unknown[]) => {
        sent.push(said);
      },
      sent,
      setWindowOpenHandler: nothing,
    });
  };
  const electron: unknown = {
    BrowserWindow: {},
    WebContentsView: class {
      webContents = page();
      setBounds = nothing;
      constructor() {
        views.push(this);
      }
    },
    dialog: {},
    session: {
      fromPartition: () => ({
        cookies: { on: nothing, set: nothing },
        setDevicePermissionHandler: nothing,
        setDisplayMediaRequestHandler: nothing,
        setPermissionCheckHandler: nothing,
        setPermissionRequestHandler: nothing,
      }),
    },
    shell: {},
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in for what it uses
  return electron as typeof import("electron");
});
const { Servers } = await import("../src/main/servers");

const saved = (id: string) => ({
  id,
  origin: `https://${id}.example.com`,
  token: "sealed",
});
const IN_USE = {
  focused: true,
  loading: false,
  minimized: false,
  visible: true,
};
// The app's window, in front.
const brought = vi.fn<() => void>();
// What the app said to the page of that server, in the order they were opened.
const sentTo = (n: number, on: string): unknown[] =>
  (views[n]?.webContents.sent ?? [])
    .filter(([channel]) => channel === on)
    .map(([, said]) => said);
const told = (n: number): unknown[] => sentTo(n, "server:front");

describe("the server's page in use", () => {
  let dir = "";
  beforeEach(() => {
    views.length = 0;
    brought.mockClear();
    Object.assign(state, IN_USE);
    dir = mkdtempSync(path.join(tmpdir(), "popos-in-use-"));
    writeFileSync(
      path.join(dir, "servers.json"),
      JSON.stringify([saved("ana"), saved("kobi")])
    );
  });
  afterEach(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  const make = () => {
    const win: unknown = {
      contentView: { addChildView() {}, removeChildView() {} },
      getContentBounds: () => ({ height: 800, width: 1000 }),
      isDestroyed: () => false,
      isFocused: () => state.focused,
      isMinimized: () => state.minimized,
      isVisible: () => state.visible,
      setTitle() {},
      setWindowButtonPosition() {},
    };
    const servers = new Servers({
      // As the app does (src/main/index.ts).
      changed() {
        servers.tellFront();
      },
      dataDir: () => dir,
      seal: (token) => token,
      showLocal: brought,
      unseal: () => "token",
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unsafe-class-instance-assignment -- a stand-in for what it uses
      window: () => win as Electron.BrowserWindow,
    });
    return servers;
  };

  it("is the one on screen, in the window the person is in", async () => {
    const servers = make();
    await servers.show("ana");
    expect([servers.front("ana"), servers.front("kobi")]).toStrictEqual([
      true,
      false,
    ]);
    for (const away of [
      { focused: false },
      { minimized: true },
      { visible: false },
    ]) {
      Object.assign(state, IN_USE);
      expect(servers.front("ana")).toBeTruthy();
      Object.assign(state, away);
      expect(servers.front("ana")).toBeFalsy();
    }
  });

  it("hears it each time that changes, and only then", async () => {
    const servers = make();
    await servers.show("ana");
    servers.tellFront();
    state.focused = false;
    servers.tellFront();
    servers.tellFront();
    state.focused = true;
    servers.tellFront();
    expect(told(0)).toStrictEqual([true, false, true]);
    // Another server on screen: the first one is out of sight.
    await servers.show("kobi");
    expect(told(0)).toStrictEqual([true, false, true, false]);
    expect(told(1).at(-1)).toBeTruthy();
    servers.showLocal();
    expect(told(1).at(-1)).toBeFalsy();
  });

  it("brings the server and what it is about on screen from a click", async () => {
    const servers = make();
    await servers.show("ana");
    await servers.openNote("kobi", {
      body: "",
      documentId: "d1",
      folderId: "f1",
      title: "Pomar",
    });
    expect(servers.summary().find(({ open }) => open)?.id).toBe("kobi");
    expect(sentTo(1, "server:open")).toStrictEqual([
      expect.objectContaining({ documentId: "d1", folderId: "f1" }),
    ]);
    expect(sentTo(0, "server:open")).toStrictEqual([]);
  });

  it("waits for a page that is loading to say where a click goes, with the window brought back", async () => {
    const servers = make();
    state.loading = true;
    state.visible = false;
    await servers.openNote("ana", { body: "", changeId: "w1", title: "Pomar" });
    expect(brought).toHaveBeenCalledOnce();
    expect(sentTo(0, "server:open")).toStrictEqual([]);
    views[0]?.webContents.emit("did-finish-load");
    expect(sentTo(0, "server:open")).toStrictEqual([
      expect.objectContaining({ changeId: "w1" }),
    ]);
  });
});
