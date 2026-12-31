// The server's end of the lines to a desktop (docs/adr/0021): what it takes from
// a box that nobody trusts, and what it asks of it for however many people.
import { once } from "node:events";
import { connect, createServer } from "node:net";
import type { Socket } from "node:net";
import { createInterface } from "node:readline";
import { setImmediate, setTimeout } from "node:timers/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import { DeskHands } from "../src/core/runners/desk-hands";
import { DeskScreen, isScreen } from "../src/core/runners/desk-screen";
import type { Act } from "../src/runner/desk/acts.ts";
import { JobError } from "../src/runner/wire.ts";
import { jpegOf, wordsIn } from "./helpers/fake-desk";

// vi.useFakeTimers leaves this wait to the machine's clock. While a test has its own, it goes by that one, and still
// ends when it is told to.
vi.mock(import("node:timers/promises"), async (original) => {
  const real = await original();
  return {
    ...real,
    setTimeout: async (ms, value, options) =>
      vi.isFakeTimers()
        ? await new Promise((resolve, reject) => {
            const timer = globalThis.setTimeout(resolve, ms, value);
            options?.signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              reject(new Error("Told to end"));
            });
          })
        : await real.setTimeout(ms, value, options),
  };
});

const open: Socket[] = [];
afterEach(() => {
  for (const one of open.splice(0)) {
    one.destroy();
  }
  vi.useRealTimers();
});

