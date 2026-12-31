// How the box asks the programs of an agent's desktop what their windows have
// (docs/adr/0021): the bus's own messages, one end of it, and the screen's word on
// whose a window is. What answers may have been taken over by a file.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  BUS_LIMITS,
  callOf,
  heardIn,
  REFUSAL,
  sizeOf,
} from "../src/runner/desk/bus-wire.ts";
import type { Call } from "../src/runner/desk/bus-wire.ts";
import { Bus } from "../src/runner/desk/bus.ts";
import { Windows } from "../src/runner/desk/windows.ts";
import { busAnswer } from "./helpers/bus-answer.ts";

const isWindows = process.platform === "win32";
const CALL: Call = {
  interface: "org.example.Kit",
  member: "Get",
  path: "/one",
  to: ":1.2",
  words: [
    ["s", "ação"],
    ["i", -3],
    ["u", 7],
  ],
};

describe("a message of the bus", () => {
  it("is as long as it says, and carries what was asked", () => {
    const call = callOf(CALL, 9);
    expect(sizeOf(call)).toBe(call.length);
    expect(sizeOf(call.subarray(0, 15))).toBeUndefined();
    expect(heardIn(call).body()).toStrictEqual(["ação", -3, 7]);
  });

  it("is read whatever its answer is made of", () => {
    const body = [
      [[":1.4", "/a"]],
      ["i", -1],
      [[2, [[":1.4", "/b"]]]],
      ["(ii)", [3, 4]],
      1,
    ];
    const types = "a(so)va(ua(so))vb";
    const answer = busAnswer(5, types, body);
    expect(sizeOf(answer)).toBe(answer.length);
    const { body: read, reply } = heardIn(answer);
    expect(reply).toBe(5);
    expect(read()).toStrictEqual([
      [[":1.4", "/a"]],
      -1,
      [[2, [[":1.4", "/b"]]]],
      [3, 4],
      1,
    ]);
  });

  it("is refused before it is there when it is too long, or isn't one", () => {
    const long = callOf(CALL, 1);
    long.writeUInt32LE(BUS_LIMITS.message, 4);
    expect(() => sizeOf(long)).toThrow("Not a message");
    const other = callOf(CALL, 1);
    other.write("B");
    expect(() => sizeOf(other)).toThrow("Not a message");
  });

  it.each([
    // Each says more than there is.
    ["a text", "s", ["abc"], 0],
    ["a list", "ai", [[1, 2]], 0],
  ])("is refused when %s goes past its end", (_name, types, body, at) => {
    const answer = busAnswer(1, types, body);
    const inside = answer.length - answer.readUInt32LE(4);
    answer.writeUInt32LE(4000, inside + at);
    expect(() => heardIn(answer).body()).toThrow("Not a message");
  });

  it("is refused when it has too much in it, or too deep", () => {
    const many = Array.from({ length: BUS_LIMITS.things }, () => "");
    expect(() => heardIn(busAnswer(1, "ag", [many])).body()).toThrow(
      "Not a message"
    );
    const deep = `${"a".repeat(BUS_LIMITS.depth + 2)}i`;
    expect(() => heardIn(busAnswer(1, deep, [[]])).body()).toThrow(
      "Not a message"
    );
    // One inside the other, with nothing of it in what it says it is.
    let boxed: unknown = ["i", 1];
    for (let n = 0; n < BUS_LIMITS.depth + 1; n += 1) {
      boxed = ["v", boxed];
    }
    expect(() => heardIn(busAnswer(1, "v", [boxed])).body()).toThrow(
      "Not a message"
    );
  });
});

