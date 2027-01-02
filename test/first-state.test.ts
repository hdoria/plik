// The first state, which the page asks for while the app is still being read,
// and what happens when that request fails: the page's bridge
// (WEB in src/server/index.ts) as the server sends it, with the app's own calls
// behind it (src/renderer/src/rpc.ts), in a stand-in browser. A server may have
// taken a request that failed for the page, and then the state still comes on
// the line of events. Or it takes the request, and says there that it could not
// read the state. And before any request, the line itself may be refused, say
// nothing, or say that the server has another page than this one.
import { once } from "node:events";
import { readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { languageOf, pageIn } from "../src/server/page-language";
import { ACCESS_SHIM, RELOAD_SHIM } from "../src/server/web-shim";
import { FIRST_ANSWER } from "../src/shared/first-answer";
import { setLang } from "../src/shared/lang";
import { Gate } from "./helpers/gate";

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
  )("", ACCESS_SHIM, RELOAD_SHIM, "0.0.0", 8000, "")
);

// What the page hears of a request: a status, or 0 when the network went.
const answered = async (status: number): Promise<object> => {
  await Promise.resolve();
  if (status === 0) {
    throw new TypeError("Failed to fetch");
  }
  return { ok: status < 300, status };
};

// The line of events.
type Hear = (event: { data: string }) => void;
class Line {
  readonly hears = new Map<string, Hear>();
  onerror?: () => void;
  onmessage?: Hear;
  readyState = 1;

  addEventListener(name: string, hear: Hear): void {
    this.hears.set(name, hear);
  }

  close(): void {
    this.readyState = 2;
  }

  // Broken on the way: the browser tries again by itself, some seconds later.
  dropped(): void {
    this.readyState = 0;
    this.onerror?.();
  }

  // The browser's own try got through.
  back(): void {
    this.readyState = 1;
  }

  // Answered with anything but a line: the browser closes it for good.
  refused(): void {
    this.close();
    this.onerror?.();
  }

  says(name: string, data = ""): void {
    if (this.readyState === 1) {
      this.hears.get(name)?.({ data });
    }
  }

  sends(what: object): void {
    if (this.readyState === 1) {
      this.onmessage?.({ data: JSON.stringify(what) });
    }
  }
}

// All that a message caused is done.
const isDone = promisify((done: () => void) => {
  process.nextTick(done);
});

// What one end sends, the other hears a moment later, each message once all
// that the one before it caused is done, as in a browser.
interface End {
  onmessage?: (event: { data: unknown }) => void;
  postMessage: (data: unknown) => void;
}
// While it is there, what is sent stays on its way.
let onItsWay: Promise<void> | undefined;
function channel(): { port1: End; port2: End } {
  let last = Promise.resolve();
  const send = async (hear: () => void): Promise<void> => {
    const before = last;
    const mine = (async () => {
      await before;
      await onItsWay;
      hear();
      await isDone();
    })();
    last = mine;
    await mine;
  };
  const port1: End = {
    postMessage: (data) => {
      void send(() => port2.onmessage?.({ data }));
    },
  };
  const port2: End = {
    postMessage: (data) => {
      void send(() => port1.onmessage?.({ data }));
    },
  };
  return { port1, port2 };
}

// What the browser keeps from one load of the page to the next, in the tab and
// for all of them.
let kept = new Map<string, string>();
const browserKeeps: Record<string, string> = Object.defineProperty(
  {},
  "removeItem",
  {
    value: (key: string) => Reflect.deleteProperty(browserKeeps, key),
  }
);
const tries = (): string | undefined => kept.get("tucano:first-state-tries");
// Which page is loaded, as it says itself.
let thisPage: string | undefined;
// The language that whoever opens it chose in the app, and their browser's.
let chosen: string | undefined = "en";
let browserSpeaks = "en-US";
// The screen that its address names.
let address = "";
const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};
const STATE = { you: "ana" };
// The number of the page's own request for it.
const FIRST = 0;
const AGAIN = "I couldn't answer now. Try again.";

