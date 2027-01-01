// The desktop app from its entry (src/main/index.ts), as far as its window goes:
// what closing it, hiding it and opening it again tell the servers' pages. And
// how such a page hears of it (src/preload/server.ts). And who hears of a newer
// version of the app, and may have it ask to restart.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setImmediate, setTimeout } from "node:timers/promises";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { UpdateState } from "../src/shared/types";

const fake = vi.hoisted(() => ({
  // The questions the app put to the person, and what answers the open one.
  answer: (_button: number): void => undefined,
  asked: [] as string[],
  // What the servers call when which one is on screen changes.
  changed: (): void => undefined,
  exposed: new Map<string, object>(),
  // What the app answers a page's questions with.
  handled: new Map<string, (event: object, sent?: unknown) => unknown>(),
  // What the app does with what a page only tells it.
  heard: new Map<string, (event: object, said?: unknown) => unknown>(),
  installed: vi.fn<() => void>(),
  // What a server's page asked the app, and what it only told it.
  invoked: [] as unknown[][],
  sentByPage: [] as unknown[][],
  // The links it was asked to connect with, and how.
  paired: [] as unknown[][],
  // What the app's own page was sent, and what the servers' pages were.
  sent: [] as unknown[][],
  told: [] as unknown[][],
  update: undefined as unknown,
  updated: (_state: unknown): void => undefined,
  // Whether the window closed since the server last got the camera.
  closedSince: false,
  // Whose camera is on, what the pages said of theirs, and who may have one.
  cameras: [] as string[],
  cameraSaid: [] as unknown[][],
  // The server whose page has the app's bar over it meanwhile.
  barred: undefined as string | undefined,
  mayFilm: [] as string[],
  // The tray: the picture it has, and what it says.
  tray: { marked: false, menu: [] as string[], tip: "" },
  // Whether the window is in front of the person, and the servers they were
  // taken to, or the app's own page.
  seen: true,
  went: [] as string[],
  // Whose page is the one in use, and each time the pages were told of it.
  front: undefined as string | undefined,
  fronts: [] as string[],
  // The system's notifications, and where a click on one led.
  notified: [] as { click: () => void; silent: boolean; title: string }[],
  opened: [] as unknown[][],
  servers: ["ana"],
  // Whether a question is over the window.
  covered: false,
  said: [] as string[],
  switches: [] as string[],
}));

type Changed = (state: unknown) => void;

// Takes any call, and answers with itself.
const { anything, telling } = vi.hoisted(() => ({
  anything: (): object => {
    const all: object = new Proxy(vi.fn<() => void>(), {
      apply: () => all,
      construct: () => all,
      get: (_target, name) => (name === "then" ? undefined : all),
    });
    return all;
  },
  // Something that says when things happen to it, as Electron's do.
  telling: () => {
    const heard: [string, (...said: unknown[]) => void][] = [];
    const on = (
      event: string,
      listener: (...said: unknown[]) => void
    ): void => {
      heard.push([event, listener]);
    };
    return {
      on,
      once: on,
      removeListener: (_event: string, listener: unknown): void => {
        heard.splice(
          heard.findIndex(([, one]) => one === listener),
          1
        );
      },
      say: (event: string, said: unknown = null): void => {
        for (const [name, listener] of heard) {
          if (name === event) {
            listener({}, said);
          }
        }
      },
    };
  },
}));

