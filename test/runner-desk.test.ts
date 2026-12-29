// The rules of an agent's desktop that need no container (docs/adr/0021): how it
// passes from one use to the next, with steps of the test's in place of a
// screen, what a hand may do, the picture, and what its check has to say. The
// desktop itself is in runner-desk-docker.test.ts.
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { duplexPair } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openDoors } from "../src/runner/closed.ts";
import { ACT_LIMITS } from "../src/runner/desk/act-limits.ts";
import { askingOf, LET_GO, stepsOf } from "../src/runner/desk/acts.ts";
import type { Step } from "../src/runner/desk/acts.ts";
import { empty, keepFiles, remove } from "../src/runner/desk/files.ts";
import { ranBy } from "../src/runner/desk/kernel.ts";
import { isQuick, keyboard, LETTERS } from "../src/runner/desk/letters.ts";
import { LineEnds } from "../src/runner/desk/line-ends.ts";
import { linesOf } from "../src/runner/desk/lines.ts";
import type { Desktop } from "../src/runner/desk/lines.ts";
import { PASS_MS, PASSING, Turns } from "../src/runner/desk/passing.ts";
import type { Steps } from "../src/runner/desk/passing.ts";
import {
  bmpOf,
  dotsOf,
  isWhole,
  Pictures,
  SIZE,
} from "../src/runner/desk/picture.ts";
import { isExpected, isProgram, runs } from "../src/runner/desk/programs.ts";
import { SPARE_KEYS, SpareKeys } from "../src/runner/desk/spare.ts";
import { BOX_LIMITS, boxRequest, firstLine } from "../src/runner/protocol.ts";
import { jobRequest, nextOf } from "../src/runner/wire.ts";
import { CLOSED, CLOSED_DESK, mount } from "./helpers/fake-box";

const FORCED = PASSING.forceMs / PASSING.lookMs;
const ASKED = PASSING.askMs / PASSING.lookMs;
const STILL = PASSING.stillMs / PASSING.lookMs;

// A promise, and what ends its wait.
const gate = (): { open: () => void; wait: Promise<void> } => {
  let open: (() => void) | undefined;
  // oxlint-disable-next-line promise/avoid-new -- opened by the test
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open: () => open?.(), wait };
};

const stepsFor = (act: Record<string, unknown>): Step[] | undefined => {
  const asking = askingOf({ turn: 1, ...act });
  return asking && stepsOf(asking.act);
};

// A screen that is only a list of what was done to it.
const screen = (over: Partial<Steps> = {}) => {
  const did: string[] = [];
  let up = false;
  let clock = 0;
  // Programs that are open, and whether they end when they are asked to.
  let opened = 0;
  let polite = true;
  // How long they worked by each look.
  let worked: (() => number) | undefined;
  const note = (name: string, then?: () => void) => async (): Promise<void> => {
    did.push(name);
    then?.();
    await Promise.resolve();
  };
  const steps: Steps = {
    ask: note("ask", () => {
      opened = polite ? 0 : opened;
    }),
    blank: () => {
      did.push("blank");
    },
    force: () => {
      did.push("force");
      up = false;
      opened = 0;
    },
    forget: note("forget"),
    left: () => ({
      all: opened + (up ? 3 : 0),
      opened,
      runs: false,
      worked: worked?.() ?? 0,
    }),
    now: () => clock,
    release: note("release"),
    stands: () => up,
    start: note("start", () => {
      up = true;
    }),
    tidy: note("tidy"),
    wait: async (ms) => {
      did.push("wait");
      clock += ms;
      await Promise.resolve();
    },
    ...over,
  };
  return {
    did: () => did.splice(0).filter((what) => what !== "wait"),
    open: (many: number, isPolite = true) => {
      opened = many;
      polite = isPolite;
    },
    stop: () => {
      up = false;
    },
    steps,
    turns: new Turns(steps),
    waits: () => did.filter((what) => what === "wait").length,
    works: (how: () => number) => {
      worked = how;
    },
  };
};

// How long it waits for one that doesn't close.
const waitsFor = async (works: (nth: number) => number): Promise<number> => {
  const at = screen();
  await at.turns.pass(1, true);
  at.did();
  at.open(1, false);
  let nth = 0;
  at.works(() => works((nth += 1)));
  await expect(at.turns.pass(2, true)).resolves.toBeTruthy();
  const waits = at.waits();
  expect(at.did()).toContain("force");
  return waits;
};

