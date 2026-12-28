// The questions and the notices about the servers in the desktop app
// (src/main/questions.ts, through src/main/servers.ts): one at a time, each
// with a time of its own, and on a Mac over the app's window, where they don't
// stop the app. The dialogs here stay open until a test answers them.
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { L } from "../src/shared/lang";
import { signInReturnLink } from "../src/shared/sign-in-return";
import { latch } from "./helpers/latch";

const ELECTRON = "electron";
interface Asks {
  buttons?: string[];
  cancelId?: number;
  defaultId?: number;
  detail: string;
  message: string;
}
// The app's window, as far as a question over it goes: a Mac shows one at a
// time there, and the window takes it along when it closes.
// oxlint-disable-next-line unicorn/prefer-event-target -- as Electron's own window is
class AppWindow extends EventEmitter {
  isBusy = false;
  isClosed = false;
  isSeen = true;
  isDestroyed = (): boolean => this.isClosed;
  isEnabled = (): boolean => !this.isBusy;
  isVisible = (): boolean => this.isSeen;
  setTitle = vi.fn<() => void>();
  setWindowButtonPosition = vi.fn<() => void>();
  close(): void {
    this.isClosed = true;
    this.emit("closed");
  }
}
interface Dialog extends Asks {
  answer: (response: number) => void;
  fail: () => void;
  isOpen: boolean;
  over: AppWindow | undefined;
}
const fake = vi.hoisted(() => ({
  clearing: vi.fn<() => Promise<void>>(),
  name: undefined as string | undefined,
  redeemed: { error: "used" } as { error: string } | { key: string },
  showMessageBox: vi.fn<(...given: unknown[]) => Promise<unknown>>(),
  signsOut: true,
}));
vi.doMock(ELECTRON, () => ({
  dialog: { showMessageBox: fake.showMessageBox },
  session: {
    fromPartition: () => ({ clearStorageData: fake.clearing }),
  },
}));
vi.mock(import("../src/main/said-name"), () => ({
  saidName: async () => await Promise.resolve(fake.name),
}));
vi.mock(import("../src/main/sign-out"), () => ({
  signOut: async () => await Promise.resolve(fake.signsOut),
}));
vi.mock(import("../src/main/redeem"), async (original) => ({
  ...(await original()),
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one of its answers
  redeemCode: async () => (await Promise.resolve(fake.redeemed)) as never,
}));
const { Servers } = await import("../src/main/servers");
type List = InstanceType<typeof Servers>;

const [YES, NO] = [0, 1];
const READ = 700;
const TOO_SOON = 699;
const ONE = "https://one.example.com";
const TWO = "https://two.example.com";
const KNOWN = "https://known.example.com";
const known = { id: "s1", origin: KNOWN, token: "sealed:key" };
const back = new URLSearchParams({ code: "code-1", state: "state-1" });

let clock = 0;
let dir = "";
let dialogs: Dialog[] = [];
let window: AppWindow | null = null;
let shown = 0;
const invited = vi.fn<(origin: string, code: string) => Promise<void>>();

const showDialog = async (...given: unknown[]): Promise<unknown> => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what the app calls it with
  const asks = given.at(-1) as Asks;
  const [first] = given;
  const over = first instanceof AppWindow ? first : undefined;
  const { open, opened } = latch();
  let response: number | undefined;
  const ends = (): void => {
    dialog.isOpen = false;
    if (over) {
      over.isBusy = false;
    }
    open();
  };
  const dialog: Dialog = {
    ...asks,
    answer: (button) => {
      response = button;
      ends();
    },
    fail: ends,
    isOpen: true,
    over,
  };
  dialogs.push(dialog);
  if (over) {
    over.isBusy = true;
  }
  await opened;
  if (response === undefined) {
    throw new Error("The system has no dialog");
  }
  return { response };
};
const showWindow = (): void => {
  shown += 1;
  if (window === null || window.isClosed) {
    window = new AppWindow();
  }
  window.isSeen = true;
};
const servers = (
  given: Partial<ConstructorParameters<typeof Servers>[0]> = {}
): List =>
  new Servers({
    changed: vi.fn<() => void>(),
    dataDir: () => dir,
    invited,
    seal: (text) => `sealed:${text}`,
    showLocal: showWindow,
    unseal: (sealed) => sealed.replace("sealed:", ""),
    window: () =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as far as a question over it goes
      (window?.isClosed === false ? window : null) as BrowserWindow | null,
    ...given,
  });