const ROOT = 0x50;
const FRAME = 0x60;
const CLIENT = 0x61;
const MENU = 0x70;
const PIDS = new Map([
  [CLIENT, 41],
  [FRAME, 7],
  [MENU, 41],
]);
const NOTHING = Buffer.alloc(0);
// An answer of the screen, with these numbers of so many bytes each from there on.
const answered = (
  at: number,
  bytes: 1 | 2 | 4,
  words: readonly number[],
  { is = 0, more = NOTHING }: { is?: number; more?: Buffer } = {}
): Buffer => {
  const out = Buffer.concat([Buffer.alloc(32), more]);
  out.writeUInt8(1);
  out.writeUInt8(is, 1);
  out.writeUInt32LE(more.length / 4, 4);
  for (const [nth, word] of words.entries()) {
    out.writeUIntLE(word, at + nth * bytes, bytes);
  }
  return out;
};
const four = (v: number): Buffer => {
  const said = Buffer.alloc(4);
  said.writeUInt32LE(v);
  return said;
};
// What each request in the screen's own language gets, by its number.
const screenAnswers = (over: number, extension: number) => {
  const inside = new Map([
    [FRAME, CLIENT],
    [ROOT, over],
  ]);
  const answers = new Map<number, (ask: Buffer) => Buffer>([
    [98, () => answered(8, 1, [extension, 140])],
    [40, (ask) => answered(8, 4, [inside.get(ask.readUInt32LE(8)) ?? 0])],
    [14, () => answered(12, 2, [10, 20, 300, 200])],
    // The pointer has the keys, and no window.
    [43, () => answered(8, 4, [1])],
    [16, (ask) => answered(8, 4, [ask.length])],
    [
      140,
      (ask) => {
        const pid = PIDS.get(ask.readUInt32LE(8));
        const more = Buffer.concat([Buffer.alloc(12), four(pid ?? 0)]);
        return answered(8, 4, [pid === undefined ? 0 : 1], { more });
      },
    ],
    // The list of windows, or the one in front, and a window's name.
    [
      20,
      (ask) =>
        ask.readUInt32LE(4) === ROOT
          ? answered(16, 4, [1], { is: 32, more: four(CLIENT) })
          : answered(16, 4, [4], { is: 8, more: Buffer.from("Nota") }),
    ],
  ]);
  return (ask: Buffer): Buffer =>
    answers.get(ask.readUInt8(0))?.(ask) ?? Buffer.alloc(32);
};

const asking = (member: string): Call => ({ ...CALL, member });