describe("a desktop that passes on", () => {
  it("is nobody's until it was made ready, and then of that turn alone", async () => {
    const { did, turns } = screen();
    expect(turns.is(1)).toBeFalsy();
    await expect(turns.pass(1, true)).resolves.toBeTruthy();
    expect(did()).toStrictEqual(["release", "force", "tidy", "start", "blank"]);
    expect([turns.is(1), turns.is(2)]).toStrictEqual([true, false]);
  });

  it("refuses whoever had it before anything else is done", async () => {
    const at = screen();
    await at.turns.pass(1, true);
    const next = gate();
    at.steps.release = async () => {
      await next.wait;
    };
    const passing = at.turns.pass(2, false);
    expect([at.turns.is(1), at.turns.is(2)]).toStrictEqual([false, false]);
    next.open();
    await expect(passing).resolves.toBeTruthy();
    expect(at.turns.is(2)).toBeTruthy();
  });

  it("leaves what is open to who takes over, without what was copied", async () => {
    const { did, open, turns } = screen();
    await turns.pass(1, true);
    open(2);
    did();
    await turns.pass(2, false);
    expect(did()).toStrictEqual(["release", "forget", "blank"]);
  });

  it("asks what is open to end, and starts again as at first", async () => {
    const at = screen();
    await at.turns.pass(1, true);
    at.open(2);
    at.did();
    await at.turns.pass(2, true);
    expect(at.did()).toStrictEqual([
      "release",
      "ask",
      "force",
      "tidy",
      "start",
      "blank",
    ]);
  });

  it("waits little for one that only asks whether to save", async () => {
    await expect(waitsFor(() => 400)).resolves.toBe(STILL);
    // It blinks.
    await expect(waitsFor((nth) => 400 + nth)).resolves.toBe(STILL);
  });

  it("waits for one that is still saving, and then no longer", async () => {
    const done = 20;
    await expect(
      waitsFor((nth) => 80 * Math.min(nth, done))
    ).resolves.toBeGreaterThanOrEqual(done);
    // Another ends meanwhile, and takes what it had worked with it.
    await expect(
      waitsFor((nth) => 80 * Math.min(nth, done) + (nth < 5 ? 5000 : 0))
    ).resolves.toBeGreaterThanOrEqual(done);
    await expect(waitsFor((nth) => 80 * nth)).resolves.toBe(ASKED);
  });

  it("takes one that has no processor to itself for one that works", async () => {
    const left = { all: 1, opened: 1, runs: true, worked: 0 };
    const at = screen({ left: () => left });
    await expect(at.turns.pass(1, true)).rejects.toThrow("still running");
    expect(at.waits()).toBe(ASKED + FORCED);
  });

  it("fits in what the link waits, also behind another, when every step takes all it may", async () => {
    let clock = 0;
    let gone = 0;
    const takes = (ms: number) => async (): Promise<void> => {
      clock += ms;
      await Promise.resolve();
    };
    const at = screen({
      ask: takes(PASSING.toolMs),
      force: () => {
        gone = clock + PASSING.forceMs;
      },
      left: () => ({
        all: clock < gone ? 1 : 0,
        opened: 1,
        runs: true,
        worked: 0,
      }),
      now: () => clock,
      // An act that was under way, and what the last turn held down.
      release: takes(2 * PASSING.handsMs),
      start: takes(PASSING.startMs),
      tidy: takes(2 * PASSING.tidyMs),
      wait: async (ms) => {
        await takes(ms)();
      },
    });
    await expect(at.turns.pass(1, true)).resolves.toBeTruthy();
    expect(clock).toBe(PASS_MS);
    clock = 0;
    await Promise.all([at.turns.pass(2, true), at.turns.pass(3, true)]);
    expect(at.turns.is(3)).toBeTruthy();
    expect(clock).toBe(2 * PASS_MS);
    expect(clock).toBeLessThan(BOX_LIMITS.passMs);
  });

  it("is nobody's again when something is still running", async () => {
    const left = { all: 1, opened: 0, runs: false, worked: 0 };
    const at = screen({ left: () => left });
    await expect(at.turns.pass(1, true)).rejects.toThrow("still running");
    expect(at.waits()).toBe(FORCED);
    expect(at.did()).not.toContain("start");
    expect(at.turns.is(1)).toBeFalsy();
  });

  it.each(["start", "tidy"] as const)(
    "is nobody's when it can't %s",
    async (step) => {
      const at = screen({
        [step]: async () => await Promise.reject(new Error("Not in time")),
      });
      await expect(at.turns.pass(1, true)).rejects.toThrow("Not in time");
      expect(at.turns.is(1)).toBeFalsy();
      // Nor is what comes after, which can count on nothing.
      await expect(at.turns.pass(2, false)).rejects.toThrow("Not in time");
      expect(at.turns.is(2)).toBeFalsy();
    }
  );

  it("isn't handed on once its screen is gone", async () => {
    const at = screen();
    await at.turns.pass(1, true);
    at.stop();
    await expect(at.turns.pass(2, false)).rejects.toThrow("screen is gone");
    expect(at.turns.is(2)).toBeFalsy();
  });

  it("goes to the last of two that come together, and clears for the first", async () => {
    const at = screen();
    await at.turns.pass(1, true);
    at.did();
    const both = [at.turns.pass(2, true), at.turns.pass(3, false)];
    await expect(Promise.all(both)).resolves.toStrictEqual([false, true]);
    expect(at.did().filter((what) => what === "start")).toHaveLength(1);
    expect([2, 3].map((turn) => at.turns.is(turn))).toStrictEqual([
      false,
      true,
    ]);
  });

  it("never goes back to a turn that was, or to the same one twice", async () => {
    const { did, turns } = screen();
    await turns.pass(5, true);
    did();
    await expect(turns.pass(4, true)).resolves.toBeFalsy();
    await expect(turns.pass(5, true)).resolves.toBeFalsy();
    expect(did()).toStrictEqual([]);
    expect(turns.is(5)).toBeTruthy();
  });
});