const linkTo = (origin: string, code = "c"): string =>
  `popos://connect?url=${encodeURIComponent(origin)}&invite=${code.repeat(32)}`;

// The one question or notice that is open: never two.
const theOpenOne = async (): Promise<Dialog> =>
  await vi.waitFor(
    () => {
      const open = dialogs.filter(({ isOpen }) => isOpen);
      expect(open).toHaveLength(1);
      const [dialog] = open;
      return dialog ?? expect.unreachable();
    },
    { interval: 2 }
  );
// Everything that would happen by itself has happened.
const nothingMore = async (): Promise<void> => {
  await wait(10);
};
// On a Mac the app looks again at a busy window ten times a second.
const lookedAgain = async (): Promise<void> => {
  await wait(150);
};
const connectTo = (origin: string): string =>
  L("main.servers.connectToTheTucanoAtName", {
    name: origin.replace("https://", ""),
  });
const forgetKnown = (): string =>
  L("main.servers.forgetTheTucanoAtServername", {
    serverName: "known.example.com",
  });
const messages = (): string[] => dialogs.map(({ message }) => message);
// The person takes a button of the open question, that long after it opened.
const takes = async (button: number, took = READ): Promise<void> => {
  const { answer } = await theOpenOne();
  clock += took;
  answer(button);
};
const pick = (list: List, label: string): void => {
  const items = list
    .menu(() => linkTo(TWO))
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
  Reflect.apply(click, undefined, []);
};

// The three ways to bring the link to the second server.
const ways: {
  bring: (list: List) => void;
  chosen: "cancel" | "connect";
  way: string;
}[] = [
  {
    bring: (list) => {
      void list.pair(linkTo(TWO), true, "person");
    },
    chosen: "connect",
    way: "a pasted link",
  },
  {
    bring: (list) => {
      pick(list, L("main.servers.connectWithTheCopiedLink"));
    },
    chosen: "cancel",
    way: "the copied link in the menu",
  },
  {
    bring: (list) => {
      void list.openLink(linkTo(TWO));
    },
    chosen: "cancel",
    way: "a link the system hands over",
  },
];
const onEach = (platforms: NodeJS.Platform[]) =>
  platforms.flatMap((platform) => ways.map((way) => ({ ...way, platform })));

const system = process.platform;
const runOn = (value: NodeJS.Platform): void => {
  Object.defineProperty(process, "platform", { value });
};

beforeEach(() => {
  clock = 0;
  dialogs = [];
  shown = 0;
  window = new AppWindow();
  dir = mkdtempSync(path.join(tmpdir(), "popos-server-questions-"));
  writeFileSync(path.join(dir, "servers.json"), JSON.stringify([known]));
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  invited.mockReset().mockResolvedValue();
  fake.clearing.mockReset().mockResolvedValue();
  fake.showMessageBox.mockReset().mockImplementation(showDialog);
  Object.assign(fake, {
    name: undefined,
    redeemed: { error: "used" },
    signsOut: true,
  });
});
afterEach(() => {
  runOn(system);
  vi.restoreAllMocks();
  rmSync(dir, { force: true, recursive: true });
});

