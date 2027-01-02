// The camera, the microphone and the screen in the desktop app: only the
// server's own page gets the camera, after the person let that server, once, and
// the screen, which they pick each time.
import { EventEmitter } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pickerPage, pickOf } from "../src/main/screen-picker";
import { L, setLang } from "../src/shared/lang";
import { mediaGiven } from "../src/shared/server-media";
import { latch } from "./helpers/latch";

interface Details {
  isMainFrame: boolean;
  mediaTypes?: string[];
  requestingUrl: string;
}
type Handler = (
  sender: unknown,
  permission: string,
  done: (given: boolean) => void,
  details: Details
) => void;

type Listener = (event: object, ...details: unknown[]) => void;

// A page, as far as these tests go.
const contents = () => {
  const on = vi.fn<(event: string, listener: Listener) => void>();
  return {
    close: vi.fn<() => void>(),
    focus: vi.fn<() => void>(),
    isDestroyed: () => false,
    // It answers at once.
    loadURL: async (url: string): Promise<void> => {
      for (const [event, listener] of on.mock.calls) {
        if (event === "did-navigate") {
          listener({}, url, 200);
        }
      }
      await Promise.resolve();
    },
    on,
    send: vi.fn<(channel: string, said: unknown) => void>(),
    setWindowOpenHandler: vi.fn<() => void>(),
  };
};

interface Source {
  id: string;
  name: string;
  thumbnail: { isEmpty: () => boolean; toJPEG: () => Buffer };
}
const source = (id: string, name: string): Source => ({
  id,
  name,
  thumbnail: { isEmpty: () => false, toJPEG: () => Buffer.from(id) },
});

const fake = vi.hoisted(() => ({
  // Until when the person thinks about it.
  answering: Promise.resolve(),
  asked: [] as string[],
  // The first answers, before those of `says`: which button, how long after the
  // question came up, and what happens as it is taken.
  answers: [] as {
    meanwhile?: () => unknown;
    says: number;
    tookMs: number;
  }[],
  // How each question was put.
  buttons: [] as unknown[],
  // Whether Chromium's process for cameras runs.
  cameraRuns: true,
  handlers: new Map<string, unknown>(),
  // What the person answers, and what the system does.
  says: 0,
  // The screen: what there is to show, the link followed among the choices the
  // person saw, whether the Mac lets the app see it, and what was opened.
  choices: [] as string[],
  follows: "",
  opened: [] as string[],
  // How long the person took over what they read, which nobody waited for.
  passedMs: 0,
  picking: undefined as Promise<void> | undefined,
  screens: [] as unknown[],
  sees: "granted",
  // The servers of the calls it was shown in.
  sharedAt: [] as string[],
  stopped: vi.fn<() => void>(),
  // Each time one is about to be shown, until when, and whether it can be.
  starts: vi.fn<(at: number) => void>(),
  starting: Promise.resolve(),
  shows: true,
  // What was asked of the picker.
  picker: undefined as unknown,
  // How long the choices are up before the person follows one.
  thinksMs: 1000,
  // Until when the system makes the list of what there is to show.
  listing: Promise.resolve(),
  switches: new Map<string, string>(),
  system: true,
  systemAnswering: Promise.resolve(),
  systemAsked: [] as string[],
  views: [] as ReturnType<typeof contents>[],
}));

const realNow = performance.now.bind(performance);
performance.now = () => realNow() + fake.passedMs;
const passes = (ms: number): void => {
  if (vi.isFakeTimers()) {
    vi.advanceTimersByTime(ms);
  } else {
    fake.passedMs += ms;
  }
};

// Hoisted with the mock that uses it.
const { sessionOf } = vi.hoisted(() => ({
  sessionOf: (name: string): unknown => ({
    clearStorageData: async () => {
      await Promise.resolve();
    },
    cookies: { on: vi.fn<() => void>(), set: vi.fn<() => void>() },
    on: vi.fn<() => void>(),
    protocol: {
      handle: (_scheme: string, answer: () => Response): void => {
        fake.handlers.set("choices", answer);
      },
      isProtocolHandled: () => fake.handlers.has("choices"),
      unhandle: (): void => {
        fake.handlers.delete("choices");
      },
    },
    setDevicePermissionHandler: vi.fn<() => void>(),
    setDisplayMediaRequestHandler: (handler: unknown): void => {
      fake.handlers.set(`${name} screen`, handler);
    },
    setPermissionCheckHandler: (handler: unknown): void => {
      fake.handlers.set(`${name} reads`, handler);
    },
    setPermissionRequestHandler: (handler: unknown): void => {
      fake.handlers.set(name, handler);
    },
  }),
}));

