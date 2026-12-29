// The two items of the desktop app's Servers menu that ask something
// (src/main/menu-key.ts, through src/main/servers.ts and src/main/questions.ts),
// chosen by an Enter that is still down, by a short one and by a click. The keys
// here are the ones that Electron tells the app of as they get to its pages, and
// the dialogs stay open until a test answers them. The clock is the test's.
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { L } from "../src/shared/lang";
import { latch } from "./helpers/latch";

const ELECTRON = "electron";
interface Asks {
  defaultId?: number;
  message: string;
}
// oxlint-disable-next-line unicorn/prefer-event-target -- as Electron's own pages are
class Page extends EventEmitter {
  isGone = false;
  close = (): void => {
    this.isGone = true;
  };
  focus = vi.fn<() => void>();
  isDestroyed = (): boolean => this.isGone;
  loadURL = vi.fn<() => Promise<void>>().mockResolvedValue();
  setWindowOpenHandler = vi.fn<() => void>();
}
const { showMessageBox, signOut, views } = vi.hoisted(() => ({
  showMessageBox: vi.fn<(...given: unknown[]) => Promise<unknown>>(),
  signOut: vi.fn<(origin: string, key: string) => Promise<boolean>>(),
  views: [] as unknown[],
}));
const nothing = vi.fn<() => void>();
// oxlint-disable-next-line func-style -- made with new
function ServerView(): object {
  const webContents = new Page();
  views.push(webContents);
  return { setBounds: nothing, webContents };
}
vi.doMock(ELECTRON, () => ({
  WebContentsView: ServerView,
  dialog: { showMessageBox },
  session: {
    fromPartition: () => ({
      clearStorageData: nothing,
      cookies: { on: nothing, set: nothing },
      setDevicePermissionHandler: nothing,
      setDisplayMediaRequestHandler: nothing,
      setPermissionCheckHandler: nothing,
      setPermissionRequestHandler: nothing,
    }),
  },
}));
vi.mock(import("../src/main/said-name"), () => ({
  saidName: async () => await Promise.resolve("Somewhere"),
}));
vi.mock(import("../src/main/sign-out"), () => ({ signOut }));
const { Servers } = await import("../src/main/servers");
type List = InstanceType<typeof Servers>;

const linkTo = (origin: string): string =>
  `popos://connect?url=${encodeURIComponent(origin)}&invite=${"c".repeat(32)}`;
const LINK = linkTo("https://new.example.com");
const [YES, NO] = [0, 1];
// What a key held down takes to repeat, and then between two repeats.
const FIRST = 500;
const NEXT = 33;
// With nothing heard for that long, the key was let go.
const QUIET = 200;
const MOST = 10_000;
// What Electron says of who chose an item: anything but a mouse button is an
// accelerator to it.
const BY_KEY = { triggeredByAccelerator: true };
const BY_CLICK = { triggeredByAccelerator: false };

interface Dialog extends Asks {
  answer: (response: number) => void;
}
let dialogs: Dialog[] = [];
let dir = "";
let page = new Page();
let copied = LINK;
const invited = vi.fn<(origin: string, code: string) => Promise<void>>();
const servers = (): List => {
  // oxlint-disable-next-line unicorn/prefer-event-target -- as Electron's own window is
  const window = Object.assign(new EventEmitter(), {
    contentView: { addChildView: nothing, removeChildView: nothing },
    getContentBounds: () => ({ height: 800, width: 1000 }),
    isDestroyed: () => false,
    isEnabled: () => true,
    isVisible: () => true,
    setTitle: nothing,
    setWindowButtonPosition: nothing,
    webContents: page,
  });
  return new Servers({
    changed: nothing,
    dataDir: () => dir,
    invited,
    seal: (text) => text,
    showLocal: nothing,
    unseal: (sealed) => sealed,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as far as the menu and a question go
    window: () => window as unknown as BrowserWindow,
  });
};
const choose = (list: List, label: string, event: object): void => {
  const items = list
    .menu(() => copied)
    .flatMap((item) => [
      item,
      ...(Array.isArray(item.submenu) ? item.submenu : []),
    ]);
  const { click }: { click?: unknown } = {
    ...items.findLast((item) => item.label === label),
  };
  if (typeof click !== "function") {
    throw new TypeError(`The menu has no ${label}`);
  }
  Reflect.apply(click, undefined, [{}, undefined, event]);
};
const passes = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};
// A key held down is heard again. Whether the page never gets it.
const again = async (on: Page, key = "Enter"): Promise<boolean> => {
  const preventDefault = vi.fn<() => void>();
  on.emit(
    "before-input-event",
    { preventDefault },
    { isAutoRepeat: true, key, type: "keyDown" }
  );
  await passes(0);
  return preventDefault.mock.calls.length > 0;
};
// The same, for that long. Whether the page got none of it.
const holds = async (on: Page, ms: number): Promise<boolean> => {
  let isKept = true;
  for (let at = 0; at < ms; at += NEXT) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await passes(NEXT);
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    isKept = (await again(on)) && isKept;
  }
  return isKept;
};
const answers = async (response: number): Promise<void> => {
  dialogs.at(-1)?.answer(response);
  await passes(0);
};
const messages = (): string[] => dialogs.map(({ message }) => message);
const listeners = (on = page): number => on.listenerCount("before-input-event");

