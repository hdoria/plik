// What a subscription's program leaves running on a Mac once it is gone, when
// the system can't say which processes there are (docs/adr/0012).
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { build } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";

import { start } from "../src/core/engines/confined";

// How many times `ps` fails from here on, and what it adds to its answer.
const ps = vi.hoisted(() => ({ adds: "", asked: 0, fails: 0 }));

vi.mock(import("node:child_process"), async (original) => {
  const real = await original();
  const { execFile } = real;
  type Asked = [file: string, args: string[], ...rest: unknown[]];
  const asked = (...[file, args, ...rest]: Asked): unknown => {
    if (file !== "/bin/ps") {
      return Reflect.apply(execFile, null, [file, args, ...rest]);
    }
    ps.asked += 1;
    if (ps.fails > 0) {
      ps.fails -= 1;
      return Reflect.apply(execFile, null, ["/usr/bin/false", [], ...rest]);
    }
    const more = ["-c", '/bin/ps "$@"; printf %s "$0"', ps.adds, ...args];
    return Reflect.apply(execFile, null, ["/bin/sh", more, ...rest]);
  };
  return {
    ...real,
    execFile: Object.assign(asked, execFile) as typeof execFile,
  };
});

vi.setConfig({ testTimeout: 60_000 });

const STAYS = "setInterval(() => {}, 1000)";
// Starts one in a group of its own, says its number and its own, and leaves.
const LEAVES = `const c = require("node:child_process").spawn(process.execPath,
  ["-e", ${JSON.stringify(STAYS)}], { detached: true, stdio: "ignore" });
c.unref(); console.log(c.pid + " " + process.pid);`;

// Of one that stays: the server ends first.
const STARTS = LEAVES.replace("c.unref();", "");
// Nothing in what it was started with says whose it is, as of the system's own.
const NAMELESS = STARTS.replace("{ detached", "{ env: {}, detached");
// A server of its own, which ends as soon as its program has started one.
const SERVER = `const { start } = await import(process.argv[2]);
const program = start(
  { args: ["-e", process.argv[3]], file: process.execPath, forks: true },
  { cwd: "/", env: {}, memoryMb: 1024 }
);
for await (const line of program.lines) {
  process.stdout.write(line, () => process.exit(0));
}`;

const started: number[] = [];
const lives = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const run = (code: string): ReturnType<typeof start> =>
  start(
    { args: ["-e", code], file: process.execPath, forks: true },
    { cwd: "/", env: {}, memoryMb: 1024 }
  );

async function leaves(): Promise<number> {
  const program = run(LEAVES);
  let left = 0;
  for await (const line of program.lines) {
    left = Number(line.split(" ")[0]);
    started.push(left);
  }
  // It leaves by itself: ended before that, it would be asked about once more.
  await program.exited;
  await program.stop();
  expect(left).toBeGreaterThan(1);
  return left;
}

afterEach(() => {
  ps.adds = "";
  ps.asked = 0;
  ps.fails = 0;
  for (const pid of started.splice(0).filter((p) => lives(p))) {
    process.kill(pid, "SIGKILL");
  }
});

describe.runIf(process.platform === "darwin")("what a program leaves", () => {
  it("is looked for again when the system can't say", async () => {
    ps.fails = 2;
    const left = await leaves();
    await vi.waitFor(() => {
      expect(lives(left)).toBeFalsy();
    });
  });

  it("is ended after the next run when it could not be seen", async () => {
    ps.fails = 5;
    const left = await leaves();
    expect(ps.asked).toBe(5);
    expect(lives(left)).toBeTruthy();
    const next = run("");
    await next.exited;
    await next.stop();
    await vi.waitFor(() => {
      expect(lives(left)).toBeFalsy();
    });
  });

  it("is not another's, whose parent took its number", async () => {
    const other = spawn(process.execPath, ["-e", STAYS], {
      detached: true,
      stdio: "ignore",
    });
    const pid = other.pid ?? 0;
    started.push(pid);
    const program = run("console.log(process.pid); process.stdin.resume()");
    for await (const line of program.lines) {
      ps.adds = `\n${pid} ${line} ${pid} another\n`;
      program.end();
    }
    await program.exited;
    await program.stop();
    expect(ps.adds).not.toBe("");
    await delay(200);
    expect(lives(pid)).toBeTruthy();
  });

  it("ends with the program when that is stopped, whatever it was started with", async () => {
    const program = run(NAMELESS);
    let left = 0;
    for await (const line of program.lines) {
      left = Number(line.split(" ")[0]);
      started.push(left);
      void program.stop();
    }
    await program.stop();
    expect(left).toBeGreaterThan(1);
    await vi.waitFor(() => {
      expect(lives(left)).toBeFalsy();
    });
  });

  it.each([
    ["with what says whose it is", STARTS],
    ["with nothing that says whose it is", NAMELESS],
  ])("ends with the server, started %s", async (_how, code) => {
    const dir = mkdtempSync(path.join(tmpdir(), "left-behind-"));
    const root = path.join(import.meta.dirname, "..");
    try {
      await build({
        build: {
          emptyOutDir: false,
          outDir: dir,
          rolldownOptions: {
            input: path.join(root, "src/core/engines/confined.ts"),
            output: { entryFileNames: "confined.mjs" },
          },
          ssr: true,
          target: "node24",
        },
        configFile: false,
        logLevel: "error",
        root,
        ssr: { noExternal: true },
      });
      const held = path.join(dir, "confined.mjs");
      const server = path.join(dir, "server.mjs");
      writeFileSync(server, SERVER);
      const said = execFileSync(process.execPath, [server, held, code], {
        encoding: "utf-8",
        timeout: 20_000,
      });
      const [left = 0, program = 0] = said.split(" ").map(Number);
      started.push(left, program);
      expect(Math.min(left, program)).toBeGreaterThan(1);
      await vi.waitFor(() => {
        expect([left, program].filter((pid) => lives(pid))).toStrictEqual([]);
      });
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});