const app = telling();
const updater = telling();
const page = telling();
const windows: (ReturnType<typeof telling> & { webContents: object })[] = [];
vi.mock(import("electron"), () => {
  const rest = anything();
  Object.assign(app, {
    commandLine: {
      appendSwitch: (name: string, value: string) => {
        fake.switches.push(`${name}=${value}`);
      },
      getSwitchValue: () => "",
      hasSwitch: () => true,
    },
    getAppPath: () => process.cwd(),
    getPreferredSystemLanguages: () => ["en"],
    getVersion: () => "1.0.0",
    isPackaged: false,
    isReady: () => true,
    quit: vi.fn<() => void>(),
    requestSingleInstanceLock: () => true,
    setAboutPanelOptions: vi.fn<() => void>(),
    setAppUserModelId: vi.fn<() => void>(),
    setName: vi.fn<() => void>(),
    whenReady: async () => {
      await Promise.resolve();
    },
  });
  const electron: unknown = {
    // oxlint-disable-next-line eslint/prefer-arrow-callback -- made with `new`, which an arrow refuses
    BrowserWindow: vi.fn<() => object>(function made() {
      const one = {
        ...telling(),
        getNormalBounds: () => ({}),
        isDestroyed: () => false,
        isFullScreen: () => false,
        isEnabled: () => !fake.covered,
        isMaximized: () => false,
        loadURL: async () => {
          await Promise.resolve();
        },
        webContents: {
          ...telling(),
          focus: vi.fn<() => void>(),
          mainFrame: { url: "popos://desktop/connect" },
          send: (...said: unknown[]) => fake.sent.push(said),
          setWindowOpenHandler: vi.fn<() => void>(),
        },
      };
      windows.push(one);
      return one;
    }),
    Menu: {
      buildFromTemplate: (items: { label?: string; type?: string }[]) =>
        items.map(({ label, type }) => label ?? type ?? ""),
      setApplicationMenu: vi.fn<() => void>(),
    },
    Notification: class {
      static readonly isSupported = (): boolean => true;
      readonly #heard = new Map<string, (said: object) => void>();
      constructor({ silent, title }: { silent: boolean; title: string }) {
        fake.notified.push({
          click: () => this.#heard.get("click")?.({}),
          silent,
          title,
        });
      }
      close(): void {
        this.#heard.clear();
      }
      on(event: string, listener: (said: object) => void): void {
        this.#heard.set(event, listener);
      }
      show(): void {
        this.#heard.get("show")?.({});
      }
    },
    // oxlint-disable-next-line eslint/prefer-arrow-callback -- made with `new`, which an arrow refuses
    Tray: vi.fn<() => object>(function made() {
      return {
        on: vi.fn<() => void>(),
        removeAllListeners: vi.fn<() => void>(),
        setContextMenu: (menu: string[]) => {
          fake.tray.menu = menu;
        },
        setImage: ({ marked }: { marked: boolean }) => {
          fake.tray.marked = marked;
        },
        setToolTip: (tip: string) => {
          fake.tray.tip = tip;
        },
      };
    }),
    app,
    autoUpdater: updater,
    clipboard: rest,
    contextBridge: {
      exposeInMainWorld: (name: string, given: object) => {
        fake.exposed.set(name, given);
      },
    },
    dialog: {
      showMessageBox: async (
        _window: object,
        { message }: { message: string }
      ) =>
        await new Promise((resolve) => {
          fake.asked.push(message);
          fake.answer = (response) => {
            resolve({ response });
          };
        }),
    },
    ipcMain: {
      handle: (channel: string, answer: (event: object) => unknown) => {
        fake.handled.set(channel, answer);
      },
      on: (channel: string, does: (event: object) => unknown) => {
        fake.heard.set(channel, does);
      },
    },
    ipcRenderer: {
      ...page,
      send: (...said: unknown[]) => fake.sentByPage.push(said),
      invoke: async (channel: string, ...said: unknown[]) => {
        fake.invoked.push([channel, ...said]);
        return await Promise.resolve(
          channel === "server:closed-since-camera" && fake.closedSince
        );
      },
    },
    nativeImage: {
      createFromBitmap: () => ({ marked: true }),
      createFromBuffer: () => ({ marked: false }),
      createFromPath: () => ({
        resize: ({ height, width }: { height: number; width: number }) => ({
          marked: false,
          toBitmap: () => Buffer.alloc(height * width * 4),
          toPNG: () => Buffer.alloc(0),
        }),
      }),
    },
    powerMonitor: rest,
    protocol: rest,
    safeStorage: rest,
    screen: { getAllDisplays: () => [] },
    session: rest,
    shell: rest,
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in for what the entry uses
  return electron as typeof import("electron");
});
vi.mock(import("../src/main/servers"), () => {
  const servers: unknown = {
    BUTTONS_IN_BAR: { x: 0, y: 0 },
    // oxlint-disable-next-line eslint/prefer-arrow-callback -- made with `new`, which an arrow refuses
    Servers: vi.fn<(does: { changed: () => void }) => object>(function made({
      changed,
    }) {
      fake.changed = changed;
      return {
        barOver: (id: string) => fake.barred === id,
        cameraSays: (...said: unknown[]) => fake.cameraSaid.push(said),
        camerasMenu: () =>
          fake.cameras.map((id) => ({ label: `Camera: ${id}` })),
        camerasOn: () => fake.cameras,
        closedSinceCamera: () => fake.closedSince,
        face: vi.fn<() => void>(),
        front: (id: string) => fake.front === id,
        list: () => [{ id: "ana" }],
        menu: () => [],
        pair: (...given: unknown[]) => {
          fake.paired.push(given);
          return "cancelled";
        },
        place: vi.fn<() => void>(),
        quit: () => fake.said.push("quitting"),
        restore: vi.fn<() => void>(),
        seen: (id: string) => fake.seen && id === "ana",
        show: async (id: string) => {
          fake.went.push(id);
          await Promise.resolve();
        },
        showLocal: () => fake.went.push("here"),
        takeBackMenu: () =>
          fake.mayFilm.length > 0 ? [{ label: "Take it back" }] : [],
        openNote: async (...given: unknown[]) => {
          await Promise.resolve();
          fake.opened.push(given);
        },
        serverOf: (_page: unknown, url: string) =>
          url === "https://ana.example.com/" ? "ana" : undefined,
        summary: () =>
          fake.servers.map((id) => ({ id, name: `${id}.example` })),
        tellFront: () => fake.fronts.push(fake.front ?? "none"),
        tell: (...said: unknown[]) => fake.told.push(said),
        windowClosed: () => fake.said.push("closed"),
        windowOpening: () => fake.said.push("opening"),
        // Off the Mac, the tray's menu lists the servers too.
        windowsMenu: () => [],
      };
    }),
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in for what the entry uses
  return servers as typeof import("../src/main/servers");
});
vi.mock(import("../src/main/updates"), () => {
  const updates: unknown = {
    // oxlint-disable-next-line eslint/prefer-arrow-callback -- made with `new`, which an arrow refuses
    Updates: vi.fn<(changed: Changed) => object>(function made(changed) {
      fake.updated = changed;
      return {
        get: () => fake.update,
        install: fake.installed,
        start: vi.fn<() => void>(),
      };
    }),
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in for what the entry uses
  return updates as typeof import("../src/main/updates");
});

let dir = "";
beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "popos-app-window-"));
  vi.stubEnv("TUCANO_DATA", dir);
  Object.assign(app, { setPath: vi.fn<() => void>() });
  await import("../src/main/index");
  await setTimeout(0);
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { force: true, recursive: true });
});