vi.mock(import("electron"), () => {
  const sessions = new Map<string, unknown>();
  const electron: unknown = {
    // The one that asks what to show: the person follows a link in it.
    // oxlint-disable-next-line eslint/prefer-arrow-callback -- made with `new`, which an arrow refuses
    BrowserWindow: vi.fn<(asks?: object) => object>(function picker(asks) {
      fake.picker = asks;
      let closed = false;
      const told = new Map<string, (...said: unknown[]) => void>();
      const hears = (event: string, listener: () => void): void => {
        told.set(event, listener);
      };
      return {
        close: () => {
          closed = true;
          told.get("closed")?.();
        },
        isDestroyed: () => false,
        loadURL: async () => {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- kept by the stand-in above
          const answer = fake.handlers.get("choices") as () => Response;
          fake.choices.push(await answer().text());
          await fake.picking;
          const now = vi.spyOn(performance, "now").mockReturnValue(5000);
          const follow = (url: string): void => {
            told.get("will-navigate")?.(
              { preventDefault: vi.fn<() => void>() },
              url
            );
          };
          // Before they come up, and right after.
          follow("https://pick.invalid/0");
          told.get("ready-to-show")?.();
          now.mockReturnValue(5000 + fake.thinksMs);
          follow(fake.follows);
          now.mockRestore();
          // Whoever was too quick gives up.
          if (!closed) {
            follow("https://pick.invalid/cancel");
          }
        },
        once: hears,
        removeMenu: vi.fn<() => void>(),
        show: vi.fn<() => void>(),
        webContents: {
          on: hears,
          setWindowOpenHandler: vi.fn<() => void>(),
        },
      };
    }),
    app: {
      commandLine: {
        appendSwitch: (name: string, value: string): void => {
          fake.switches.set(name, value);
        },
        getSwitchValue: (name: string): string => fake.switches.get(name) ?? "",
      },
      getAppMetrics: () => [
        { pid: 11, type: "Browser" },
        { pid: 12, serviceName: "audio.mojom.AudioService" },
        ...[13, 14].flatMap((pid) =>
          fake.cameraRuns
            ? [{ pid, serviceName: "video_capture.mojom.VideoCaptureService" }]
            : []
        ),
      ],
    },
    WebContentsView: class {
      setBounds = vi.fn<() => void>();
      webContents = contents();
      constructor() {
        fake.views.push(this.webContents);
      }
    },
    desktopCapturer: {
      getSources: async () => {
        await fake.listing;
        return fake.screens;
      },
    },
    dialog: {
      showMessageBox: async (
        _window: unknown,
        { message, ...asks }: { message: string }
      ) => {
        fake.asked.push(message);
        fake.buttons.push(asks);
        await fake.answering;
        const { meanwhile, says, tookMs } = fake.answers.shift() ?? {
          says: fake.says,
          tookMs: 1000,
        };
        passes(tookMs);
        await meanwhile?.();
        return { response: says };
      },
    },
    session: {
      fromPartition: (name: string): unknown => {
        const known = sessions.get(name) ?? sessionOf(name);
        sessions.set(name, known);
        return known;
      },
    },
    shell: {
      openExternal: async (url: string) => {
        fake.opened.push(url);
        await Promise.resolve();
      },
    },
    systemPreferences: {
      askForMediaAccess: async (kind: string) => {
        fake.systemAsked.push(kind);
        await fake.systemAnswering;
        return fake.system;
      },
      getMediaAccessStatus: () => fake.sees,
    },
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in for what servers.ts uses
  return electron as typeof import("electron");
});

// Where what was picked goes, instead of to the page: screen-share.test.ts.
vi.mock(import("../src/main/screen-share"), () => {
  const module: unknown = {
    // oxlint-disable-next-line eslint/prefer-arrow-callback -- made with `new`, which an arrow refuses
    ScreenShare: vi.fn<() => object>(function share() {
      return {
        start: async (picked: unknown, at: string): Promise<unknown> => {
          fake.starts(performance.now());
          await fake.starting;
          if (!fake.shows) {
            throw new Error("The screen took too long");
          }
          fake.sharedAt.push(at);
          return { shows: picked };
        },
        stop: (): void => {
          fake.stopped();
        },
      };
    }),
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in for what servers.ts uses
  return module as typeof import("../src/main/screen-share");
});

const { BrowserWindow } = await import("electron");
const { keepNoCameraList } = await import("../src/main/camera-off");
const { TOO_SOON_MS } = await import("../src/main/server-screen");
const { Servers } = await import("../src/main/servers");

const ANA = "https://ana.example.com";
const BIA = "https://bia.example.com";
// oxlint-disable-next-line unicorn/prefer-event-target -- as Electron's own window is
const ofWindow = new EventEmitter();
const window = Object.assign(new BrowserWindow(), {
  contentView: {
    addChildView: vi.fn<() => void>(),
    removeChildView: vi.fn<() => void>(),
  },
  getContentBounds: () => ({ height: 800, width: 1000 }),
  isDestroyed: vi.fn<() => boolean>(),
  isEnabled: vi.fn<() => boolean>(),
  isFocused: vi.fn<() => boolean>(),
  isMinimized: vi.fn<() => boolean>(),
  isVisible: vi.fn<() => boolean>(),
  on: ofWindow.on.bind(ofWindow),
  once: ofWindow.once.bind(ofWindow),
  removeListener: ofWindow.removeListener.bind(ofWindow),
  setTitle: vi.fn<() => void>(),
  setWindowButtonPosition: vi.fn<() => void>(),
});

let dir = "";
let servers: InstanceType<typeof Servers>;
const showLocal = vi.fn<() => void>();
const file = (): string => path.join(dir, "servers.json");
const open = async (): Promise<void> => {
  fake.handlers.clear();
  fake.views.length = 0;
  servers = new Servers({
    changed: vi.fn<() => void>(),
    dataDir: () => dir,
    seal: (text) => text,
    showLocal,
    unseal: () => "token",
    window: () => window,
  });
  await servers.show("bia");
  await servers.show("ana");
};
// What Electron says of a page.
type Contents = ReturnType<typeof contents> | undefined;
const say = (page: Contents, said: string, ...details: unknown[]): void => {
  for (const [event, listener] of page?.on.mock.calls ?? []) {
    if (event === said) {
      listener({}, ...details);
    }
  }
};
// The person does something in the page on screen, or only moves over it.
const input = (type: string): void => {
  say(fake.views.at(-1), "input-event", { type });
};
// As the app does (src/main/index.ts), and opens it again after.
const closeWindow = (): void => {
  window.isDestroyed.mockReturnValue(true);
  ofWindow.emit("closed");
  servers.windowClosed();
};
const openWindow = (): void => {
  window.isDestroyed.mockReturnValue(false);
  servers.windowOpening();
  input("mouseDown");
};
// Whose camera the bar says is on, and whose yes the menus take back.
const filmed = (): string[] =>
  servers
    .summary()
    .filter(({ camera }) => camera)
    .map(({ id }) => id);
const allowed = (): unknown =>
  servers
    .takeBackMenu()
    .map(({ label, submenu }) => [
      label,
      Array.isArray(submenu) ? submenu.map((one) => one.label) : submenu,
    ]);
const pageOf = (id: string): Contents => fake.views[id === "bia" ? 0 : 1];

async function ask(
  id: string,
  mediaTypes: string[],
  more: Partial<Details> & { sender?: unknown } = {}
): Promise<boolean> {
  const { sender = pageOf(id), ...details } = more;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- kept by the stand-in above
  const handler = fake.handlers.get(`persist:server-${id}`) as Handler;
  // oxlint-disable-next-line promise/avoid-new -- Electron answers by a callback
  return await new Promise((resolve) => {
    handler(sender, "media", resolve, {
      isMainFrame: true,
      mediaTypes,
      requestingUrl: `${id === "ana" ? ANA : BIA}/`,
      ...details,
    });
  });
}

// What a page reads without asking: whether it may, and with that the names of
// what there is. Electron says nothing of the frame where it doesn't know it.
function reads(
  id: string,
  mediaType: string,
  more: {
    isMainFrame?: boolean;
    requestingUrl?: string;
    sender?: unknown;
  } = {}
): boolean {
  const { sender = pageOf(id), ...details } = more;
  const origin = id === "ana" ? ANA : BIA;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- kept by the stand-in above
  const handler = fake.handlers.get(`persist:server-${id} reads`) as (
    sender: unknown,
    permission: string,
    requestingOrigin: string,
    details: object
  ) => boolean;
  return handler(sender, "media", `${origin}/`, {
    isMainFrame: true,
    mediaType,
    requestingUrl: `${origin}/`,
    securityOrigin: `${origin}/`,
    ...details,
  });
}

// As Electron does it: once let, a page that asks to show the screen has the
// choice brought up at once, and one that goes for it by the old way hasn't.
async function askForScreen(
  id: string,
  {
    byItself = false,
    sender = { forcefullyCrashRenderer: vi.fn<() => void>() },
    ...details
  }: Partial<Details> & { byItself?: boolean; sender?: unknown } = {}
): Promise<unknown> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- kept by the stand-in above
  const handler = fake.handlers.get(`persist:server-${id}`) as Handler;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- kept by the stand-in above
  const choice = fake.handlers.get(`persist:server-${id} screen`) as (
    request: object,
    give: (streams: unknown) => void
  ) => void;
  // oxlint-disable-next-line promise/avoid-new -- Electron answers by a callback
  return await new Promise((resolve) => {
    handler(
      sender,
      "media",
      (let_) => {
        if (let_ && !byItself) {
          // Asking for the computer's sound too, which nobody gets.
          choice({ audioRequested: true, videoRequested: true }, resolve);
        } else {
          resolve(let_);
        }
      },
      {
        isMainFrame: true,
        requestingUrl: `${id === "ana" ? ANA : BIA}/`,
        ...details,
      }
    );
  });
}

const { platform } = process;
const on = (value: string): void => {
  Object.defineProperty(process, "platform", { value });
};

beforeEach(async () => {
  setLang("en");
  window.isEnabled.mockReturnValue(true);
  window.isFocused.mockReturnValue(true);
  showLocal.mockReset();
  fake.cameraRuns = true;
  window.isMinimized.mockReturnValue(false);
  window.isVisible.mockReturnValue(true);
  fake.answers.length = 0;
  fake.asked.length = 0;
  fake.buttons.length = 0;
  fake.systemAsked.length = 0;
  fake.answering = Promise.resolve();
  fake.says = 0;
  fake.system = true;
  fake.choices.length = 0;
  fake.follows = "https://pick.invalid/1";
  fake.opened.length = 0;
  fake.picking = undefined;
  fake.sees = "granted";
  fake.sharedAt.length = 0;
  fake.stopped.mockReset();
  fake.starts.mockReset();
  fake.starting = Promise.resolve();
  fake.shows = true;
  fake.thinksMs = 1000;
  fake.listing = Promise.resolve();
  window.isDestroyed.mockReturnValue(false);
  fake.screens = [
    source("screen:1:0", "Entire screen"),
    source("window:7:0", "Payroll & <b>pay</b>"),
  ];
  fake.systemAnswering = Promise.resolve();
  on("linux");
  dir = mkdtempSync(path.join(tmpdir(), "popos-server-media-"));
  writeFileSync(
    file(),
    JSON.stringify([
      { id: "ana", origin: ANA, token: "sealed" },
      { id: "bia", origin: BIA, token: "sealed" },
    ])
  );
  await open();
});

afterEach(() => {
  on(platform);
  rmSync(dir, { force: true, recursive: true });
});

describe("the devices a server's page gets", () => {
  const own = { origin: ANA, own: true };
  const page = { frameUrl: `${ANA}/`, mainFrame: true };

  it("gives its own page both", () => {
    expect(
      mediaGiven({ ...page, types: ["audio", "video"] }, own)
    ).toStrictEqual(["microphone", "camera"]);
  });

  it.each([
    ["a frame inside it", { ...page, mainFrame: false }, own],
    ["an agent's page", { ...page, frameUrl: `${ANA}/preview/5173/` }, own],
    ["any other address", { ...page, frameUrl: `${ANA}/doc/1` }, own],
    ["a window of its own", page, { ...own, own: false }],
  ])("gives %s the microphone, never the camera", (_who, asking, where) => {
    expect(mediaGiven({ ...asking, types: ["audio"] }, where)).toStrictEqual([
      "microphone",
    ]);
    expect(mediaGiven({ ...asking, types: ["video"] }, where)).toStrictEqual(
      []
    );
    expect(
      mediaGiven({ ...asking, types: ["audio", "video"] }, where)
    ).toStrictEqual([]);
  });

  it("gives another address nothing, nor what it doesn't know", () => {
    const other = { ...page, frameUrl: `${BIA}/` };
    expect(mediaGiven({ ...other, types: ["audio"] }, own)).toStrictEqual([]);
    expect(
      mediaGiven({ ...page, frameUrl: "", types: ["audio"] }, own)
    ).toStrictEqual([]);
    expect(mediaGiven({ ...page, types: ["screen"] }, own)).toStrictEqual([]);
  });
});

describe("the question about a server's camera", () => {
  it("is asked once for each server, by its address, and kept", async () => {
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    expect(fake.asked).toStrictEqual(["Let ana.example.com use your camera?"]);
    await open();
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    expect(fake.asked).toHaveLength(1);
    await servers.show("bia");
    await expect(ask("bia", ["video"])).resolves.toBeTruthy();
    expect(fake.asked.at(-1)).toBe("Let bia.example.com use your camera?");
  });

  it("is one, however many times the page asks meanwhile", async () => {
    const both = [ask("ana", ["video"]), ask("ana", ["video"])];
    await expect(Promise.all(both)).resolves.toStrictEqual([true, true]);
    expect(fake.asked).toHaveLength(1);
  });

  // The second click of a double click in the page, say: nobody read it.
  it("comes back after each yes too soon to be about it, and gives the camera for one they read", async () => {
    fake.answers = [
      { says: 0, tookMs: 0 },
      { says: 0, tookMs: 100 },
      { says: 0, tookMs: TOO_SOON_MS },
    ];
    const both = [ask("ana", ["video"]), ask("ana", ["video"])];
    await expect(Promise.all(both)).resolves.toStrictEqual([true, true]);
    const question = "Let ana.example.com use your camera?";
    expect(fake.asked).toStrictEqual([question, question, question]);
    expect(readFileSync(file(), "utf-8")).toContain('"camera": true');
  });

  it("takes a no at any time, also after a yes too soon, which is kept nowhere", async () => {
    fake.answers = [
      { says: 0, tookMs: 100 },
      { says: 1, tookMs: 0 },
    ];
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    expect(fake.asked).toHaveLength(2);
    expect(readFileSync(file(), "utf-8")).not.toContain("camera");
    // It holds until they do something in the page.
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    expect(fake.asked).toHaveLength(2);
    input("mouseDown");
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
  });

  it.each([
    ["is minimized", window.isMinimized, true],
    ["closed", window.isDestroyed, true],
    ["has another question over it, on a Mac", window.isEnabled, false],
  ])(
    "doesn't come back after a yes too soon when the window %s by then, and nobody said no",
    async (_what, says, away) => {
      on("darwin");
      const meanwhile = (): unknown => says.mockReturnValue(away);
      fake.answers = [{ meanwhile, says: 0, tookMs: 100 }];
      await expect(ask("ana", ["video"])).resolves.toBeFalsy();
      expect(fake.asked).toHaveLength(1);
      expect(readFileSync(file(), "utf-8")).not.toContain("camera");
      // It is asked as soon as the window is back.
      says.mockReturnValue(!away);
      await expect(ask("ana", ["video"])).resolves.toBeTruthy();
      expect(fake.asked).toHaveLength(2);
    }
  );

  it("is asked for again after it failed to come back", async () => {
    const meanwhile = vi
      .fn<() => Promise<void>>()
      .mockRejectedValue(new Error("The system has no dialog"));
    fake.answers = [
      { says: 0, tookMs: 100 },
      { meanwhile, says: 0, tookMs: 1000 },
    ];
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    expect(fake.asked).toHaveLength(2);
    expect(readFileSync(file(), "utf-8")).not.toContain("camera");
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    expect(fake.asked).toHaveLength(3);
  });

  it("doesn't come back over another server either", async () => {
    const meanwhile = async (): Promise<void> => {
      await servers.show("bia");
    };
    fake.answers = [{ meanwhile, says: 0, tookMs: 100 }];
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    expect(fake.asked).toHaveLength(1);
    await servers.show("ana");
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    expect(fake.asked).toHaveLength(2);
  });

  it("gives the camera for its own button alone, and no other way of closing it", async () => {
    // One is Esc, the other no button at all.
    for (const says of [1, 2]) {
      fake.says = says;
      // oxlint-disable-next-line no-await-in-loop -- one question after the other
      await expect(ask("ana", ["video"])).resolves.toBeFalsy();
      input("mouseDown");
    }
    expect(fake.buttons[0]).toMatchObject({
      buttons: ["Allow", "Don't allow"],
      cancelId: 1,
      defaultId: 1,
    });
    expect(readFileSync(file(), "utf-8")).not.toContain("camera");
  });

  it("answered no, is asked again only after the person does something there", async () => {
    fake.says = 1;
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    fake.says = 0;
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    input("mouseMove");
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    expect(fake.asked).toHaveLength(1);
    input("mouseDown");
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    expect(fake.asked).toHaveLength(2);
  });

  // The button that asks acts as Enter is let go, and the press before it counts.
  // The end of the press that answered the question doesn't.
  it.each(["keyDown", "rawKeyDown"] as const)(
    "answered no, is asked again after a key goes down there (%s), not as one is let go",
    async (type) => {
      fake.says = 1;
      await expect(ask("ana", ["video"])).resolves.toBeFalsy();
      fake.says = 0;
      input("keyUp");
      await expect(ask("ana", ["video"])).resolves.toBeFalsy();
      expect(fake.asked).toHaveLength(1);
      input(type);
      await expect(ask("ana", ["video"])).resolves.toBeTruthy();
      expect(fake.asked).toHaveLength(2);
    }
  );

  it.each([
    [
      "its page crashed",
      async (): Promise<void> => {
        say(pageOf("ana"), "render-process-gone");
        await servers.show("ana");
      },
    ],
    [
      "the server was paired again",
      async (): Promise<void> => {
        await servers.keep(ANA, "another");
      },
    ],
  ])("answered no after %s, listens to the new page", async (_why, again) => {
    const answer = latch();
    fake.answering = answer.opened;
    fake.says = 1;
    const old = ask("ana", ["video"]);
    await again();
    const sender = fake.views.at(-1);
    expect(sender).not.toBe(pageOf("ana"));
    answer.open();
    await expect(old).resolves.toBeFalsy();
    await expect(ask("ana", ["video"], { sender })).resolves.toBeFalsy();
    expect(fake.asked).toHaveLength(1);
    fake.says = 0;
    input("mouseDown");
    await expect(ask("ana", ["video"], { sender })).resolves.toBeTruthy();
    expect(fake.asked).toHaveLength(2);
  });

  it("is a no when the window closes under it, and is asked again in the next", async () => {
    // Electron never says that a question went with its window.
    fake.answering = latch().opened;
    const asked = ask("ana", ["video"]);
    await vi.waitFor(() => {
      expect(fake.asked).toHaveLength(1);
    });
    closeWindow();
    await expect(asked).resolves.toBeFalsy();
    expect(ofWindow.listenerCount("closed")).toBe(0);
    openWindow();
    fake.answering = Promise.resolve();
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    expect(fake.asked).toHaveLength(2);
    expect(ofWindow.listenerCount("closed")).toBe(0);
  });

  it("answered no for one server, is asked still for another", async () => {
    fake.says = 1;
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    fake.says = 0;
    await servers.show("bia");
    await expect(ask("bia", ["video"])).resolves.toBeTruthy();
    expect(fake.asked).toHaveLength(2);
  });

  it("is one at a time, even when the server changes its own access", async () => {
    const answer = latch();
    fake.answering = answer.opened;
    const first = ask("ana", ["video"]);
    const saved = readFileSync(file(), "utf-8");
    writeFileSync(file(), saved.replaceAll('"sealed"', '"changed"'));
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    expect(fake.asked).toHaveLength(1);
    answer.open();
    await expect(first).resolves.toBeFalsy();
  });

  it("answered after the server was paired again, lets the new access nothing", async () => {
    const answer = latch();
    fake.answering = answer.opened;
    const old = ask("ana", ["video"]);
    await servers.keep(ANA, "another");
    answer.open();
    await expect(old).resolves.toBeFalsy();
    expect(readFileSync(file(), "utf-8")).not.toContain("camera");
    const sender = fake.views.at(-1);
    await expect(ask("ana", ["video"], { sender })).resolves.toBeTruthy();
    expect(fake.asked).toHaveLength(2);
  });

  it("never comes from a server out of sight, nor gives it the camera it may have", async () => {
    await expect(ask("bia", ["video"])).resolves.toBeFalsy();
    expect(fake.asked).toStrictEqual([]);
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    window.isVisible.mockReturnValue(false);
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    window.isVisible.mockReturnValue(true);
    window.isMinimized.mockReturnValue(true);
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    window.isMinimized.mockReturnValue(false);
    await servers.show("bia");
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    await servers.show("ana");
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    expect(fake.asked).toHaveLength(1);
  });

  it("gives no camera to a server the person left before answering", async () => {
    const answer = latch();
    fake.answering = answer.opened;
    const asked = ask("ana", ["video"]);
    await servers.show("bia");
    answer.open();
    await expect(asked).resolves.toBeFalsy();
    // They did say yes to it.
    await servers.show("ana");
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    expect(fake.asked).toHaveLength(1);
  });

  it("is about the camera alone, and the microphone works out of sight too", async () => {
    await expect(ask("ana", ["audio"])).resolves.toBeTruthy();
    await expect(ask("bia", ["audio"])).resolves.toBeTruthy();
    window.isVisible.mockReturnValue(false);
    await expect(ask("ana", ["audio"])).resolves.toBeTruthy();
    expect(fake.asked).toStrictEqual([]);
  });

  it("isn't asked for who may not have it", async () => {
    const inFrame = { isMainFrame: false };
    await expect(ask("ana", ["video"], inFrame)).resolves.toBeFalsy();
    const elsewhere = { sender: contents() };
    await expect(ask("ana", ["video"], elsewhere)).resolves.toBeFalsy();
    expect(fake.asked).toStrictEqual([]);
  });
});

// With the camera on in one server's page.
const closedWithCamera = async (): Promise<void> => {
  await ask("ana", ["video"]);
  servers.windowClosed();
};

describe("the camera when the app's window closes", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    kill.mockReset().mockReturnValue(true);
    vi.spyOn(process, "kill").mockImplementation(kill);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const kill = vi.fn<(pid: number, signal?: number | string) => true>();
  const ended = (): number[] => kill.mock.calls.map(([pid]) => pid);

  it("is off for every page, once each was told, and the sound goes on", async () => {
    await closedWithCamera();
    for (const id of ["ana", "bia"]) {
      expect(pageOf(id)?.send).toHaveBeenCalledWith(
        "server:window-closed",
        null
      );
    }
    expect(ended()).toStrictEqual([]);
    vi.advanceTimersByTime(500);
    expect(ended()).toStrictEqual([13, 14]);
    expect(kill).toHaveBeenLastCalledWith(14, "SIGKILL");
  });

  it("is ended again for as long as there is no window, at no set time", async () => {
    await closedWithCamera();
    const at: number[] = [];
    kill.mockImplementation((pid) => {
      if (pid === 13) {
        at.push(performance.now());
      }
      return true;
    });
    vi.advanceTimersByTime(60_000);
    const gaps = at.slice(1).map((one, i) => one - (at[i] ?? 0));
    expect(Math.max(...gaps.slice(0, 29))).toBeLessThanOrEqual(150);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(15_000);
    expect(new Set(gaps).size).toBeGreaterThan(10);
    expect(at.at(-1)).toBeGreaterThan((at[0] ?? 0) + 40_000);
  });

  it("is ended at once as a window opens, and left alone before anyone can turn it on there", async () => {
    await closedWithCamera();
    servers.windowOpening();
    expect(ended()).toStrictEqual([13, 14]);
    vi.advanceTimersByTime(600);
    expect(ended()).toHaveLength(10);
    vi.advanceTimersByTime(60_000);
    expect(ended()).toHaveLength(10);
    input("mouseDown");
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    servers.windowClosed();
    vi.advanceTimersByTime(500);
    expect(ended()).toHaveLength(12);
  });

  it("is never ended once the person turned it on again, however soon", async () => {
    await closedWithCamera();
    servers.windowOpening();
    input("mouseDown");
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    kill.mockClear();
    vi.advanceTimersByTime(60_000);
    expect(ended()).toStrictEqual([]);
  });

  it("ends nothing where no page ever got a camera", async () => {
    await ask("ana", ["audio"]);
    fake.says = 1;
    await ask("ana", ["video"]);
    servers.windowClosed();
    servers.windowOpening();
    vi.advanceTimersByTime(60_000);
    expect(ended()).toStrictEqual([]);
  });

  it("stays with a process that ended by itself meanwhile", async () => {
    await closedWithCamera();
    kill.mockImplementation(() => {
      throw new Error("ESRCH");
    });
    expect(() => vi.advanceTimersByTime(2000)).not.toThrow();
    expect(ended().length).toBeGreaterThan(4);
  });

  it("isn't given to a server off screen either, once that one is shown again", async () => {
    await servers.show("bia");
    await expect(ask("bia", ["video"])).resolves.toBeTruthy();
    await servers.show("ana");
    servers.windowClosed();
    await servers.show("bia");
    await expect(ask("bia", ["video"])).resolves.toBeFalsy();
  });

  it("isn't on again in the new window before the person does something there", async () => {
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    servers.windowClosed();
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    await expect(ask("ana", ["audio"])).resolves.toBeTruthy();
    input("mouseMove");
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    input("mouseDown");
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    // The yes from before still holds.
    expect(fake.asked).toHaveLength(1);
  });

  it("goes after the screen: first that ends, then every server is held, then the pages know", async () => {
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    const page = pageOf("ana");
    const held = (): boolean =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the stand-in above
      servers.closedSinceCamera(page as unknown as Electron.WebContents);
    const steps: [string, boolean][] = [];
    fake.stopped.mockImplementation(() => {
      steps.push(["the screen", held()]);
    });
    kill.mockImplementation(() => {
      steps.push(["the camera", held()]);
      return true;
    });
    page?.send.mockImplementation(() => {
      steps.push(["the page", held()]);
    });
    servers.windowClosed();
    vi.advanceTimersByTime(500);
    expect(steps.slice(0, 3)).toStrictEqual([
      ["the screen", false],
      ["the page", true],
      ["the camera", true],
    ]);
  });

  it("is remembered as closed until that server gets the camera again, whatever else is done there", async () => {
    const closed = (id: string): boolean =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the stand-in above
      servers.closedSinceCamera(pageOf(id) as unknown as Electron.WebContents);
    await closedWithCamera();
    servers.windowOpening();
    expect([closed("ana"), closed("bia")]).toStrictEqual([true, true]);
    input("mouseDown");
    await expect(ask("ana", ["audio"])).resolves.toBeTruthy();
    expect(closed("ana")).toBeTruthy();
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    expect([closed("ana"), closed("bia")]).toStrictEqual([false, true]);
  });

  it("isn't taken for closed when the person says no to it", async () => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the stand-in above
    const page = pageOf("ana") as unknown as Electron.WebContents;
    expect(servers.closedSinceCamera(page)).toBeFalsy();
    fake.says = 1;
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    expect(servers.closedSinceCamera(page)).toBeFalsy();
    servers.windowClosed();
    input("mouseDown");
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    expect(servers.closedSinceCamera(page)).toBeTruthy();
  });

  it("is found again after: no list of cameras is kept, and what was off stays off", () => {
    fake.switches.set("disable-features", "Another");
    keepNoCameraList();
    expect(fake.switches.get("disable-features")).toBe(
      "Another,MediaDevicesSystemMonitorCaching"
    );
  });
});

