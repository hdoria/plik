// What ends a way out (src/runner/ending.ts), with a list of processes of the
// test's in place of the kernel's. The program itself, and what a real one can
// do against it, are in runner-docker.test.ts.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ended, upFor } from "../src/runner/ending.ts";
import type { EndingOptions } from "../src/runner/ending.ts";

const SELF = 7;
// When everyone is ended, in hundredths of a second since the machine started.
const THEN = 5000;

const failure = (code: string): Error =>
  Object.assign(new Error(code), { code });

describe("what ends a way out", () => {
  let proc: string;
  const kill = vi.fn<NonNullable<EndingOptions["kill"]>>();

  const runs = (pid: number, start: number | string, name = "node"): void => {
    mkdirSync(path.join(proc, `${pid}`), { recursive: true });
    const before = "S 1 1 1 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 7 0";
    writeFileSync(
      path.join(proc, `${pid}`, "stat"),
      `${pid} (${name}) ${before} ${start} 1000 200\n`
    );
  };
  const goes = (pid: number): void => {
    rmSync(path.join(proc, `${pid}`), { recursive: true });
  };
  const end = async (goneMs = 100): Promise<boolean> =>
    await ended({ goneMs, kill, proc, self: SELF });

  beforeEach(() => {
    proc = mkdtempSync(path.join(tmpdir(), "proc-"));
    writeFileSync(path.join(proc, "uptime"), "50.00 1.00\n");
    mkdirSync(path.join(proc, "sys"));
    runs(1, 100, "docker-init");
    runs(SELF, 101);
    kill.mockReset();
  });

  afterEach(() => {
    rmSync(proc, { recursive: true });
  });

  it("ends everyone at once, and never one by one", async () => {
    for (const pid of [20, 21, 22]) {
      runs(pid, 200);
    }
    kill.mockImplementation(() => {
      for (const pid of [20, 21, 22]) {
        goes(pid);
      }
    });
    await expect(end()).resolves.toBeTruthy();
    expect(kill.mock.calls).toStrictEqual([[-1, "SIGKILL"]]);
  });

  it("says so only once the last of them is gone", async () => {
    runs(20, 200);
    let isOver = false;
    const over = (async () => {
      const said = await end(5000);
      isOver = true;
      return said;
    })();
    await pause(50);
    expect(isOver).toBeFalsy();
    goes(20);
    await expect(over).resolves.toBeTruthy();
  });

  it("says that one is left, after a while", async () => {
    runs(20, THEN);
    await expect(end()).resolves.toBeFalsy();
  });

  it("takes one that started while they were being ended for one that is left", async () => {
    runs(20, 200);
    kill.mockImplementation(() => {
      goes(20);
      runs(21, THEN + 1);
      writeFileSync(path.join(proc, "uptime"), "50.02 1.00\n");
    });
    await expect(end()).resolves.toBeFalsy();
  });

  it("takes one that started later for the next container's, whatever its number", async () => {
    runs(20, 200);
    kill.mockImplementation(() => {
      runs(20, THEN + 1);
      runs(21, THEN + 10);
    });
    await expect(end()).resolves.toBeTruthy();
  });

  it.each([
    ["a name that ends the list early", `x) S ${"9 ".repeat(18)}99999 (y`, 200],
    ["a start that isn't one", "node", "later"],
    ["no start", "node", ""],
  ])("isn't told otherwise by %s", async (_what, name, start) => {
    runs(20, start, name);
    await expect(end()).resolves.toBeFalsy();
  });

  it("takes one it can't read for one that is left", async () => {
    mkdirSync(path.join(proc, "20", "stat"), { recursive: true });
    await expect(end()).resolves.toBeFalsy();
  });

  it("needs nobody to be there", async () => {
    kill.mockImplementation(() => {
      throw failure("ESRCH");
    });
    await expect(end()).resolves.toBeTruthy();
  });

  it("doesn't say yes when it may not end them, or nobody says the time", async () => {
    kill.mockImplementationOnce(() => {
      throw failure("EPERM");
    });
    await expect(end()).rejects.toThrow("EPERM");
    writeFileSync(path.join(proc, "uptime"), "soon\n");
    await expect(end()).rejects.toThrow("time");
  });

  describe("for how long a way out has been up", () => {
    it("is told from the first of it to start", () => {
      runs(21, 4900);
      runs(20, 3850);
      expect(upFor({ proc, self: SELF })).toBe(11_500);
    });

    it("is none when nothing of it is there", () => {
      expect(upFor({ proc, self: SELF })).toBe(0);
    });

    it("is none when it can't be told", () => {
      runs(20, 3850);
      runs(21, "later");
      expect(upFor({ proc, self: SELF })).toBe(0);
    });
  });
});