// What a server's page does with the app.
const inPage = async (what: string, ...said: unknown[]): Promise<unknown> => {
  await import("../src/preload/server");
  const given = fake.exposed.get("tucanoDesktop");
  const does: unknown = given && Reflect.get(given, what);
  if (typeof does !== "function") {
    throw new TypeError(`The page has no ${what}`);
  }
  return Reflect.apply(does, given, said);
};

// A server's page, once it listens.
const listening = async () => {
  const off = vi.fn<() => void>();
  const stop = await inPage("onWindowClosed", off);
  return {
    off,
    stop: () => {
      if (typeof stop === "function") {
        Reflect.apply(stop, undefined, []);
      }
    },
  };
};

describe("the app's window", () => {
  it("tells the servers when its window closes and before it opens again, and nothing when it only hides", () => {
    expect(windows).toHaveLength(1);
    expect(fake.said).toStrictEqual(["opening"]);
    for (const event of ["hide", "minimize", "blur"]) {
      windows[0]?.say(event);
    }
    expect(fake.said).toStrictEqual(["opening"]);
    const fronts = fake.fronts.length;
    windows[0]?.say("closed");
    expect(fake.fronts.length - fronts).toBe(1);
    expect(fake.said).toStrictEqual(["opening", "closed"]);
    app.say("activate");
    expect(windows).toHaveLength(2);
    expect(fake.said).toStrictEqual(["opening", "closed", "opening"]);
  });

  it("has Chromium keep no list of cameras, which would end empty with them off", () => {
    expect(fake.switches).toContain(
      "disable-features=MediaDevicesSystemMonitorCaching"
    );
  });

  it("lets a server's page hear that the window closed, until it stops listening", async () => {
    const { off, stop } = await listening();
    expect(off).not.toHaveBeenCalled();
    page.say("server:window-closed");
    expect(off).toHaveBeenCalledOnce();
    stop();
    page.say("server:window-closed");
    expect(off).toHaveBeenCalledOnce();
  });

  it("says whether it closed since the camera to a server's own page, and never a no to another", () => {
    fake.closedSince = true;
    const askedBy = (url: string): unknown => {
      const mainFrame = { url };
      return fake.handled.get("server:closed-since-camera")?.({
        sender: { mainFrame },
        senderFrame: mainFrame,
      });
    };
    expect(askedBy("https://ana.example.com/")).toBeTruthy();
    fake.closedSince = false;
    expect(askedBy("https://ana.example.com/")).toBeFalsy();
    expect(askedBy("https://elsewhere.example.com/")).toBeTruthy();
  });

  it("tells the pages which one is in use each time that may have changed", async () => {
    // The app tells the pages a turn later (setImmediate), and turns come in the
    // order they were asked for: what earlier cases left waiting is told first.
    await setImmediate();
    const before = fake.fronts.length;
    const last = windows.at(-1);
    for (const event of [
      "focus",
      "blur",
      "show",
      "hide",
      "minimize",
      "restore",
    ]) {
      last?.say(event);
    }
    await setImmediate();
    expect(fake.fronts.length - before).toBe(6);
    // Another server on screen, or none.
    fake.changed();
    expect(fake.fronts.length - before).toBe(7);
  });

  it("says whether it is the one in use to a server's own page alone", () => {
    fake.front = "ana";
    const ask = (url: string): unknown => {
      const mainFrame = { url };
      return fake.handled.get("server:front")?.({
        sender: { mainFrame },
        senderFrame: mainFrame,
      });
    };
    expect(ask("https://ana.example.com/")).toBeTruthy();
    expect(ask("https://elsewhere.example.com/")).toBeFalsy();
    // Nor to a frame inside that page, though it is of the same address.
    expect(
      fake.handled.get("server:front")?.({
        sender: { mainFrame: { url: "https://ana.example.com/" } },
        senderFrame: { url: "https://ana.example.com/" },
      })
    ).toBeFalsy();
    fake.front = undefined;
    expect(ask("https://ana.example.com/")).toBeFalsy();
  });

  it("shows a server's notice as the app's, with its address when there are more, and opens that server", async () => {
    fake.notified.length = 0;
    const tell = async (
      url: string,
      note: object,
      frame?: object
    ): Promise<unknown> => {
      const mainFrame = { url };
      return await fake.handled.get("server:tell")?.(
        { sender: { mainFrame }, senderFrame: frame ?? mainFrame },
        note
      );
    };
    const note = {
      again: true,
      body: "b",
      conversationId: "c1",
      tag: "message:c1",
      title: "Pomar",
    };
    await expect(tell("https://ana.example.com/", note)).resolves.toBe("shown");
    fake.servers = ["ana", "kobi"];
    await tell("https://ana.example.com/", { ...note, tag: "message:c2" });
    fake.servers = ["ana"];
    expect(fake.notified.map(({ title }) => title)).toStrictEqual([
      "Pomar",
      "ana.example · Pomar",
    ]);
    fake.notified[0]?.click();
    await vi.waitFor(() => {
      expect(fake.opened).toStrictEqual([["ana", note]]);
    });
    // Not from elsewhere, from a frame in the page, or with nothing to say.
    await expect(tell("https://elsewhere.example.com/", note)).resolves.toBe(
      "unknown"
    );
    await expect(
      tell("https://ana.example.com/", note, {
        url: "https://ana.example.com/",
      })
    ).resolves.toBe("unknown");
    await expect(tell("https://ana.example.com/", {})).resolves.toBe("unknown");
    expect(fake.notified).toHaveLength(2);
  });

  it("sounds again for a server the person was on since, also when they only changed servers", async () => {
    fake.notified.length = 0;
    const mainFrame = { url: "https://ana.example.com/" };
    const tell = async (): Promise<unknown> =>
      await fake.handled.get("server:tell")?.(
        { sender: { mainFrame }, senderFrame: mainFrame },
        { again: false, body: "b", tag: "message:c9", title: "Pomar" }
      );
    await tell();
    await tell();
    fake.front = "ana";
    fake.changed();
    fake.front = undefined;
    await tell();
    expect(fake.notified.map(({ silent }) => silent)).toStrictEqual([
      false,
      true,
      false,
    ]);
  });

  it("gives a server's page what it shows a notice with", async () => {
    fake.invoked.length = 0;
    const note = { body: "b", tag: "message:c1", title: "Pomar" };
    await inPage("tell", note);
    await inPage("front");
    expect(fake.invoked).toStrictEqual([
      ["server:tell", note],
      ["server:front"],
    ]);
    const hear = vi.fn<(front: unknown) => void>();
    await inPage("onFront", hear);
    expect(hear).not.toHaveBeenCalled();
    page.say("server:front", true);
    page.say("server:front", false);
    expect(hear.mock.calls).toStrictEqual([[true], [false]]);
  });

  it("lets a server's page ask that, and says nothing of it unasked", async () => {
    fake.closedSince = true;
    const { off, stop } = await listening();
    await expect(inPage("windowClosed")).resolves.toBeTruthy();
    expect(off).not.toHaveBeenCalled();
    stop();
    fake.closedSince = false;
    await expect(inPage("windowClosed")).resolves.toBeFalsy();
  });
});

