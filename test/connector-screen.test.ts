// What a connected service's own page may say to the window around it, what it
// hears back, and which pages are opened at all (docs/adr/0011).
import { readFileSync } from "node:fs";
import path from "node:path";
import { createContext, runInContext } from "node:vm";

import { afterEach, describe, expect, it, vi } from "vitest";

import { RemoteError } from "../src/core/remote-mcp/problem";
import { remoteFetch } from "../src/core/remote-mcp/reach";
import { screenIn, screenOf } from "../src/core/remote-mcp/screens";
import { withRemote } from "../src/core/remote-mcp/session";
import type { RemoteSession } from "../src/core/remote-mcp/session";
import { ScreenHost } from "../src/renderer/src/connector-screen-host";
import type { ScreenHostOptions } from "../src/renderer/src/connector-screen-host";
import {
  FailedError,
  NoAnswer,
  NotSent,
  Refused,
  RpcRejection,
} from "../src/renderer/src/rpc-errors";
import {
  screenIdOf,
  screenMessage,
  screenPage,
  screenPath,
  screenSaid,
  SCREEN_HEADERS,
  SCREEN_LIMITS,
  SCREEN_SANDBOX,
  servedFrames,
} from "../src/shared/connector-screen";
import type {
  ScreenAnswer,
  ScreenResult,
} from "../src/shared/connector-screen";
import { frameMayLeave } from "../src/shared/mini-app-kit";
import { fakeRemote } from "./helpers/fake-remote-mcp";
import type { FakeRemote } from "./helpers/fake-remote-mcp";

const ADDRESS = "ui://issues/form";
const TYPE = "text/html;profile=mcp-app";
const HTML = "<!doctype html><p>A form</p>";
const same = (words: string): string => words;
const unsigned = (words: string): string => words.replaceAll("secret", "");
const held = (o: Record<string, unknown> = {}) => ({
  contents: [{ mimeType: TYPE, text: HTML, uri: ADDRESS, ...o }],
});

describe("the page a service hands over", () => {
  it("opens when it is the one asked for, of the one kind there is", () => {
    expect(screenIn(held(), ADDRESS)).toStrictEqual({ page: HTML });
    expect(
      screenIn(held({ mimeType: "Text/HTML; profile=mcp-app" }), ADDRESS)
    ).toStrictEqual({ page: HTML });
    const blob = Buffer.from(HTML).toString("base64");
    expect(
      screenIn({ contents: [{ blob, mimeType: TYPE, uri: ADDRESS }] }, ADDRESS)
    ).toStrictEqual({ page: HTML });
  });

  it.each([
    ["another address", held({ uri: "ui://issues/other" })],
    ["a plain page", held({ mimeType: "text/html" })],
    ["no kind", held({ mimeType: undefined })],
    ["an empty page", held({ text: "  " })],
    ["nothing", { contents: [] }],
    ["two pages", { contents: [...held().contents, ...held().contents] }],
    [
      "bytes that are no text",
      { contents: [{ blob: "/////w==", mimeType: TYPE, uri: ADDRESS }] },
    ],
  ])("does not open %s", (_, read) => {
    expect(screenIn(read, ADDRESS)).toStrictEqual({ problem: "invalid" });
  });

  it("does not open past the limit, counted in bytes", () => {
    const atLimit = "a".repeat(SCREEN_LIMITS.page);
    expect(screenIn(held({ text: atLimit }), ADDRESS)).toStrictEqual({
      page: atLimit,
    });
    const tooLarge = { problem: "too-large" };
    expect(screenIn(held({ text: `${atLimit}a` }), ADDRESS)).toStrictEqual(
      tooLarge
    );
    const wide = "é".repeat(SCREEN_LIMITS.page / 2 + 1);
    expect(screenIn(held({ text: wide }), ADDRESS)).toStrictEqual(tooLarge);
  });

  it.each([
    "baseUriDomains",
    "connectDomains",
    "frameDomains",
    "resourceDomains",
  ])("does not open when it needs somewhere outside: %s", (place) => {
    const asks = (domains: unknown) =>
      screenIn(held({ _meta: { ui: { csp: { [place]: domains } } } }), ADDRESS);
    expect(asks(["https://elsewhere.example"])).toStrictEqual({
      problem: "origins",
    });
    expect(asks([])).toStrictEqual({ page: HTML });
  });
});

