// The tests of the PostgreSQL proof on the database a person's computer runs on (src/core/postgres/embedded/), when
// POSTGRES_EMBEDDED=1: the same tests, with each installation's server in a process of its own and no Docker. The
// product opens no port. Here there is one, so a test and the servers it starts connect as they do to any PostgreSQL.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { rmSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

import { Pool } from "pg";

export const EMBEDDED = process.env.POSTGRES_EMBEDDED === "1";

const DOOR = path.join(import.meta.dirname, "embedded-door.ts");
const START_MS = 60_000;
// More than it gives itself: 12 s for its turn (embedded-door.ts) and 30 s to put the database away (engine.ts). Less
// than the 60 s or more of the hooks and tests that wait for it, some of it already spent: they end without saying what
// they were waiting for.
const STOP_MS = 45_000;

interface Door {
  readonly child: ChildProcess;
  // The last it said of what it is at (embedded-door.ts).
  doing: string;
  port: number;
}
const running = new Map<number, Door>();

const isOver = ({ exitCode, signalCode }: ChildProcess): boolean =>
  exitCode !== null || signalCode !== null;

const lastSaid = ({ doing }: Door): string => `The last it said: ${doing}.`;

const howItEnded = (door: Door): string =>
  `Its process ended with ${door.child.signalCode ?? `code ${door.child.exitCode}`}. ${lastSaid(door)}`;

// As it is, and only the one started here. What was confirmed is in its folder, as after a crash.
async function kill({ child }: Door): Promise<void> {
  if (!isOver(child)) {
    const closed = once(child, "close");
    child.kill("SIGKILL");
    await closed;
  }
}

// Port 0: any that is free. Returns the one it got.
export async function startEmbedded(
  folder: string,
  port: number,
  limitMs = START_MS
): Promise<number> {
  const before = running.get(port);
  if (before !== undefined) {
    if (isOver(before.child)) {
      throw new Error(
        `the embedded database of this test is gone. ${howItEnded(before)}`
      );
    }
    return port;
  }
  const child = spawn(process.execPath, [DOOR, folder, String(port)], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const door: Door = { child, doing: "nothing yet", port };
  const said = new EventTarget();
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (/^\d+$/u.test(line)) {
      door.port = Number(line);
      said.dispatchEvent(new Event("port"));
    } else {
      door.doing = line;
    }
  });
  const late = AbortSignal.timeout(limitMs);
  try {
    await Promise.race([
      once(said, "port", { signal: late }),
      once(child, "close", { signal: late }),
    ]);
  } catch (error) {
    if (!late.aborted) {
      throw error;
    }
    await kill(door);
    throw new Error(
      `the embedded database of this test did not start in ${limitMs} ms, and its process was ended. ${lastSaid(door)}`,
      { cause: error }
    );
  }
  if (isOver(child)) {
    throw new Error(
      `the embedded database of this test did not start. ${howItEnded(door)}`
    );
  }
  running.set(door.port, door);
  // Alone, it doesn't keep the tests up.
  child.unref();
  return door.port;
}

// Fails when it didn't put the database away by itself, whatever the reason: the test may have passed over a defect.
export async function stopEmbedded(
  port: number,
  limitMs = STOP_MS
): Promise<void> {
  const door = running.get(port);
  if (door === undefined) {
    return;
  }
  running.delete(port);
  const { child } = door;
  if (isOver(child)) {
    throw new Error(
      `the embedded database of this test was gone before it was told to end. ${howItEnded(door)}`
    );
  }
  child.ref();
  const late = AbortSignal.timeout(limitMs);
  const closed = once(child, "close", { signal: late });
  child.stdin?.end();
  try {
    await closed;
  } catch (error) {
    if (!late.aborted) {
      throw error;
    }
    await kill(door);
    throw new Error(
      `the embedded database of this test did not end in ${limitMs} ms, and its process was ended. ${lastSaid(door)}`,
      { cause: error }
    );
  }
  if (child.exitCode !== 0) {
    throw new Error(
      `the embedded database of this test did not end well. ${howItEnded(door)}`
    );
  }
}

// A pool ends once each of its connections was given back, and waits for that as long as it takes. One that is slow is
// named in the log, for the hook that waits for it ends without saying so. Returns what undoes it.
export function nameSlowEnds(limitMs: number): () => void {
  // oxlint-disable-next-line typescript/unbound-method -- called on its own pool below
  const { end } = Pool.prototype;
  Pool.prototype.end = new Proxy(end, {
    apply(ending, pool: Pool, given): unknown {
      setTimeout(() => {
        if (!pool.ended) {
          const { port, user } = pool.options;
          process.stderr.write(
            `the connections of ${user ?? "no user"} to port ${port ?? "none"} did not end in ${limitMs} ms: ${pool.totalCount} still in use\n`
          );
        }
      }, limitMs).unref();
      return Reflect.apply(ending, pool, given);
    },
  });
  return () => {
    Pool.prototype.end = end;
  };
}

export const databaseFolder = (home: string): string =>
  path.join(home, "database");

export function removeEmbedded(home: string): void {
  const folder = databaseFolder(home);
  rmSync(folder, { force: true, recursive: true });
  rmSync(`${folder}.lock`, { force: true });
}