// A box that says what the test tells it to, and what it was asked.
async function box() {
  const asked: unknown[] = [];
  const ends: Socket[] = [];
  const ear = new EventTarget();
  const server = createServer((one) => {
    ends.push(one);
    open.push(one);
    one.on("error", () => {});
    const said = createInterface({ input: one });
    // It says its input's error again, as its own.
    said.on("error", () => {});
    said.on("line", (line) => {
      asked.push(JSON.parse(line));
      ear.dispatchEvent(new Event("line"));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const at = server.address();
  const port = typeof at === "object" ? (at?.port ?? 0) : 0;
  return {
    asked,
    attach: async () => {
      const link = connect({ host: "127.0.0.1", port });
      open.push(link);
      link.on("error", () => {});
      await once(link, "connect");
      return link;
    },
    // How many lines were opened to it.
    lines: ends,
    says: (v: object, data?: Buffer) => {
      const end = ends.at(-1);
      end?.write(`${JSON.stringify(v)}\n`);
      if (data !== undefined) {
        end?.write(data);
      }
    },
    // By no clock: until() moves the one of a test that has stopped it.
    hears: async (n: number) => {
      while (asked.length < n) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await once(ear, "line");
      }
    },
    until: async (n: number) => {
      await vi.waitFor(() => {
        expect(asked).toHaveLength(n);
      });
    },
  };
}

const picture = (seq: number, words: string): [object, Buffer] => {
  const jpeg = jpegOf(words);
  return [{ ok: true, seq, size: jpeg.length, turn: 3 }, jpeg];
};

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (error) {
    return error instanceof JobError ? error.code : "another";
  }
  return "ok";
};

describe("a desktop's pictures", () => {
  it("are only of its size", () => {
    expect(isScreen(jpegOf("x"))).toBeTruthy();
    expect(
      isScreen(jpegOf("x", { height: 60_000, width: 60_000 }))
    ).toBeFalsy();
    expect(isScreen(jpegOf("x").subarray(0, -1))).toBeFalsy();
    expect(isScreen(Buffer.from("<html></html>"))).toBeFalsy();
    expect(isScreen(Buffer.alloc(0))).toBeFalsy();
    // One that hides a size that browsers would read before it.
    const fair = jpegOf("x");
    const large = jpegOf("x", { height: 60_000, width: 60_000 }).subarray(-15);
    for (const hides of [
      [0xff],
      [0xff, 0x01],
      [0xff, 0xd0],
      [0xff, 0xd8],
      [0xff, 0xda, 0, 2],
      [0xff, 0xc3, 0, 2],
      [0xff, 0xe0, 0, 0],
    ]) {
      const start = Buffer.from([0xff, 0xd8, ...hides]);
      expect(
        isScreen(Buffer.concat([start, large, fair.subarray(2)]))
      ).toBeFalsy();
      expect(isScreen(Buffer.concat([start, fair.subarray(2)]))).toBeFalsy();
    }
    // Whole, and says no size.
    expect(isScreen(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))).toBeFalsy();
  });

  it("come once for everyone, and never an old one", async () => {
    const desk = await box();
    const screen = new DeskScreen(desk.attach, { pictureMs: 1, turn: 3 });
    const first = [screen.after(0), screen.after(0)];
    await desk.until(1);
    desk.says(...picture(5, "one"));
    const [a, b] = await Promise.all(first);
    expect([wordsIn(a?.jpeg), wordsIn(b?.jpeg)]).toStrictEqual(["one", "one"]);

    // One of them waits for the next, and whoever comes meanwhile has the one
    // the box says is still there.
    const next = screen.after(5);
    await desk.until(2);
    await expect(screen.after(0)).resolves.toMatchObject({ seq: 5 });
    desk.says(...picture(6, "two"));
    await expect(next).resolves.toMatchObject({ seq: 6 });

    // Nobody was waiting, so nobody knows if that one is still there.
    const later = screen.after(0);
    await desk.until(3);
    desk.says(...picture(9, "three"));
    await expect(later).resolves.toMatchObject({ seq: 9 });
    expect(desk.asked).toStrictEqual([
      { after: 0, turn: 3 },
      { after: 5, turn: 3 },
      { after: 0, turn: 3 },
    ]);
    expect(desk.lines).toHaveLength(1);
  });

  // By a clock that only the test moves: what the machine takes, for the lines or for anything else, is no part of it.
  it("are asked for only so often while the desktop changes", async () => {
    vi.useFakeTimers({
      toFake: ["clearTimeout", "performance", "setTimeout"],
    });
    const desk = await box();
    const screen = new DeskScreen(desk.attach, { pictureMs: 300, turn: 3 });
    const wait = (seq: number) => [
      screen.after(seq - 1),
      screen.after(seq - 1),
    ];
    // The box takes a while to answer, which is no reason to wait longer for the next.
    const comes = async (
      seq: number,
      next: ReturnType<typeof wait>
    ): Promise<void> => {
      await desk.hears(seq);
      vi.advanceTimersByTime(150);
      desk.says(...picture(seq, "x"));
      await Promise.all(next);
    };
    await comes(1, wait(1));
    for (const seq of [2, 3]) {
      const next = wait(seq);
      // Almost 300 since the last request. One that went out too soon has the time to get there.
      vi.advanceTimersByTime(149);
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await setImmediate();
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await setImmediate();
      expect(desk.asked).toHaveLength(seq - 1);
      vi.advanceTimersByTime(1);
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await comes(seq, next);
    }

    // It stood still for a while, so whoever waits hears at once.
    vi.advanceTimersByTime(400);
    await comes(4, wait(4));
    expect(desk.asked).toHaveLength(4);
  });

  it("come sooner after what a hand did, but not each time", async () => {
    const desk = await box();
    const screen = new DeskScreen(desk.attach, { pictureMs: 2000, turn: 3 });
    const first = screen.after(0);
    await desk.until(1);
    desk.says(...picture(1, "x"));
    await first;

    // Also when it is already waiting for its time.
    const began = performance.now();
    const second = screen.after(1);
    screen.hurry();
    await desk.until(2);
    expect(performance.now() - began).toBeLessThan(1000);
    desk.says(...picture(2, "x"));
    await second;

    const third = screen.after(2);
    screen.hurry();
    await setTimeout(500);
    expect(desk.asked).toHaveLength(2);
    // Nor does it hold up who has the desktop next.
    screen.end();
    await expect(code(third)).resolves.toBe("not-open");
    expect(performance.now() - began).toBeLessThan(1900);
  });

  it("are none when nothing changed", async () => {
    const desk = await box();
    const screen = new DeskScreen(desk.attach, { pictureMs: 1, turn: 3 });
    const still = screen.after(0);
    await desk.until(1);
    desk.says({ ok: true, seq: 0, size: 0, turn: 3 });
    await expect(still).resolves.toBeUndefined();
  });

  it.each([
    [
      "not a picture",
      { ok: true, seq: 1, size: 5, turn: 3 },
      Buffer.from("<svg>"),
    ],
    ["one of another turn", { ...picture(1, "x")[0], turn: 2 }, jpegOf("x")],
    [
      "more than one may have",
      { ok: true, seq: 1, size: 5e9, turn: 3 },
      undefined,
    ],
    ["one that is not after the last", picture(0, "x")[0], jpegOf("x")],
    ["a no", { error: "turn", ok: false }, undefined],
    ["no answer at all", ["x"], undefined],
  ])("are refused when what comes is %s", async (_what, said, data) => {
    const desk = await box();
    const screen = new DeskScreen(desk.attach, { pictureMs: 1, turn: 3 });
    const asked = code(screen.after(0));
    await desk.until(1);
    desk.says(said, data);
    await expect(asked).resolves.toBe("broken");

    // On another line, since nobody knows what is left on that one.
    const again = screen.after(0);
    await desk.until(2);
    desk.says(...picture(2, "back"));
    await expect(again).resolves.toMatchObject({ seq: 2 });
    expect(desk.lines).toHaveLength(2);
  });

  it("end for whoever waits as soon as it is somebody else's", async () => {
    const desk = await box();
    const screen = new DeskScreen(desk.attach, { pictureMs: 1, turn: 3 });
    const waits = code(screen.after(0));
    await desk.until(1);
    screen.end();
    await expect(waits).resolves.toBe("broken");
    await expect(code(screen.after(0))).resolves.toBe("not-open");
    expect(desk.lines).toHaveLength(1);
  });
});

const press = (key: string): Act => ({ do: "key", key, with: [] });
const may = async (): Promise<void> => {
  await Promise.resolve();
};
const no = async (): Promise<void> => {
  await Promise.reject(new JobError("unsafe"));
};

describe("what a hand does on a desktop", () => {
  it("is done in its order, and only so much waits", async () => {
    const desk = await box();
    const hands = new DeskHands(desk.attach, { most: 2, turn: 3 });
    const first = hands.do([press("a"), press("b")], may);
    const second = hands.do([press("c")], may);
    await expect(code(hands.do([press("d")], may))).resolves.toBe("crowded");
    for (const n of [1, 2, 3]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await desk.until(n);
      desk.says({ ok: true });
    }
    await Promise.all([first, second]);
    expect(desk.asked).toMatchObject([
      { key: "a" },
      { key: "b" },
      { key: "c" },
    ]);
  });

  it("is never done again, nor what came after it in the same request", async () => {
    const desk = await box();
    const hands = new DeskHands(desk.attach, { most: 2, turn: 3 });
    const lost = code(hands.do([press("a"), press("b")], may));
    await desk.until(1);
    desk.lines[0]?.destroy();
    await expect(lost).resolves.toBe("broken");
    const next = hands.do([press("c")], may);
    await desk.until(2);
    desk.says({ ok: true });
    await next;
    expect(desk.asked).toMatchObject([{ key: "a" }, { key: "c" }]);
  });

  it.each([
    ["the line broke", undefined],
    ["it wasn't done", { error: "turn", ok: false }],
  ])(
    "isn't done when what it waited for failed because %s",
    async (_what, said) => {
      const desk = await box();
      const hands = new DeskHands(desk.attach, { most: 3, turn: 3 });
      const click = code(hands.do([press("a")], may));
      // What was meant for where the click would have put it.
      const text = code(hands.do([press("b")], may));
      const more = code(hands.do([press("c")], may));
      await desk.until(1);
      if (said === undefined) {
        desk.lines[0]?.destroy();
      } else {
        desk.says(said);
      }
      await expect(Promise.all([click, text, more])).resolves.toStrictEqual([
        "broken",
        "broken",
        "broken",
      ]);
      expect(desk.asked).toMatchObject([{ key: "a" }]);

      // Whoever asks from here on knows that it failed.
      const next = hands.do([press("d")], may);
      await desk.until(2);
      desk.says({ ok: true });
      await next;
      expect(desk.asked).toMatchObject([{ key: "a" }, { key: "d" }]);
    }
  );

  it("isn't done for whoever may not when its turn comes", async () => {
    const desk = await box();
    const hands = new DeskHands(desk.attach, { most: 2, turn: 3 });
    await expect(code(hands.do([press("a")], no))).resolves.toBe("unsafe");
    expect(desk.asked).toStrictEqual([]);
  });
});