describe.each(onEach(["darwin", "linux", "win32"]))(
  "on $platform, the question of $way",
  ({ bring, chosen, platform }) => {
    beforeEach(() => {
      runOn(platform);
    });

    it("waits for the one before it, and has its own time", async () => {
      const list = servers();
      void list.openLink(linkTo(ONE));
      await theOpenOne();
      bring(list);
      clock += 60_000;
      await nothingMore();
      expect(messages()).toStrictEqual([connectTo(ONE)]);
      // The second click of a double click on the first one's Connect.
      await takes(YES);
      await takes(YES, 0);
      await takes(YES, TOO_SOON);
      await theOpenOne();
      expect(messages().slice(1)).toStrictEqual([
        connectTo(TWO),
        connectTo(TWO),
        connectTo(TWO),
      ]);
      expect(invited.mock.calls).toStrictEqual([[ONE, "c".repeat(32)]]);
      await takes(YES);
      await vi.waitFor(() => {
        expect(invited).toHaveBeenCalledTimes(2);
      });
      expect(invited).toHaveBeenLastCalledWith(TWO, "c".repeat(32));
    });

    it("comes also after a no to the one before it", async () => {
      const list = servers();
      void list.openLink(linkTo(ONE));
      await theOpenOne();
      bring(list);
      await takes(NO, 0);
      await takes(YES);
      await vi.waitFor(() => {
        expect(invited.mock.calls).toStrictEqual([[TWO, "c".repeat(32)]]);
      });
    });

    it("comes also after one that failed", async () => {
      const list = servers();
      const failed = list.openLink(linkTo(ONE));
      const { fail } = await theOpenOne();
      bring(list);
      fail();
      await expect(failed).rejects.toThrow("The system has no dialog");
      await takes(NO);
      expect(messages()).toStrictEqual([connectTo(ONE), connectTo(TWO)]);
    });

    it("isn't asked again while it is open, or waits", async () => {
      const list = servers();
      void list.openLink(linkTo(ONE));
      await theOpenOne();
      bring(list);
      await nothingMore();
      for (const again of ways) {
        again.bring(list);
      }
      await takes(NO);
      await theOpenOne();
      for (const again of ways) {
        again.bring(list);
      }
      await takes(NO);
      await nothingMore();
      expect(messages()).toStrictEqual([connectTo(ONE), connectTo(TWO)]);
      // Answered, it is a link like any other.
      bring(list);
      await theOpenOne();
      expect(messages()).toHaveLength(3);
    });

    it("doesn't open in an app that quits while it waits", async () => {
      const list = servers();
      void list.openLink(linkTo(ONE));
      await theOpenOne();
      bring(list);
      await nothingMore();
      list.quit();
      await takes(NO);
      await nothingMore();
      expect(messages()).toStrictEqual([connectTo(ONE)]);
      expect(invited).not.toHaveBeenCalled();
    });

    it("has the button already chosen that it had", async () => {
      bring(servers());
      const { buttons, cancelId, defaultId } = await theOpenOne();
      expect(buttons?.[defaultId ?? -1]).toBe(L(`main.servers.${chosen}`));
      expect(buttons?.[cancelId ?? -1]).toBe(L("main.servers.cancel"));
    });
  }
);

// Every other question and notice of the servers, with what brings it.
const others: { bring: () => void; says: () => string; what: string }[] = [
  {
    bring: () => {
      pick(servers(), "known.example.com");
    },
    says: forgetKnown,
    what: "forgetting a server",
  },
  {
    bring: () => {
      void servers().openLink(`${signInReturnLink(ONE, back)}`);
    },
    says: () => L("main.servers.signInNotFinished"),
    what: "a sign-in at a server the app doesn't have",
  },
  {
    bring: () => {
      void servers({ seal: () => null }).keep(ONE, "key");
    },
    says: () => L("main.servers.thisAccessCantBeKeptSafely"),
    what: "an access that can't be kept",
  },
  {
    bring: () => {
      void servers({ unseal: () => null }).show("s1");
    },
    says: () => L("main.servers.couldntOpenTheSavedAccess"),
    what: "an access that can't be opened",
  },
  {
    bring: () => {
      fake.clearing.mockRejectedValue(new Error("no disk"));
      void servers().forget("s1", false);
    },
    says: () =>
      L("main.servers.couldntForget", { serverName: "known.example.com" }),
    what: "a server that couldn't be forgotten",
  },
  {
    bring: () => {
      fake.signsOut = false;
      void servers().forget("s1", false);
    },
    says: () =>
      L("main.servers.didntConfirmTheSignOut", {
        serverName: "known.example.com",
      }),
    what: "a server that didn't confirm it",
  },
];
const everything = [
  ...ways.map(({ bring, way }) => ({
    bring: () => {
      bring(servers());
    },
    says: () => connectTo(TWO),
    what: way,
  })),
  ...others,
];