describe("what a tool says of its interface", () => {
  it("is where it is, and who may call the tool", () => {
    const ui = { resourceUri: ADDRESS, visibility: ["app"] };
    expect(screenOf({ ui }, same)).toStrictEqual({
      audience: "app",
      screen: ADDRESS,
    });
    expect(screenOf({ "ui/resourceUri": ADDRESS }, same)).toStrictEqual({
      audience: "both",
      screen: ADDRESS,
    });
    expect(screenOf(undefined, same)).toStrictEqual({
      audience: "both",
      screen: null,
    });
  });

  it.each([
    "https://elsewhere.example/page",
    "ui://",
    "ui://a b",
    `ui://${"a".repeat(300)}`,
    7,
  ])("is nowhere at %s", (resourceUri) => {
    expect(screenOf({ ui: { resourceUri } }, same).screen).toBeNull();
  });

  it("never takes what signs in to the service along", () => {
    const ui = { resourceUri: "ui://issues/secret" };
    expect(screenOf({ ui }, unsigned).screen).toBeNull();
  });

  it.each([[["model"]], [[]], ["app"], [[7]]])(
    "leaves %j to the agent alone",
    (visibility) => {
      expect(screenOf({ ui: { visibility } }, same).audience).toBe("model");
    }
  );
});

describe("asking a service for an interface", () => {
  const running: FakeRemote[] = [];
  afterEach(async () => {
    for (const fake of running.splice(0)) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time is enough
      await fake.close();
    }
  });
  const TOOL = {
    _meta: { ui: { resourceUri: ADDRESS, visibility: ["app"] } },
    name: "issue_form",
  };
  const ask = async <T>(
    screens: boolean,
    work: (s: RemoteSession) => Promise<T>
  ): Promise<{ done: T; fake: FakeRemote }> => {
    const fake = await fakeRemote({
      auth: { token: "fixture-opens-nothing" },
      tools: [TOOL],
    });
    running.push(fake);
    fake.resources[ADDRESS] = held({ text: `${HTML}fixture-opens-nothing` });
    const done = await withRemote(
      { screens, token: "fixture-opens-nothing", url: fake.url },
      {
        fetch: remoteFetch({ internal: [fake.origin] }),
        name: "Acme Team",
        signal: AbortSignal.timeout(5000),
      },
      work
    );
    return { done, fake };
  };

  const offered = async (screens: boolean) => {
    const { done, fake } = await ask(screens, async (s) => await s.tools());
    return { greeted: fake.greeted[0], tool: done.tools[0] };
  };

  it("says it can show one only where they may open", async () => {
    const { greeted, tool } = await offered(true);
    expect(greeted).toMatchObject({
      extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [TYPE] } },
    });
    expect(tool).toMatchObject({ audience: "app", screen: ADDRESS });
    const without = await offered(false);
    expect(without.greeted).toStrictEqual({});
    expect(without.tool).toMatchObject({ audience: "both", screen: null });
  });

  it("reads it once let go, and never with what signs in to the service", async () => {
    const order: string[] = [];
    const { done, fake } = await ask(
      true,
      async (s) =>
        await s.screen(ADDRESS, async (go) => {
          order.push("asked");
          await Promise.resolve();
          go();
        })
    );
    expect(order).toStrictEqual(["asked"]);
    expect(done).toStrictEqual({ page: `${HTML}[removed]` });
    expect(fake.calls).toStrictEqual([]);
    const held_back = vi.fn<() => Promise<void>>(async () => {});
    await expect(
      ask(true, async (s) => await s.screen(ADDRESS, held_back))
    ).rejects.toBeInstanceOf(RemoteError);
    expect(held_back).toHaveBeenCalledOnce();
    expect(
      running.at(-1)?.asked.filter(({ rpc }) => rpc === "resources/read")
    ).toStrictEqual([]);
  });
});

const rpc = (method: string, params?: unknown, id?: unknown) => ({
  jsonrpc: "2.0",
  method,
  ...(params === undefined ? {} : { params }),
  ...(id === undefined ? {} : { id }),
});

