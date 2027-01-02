// The desktop app's own browser (src/main/browser.ts), for a computer without
// Chrome: signing out of a site leaves its page first, also one that asks before
// it is left. What stands in for Electron keeps the page unless told to go.
import { beforeEach, expect, test, vi } from "vitest";

const SITE = "https://app.example.com/draft";

const fake = vi.hoisted(() => ({
  done: [] as string[],
  listening: 0,
  // What Electron does when told to go: leave the page, refuse, or never say.
  load: "leaves" as "leaves" | "refuses" | "hangs",
  open: true,
  // Where a link just followed is going: there once it answers, unless stopped.
  going: "",
  url: "",
}));

vi.mock(import("electron"), async () => {
  const { EventEmitter } = await import("node:events");
  const nothing = vi.fn<() => void>();
  // oxlint-disable-next-line unicorn/prefer-event-target -- as Electron's own is
  const webContents = Object.assign(new EventEmitter(), {
    getTitle: () => "",
    getURL: () => fake.url,
    loadURL: async (url: string) => {
      await Promise.resolve();
      if (fake.load === "hangs") {
        await new Promise<never>(nothing);
      }
      const preventDefault = vi.fn<() => void>();
      webContents.emit("will-prevent-unload", { preventDefault });
      if (fake.load === "refuses" || preventDefault.mock.calls.length === 0) {
        throw new Error("ERR_ABORTED");
      }
      fake.url = url;
      fake.done.push("page left");
    },
    setWindowOpenHandler: nothing,
    stop: () => {
      fake.going = "";
    },
  });
  const profile = {
    clearStorageData: async () => {
      await Promise.resolve();
      fake.listening = webContents.listenerCount("will-prevent-unload");
      fake.done.push("storage cleared");
    },
    cookies: { get: async () => await Promise.resolve([]) },
    getUserAgent: () => "",
    on: nothing,
    setPermissionRequestHandler: nothing,
    setUserAgent: nothing,
  };
  const electron: unknown = {
    // oxlint-disable-next-line eslint/prefer-arrow-callback -- made with `new`, which an arrow refuses
    BrowserWindow: vi.fn<() => object>(function made() {
      return {
        destroy: () => {
          fake.open = false;
          fake.done.push("window closed");
        },
        focus: nothing,
        isDestroyed: () => !fake.open,
        isVisible: () => true,
        on: nothing,
        setTitle: nothing,
        show: nothing,
        webContents,
      };
    }),
    session: { fromPartition: () => profile },
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in for what the browser uses
  return electron as typeof import("electron");
});

const { Browsers } = await import("../src/main/browser");

beforeEach(() => {
  Object.assign(fake, {
    done: [],
    going: "",
    listening: 0,
    load: "leaves",
    open: true,
    url: SITE,
  });
});

test("a page that asks is left before its site is cleared, and may ask again later", async () => {
  const browsers = new Browsers(vi.fn<() => void>());
  await browsers.run("lia", "show");

  const { url } = await browsers.run("lia", "forget", { site: "example.com" });

  expect(url).toBe("about:blank");
  expect(fake.done.slice(0, 2)).toStrictEqual(["page left", "storage cleared"]);
  expect(fake.listening).toBe(0);
});

test.each(["refuses", "hangs"] as const)(
  "a page whose way out %s is closed with its window before its site is cleared",
  async (load) => {
    vi.useFakeTimers();
    try {
      const shown = vi.fn<() => void>();
      const browsers = new Browsers(shown);
      await browsers.run("lia", "show");
      fake.load = load;

      const signedOut = browsers.run("lia", "forget", { site: "example.com" });
      await vi.advanceTimersByTimeAsync(5000);

      await expect(signedOut).resolves.toStrictEqual({ title: "", url: "" });
      expect(fake.done.slice(0, 2)).toStrictEqual([
        "window closed",
        "storage cleared",
      ]);
      expect(shown).toHaveBeenLastCalledWith("lia", false);
    } finally {
      vi.useRealTimers();
    }
  }
);

test("a link on its way to the site is stopped, and the page it was on stays", async () => {
  const browsers = new Browsers(vi.fn<() => void>());
  await browsers.run("lia", "show");
  fake.url = "https://other.example.org/";
  fake.going = SITE;

  const { url } = await browsers.run("lia", "forget", { site: "example.com" });

  expect(fake.going).toBe("");
  expect(url).toBe("https://other.example.org/");
});
