// The tests of the PostgreSQL proof on the database a person's computer runs on (src/core/postgres/embedded/), when
// POSTGRES_EMBEDDED=1: the same tests, with each installation's server in a process of its own and no Docker. The
// product opens no port. Here there is one, so a test and the servers it starts connect as they do to any PostgreSQL.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { rmSync } from "node:fs";
import path from "node:path";

export const EMBEDDED = process.env.POSTGRES_EMBEDDED === "1";

const DOOR = path.join(import.meta.dirname, "embedded-door.ts");
const START_MS = 60_000;
const running = new Map<number, ChildProcess>();

// Port 0: any that is free. Returns the one it got.
export async function startEmbedded(
  folder: string,
  port: number
): Promise<number> {
  if (running.has(port)) {
    return port;
  }
  const door = spawn(process.execPath, [DOOR, folder, String(port)], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const signal = AbortSignal.timeout(START_MS);
  // Its port, or nothing when it couldn't start and says why by itself.
  const said: unknown[] = await Promise.race([
    once(door.stdout, "data", { signal }),
    once(door, "exit", { signal }),
  ]);
  const at = Number(String(said[0]));
  if (door.exitCode !== null || !Number.isInteger(at)) {
    throw new Error("the embedded database of this test did not start");
  }
  running.set(at, door);
  // Alone, it doesn't keep the tests up.
  door.unref();
  return at;
}

export async function stopEmbedded(port: number): Promise<void> {
  const door = running.get(port);
  if (door === undefined) {
    return;
  }
  running.delete(port);
  door.ref();
  const ended = once(door, "exit");
  door.stdin?.end();
  await ended;
}

export const databaseFolder = (home: string): string =>
  path.join(home, "database");

export function removeEmbedded(home: string): void {
  const folder = databaseFolder(home);
  rmSync(folder, { force: true, recursive: true });
  rmSync(`${folder}.lock`, { force: true });
}