const system = process.platform;
const runOn = (value: NodeJS.Platform): void => {
  Object.defineProperty(process, "platform", { value });
};
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "popos-menu-key-"));
  writeFileSync(
    path.join(dir, "servers.json"),
    JSON.stringify([
      { id: "s1", origin: "https://known.example.com", token: "key" },
    ])
  );
  copied = LINK;
  dialogs = [];
  page = new Page();
  views.length = 0;
  invited.mockReset().mockResolvedValue();
  signOut.mockReset().mockResolvedValue(true);
  showMessageBox.mockReset().mockImplementation(async (...given) => {
    const { open, opened } = latch();
    let response = NO;
    dialogs.push({
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what the app calls it with
      ...(given.at(-1) as Asks),
      answer: (button) => {
        response = button;
        open();
      },
    });
    await opened;
    return { response };
  });
  vi.useFakeTimers({ toFake: ["clearTimeout", "performance", "setTimeout"] });
});
afterEach(() => {
  runOn(system);
  vi.useRealTimers();
  rmSync(dir, { force: true, recursive: true });
});

const CONNECTS = {
  asks: L("main.servers.connectToTheTucanoAtName", { name: "new.example.com" }),
  item: L("main.servers.connectWithTheCopiedLink"),
};
const FORGETS = {
  asks: L("main.servers.forgetTheTucanoAtServername", {
    serverName: "known.example.com",
  }),
  item: "known.example.com",
};
const onEach = (platforms: NodeJS.Platform[]) =>
  platforms.flatMap((platform) =>
    [CONNECTS, FORGETS].map((item) => ({ ...item, platform }))
  );

