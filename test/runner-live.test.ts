// A live line from the server to something in a box (docs/adr/0021): the real
// link and the server's real door, with a box that is only an object. The
// published link, on the Node it has, is in runner-docker.test.ts.
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { Server } from "node:http";
import type { Socket } from "node:net";
import { Duplex } from "node:stream";
import { buffer } from "node:stream/consumers";
import { setTimeout as pause } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DeskScreen } from "../src/core/runners/desk-screen";
import type { RunnerLine } from "../src/core/runners/line.ts";
import { Runners } from "../src/core/runners/runners.ts";
import { browserLines } from "../src/runner/browser/lines.ts";
import { LIVE, Live } from "../src/runner/live.ts";
import type { LiveTimes, Wire } from "../src/runner/live.ts";
import { boxRequest, lineOf, readLine } from "../src/runner/protocol.ts";
import { serve } from "../src/runner/serve.ts";
import { JobError, WIRE } from "../src/runner/wire.ts";
import { answerRunner } from "../src/server/runner-door.ts";
import { RunnerLive } from "../src/server/runner-live.ts";
import { FakeBox } from "./helpers/fake-box";
import { freePort } from "./helpers/postgres-proof";

const KEY = `popos-runner-${"a".repeat(43)}`;
const OTHER = `popos-runner-${"b".repeat(43)}`;
const LIFE = 120_000;

const soon = async (seen: () => Promise<void> | void): Promise<void> => {
  await vi.waitFor(seen, { timeout: 4000 });
};

const problem = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
    return "none";
  } catch (error) {
    return error instanceof JobError ? error.code : String(error);
  }
};

const closed = async (one: Duplex): Promise<void> => {
  if (!one.closed) {
    await once(one, "close");
  }
};

// What is in the box sees that its side is over, whichever way.
const letGo = async (there: Socket): Promise<void> => {
  there.resume();
  if (!there.readableEnded) {
    await Promise.race([once(there, "end"), closed(there)]);
  }
  there.destroy();
};

const attach = async (
  line: RunnerLine,
  to = "screen",
  env = "one"
): Promise<Duplex> => {
  const { live } = await line.ask({ env, op: "attach", to }, "code", {
    ms: WIRE.attachMs,
  });
  if (live === undefined) {
    throw new Error("No line");
  }
  return live;
};

// The next bytes that come.
const bytesOf = async (from: Duplex): Promise<string> => {
  const seen: unknown[] = await once(from, "data");
  return String(seen[0]);
};

const named = (to: unknown): unknown =>
  boxRequest({ env: "one", op: "attach", to });