// Programs, not Windows ones, listen on these.
describe.skipIf(isWindows)("one that asks", () => {
  let folder = "";
  let server: Server | undefined;
  const ends: (() => void)[] = [];
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), "bus-"));
  });
  afterEach(() => {
    for (const end of ends.splice(0)) {
      end();
    }
    server?.close();
    rmSync(folder, { force: true, recursive: true });
  });

  const listens = async (
    hears: (said: Buffer, link: Socket) => void
  ): Promise<string> => {
    const at = path.join(folder, "s");
    server = createServer((link) => {
      ends.push(() => {
        link.destroy();
      });
      link.on("error", () => {
        // The other end went first.
      });
      link.on("data", (said) => {
        hears(Buffer.from(said), link);
      });
    });
    // oxlint-disable-next-line promise/avoid-new -- a server has events, not promises
    await new Promise<void>((resolve) => {
      server?.listen(at, resolve);
    });
    return at;
  };

  // Lets everyone in, and answers each call by what it asks for.
  const busAt = async (
    answers: (member: string, serial: number) => Buffer[]
  ): Promise<Bus> => {
    let had = Buffer.alloc(0);
    const at = await listens((said, link) => {
      had = Buffer.concat([had, said]);
      if (had[0] === 0) {
        const end = had.indexOf("BEGIN\r\n");
        had = had.subarray(end + 7);
        link.write("OK 1234\r\n");
      }
      for (let size = sizeOf(had); size !== undefined; size = sizeOf(had)) {
        const call = had.subarray(0, size);
        had = had.subarray(size);
        const serial = call.readUInt32LE(8);
        const member =
          /(?:Hello|One|Two|Gone)/u.exec(call.toString("latin1"))?.[0] ?? "";
        const answer =
          member === "Hello"
            ? [busAnswer(serial, "s", [":1.1"])]
            : answers(member, serial);
        link.write(Buffer.concat(answer));
        if (member === "Gone") {
          link.destroy();
        }
      }
    });
    const bus = await Bus.open(501, at);
    ends.push(() => {
      bus.end();
    });
    return bus;
  };

  it("hears the answer to each question, whatever the order", async () => {
    let first = 0;
    const bus = await busAt((member, serial) => {
      if (member === "One") {
        first = serial;
        return [];
      }
      return [busAnswer(serial, "i", [2]), busAnswer(first, "i", [1])];
    });
    await expect(
      Promise.all([bus.ask(asking("One")), bus.ask(asking("Two"))])
    ).resolves.toStrictEqual([[1], [2]]);
  });

  it("hears a refusal, and goes on", async () => {
    const bus = await busAt((member, serial) =>
      member === "One"
        ? [busAnswer(serial, "s", ["no"], REFUSAL)]
        : [busAnswer(serial, "i", [2])]
    );
    await expect(bus.ask(asking("One"))).rejects.toThrow("Refused");
    await expect(bus.ask(asking("Two"))).resolves.toStrictEqual([2]);
  });

  it("waits for nothing once the bus is gone", async () => {
    const bus = await busAt(() => []);
    const asked = [bus.ask(asking("One")), bus.ask(asking("Gone"))];
    await expect(Promise.allSettled(asked)).resolves.toMatchObject([
      { status: "rejected" },
      { status: "rejected" },
    ]);
    await expect(bus.ask(asking("One"))).rejects.toThrow("The bus is gone");
  });

  it("hears no more after an answer that is too long, and says so", async () => {
    const long = "x".repeat(BUS_LIMITS.message);
    const bus = await busAt((_member, serial) => [
      busAnswer(serial, "s", [long]),
    ]);
    expect(bus.isOpen).toBeTruthy();
    await expect(bus.ask(asking("One"))).rejects.toThrow("The bus is gone");
    expect(bus.isOpen).toBeFalsy();
  });

  // A screen with a framed window and a menu, one of them under every point.
  const screenAt = async (over: number, extension = 1): Promise<Windows> => {
    const answer = screenAnswers(over, extension);
    let isIn = false;
    const at = await listens((said, link) => {
      if (isIn) {
        // An event first, which is no answer.
        link.write(Buffer.concat([Buffer.alloc(32, 28), answer(said)]));
        return;
      }
      isIn = true;
      const head = Buffer.from([1, 0, 11, 0, 0, 0, 10, 0]);
      const rest = Buffer.alloc(40);
      rest.writeUInt32LE(ROOT, 32);
      link.write(Buffer.concat([head, rest]));
    });
    const windows = await Windows.open(at);
    ends.push(() => {
      windows.end();
    });
    return windows;
  };

  it("is told by the screen whose the window under a point is", async () => {
    const at = { height: 200, width: 300, x: 10, y: 20 };
    const framed = await screenAt(FRAME);
    await expect(framed.under(50, 50)).resolves.toStrictEqual({
      at,
      isLoose: false,
      pid: 41,
    });
    framed.end();
    server?.close();
    rmSync(path.join(folder, "s"), { force: true });
    const loose = await screenAt(MENU);
    await expect(loose.under(50, 50)).resolves.toStrictEqual({
      at,
      isLoose: true,
      pid: 41,
    });
  });

  it("is told nothing of what is only the background", async () => {
    const windows = await screenAt(0);
    await expect(windows.under(50, 50)).resolves.toBeUndefined();
  });

  it("is told which are open, and which is in front while a list has the keys", async () => {
    const windows = await screenAt(0);
    await expect(windows.all()).resolves.toStrictEqual([
      { id: CLIENT, pid: 41, title: "Nota" },
    ]);
    await expect(windows.front()).resolves.toBe(41);
  });

  it("does without a screen that doesn't say whose a window is", async () => {
    await expect(screenAt(FRAME, 0)).rejects.toThrow("doesn't say whose");
  });
});