// A page just loaded, whose line of events said nothing yet. Once it does, the
// page asks for its first state and hears `first`. Any other request hears
// `other`. `refusing`: its lines are refused, until it is told otherwise.
// `reading`: its app is still being read, until `read` is called.
const start = async (
  first: number,
  other = 502,
  refusing = false,
  reading = false
) => {
  const { document, Event: PageEvent } = parseHTML(
    pageIn('<html lang="pt-BR"><body></body></html>', languageOf(chosen))
  );
  Object.assign(document, {
    currentScript: { dataset: { page: thisPage } },
    visibilityState: "visible",
  });
  // Each line that the page asked for, and how long after it loaded.
  const lines: Line[] = [];
  const linesTo: string[] = [];
  const linesAt: number[] = [];
  const loadedAt = Date.now();
  const line = (): Line => lines.at(-1) ?? new Line();
  const asked: string[] = [];
  const posted: string[] = [];
  let heldBack: Promise<void> | undefined;
  let takes = first;
  let refuses = refusing;
  let silent = false;
  let access = 200;
  let reloads = 0;
  const window = Object.assign(new EventTarget(), {
    postMessage: (data: string, _to: string, ports: End[]) => {
      window.dispatchEvent(
        Object.assign(new Event("message"), { data, ports, source: window })
      );
    },
    // What the bridge gives the app.
    tucano: {
      firstAnswer: (_draw: (answer: unknown) => void): void => undefined,
      reload: (): void => undefined,
    },
  });
  vi.stubGlobal("window", window);
  const browser = {
    EventSource: function EventSource(to: string) {
      const next = new Line();
      linesTo.push(to);
      lines.push(next);
      linesAt.push(Date.now() - loadedAt);
      if (refuses) {
        queueMicrotask(() => {
          next.refused();
        });
      }
      return next;
    },
    // On the clock of these tests.
    AbortSignal: {
      timeout: (ms: number): AbortSignal => {
        const cut = new AbortController();
        setTimeout(() => {
          cut.abort();
        }, ms);
        return cut.signal;
      },
    },
    MessageChannel: channel,
    document,
    fetch: async (
      url: string,
      init: { body?: string; signal?: AbortSignal }
    ) => {
      posted.push(url);
      if (silent && init.signal) {
        await once(init.signal, "abort");
        return await answered(0);
      }
      if (!url.startsWith("./rpc?")) {
        return await answered(access);
      }
      const isFirst = init.body?.includes('"method":"snapshot"') === true;
      asked.push(isFirst ? "snapshot" : "another");
      const status = isFirst ? takes : other;
      await heldBack;
      return await answered(status);
    },
    location: {
      hash: address,
      reload: () => {
        reloads += 1;
      },
    },
    localStorage: browserKeeps,
    navigator: { language: browserSpeaks },
    sessionStorage: {
      getItem: (key: string) => kept.get(key) ?? null,
      removeItem: (key: string) => kept.delete(key),
      setItem: (key: string, value: string) => kept.set(key, value),
    },
    window,
  };
  // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func, typescript/no-unsafe-call -- runs the page's own script, as the browser does
  new Function(...Object.keys(browser), BRIDGE)(...Object.values(browser));
  // Each load of the page is a new app.
  vi.resetModules();
  const { call, connect } = await import("../src/renderer/src/rpc");
  // What the app heard of its first state: nothing yet, the state or an error.
  let app: unknown = "waiting";
  let connected = false;
  // All that it heard, in order.
  const heard: unknown[] = [];
  const opening = async (): Promise<void> => {
    await connect((event) => {
      heard.push(event);
    });
    connected = true;
    try {
      app = await call("snapshot");
      heard.push(app);
    } catch (error) {
      app = error;
    }
  };
  if (!reading) {
    void opening();
  }
  await settle();
  return {
    app: () => app,
    asked,
    call,
    // Whether the app may ask the server for anything.
    connected: () => connected,
    document,
    // Something that happened, told on the line.
    event: async (name: string) => {
      line().sends({ event: name });
      await settle();
    },
    // As the server says that it could not do what the request with this number
    // asked. `passing`: what failed may pass, as it marks its first state.
    fails: async (id: number, passing?: true) => {
      line().sends({ error: AGAIN, id, ...(passing && { passing }) });
      await settle();
    },
    heard,
    // The server says which page it has, right before it lets this one in.
    has: async (version: string) => {
      line().says("page", version);
      await settle();
    },
    // The first word of the line: the page is let in.
    hello: async (id = "line-1") => {
      line().says("hello", id);
      await settle();
    },
    // Where it sent something, or asked for it.
    posted,
    // What is drawn of what the server says ahead of the state, in order, from
    // now on. `broken`: what taking it off the screen fails with.
    draws: (broken?: Error) => {
      const drawn: unknown[] = [];
      window.tucano.firstAnswer((answer) => {
        drawn.push(answer);
        if (broken !== undefined && answer === null) {
          throw broken;
        }
      });
      return drawn;
    },
    // The server says it, or takes it back.
    saysFirst: async (answer: unknown) => {
      line().says(FIRST_ANSWER, JSON.stringify(answer));
      await settle();
    },
    // The answers to what the page asks from now on wait for this.
    holdBack: (until?: Promise<void>) => {
      heldBack = until;
    },
    lines,
    linesAt,
    linesTo,
    // The page goes out of sight, or comes back on screen.
    looks: (visibilityState: "hidden" | "visible") => {
      Object.assign(document, { visibilityState });
      document.dispatchEvent(new PageEvent("visibilitychange"));
    },
    networkBack: () => {
      window.dispatchEvent(new Event("online"));
    },
    // The app is there, and does what it does first.
    read: async () => {
      void opening();
      await settle();
    },
    refuses: (on: boolean) => {
      refuses = on;
    },
    reloads: () => reloads,
    // The server answers nothing from now on.
    silent: () => {
      silent = true;
    },
    // The person's device: the server refuses all of it from now on.
    signOut: () => {
      access = 401;
    },
    // As the app asks for it, when a screen of its own can't be drawn.
    startsOver: () => {
      window.tucano.reload();
    },
    // What the request for the first state hears from now on.
    takes: (status: number) => {
      takes = status;
    },
    // As the server sends it to the request with this number.
    stateComes: async (state: object = STATE) => {
      line().sends({ id: FIRST, result: state });
      await settle();
    },
  };
};

