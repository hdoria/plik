// The box's side of a desktop's kept files: two programs that are the desktop's
// user (keep.ts, bring.ts), and the link at the other end of them. This one is
// root, can't enter that user's folder and reads nothing of what passes.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import type { Socket } from "node:net";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import {
  BOX_LIMITS,
  Counted,
  firstLine,
  isRecord,
  lineOf,
} from "../protocol.ts";
import type { BoxRefusal } from "../protocol.ts";

// How the two end when it isn't well, and not for any other reason.
export const NO_ROOM = 3;
export const TOO_BIG = 4;

const started = (name: string, word: number, reads: boolean): ChildProcess =>
  spawn(process.execPath, [`${import.meta.dirname}/${name}`, String(word)], {
    cwd: "/",
    env: {},
    stdio: reads ? ["pipe", "ignore", "ignore"] : ["ignore", "pipe", "ignore"],
  });

const ended = async (child: ChildProcess): Promise<number | null> =>
  // oxlint-disable-next-line promise/avoid-new -- a process has events, not promises
  await new Promise((resolve) => {
    child.once("error", () => {
      resolve(null);
    });
    child.once("close", (code) => {
      resolve(code);
    });
  });

// Undefined once it told a size, even if not all came: whoever takes it sees
// that fewer bytes did.
async function send(
  from: Readable,
  most: number,
  link: Socket
): Promise<BoxRefusal | undefined> {
  let size: unknown;
  try {
    const said: unknown = JSON.parse(await firstLine(from));
    size = isRecord(said) ? said.size : undefined;
  } catch {
    return "missing";
  }
  if (typeof size !== "number" || !(size >= 0 && size <= most)) {
    return "missing";
  }
  try {
    link.write(lineOf({ ok: true, size }));
    await pipeline(from, new Counted(size), link);
  } catch {
    link.destroy();
  }
  return undefined;
}

// Nothing of the desktop's user may run until it is over.
export async function keep(
  most: number,
  link: Socket
): Promise<BoxRefusal | undefined> {
  const child = started("keep.ts", most, false);
  const over = ended(child);
  const late = setTimeout(() => {
    child.kill("SIGKILL");
    link.destroy();
  }, BOX_LIMITS.keepMs);
  const wrong =
    child.stdout === null ? "missing" : await send(child.stdout, most, link);
  const code = await over;
  clearTimeout(late);
  return wrong !== undefined && code === TOO_BIG ? "too-big" : wrong;
}

export async function bring(
  size: number,
  link: Socket
): Promise<BoxRefusal | undefined> {
  const child = started("bring.ts", size, true);
  const over = ended(child);
  const stop = (): void => {
    child.kill("SIGKILL");
  };
  let isLate = false;
  const late = setTimeout(() => {
    isLate = true;
    stop();
  }, BOX_LIMITS.keepMs);
  link.once("close", stop);
  // How it ended says the rest.
  child.stdin?.on("error", () => {
    // Nothing more goes in.
  });
  if (child.stdin !== null) {
    link.pipe(child.stdin);
  }
  const code = await over;
  clearTimeout(late);
  link.off("close", stop);
  if (code === 0) {
    return undefined;
  }
  // Nothing is wrong with files that only took long.
  if (isLate) {
    return "timeout";
  }
  return code === NO_ROOM ? "no-room" : "invalid";
}
