// Leaves nothing of who used the desktop before but the files (docs/adr/0021):
// not what was open, what was recovered, nor the names of the last documents.
// The box's program can't enter another user's folder, so this starts as root
// and becomes the user it is told. Nothing else runs meanwhile.
import { lstatSync, mkdirSync } from "node:fs";
import path from "node:path";

import { empty, keepFiles, remove } from "./files.ts";
import { FILES, USER } from "./programs.ts";

const uid = Number(process.argv[2]);
process.setgroups?.([]);
process.setgid?.(uid);
process.setuid?.(uid);
if (process.getuid?.() !== uid) {
  throw new Error("Still another user");
}

empty(Buffer.from("/tmp"), uid);
empty(Buffer.from("/dev/shm"), uid);
if (uid === USER) {
  const files = Buffer.from(FILES);
  empty(Buffer.from(path.dirname(FILES)), uid, path.basename(FILES));
  const it = lstatSync(FILES, { throwIfNoEntry: false });
  // Not a way to somewhere else.
  if (it !== undefined && !it.isDirectory()) {
    remove(files);
  }
  mkdirSync(FILES, { recursive: true });
  keepFiles(files);
}