// The same page, let in at once: its app asked for its first state.
const load = async (first: number, other = 502) => {
  const page = await start(first, other);
  await page.hello();
  const [line = new Line()] = page.lines;
  return { ...page, line };
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("the page's first request", () => {
  beforeEach(() => {
    kept = new Map();
    vi.useFakeTimers();
    // The longest of each wait.
    vi.spyOn(Math, "random").mockReturnValue(1);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ["the network went", 0],
    ["a proxy gave up on it", 408],
    ["a proxy let no more through", 429],
    ["the server failed", 500],
    ["a proxy lost the server's answer", 502],
    ["the server was busy", 503],
  ])(
    "opens with the state that comes all the same after %s, without loading again",
    async (_what, status) => {
      const page = await load(status);
      await vi.advanceTimersByTimeAsync(900);
      await page.stateComes();
      expect(page.app()).toStrictEqual(STATE);
      expect(tries()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(page.reloads()).toBe(0);
      expect(page.asked).toStrictEqual(["snapshot"]);
    }
  );

  // How many loads in a row failed before, and the wait of this one.
  it.each([
    [0, 0, 1000],
    [408, 0, 1000],
    [429, 0, 1000],
    [500, 0, 1000],
    [502, 0, 1000],
    [503, 0, 1000],
    [502, 1, 2000],
    [502, 2, 4000],
    [502, 3, 8000],
    [502, 4, 16_000],
    [502, 5, 30_000],
    [502, 6, 30_000],
  ])(
    "after a %i with %i before it, loads again once, %i ms later, if no state comes",
    async (status, before, wait) => {
      if (before > 0) {
        kept.set("tucano:first-state-tries", String(before));
      }
      const page = await load(status);
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(page.reloads()).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(page.reloads()).toBe(1);
      expect(tries()).toBe(String(before + 1));
      // The page is on its way out: its line is closed, and brings nothing.
      await page.stateComes();
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(page.reloads()).toBe(1);
    }
  );

  // The page gets over it by itself: an error would only be thrown and lost.
  it.each([0, 502])("tells the app nothing of a %i", async (status) => {
    const page = await load(status);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(page.app()).toBe("waiting");
  });

  it.each([400, 403])(
    "stays, and tells the app, after a %i that loading again can't change",
    async (status) => {
      const page = await load(status);
      expect(page.app()).toBeInstanceOf(Error);
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(page.reloads()).toBe(0);
      expect(tries()).toBeUndefined();
    }
  );

  // How many loads in a row failed before, and the wait of this one.
  it.each([
    [0, 1000],
    [1, 2000],
    [2, 4000],
    [3, 8000],
    [4, 16_000],
    [5, 30_000],
    [6, 30_000],
  ])(
    "when the server couldn't read the state, with %i loads before it, loads again once, %i ms later",
    async (before, wait) => {
      if (before > 0) {
        kept.set("tucano:first-state-tries", String(before));
      }
      const page = await load(204);
      await page.fails(FIRST, true);
      // The line stays up, and its beats count for nothing more.
      page.line.says("ping");
      page.line.says("ping");
      page.line.says("ping");
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(page.reloads()).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(page.reloads()).toBe(1);
      expect(tries()).toBe(String(before + 1));
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(page.reloads()).toBe(1);
      // An error would only be thrown and lost.
      expect(page.app()).toBe("waiting");
    }
  );

  it("counts one load when the request is lost and the server couldn't read the state either", async () => {
    const page = await load(502);
    await vi.advanceTimersByTimeAsync(500);
    await page.fails(FIRST, true);
    await vi.advanceTimersByTimeAsync(499);
    expect(page.reloads()).toBe(0);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(page.reloads()).toBe(1);
    expect(tries()).toBe("1");
  });

  // A refusal has no mark, nor has anything from a server of before it.
  it("stays, and tells the app, when the server says no to the state", async () => {
    const page = await load(204);
    await page.fails(FIRST);
    expect(page.app()).toMatchObject({ name: "RpcRejection", message: AGAIN });
    page.line.says("ping");
    page.line.says("ping");
    page.line.says("ping");
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(page.reloads()).toBe(0);
    expect(tries()).toBeUndefined();
  });

  it("tells the app what the server says of any other request, before and after the state", async () => {
    const page = await load(204, 204);
    const other = page.call("markRead", { conversationId: "general" });
    void page.fails(2, true);
    await expect(other).rejects.toThrow(AGAIN);
    expect(page.app()).toBe("waiting");
    await page.stateComes();
    expect(page.app()).toStrictEqual(STATE);
    const later = page.call("snapshot");
    void page.fails(3, true);
    await expect(later).rejects.toThrow(AGAIN);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(page.reloads()).toBe(0);
    expect(tries()).toBeUndefined();
  });

  it("loads again at once when the server doesn't know the page's line", async () => {
    const page = await load(410);
    expect(page.reloads()).toBe(1);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(page.reloads()).toBe(1);
  });

  it("opens with a state that takes its time, without loading again", async () => {
    const page = await load(204);
    // The third beat says that it was lost, and it comes during the wait.
    page.line.says("ping");
    page.line.says("ping");
    page.line.says("ping");
    await vi.advanceTimersByTimeAsync(900);
    await page.stateComes();
    expect(page.app()).toStrictEqual(STATE);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(page.reloads()).toBe(0);
  });

  it("says that the device was signed out, and loads nothing again", async () => {
    const page = await load(401);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(page.document.body.textContent).toContain("signed out");
    expect(page.reloads()).toBe(0);
  });

  it("no longer loads again when the device is signed out during the wait", async () => {
    const page = await load(0);
    page.signOut();
    page.line.close();
    page.line.onerror?.();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(page.document.body.textContent).toContain("signed out");
    expect(page.reloads()).toBe(0);
  });

  it("tells the app at once of any other request that fails", async () => {
    const page = await load(204);
    const other = page.call("markRead", { conversationId: "general" });
    await expect(other).rejects.toThrow(Error);
    await page.stateComes();
    expect(page.app()).toStrictEqual(STATE);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(page.reloads()).toBe(0);
  });
});

const reading = async (first = 204, refusing = false) =>
  await start(first, 204, refusing, true);

// What someone wrote and did not send, and what stays with the browser.
const writes = (): void => {
  kept.set("tucano-drafts", "not sent yet");
  kept.set("tucano-agent-edits", "not saved yet");
  kept.set("tucano-proposal-drafts", "not decided yet");
  kept.set("tucano:view", "general");
  Object.assign(browserKeeps, {
    "popos.myEmail.ana.asked": "ana@example.com",
    "popos.theme": "dark",
  });
};
// A page whose access ended before its app was there, long after it is: nothing
// of what came is shown, and nothing that was written is left.
const later = async (page: Awaited<ReturnType<typeof reading>>) => {
  const lines = page.lines.length;
  const says = page.document.body.textContent.includes("signed out");
  const tab = [...kept.keys()];
  await page.read();
  page.networkBack();
  page.looks("visible");
  await vi.advanceTimersByTimeAsync(HOUR);
  return {
    app: page.app(),
    browser: Object.keys(browserKeeps),
    connected: page.connected(),
    heard: page.heard,
    moreLines: page.lines.length - lines,
    reloads: page.reloads(),
    says,
    tab,
  };
};
const OVER = {
  app: "waiting",
  browser: ["popos.theme"],
  connected: false,
  heard: [],
  moreLines: 0,
  reloads: 0,
  says: true,
  tab: ["tucano:view"],
};

// The app of a slow device or network takes seconds to be read, and the state
// is on its way meanwhile.
describe("a page whose app is still being read", () => {
  beforeEach(() => {
    kept = new Map();
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(1);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("asks for its state at once, and the app gets it as the answer to its own request, once, with what came behind it", async () => {
    const page = await reading();
    expect(page.lines).toHaveLength(1);
    await page.hello();
    expect(page.asked).toStrictEqual(["snapshot"]);
    await page.stateComes();
    await page.event("first");
    await page.event("second");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(page.heard).toStrictEqual([]);
    await page.read();
    expect(page.app()).toStrictEqual(STATE);
    await page.event("third");
    expect(page.heard).toStrictEqual([STATE, "first", "second", "third"]);
    expect(page.asked).toStrictEqual(["snapshot"]);
    expect(page.lines).toHaveLength(1);
    expect(page.reloads()).toBe(0);
  });

  it("gives the app a state that comes after it was read, without asking twice", async () => {
    const page = await reading();
    await page.hello();
    await page.read();
    expect(page.app()).toBe("waiting");
    await page.stateComes();
    expect(page.app()).toStrictEqual(STATE);
    // Another state is a request of the app's own.
    void page.call("snapshot");
    await settle();
    expect(page.asked).toStrictEqual(["snapshot", "snapshot"]);
  });

  it("waits for the line when the app is read first", async () => {
    const page = await reading(204, true);
    await page.read();
    page.refuses(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(page.app()).toBe("waiting");
    await page.hello();
    await page.stateComes();
    expect(page.app()).toStrictEqual(STATE);
  });

  it("says that the device was signed out when its line is refused, forgets what was written in the tab, and tells the app nothing", async () => {
    writes();
    const page = await reading();
    page.signOut();
    page.lines[0]?.refused();
    await settle();
    await expect(later(page)).resolves.toStrictEqual(OVER);
  });

  it("does the same when the request for its state is refused", async () => {
    writes();
    const page = await reading(401);
    await page.hello();
    await expect(later(page)).resolves.toStrictEqual(OVER);
  });

  it("does the same when access ends with the state already here", async () => {
    writes();
    const page = await reading();
    await page.hello();
    await page.stateComes();
    page.signOut();
    page.lines[0]?.refused();
    await settle();
    await expect(later(page)).resolves.toStrictEqual(OVER);
  });

  it("gives the app nothing when access ends with its request on its way", async () => {
    const page = await reading();
    const request = new Gate();
    onItsWay = request.passed();
    await page.hello();
    await page.stateComes();
    await page.read();
    expect(page.connected()).toBeTruthy();
    page.signOut();
    page.lines[0]?.refused();
    await settle();
    onItsWay = undefined;
    request.open();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(page.document.body.textContent).toContain("signed out");
    expect(page.app()).toBe("waiting");
    expect(page.heard).toStrictEqual([]);
  });

  // The browser tries the line again some 3 s after it broke, and only then
  // hears that the device was signed out, in another tab.
  it("gives the app nothing of what came on a line that broke, and says that the device was signed out once the browser hears it", async () => {
    writes();
    const page = await reading();
    await page.hello();
    await page.stateComes();
    page.signOut();
    page.lines[0]?.dropped();
    await page.read();
    expect(page.connected()).toBeFalsy();
    await vi.advanceTimersByTimeAsync(3000);
    expect(page.heard).toStrictEqual([]);
    page.lines[0]?.refused();
    await settle();
    await expect(later(page)).resolves.toStrictEqual(OVER);
  });

  it("gives the app nothing either when the line breaks with its request on its way", async () => {
    const page = await reading();
    const request = new Gate();
    onItsWay = request.passed();
    await page.hello();
    await page.stateComes();
    await page.read();
    expect(page.connected()).toBeTruthy();
    page.lines[0]?.dropped();
    onItsWay = undefined;
    request.open();
    await vi.advanceTimersByTimeAsync(3000);
    expect(page.heard).toStrictEqual([]);
    expect(page.app()).toBe("waiting");
  });

  it("opens once the line that broke is back, with the state asked for on it, and loads nothing again", async () => {
    const page = await reading();
    await page.hello("line-1");
    await page.stateComes({ you: "before" });
    page.lines[0]?.dropped();
    await page.read();
    page.lines[0]?.back();
    await page.hello("line-2");
    expect(page.asked).toStrictEqual(["snapshot", "snapshot"]);
    await page.stateComes();
    expect(page.heard).toStrictEqual([STATE]);
    expect(page.lines).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(page.reloads()).toBe(0);
  });

  it("opens on a line that broke before its first word and got through after", async () => {
    const page = await reading();
    page.lines[0]?.dropped();
    await page.read();
    page.lines[0]?.back();
    await page.hello();
    await page.stateComes();
    expect(page.app()).toStrictEqual(STATE);
    expect(page.lines).toHaveLength(1);
  });

  it("tells the app nothing of a request that fails on the line after the one whose state came", async () => {
    const page = await reading();
    await page.hello("line-1");
    await page.stateComes({ you: "before" });
    page.takes(502);
    page.lines[0]?.says("reopen");
    await page.hello("line-2");
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.lines).toHaveLength(3);
    page.takes(204);
    await page.hello("line-3");
    await page.stateComes();
    await page.read();
    expect(page.heard).toStrictEqual([STATE]);
    expect(page.app()).toStrictEqual(STATE);
    expect(page.reloads()).toBe(0);
  });

  it("asks again on the line that the browser brings back, and the app gets only that state", async () => {
    const page = await reading();
    await page.hello("line-1");
    await page.stateComes({ you: "before" });
    await page.event("before");
    await page.hello("line-2");
    expect(page.asked).toStrictEqual(["snapshot", "snapshot"]);
    await page.stateComes();
    await page.event("after");
    await page.read();
    expect(page.heard).toStrictEqual([STATE, "after"]);
    expect(page.reloads()).toBe(0);
  });

  it("asks for another line, and doesn't load again, when its own is closed for good", async () => {
    const page = await reading();
    await page.hello();
    await page.stateComes({ you: "before" });
    page.lines[0]?.refused();
    await settle();
    expect(page.lines).toHaveLength(2);
    await page.hello("line-2");
    await page.stateComes();
    await page.read();
    expect(page.heard).toStrictEqual([STATE]);
    expect(page.reloads()).toBe(0);
  });

  it("asks for another line when the server says that who sees what has changed", async () => {
    const page = await reading();
    await page.hello();
    await page.stateComes({ you: "before" });
    page.lines[0]?.says("reopen");
    await settle();
    expect(page.lines).toHaveLength(2);
    await page.hello("line-2");
    await page.stateComes();
    await page.read();
    expect(page.heard).toStrictEqual([STATE]);
    expect(page.reloads()).toBe(0);
  });

  // 410: the server doesn't know the line, as when the browser's key was
  // changed as it opened (src/server/folder-key.ts).
  it.each([0, 410, 429, 502])(
    "after a %i, asks for another line a little later each time, and never loads again",
    async (status) => {
      const page = await reading(status);
      const waits = [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000];
      for (const [n, wait] of waits.entries()) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await page.hello(`line-${n}`);
        // oxlint-disable-next-line no-await-in-loop -- the same
        await vi.advanceTimersByTimeAsync(wait - 1);
        expect(page.lines).toHaveLength(n + 1);
        // oxlint-disable-next-line no-await-in-loop -- the same
        await vi.advanceTimersByTimeAsync(1);
        expect(page.lines).toHaveLength(n + 2);
      }
      expect(page.reloads()).toBe(0);
      expect(
        page.lines.slice(0, -1).every((line) => line.readyState === 2)
      ).toBeTruthy();
      // The state may still come on the last one.
      await page.hello("line-last");
      await page.stateComes();
      expect(tries()).toBeUndefined();
      await page.read();
      expect(page.app()).toStrictEqual(STATE);
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(page.reloads()).toBe(0);
    }
  );

  it.each([0, 410, 429, 502])(
    "after a %i, the app that is read meanwhile waits for the next line, and nothing loads again",
    async (status) => {
      const page = await reading(status);
      await page.hello("line-1");
      await vi.advanceTimersByTimeAsync(500);
      await page.read();
      expect(page.connected()).toBeFalsy();
      page.takes(204);
      await vi.advanceTimersByTimeAsync(500);
      expect(page.lines).toHaveLength(2);
      await page.hello("line-2");
      await page.stateComes();
      expect(page.heard).toStrictEqual([STATE]);
      expect(page.reloads()).toBe(0);
    }
  );

  it("goes on with its line when the state comes all the same during that wait", async () => {
    const page = await reading(502);
    await page.hello();
    await page.read();
    await vi.advanceTimersByTimeAsync(900);
    await page.stateComes();
    expect(page.app()).toStrictEqual(STATE);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(page.lines).toHaveLength(1);
    expect(page.reloads()).toBe(0);
  });

  it("leaves alone the line that came back during that wait", async () => {
    const page = await reading(502);
    await page.hello("line-1");
    await vi.advanceTimersByTimeAsync(500);
    page.takes(204);
    await page.hello("line-2");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(page.lines).toHaveLength(1);
    await page.stateComes();
    await page.read();
    expect(page.heard).toStrictEqual([STATE]);
  });

  // The page checks every 10 s.
  it.each([
    ["a minute of silence after its state", true, 70_000],
    ["five minutes of silence before it", false, 310_000],
  ])(
    "asks for another line, and doesn't load again, after %s",
    async (_what, came, silence) => {
      const page = await reading();
      await page.hello("line-1");
      if (came) {
        await page.stateComes({ you: "before" });
      }
      await vi.advanceTimersByTimeAsync(silence - 1);
      expect(page.lines).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(page.lines).toHaveLength(2);
      await page.hello("line-2");
      await page.stateComes();
      await page.read();
      expect(page.heard).toStrictEqual([STATE]);
      expect(page.reloads()).toBe(0);
    }
  );

  it("asks for another line when the server couldn't read the state", async () => {
    const page = await reading();
    await page.hello();
    await page.fails(FIRST, true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.lines).toHaveLength(2);
    await page.hello("line-2");
    await page.stateComes();
    await page.read();
    expect(page.heard).toStrictEqual([STATE]);
    expect(page.reloads()).toBe(0);
  });

  it("listens no more to a request that went for the line before", async () => {
    const page = await reading(502);
    const answers = new Gate();
    page.holdBack(answers.passed());
    await page.hello("line-1");
    page.holdBack();
    page.takes(204);
    page.lines[0]?.says("reopen");
    await settle();
    await page.hello("line-2");
    answers.open();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(page.lines).toHaveLength(2);
    expect(tries()).toBeUndefined();
    await page.stateComes();
    await page.read();
    expect(page.heard).toStrictEqual([STATE]);
  });

  it("tells the app, once it is read, of a no that asking again can't change", async () => {
    const page = await reading(403);
    await page.hello();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(page.lines).toHaveLength(1);
    await page.read();
    expect(page.app()).toBeInstanceOf(Error);
    expect(page.reloads()).toBe(0);
  });

  it("loads again when the app itself asks for that", async () => {
    const page = await reading();
    page.startsOver();
    await settle();
    expect(page.reloads()).toBe(1);
  });

  it("loads again, as ever, when the line comes back once the app has its port", async () => {
    const page = await reading();
    await page.hello("line-1");
    await page.stateComes();
    await page.read();
    await page.hello("line-2");
    expect(page.reloads()).toBe(1);
    expect(page.lines).toHaveLength(1);
  });
});

// The server gives the page in the language of whoever opens it, and what the
// page says once their access ends is in that one, whatever their browser's is.
describe("what a page says when its device is signed out as it opens", () => {
  beforeEach(() => {
    kept = new Map();
    vi.useFakeTimers();
  });

  afterEach(() => {
    chosen = "en";
    browserSpeaks = "en-US";
    setLang("pt");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const EN = "This device has been signed out of";
  const PT = "Este aparelho foi desconectado de";
  const TR = "oturumu kapatıldı";
  describe.each([
    { browser: "pt-BR", language: "en", says: EN },
    { browser: "en-US", language: "pt", says: PT },
    { browser: "pt-BR", language: "tr", says: TR },
    // None of theirs is known: the installation's.
    { browser: "en-US", installation: "tr", language: undefined, says: TR },
    // The pseudo-language, which is made of English.
    { browser: "pt-BR", language: "qps", says: EN },
  ])(
    "to someone whose language is $language, in a browser in $browser",
    ({ browser, installation = "pt", language, says }) => {
      it.each([
        { app: false, state: false, when: "before the app is read" },
        { app: true, state: false, when: "between the app and its state" },
        { app: true, state: true, when: "after the state" },
      ])("is in their language $when", async ({ app, state }) => {
        setLang(installation);
        chosen = language;
        browserSpeaks = browser;
        const page = await reading();
        await page.hello();
        if (app) {
          await page.read();
        }
        if (state) {
          await page.stateComes();
        }
        expect(page.connected()).toBe(app);
        expect(page.app()).toStrictEqual(state ? STATE : "waiting");
        page.signOut();
        page.lines[0]?.refused();
        await settle();
        expect(page.document.body.textContent).toContain(says);
      });
    }
  );
});

describe("a line refused before its first word", () => {
  type Page = Awaited<ReturnType<typeof start>>;

  beforeEach(() => {
    kept = new Map();
    vi.useFakeTimers();
    // The longest of each wait: 1 s, 2 s, 4 s, up to 30 s.
    vi.spyOn(Math, "random").mockReturnValue(1);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ["8 seconds", 8000],
    ["an hour", HOUR],
  ])(
    "opens the page after %s of refusals, without loading it again",
    async (_what, refusedFor) => {
      const page = await start(204, 502, true);
      await vi.advanceTimersByTimeAsync(refusedFor);
      page.refuses(false);
      await vi.advanceTimersByTimeAsync(30_000);
      await page.hello();
      await page.stateComes();
      expect(page.app()).toStrictEqual(STATE);
      const { length } = page.lines;
      page.networkBack();
      page.looks("visible");
      await vi.advanceTimersByTimeAsync(30_000);
      expect(page.lines).toHaveLength(length);
      expect(page.reloads()).toBe(0);
    }
  );

  // Each page takes a moment of its own within each wait, so those refused
  // together don't all ask together.
  it.each([
    ["earliest", 0, [500, 1000, 2000, 4000, 8000, 15_000, 15_000]],
    ["latest", 1, [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]],
  ])(
    "asks only for the line, for as long as it is refused, at the %s of each wait",
    async (_what, random, waits) => {
      vi.spyOn(Math, "random").mockReturnValue(random);
      const page = await start(204, 502, true);
      await vi.advanceTimersByTimeAsync(HOUR);
      const waited = page.linesAt
        .slice(1)
        .map((at, n) => at - (page.linesAt[n] ?? 0));
      expect(waited.slice(0, waits.length)).toStrictEqual(waits);
      expect(new Set(waited.slice(waits.length))).toStrictEqual(
        new Set(waits.slice(-1))
      );
      expect(page.reloads()).toBe(0);
      expect(tries()).toBeUndefined();
    }
  );

  it.each([
    [
      "the network comes back",
      (page: Page) => {
        page.networkBack();
      },
    ],
    [
      "the page is on screen again",
      (page: Page) => {
        page.looks("visible");
      },
    ],
  ])(
    "asks at once when %s, instead of the try that waited",
    async (_what, happens) => {
      const page = await start(204, 502, true);
      // Asked at 0, 1, 3, 7, 15 and 31 s. The next one would be at 61 s.
      await vi.advanceTimersByTimeAsync(40_000);
      page.looks("hidden");
      await settle();
      expect(page.lines).toHaveLength(6);
      happens(page);
      await vi.advanceTimersByTimeAsync(40_000);
      expect(page.linesAt.slice(6)).toStrictEqual([
        40_000, 41_000, 43_000, 47_000, 55_000, 71_000,
      ]);
    }
  );

  it("asks for no other line while one is on its way", async () => {
    const page = await start(204);
    page.networkBack();
    page.looks("visible");
    await vi.advanceTimersByTimeAsync(29_000);
    expect(page.lines).toHaveLength(1);
  });

  // Between a refusal and the wait, the page asks whether it still has access.
  it("goes on after 10 s when that question gets no answer, one line at a time", async () => {
    const page = await start(204);
    page.silent();
    page.lines[0]?.refused();
    await vi.advanceTimersByTimeAsync(5000);
    page.networkBack();
    page.looks("visible");
    await vi.advanceTimersByTimeAsync(7000);
    expect(page.linesAt).toStrictEqual([0, 11_000]);
    expect(page.reloads()).toBe(0);
  });

  it("says that the device was signed out, and asks for no more lines", async () => {
    const page = await start(204, 502, true);
    await vi.advanceTimersByTimeAsync(8000);
    page.signOut();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(page.document.body.textContent).toContain("signed out");
    const { length } = page.lines;
    page.networkBack();
    page.looks("visible");
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(page.lines).toHaveLength(length);
    expect(page.reloads()).toBe(0);
  });

  it("asks for no more lines once the page is starting over", async () => {
    const page = await start(204, 502, true);
    await vi.advanceTimersByTimeAsync(8000);
    const { length } = page.lines;
    page.startsOver();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(page.lines).toHaveLength(length);
    expect(page.reloads()).toBe(1);
  });
});

// A proxy may take the line and pass nothing of it: the browser never says so.
describe("a line that says nothing", () => {
  beforeEach(() => {
    kept = new Map();
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(1);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("gives its place to another after 30 s, with the waits of a refused one between them, and nothing loads again", async () => {
    const page = await reading();
    await vi.advanceTimersByTimeAsync(302_000);
    // 30 s each, and then 1, 2, 4, 8, 16, 30 and 30 s.
    expect(page.linesAt).toStrictEqual([
      0, 31_000, 63_000, 97_000, 135_000, 181_000, 241_000, 301_000,
    ]);
    expect(
      page.lines.slice(0, -1).every((line) => line.readyState === 2)
    ).toBeTruthy();
    await page.hello();
    await page.stateComes();
    await page.read();
    expect(page.app()).toStrictEqual(STATE);
    await vi.advanceTimersByTimeAsync(MINUTE - 1);
    expect(page.lines).toHaveLength(8);
    expect(page.reloads()).toBe(0);
    expect(tries()).toBeUndefined();
  });

  it("brings nothing once another took its place", async () => {
    const page = await reading();
    await vi.advanceTimersByTimeAsync(31_000);
    page.lines[0]?.says("hello", "line-1");
    page.lines[0]?.sends({ id: FIRST, result: { you: "before" } });
    await settle();
    expect(page.asked).toStrictEqual([]);
    await page.hello("line-2");
    await page.stateComes();
    await page.read();
    expect(page.asked).toStrictEqual(["snapshot"]);
    expect(page.heard).toStrictEqual([STATE]);
  });

  it("has all of its time on a slow network, and no limit once it said hello", async () => {
    const page = await reading();
    await vi.advanceTimersByTimeAsync(29_900);
    await page.hello();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(page.lines).toHaveLength(1);
    await page.stateComes();
    await page.read();
    expect(page.app()).toStrictEqual(STATE);
  });

  // The computer slept, or the phone kept the page still: its clock went on, and
  // what came meanwhile is read only now.
  it("isn't counted while the page was asleep", async () => {
    const page = await reading();
    await vi.advanceTimersByTimeAsync(10_000);
    page.looks("hidden");
    vi.setSystemTime(Date.now() + HOUR);
    page.looks("visible");
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.lines).toHaveLength(1);
    await page.hello();
    await page.stateComes();
    await page.read();
    expect(page.app()).toStrictEqual(STATE);
    expect(page.lines).toHaveLength(1);
  });

  // The browser tries again by itself after a drop, and that try may be the one
  // that a proxy keeps.
  it.each([
    ["before its first word", false],
    ["before its state", true],
  ])(
    "counts from the drop when the line broke %s",
    async (_what, saidHello) => {
      const page = await reading();
      await vi.advanceTimersByTimeAsync(20_000);
      if (saidHello) {
        await page.hello("line-1");
      }
      page.lines[0]?.dropped();
      await vi.advanceTimersByTimeAsync(30_999);
      expect(page.lines).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(page.lines).toHaveLength(2);
      expect(page.lines[0]?.readyState).toBe(2);
      await page.hello("line-2");
      await page.stateComes();
      await page.read();
      expect(page.heard).toStrictEqual([STATE]);
      expect(page.reloads()).toBe(0);
    }
  );

  it("loads again after the same wait when the app was there and its state wasn't", async () => {
    const page = await load(204);
    page.line.dropped();
    await vi.advanceTimersByTimeAsync(30_999);
    expect(page.reloads()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(page.reloads()).toBe(1);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(page.lines).toHaveLength(1);
    expect(page.reloads()).toBe(1);
  });

  it("is left to the minute without a word, as ever, once the app is open", async () => {
    const page = await load(204);
    await page.stateComes();
    page.line.dropped();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(page.lines).toHaveLength(1);
    expect(page.reloads()).toBe(0);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(page.reloads()).toBe(1);
  });

  it("asks at once, and once, when the network and the page come back during the wait after it", async () => {
    const page = await reading();
    // Asked at 0, 31, 63, 97 and 135 s, and the next one would be at 181 s.
    await vi.advanceTimersByTimeAsync(166_000);
    expect(page.lines).toHaveLength(5);
    page.networkBack();
    page.looks("visible");
    await settle();
    expect(page.linesAt.slice(5)).toStrictEqual([166_000]);
  });

  it("says that the device was signed out, and gives the app nothing", async () => {
    writes();
    const page = await reading();
    page.signOut();
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(later(page)).resolves.toStrictEqual(OVER);
  });
});

// The network came back, or the page is on screen again, while it waits to ask
// again for the state that didn't come. A phone that wakes tells of both.
describe("a page that comes back during the wait for its state", () => {
  type Page = Awaited<ReturnType<typeof start>>;
  const network = (page: Page): void => {
    page.networkBack();
  };
  const screen = (page: Page): void => {
    page.looks("visible");
  };
  const comesBack: [string, ((page: Page) => void)[]][] = [
    ["the network is back", [network]],
    ["the page is on screen again", [screen]],
    ["both happen", [network, screen]],
  ];

  beforeEach(() => {
    // Five tries before this one: it would wait 30 s.
    kept = new Map([["tucano:first-state-tries", "5"]]);
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(1);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(comesBack)(
    "asks for another line at once, and once, when %s, and then waits as long as before",
    async (_what, happen) => {
      const page = await reading(502);
      await page.hello("line-1");
      await vi.advanceTimersByTimeAsync(5000);
      for (const one of happen) {
        one(page);
      }
      await settle();
      expect(page.linesAt).toStrictEqual([0, 5000]);
      expect(page.lines[0]?.readyState).toBe(2);
      // It fails again: coming back made one try of it, and the count goes on.
      await page.hello("line-2");
      await vi.advanceTimersByTimeAsync(29_999);
      expect(page.lines).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(page.linesAt).toStrictEqual([0, 5000, 35_000]);
      expect(tries()).toBe("7");
      expect(page.reloads()).toBe(0);
    }
  );

  it.each(comesBack)(
    "loads again at once, and once, when %s and its app is already there",
    async (_what, happen) => {
      const page = await load(502);
      await vi.advanceTimersByTimeAsync(5000);
      expect(page.reloads()).toBe(0);
      for (const one of happen) {
        one(page);
      }
      await settle();
      expect(page.reloads()).toBe(1);
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(page.reloads()).toBe(1);
      expect(tries()).toBe("6");
    }
  );

  it.each(comesBack)(
    "leaves alone the line whose state is on its way when %s",
    async (_what, happen) => {
      const page = await reading();
      await page.hello();
      for (const one of happen) {
        one(page);
      }
      await vi.advanceTimersByTimeAsync(5000);
      expect(page.lines).toHaveLength(1);
      expect(page.asked).toStrictEqual(["snapshot"]);
    }
  );
});

// After a restart, many pages fail together: each takes a moment of its own
// within each wait.
describe("the moment at which a page asks again for its state", () => {
  beforeEach(() => {
    kept = new Map();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ["earliest", 0, [500, 1000, 2000, 4000, 8000, 15_000, 15_000]],
    ["middle", 0.5, [750, 1500, 3000, 6000, 12_000, 22_500, 22_500]],
    ["latest", 1, [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]],
  ])(
    "is in the second half of each wait: the %s",
    async (_what, random, waits) => {
      vi.spyOn(Math, "random").mockReturnValue(random);
      const page = await reading(502);
      for (const [n, wait] of waits.entries()) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await page.hello(`line-${n}`);
        // oxlint-disable-next-line no-await-in-loop -- the same
        await vi.advanceTimersByTimeAsync(wait);
      }
      const waited = page.linesAt
        .slice(1)
        .map((at, n) => at - (page.linesAt[n] ?? 0));
      expect(waited).toStrictEqual(waits);
      expect(page.reloads()).toBe(0);
    }
  );
});

// One load of the page on a server that has this version: how many times it loads
// again, which is once at most, for it is on its way out then. Otherwise it opens.
const loadsAgain = async (version: string): Promise<number> => {
  const page = await start(204);
  await page.has(version);
  await page.hello();
  const again = page.reloads();
  if (again === 0) {
    expect(page.asked).toStrictEqual(["snapshot"]);
    await page.stateComes();
    expect(page.app()).toStrictEqual(STATE);
  } else {
    expect(page.asked).toStrictEqual([]);
  }
  return again;
};

// The servers that answer at the address, one after the other, and how many
// times the page loads again before it opens. It gives up at the tenth.
const loadsUntilOpen = async (
  versions: string[],
  before = 0
): Promise<number> => {
  const again = await loadsAgain(versions[before % versions.length] ?? "");
  return again === 0 || before === 10
    ? before
    : await loadsUntilOpen(versions, before + 1);
};

describe("a page of another version than the server's", () => {
  const TRIES = "tucano:new-page-tries";

  beforeEach(() => {
    kept = new Map();
    thisPage = "v1";
    vi.useFakeTimers();
  });

  afterEach(() => {
    thisPage = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("loads again before the app may ask for anything, and asks for no state", async () => {
    const page = await start(204);
    const heard = vi.fn<() => void>();
    window.addEventListener("tucano:reloading", heard);
    await page.has("v2");
    await page.hello();
    expect(page.reloads()).toBe(1);
    expect(heard).toHaveBeenCalledOnce();
    expect(page.connected()).toBeFalsy();
    expect(page.asked).toStrictEqual([]);
    // It is on its way out: no other line, and no other load.
    await vi.advanceTimersByTimeAsync(HOUR);
    page.networkBack();
    await settle();
    expect(page.lines).toHaveLength(1);
    expect(page.reloads()).toBe(1);
  });

  it("leaves what the page before it kept in the tab", async () => {
    kept.set("tucano-drafts", "not sent yet");
    await expect(loadsAgain("v2")).resolves.toBe(1);
    expect(kept.get("tucano-drafts")).toBe("not sent yet");
  });

  it.each([
    ["is the server's", "v1", "v1"],
    ["doesn't say which it is", undefined, "v2"],
  ])("opens as it came when it %s", async (_what, mine, version) => {
    thisPage = mine;
    await expect(loadsAgain(version)).resolves.toBe(0);
  });

  it("opens as it came on a server that doesn't say which page it has", async () => {
    const page = await load(204);
    await page.stateComes();
    expect(page.app()).toStrictEqual(STATE);
    expect(page.reloads()).toBe(0);
  });

  it.each([
    ["one server, behind a proxy that keeps the page", ["v2"], 2],
    ["two servers of other versions", ["v2", "v3"], 4],
  ])("stops loading again with %s", async (_what, versions, most) => {
    await expect(loadsUntilOpen(versions)).resolves.toBe(most);
    // Not for as long as they are the same versions, and again for the next one.
    await expect(loadsUntilOpen(versions)).resolves.toBe(0);
    await expect(loadsAgain("v4")).resolves.toBe(1);
  });

  it("forgets how many times it did once it is the server's", async () => {
    await expect(loadsAgain("v2")).resolves.toBe(1);
    await expect(loadsAgain("v2")).resolves.toBe(1);
    await expect(loadsAgain("v1")).resolves.toBe(0);
    expect([...kept.keys()]).not.toContain(TRIES);
    await expect(loadsAgain("v2")).resolves.toBe(1);
  });

  it.each([
    [
      "refuses to keep the count",
      () => {
        throw new Error("blocked");
      },
    ],
    ["loses the count", () => kept],
  ])("never loads again in a tab that %s", async (_what, set) => {
    kept.set = set;
    await expect(loadsAgain("v2")).resolves.toBe(0);
  });

  // The page that was open during the update: it loads again as its line comes
  // back, and what the server says of its page adds nothing to that.
  it("loads again once when it was open, and counts nothing", async () => {
    const page = await load(204);
    await page.stateComes();
    page.line.dropped();
    page.line.back();
    await page.has("v2");
    expect(page.reloads()).toBe(0);
    await page.hello("line-2");
    expect(page.reloads()).toBe(1);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(page.reloads()).toBe(1);
    expect([...kept.keys()]).not.toContain(TRIES);
  });
});

describe("what the server says ahead of the state", () => {
  const LIST = { conversations: [], you: { id: "ana", name: "Ana" } };

  beforeEach(() => {
    kept = new Map();
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(1);
  });

  afterEach(() => {
    address = "";
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ["a conversation", "#/c/geral", "geral"],
    ["an id that needs care", "#/c/a%2Fb%26c", "a%2Fb%26c"],
    ["a thread beside it", "#/c/geral/t/m1", ""],
    ["another screen", "#/board", ""],
    ["a broken address", "#/c/%E0%A4%A", ""],
    ["none", "", ""],
  ])(
    "is asked for with the line, with %s in the address",
    async (_what, hash, open) => {
      address = hash;
      const { linesTo } = await start(204);
      expect(linesTo).toStrictEqual([`./events?first=${open}`]);
    }
  );

  it("is drawn while the app is still being read, and the state opens the app as ever", async () => {
    const page = await start(204, 502, false, true);
    await page.hello();
    await page.saysFirst(LIST);
    const drawn = page.draws();
    expect(drawn).toStrictEqual([LIST]);
    await page.stateComes();
    await page.read();
    expect(page.app()).toStrictEqual(STATE);
    expect(page.heard).toStrictEqual([STATE]);
    expect(drawn).toStrictEqual([LIST]);
    expect(page.asked).toStrictEqual(["snapshot"]);
  });

  it("is not the state: without one, the page starts over as it did", async () => {
    const page = await start(502);
    await page.hello();
    await page.saysFirst(LIST);
    expect(page.app()).toBe("waiting");
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.reloads()).toBe(1);
    expect(tries()).toBe("1");
  });

  it("changes nothing when it never comes, or comes after the state", async () => {
    const page = await start(204);
    await page.hello();
    const drawn = page.draws();
    await page.stateComes();
    await page.saysFirst(LIST);
    expect(page.app()).toStrictEqual(STATE);
    expect(drawn).toStrictEqual([]);
    expect(page.draws()).toStrictEqual([]);
  });

  it("leaves the screen when the server takes it back, and the one read again takes its place", async () => {
    const page = await start(204);
    await page.hello();
    const drawn = page.draws();
    await page.saysFirst(LIST);
    await page.saysFirst(null);
    expect(drawn).toStrictEqual([LIST, null]);
    const again = { ...LIST, conversations: [{ id: "geral" }] };
    await page.saysFirst(again);
    expect(drawn).toStrictEqual([LIST, null, again]);
    expect(page.reloads()).toBe(0);
  });

  it("is taken back with its state still waiting for the app", async () => {
    const page = await start(204, 502, false, true);
    await page.hello();
    const drawn = page.draws();
    await page.saysFirst(LIST);
    await page.stateComes();
    await page.saysFirst(null);
    expect(drawn).toStrictEqual([LIST, null]);
  });

  it("leaves the screen at once when the server starts the page over, though nothing loads again yet", async () => {
    const page = await start(204);
    await page.hello();
    const drawn = page.draws();
    await page.saysFirst(LIST);
    page.silent();
    page.lines[0]?.says("reopen");
    expect(drawn).toStrictEqual([LIST, null]);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(page.reloads()).toBe(0);
  });

  it("goes with the line that brought it, and the next line brings another", async () => {
    const page = await start(204, 502, false, true);
    await page.hello();
    const drawn = page.draws();
    await page.saysFirst(LIST);
    page.lines[0]?.dropped();
    expect(drawn).toStrictEqual([LIST, null]);
    page.lines[0]?.back();
    await page.hello("line-2");
    await page.saysFirst(LIST);
    expect(drawn).toStrictEqual([LIST, null, LIST]);
  });

  it.each([
    ["the app there", false],
    ["the app still being read", true],
  ])(
    "leaves the screen when the request for the state finds the device signed out, with %s",
    async (_what, still) => {
      const page = await start(401, 502, false, still);
      const drawn = page.draws();
      // Both before the request is answered.
      page.lines[0]?.says("hello", "line-1");
      page.lines[0]?.says(FIRST_ANSWER, JSON.stringify(LIST));
      expect(drawn).toStrictEqual([LIST]);
      await settle();
      expect(page.document.body.textContent).toContain("signed out");
      expect(drawn).toStrictEqual([LIST, null]);
    }
  );

  it("leaves the screen when its line is refused, before anyone asks why", async () => {
    const page = await start(204);
    const drawn = page.draws();
    await page.hello();
    await page.saysFirst(LIST);
    page.signOut();
    page.lines[0]?.refused();
    expect(drawn).toStrictEqual([LIST, null]);
  });

  it("leaves the screen when the state is refused", async () => {
    const page = await start(204);
    await page.hello();
    const drawn = page.draws();
    await page.saysFirst(LIST);
    await page.fails(FIRST);
    expect(drawn).toStrictEqual([LIST, null]);
    // One that was still on its way doesn't cover what the app says of it.
    await page.saysFirst(LIST);
    expect(drawn).toStrictEqual([LIST, null]);
  });

  it("doesn't cover what the app says when the request for the state was refused", async () => {
    const page = await start(403);
    await page.hello();
    expect(page.app()).toBeInstanceOf(Error);
    const drawn = page.draws();
    await page.saysFirst(LIST);
    expect(drawn).toStrictEqual([]);
  });

  it("is only drawn: a drawing that fails keeps no page from starting over", async () => {
    const said = vi.spyOn(console, "error").mockReturnValue();
    const page = await start(204);
    await page.hello();
    await page.saysFirst(LIST);
    const broken = new Error("nowhere to draw");
    page.draws(broken);
    page.lines[0]?.says("reopen");
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    expect(said.mock.calls).toStrictEqual([[broken]]);
    expect(page.reloads()).toBe(1);
  });

  it("marks nothing as read", async () => {
    address = "#/c/geral";
    const page = await start(204);
    await page.hello();
    await page.saysFirst({ ...LIST, open: { id: "geral", messages: [] } });
    expect(page.asked).toStrictEqual(["snapshot"]);
    expect(page.posted).toStrictEqual(["./rpc?c=line-1"]);
  });
});
