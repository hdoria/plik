// Run once, as root, while the image is made (docker/runner/Dockerfile): leaves
// the desktop's user with the programs of its list and nothing else to run.
import {
  chmodSync,
  chownSync,
  lstatSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import path from "node:path";

import {
  CHECK,
  isProgram,
  PROGRAMS,
  runs,
  SCREEN,
  SCREEN_PROGRAMS,
} from "./programs.ts";

const NOT_FILES = new Set(["/dev", "/proc", "/sys"]);
const LIBRARY = /\.so(?:\.|$)/u;
const found = new Set<string>();

const close = (folder: string): void => {
  for (const name of readdirSync(folder)) {
    const at = path.join(folder, name);
    const it = lstatSync(at);
    if (it.isDirectory()) {
      if (!NOT_FILES.has(at)) {
        close(at);
      }
    } else if (it.isFile() && isProgram(at)) {
      chmodSync(at, 0o755);
      found.add(at);
    } else if (it.isFile() && LIBRARY.test(name)) {
      // Loaded, never run.
      chmodSync(at, 0o644);
    } else if (it.isFile() && runs(it.mode)) {
      // Nor to read: the loader runs what it can read. Also takes away what
      // would make whoever runs it another user.
      chmodSync(at, 0o750);
    }
  }
};

close("/");
for (const program of SCREEN_PROGRAMS) {
  chownSync(realpathSync(program), 0, SCREEN);
}
// The check of a box runs as the desktop's user with this group beside it.
for (const program of [process.execPath, "/usr/bin/unshare"]) {
  chownSync(realpathSync(program), 0, CHECK);
}
if (!PROGRAMS.every((one) => [...found].some((at) => one.test(at)))) {
  throw new Error("A program of the list isn't in the image");
}
process.stdout.write(`${[...found].toSorted().join("\n")}\n`);