describe.each(everything)("what the app shows for $what", ({ bring, says }) => {
  it("is over its window on a Mac, which one with none would stop", async () => {
    runOn("darwin");
    bring();
    const { message, over } = await theOpenOne();
    expect(message).toBe(says());
    expect(over).toBe(window);
    expect(shown).toBe(0);
  });

  it.each<[string, () => void]>([
    [
      "closed",
      () => {
        window?.close();
      },
    ],
    [
      "hidden or minimized",
      () => {
        Object.assign(window ?? {}, { isSeen: false });
      },
    ],
  ])("brings back on a Mac a window that is %s", async (_, goes) => {
    runOn("darwin");
    goes();
    bring();
    const { over } = await theOpenOne();
    expect(over).toBe(window);
    expect(over?.isVisible()).toBeTruthy();
    expect(over?.isDestroyed()).toBeFalsy();
    expect(shown).toBe(1);
  });

  it.each<NodeJS.Platform>(["linux", "win32"])(
    "has no need of a window on %s",
    async (platform) => {
      runOn(platform);
      window?.close();
      bring();
      const { message, over } = await theOpenOne();
      expect(message).toBe(says());
      expect(over).toBeUndefined();
      expect(shown).toBe(0);
    }
  );
});

describe("a code already used", () => {
  it.each<NodeJS.Platform>(["darwin", "linux", "win32"])(
    "is said on %s once the next question is answered",
    async (platform) => {
      runOn(platform);
      const list = servers();
      void list.openLink(linkTo(ONE).replace("invite=", "code="));
      await theOpenOne();
      void list.openLink(linkTo(TWO));
      await takes(YES);
      await takes(NO);
      const { message, over } = await theOpenOne();
      expect(messages()).toStrictEqual([
        connectTo(ONE),
        connectTo(TWO),
        message,
      ]);
      expect(message).not.toBe(connectTo(ONE));
      expect(over).toBe(platform === "darwin" ? window : undefined);
    }
  );
});