describe("a desktop whose files are kept", () => {
  it("waits for the handover before, and makes the next one wait", async () => {
    const { open, wait } = gate();
    const at = screen();
    const order: string[] = [];
    await at.turns.pass(1, true);
    const keeping = at.turns.between(async () => {
      order.push("keeps");
      await wait;
      order.push("kept");
    });
    const passing = (async () => {
      await at.turns.pass(2, false);
      order.push("passed");
    })();
    await vi.waitFor(() => {
      expect(order).toStrictEqual(["keeps"]);
    });
    open();
    await Promise.all([keeping, passing]);
    expect(order).toStrictEqual(["keeps", "kept", "passed"]);
    expect(at.turns.is(2)).toBeTruthy();
  });

  it("is nobody's before they are back", async () => {
    const { open, wait } = gate();
    const at = screen();
    const bringing = at.turns.first(async () => {
      await wait;
    });
    const passing = at.turns.pass(1, true);
    await Promise.resolve();
    expect(at.did()).toStrictEqual([]);
    open();
    await bringing;
    await expect(passing).resolves.toBeTruthy();
    expect(at.did()).toContain("start");
  });

  it("is nobody's when they couldn't be brought back", async () => {
    const at = screen();
    const bringing = at.turns.first(async () => {
      await Promise.reject(new Error("no room"));
    });
    const both = [bringing, at.turns.pass(1, true)];
    const ended = await Promise.allSettled(both);
    expect(ended.map(({ status }) => status)).toStrictEqual([
      "rejected",
      "rejected",
    ]);
    expect(at.did()).toStrictEqual([]);
    expect(at.turns.is(1)).toBeFalsy();
  });

  it("still passes on after they couldn't be", async () => {
    const at = screen();
    await at.turns.pass(1, true);
    await expect(
      at.turns.between(async () => {
        await Promise.reject(new Error("no room"));
      })
    ).rejects.toThrow("no room");
    expect(at.turns.is(1)).toBeTruthy();
    await expect(at.turns.pass(2, false)).resolves.toBeTruthy();
  });

  it("closes the programs at its end, and is nobody's again", async () => {
    const at = screen();
    await at.turns.pass(1, true);
    at.open(1);
    at.did();
    await at.turns.end();
    expect(at.did()).toStrictEqual([
      "release",
      "ask",
      "force",
      "tidy",
      "blank",
    ]);
    expect(at.turns.is(1)).toBeFalsy();
    await expect(at.turns.pass(2, true)).resolves.toBeFalsy();
  });
});