describe("a live line", () => {
  let runners: Runners;
  let server: Server;
  let url: URL;
  let box: FakeBox;
  let said: string[];
  let times: LiveTimes | undefined;
  // What a look at the key of a line waits for.
  let gate: Promise<unknown>;
  // The connections that became a line, as the server has them.
  let wires: Socket[];
  let paths: string[];
  let stop: AbortController;
  let done: Promise<void>;

  const opened = async (): Promise<RunnerLine> => {
    const line = runners.line("runner");
    await soon(() => {
      expect(line.connected).toBeTruthy();
    });
    await line.ask({ env: "one", lifeMs: LIFE, op: "open" }, "code", {
      ms: LIFE,
    });
    return line;
  };

  const inBox = (to = "screen"): Socket => {
    const there = box.attached.get(to);
    if (there === undefined) {
      throw new Error("Nobody is there");
    }
    return there;
  };

  // The status of somebody else's try, or 101.
  const tries = async (
    path: string,
    headers: Record<string, string>
  ): Promise<number> => {
    const req = request(new URL(path, url), {
      headers: {
        connection: "Upgrade",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        "sec-websocket-version": "13",
        upgrade: "websocket",
        ...headers,
      },
    });
    req.end();
    // oxlint-disable-next-line promise/avoid-new -- two events, either one
    return await new Promise((resolve, reject) => {
      req.once("error", reject);
      req.once("response", (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.once("upgrade", (_res, socket) => {
        socket.destroy();
        resolve(101);
      });
    });
  };

  // A server that just started, with nothing in its memory.
  const starts = async (port: number): Promise<void> => {
    runners = new Runners();
    const known = new Map([
      [KEY, "runner"],
      [OTHER, "other"],
    ]);
    const door = {
      runnerOf: async (key: string) => await Promise.resolve(known.get(key)),
      runners,
    };
    const runnerOf = async (key: string): Promise<string | undefined> => {
      await gate;
      return known.get(key);
    };
    server = createServer((req, res) => {
      const at = new URL(req.url ?? "/", "http://x");
      answerRunner(door, req, res, at).catch(() => {
        res.writeHead(503).end();
      });
    });
    server.on("upgrade", (req, socket, head) => {
      paths.push(req.url ?? "");
      if (socket instanceof Duplex) {
        wires.push(req.socket);
        new RunnerLive({ runnerOf, runners }, times).upgrade(req, socket, head);
      }
    });
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
  };

  const links = async (to: URL): Promise<void> => {
    await serve({
      boxes: [box],
      key: KEY,
      refused: [],
      say: (line) => {
        said.push(line);
      },
      signal: stop.signal,
      url: to,
    });
  };

  beforeEach(async () => {
    box = new FakeBox("1");
    said = [];
    times = undefined;
    gate = Promise.resolve();
    wires = [];
    paths = [];
    const port = await freePort();
    await starts(port);
    url = new URL(`http://127.0.0.1:${port}/`);
    stop = new AbortController();
    done = links(url);
  });

  afterEach(async () => {
    stop.abort();
    await done;
    runners.stop();
    server.closeAllConnections();
    server.close();
  });

  it.skipIf(process.env.AGENT_BROWSER_PROOF !== "1")(
    "lets a person sign in and give the browser back on the live lines",
    { timeout: 120_000 },
    async ({ onTestFinished }) => {
      const { openBrowser, openSite } =
        await import("./helpers/agent-browser.ts");
      const site = await openSite();
      onTestFinished(() => {
        site.close();
      });
      const chrome = await openBrowser(["127.0.0.1"]);
      onTestFinished(chrome.close);
      const lines = browserLines(chrome.browser);
      const line = await opened();
      const connect = async (to: string): Promise<Duplex> => {
        const live = await attach(line, to);
        const serveLine = lines.get(to);
        if (!serveLine) {
          throw new Error("Missing browser line");
        }
        void serveLine(inBox(to));
        return live;
      };
      const asking = async (to: string) => {
        const live = await connect(to);
        return async (asked: object): Promise<unknown> => {
          live.write(lineOf(asked));
          return await readLine(live);
        };
      };
      const control = await asking("control");
      const agent = await asking("agent");
      const hands = await asking("hands");
      const decision = await asking("decision");
      const screen = new DeskScreen(async () => await connect("screen"), {
        pictureMs: 100,
        turn: 2,
      });
      onTestFinished(() => {
        screen.end();
      });

      await expect(control({ op: "begin", turn: 1 })).resolves.toStrictEqual({
        ok: true,
        turn: 1,
      });
      await expect(
        agent({ do: "open", turn: 1, url: site.url("/login") })
      ).resolves.toMatchObject({
        view: { password: true },
      });
      await expect(control({ op: "take", turn: 2 })).resolves.toStrictEqual({
        ok: true,
        turn: 2,
      });
      await expect(agent({ do: "look", turn: 2 })).resolves.toStrictEqual({
        error: "control",
        ok: false,
      });
      const picture = await screen.after(0);
      expect(picture?.jpeg.length).toBeGreaterThan(0);
      const secret = "TestOnly854";
      for (const input of [
        { kind: "click", x: 100 / 1280, y: 80 / 800 },
        { kind: "text", text: secret },
        { kind: "key", key: "enter" },
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- entered one at a time
        await expect(hands({ ...input, turn: 2 })).resolves.toStrictEqual({
          ok: true,
          turn: 2,
        });
      }
      await soon(() => {
        expect(site.arrived).toContain("welcome");
      });
      const back = await control({ op: "handBack", turn: 3 });
      expect(back).toMatchObject({
        ok: true,
        turn: 3,
        view: {
          title: "Hi ••••",
        },
      });
      expect(JSON.stringify(back)).toContain("Signed in: in=yes");
      expect(JSON.stringify(back)).not.toContain(secret);
      await expect(
        hands({ kind: "click", turn: 2, x: 0.1, y: 0.1 })
      ).resolves.toStrictEqual({ error: "turn", ok: false });
      await expect(screen.after(picture?.seq ?? 0)).rejects.toMatchObject({
        code: "broken",
      });
      await expect(
        agent({ do: "open", turn: 3, url: site.url("/fetch") })
      ).resolves.toMatchObject({ ok: true });
      await expect(
        agent({ do: "click", ref: 1, turn: 3 })
      ).resolves.toMatchObject({
        view: { held: [{ id: "1" }] },
      });
      expect(site.arrived).not.toContain("POST /buy");
      await expect(decision({ ids: ["1"], turn: 2 })).resolves.toStrictEqual({
        error: "turn",
        ok: false,
      });
      await expect(decision({ ids: ["1"], turn: 3 })).resolves.toMatchObject({
        sent: ["1"],
        unsure: [],
      });
      expect(site.arrived.filter((item) => item === "POST /buy")).toHaveLength(
        1
      );
      // A second control line can interrupt a hand-back that is still
      // reopening the page. The old line must not answer with a view.
      const again = await asking("control");
      await expect(control({ op: "take", turn: 4 })).resolves.toMatchObject({
        ok: true,
      });
      const returning = vi.spyOn(chrome.browser, "handBack");
      const pending = control({ op: "handBack", turn: 5 });
      await soon(() => {
        expect(returning).toHaveBeenCalledWith(5);
      });
      await expect(again({ op: "take", turn: 6 })).resolves.toStrictEqual({
        ok: true,
        turn: 6,
      });
      await expect(pending).resolves.toStrictEqual({
        error: "turn",
        ok: false,
      });
      expect(said.join("")).not.toContain(secret);
    }
  );

  it("carries bytes both ways, each as it comes", async () => {
    const live = await attach(await opened());
    inBox().write("an image");
    await expect(bytesOf(live)).resolves.toBe("an image");
    live.write("a click");
    await expect(bytesOf(inBox())).resolves.toBe("a click");
  });

  it("has several at once on one environment, none waiting for another", async () => {
    const line = await opened();
    const [screen, hands] = await Promise.all([
      attach(line, "screen"),
      attach(line, "hands"),
    ]);
    // Nobody reads the screen, and it is full.
    inBox("screen").write(Buffer.alloc(8 * LIVE.room));
    hands.write("click");
    await expect(bytesOf(inBox("hands"))).resolves.toBe("click");
    expect(screen.destroyed).toBeFalsy();
  });

  it("has only so many on one environment", async () => {
    const line = await opened();
    const names = Array.from({ length: LIVE.lines }, (_one, n) => `s${n}`);
    const lives = await Promise.all(
      names.map(async (name) => await attach(line, name))
    );
    await expect(problem(attach(line, "more"))).resolves.toBe("crowded");
    lives[0]?.destroy();
    await soon(async () => {
      await expect(problem(attach(line, "more"))).resolves.toBe("none");
    });
  });

  it("gives what was sent before an end, whichever side ends it", async () => {
    const line = await opened();
    const large = Buffer.alloc(33 * 1024 * 1024, "popos");
    const fromBox = await attach(line, "screen");
    inBox("screen").end(large);
    expect(large.equals(await buffer(fromBox))).toBeTruthy();
    await closed(fromBox);

    const toBox = await attach(line, "hands");
    toBox.end(large);
    expect(large.equals(await buffer(inBox("hands")))).toBeTruthy();
    inBox("hands").end();
    toBox.resume();
    await closed(toBox);
  });

  it("gives it all over a slow line too, however long that takes", async () => {
    const live = await attach(await opened());
    const large = Buffer.alloc(900_000, "popos");
    const came = buffer(inBox());
    // The machine takes nothing from the server for a while.
    const [wire] = wires;
    wire?.cork();
    live.end(large);
    await pause(5500);
    wire?.uncork();
    expect(large.equals(await came)).toBeTruthy();
    inBox().end();
    await closed(live.resume());
  }, 30_000);

  it("holds little while a side doesn't read", async () => {
    const line = await opened();
    const live = await attach(line);
    const there = inBox();
    const most = 64 * 1024 * 1024;
    let took = 0;
    // What the box can still write once nobody reads is what is held on the way.
    const sends = (to: Duplex): void => {
      const part = Buffer.alloc(LIVE.chunk);
      while (took < most) {
        took += part.length;
        if (!to.write(part)) {
          to.once("drain", () => {
            sends(to);
          });
          return;
        }
      }
    };
    sends(there);
    let before = -1;
    while (before !== took) {
      before = took;
      // oxlint-disable-next-line no-await-in-loop -- until it stands still
      await pause(300);
    }
    // The line's own room, and what this machine's two sockets take.
    expect(took).toBeLessThan(16 * 1024 * 1024);
    // It goes on once somebody reads.
    live.resume();
    await soon(() => {
      expect(took).toBe(most);
    });
  });

  it("is cut at once when its environment ends", async () => {
    const line = await opened();
    const live = await attach(line);
    const there = inBox();
    const over = vi.fn<() => void>();
    live.once("end", over);
    live.resume();
    line.close("one");
    expect(live.destroyed).toBeTruthy();
    await closed(live);
    await letGo(there);
    expect(over).not.toHaveBeenCalled();
  });

  it("is cut when the runner's key is taken away", async () => {
    const live = await attach(await opened());
    const there = inBox();
    runners.drop("runner");
    expect(live.destroyed).toBeTruthy();
    await letGo(there);
  });

  it("closes on both sides, without an end, when it breaks in the middle", async () => {
    const live = await attach(await opened());
    const there = inBox();
    const over = vi.fn<() => void>();
    live.once("end", over);
    live.resume();
    wires[0]?.destroy();
    await Promise.all([closed(live), letGo(there)]);
    expect(over).not.toHaveBeenCalled();
    // Nothing dials again by itself.
    await pause(200);
    expect(paths).toHaveLength(1);
  });

  it.each([
    [
      "is told to stop",
      (): void => {
        runners.stop();
      },
    ],
    [
      "dies",
      (): void => {
        for (const wire of wires) {
          wire.destroy();
        }
      },
    ],
  ])(
    "is over, with its environment, when the server %s and starts again",
    async (_how, ends) => {
      const live = await attach(await opened());
      const there = inBox();
      ends();
      server.closeAllConnections();
      server.close();
      await Promise.all([closed(live), letGo(there)]);
      await starts(Number(url.port));
      await soon(() => {
        expect(box.env).toBeUndefined();
      });
      // Asked for again, it is another environment and another line.
      box.attached.clear();
      const next = await attach(await opened());
      inBox().write("an image");
      await expect(bytesOf(next)).resolves.toBe("an image");
      expect(box.opened.filter((env) => env === "one")).toHaveLength(2);
    }
  );

  it("closes when the box's side breaks", async () => {
    const live = await attach(await opened());
    inBox().resetAndDestroy();
    await closed(live);
    expect(live.readableEnded).toBeFalsy();
  });

  it("closes when the other side stops saying that it is there", async () => {
    times = { beatMs: 20, quietMs: 200 };
    const live = await attach(await opened());
    const there = inBox();
    // The server's beats reach the link. The link's come too seldom for it.
    await Promise.all([closed(live), letGo(there)]);
    expect(live.readableEnded).toBeFalsy();
  });

  it("leaves the environment open when there is nothing by that name", async () => {
    const line = await opened();
    await expect(problem(attach(line, "nothing"))).resolves.toBe("missing");
    expect(line.holds("one")).toBeTruthy();
    await expect(problem(attach(line, "screen", "two"))).resolves.toBe(
      "not-open"
    );
  });

  it("leaves the environment open when the line can't be made", async () => {
    const line = await opened();
    gate = Promise.reject(new Error("No database"));
    gate.catch(() => null);
    await expect(problem(attach(line))).resolves.toBe("broken");
    await letGo(inBox());
    expect(line.holds("one")).toBeTruthy();
    expect(said).toStrictEqual(["code 1: closed", "Connected to the server"]);
  });

  it("is taken once, only by the link it was asked of, with its key", async () => {
    const line = await opened();
    const real = vi.spyOn(line, "expects");
    const live = await attach(line);
    const [path = ""] = paths;
    const link = real.mock.calls[0]?.[0] ?? "";
    const mine = { authorization: `Bearer ${KEY}`, [WIRE.who]: link };
    // Used.
    await expect(tries(path, mine)).resolves.toBe(404);
    await expect(tries("/runner/live?job=none", mine)).resolves.toBe(404);
    await expect(tries("/runner/live", mine)).resolves.toBe(400);
    await expect(
      tries(path, { ...mine, authorization: `Bearer ${OTHER}` })
    ).resolves.toBe(404);
    await expect(
      tries(path, { ...mine, authorization: "Bearer no" })
    ).resolves.toBe(401);
    await expect(tries(path, { [WIRE.who]: link })).resolves.toBe(401);
    expect(live.destroyed).toBeFalsy();
  });

  it("lets nobody in with another's job that is still waiting", async () => {
    const line = await opened();
    // The link is asked, and can't answer: its question is not held any more.
    const kept = vi.spyOn(box, "attach").mockImplementation(async () => {
      await pause(60_000, undefined, { ref: false });
      throw new Error("Too late");
    });
    const ids: string[] = [];
    const answers = line.next.bind(line);
    let link = "";
    vi.spyOn(line, "next").mockImplementation(async (...o) => {
      [link] = o;
      const heard = await answers(...o);
      ids.push(...(heard?.jobs ?? []).map(({ id }) => id));
      return heard;
    });
    // The question being held was asked before that.
    await line.ask({ env: "one", op: "put", path: "f", size: 0 }, "code", {
      data: new Uint8Array(),
      ms: LIFE,
    });
    const asked = problem(attach(line));
    await soon(() => {
      expect(ids).toHaveLength(1);
    });
    const path = `/runner/live?job=${ids[0]}`;
    const mine = { authorization: `Bearer ${KEY}`, [WIRE.who]: link };
    await expect(
      tries(path, { ...mine, authorization: `Bearer ${OTHER}` })
    ).resolves.toBe(404);
    await expect(tries(path, { ...mine, [WIRE.who]: "another" })).resolves.toBe(
      404
    );
    // Not a WebSocket's handshake: the job still waits.
    await expect(
      tries(path, { ...mine, "sec-websocket-key": "no" })
    ).resolves.toBe(400);
    await expect(tries(path, mine)).resolves.toBe(101);
    await expect(asked).resolves.toBe("none");
    expect(kept).toHaveBeenCalledOnce();
  });

  it("takes no call once the server is stopping", async () => {
    runners.stop();
    await expect(
      tries("/runner/live?job=a", {
        authorization: `Bearer ${KEY}`,
        [WIRE.who]: "mine",
      })
    ).resolves.toBe(503);
  });

  it("asks only for something with a name", () => {
    expect(named("screen")).toStrictEqual({
      env: "one",
      op: "attach",
      to: "screen",
    });
    for (const to of ["", "../x", "Screen", "a".repeat(33), 1, undefined]) {
      expect(named(to)).toBeUndefined();
    }
  });
});

// The other side of one, which keeps to no rule.
class Rude implements Wire {
  readonly sent: (string | Uint8Array)[] = [];
  readonly codes: number[] = [];
  private readonly heard = new Map<string, (event: never) => void>();

  addEventListener(type: string, heard: (event: never) => void): void {
    this.heard.set(type, heard);
  }

  close(code: number): void {
    this.codes.push(code);
  }

  send(data: string | Uint8Array<ArrayBuffer>): void {
    this.sent.push(data);
  }

  says(data: unknown): void {
    this.tells("message", { data });
  }

  // The normal end of one.
  ends(): void {
    this.tells("close", { code: 1000 });
  }

  private tells(type: string, event: unknown): void {
    Reflect.apply(this.heard.get(type) ?? vi.fn<() => void>(), undefined, [
      event,
    ]);
  }
}

describe("a live line whose other side keeps to no rule", () => {
  it("ends when more is sent than there is room for", () => {
    const rude = new Rude();
    const live = new Live(rude);
    const fits = Math.floor(LIVE.room / (LIVE.chunk + LIVE.each));
    for (let n = 0; n < fits; n += 1) {
      rude.says(new ArrayBuffer(LIVE.chunk));
    }
    expect(live.destroyed).toBeFalsy();
    rude.says(new ArrayBuffer(LIVE.chunk));
    expect(live.destroyed).toBeTruthy();
  });

  it("counts a byte alone as more than a byte", () => {
    const rude = new Rude();
    const live = new Live(rude);
    let n = 0;
    while (!live.destroyed && n < LIVE.room) {
      rude.says(new ArrayBuffer(1));
      n += 1;
    }
    expect(n).toBeLessThan(2100);
  });

  it.each(["-1", "x", "", "1e3", "99999999", "1", null, new ArrayBuffer(0)])(
    "ends at %j, which is nothing a line says",
    (word) => {
      const rude = new Rude();
      const live = new Live(rude);
      rude.says("0");
      expect(live.destroyed).toBeFalsy();
      rude.says(word);
      expect(live.destroyed).toBeTruthy();
    }
  );

  it("sends no more than it was told there is room for", async () => {
    const rude = new Rude();
    const live = new Live(rude);
    live.write(Buffer.alloc(4 * LIVE.room));
    await pause(20);
    const bytes = (): number =>
      rude.sent
        .filter((one) => typeof one !== "string")
        .reduce((sum, one) => sum + one.length, 0);
    const first = bytes();
    expect(first).toBeLessThanOrEqual(LIVE.room);
    expect(first).toBeGreaterThan(LIVE.room / 2);
    rude.says(String(LIVE.chunk + LIVE.each));
    await pause(20);
    expect(bytes()).toBe(first + LIVE.chunk);
    // Whoever waited to write is let go of.
    live.destroy();
    await closed(live);
    expect(rude.codes).toHaveLength(1);
  });

  it("waits for whoever reads slowly once the other side is done", async () => {
    const rude = new Rude();
    const live = new Live(rude, { beatMs: 10, quietMs: 50 });
    for (let n = 0; n < 5; n += 1) {
      rude.says(new ArrayBuffer(LIVE.chunk));
    }
    rude.ends();
    let had = 0;
    for await (const part of live) {
      had += part instanceof Uint8Array ? part.length : 0;
      await pause(40);
    }
    expect(had).toBe(5 * LIVE.chunk);
    expect(live.readableEnded).toBeTruthy();
  });

  it("says nothing of what passed when it breaks", async () => {
    const rude = new Rude();
    const live = new Live(rude);
    const failed = vi.fn<(error: Error) => void>();
    live.once("error", failed);
    live.destroy(new Error("a password"));
    await closed(live);
    expect(failed).not.toHaveBeenCalled();
  });
});