describe("a question over the window of a Mac", () => {
  beforeEach(() => {
    runOn("darwin");
  });

  it("comes back when the window closes under it, and uses nothing", async () => {
    const list = servers();
    void list.openLink(linkTo(ONE));
    const first = await theOpenOne();
    clock += READ;
    window?.close();
    first.isOpen = false;
    const { over } = await theOpenOne();
    expect(over).toBe(window);
    expect(over).not.toBe(first.over);
    expect(messages()).toStrictEqual([connectTo(ONE), connectTo(ONE)]);
    expect(invited).not.toHaveBeenCalled();
    // With a time of its own.
    await takes(YES, TOO_SOON);
    await takes(YES);
    await vi.waitFor(() => {
      expect(invited).toHaveBeenCalledOnce();
    });
    expect(dialogs).toHaveLength(3);
  });

  it("doesn't come back in an app that quits, nor its window", async () => {
    const list = servers();
    const pairing = list.pair(linkTo(ONE), true, "person");
    await theOpenOne();
    list.quit();
    window?.close();
    await expect(pairing).resolves.toBe("cancelled");
    expect(dialogs).toHaveLength(1);
    expect(shown).toBe(0);
  });

  it("waits for what is over the window already, with its time from then", async () => {
    const list = servers();
    // The question about the camera, say.
    Object.assign(window ?? {}, { isBusy: true });
    void list.pair(linkTo(ONE), true, "person");
    clock += 60_000;
    await lookedAgain();
    expect(dialogs).toHaveLength(0);
    Object.assign(window ?? {}, { isBusy: false });
    await takes(YES, TOO_SOON);
    await theOpenOne();
    expect(dialogs).toHaveLength(2);
    expect(invited).not.toHaveBeenCalled();
  });

  it.each([
    ["the same link", ONE],
    ["another link", TWO],
  ])("is brought back, hidden with the window, by %s", async (_, origin) => {
    const list = servers();
    void list.openLink(linkTo(ONE));
    await theOpenOne();
    Object.assign(window ?? {}, { isSeen: false });
    void list.openLink(linkTo(origin));
    expect(shown).toBe(1);
    await nothingMore();
    expect(messages()).toStrictEqual([connectTo(ONE)]);
  });

  it("brings the window back again when it hides before its turn", async () => {
    Object.assign(window ?? {}, { isBusy: true });
    void servers().pair(linkTo(ONE), true, "person");
    await lookedAgain();
    expect(shown).toBe(0);
    Object.assign(window ?? {}, { isBusy: false, isSeen: false });
    await theOpenOne();
    expect(shown).toBe(1);
  });

  it("doesn't open, nor a window for it, in an app that quits while it waits for another", async () => {
    const list = servers();
    Object.assign(window ?? {}, { isBusy: true });
    const pairing = list.pair(linkTo(ONE), true, "person");
    await lookedAgain();
    // As a Mac installs a new version.
    list.quit();
    window?.close();
    await expect(pairing).resolves.toBe("cancelled");
    expect(dialogs).toHaveLength(0);
    expect(shown).toBe(0);
  });

  it("is still asked when the app can't have a window", async () => {
    void servers({ showLocal: vi.fn<() => void>(), window: () => null }).pair(
      linkTo(ONE),
      true,
      "person"
    );
    const { over } = await theOpenOne();
    expect(over).toBeUndefined();
    // That one stops the app until the answer, which still takes its time.
    fake.showMessageBox.mockImplementationOnce(async () => {
      clock += READ;
      return await Promise.resolve({ response: YES });
    });
    await takes(YES, TOO_SOON);
    await vi.waitFor(() => {
      expect(invited).toHaveBeenCalledOnce();
    });
    expect(dialogs).toHaveLength(1);
  });
});

describe("the two questions of a link the system hands over", () => {
  it("come one after the other, with no other in between", async () => {
    fake.name = "Acme Works";
    const list = servers();
    void list.openLink(linkTo(ONE));
    await theOpenOne();
    void list.openLink(linkTo(TWO));
    await takes(YES);
    await takes(YES);
    await takes(NO);
    expect(messages()).toStrictEqual([
      connectTo(ONE),
      connectTo(ONE),
      connectTo(TWO),
    ]);
    expect(dialogs[1]?.detail).toBe(
      L("main.servers.itCallsItself", { name: "Acme Works" })
    );
  });
});

const forgets = (list: List): void => {
  pick(list, "known.example.com");
};