describe.each(onEach(["linux", "win32"]))(
  "on $platform, the question of $item in the menu",
  ({ asks, item, platform }) => {
    beforeEach(() => {
      runOn(platform);
    });

    it("comes back once an Enter held down is let go, if that key said no", async () => {
      choose(servers(), item, BY_KEY);
      await passes(FIRST);
      expect(messages()).toStrictEqual([asks]);
      await answers(NO);
      // Held still, and no page gets it.
      await expect(holds(page, 1100)).resolves.toBeTruthy();
      await passes(QUIET - 1);
      expect(messages()).toStrictEqual([asks]);
      await passes(1);
      expect(messages()).toStrictEqual([asks, asks]);
      expect(dialogs.map(({ defaultId }) => defaultId)).toStrictEqual([NO, NO]);
      // Read now: the no is the person's.
      await answers(NO);
      await passes(MOST);
      expect(messages()).toHaveLength(2);
      expect(listeners()).toBe(0);
    });

    it("comes back again when it came back with the key still down", async () => {
      choose(servers(), item, BY_KEY);
      await passes(FIRST);
      await answers(NO);
      await holds(page, 300);
      // The computer is slow, and the key seems let go.
      await passes(QUIET);
      expect(messages()).toHaveLength(2);
      await answers(NO);
      await holds(page, 300);
      await passes(QUIET);
      expect(messages()).toStrictEqual([asks, asks, asks]);
    });

    it.each([
      ["a short Enter", BY_KEY],
      ["a click", BY_CLICK],
    ])("comes at once with %s, and its no counts", async (_how, by) => {
      choose(servers(), item, by);
      await passes(0);
      expect(messages()).toStrictEqual([asks]);
      expect(listeners()).toBe(0);
      await answers(NO);
      await passes(QUIET);
      expect(listeners()).toBe(0);
      await passes(MOST);
      expect(messages()).toStrictEqual([asks]);
    });

    it("takes the no of another Enter, also one held down", async () => {
      choose(servers(), item, BY_KEY);
      await passes(2000);
      await answers(NO);
      // The shortest time that Windows waits before a key repeats.
      await passes(250);
      await expect(again(page)).resolves.toBeFalsy();
      await passes(MOST);
      expect(messages()).toStrictEqual([asks]);
    });

    it("takes the no of an Esc held down", async () => {
      choose(servers(), item, BY_KEY);
      await passes(FIRST);
      await answers(NO);
      await expect(again(page, "Escape")).resolves.toBeFalsy();
      await passes(MOST);
      expect(messages()).toStrictEqual([asks]);
    });

    it("ends with a no when the key is never let go", async () => {
      choose(servers(), item, BY_KEY);
      await passes(FIRST);
      await answers(NO);
      await holds(page, MOST);
      expect(messages()).toStrictEqual([asks]);
      // The keys are the page's again.
      expect(listeners()).toBe(0);
      await expect(again(page)).resolves.toBeFalsy();
      await passes(MOST);
      expect(messages()).toStrictEqual([asks]);
    });

    it("comes back the same with a server's page on screen", async () => {
      const list = servers();
      await list.show("s1");
      const [shown] = views;
      if (!(shown instanceof Page)) {
        throw new TypeError("No page of a server");
      }
      choose(list, item, BY_KEY);
      await passes(FIRST);
      await answers(NO);
      await expect(holds(shown, 1100)).resolves.toBeTruthy();
      await passes(QUIET);
      expect(messages()).toStrictEqual([asks, asks]);
      expect(listeners(shown)).toBe(0);
    });

    it("doesn't come back in an app that quits with the key still down", async () => {
      const list = servers();
      choose(list, item, BY_KEY);
      await passes(FIRST);
      await answers(NO);
      await holds(page, 300);
      list.quit();
      await passes(MOST);
      expect(messages()).toStrictEqual([asks]);
    });

    it("has no other question between the two times it comes", async () => {
      const list = servers();
      choose(list, item, BY_KEY);
      await passes(FIRST);
      void list.openLink(linkTo("https://other.example.com"));
      await answers(NO);
      await holds(page, 1100);
      expect(messages()).toStrictEqual([asks]);
      await passes(QUIET);
      expect(messages()).toStrictEqual([asks, asks]);
      await answers(NO);
      await passes(QUIET);
      expect(messages()).toHaveLength(3);
      expect(messages()[2]).toBe(
        L("main.servers.connectToTheTucanoAtName", {
          name: "other.example.com",
        })
      );
    });
  }
);

describe("the menu's items that ask something", () => {
  beforeEach(() => {
    runOn("linux");
  });

  it("take a yes at once", async () => {
    const list = servers();
    choose(list, CONNECTS.item, BY_KEY);
    await passes(700);
    await answers(YES);
    expect(invited).toHaveBeenCalledOnce();
    choose(list, FORGETS.item, BY_KEY);
    await passes(700);
    await answers(YES);
    expect(signOut).toHaveBeenCalledOnce();
    expect(listeners()).toBe(0);
  });

  it("say again that nothing copied connects, if the key closed that", async () => {
    copied = "something else";
    choose(servers(), CONNECTS.item, BY_KEY);
    await passes(FIRST);
    const [notice] = messages();
    await answers(0);
    await holds(page, 1100);
    await passes(QUIET);
    expect(messages()).toStrictEqual([notice, notice]);
    await answers(0);
    await passes(MOST);
    expect(messages()).toHaveLength(2);
  });

  // Enter doesn't press a button that is also the one to cancel there.
  it.each([CONNECTS, FORGETS])(
    "take a no at once on a Mac: $item",
    async ({ asks, item }) => {
      runOn("darwin");
      choose(servers(), item, BY_KEY);
      await passes(0);
      await answers(NO);
      expect(listeners()).toBe(0);
      await expect(again(page)).resolves.toBeFalsy();
      await passes(MOST);
      expect(messages()).toStrictEqual([asks]);
    }
  );
});

describe("a question that didn't come from the menu", () => {
  it.each<{ brings: (list: List) => void; way: string }>([
    {
      brings: (list) => {
        void list.forget("s1", true);
      },
      way: "Forget on the connection page",
    },
    {
      brings: (list) => {
        void list.pair(LINK, true, "person");
      },
      way: "a pasted link",
    },
    {
      brings: (list) => {
        void list.openLink(LINK);
      },
      way: "a link the system hands over",
    },
  ])("takes a no at once: $way", async ({ brings }) => {
    runOn("linux");
    brings(servers());
    await passes(0);
    await answers(NO);
    expect(listeners()).toBe(0);
    await passes(MOST);
    expect(messages()).toHaveLength(1);
  });
});