// What a page tells the app, from the server's own address or from elsewhere.
const tells = (
  channel: string,
  said: unknown,
  {
    frame,
    url = "https://ana.example.com/",
  }: { frame?: object; url?: string } = {}
): void => {
  const mainFrame = { url };
  fake.heard.get(channel)?.(
    { sender: { mainFrame }, senderFrame: frame ?? mainFrame },
    said
  );
};

describe("a server's page that wants another place", () => {
  beforeEach(() => {
    fake.went.length = 0;
    fake.seen = true;
  });

  it("goes there from the menu in front of the person", () => {
    tells("server:go", { id: "kobi", kind: "server" });
    tells("server:go", { kind: "connect" });
    expect(fake.went).toStrictEqual(["kobi", "here"]);
  });

  it("brings back no window that is hidden or minimized", () => {
    fake.seen = false;
    tells("server:go", { id: "ana", kind: "server" });
    tells("server:go", { kind: "connect" });
    expect(fake.went).toStrictEqual([]);
  });
});

// The tray drawn again, as the servers change, on that system.
const inTray = (platform: string): void => {
  const real = process.platform;
  Object.defineProperty(process, "platform", { value: platform });
  fake.changed();
  Object.defineProperty(process, "platform", { value: real });
};

describe("the app saying that a camera is on", () => {
  afterEach(() => {
    fake.cameras = [];
    fake.mayFilm = [];
    fake.barred = undefined;
    inTray("linux");
  });

  it("tells only the page under the app's bar that a Mac's buttons aren't over it", () => {
    const real = process.platform;
    Object.defineProperty(process, "platform", { value: "darwin" });
    const mainFrame = { url: "https://ana.example.com/" };
    const places = (): unknown =>
      fake.handled.get("server:places")?.({
        sender: { mainFrame },
        senderFrame: mainFrame,
      });
    try {
      fake.changed();
      const told = fake.told.length;
      const before = places();
      fake.barred = "kobi";
      fake.cameras = ["kobi.example"];
      fake.changed();
      expect(places()).toStrictEqual(before);
      expect(before).toMatchObject({ windowButtons: true });
      fake.barred = "ana";
      fake.changed();
      expect(places()).toMatchObject({ windowButtons: false });
      // What changed is for that page alone (servers.ts tells it).
      expect(
        fake.told.slice(told).filter(([channel]) => channel === "server:places")
      ).toStrictEqual([]);
    } finally {
      Object.defineProperty(process, "platform", { value: real });
    }
  });

  it("hears it from a server's own page, and from nobody else", () => {
    fake.cameraSaid.length = 0;
    tells("server:camera", true);
    tells("server:camera", false);
    expect(fake.cameraSaid).toStrictEqual([
      ["ana", true],
      ["ana", false],
    ]);
    tells("server:camera", "false");
    tells("server:camera", undefined);
    tells("server:camera", false, { url: "https://elsewhere.example.com/" });
    tells("server:camera", false, {
      frame: { url: "https://ana.example.com/" },
    });
    expect(fake.cameraSaid).toHaveLength(2);
  });

  it.each(["darwin", "linux", "win32"])(
    "marks its picture in the tray and says whose it is, and takes it out after (%s)",
    (platform) => {
      inTray(platform);
      const [name] = fake.tray.tip.split("\n");
      expect(fake.tray).toMatchObject({ marked: false, tip: name });
      fake.cameras = ["ana.example", "kobi.example"];
      inTray(platform);
      expect(fake.tray).toMatchObject({
        marked: true,
        tip: `${name}\nCamera on at ana.example\nCamera on at kobi.example`,
      });
      fake.cameras = [];
      inTray(platform);
      expect(fake.tray).toMatchObject({ marked: false, tip: name });
    }
  );

  it("says it first in the tray's menu, which takes a yes back too", () => {
    inTray("linux");
    const before = fake.tray.menu;
    expect(before.join("")).not.toMatch(/Camera|Take it back/u);
    fake.cameras = ["ana"];
    fake.mayFilm = ["ana"];
    inTray("linux");
    expect(fake.tray.menu.slice(0, 2)).toStrictEqual([
      "Camera: ana",
      "separator",
    ]);
    expect(fake.tray.menu).toContain("Take it back");
  });

  it("lets a server's page say it, and hear that its yes was taken back", async () => {
    fake.sentByPage.length = 0;
    await inPage("cameraOn", true);
    expect(fake.sentByPage).toStrictEqual([["server:camera", true]]);
    const { off, stop } = await listening();
    page.say("server:window-closed", "camera");
    expect(off).toHaveBeenLastCalledWith("camera");
    page.say("server:window-closed", null);
    expect(off).toHaveBeenLastCalledWith(undefined);
    stop();
  });
});