describe("forgetting a server", () => {
  it("waits for a question to connect, whose second click forgets nothing", async () => {
    const list = servers();
    void list.openLink(linkTo(ONE));
    await theOpenOne();
    forgets(list);
    await nothingMore();
    expect(dialogs).toHaveLength(1);
    await takes(YES);
    await takes(YES, 0);
    await theOpenOne();
    expect(messages()).toStrictEqual([
      connectTo(ONE),
      forgetKnown(),
      forgetKnown(),
    ]);
    expect(list.list()).toStrictEqual([known]);
    await takes(YES);
    await vi.waitFor(() => {
      expect(list.list()).toStrictEqual([]);
    });
  });

  it("has one question, however many times it is asked for", async () => {
    const list = servers();
    forgets(list);
    await theOpenOne();
    forgets(list);
    await expect(list.forget("s1", true)).resolves.toBeFalsy();
    await takes(NO);
    await nothingMore();
    expect(dialogs).toHaveLength(1);
    forgets(list);
    await theOpenOne();
    expect(dialogs).toHaveLength(2);
  });

  it("asks nothing about one that is gone by its turn", async () => {
    const list = servers();
    void list.openLink(linkTo(ONE));
    await theOpenOne();
    forgets(list);
    await expect(list.forget("s1", false)).resolves.toBeTruthy();
    await takes(NO);
    await nothingMore();
    expect(messages()).toStrictEqual([connectTo(ONE)]);
  });
});

describe("a page that hands over link after link", () => {
  let logged = vi.fn<(...said: unknown[]) => void>();
  beforeEach(() => {
    runOn("linux");
    logged = vi.spyOn(console, "error").mockReturnValue();
  });

  const links = Array.from({ length: 30 }, (_, n) =>
    [
      linkTo(ONE, String.fromCodePoint(97 + Math.floor(n / 3))),
      `${signInReturnLink(`https://s${n}.example.com`, back)}`,
      // Not one that connects, which the app only says.
      `popos://x${n}`,
    ].at(n % 3)
  ).filter((link) => link !== undefined);
  // Answers whatever comes, until nothing more does.
  const answersAll = async (): Promise<void> => {
    await nothingMore();
    const open = dialogs.find(({ isOpen }) => isOpen);
    if (open) {
      open.answer(NO);
      await answersAll();
    }
  };

  it("brings a few questions and notices, and more only after a minute", async () => {
    const list = servers();
    const bring = (): void => {
      for (const link of links) {
        void list.openLink(link);
      }
    };
    bring();
    // Left open for long, they are still all there is.
    await theOpenOne();
    expect(logged.mock.calls).toStrictEqual(
      Array.from({ length: 25 }, () => [
        "[servers] too many links from outside: one was let go",
      ])
    );
    clock += 600_000;
    bring();
    await answersAll();
    expect(dialogs).toHaveLength(5);
    clock += 59_999;
    bring();
    await answersAll();
    expect(dialogs).toHaveLength(5);
    clock += 1;
    bring();
    await answersAll();
    expect(dialogs).toHaveLength(10);
  });

  it.each<{ brings: (list: List) => void; what: string; says: string }>([
    ...ways.slice(0, 2).map(({ bring, way }) => ({
      brings: bring,
      says: connectTo(TWO),
      what: way,
    })),
    {
      brings: (list) => {
        void list.pairFromOutside("junk", "menu");
      },
      says: L("shared.servers.thatsNotATucanoConnection"),
      what: "what they copied, which isn't a link",
    },
  ])("takes nothing from $what", async ({ brings, says }) => {
    const list = servers();
    for (const link of links) {
      void list.openLink(link);
    }
    brings(list);
    await answersAll();
    expect(messages()).toHaveLength(6);
    expect(messages().at(-1)).toBe(says);
  });

  it("leaves none waiting for ever when the questions fail", async () => {
    const list = servers();
    const five = links.filter((link) => link.includes("invite=")).slice(0, 5);
    fake.showMessageBox.mockRejectedValue(
      new Error("The system has no dialog")
    );
    const failed = await Promise.allSettled(
      five.map(async (link) => {
        await list.openLink(link);
      })
    );
    expect(failed.map(({ status }) => status)).toStrictEqual(
      five.map(() => "rejected")
    );
    fake.showMessageBox.mockImplementation(showDialog);
    clock += 60_000;
    for (const link of five) {
      void list.openLink(link);
    }
    await answersAll();
    expect(dialogs).toHaveLength(5);
  });
});
