// What only a desktop's check looks for (docs/adr/0021), beside what any box's
// does (../probe.ts): what its user can run. It starts as root, since that user
// can't run Node, and is the user before it looks at anything. closed.ts judges
// what it prints, outside the box.
import {
  accessSync,
  constants,
  lstatSync,
  readdirSync,
  readFileSync,
  statfsSync,
} from "node:fs";
import path from "node:path";

import { LOCKED, NO_MACROS, runs, USER } from "./programs.ts";

process.setgroups?.([]);
process.setgid?.(USER);
process.setuid?.(USER);

// The kernel's own, which hold no program.
const NOT_FILES = new Set(["/proc", "/sys"]);
const EACH = [constants.X_OK, constants.R_OK];

const can = (at: string, what: number): boolean => {
  try {
    accessSync(at, what);
    return true;
  } catch {
    return false;
  }
};

const programs: string[] = [];
// Folders it can go through and not look into, where one could be.
const hidden: string[] = [];

// Those made to run that it can run, or read: the loader runs what it can read.
// One that isn't marked as made to run isn't seen: Debian marks all of its own.
const look = (folder: string): void => {
  let names: string[] = [];
  try {
    names = readdirSync(folder);
  } catch {
    if (can(folder, constants.X_OK)) {
      hidden.push(folder);
    }
    return;
  }
  for (const name of names) {
    const at = path.join(folder, name);
    const it = lstatSync(at, { throwIfNoEntry: false });
    if (it?.isDirectory() === true) {
      if (!NOT_FILES.has(at)) {
        look(at);
      }
    } else if (
      it?.isFile() === true &&
      // The engine leaves an empty one as a mark.
      it.size > 0 &&
      runs(it.mode) &&
      EACH.some((what) => can(at, what))
    ) {
      programs.push(at);
    }
  }
};
look("/");

const settings = readFileSync(NO_MACROS, "utf-8");

// How many of each the kernel would keep for its programs after they end. Of
// the four numbers of the third, the last.
const KEPT = ["fs/mqueue/queues_max", "kernel/msgmni", "kernel/sem"];
const keeps = [...KEPT, "kernel/shmmni"].filter(
  (name) =>
    !/(?:^|\s)0$/u.test(readFileSync(`/proc/sys/${name}`, "utf-8").trim())
);

const { blocks, bsize } = statfsSync("/work");

process.stdout.write(
  JSON.stringify({
    hidden,
    keeps,
    macros:
      can(NO_MACROS, constants.W_OK) ||
      !LOCKED.every((name) =>
        settings.includes(`oor:name="${name}" oor:finalized="true"`)
      ),
    programs,
    // Bytes its folder may have, in all.
    room: blocks * bsize,
    // The folders it can write in from which something could be run.
    runs: readFileSync("/proc/self/mountinfo", "utf-8")
      .split("\n")
      .flatMap((line) => {
        const [at = "", options = ""] = line.split(" ").slice(4);
        const is = new Set(options.split(","));
        return at !== "" &&
          !is.has("ro") &&
          !is.has("noexec") &&
          lstatSync(at, { throwIfNoEntry: false })?.isDirectory() === true &&
          can(at, constants.W_OK)
          ? [at]
          : [];
      }),
    user: process.getuid?.(),
  })
);