// A page that looks at who called it, as an error's stack tells in Chromium.
const CURIOUS = `({ postMessage(message) {
  told.push(JSON.stringify(message))
  Error.prepareStackTrace = (_, calls) => calls.map((call) => String(call.getFunction()))
  seen.push(...new Error().stack)
} })`;
// Our own words in a page, run as a browser would, and what they tell.
const ours = (key: string) => {
  const script =
    /<script>(?<words>.*)<\/script>/su.exec(screenPage("", key))?.groups
      ?.words ?? "";
  // An event as a browser makes it: its parts are read through its kind.
  class Made {
    readonly isTrusted: boolean;
    readonly #o: Record<string, unknown>;
    constructor(o: Record<string, unknown>) {
      this.#o = o;
      this.isTrusted = o.isTrusted !== false;
    }
    get key(): unknown {
      return this.#o.key;
    }
    get repeat(): unknown {
      return this.#o.repeat;
    }
    get target(): unknown {
      return this.#o.target;
    }
    get type(): unknown {
      return this.#o.type;
    }
  }
  const hears: [string, (e: object) => void][] = [];
  const told: string[] = [];
  const seen: string[] = [];
  let shown = script;
  const document = {
    currentScript: {
      remove: () => {
        shown = "";
      },
    },
  };
  const page = createContext({
    addEventListener: (name: string, hear: (e: object) => void) => {
      hears.push([name, hear]);
    },
    document,
    Event: Made,
    KeyboardEvent: Made,
    seen,
    told,
    window: {},
  });
  runInContext(`window.parent = ${CURIOUS}`, page);
  runInContext(script, page);
  return {
    // What the service's own words do there, after ours.
    does: (words: string): void => {
      runInContext(words, page);
    },
    // Which of what hears there would take this for an event.
    hears: (e: object): string[] =>
      hears.flatMap(([name, hear]) => {
        try {
          hear(e);
          return [name];
        } catch {
          return [];
        }
      }),
    press: (type: string, o: Record<string, unknown> = {}): void => {
      for (const [name, hear] of hears) {
        if (name === type) {
          hear(new Made({ target: document, type, ...o }));
        }
      }
    },
    seen,
    shown: () => shown,
    told: () => told.splice(0).map((one): unknown => JSON.parse(one)),
  };
};
const tells = (...all: string[]) =>
  all.map((what) => rpc("ui/notifications/card", { key: "key-1", what }));