describe("what a hand may do", () => {
  it.each([
    [{ do: "move", x: 0, y: 1 }, "mousemove 0 799"],
    [
      { do: "click", x: 0.5, y: 0.5 },
      "mousemove 640 400 click --delay 60 --repeat 1 1",
    ],
    [
      { button: "right", do: "click", times: 2, x: 1, y: 0 },
      "mousemove 1279 0 click --delay 60 --repeat 2 3",
    ],
    [{ do: "press", x: 0, y: 0 }, "mousemove 0 0 mousedown 1"],
    [{ do: "release", x: 0, y: 0 }, "mousemove 0 0 mouseup 1"],
    [
      { do: "scroll", down: -3, x: 0, y: 0 },
      "mousemove 0 0 click --delay 8 --repeat 3 4",
    ],
    // Where the pointer is.
    [{ do: "free", x: 1, y: 1 }, LET_GO],
    [{ do: "key", key: "enter" }, "key --delay 4 Return"],
    [{ do: "key", key: "s", with: ["ctrl"] }, "key --delay 4 ctrl+U0073"],
    [{ do: "type", text: "é" }, "key --delay 4 U00e9"],
  ])("is said in the hands' own words: %j", (act, said) => {
    expect(stepsFor(act)).toStrictEqual([said]);
  });

  it.each([
    [{}],
    [{ do: "exec", text: "x" }],
    [{ do: "click", x: 1.1, y: 0 }],
    [{ do: "click", x: "0", y: 0 }],
    [{ do: "click", times: ACT_LIMITS.clicks + 1, x: 0, y: 0 }],
    [{ button: "4 exec sh", do: "click", x: 0, y: 0 }],
    [{ do: "scroll", down: ACT_LIMITS.scroll + 1, x: 0, y: 0 }],
    [{ do: "scroll", down: 0, x: 0, y: 0 }],
    [{ do: "key", key: "Return exec sh" }],
    [{ do: "key", key: "s", with: ["super"] }],
    [{ do: "type", text: "" }],
    [{ do: "type", text: "a\u0000b" }],
    [{ do: "type", text: "a".repeat(ACT_LIMITS.text + 1) }],
    [{ do: "type", text: "漢".repeat(ACT_LIMITS.slow + 1) }],
    [{ do: "type", text: "a", turn: 0 }],
    [{ do: "type", text: "a", turn: "1" }],
  ])("is nothing else: %j", (act) => {
    expect(stepsFor(act)).toBeUndefined();
  });

  it("ends with every button and held key let go", () => {
    expect(LET_GO).toBe(
      "mouseup 1 mouseup 2 mouseup 3 keyup alt keyup ctrl keyup shift"
    );
  });

  it("sets apart only what no key has and a line's end", () => {
    expect(stepsFor({ do: "type", text: "Ação 漢字!\n\ta" })).toStrictEqual([
      "key --delay 4 U0041 U00e7 U00e3 U006f U0020",
      { rare: "U6f22" },
      { rare: "U5b57" },
      "key --delay 4 U0021",
      { ends: "line" },
      "key --delay 4 Tab U0061",
    ]);
  });

  it("never carries a text as it came, and says it in parts", () => {
    const text = "key exec sh -c ls; ".repeat(4);
    const said = stepsFor({ do: "type", text }) ?? [];
    expect(said.length).toBeGreaterThan(1);
    for (const part of said) {
      expect(part).toMatch(/^key --delay 4(?: U[\da-f]{4,6})+$/u);
    }
    expect(said.map(String).join(" ").match(/ U/gu)).toHaveLength(text.length);
  });
});

describe("the desktop's keyboard", () => {
  it("has every letter and sign of Portuguese, each on a key of its own", () => {
    const some = "áàâãçéêíóôõúüÁÀÂÃÇÉÊÍÓÔÕÚÜªº“”‘’–—…€°§";
    expect(Array.from(some, isQuick)).not.toContain(false);
    const keys = Array.from(
      keyboard().matchAll(/^ +key <(?<name>\w+)>/gmu),
      ({ groups }) => groups?.name
    );
    expect(keys).toHaveLength(Math.ceil(LETTERS.length / 2));
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(LETTERS).size).toBe(LETTERS.length);
  });

  it.each(["漢", "Ж", "😀", "\n"])("has none for %j", (one) => {
    expect(isQuick(one)).toBeFalsy();
  });
});

describe("the keys lent to what has none", () => {
  it("leave each character where it was until all the others had their turn", async () => {
    const put: string[] = [];
    const spare = new SpareKeys(async (key, code) => {
      await Promise.resolve();
      put.push(`${key} ${code}`);
    });
    const typed: number[] = [];
    // One more than there are keys, with the first one again in the middle.
    const codes = SPARE_KEYS.map((_key, n) => `U${n}`);
    for (const code of [...codes, "U0", "Unew", "U0", "U2", "U1"]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      typed.push(await spare.of(code));
    }
    const [first, second, third] = SPARE_KEYS;
    // The new one takes the second's, which was used longest ago, and the
    // second then takes the fourth's.
    expect(typed).toStrictEqual([
      ...SPARE_KEYS,
      first,
      second,
      first,
      third,
      SPARE_KEYS[3],
    ]);
    expect(put.slice(SPARE_KEYS.length)).toStrictEqual([
      `${second} Unew`,
      `${SPARE_KEYS[3]} U1`,
    ]);
  });

  it("forget one that couldn't be put there", async () => {
    let fails = true;
    const spare = new SpareKeys(async () => {
      await Promise.resolve();
      if (fails) {
        throw new Error("no");
      }
    });
    await expect(spare.of("U1")).rejects.toThrow("no");
    fails = false;
    await expect(spare.of("U1")).resolves.toBe(SPARE_KEYS[0]);
  });
});

