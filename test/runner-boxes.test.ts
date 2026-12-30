// The link's calls to a box (src/runner/boxes.ts), with a box that is only a
// socket. What a real one does is in runner-docker.test.ts.
import { createHash } from "node:crypto";
import { getEventListeners, once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { buffer, text } from "node:stream/consumers";
import { setTimeout as after } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Box } from "../src/runner/boxes.ts";
import { checked } from "../src/runner/closed.ts";
import { boxRequest, lineOf } from "../src/runner/protocol.ts";
import { CLOSED } from "./helpers/fake-box";
import { held } from "./helpers/held";

// It dials the very file it looked at, which only Linux has a way to say, and
// the link runs nowhere else.
describe.runIf(process.platform === "linux")("a call to a box", () => {
  let dir: string;
  let door: Server;
  let box: Box;
  let answers: string | undefined;
  const lines = new Set<Socket>();

  beforeEach(async () => {
    answers = '{"ok":true}\n';
    dir = await mkdtemp(path.join(tmpdir(), "box-"));
    door = createServer((line) => {
      lines.add(line);
      line
        .on("error", () => {})
        .on("close", () => {
          lines.delete(line);
        });
      line.once("data", () => {
        if (answers !== undefined) {
          line.write(answers);
        }
      });
    });
    door.listen(path.join(dir, "s"));
    await once(door, "listening");
    box = new Box("code", "1", path.join(dir, "s"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const line of lines) {
      line.destroy();
    }
    door.close();
    await rm(dir, { force: true, recursive: true });
  });

  it("leaves nothing behind when it is over, however long it could have been", async () => {
    const { signal } = new AbortController();
    const some = async (many: number): Promise<void> => {
      for (let n = 0; n < many; n += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        const line = await box.out("one", signal);
        line.destroy();
      }
    };
    await some(500);
    const before = held();
    await some(20_000);
    expect(held() - before).toBeLessThan(5_000_000);
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
  }, 60_000);

  it("keeps little of what comes while nobody reads it", async () => {
    const call = await box.out("one", new AbortController().signal);
    const [line] = lines;
    let sent = "";
    for (let n = 0; n < 2000; n += 1) {
      sent += n % 10;
      line?.write(String(n % 10));
      // oxlint-disable-next-line no-await-in-loop -- each on its own
      await after(0);
    }
    line?.end();
    // One more read than what may wait.
    expect(call.readableLength).toBeLessThan(600);
    await expect(text(call)).resolves.toBe(sent);
  }, 20_000);

  // What a desktop sends, and how many bytes it says that is.
  const kept = Buffer.concat([
    Buffer.from("the files"),
    createHash("sha256").update("the files").digest(),
  ]);
  const sends = (what: Buffer): void => {
    answers = `{"ok":true,"size":${kept.length}}\n`;
    door.once("connection", (line: Socket) => {
      line.once("data", () => {
        line.end(what);
      });
    });
  };

  it("keeps a desktop's files, all of them and nothing else", async () => {
    sends(kept);
    const to = new PassThrough();
    const got = buffer(to);
    await expect(box.keep("one", to, { ends: false })).resolves.toBe(
      kept.length
    );
    await expect(got).resolves.toStrictEqual(kept);
  });

  // What a box says may have been written by what ran in it.
  it.each([
    ["less than it said", kept.subarray(0, -1)],
    ["more than it said", Buffer.concat([kept, Buffer.from("X")])],
    ["something else", Buffer.concat([Buffer.from("X"), kept.subarray(1)])],
    ["nothing", Buffer.alloc(0)],
  ])("doesn't take for kept %s", async (_what, what) => {
    sends(what);
    const to = new PassThrough().on("error", () => {
      // Whoever was writing it down is told, and drops it.
    });
    to.resume();
    await expect(box.keep("one", to, { ends: false })).rejects.toMatchObject({
      code: "broken",
    });
    expect(to.destroyed).toBeTruthy();
  });

  it("takes no more of a desktop's files than it asked for", async () => {
    answers = '{"ok":true,"size":1001}\n';
    await expect(
      box.keep("one", new PassThrough(), { ends: false, most: 1000 })
    ).rejects.toMatchObject({ code: "broken" });
  });

  it("ends when it is told to, and at its time", async () => {
    answers = undefined;
    const stop = new AbortController();
    const line = box.out("one", stop.signal);
    setTimeout(() => {
      stop.abort();
    }, 20);
    await expect(line).rejects.toThrow("aborted");
    await expect(box.out("one", stop.signal)).rejects.toThrow("aborted");
    expect(getEventListeners(stop.signal, "abort")).toHaveLength(0);
    // What a command may take, and ten seconds.
    await expect(
      box.run("one", { command: "true", timeoutMs: -9900 })
    ).rejects.toMatchObject({ code: "timeout" });
  });

  describe("by a check", () => {
    // What a closed box says to each thing a check asks.
    const probe = JSON.stringify(CLOSED);
    const ran = {
      code: 0,
      cut: false,
      stderr: "",
      stdout: probe,
      timedOut: false,
    };
    const CLOSED_SAYS = new Map([
      ["close", lineOf({ ok: true })],
      ["open", lineOf({ ok: true })],
      ["run", lineOf({ ok: true, ran })],
    ]);

    // Says the next of `first` to each call of that kind and hangs up, also with
    // nothing to say. Any other gets what a closed box says. Returns what it was
    // asked, in order.
    const says = (op: string, first: string[]): string[] => {
      const asked: string[] = [];
      answers = undefined;
      door.on("connection", (line: Socket) => {
        line.once("data", (data: Buffer) => {
          const is = boxRequest(JSON.parse(data.toString()))?.op ?? "unknown";
          asked.push(is);
          const own = is === op ? first.shift() : undefined;
          if (own === undefined) {
            line.write(CLOSED_SAYS.get(is) ?? "unknown\n");
          } else {
            line.end(own);
          }
        });
      });
      return asked;
    };

    it("waits for one that was on its way out, and says what it found", async () => {
      const asked = says("open", [""]);
      await expect(checked(box)).resolves.toStrictEqual({
        says: "closed",
        standing: "closed",
      });
      expect(asked).toStrictEqual(["open", "open", "run", "close"]);
    });

    it("waits for one that hung up before it heard", async () => {
      const asked = says("open", []);
      door.once("connection", (line: Socket) => {
        line.destroy();
      });
      await expect(checked(box)).resolves.toStrictEqual({
        says: "closed",
        standing: "closed",
      });
      expect(asked).toStrictEqual(["open", "run", "close"]);
    });

    it("waits no longer for one that only hangs up", async () => {
      let now = Date.now();
      vi.spyOn(Date, "now").mockImplementation(() => now);
      const asked = says(
        "open",
        Array.from({ length: 5 }, () => "")
      );
      // Of the fifteen seconds there are, each call takes six.
      door.on("connection", () => {
        now += 6000;
      });
      await expect(checked(box)).resolves.toStrictEqual({
        says: "The box answered: away",
        standing: "silent",
      });
      expect(asked).toStrictEqual(["open", "open", "open"]);
    });

    it.each([
      ["half an answer", '{"ok":tr'],
      ["an empty line", "\n"],
      ["something else", "no\n"],
      ["a refusal nobody knows", lineOf({ error: "later", ok: false })],
    ])("doesn't wait for one that opens with %s", async (_what, answer) => {
      const asked = says("open", [answer]);
      await expect(checked(box)).resolves.toStrictEqual({
        says: "The box answered: broken",
        standing: "silent",
      });
      expect(asked).toStrictEqual(["open"]);
    });

    it.each(["run", "close"])(
      "doesn't wait for one that hangs up in the middle: %s",
      async (op) => {
        const asked = says(op, [""]);
        await expect(checked(box)).resolves.toStrictEqual({
          says: "The box answered: broken",
          standing: "silent",
        });
        expect(asked).toStrictEqual(["open", "run", "close"]);
      }
    );
  });
});