const CONNECT = "popos://desktop/connect";
const ANA = "https://ana.example.com/";
interface Asker {
  sender: object;
  senderFrame: object;
}
// A page of its own, at an address.
const at = (url: string): Asker => {
  const mainFrame = { url };
  return { sender: { mainFrame }, senderFrame: mainFrame };
};
// The app's own page, as it is in the window: at its address, or where it went.
const ownPage = (url = CONNECT): Asker => {
  const sender = windows.at(-1)?.webContents ?? {};
  const senderFrame = { url };
  Object.assign(sender, { mainFrame: senderFrame });
  return { sender, senderFrame };
};
// Everyone else who might ask as the app's own page does.
const others: [string, () => Asker][] = [
  ["a server's page", () => at(ANA)],
  ["another page at that address", () => at(CONNECT)],
  [
    "a page inside the app's own",
    () => ({ ...ownPage(), senderFrame: { url: CONNECT } }),
  ],
  ["the app's window at another address", () => ownPage(ANA)],
];

const now = (state: Partial<UpdateState>): void => {
  fake.update = { version: "1.0.0", ...state };
  fake.updated(fake.update);
};
const reads = (who: Asker): unknown =>
  fake.handled.get("connect:update")?.(who);
const asks = (who: Asker, channel = "connect:update-install"): void => {
  fake.heard.get(channel)?.(who);
};
const answers = async (button: number): Promise<void> => {
  fake.answer(button);
  await setTimeout(0);
};
const [RESTART, LATER] = [0, 1];