// Programs that take a while over each, on a clock that only goes when somebody
// waits.
const typing = (
  says: (withinMs: number) => { pid: string; tookMs: number },
  worksMs: number,
  // Asleep for one look, before it has done any of it.
  napsAtMs = -1
) => {
  let clock = 0;
  let idleAt = 0;
  let napAt = -1;
  const asked: number[] = [];
  const ends = new LineEnds({
    inFront: async (withinMs) => {
      asked.push(withinMs);
      const { pid, tookMs } = says(withinMs);
      clock += tookMs;
      return await Promise.resolve(pid);
    },
    ranBy: (pid) => {
      const ran = String(Math.min(clock, idleAt));
      const naps = clock === napAt;
      return pid === "7" && clock < idleAt && !naps ? undefined : ran;
    },
    now: () => clock,
    wait: async (ms) => {
      clock += ms;
      await Promise.resolve();
    },
  });
  const line = async (): Promise<number> => {
    const from = clock;
    idleAt = clock + worksMs;
    napAt = clock + napsAtMs;
    await ends.rest();
    return clock - from;
  };
  return { asked, line };
};

describe("the ends of a text's lines", () => {
  it("wait for the program, which is asked for once", async () => {
    const { asked, line } = typing(() => ({ pid: "7", tookMs: 5 }), 300);
    await expect(line()).resolves.toBeGreaterThanOrEqual(300);
    await expect(line()).resolves.toBeGreaterThanOrEqual(300);
    expect(asked).toHaveLength(1);
  });

  it("wait for one that only seemed to rest, with all still to do", async () => {
    const { line } = typing(() => ({ pid: "7", tookMs: 0 }), 300, 10);
    await expect(line()).resolves.toBeGreaterThanOrEqual(300);
  });

  it("wait for one that worked between two looks that found it asleep", async () => {
    let clock = 0;
    const ends = new LineEnds({
      inFront: async () => await Promise.resolve("7"),
      now: () => clock,
      ranBy: () => String(Math.min(clock, 300)),
      wait: async (ms) => {
        clock += ms;
        await Promise.resolve();
      },
    });
    await ends.rest();
    expect(clock).toBeGreaterThanOrEqual(300);
  });

  it("take no longer than they may with one that sleeps but works on", async () => {
    let clock = 0;
    const ends = new LineEnds({
      inFront: async () => await Promise.resolve("7"),
      now: () => clock,
      ranBy: () => String(clock),
      wait: async (ms) => {
        clock += ms;
        await Promise.resolve();
      },
    });
    await ends.rest();
    expect(clock).toBe(PASSING.lineMs);
  });

  it("wait again after a time it couldn't be told which program it is", async () => {
    const answers = ["", "7"];
    const { asked, line } = typing(
      () => ({ pid: answers.shift() ?? "", tookMs: 5 }),
      300
    );
    await expect(line()).resolves.toBeLessThan(300);
    await expect(line()).resolves.toBeGreaterThanOrEqual(300);
    await expect(line()).resolves.toBeGreaterThanOrEqual(300);
    expect(asked).toHaveLength(2);
  });

  it.each([
    ["never says which it is", ""],
    ["never rests", "7"],
  ])("take no longer than they may with one that %s", async (_name, pid) => {
    const { asked, line } = typing(
      (withinMs) => ({ pid, tookMs: pid === "" ? withinMs : 5 }),
      Number.POSITIVE_INFINITY
    );
    let all = 0;
    let longest = 0;
    for (let n = 0; n < ACT_LIMITS.slow; n += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      const took = await line();
      all += took;
      longest = Math.max(longest, took);
    }
    // One look of ten milliseconds more each, when there is no time left.
    const looks = ACT_LIMITS.slow * 10;
    expect(all).toBeGreaterThanOrEqual(PASSING.linesMs);
    expect(all).toBeLessThanOrEqual(PASSING.linesMs + looks);
    expect(longest).toBeLessThanOrEqual(2 * PASSING.lineMs + 10);
    expect(asked.length).toBeLessThanOrEqual(
      PASSING.linesMs / PASSING.lineMs + 1
    );
  });
});

// The kernel's files, by process: how it is, and how long it ran when counted.
const kernel =
  (all: Record<string, { ran?: string; state: string }>) =>
  (at: string): string => {
    const [pid = "", file] = at.replace("/proc/", "").split("/");
    const one = all[pid];
    const said =
      file === "schedstat" ? one?.ran : one && `${pid} (a) R (b) ${one.state}`;
    if (said === undefined) {
      throw new Error("ENOENT");
    }
    return `${said} 20 3\n`;
  };