describe("what a server's page reads of the camera without asking", () => {
  it("is nothing before the person's yes, and the microphone as ever", async () => {
    expect([reads("ana", "video"), reads("ana", "audio")]).toStrictEqual([
      false,
      true,
    ]);
    await ask("ana", ["video"]);
    expect([reads("ana", "video"), reads("ana", "audio")]).toStrictEqual([
      true,
      true,
    ]);
    // The yes is that server's alone.
    expect([reads("bia", "video"), reads("bia", "audio")]).toStrictEqual([
      false,
      true,
    ]);
    // Out of sight it goes on: its camera does too.
    await servers.show("bia");
    expect(reads("ana", "video")).toBeTruthy();
  });

  it("stays nothing after a no", async () => {
    fake.says = 1;
    await ask("ana", ["video"]);
    expect(reads("ana", "video")).toBeFalsy();
  });

  it.each([
    ["a frame inside it", { isMainFrame: false }],
    ["an agent's page", { requestingUrl: `${ANA}/preview/5173/` }],
    ["nobody in particular", { sender: null }],
    ["a window of its own", { sender: contents() }],
    ["who doesn't say where it is", { requestingUrl: undefined }],
  ])("is nothing for %s, also after the yes", async (_who, more) => {
    await ask("ana", ["video"]);
    expect(reads("ana", "video", more)).toBeFalsy();
  });

  it("isn't given where it isn't said to be the microphone", async () => {
    expect(reads("ana", "unknown")).toBeFalsy();
  });
});

