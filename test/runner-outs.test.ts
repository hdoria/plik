// A way out of a box that an agent's code took over (docs/adr/0016): it may say
// anything, or nothing, to the runner's link. Each time that one call ends, by
// the link's own clock and count, and the link goes on. A way out that keeps to
// the rules is in runner-way-out.test.ts, and the folder it shares with the
// link, which only Linux can keep apart, in runner-docker.test.ts too.
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { connect, createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { finished } from "node:stream/promises";
import { setTimeout as pause } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deferred } from "../src/runner/browser/deferred.ts";
import { doorAt, tell } from "../src/runner/door.ts";
import type { Door } from "../src/runner/door.ts";
import { outRequest } from "../src/runner/out-protocol.ts";
import { Out, outsAt } from "../src/runner/outs.ts";
import { isRecord, lineOf, readLine } from "../src/runner/protocol.ts";
import { WayOut } from "../src/runner/way-out.ts";
import type { WayOutOptions } from "../src/runner/way-out.ts";
import {
  behindDoor,
  behindEnder,
  HERE,
  wayOutFor,
} from "./helpers/runner-way-out.ts";
import type { Behind } from "./helpers/runner-way-out.ts";

const PLACE = { host: "site.test", ok: true, port: 443 };
const WORDS = "CONNECT site.test:443 HTTP/1.1\r\nHost: x\r\n\r\n";
// The most bytes, where a call is to carry more.
const MOST = 1_000_000;
// Between two counts of the link's.
const COUNT_MS = 100;
// For calls to get through on a busy machine: on one, none had in 200 ms. Less
// than the link itself waits for an answer, and a case has time for two.
const BUSY_MS = 5000;
// All that the link tells time with.
const CLOCK = [
  "clearInterval",
  "clearTimeout",
  "setInterval",
  "setTimeout",
] as const;

// Says it again and again, for as long as somebody takes it.
const endless = (link: Socket, what: string | Buffer): void => {
  const more = (): void => {
    while (!link.destroyed && link.write(what)) {
      // Until it has to wait.
    }
  };
  link.on("drain", more);
  more();
};

const kept: WayOutOptions["kept"] = async () =>
  await Promise.resolve({ names: new Set<string>(), ranges: [] });

// What was cut may hear that by an error.
const over = async (heard: Socket): Promise<void> => {
  await once(heard, "end").catch(() => null);
};

const says =
  (what: string) =>
  (link: Socket): void => {
    link.end(what);
  };