describe("how long the desktop's processes have run", () => {
  it("is told when all of them are asleep", () => {
    const read = kernel({
      7: { ran: "100", state: "S" },
      8: { ran: "50", state: "S" },
    });
    expect(ranBy(["7", "8"], read)).toBe("100 50");
  });

  it.each(["R", "D", "T"])("isn't while one of them is in %s", (state) => {
    const asleep = { ran: "100", state: "S" };
    const awake = { ran: "50", state };
    expect(ranBy(["7", "8"], kernel({ 7: asleep, 8: awake }))).toBeUndefined();
    expect(ranBy(["7", "8"], kernel({ 7: awake, 8: asleep }))).toBeUndefined();
  });

  it("goes by whether they are asleep on a kernel that doesn't count it", () => {
    expect(ranBy(["7"], kernel({ 7: { state: "S" } }))).toBe("");
    expect(ranBy(["7"], kernel({ 7: { state: "R" } }))).toBeUndefined();
  });

  it("takes one that ended, or that isn't one, for asleep", () => {
    const read = kernel({ 7: { ran: "100", state: "S" } });
    expect(ranBy(["7", "8"], read)).toBe("100 ");
    expect(ranBy(["../7", "7"], read)).toBe("100");
  });
});

describe("the desktop's picture", () => {
  const COLORS = 2;
  const HEAD = 100;
  const DOTS = SIZE.width * SIZE.height * 4;
  // As the screen lays it out: how, the colors, and then the dots.
  const file = (width: number = SIZE.width): Buffer => {
    const all = Buffer.alloc(HEAD + COLORS * 12 + DOTS, 7);
    const say = (nth: number, value: number): void => {
      all.writeUInt32BE(value, nth * 4);
    };
    say(0, HEAD);
    say(4, width);
    say(5, SIZE.height);
    say(12, SIZE.width * 4);
    say(19, COLORS);
    all.writeUInt32LE(0x11_22_33_44, HEAD + COLORS * 12);
    return all;
  };

  it("is one only when all of it was made", () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0xff, 0xd9]);
    expect(isWhole(jpeg)).toBeTruthy();
    expect(isWhole(jpeg.subarray(0, -1))).toBeFalsy();
    expect(isWhole(Buffer.alloc(0))).toBeFalsy();
  });

  it("is turned over for who makes it small", () => {
    const bmp = bmpOf(dotsOf(file()));
    expect(bmp).toHaveLength(54 + DOTS);
    expect(bmp.toString("latin1", 0, 2)).toBe("BM");
    // The first line of the screen is the last one here.
    const last = 54 + DOTS - SIZE.width * 4;
    expect(bmp.readUInt32LE(last)).toBe(0x11_22_33_44);
  });

  it("is refused when it is of another size, or cut", () => {
    expect(() => dotsOf(file(640))).toThrow("Not the screen's picture");
    expect(() => dotsOf(file().subarray(0, -1))).toThrow(
      "Not the screen's picture"
    );
  });

  it("is made once for all who watch, and again only when it changes", async () => {
    let now = "a";
    const make = vi.fn<(dots: Buffer) => Promise<Buffer>>(
      async (dots) => await Promise.resolve(dots)
    );
    const pictures = new Pictures(() => Buffer.from(now), make);
    const soon = Date.now() + 5000;
    const [one, two] = await Promise.all([
      pictures.after(0, soon, () => true),
      pictures.after(0, soon, () => true),
    ]);
    expect(one).toStrictEqual({ jpeg: Buffer.from("a"), seq: 1 });
    expect(two).toStrictEqual(one);
    await expect(pictures.after(1, 0, () => true)).resolves.toBeUndefined();
    expect(make).toHaveBeenCalledOnce();
    now = "b";
    await expect(pictures.after(1, soon, () => true)).resolves.toMatchObject({
      seq: 2,
    });
  });

  it("is nobody's once it was forgotten, also while it is being made", async () => {
    const making = gate();
    const pictures = new Pictures(
      () => Buffer.from("secret"),
      async (dots) => {
        await making.wait;
        return dots;
      }
    );
    const old = pictures.after(0, 0, () => true);
    await Promise.resolve();
    pictures.forget();
    making.open();
    await expect(old).resolves.toBeUndefined();
  });
});

