// What may stay of the folders a desktop's programs write in (docs/adr/0021, "A
// pasta guardada"). Names are bytes: one that is no text has to go too, and it
// is a program that may have made it.
import {
  accessSync,
  chmodSync,
  constants,
  lstatSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import type { Stats } from "node:fs";

const SLASH = Buffer.from("/");
const DOT = ".".codePointAt(0);

interface One {
  at: Buffer;
  name: Buffer;
}

const inside = (folder: Buffer): One[] =>
  readdirSync(folder, { encoding: "buffer" }).map((name) => ({
    at: Buffer.concat([folder, SLASH, name]),
    name,
  }));

// Of a folder of one's own, also one that was shut to stop whoever empties it.
export const within = (folder: Buffer): One[] => {
  chmodSync(folder, 0o700);
  return inside(folder);
};

// Whatever it is, and never what a link leads to.
export function remove(at: Buffer): void {
  if (lstatSync(at).isDirectory()) {
    for (const one of within(at)) {
      remove(one.at);
    }
    rmdirSync(at);
  } else {
    unlinkSync(at);
  }
}

// Files and folders with a name one can see. A hidden one is a program's own:
// settings, fonts and the like, which the next program would read by itself, or
// the mark of a document that was open.
export const mayStay = (name: Buffer, it: Stats): boolean =>
  name[0] !== DOT && (it.isDirectory() || it.isFile());

// Only those, and that nobody can run.
export function keepFiles(folder: Buffer): void {
  for (const { at, name } of within(folder)) {
    const it = lstatSync(at);
    if (!mayStay(name, it)) {
      remove(at);
    } else if (it.isDirectory()) {
      keepFiles(at);
    } else {
      chmodSync(at, 0o600);
    }
  }
}

const canRead = (folder: Buffer): boolean => {
  try {
    accessSync(folder, constants.R_OK);
    return true;
  } catch {
    return false;
  }
};

// What that user left in a folder others may write in too, and in those that
// others made there. Whoever made one can take away what is in it, and not what
// is in a folder of somebody else's there.
export function empty(folder: Buffer, uid: number, but?: string): void {
  const isOwn = lstatSync(folder).uid === uid;
  const all = isOwn ? within(folder) : inside(folder);
  for (const { at, name } of all) {
    const it = lstatSync(at);
    if (name.toString() === but) {
      continue;
    }
    if (it.uid === uid) {
      remove(at);
    } else if (it.isDirectory() && canRead(at)) {
      empty(at, uid);
    }
  }
}