// How often that page was told that its places changed.
const toldPlaces = (id: string): number =>
  pageOf(id)?.send.mock.calls.filter(([channel]) => channel === "server:places")
    .length ?? 0;

describe("the app saying whose camera is on", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    // Its clock goes with it.
    servers.windowClosed();
    vi.useRealTimers();
  });

  it("says it in the bar and in the tray, with another server on screen and with the window hidden", async () => {
    expect([filmed(), servers.camerasOn()]).toStrictEqual([[], []]);
    await ask("ana", ["video"]);
    await servers.show("bia");
    window.isVisible.mockReturnValue(false);
    vi.advanceTimersByTime(60_000);
    expect(filmed()).toStrictEqual(["ana"]);
    expect(servers.camerasOn()).toStrictEqual(["ana.example.com"]);
    expect(servers.camerasMenu().map(({ label }) => label)).toStrictEqual([
      "Camera on at ana.example.com",
    ]);
    servers.cameraSays("ana", false);
    expect([filmed(), servers.camerasMenu()]).toStrictEqual([[], []]);
  });

  it("says each of two", async () => {
    await ask("ana", ["video"]);
    await servers.show("bia");
    await ask("bia", ["video"]);
    expect(filmed()).toStrictEqual(["ana", "bia"]);
    servers.cameraSays("bia", false);
    expect(filmed()).toStrictEqual(["ana"]);
  });

  it("says nothing of a camera the person or the system refused", async () => {
    fake.says = 1;
    await ask("ana", ["video"]);
    expect(filmed()).toStrictEqual([]);
    on("darwin");
    fake.says = 0;
    fake.system = false;
    input("mouseDown");
    await ask("ana", ["video"]);
    expect(filmed()).toStrictEqual([]);
  });

  it("has its bar over a page that fills the window while another server's camera is on", async () => {
    servers.setFace("bia", { name: "Bia" });
    servers.own("bia", true);
    await servers.show("bia");
    const fills = (): boolean | undefined =>
      servers.summary().find(({ id }) => id === "bia")?.own;
    expect([fills(), servers.barOver("bia")]).toStrictEqual([true, false]);
    await servers.show("ana");
    await ask("ana", ["video"]);
    // Away from the screen, its page isn't told of the other one's camera.
    expect([toldPlaces("bia"), servers.barOver("bia")]).toStrictEqual([
      0,
      false,
    ]);
    await servers.show("bia");
    expect(toldPlaces("bia")).toBe(1);
    expect([fills(), servers.barOver("bia")]).toStrictEqual([false, true]);
    servers.cameraSays("ana", false);
    expect([fills(), servers.barOver("bia")]).toStrictEqual([true, false]);
    expect([toldPlaces("bia"), toldPlaces("ana")]).toStrictEqual([2, 0]);
    // Its own camera is said by its own page.
    await ask("bia", ["video"]);
    expect([fills(), servers.barOver("bia")]).toStrictEqual([true, false]);
  });

  it("says no more of a page that crashed or went elsewhere", async () => {
    await ask("ana", ["video"]);
    say(pageOf("ana"), "did-navigate", `${ANA}/`, 200);
    expect(filmed()).toStrictEqual([]);
    await ask("ana", ["video"]);
    say(pageOf("ana"), "render-process-gone");
    expect(filmed()).toStrictEqual([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.views).toHaveLength(3);
    const sender = fake.views.at(-1);
    await ask("ana", ["video"], { sender });
    expect(filmed()).toStrictEqual(["ana"]);
  });

  it("says no more of a server that was forgotten, whose camera goes with its page", async () => {
    // One whose key stays there: nobody is asked to end it.
    writeFileSync(
      file(),
      JSON.stringify([
        { given: true, id: "ana", origin: ANA, token: "sealed" },
        { id: "bia", origin: BIA, token: "sealed" },
      ])
    );
    await open();
    await ask("ana", ["video"]);
    await servers.show("bia");
    expect(servers.camerasOn()).toStrictEqual(["ana.example.com"]);
    await servers.forget("ana", false);
    expect(pageOf("ana")?.close).toHaveBeenCalledOnce();
    expect(servers.camerasOn()).toStrictEqual([]);
  });

  it("says nothing with its window closed", async () => {
    await ask("ana", ["video"]);
    servers.windowClosed();
    expect(filmed()).toStrictEqual([]);
  });
});