describe("a newer version of the app", () => {
  beforeEach(() => {
    now({ next: "2.0.0", status: "ready" });
    fake.asked.length = 0;
    fake.sent.length = 0;
    fake.told.length = 0;
    fake.installed.mockClear();
  });

  it("is said to the page on screen as it changes, and read by the app's own page whenever it opens", () => {
    now({ next: "2.0.0", percent: 40, status: "downloading" });
    expect(fake.sent).toStrictEqual([["connect:update"]]);
    expect(fake.told).toStrictEqual([["server:update", fake.update]]);
    expect(reads(ownPage())).toStrictEqual({
      progress: "40%",
      text: "Downloading Plik 2.0.0…",
    });
  });

  it.each(others)(
    "isn't told to %s that asks as the app's own does",
    (_, who) => {
      expect(reads(who())).toBeNull();
    }
  );

  it.each(others)("asks nothing when %s wants the restart", (_, who) => {
    asks(who());
    expect(fake.asked).toStrictEqual([]);
  });

  it.each([
    ["the app's own page", "connect:update-install", ownPage],
    ["a server's page", "server:update-install", () => at(ANA)],
  ])(
    "goes in only after the person says so, asked by %s",
    async (_, channel, who) => {
      asks(who(), channel);
      expect(fake.asked).toStrictEqual(["Restart to install Plik 2.0.0?"]);
      expect(fake.installed).not.toHaveBeenCalled();
      await answers(LATER);
      expect(fake.installed).not.toHaveBeenCalled();
      asks(who(), channel);
      await answers(RESTART);
      expect(fake.installed).toHaveBeenCalledOnce();
    }
  );

  it("asks one question at a time, whoever wants the restart", async () => {
    asks(ownPage());
    asks(ownPage());
    asks(at(ANA), "server:update-install");
    expect(fake.asked).toHaveLength(1);
    await answers(LATER);
    asks(ownPage());
    expect(fake.asked).toHaveLength(2);
    await answers(LATER);
  });

  it.each([
    ["darwin", 0],
    ["linux", 1],
    ["win32", 1],
  ])(
    "on %s, with a question about a server over the window, asks %i times",
    async (value, times) => {
      const { platform } = process;
      Object.defineProperty(process, "platform", { value });
      fake.covered = true;
      asks(ownPage());
      fake.covered = false;
      Object.defineProperty(process, "platform", { value: platform });
      expect(fake.asked).toHaveLength(times);
      await answers(LATER);
      // Not taken as asked, either: it comes when wanted again.
      asks(ownPage());
      expect(fake.asked).toHaveLength(times + 1);
      await answers(LATER);
    }
  );

  it("asks again after the window closed under the question, which nobody then answers", async () => {
    asks(ownPage());
    expect(fake.asked).toHaveLength(1);
    windows.at(-1)?.say("closed");
    app.say("activate");
    await setTimeout(0);
    expect(fake.installed).not.toHaveBeenCalled();
    asks(ownPage());
    expect(fake.asked).toHaveLength(2);
    await answers(RESTART);
    expect(fake.installed).toHaveBeenCalledOnce();
  });

  it("tells the servers that the app quits before its windows close for it", () => {
    fake.said.length = 0;
    updater.say("before-quit-for-update");
    windows.at(-1)?.say("closed");
    expect(fake.said).toStrictEqual(["quitting", "closed"]);
    app.say("activate");
  });

  it("asks nothing before it is ready", () => {
    now({ next: "2.0.0", percent: 99, status: "downloading" });
    asks(ownPage());
    expect(fake.asked).toStrictEqual([]);
  });

  it("gives a server's page nothing beyond what it had", async () => {
    await import("../src/preload/server");
    await import("../src/preload/connect");
    const names = (bridge: string): string[] =>
      Object.keys(fake.exposed.get(bridge) ?? {}).filter((name) =>
        /update/iu.test(name)
      );
    expect(names("tucanoDesktop")).toStrictEqual([
      "updateState",
      "onUpdate",
      "checkUpdates",
      "installUpdate",
    ]);
    expect(names("tucanoConnect")).toStrictEqual([
      "update",
      "onUpdate",
      "installUpdate",
    ]);
    const channels = [...fake.handled.keys(), ...fake.heard.keys()];
    expect(channels.filter((name) => /update/u.test(name))).toStrictEqual([
      "server:update-state",
      "connect:update",
      "server:update-check",
      "server:update-install",
      "connect:update-install",
    ]);
  });
});

describe("a link pasted on the app's own page", () => {
  // Its server may be asked for its name, which no other link lets the app do
  // before the yes (said-name.test.ts).
  it("is taken as the person's, and from another page not at all", async () => {
    const pair = async (from: Asker): Promise<unknown> =>
      await fake.handled.get("connect:pair")?.(from, "popos://connect");
    await expect(pair(ownPage())).resolves.toStrictEqual({
      result: "cancelled",
    });
    await expect(pair(at(ANA))).resolves.toStrictEqual({ result: "invalid" });
    expect(fake.paired).toStrictEqual([["popos://connect", true, "person"]]);
  });
});