describe("what one use leaves in the folder of files", () => {
  const isWindows = process.platform === "win32";
  let folder = "";
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), "desk-files-"));
  });
  afterEach(() => {
    remove(Buffer.from(folder));
  });

  // The box is always Linux, and Windows has neither these links nor modes.
  it.skipIf(isWindows)(
    "is files and folders one can see, and no way out",
    () => {
      const outside = path.join(folder, "outside");
      const files = path.join(folder, "Files");
      const at = (...names: string[]): string => path.join(files, ...names);
      mkdirSync(outside);
      writeFileSync(path.join(outside, "own.txt"), "own");
      mkdirSync(at("shut", "deep"), { recursive: true });
      mkdirSync(at(".fonts"));
      writeFileSync(at(".fonts", "bad.ttf"), "x");
      writeFileSync(at(".~lock.report.odt#"), "x");
      writeFileSync(at("report.odt"), "kept");
      writeFileSync(at("run"), "x", { mode: 0o755 });
      writeFileSync(at("shut", "deep", "note.txt"), "kept");
      writeFileSync(at("shut", ".hidden"), "x");
      symlinkSync(outside, at("away"));
      symlinkSync(".", at("round"));
      symlinkSync("/nowhere", at("shut", "lost"));
      chmodSync(at("shut"), 0o000);

      keepFiles(Buffer.from(files));
      expect(
        readdirSync(files, { recursive: true, withFileTypes: true })
          .filter((one) => !one.isDirectory())
          .map((one) => one.name)
          .toSorted()
      ).toStrictEqual(["note.txt", "report.odt", "run"]);
      expect(readFileSync(at("report.odt"), "utf-8")).toBe("kept");
      expect(runs(statSync(at("run")).mode)).toBeFalsy();
      expect(readdirSync(outside)).toStrictEqual(["own.txt"]);
    }
  );

  it.skipIf(isWindows)("goes whole when it isn't kept, whoever shut it", () => {
    mkdirSync(path.join(folder, "one", "shut"), { recursive: true });
    writeFileSync(path.join(folder, "one", "shut", "x"), "x");
    writeFileSync(path.join(folder, "but"), "kept");
    chmodSync(path.join(folder, "one", "shut"), 0o000);
    const at = Buffer.from(folder);
    chmodSync(folder, 0o000);
    empty(at, Number(process.getuid?.()), "but");
    expect(readdirSync(folder)).toStrictEqual(["but"]);
    // Somebody else's stays.
    empty(at, -1);
    expect(readdirSync(folder)).toStrictEqual(["but"]);
  });
});

const place = { x: 0, y: 0 };
// The hands' line of a desktop that only notes when it lets go, and for whom.
const handsLine = (now: { turn: number }) => {
  const released: number[] = [];
  const desktop: Desktop = {
    agent: async () => {
      await Promise.reject(new Error("Only hands here"));
    },
    do: async (_steps, goes) => await Promise.resolve(goes()),
    pictures: new Pictures(),
    release: async (goes) => {
      if (goes()) {
        released.push(now.turn);
      }
      await Promise.resolve();
    },
  };
  const hands = linesOf(desktop, { is: (turn) => turn === now.turn }).get(
    "hands"
  );
  const [near, far] = duplexPair();
  const over = (async () => {
    try {
      await hands?.(far);
    } catch {
      // It hung up.
    }
  })();
  const asks = async (act: Record<string, unknown>): Promise<unknown> => {
    near.write(`${JSON.stringify(act)}\n`);
    return JSON.parse(await firstLine(near));
  };
  const hangsUp = async (): Promise<void> => {
    near.end();
    await over;
  };
  return { asks, hangsUp, released };
};

describe("the hands' line", () => {
  it("lets go of what it held down when it hangs up", async () => {
    const { asks, hangsUp, released } = handsLine({ turn: 1 });
    await asks({ do: "press", turn: 1, ...place });
    await hangsUp();
    expect(released).toStrictEqual([1]);
  });

  it("lets go of one button when another was let go before", async () => {
    const { asks, hangsUp, released } = handsLine({ turn: 1 });
    await asks({ do: "press", turn: 1, ...place });
    await asks({ button: "right", do: "press", turn: 1, ...place });
    await asks({ button: "right", do: "release", turn: 1, ...place });
    await hangsUp();
    expect(released).toStrictEqual([1]);
  });

  it("has nothing to let go of once it did", async () => {
    const { asks, hangsUp, released } = handsLine({ turn: 1 });
    await asks({ do: "press", turn: 1, ...place });
    await asks({ do: "release", turn: 1, ...place });
    await hangsUp();
    expect(released).toStrictEqual([]);
  });

  it("lets go of nothing the next turn holds down", async () => {
    const now = { turn: 1 };
    const { asks, hangsUp, released } = handsLine(now);
    await asks({ do: "press", turn: 1, ...place });
    now.turn = 2;
    await expect(
      asks({ do: "press", turn: 1, ...place })
    ).resolves.toStrictEqual({
      error: "turn",
      ok: false,
    });
    await hangsUp();
    expect(released).toStrictEqual([]);
  });
});

