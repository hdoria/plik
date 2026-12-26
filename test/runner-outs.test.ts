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
import { setTimeout as pause } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { doorAt, tell } from "../src/runner/door.ts";
import { outRequest } from "../src/runner/out-protocol.ts";
import { Out, outsAt } from "../src/runner/outs.ts";
import { lineOf, readLine } from "../src/runner/protocol.ts";
import { WayOut } from "../src/runner/way-out.ts";
import type { WayOutOptions } from "../src/runner/way-out.ts";
import { behindDoor, wayOutFor } from "./helpers/runner-way-out.ts";
import type { Behind } from "./helpers/runner-way-out.ts";

const PLACE = { host: "site.test", ok: true, port: 443 };
const WORDS = "CONNECT site.test:443 HTTP/1.1\r\nHost: x\r\n\r\n";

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

const says =
  (what: string) =>
  (link: Socket): void => {
    link.end(what);
  };

describe("a way out that was taken over", () => {
  let behind: Behind;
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
      out: new Out("code", "1", behind.door),
      ...o,
    });
    return way;
  };
  // A call of the code's. What it hears, until its line ends.
  const code = async (words = WORDS): Promise<Socket> => {
    const at = box.address();
    const port = typeof at === "object" ? (at?.port ?? 0) : 0;
    const one = connect({ allowHalfOpen: true, port });
    one.on("error", () => {});
    await once(one, "connect");
    one.write(words);
    return one;
  };
  const hears = async (): Promise<string> => await text(await code());

  beforeEach(async () => {
    calls = [];
    does = {
      drop: says(lineOf({ ok: true })),
      go: says(lineOf({ ok: true, went: "open" })),
    };
    ask.mockReset().mockResolvedValue("yes");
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
    behind.close();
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
    const out = new Out("code", "1", behind.door);
    for (let n = 0; n < 60; n += 1) {
      out.drop("env", `${n}`);
    }
    await pause(200);
    expect(told).toHaveLength(8);
    for (const link of told) {
      link.end(lineOf({ ok: true }));
    }
    await vi.waitFor(() => {
      out.drop("env", "again");
      expect(told.length).toBeGreaterThan(8);
    });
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
    await new Out("code", "1", behind.door).open("env");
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
    await new Out("code", "1", behind.door).open("env");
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
    const out = new Out("code", "1", behind.door);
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
    const dial = vi.fn<() => Socket>(() => connect(port));
    const { close, out } = await wayOutFor("1", { dial, isPublic: () => true });
    await out.open("one");
    const call = connect(port);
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
    expect(outsAt(root).map(({ kind, name }) => [kind, name])).toStrictEqual([
      ["code", "1"],
      ["code", "2"],
    ]);
    expect(outsAt(path.join(root, "none"))).toStrictEqual([]);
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