describe("the yes to a server's camera, taken back", () => {
  const kill = vi.fn<(pid: number, signal?: number | string) => true>();
  beforeEach(() => {
    vi.useFakeTimers();
    kill.mockReset().mockReturnValue(true);
    vi.spyOn(process, "kill").mockImplementation(kill);
  });
  afterEach(() => {
    servers.windowClosed();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("is offered for the servers that have one, in both menus", async () => {
    expect(allowed()).toStrictEqual([]);
    await ask("ana", ["video"]);
    expect(allowed()).toStrictEqual([
      ["Stop allowing the camera", ["ana.example.com"]],
    ]);
    expect(servers.menu(() => "").at(-1)?.label).toBe(
      "Stop allowing the camera"
    );
    await servers.takeCameraBack("ana");
    expect(allowed()).toStrictEqual([]);
  });

  it("is offered for a yes kept by an app from before", async () => {
    writeFileSync(
      file(),
      JSON.stringify([
        { camera: true, id: "ana", origin: ANA, token: "sealed" },
        { id: "bia", origin: BIA, token: "sealed" },
      ])
    );
    await open();
    expect(allowed()).toStrictEqual([
      ["Stop allowing the camera", ["ana.example.com"]],
    ]);
  });

  it("is how the question says to go back on it", async () => {
    await ask("ana", ["video"]);
    expect(JSON.stringify(fake.buttons[0])).toContain(
      "use “Stop allowing the camera” in the Spaces menu"
    );
  });

  it("has the camera off at once, its voice go on, and the other servers hear nothing", async () => {
    await ask("ana", ["audio", "video"]);
    await servers.takeCameraBack("ana");
    expect(pageOf("ana")?.send).toHaveBeenCalledWith(
      "server:window-closed",
      "camera"
    );
    expect(pageOf("bia")?.send).not.toHaveBeenCalledWith(
      "server:window-closed",
      expect.anything()
    );
    vi.advanceTimersByTime(500);
    expect(kill).toHaveBeenCalledWith(13, "SIGKILL");
    expect(servers.camerasOn()).toStrictEqual([]);
    expect(pageOf("ana")?.close).not.toHaveBeenCalled();
    await expect(ask("ana", ["audio"])).resolves.toBeTruthy();
    expect([reads("ana", "video"), reads("ana", "audio")]).toStrictEqual([
      false,
      true,
    ]);
  });

  it("is asked for again only after the person does something there", async () => {
    await ask("ana", ["video"]);
    await servers.takeCameraBack("ana");
    expect(readFileSync(file(), "utf-8")).not.toContain("camera");
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    expect(fake.asked).toHaveLength(1);
    input("mouseDown");
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    expect(fake.asked).toHaveLength(2);
  });

  it("leaves another server's yes and its camera as they were", async () => {
    await ask("ana", ["video"]);
    await servers.show("bia");
    await ask("bia", ["video"]);
    await servers.takeCameraBack("ana");
    servers.cameraSays("ana", false);
    vi.advanceTimersByTime(10_000);
    expect(kill).not.toHaveBeenCalled();
    expect(servers.camerasOn()).toStrictEqual(["bia.example.com"]);
    await expect(ask("bia", ["video"])).resolves.toBeTruthy();
    expect(fake.asked).toHaveLength(2);
  });

  it("closes a page that goes on with it while another server's is on, and opens it again where it was", async () => {
    await ask("ana", ["video"]);
    await servers.show("bia");
    await ask("bia", ["video"]);
    await servers.takeCameraBack("ana");
    await vi.advanceTimersByTimeAsync(2000);
    expect(pageOf("ana")?.close).toHaveBeenCalledOnce();
    expect(kill).not.toHaveBeenCalled();
    expect(fake.views).toHaveLength(3);
    expect(
      servers.summary().map(({ camera, open: on_ }) => [camera, on_])
    ).toStrictEqual([
      [false, false],
      [true, true],
    ]);
  });

  it("gives no camera that the system was still being asked about", async () => {
    on("darwin");
    await ask("ana", ["video"]);
    const answer = latch();
    fake.systemAnswering = answer.opened;
    const asked = ask("ana", ["video"]);
    await vi.waitFor(() => {
      expect(fake.systemAsked).toHaveLength(2);
    });
    await servers.takeCameraBack("ana");
    answer.open();
    await expect(asked).resolves.toBeFalsy();
  });

  it("is off now, and the person hears that it may come back, when it can't be kept", async () => {
    // Where its words come over the window.
    on("darwin");
    await ask("ana", ["video"]);
    // As with a full disk: the list can't be written.
    mkdirSync(`${file()}.tmp`);
    vi.spyOn(console, "error").mockReturnValue();
    await servers.takeCameraBack("ana");
    vi.advanceTimersByTime(500);
    expect(kill).toHaveBeenCalledWith(13, "SIGKILL");
    expect(fake.asked.at(-1)).toBe(
      "Couldn't stop ana.example.com from using the camera"
    );
  });

  it("does nothing for a server without one", async () => {
    await servers.takeCameraBack("ana");
    await servers.takeCameraBack("nobody");
    vi.advanceTimersByTime(60_000);
    expect(kill).not.toHaveBeenCalled();
    expect(pageOf("ana")?.send).not.toHaveBeenCalledWith(
      "server:window-closed",
      expect.anything()
    );
  });
});

describe("a page that crashes", () => {
  it("is made again with the window left hidden, and without the keyboard taken", async () => {
    window.isVisible.mockReturnValue(false);
    window.isFocused.mockReturnValue(false);
    showLocal.mockReset();
    say(pageOf("ana"), "render-process-gone");
    await vi.waitFor(() => {
      expect(fake.views).toHaveLength(3);
    });
    await wait(0);
    expect(showLocal).not.toHaveBeenCalled();
    expect(fake.views[2]?.focus).not.toHaveBeenCalled();
    expect(servers.summary().find(({ open: on_ }) => on_)?.id).toBe("ana");
  });
});

describe("the page of a server's view", () => {
  it.each([`${ANA}/preview/5173/`, `${ANA}/doc/1`, `${BIA}/`])(
    "gets no camera when it was loaded from %s",
    async (url) => {
      say(pageOf("ana"), "did-navigate", url, 200);
      await expect(ask("ana", ["video"])).resolves.toBeFalsy();
      await expect(ask("ana", ["audio"])).resolves.toBeTruthy();
      expect(fake.asked).toStrictEqual([]);
      say(pageOf("ana"), "did-navigate", `${ANA}/`, 200);
      await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    }
  );
});

describe("what a Mac asks the person", () => {
  beforeEach(() => {
    on("darwin");
  });

  it("comes after the server's question, for each device", async () => {
    await expect(ask("ana", ["audio", "video"])).resolves.toBeTruthy();
    expect(fake.systemAsked).toStrictEqual(["microphone", "camera"]);
  });

  it("refused, is a refusal to the page", async () => {
    fake.system = false;
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    await expect(ask("ana", ["audio"])).resolves.toBeFalsy();
  });

  it("answered with the server out of sight, gives it no camera", async () => {
    const answer = latch();
    fake.systemAnswering = answer.opened;
    const asked = ask("ana", ["video"]);
    await vi.waitFor(() => {
      expect(fake.systemAsked).toStrictEqual(["camera"]);
    });
    await servers.show("bia");
    answer.open();
    await expect(asked).resolves.toBeFalsy();
  });

  it("isn't asked for a server the person refused", async () => {
    fake.says = 1;
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    expect(fake.systemAsked).toStrictEqual([]);
  });
});

// The page of the server, as its session knows it.
const page = (id: string): object =>
  Object.assign(pageOf(id) ?? {}, {
    forcefullyCrashRenderer: vi.fn<() => void>(),
  });

// The app looks again at a busy window ten times a second.
const lookedAgain = async (): Promise<void> => {
  await wait(150);
};

describe("the screen a server's page shows", () => {
  it("is the one the person picks, each time, and never comes with sound", async () => {
    const sender = page("ana");
    await expect(askForScreen("ana", { sender })).resolves.toStrictEqual({
      video: { shows: fake.screens[1] },
    });
    fake.follows = "https://pick.invalid/0";
    await expect(askForScreen("ana", { sender })).resolves.toStrictEqual({
      video: { shows: fake.screens[0] },
    });
    expect(fake.choices).toHaveLength(2);
    expect(fake.choices[0]).toContain("ana.example.com");
    expect(fake.sharedAt).toStrictEqual(["ana.example.com", "ana.example.com"]);
  });

  it("isn't picked by a click or a key meant for what was there before", async () => {
    fake.thinksMs = 600;
    await expect(
      askForScreen("ana", { sender: page("ana") })
    ).resolves.toBeNull();
    expect(fake.sharedAt).toStrictEqual([]);
  });

  it("is picked in a page without a script, whose pictures are gone after", async () => {
    await askForScreen("ana", { sender: page("ana") });
    expect(fake.picker).toMatchObject({
      webPreferences: { javascript: false, sandbox: true },
    });
    expect(fake.handlers.has("choices")).toBeFalsy();
  });

  it("is told to the person when it couldn't be shown", async () => {
    fake.shows = false;
    const sender = page("ana");
    await expect(askForScreen("ana", { sender })).resolves.toBeNull();
    expect(fake.asked).toStrictEqual(["Couldn't share what you picked"]);
    // Nothing to do there first: they didn't cancel.
    fake.shows = true;
    await expect(askForScreen("ana", { sender })).resolves.not.toBeNull();
  });

  it.each([
    ["couldn't be shown", "linux", "Couldn't share what you picked"],
    ["is hidden by the Mac", "darwin", "The Mac doesn't let"],
  ])(
    "can be asked for again when the window closes as they are told that it %s",
    async (_what, system, told) => {
      on(system);
      fake.shows = false;
      fake.sees = "denied";
      const sender = page("ana");
      // Electron never says that a question went with its window.
      fake.answering = latch().opened;
      const asked = askForScreen("ana", { sender });
      await vi.waitFor(() => {
        expect(fake.asked).toStrictEqual([expect.stringContaining(told)]);
      });
      closeWindow();
      await expect(asked).resolves.toBeNull();
      expect(fake.opened).toStrictEqual([]);
      expect(ofWindow.listenerCount("closed")).toBe(0);
      openWindow();
      fake.shows = true;
      fake.sees = "granted";
      await expect(askForScreen("ana", { sender })).resolves.not.toBeNull();
    }
  );

  it("brings up no choice once the window closed as the list was made", async () => {
    const list = latch();
    fake.listing = list.opened;
    const sender = page("ana");
    const asked = askForScreen("ana", { sender });
    closeWindow();
    list.open();
    await expect(asked).resolves.toBeNull();
    expect(fake.choices).toStrictEqual([]);
    openWindow();
    await expect(askForScreen("ana", { sender })).resolves.not.toBeNull();
  });

  it("brings up no choice that the page didn't ask to have", async () => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- kept by the stand-in above
    const choice = fake.handlers.get("persist:server-ana screen") as (
      request: object,
      give: (streams: unknown) => void
    ) => void;
    const given = vi.fn<(streams: unknown) => void>();
    choice({ videoRequested: true }, given);
    await vi.waitFor(() => {
      expect(given).toHaveBeenCalledOnce();
    });
    expect(given).toHaveBeenCalledWith(null);
    expect(fake.choices).toStrictEqual([]);
  });

  it.each([
    ["cancels", "https://pick.invalid/cancel"],
    ["follows what isn't a choice", "https://pick.invalid/9"],
  ])("is none when the person %s", async (_what, follows) => {
    fake.follows = follows;
    await expect(
      askForScreen("ana", { sender: page("ana") })
    ).resolves.toBeNull();
    // The page doesn't bring the choice up again before they do something there.
    fake.follows = "https://pick.invalid/1";
    await expect(
      askForScreen("ana", { sender: page("ana") })
    ).resolves.toBeNull();
    expect(fake.choices).toHaveLength(1);
    input("mouseDown");
    await expect(
      askForScreen("ana", { sender: page("ana") })
    ).resolves.not.toBeNull();
  });

  it("has one choice open at a time, and no question over it", async () => {
    const picks = latch();
    fake.picking = picks.opened;
    const sender = page("ana");
    const first = askForScreen("ana", { sender });
    await expect(askForScreen("ana", { sender })).resolves.toBeNull();
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    expect(fake.asked).toStrictEqual([]);
    picks.open();
    await expect(first).resolves.not.toBeNull();
    expect(fake.choices).toHaveLength(1);
    // Nor a choice over the question.
    const answer = latch();
    fake.answering = answer.opened;
    const question = ask("ana", ["video"]);
    await expect(askForScreen("ana", { sender })).resolves.toBeNull();
    answer.open();
    await expect(question).resolves.toBeTruthy();
    expect(fake.choices).toHaveLength(1);
  });

  it("lets the camera be asked for while it is about to be shown, as ever", async () => {
    const shown = latch();
    fake.starting = shown.opened;
    const sender = page("ana");
    const before = performance.now();
    const first = askForScreen("ana", { sender });
    await vi.waitFor(() => {
      expect(fake.starts).toHaveBeenCalledOnce();
    });
    window.isVisible.mockReturnValue(false);
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    window.isVisible.mockReturnValue(true);
    expect(fake.asked).toStrictEqual([]);
    // Their no, given at once, holds until they do something there.
    fake.answers = [{ says: 1, tookMs: 0 }];
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    // Not right under the click that picked it, which may be the first of two.
    expect(performance.now() - before).toBeGreaterThan(TOO_SOON_MS - 10);
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    expect(fake.asked).toHaveLength(1);
    input("mouseDown");
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    expect(fake.asked).toHaveLength(2);
    // Another screen isn't chosen before this one is shown.
    await expect(askForScreen("ana", { sender })).resolves.toBeNull();
    expect(fake.choices).toHaveLength(1);
    shown.open();
    await expect(first).resolves.toStrictEqual({
      video: { shows: fake.screens[1] },
    });
    expect(fake.starts).toHaveBeenCalledOnce();
  });

  it("has the question about the camera come back too, after a yes too soon", async () => {
    const shown = latch();
    fake.starting = shown.opened;
    const first = askForScreen("ana", { sender: page("ana") });
    await vi.waitFor(() => {
      expect(fake.starts).toHaveBeenCalledOnce();
    });
    fake.answers = [{ says: 0, tookMs: 100 }];
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    expect(fake.asked).toHaveLength(2);
    shown.open();
    await expect(first).resolves.not.toBeNull();
  });

  it.each([
    ["is out of sight", window.isVisible],
    ["has another question over it, on a Mac", window.isEnabled],
  ])(
    "brings no question about the camera when the window %s by then",
    async (_what, says) => {
      on("darwin");
      const shown = latch();
      fake.starting = shown.opened;
      const first = askForScreen("ana", { sender: page("ana") });
      await vi.waitFor(() => {
        expect(fake.starts).toHaveBeenCalledOnce();
      });
      // Right after they picked, however busy this computer.
      const [[at] = [0]] = fake.starts.mock.calls;
      const now = vi.spyOn(performance, "now").mockReturnValue(at);
      const camera = ask("ana", ["video"]);
      now.mockRestore();
      says.mockReturnValue(false);
      await expect(camera).resolves.toBeFalsy();
      expect(fake.asked).toStrictEqual([]);
      // Nobody said no: it is asked as soon as the window is back.
      says.mockReturnValue(true);
      await expect(ask("ana", ["video"])).resolves.toBeTruthy();
      shown.open();
      await expect(first).resolves.not.toBeNull();
    }
  );

  it("is said to have failed only after the question to restart, on a Mac", async () => {
    on("darwin");
    const failed = latch();
    fake.starting = failed.opened;
    fake.shows = false;
    const first = askForScreen("ana", { sender: page("ana") });
    await vi.waitFor(() => {
      expect(fake.starts).toHaveBeenCalledOnce();
    });
    window.isEnabled.mockReturnValue(false);
    failed.open();
    await lookedAgain();
    expect(fake.asked).toStrictEqual([]);
    window.isEnabled.mockReturnValue(true);
    await expect(first).resolves.toBeNull();
    expect(fake.asked).toStrictEqual(["Couldn't share what you picked"]);
  });

  it("is said to have failed only after the question about the camera, and under no other", async () => {
    const [failed, answer, read] = [latch(), latch(), latch()];
    fake.starting = failed.opened;
    fake.shows = false;
    fake.answering = answer.opened;
    const first = askForScreen("ana", { sender: page("ana") });
    await vi.waitFor(() => {
      expect(fake.starts).toHaveBeenCalledOnce();
    });
    const camera = ask("ana", ["video"]);
    failed.open();
    await vi.waitFor(
      () => {
        expect(fake.asked).toHaveLength(1);
      },
      { timeout: 5000 }
    );
    await wait(50);
    const asksForCamera = L("main.servers.letItUseTheCamera", {
      server: "ana.example.com",
    });
    expect(fake.asked).toStrictEqual([asksForCamera]);
    fake.answering = read.opened;
    answer.open();
    await expect(camera).resolves.toBeTruthy();
    const told = [asksForCamera, "Couldn't share what you picked"];
    await vi.waitFor(() => {
      expect(fake.asked).toStrictEqual(told);
    });
    await servers.show("bia");
    await expect(ask("bia", ["video"])).resolves.toBeFalsy();
    expect(fake.asked).toStrictEqual(told);
    read.open();
    await expect(first).resolves.toBeNull();
    await expect(ask("bia", ["video"])).resolves.toBeTruthy();
  });

  it("isn't given to a server the person left while they picked", async () => {
    const picks = latch();
    fake.picking = picks.opened;
    const asked = askForScreen("ana", { sender: page("ana") });
    await servers.show("bia");
    picks.open();
    await expect(asked).resolves.toBeNull();
    expect(fake.sharedAt).toStrictEqual([]);
  });

  it("is none for who may not have it, whom nobody is asked about", async () => {
    const sender = page("ana");
    const refused = [
      askForScreen("ana", { isMainFrame: false, sender }),
      askForScreen("ana", { requestingUrl: `${ANA}/preview/5173/`, sender }),
      askForScreen("ana", { requestingUrl: `${BIA}/`, sender }),
      // A window of its own, with the server's address.
      askForScreen("ana"),
    ];
    await expect(Promise.all(refused)).resolves.toStrictEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(fake.choices).toStrictEqual([]);
  });

  it("isn't asked about by a server out of sight", async () => {
    await expect(
      askForScreen("bia", { sender: page("bia") })
    ).resolves.toBeNull();
    window.isVisible.mockReturnValue(false);
    await expect(
      askForScreen("ana", { sender: page("ana") })
    ).resolves.toBeNull();
    expect(fake.choices).toStrictEqual([]);
  });

  it("is never the first there is, whatever a Linux session says of itself", async () => {
    vi.stubEnv("XDG_SESSION_TYPE", "wayland");
    fake.follows = "https://pick.invalid/cancel";
    await expect(
      askForScreen("ana", { sender: page("ana") })
    ).resolves.toBeNull();
    expect(fake.choices).toHaveLength(1);
    vi.unstubAllEnvs();
  });

  it("closes a page that goes for it by itself, and only that one", async () => {
    const complaint = vi.spyOn(console, "error").mockReturnValue();
    const sender = page("ana");
    await askForScreen("ana", { sender });
    expect(
      Reflect.get(sender, "forcefullyCrashRenderer")
    ).not.toHaveBeenCalled();
    await askForScreen("ana", { byItself: true, sender });
    expect(
      Reflect.get(sender, "forcefullyCrashRenderer")
    ).toHaveBeenCalledOnce();
    expect(complaint).toHaveBeenCalledOnce();
    complaint.mockRestore();
  });

  it("waits, on a Mac, for the person to let the app see it", async () => {
    on("darwin");
    fake.sees = "denied";
    const sender = page("ana");
    await expect(askForScreen("ana", { sender })).resolves.toBeNull();
    expect(fake.opened).toStrictEqual([
      expect.stringContaining("Privacy_ScreenCapture"),
    ]);
    fake.says = 1;
    input("mouseDown");
    await expect(askForScreen("ana", { sender })).resolves.toBeNull();
    expect(fake.asked).toHaveLength(2);
    expect(fake.opened).toHaveLength(1);
    expect(fake.choices).toStrictEqual([]);
    fake.sees = "granted";
    input("mouseDown");
    await expect(askForScreen("ana", { sender })).resolves.toStrictEqual({
      video: { shows: fake.screens[1] },
    });
  });
});

const LINK = `popos://connect?url=https%3A%2F%2Fcy.example.com&invite=${"c".repeat(32)}`;
const question = (): string =>
  L("main.servers.connectToTheTucanoAtName", { name: "cy.example.com" });

describe("a question about connecting to a server", () => {
  it("has no camera or screen asked for behind it on a Mac", async () => {
    on("darwin");
    const sender = page("ana");
    window.isEnabled.mockReturnValue(false);
    await expect(ask("ana", ["video"])).resolves.toBeFalsy();
    await expect(askForScreen("ana", { sender })).resolves.toBeNull();
    expect(fake.asked).toStrictEqual([]);
    expect(fake.choices).toStrictEqual([]);
    // Nobody said no: once answered, both are asked for as ever.
    window.isEnabled.mockReturnValue(true);
    await expect(askForScreen("ana", { sender })).resolves.not.toBeNull();
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
  });

  it("changes nothing for them elsewhere, where it isn't over the window", async () => {
    window.isEnabled.mockReturnValue(false);
    await expect(ask("ana", ["video"])).resolves.toBeTruthy();
    const sender = page("ana");
    await expect(askForScreen("ana", { sender })).resolves.not.toBeNull();
  });

  it("waits on a Mac for the choice of a screen, which isn't up yet", async () => {
    on("darwin");
    const list = latch();
    fake.listing = list.opened;
    const shows = askForScreen("ana", { sender: page("ana") });
    fake.says = 1;
    const connects = servers.openLink(LINK);
    await lookedAgain();
    expect(fake.asked).toStrictEqual([]);
    list.open();
    await expect(shows).resolves.not.toBeNull();
    await connects;
    expect(fake.asked).toStrictEqual([question()]);
  });

  it("waits on a Mac for what they picked to be shown, or they may hear that it failed", async () => {
    on("darwin");
    const shown = latch();
    fake.starting = shown.opened;
    const shows = askForScreen("ana", { sender: page("ana") });
    await vi.waitFor(() => {
      expect(fake.starts).toHaveBeenCalledOnce();
    });
    fake.says = 1;
    const connects = servers.openLink(LINK);
    await lookedAgain();
    expect(fake.asked).toStrictEqual([]);
    shown.open();
    await expect(shows).resolves.not.toBeNull();
    await connects;
    expect(fake.asked).toStrictEqual([question()]);
  });

  it("waits on a Mac for its own question about the camera", async () => {
    on("darwin");
    const answer = latch();
    fake.answering = answer.opened;
    const camera = ask("ana", ["video"]);
    const connects = servers.openLink(LINK);
    await lookedAgain();
    expect(fake.asked).toHaveLength(1);
    answer.open();
    await expect(camera).resolves.toBeTruthy();
    fake.says = 1;
    await connects;
    expect(fake.asked).toStrictEqual([expect.any(String), question()]);
  });
});

describe("the choices of what to show", () => {
  it("shows a window's title as it is, whatever its program wrote", () => {
    const html = pickerPage("ana.example.com", [
      { name: '<script>1</script> & "co"', screen: false },
      {
        name: "Entire screen",
        picture: "data:image/jpeg;base64,eA==",
        screen: true,
      },
    ]);
    const { document } = parseHTML(html);
    const links = [...document.querySelectorAll("li a")];
    expect(document.querySelector("script")).toBeNull();
    // The screens first, each one by its place in the list.
    expect(
      links.map((a) => [a.getAttribute("href"), a.textContent])
    ).toStrictEqual([
      ["https://pick.invalid/1", "Whole screen"],
      ["https://pick.invalid/0", '<script>1</script> & "co"'],
    ]);
  });

  it("tells the screens apart by a number, when there are more", () => {
    const html = pickerPage("ana.example.com", [
      { name: "Screen 1", screen: true },
      { name: "Payroll", screen: false },
      { name: "Screen 2", screen: true },
    ]);
    const { document } = parseHTML(html);
    expect(
      [...document.querySelectorAll("li")].map((one) => one.textContent)
    ).toStrictEqual(["Screen 1", "Screen 2", "Payroll"]);
  });

  it("hears only its own links", () => {
    expect(pickOf("https://pick.invalid/12")).toBe(12);
    expect(pickOf("https://pick.invalid/cancel")).toBe("cancel");
    for (const other of [
      "https://pick.invalid/",
      "https://pick.invalid/1/2",
      "https://pick.invalid/-1",
      "https://pick.invalid.example.com/1",
      "https://ana.example.com/1",
    ]) {
      expect(pickOf(other)).toBeUndefined();
    }
  });
});
