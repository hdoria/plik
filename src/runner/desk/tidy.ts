// Leaves nothing of who used the desktop before but the files (docs/adr/0021):
// not what was open, what was recovered, nor the names of the last documents.
// The box's program can't enter another user's folder, so this starts as root
// and becomes the user it is told. Nothing else runs meanwhile.
import { lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

import { FILES, USER } from "./programs.ts";

const LOCK = /^\.~lock\..*#$/u;
const uid = Number(process.argv[2]);
process.setgroups?.([]);
process.setgid?.(uid);
process.setuid?.(uid);
if (process.getuid?.() !== uid) {
  throw new Error("Still another user");
}

const empty = (folder: string, but?: string): void => {
  for (const name of readdirSync(folder)) {
    const at = path.join(folder, name);
    if (name !== but && lstatSync(at).uid === uid) {
      rmSync(at, { force: true, recursive: true });
    }
  }
};

empty("/tmp");
empty("/dev/shm");
if (uid === USER) {
  empty(path.dirname(FILES), path.basename(FILES));
  // Not a way to somewhere else.
  if (lstatSync(FILES, { throwIfNoEntry: false })?.isDirectory() !== true) {
    rmSync(FILES, { force: true });
    mkdirSync(FILES);
  }
  // Where a program that keeps to its own ways would write what it remembers.
  for (const name of [".cache", ".config", ".local"]) {
    rmSync(path.join(FILES, name), { force: true, recursive: true });
  }
  // Left by an office document that was open to the end: it would say that
  // someone has it.
  for (const name of readdirSync(FILES, { recursive: true })) {
    if (LOCK.test(path.basename(String(name)))) {
      rmSync(path.join(FILES, String(name)), { force: true });
    }
  }
}