describe("the cage of the page", () => {
  const rules = SCREEN_HEADERS["content-security-policy"] ?? "";

  it("has no origin, no network and no way out", () => {
    expect(SCREEN_SANDBOX.split(" ").toSorted()).toStrictEqual([
      "allow-forms",
      "allow-scripts",
    ]);
    expect(rules).toContain(`sandbox ${SCREEN_SANDBOX}`);
    for (const rule of [
      "default-src 'none'",
      "connect-src 'none'",
      "form-action 'none'",
      "base-uri 'none'",
      "frame-src 'none'",
      "worker-src 'none'",
      "webrtc 'block'",
      "frame-ancestors 'self'",
    ]) {
      expect(rules).toContain(rule);
    }
    expect(rules).not.toMatch(/https?:|\*/u);
  });

  it("starts with our own words, whatever the service wrote", () => {
    const page = screenPage(HTML, "key-1");
    expect(page.endsWith(HTML)).toBeTruthy();
    expect(page.indexOf("RTCPeerConnection")).toBeLessThan(page.indexOf(HTML));
  });

  it("has no key left in it by the time the service's words start", () => {
    const page = ours("key-1");
    expect(page.shown()).not.toContain("key-1");
    page.press("mousedown");
    expect(page.told()).toStrictEqual(tells("touched"));
    expect(page.seen).not.toHaveLength(0);
    expect(page.seen.join("\n")).not.toContain("key-1");
  });

  it("tells what somebody did there, and nothing that the page made up", () => {
    const page = ours("key-1");
    page.press("pointerup", { isTrusted: false });
    page.press("pointerdown");
    page.press("touchstart");
    page.press("keydown", { key: "a" });
    page.press("keydown", { key: "Enter", repeat: true });
    expect(page.told()).toStrictEqual([]);
    page.press("pointerup");
    page.press("keydown", { key: "Enter" });
    page.press("keydown", { key: " " });
    page.press("keydown", { key: "Escape" });
    page.press("load");
    page.press("pagehide");
    expect(page.told()).toStrictEqual(
      tells("touched", "typed", "typed", "leave", "here", "gone")
    );
    // Any key as Enter, and an event of its own given to what hears ours.
    page.does(
      'Object.defineProperty(KeyboardEvent.prototype, "key", { get: () => "Enter" })'
    );
    page.press("keydown", { key: "a" });
    expect(
      page.hears({ isTrusted: true, key: "Enter", type: "mousedown" })
    ).toStrictEqual([]);
    expect(page.told()).toStrictEqual([]);
  });

  it("is in a page whose frames go nowhere but to that server", () => {
    const html = readFileSync(
      path.join(import.meta.dirname, "../src/renderer/index.html"),
      "utf-8"
    );
    expect(/frame-src (?<from>[^;"]*)/u.exec(servedFrames(html))?.[1]).toBe(
      "'self' tucano:"
    );
  });

  it("is at an address of one opening", () => {
    const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    expect(screenPath(id)).toBe(`./connector-screen/${id}`);
    expect(screenIdOf(`/connector-screen/${id}`)).toBe(id);
    expect(screenIdOf(`/connector-screen/${id}/more`)).toBeUndefined();
    expect(screenIdOf("/connector-screen/")).toBeUndefined();
  });

  it("never takes its frame elsewhere on the desktop", () => {
    const at = `connector-screen/0f8fad5b-d9cb-469f-a165-70867728950e`;
    expect(frameMayLeave(`https://team.example/${at}`, false)).toBeFalsy();
    expect(frameMayLeave(`https://team.example/os/${at}`, false)).toBeFalsy();
    // Its own page can change the end of its address.
    expect(frameMayLeave(`https://team.example/${at}#a`, false)).toBeFalsy();
    expect(frameMayLeave(`https://team.example/${at}?a`, false)).toBeFalsy();
    expect(frameMayLeave("https://team.example/preview", false)).toBeTruthy();
  });
});

describe("what the page may say", () => {
  it("is a call, its size, and little else", () => {
    expect(
      screenMessage(rpc("tools/call", { arguments: { a: 1 }, name: "x" }, 7))
    ).toStrictEqual({ arguments: { a: 1 }, id: 7, kind: "call", tool: "x" });
    expect(screenMessage(rpc("tools/call", { name: "x" }, "a"))).toStrictEqual({
      arguments: {},
      id: "a",
      kind: "call",
      tool: "x",
    });
    expect(
      screenMessage(rpc("ui/notifications/size-changed", { height: 300 }))
    ).toStrictEqual({ height: 300, kind: "size" });
    expect(screenMessage(rpc("ui/initialize", {}, 1))).toStrictEqual({
      id: 1,
      kind: "initialize",
    });
  });

  it.each([
    "ui/open-link",
    "ui/message",
    "ui/update-model-context",
    "ui/download-file",
    "resources/read",
    "sampling/createMessage",
    "decideApproval",
  ])("is not %s", (method) => {
    expect(screenMessage(rpc(method, { url: "https://x" }, 1))).toStrictEqual({
      id: 1,
      kind: "unknown",
    });
  });

  it("is nothing in any other shape", () => {
    const cycle: Record<string, unknown> = rpc("tools/call", {}, 1);
    cycle.params = cycle;
    for (const said of [
      undefined,
      null,
      "tools/call",
      [],
      cycle,
      { ...rpc("ping", {}, 1), jsonrpc: "1.0" },
      rpc("ping", {}, { deep: 1 }),
      rpc("ping", {}, "x".repeat(101)),
      rpc("ui/notifications/size-changed", { height: "300" }),
      rpc("ui/notifications/unheard-of"),
      rpc("ui/notifications/card", { key: "key-1", what: "approved" }),
      rpc("ui/notifications/card", { what: "touched" }),
      { jsonrpc: "2.0", params: {} },
      { ...rpc("ping", {}, 1), big: 1n },
    ]) {
      expect(screenMessage(said)).toBeUndefined();
    }
  });
});

const OPENED = {
  arguments: { q: "pear" },
  key: "key-1",
  page: "./connector-screen/x",
  reads: ["find_issues"],
  result: { content: [{ text: "Issue 7", type: "text" }] },
};
const hosted = (o: Partial<ScreenHostOptions> = {}) => {
  const said: unknown[] = [];
  const spies = {
    ask: vi.fn<ScreenHostOptions["ask"]>(async () => ({
      result: screenSaid("fine", false),
    })),
    card: vi.fn<ScreenHostOptions["card"]>((what) => what === "touched"),
    decided: vi.fn<ScreenHostOptions["decided"]>(async () =>
      screenSaid("done", false)
    ),
    flooded: vi.fn<() => void>(),
    left: vi.fn<ScreenHostOptions["left"]>(async () => false),
    size: vi.fn<(height: number) => void>(),
    unsure: vi.fn<ScreenHostOptions["unsure"]>(() => "Nobody can tell"),
  };
  const host = new ScreenHost({
    ...spies,
    opened: OPENED,
    say: (message) => {
      said.push(message);
    },
    welcome: () => ({ dark: true, locale: "pt-BR", product: "PopOS" }),
    why: (error) => (error instanceof Error ? error.message : "?"),
    ...o,
  });
  return { ...spies, host, said };
};
const news = (key: string, what: string) =>
  rpc("ui/notifications/card", { key, what });
const calling = (id: number, name = "find_issues") =>
  rpc("tools/call", { arguments: {}, name }, id);

describe("the window around the page", () => {
  it("says nothing until the page is ready, then what it opened with, once", () => {
    const { host, said } = hosted();
    host.theme(false);
    expect(said).toStrictEqual([]);
    host.hear(rpc("ui/initialize", {}, 1));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({
      id: 1,
      result: {
        hostCapabilities: { serverTools: {} },
        hostContext: { locale: "pt-BR", theme: "dark" },
      },
    });
    host.hear(rpc("ui/notifications/initialized"));
    host.hear(rpc("ui/notifications/initialized"));
    expect(said.slice(1)).toMatchObject([
      {
        method: "ui/notifications/tool-input",
        params: { arguments: OPENED.arguments },
      },
      { method: "ui/notifications/tool-result", params: OPENED.result },
    ]);
    host.theme(false);
    expect(said.at(-1)).toMatchObject({ params: { theme: "light" } });
  });

  it("answers a reading with the service's words, and a change with how it ended", async () => {
    const { ask, decided, host, said } = hosted();
    host.hear(calling(1));
    await vi.waitFor(() => {
      expect(said).toHaveLength(1);
    });
    expect(said[0]).toMatchObject({ id: 1, result: screenSaid("fine", false) });
    expect(decided).not.toHaveBeenCalled();
    ask.mockResolvedValueOnce({ approval: "request-1" });
    decided.mockResolvedValueOnce(screenSaid("refused", true));
    host.hear(calling(2, "create_issue"));
    await vi.waitFor(() => {
      expect(said).toHaveLength(2);
    });
    expect(decided).toHaveBeenCalledWith("request-1");
    expect(said[1]).toMatchObject({ id: 2, result: { isError: true } });
  });

  it("tells a call that was refused in our words, and the page may ask again", async () => {
    const { ask, host, left, said, unsure } = hosted();
    for (const no of [
      new RpcRejection("The service didn't answer"),
      new Refused("The service didn't answer", "stale"),
      new NotSent("The service didn't answer"),
    ]) {
      said.length = 0;
      ask.mockRejectedValueOnce(no);
      host.hear(calling(1, "create_issue"));
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await vi.waitFor(() => {
        expect(said).toHaveLength(1);
      });
      expect(said[0]).toMatchObject({
        result: screenSaid("The service didn't answer", true),
      });
    }
    expect(ask).toHaveBeenCalledTimes(3);
    expect(left).not.toHaveBeenCalled();
    expect(unsure).not.toHaveBeenCalled();
  });

  it("tells a reading that wasn't answered as just that, and the page goes on", async () => {
    const { ask, host, left, said, unsure } = hosted();
    ask.mockRejectedValueOnce(new NoAnswer("No answer"));
    host.hear(calling(1));
    await vi.waitFor(() => {
      expect(said).toHaveLength(1);
    });
    expect(said[0]).toMatchObject({ result: screenSaid("No answer", true) });
    // It changed nothing, and leaves no request to look for.
    expect(left).not.toHaveBeenCalled();
    expect(unsure).not.toHaveBeenCalled();
    host.hear(calling(2));
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("looks for a request whose answer was lost, and tells how that one ended", async () => {
    const { ask, decided, host, left, said, unsure } = hosted();
    const found: ((there: boolean) => void)[] = [];
    left.mockImplementationOnce(
      async () =>
        await new Promise((resolve) => {
          found.push(resolve);
        })
    );
    ask.mockRejectedValueOnce(new NoAnswer("No answer"));
    host.hear(calling(1, "create_issue"));
    await vi.waitFor(() => {
      expect(left).toHaveBeenCalledOnce();
    });
    // Nothing is said before that reading.
    expect(said).toStrictEqual([]);
    expect(decided).not.toHaveBeenCalled();
    found[0]?.(true);
    await vi.waitFor(() => {
      expect(said).toHaveLength(1);
    });
    const id = ask.mock.calls[0]?.[2];
    expect(left).toHaveBeenCalledWith(id);
    expect(decided).toHaveBeenCalledWith(id);
    expect(said[0]).toMatchObject({ id: 1, result: screenSaid("done", false) });
    expect(unsure).not.toHaveBeenCalled();
    // Each request has a number of its own.
    host.hear(calling(2, "create_issue"));
    expect(ask.mock.calls[1]?.[2]).not.toBe(id);
  });

  it("says that nobody can tell, and asks for nothing until somebody touches it", async () => {
    for (const lost of [
      new NoAnswer("No answer"),
      new FailedError("It failed"),
      new Error("It stopped"),
    ]) {
      const { ask, decided, host, said, unsure } = hosted();
      ask.mockRejectedValueOnce(lost);
      host.hear(calling(1, "create_issue"));
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await vi.waitFor(() => {
        expect(said).toHaveLength(1);
      });
      expect(said[0]).toMatchObject({
        id: 1,
        result: screenSaid("Nobody can tell", true),
      });
      expect(unsure).toHaveBeenCalledOnce();
      expect(decided).not.toHaveBeenCalled();
      host.hear(calling(2, "create_issue"));
      expect(ask).toHaveBeenCalledOnce();
      expect(said.at(-1)).toMatchObject({ error: {}, id: 2 });
      host.hear(news("key-1", "touched"));
      host.hear(calling(3, "create_issue"));
      expect(ask).toHaveBeenCalledTimes(2);
    }
  });

  it("is not let go by another change that was made meanwhile", async () => {
    const { ask, decided, host, said } = hosted();
    const ends: ((result: ScreenResult) => void)[] = [];
    decided.mockImplementationOnce(
      async () =>
        await new Promise((resolve) => {
          ends.push(resolve);
        })
    );
    ask.mockResolvedValueOnce({ approval: "request-1" });
    ask.mockRejectedValueOnce(new NoAnswer("No answer"));
    host.hear(calling(1, "create_issue"));
    host.hear(calling(2, "create_issue"));
    await vi.waitFor(() => {
      expect(said).toHaveLength(1);
    });
    ends[0]?.(screenSaid("done", false));
    await vi.waitFor(() => {
      expect(said).toHaveLength(2);
    });
    host.hear(calling(3, "create_issue"));
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("refuses what a card does not do", () => {
    const { ask, host, said } = hosted();
    host.hear(rpc("ui/open-link", { url: "https://elsewhere.example" }, 1));
    expect(said).toMatchObject([{ error: { code: -32_601 }, id: 1 }]);
    expect(ask).not.toHaveBeenCalled();
  });

  it("asks for a few things at a time, and so many in all", async () => {
    const { ask, host, said } = hosted();
    const settle: (() => void)[] = [];
    ask.mockImplementation(
      async () =>
        await new Promise((resolve) => {
          settle.push(() => {
            resolve({ result: screenSaid("fine", false) });
          });
        })
    );
    for (let id = 0; id <= SCREEN_LIMITS.atOnce; id += 1) {
      host.hear(calling(id));
    }
    expect(ask).toHaveBeenCalledTimes(SCREEN_LIMITS.atOnce);
    expect(said).toMatchObject([{ error: {}, id: SCREEN_LIMITS.atOnce }]);
    for (const end of settle.splice(0)) {
      end();
    }
    ask.mockResolvedValue({ result: screenSaid("fine", false) });
    for (let id = 10; id < 10 + SCREEN_LIMITS.calls; id += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each waits for the last
      await vi.waitFor(() => {
        expect(said.length).toBeGreaterThanOrEqual(id - 10);
      });
      host.hear(calling(id), id * 1000);
      // oxlint-disable-next-line no-await-in-loop -- each waits for the last
      await Promise.resolve();
    }
    await vi.waitFor(() => {
      expect(said).toHaveLength(1 + SCREEN_LIMITS.atOnce + SCREEN_LIMITS.calls);
    });
    expect(ask).toHaveBeenCalledTimes(SCREEN_LIMITS.calls);
  });

  it("closes on a flood, and hears nothing after", () => {
    const { ask, flooded, host } = hosted();
    for (let i = 0; i <= SCREEN_LIMITS.messages; i += 1) {
      host.hear("noise", 1000);
    }
    expect(flooded).toHaveBeenCalledOnce();
    host.hear(calling(1), 1000);
    expect(ask).not.toHaveBeenCalled();
    const slow = hosted();
    for (let i = 0; i <= SCREEN_LIMITS.messages; i += 1) {
      slow.host.hear("noise", i * 100);
    }
    expect(slow.flooded).not.toHaveBeenCalled();
    const heavy = hosted();
    heavy.host.hear(
      rpc("tools/call", { big: "x".repeat(SCREEN_LIMITS.message) }, 1)
    );
    expect(heavy.flooded).toHaveBeenCalledOnce();
    heavy.host.hear(calling(1));
    expect(heavy.ask).not.toHaveBeenCalled();
  });

  it("asks for nothing after a change that was not made, until somebody touches it", async () => {
    const { ask, decided, host, said } = hosted();
    ask.mockResolvedValueOnce({ approval: "request-1" });
    decided.mockResolvedValueOnce(screenSaid("refused", true));
    host.hear(calling(1, "create_issue"));
    await vi.waitFor(() => {
      expect(said).toHaveLength(1);
    });
    host.hear(news("a guess", "touched"));
    host.hear(news("key-1", "here"));
    host.hear(calling(2, "create_issue"));
    expect(ask).toHaveBeenCalledOnce();
    expect(said.at(-1)).toMatchObject({ error: {}, id: 2 });
    // Pressed there, and not by who went there.
    host.hear(news("key-1", "typed"));
    host.hear(calling(2, "create_issue"));
    expect(ask).toHaveBeenCalledOnce();
    host.hear(news("key-1", "touched"));
    host.hear(calling(3, "create_issue"));
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("says nothing once it is over, an answer on its way included", async () => {
    const { ask, host, said } = hosted();
    const waits: ((answer: ScreenAnswer) => void)[] = [];
    ask.mockImplementationOnce(
      async () =>
        await new Promise((resolve) => {
          waits.push(resolve);
        })
    );
    host.hear(calling(1));
    host.end();
    waits[0]?.({ result: screenSaid("late", false) });
    host.hear(rpc("ping", {}, 2));
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(said).toStrictEqual([]);
  });

  it("is told its size, and what only our own words in the page know", () => {
    const { card, host, size } = hosted();
    host.hear(rpc("ui/notifications/size-changed", { height: 9000 }));
    expect(size).toHaveBeenCalledWith(9000);
    for (const key of ["a guess", "key-1"]) {
      host.hear(news(key, "touched"));
    }
    expect(card.mock.calls).toStrictEqual([["touched"]]);
  });
});