describe("a way out that was taken over", () => {
  let behind: Behind;
  let ender: Behind;
  let box: Server;
  let calls: Socket[];
  let way: WayOut | undefined;
  // What it does with each request, by its name.
  let does: Partial<Record<string, (link: Socket) => void>>;
  const ask = vi.fn<WayOutOptions["ask"]>();

  const open = (o: Partial<WayOutOptions> = {}): WayOut => {
    way = new WayOut({
      ask,
      call: async (signal) => {
        for (;;) {
          const call = calls.shift();
          if (call !== undefined) {
            return call;
          }
          // oxlint-disable-next-line no-await-in-loop -- until there is one
          await pause(5, undefined, { signal });
        }
      },
      env: "env",
      kept,
      out: new Out("code", "1", behind.door, ender.door),
      ...o,
    });
    return way;
  };
  // A call of the code's. What it hears, until its line ends.
  const code = async (words = WORDS): Promise<Socket> => {
    const at = box.address();
    const port = typeof at === "object" ? (at?.port ?? 0) : 0;
    const one = connect({ allowHalfOpen: true, host: HERE, port });
    one.on("error", () => {});
    await once(one, "connect");
    one.write(words);
    return one;
  };
  const hears = async (): Promise<string> => await text(await code());
  // A call that already carries something. tooMuch: it carries more than all may
  // together. counted: the link counts, and cuts it. For the link's clock in the
  // test's hand, so that how fast the machine is changes nothing.
  const carrying = async (): Promise<{
    counted: () => Promise<void>;
    tooMuch: () => Promise<void>;
  }> => {
    const led = deferred<Socket>();
    does.read = (link) => {
      link.write(lineOf(PLACE));
      link.write("so far");
      led.resolve(link);
    };
    const heard = await code();
    await once(heard.resume(), "data");
    const link = await led.promise;
    return {
      counted: async () => {
        const cut = over(heard);
        vi.advanceTimersByTime(COUNT_MS);
        await cut;
      },
      tooMuch: async () => {
        link.write(Buffer.alloc(2 * MOST));
        while (heard.bytesRead <= MOST) {
          // oxlint-disable-next-line no-await-in-loop -- until it has it all
          await once(heard, "data");
        }
      },
    };
  };

  beforeEach(async () => {
    calls = [];
    does = {
      drop: says(lineOf({ ok: true })),
      go: says(lineOf({ ok: true, went: "open" })),
    };
    ask.mockReset().mockResolvedValue("yes");
    ender = await behindEnder();
    behind = await behindDoor((link) => {
      void (async () => {
        // One may hang up before it said it all.
        const said = await readLine(link).catch(() => null);
        does[outRequest(said)?.op ?? ""]?.(link);
      })();
    });
    box = createServer(
      { allowHalfOpen: true, pauseOnConnect: true },
      (call) => {
        calls.push(call);
      }
    );
    box.listen(0, "127.0.0.1");
    await once(box, "listening");
  });

  afterEach(() => {
    way?.end();
    vi.useRealTimers();
    behind.close();
    ender.close();
    box.close();
  });

  it.each([
    ["nothing it could have said", "{}\n"],
    ["no place", lineOf({ ok: true })],
    ["a place that isn't one", lineOf({ ...PLACE, host: "a/../b" })],
    ["a port that isn't one", lineOf({ ...PLACE, port: 443.5 })],
    ["a port written as a word", lineOf({ ...PLACE, port: "443" })],
    ["no JSON", "HTTP/1.1 200 OK\r\n\r\n"],
    [
      "a refusal of its own making",
      lineOf({ error: "constructor", ok: false }),
    ],
    ["a line longer than any place", lineOf({ ...PLACE, x: "a".repeat(2000) })],
  ])("asks nobody about a call it answers with %s", async (_what, said) => {
    does.read = (link) => {
      link.write(said);
    };
    open();
    await expect(hears()).resolves.toBe(
      "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
    );
    expect(ask).not.toHaveBeenCalled();
  });

  it("holds little of a line that never ends", async () => {
    let link: Socket | undefined;
    does.read = (one) => {
      link = one;
      endless(one, "a".repeat(1000));
    };
    open();
    await expect(hears()).resolves.toContain("502");
    await vi.waitFor(() => {
      expect(link?.destroyed).toBeTruthy();
    });
  });

  it("waits only so long for one that says nothing", async () => {
    does.read = () => {};
    open({ headMs: 100 });
    const from = Date.now();
    await expect(hears()).resolves.toBe("");
    expect(Date.now() - from).toBeLessThan(2000);
  });

  it.each([
    ["nothing it could have said", lineOf({ ok: true, went: "yes" })],
    ["the answer to something else", lineOf(PLACE)],
    ["a no", lineOf({ error: "not-open", ok: false })],
  ])("leads nowhere when a yes is answered with %s", async (_what, said) => {
    does.read = (link) => {
      link.write(lineOf(PLACE));
    };
    does.go = says(said);
    open();
    await expect(hears()).resolves.toContain("502");
  });

  it("waits only so long for one that never says how it went", async () => {
    does.read = (link) => {
      link.write(lineOf(PLACE));
    };
    const asked = vi.fn<(link: Socket) => void>();
    does.go = asked;
    vi.useFakeTimers({ toFake: ["clearTimeout", "setTimeout"] });
    try {
      open();
      const heard = hears();
      await vi.waitUntil(() => asked.mock.calls.length > 0);
      vi.advanceTimersByTime(25_000);
      vi.useRealTimers();
      await expect(heard).resolves.toContain("502");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["read", "go"])(
    "holds nothing of the calls that are gone, silent at each %s",
    async (silent) => {
      const links = new Set<Socket>();
      const came = vi.fn<(link: Socket) => void>();
      const mute = (link: Socket): void => {
        came(link);
        links.add(link.resume());
        link.once("end", () => {
          links.delete(link);
        });
      };
      does.read = (link) => {
        link.write(lineOf(PLACE));
      };
      Object.assign(does, { drop: () => {}, [silent]: mute });
      open();
      for (let n = 1; n <= 60; n += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        const one = await code();
        // oxlint-disable-next-line no-await-in-loop -- as above
        await vi.waitFor(() => {
          expect(came).toHaveBeenCalledTimes(n);
        }, 5000);
        one.resetAndDestroy();
      }
      await vi.waitFor(() => {
        expect(links.size).toBe(0);
      });
    },
    20_000
  );

  it("is told of few calls to let go of, while it says nothing back", async () => {
    const told: Socket[] = [];
    does.drop = (link) => {
      told.push(link);
    };
    const door = vi.fn<Door>(behind.door);
    const out = new Out("code", "1", door, ender.door);
    for (let n = 0; n < 60; n += 1) {
      out.drop("env", `${n}`);
    }
    await vi.waitFor(() => {
      expect(told.length).toBeGreaterThanOrEqual(8);
    }, BUSY_MS);
    // Counted where each starts, so that a ninth can't be one that is only late.
    out.drop("env", "one more");
    expect(door).toHaveBeenCalledTimes(8);
    for (const link of told) {
      link.end(lineOf({ ok: true }));
    }
    await vi.waitFor(() => {
      out.drop("env", "again");
      expect(told.length).toBeGreaterThan(8);
    }, BUSY_MS);
  });

  it("is hung up on when it says no place", async () => {
    let link: Socket | undefined;
    does.read = (one) => {
      link = one.resume();
      one.write(lineOf({ ...PLACE, port: "443" }));
    };
    open();
    // Whoever called keeps its side open.
    await once(await code(), "data");
    await vi.waitFor(() => {
      expect(link?.readableEnded).toBeTruthy();
    });
  });

  it("is hung up on once it ends an environment first", async () => {
    let link: Socket | undefined;
    does.open = (one) => {
      link = one.resume();
      one.end(lineOf({ ok: true }));
    };
    await new Out("code", "1", behind.door, ender.door).open("env");
    await vi.waitFor(() => {
      expect(link?.readableEnded).toBeTruthy();
    });
  });

  it("ends a call the code says nothing more in, soon after the site did", async () => {
    let link: Socket | undefined;
    does.read = (one) => {
      link = one.resume();
      one.write(lineOf(PLACE));
      one.end("all of it");
    };
    open({ halfMs: 100 });
    const call = await code();
    await once(call.resume(), "end");
    await vi.waitFor(() => {
      expect(link?.readableEnded).toBeTruthy();
    });
  });

  it("passes on nothing it says before the server said yes", async () => {
    does.read = (link) => {
      link.write(lineOf(PLACE));
      link.write("so soon");
    };
    ask.mockResolvedValue("list");
    const one = open();
    await expect(hears()).resolves.toBe(
      "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
    );
    expect(one.told()).toStrictEqual([{ place: "site.test", why: "list" }]);
  });

  it("counts what it sends, whatever it says of it", async () => {
    does.read = (link) => {
      link.write(lineOf({ ...PLACE, bytes: 0 }));
      endless(link, Buffer.alloc(10_000));
    };
    const one = open({ most: 1_000_000 });
    const heard = await code();
    let size = 0;
    heard.on("data", (part: Buffer) => {
      size += part.length;
    });
    await once(heard, "end");
    // What passes between two counts, and no more.
    expect(size).toBeGreaterThan(900_000);
    await expect(hears()).resolves.toContain("403");
    expect(one.told()).toStrictEqual([{ place: "site.test", why: "much" }]);
  });

  it("says so to each call that comes once too much was sent", async () => {
    does.read = (link) => {
      link.write(lineOf(PLACE));
      endless(link, Buffer.alloc(10_000));
    };
    open({ most: 1_000_000 });
    const heard = await code();
    heard.resume();
    await once(heard, "end");
    // Longer than between two counts, as on a busy machine.
    does.read = (link) => {
      setTimeout(() => {
        link.end(lineOf(PLACE));
      }, 350);
    };
    await expect(hears()).resolves.toContain("403");
  });

  it("cuts what carries when it counts too much, and lets the others hear why they go nowhere", async () => {
    vi.useFakeTimers({ toFake: [...CLOCK] });
    const one = open({ most: MOST });
    // Refused before that, and it has not hung up yet.
    const lines: Socket[] = [];
    box.on("connection", (line) => {
      lines.push(line);
    });
    does.read = says(lineOf(PLACE));
    does.go = says(lineOf({ ok: true, went: "inside" }));
    const early = await code();
    const said: unknown[] = await once(early, "data");
    expect(String(said[0])).toContain("403");
    does.go = says(lineOf({ ok: true, went: "open" }));
    const { counted, tooMuch } = await carrying();
    await tooMuch();
    one.told();
    // Comes after it, and is still saying where it goes.
    const saying = deferred<Socket>();
    does.read = saying.resolve;
    const late = hears();
    const link = await saying.promise;
    await counted();
    link.end(`${lineOf(PLACE)}too late`);
    await expect(late).resolves.toContain("403");
    expect(one.told()).toStrictEqual([{ place: "site.test", why: "much" }]);
    expect(lines[0]?.destroyed).toBeFalsy();
    // Nobody asks the server about a place it can't go to.
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it.each(["ask", "kept"])(
    "leads a call nowhere when too much was sent while it waited: %s",
    async (what) => {
      vi.useFakeTimers({ toFake: [...CLOCK] });
      const keeps = vi.fn<WayOutOptions["kept"]>(kept);
      const one = open({ kept: keeps, most: MOST });
      const go = vi.fn<(link: Socket) => void>(
        says(lineOf({ ok: true, went: "open" }))
      );
      does.go = go;
      const { counted, tooMuch } = await carrying();
      const waits = deferred<null>();
      const answered = deferred<null>();
      const wait = async (): Promise<void> => {
        waits.resolve(null);
        await answered.promise;
      };
      if (what === "ask") {
        ask.mockImplementation(async () => {
          await wait();
          return "yes";
        });
      } else {
        keeps.mockImplementation(async () => {
          await wait();
          return await kept();
        });
      }
      does.read = says(`${lineOf(PLACE)}too late`);
      const late = hears();
      await waits.promise;
      await tooMuch();
      await counted();
      answered.resolve(null);
      await expect(late).resolves.toContain("403");
      expect(one.told()).toStrictEqual([{ place: "site.test", why: "much" }]);
      expect(go).toHaveBeenCalledOnce();
    }
  );

  it("cuts a call that was about to be led when it counts too much", async () => {
    vi.useFakeTimers({ toFake: [...CLOCK] });
    open({ most: MOST });
    const { counted, tooMuch } = await carrying();
    const going = deferred<Socket>();
    does.go = going.resolve;
    does.read = says(`${lineOf(PLACE)}too late`);
    // As in over().
    const late = hears().catch(() => "");
    const link = await going.promise;
    await tooMuch();
    await counted();
    link.end(lineOf({ ok: true, went: "open" }));
    await expect(late).resolves.toBe("");
  });

  it("ends a call that is still saying where it goes, once the environment does", async () => {
    const one = open();
    const saying = deferred<Socket>();
    does.read = saying.resolve;
    // As in over().
    const late = hears().catch(() => "");
    const link = await saying.promise;
    one.end();
    link.end(lineOf(PLACE));
    await expect(late).resolves.toBe("");
  });

  it("still counts what a call it cut had not taken", async () => {
    // It keeps all that is said to it, as when the code reads nothing.
    box.once("connection", (line) => {
      line.cork();
    });
    does.read = (link) => {
      link.write(lineOf(PLACE));
      link.write(Buffer.alloc(20_000));
    };
    open({ most: 10_000 });
    const heard = await code();
    await over(heard.resume());
    does.read = says(`${lineOf(PLACE)}too late`);
    await expect(hears()).resolves.toContain("403");
  });

  it("holds little of what it sends while the code reads nothing", async () => {
    let sent = 0;
    does.read = (link) => {
      link.write(lineOf(PLACE));
      const part = Buffer.alloc(100_000);
      const more = (): void => {
        while (!link.destroyed && link.write(part)) {
          sent += part.length;
        }
        sent += part.length;
      };
      link.on("drain", more);
      more();
    };
    open();
    const heard = await code();
    heard.pause();
    // Until the code's side is full, it may only be slow to start.
    await vi.waitFor(() => {
      expect(heard.readableLength).toBeGreaterThanOrEqual(
        heard.readableHighWaterMark
      );
    }, BUSY_MS);
    let was = -1;
    while (was !== sent) {
      was = sent;
      // oxlint-disable-next-line no-await-in-loop -- until it takes no more
      await pause(300);
    }
    // What the system keeps for the connections, and nothing of the link's.
    expect(sent).toBeLessThan(24_000_000);
    heard.destroy();
  });

  it("ends a call where nobody says anything more", async () => {
    let link: Socket | undefined;
    does.read = (one) => {
      link = one.resume();
      one.write(lineOf(PLACE));
      one.write("so far");
    };
    open({ idleMs: 200 });
    await expect(hears()).resolves.toBe("so far");
    await vi.waitFor(() => {
      expect(link?.readableEnded).toBeTruthy();
    });
  });

  it.each([
    ["the call", false],
    ["the environment", true],
  ])("is hung up on with %s, though it said it all", async (_what, all) => {
    let link: Socket | undefined;
    does.read = (one) => {
      link = one.resume();
      one.write(lineOf(PLACE));
      one.end("all of it");
    };
    does.drop = () => {};
    const one = open();
    const call = await code();
    call.resume();
    await once(call, "end");
    expect(link?.readableEnded).toBeFalsy();
    if (all) {
      one.end();
    } else {
      call.destroy();
    }
    await vi.waitFor(() => {
      expect(link?.readableEnded).toBeTruthy();
    });
  });

  it("is hung up on once it says more than a yes to an environment", async () => {
    let link: Socket | undefined;
    does.open = (one) => {
      link = one;
      one.write(lineOf({ ok: true }));
      endless(one, Buffer.alloc(100_000));
    };
    await new Out("code", "1", behind.door, ender.door).open("env");
    await vi.waitFor(() => {
      expect(link?.destroyed).toBeTruthy();
    });
  });

  it("is hung up on when whoever called is gone, whatever it was told", async () => {
    let link: Socket | undefined;
    does.read = (one) => {
      link = one.resume();
      one.write(lineOf(PLACE));
      one.write("so far");
    };
    // Told to let go of the call, it doesn't.
    does.drop = () => {};
    open();
    const heard = await code();
    await once(heard, "data");
    heard.resetAndDestroy();
    await vi.waitFor(() => {
      expect(link?.readableEnded).toBeTruthy();
    });
  });

  it("doesn't slow the other's down", async () => {
    does.read = () => {};
    open();
    await Promise.all(Array.from({ length: 32 }, async () => await code()));
    const other = await wayOutFor("2");
    await other.out.open("env");
    const from = Date.now();
    await expect(other.out.isThere()).resolves.toBeTruthy();
    expect(Date.now() - from).toBeLessThan(1000);
    other.close();
  });

  it("ends an environment's network with it, and nothing else", async () => {
    const out = new Out("code", "1", behind.door, ender.door);
    does.open = (link) => {
      link.destroy();
    };
    await expect(out.open("env")).rejects.toThrow("broken");
    does.look = (link) => {
      link.destroy();
    };
    await expect(out.isThere()).resolves.toBeFalsy();
    behind.close();
    await expect(out.isThere()).resolves.toBeFalsy();
  });
});

const hangsUp = (link: Socket): void => {
  link.destroy();
};
const goesOn = (link: Socket): void => {
  endless(link, Buffer.alloc(100_000, "a"));
};

// The same one never serves two environments (src/runner/ender.ts says so).
describe("a way out between two environments", () => {
  let behind: Behind;
  let ender: Behind;
  // What the two were asked, in order.
  let asked: string[];
  // What whoever ends it does, and for how long it says that it has been up.
  let ends: (link: Socket) => void;
  let looks: (link: Socket) => void;
  let upMs: unknown;
  let out: Out;

  const again = (): Out => new Out("code", "1", behind.door, ender.door);
  const yes = says(lineOf({ ok: true }));

  beforeEach(async () => {
    asked = [];
    ends = yes;
    looks = (link) => {
      link.end(lineOf({ ok: true, upMs }));
    };
    upMs = 60_000;
    ender = await behindDoor((link) => {
      void (async () => {
        const said = await readLine(link).catch(() => null);
        if (isRecord(said) && said.op === "look") {
          looks(link);
          return;
        }
        asked.push("end");
        ends(link);
      })();
    });
    behind = await behindDoor((link) => {
      void (async () => {
        const said = outRequest(await readLine(link).catch(() => null));
        asked.push(said?.op ?? "nothing");
        link.write(lineOf({ ok: true }));
      })();
    });
    out = again();
  });

  afterEach(() => {
    behind.close();
    ender.close();
  });

  it("is ended before the first one, and between one and the next", async () => {
    await out.open("one");
    expect(asked).toStrictEqual(["end", "open"]);
    out.close("one");
    // At once, and not when the next one comes.
    await vi.waitFor(() => {
      expect(asked).toStrictEqual(["end", "open", "end"]);
    });
    await out.open("two");
    expect(asked).toStrictEqual(["end", "open", "end", "open"]);
  });

  it("is ended by a link that started again, which doesn't know what it did", async () => {
    await out.open("one");
    await again().open("two");
    expect(asked).toStrictEqual(["end", "open", "end", "open"]);
  });

  it("isn't ended in the middle of one, whoever looks or asks for it", async () => {
    await out.open("one");
    await expect(out.renewed()).resolves.toBeTruthy();
    await expect(out.open("two")).rejects.toThrow("taken");
    expect(asked).toStrictEqual(["end", "open"]);
  });

  it("is ended once, however many ask", async () => {
    await Promise.all([out.renewed(), out.renewed(), out.open("one")]);
    expect(asked).toStrictEqual(["end", "open"]);
  });

  it.each([
    ["came back just now", 0],
    ["would count as one that ended too soon", 10_900],
    ["is up for nobody knows how long", undefined],
    ["is up for no time that can be told", "long"],
  ])("serves nobody while it %s", async (_what, ms) => {
    upMs = ms;
    await expect(out.isReady()).resolves.toBeFalsy();
    await expect(out.open("one")).rejects.toThrow("away");
    expect(asked).toStrictEqual(["end"]);
    upMs = 11_000;
    await expect(out.isReady()).resolves.toBeTruthy();
    await out.open("one");
    // In use, it is nobody else's.
    await expect(out.isReady()).resolves.toBeFalsy();
    expect(asked).toStrictEqual(["end", "open"]);
  });

  it("serves nobody on the word of before it served another", async () => {
    await out.renewed();
    const answers = looks;
    const slow: Socket[] = [];
    looks = (link) => {
      slow.push(link);
    };
    const late = out.open("late");
    await vi.waitFor(() => {
      expect(slow).toHaveLength(1);
    });
    looks = answers;
    await out.open("one");
    ends = () => {};
    out.close("one");
    for (const link of slow) {
      answers(link);
    }
    await expect(late).rejects.toThrow("away");
    expect(asked.filter((op) => op === "open")).toHaveLength(1);
  });

  it("says soon that it isn't ready while who ends it says nothing", async () => {
    await out.renewed();
    looks = () => {};
    const from = Date.now();
    await expect(out.isReady()).resolves.toBeFalsy();
    await out.open("one").catch(() => null);
    expect(Date.now() - from).toBeLessThan(8000);
    expect(asked).toStrictEqual(["end"]);
  }, 20_000);

  it("serves one of two that ask at once", async () => {
    const both = await Promise.allSettled([out.open("one"), out.open("two")]);
    expect(both.map(({ status }) => status).toSorted()).toStrictEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(asked).toStrictEqual(["end", "open"]);
  });

  it("isn't ended again while it is on its way back", async () => {
    await expect(out.renewed()).resolves.toBeTruthy();
    behind.close();
    await expect(out.open("one")).rejects.toThrow("away");
    await expect(out.open("one")).rejects.toThrow("away");
    expect(asked).toStrictEqual(["end"]);
  });

  it("is ended again when it may have heard of one", async () => {
    behind.close();
    behind = await behindDoor((link) => {
      link.once("data", () => {
        link.destroy();
      });
    });
    out = again();
    await expect(out.open("one")).rejects.toThrow("broken");
    await expect(out.open("one")).rejects.toThrow("broken");
    expect(asked).toStrictEqual(["end", "end"]);
  });

  it.each([
    ["isn't there", undefined],
    ["hangs up", hangsUp],
    ["says that one is left", says(lineOf({ error: "timeout", ok: false }))],
    ["says something else", says(lineOf({ done: true }))],
    ["says half of it", says('{"ok":tr')],
    ["says nothing that can be read", says("yes\n")],
    ["says it without end", goesOn],
  ])("serves nobody when who ends it %s", async (_what, does) => {
    await out.open("one");
    if (does === undefined) {
      ender.close();
    } else {
      ends = does;
    }
    out.close("one");
    await expect(out.renewed()).resolves.toBeFalsy();
    await expect(out.open("two")).rejects.toThrow("away");
    expect(asked.filter((op) => op === "open")).toHaveLength(1);
  });

  it("serves nobody while who ends it says nothing, nor when it says so too late", async () => {
    const waiting: Socket[] = [];
    ends = (link) => {
      waiting.push(link);
    };
    const from = Date.now();
    await expect(out.open("one")).rejects.toThrow("away");
    expect(Date.now() - from).toBeLessThan(12_000);
    expect(asked).toStrictEqual(["end"]);
    const opening = out.open("one");
    await vi.waitFor(() => {
      expect(waiting).toHaveLength(2);
    }, BUSY_MS);
    const [late, now] = waiting;
    // It said yes to a question that nobody waits for any more. Once that line is
    // over, it was heard or never will be.
    if (late !== undefined) {
      yes(late);
      await finished(late.resume()).catch(() => null);
    }
    await expect(out.isReady()).resolves.toBeFalsy();
    expect(asked).toStrictEqual(["end", "end"]);
    if (now !== undefined) {
      yes(now);
    }
    await opening;
    expect(asked).toStrictEqual(["end", "end", "open"]);
  }, 20_000);
});

describe("a way out", () => {
  it("serves one environment, and only what is asked of that one", async () => {
    const { close, out } = await wayOutFor("1");
    await expect(out.go("one", "a", [])).rejects.toThrow("not-open");
    await out.open("one");
    await expect(out.open("two")).rejects.toThrow("taken");
    await expect(out.go("two", "a", [])).rejects.toThrow("not-open");
    await expect(out.go("one", "a", [])).resolves.toBe("failed");
    out.close("two");
    await expect(out.open("two")).rejects.toThrow("taken");
    out.close("one");
    await vi.waitFor(async () => {
      await out.open("two");
    });
    close();
  });

  it("goes to a place once for each call", async () => {
    const site = createServer(() => {});
    site.listen(0, "127.0.0.1");
    await once(site, "listening");
    const at = site.address();
    const port = typeof at === "object" ? (at?.port ?? 0) : 0;
    const dial = vi.fn<() => Socket>(() => connect(port, HERE));
    const { close, out } = await wayOutFor("1", { dial, isPublic: () => true });
    await out.open("one");
    const call = connect(port, HERE);
    call.unshift(WORDS.replace("site.test", "1.1.1.1"));
    const { host, line } = await out.read("one", "a", call, 1000);
    expect(host).toBe("1.1.1.1");
    await expect(out.go("one", "a", [])).resolves.toBe("open");
    await expect(out.go("one", "a", [])).resolves.toBe("failed");
    expect(dial).toHaveBeenCalledOnce();
    line.destroy();
    call.destroy();
    close();
    site.close();
  });

  it.each([
    ["nothing", undefined],
    ["a list", []],
    ["no such thing", { env: "a", op: "run" }],
    ["an environment that isn't one", { env: "a b", op: "open" }],
    ["a call that isn't one", { env: "a", id: "../x", op: "read" }],
    ["no addresses", { env: "a", id: "b", op: "go" }],
    ["an address that isn't one", ["popos.test", 24]],
    ["a range too long", ["10.0.0.0", 33]],
    ["half a range", ["10.0.0.0"]],
  ])("takes no request with %s", (_what, v) => {
    const request =
      Array.isArray(v) && v.length > 0
        ? { env: "a", id: "b", kept: [v], op: "go" }
        : v;
    expect(outRequest(request)).toBeUndefined();
  });
});

// Whoever is on the other side of a door writes in its folder.
describe("the folder a door is in", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "outs-"));
    mkdirSync(path.join(root, "code", "1"), { recursive: true });
    mkdirSync(path.join(root, "code", "2"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true });
  });

  it("is found by its kind and name", () => {
    expect(
      outsAt(root, root).map(({ kind, name }) => [kind, name])
    ).toStrictEqual([
      ["code", "1"],
      ["code", "2"],
    ]);
    expect(outsAt(path.join(root, "none"), root)).toStrictEqual([]);
  });

  // Only Linux opens a file without opening what is behind it.
  describe.runIf(process.platform === "linux")("on Linux", () => {
    let other: Server;
    let reached: number;

    beforeEach(async () => {
      reached = 0;
      other = createServer((link) => {
        reached += 1;
        link.end(lineOf({ ok: true }));
      });
      other.listen(path.join(root, "code", "2", "out.sock"));
      await once(other, "listening");
    });

    afterEach(() => {
      other.close();
    });

    it("leads to the socket that is there", async () => {
      const own = doorAt(path.join(root, "code", "2", "out.sock"));
      await expect(tell(own, { op: "look" }, 500)).resolves.toStrictEqual({
        ok: true,
      });
      expect(reached).toBe(1);
    });

    it.each([
      ["a way to the other's", "ln -s ../2/out.sock"],
      ["a file that waits for a writer", "mkfifo"],
      ["an ordinary file", "touch"],
      ["a folder", "mkdir"],
      ["nothing", "test ! -e"],
    ])("doesn't lead to %s", async (_what, put) => {
      const at = path.join(root, "code", "1", "out.sock");
      execFileSync("sh", ["-c", `${put} "$0"`, at]);
      const open = readdirSync("/proc/self/fd").length;
      const from = Date.now();
      await expect(tell(doorAt(at), { op: "look" }, 500)).rejects.toThrow(
        /away|broken/u
      );
      expect(Date.now() - from).toBeLessThan(400);
      expect(reached).toBe(0);
      expect(readdirSync("/proc/self/fd").length).toBeLessThanOrEqual(open);
    });
  });
});