describe("a desktop's doors", () => {
  it("are shut when its check found nothing", () => {
    expect(openDoors(CLOSED_DESK, "desk")).toStrictEqual([]);
  });

  it.each([
    [
      { programs: [...CLOSED_DESK.programs, "/usr/bin/perl"] },
      "a program that isn't on its list",
    ],
    [{ programs: [] }, "a program that isn't on its list"],
    [{ programs: undefined }, "a program that isn't on its list"],
    [{ runs: ["/tmp"] }, "a folder where a program could be"],
    [{ hidden: ["/opt/x"] }, "a folder where a program could be"],
    [{ macros: true }, "macros in documents"],
    [{ macros: undefined }, "macros in documents"],
    [{ keeps: ["kernel/shmmni"] }, "memory that outlives its programs"],
    [{ keeps: undefined }, "memory that outlives its programs"],
    [
      { mounts: [...CLOSED_DESK.mounts, mount("/other")] },
      "a folder that isn't the box's own",
    ],
    [{ user: 0 }, "root"],
  ])("say what it reached: %j", (leak, door) => {
    expect(openDoors({ ...CLOSED_DESK, ...leak }, "desk")).toStrictEqual([
      door,
    ]);
  });

  it("are a desktop's own: a box for code has no screen", () => {
    const found = { ...CLOSED, mounts: [...CLOSED.mounts, mount("/screen")] };
    expect(openDoors(found, "code")).toStrictEqual([
      "a folder that isn't the box's own",
    ]);
  });
});

describe("the programs of a desktop", () => {
  it.each([
    "/usr/bin/dash",
    "/usr/bin/env",
    "/usr/bin/python3.13",
    "/usr/bin/icewm-session",
    "/usr/lib/libreoffice/program/soffice",
    "/work/Files/icewm",
    "/usr/bin/icewm/../dash",
    undefined,
  ])("are none of these: %s", (file) => {
    expect(isExpected(file)).toBeFalsy();
  });

  it("are the ones named, on either kind of machine", () => {
    const all = [
      "/usr/bin/icewm",
      "/usr/lib/libreoffice/program/soffice.bin",
      "/usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2",
      "/usr/lib/aarch64-linux-gnu/ld-linux-aarch64.so.1",
    ];
    expect(all.filter(isProgram)).toStrictEqual(all);
    // The engine's own is there, and is no program of the image's.
    expect(isExpected("/usr/sbin/docker-init")).toBeTruthy();
    expect(isProgram("/usr/sbin/docker-init")).toBeFalsy();
  });

  it("are what any may run", () => {
    expect([0o100, 0o010, 0o001, 0o4755].map(runs)).not.toContain(false);
    expect([0o644, 0o4644, 0o000].map(runs)).not.toContain(true);
  });
});

describe("what a desktop is asked", () => {
  it("is to pass to a turn, saying whether anything may be left", () => {
    const pass = { env: "one", fresh: true, op: "pass", turn: 3 };
    expect(boxRequest(pass)).toStrictEqual(pass);
    for (const wrong of [
      { turn: 0 },
      { turn: 1.5 },
      { turn: "3" },
      { fresh: undefined },
      { fresh: "false" },
    ]) {
      expect(boxRequest({ ...pass, ...wrong })).toBeUndefined();
    }
  });

  it.each([
    { ends: true, env: "one", most: BOX_LIMITS.kept, op: "keep" },
    { env: "one", op: "bring", size: BOX_LIMITS.kept },
  ])("is to $op the files, up to a size", (asked) => {
    expect(boxRequest(asked)).toStrictEqual(asked);
    const by = "most" in asked ? "most" : "size";
    for (const wrong of [0, 1.5, "9", BOX_LIMITS.kept + 1]) {
      expect(boxRequest({ ...asked, [by]: wrong })).toBeUndefined();
    }
    // It is the link's to ask, and never the server's.
    expect(
      nextOf({
        hold: [],
        jobs: [{ ...asked, id: "a".repeat(32), kind: "desk" }],
      })?.jobs
    ).toStrictEqual([]);
  });

  it("is to be open for hours, and no longer", () => {
    const open = { env: "one", lifeMs: BOX_LIMITS.deskMs, op: "open" };
    expect(boxRequest(open)).toStrictEqual(open);
    expect(
      jobRequest({ ...open, lifeMs: BOX_LIMITS.deskMs + 1 }, "desk")
    ).toBeUndefined();
  });
});
