// What may stay of the folders a desktop's programs write in (docs/adr/0021, "A
// pasta guardada"). Names are bytes: one that is no text has to go too, and it
// is a program that may have made it.
import {
  chmodSync,
  lstatSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";

const SLASH = Buffer.from("/");
const DOT = ".".codePointAt(0);

const within = (folder: Buffer): { at: Buffer; name: Buffer }[] => {
  // One its owner had shut, which would stop whoever empties it.
  chmodSync(folder, 0o700);
  return readdirSync(folder, { encoding: "buffer" }).map((name) => ({
    at: Buffer.concat([folder, SLASH, name]),
    name,
  }));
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

// Files and folders with a name one can see, that nobody can run. A hidden one
// is a program's own: settings, fonts and the like, which the next program would
// read by itself, or the mark of a document that was open.
export function keepFiles(folder: Buffer): void {
  for (const { at, name } of within(folder)) {
    const it = lstatSync(at);
    if (name[0] === DOT || !(it.isDirectory() || it.isFile())) {
      remove(at);
    } else if (it.isDirectory()) {
      keepFiles(at);
    } else {
      chmodSync(at, 0o600);
    }
  }
}

// What that user left in a folder that isn't only theirs.
export function empty(folder: string, uid: number, but?: string): void {
  const names = readdirSync(folder, { encoding: "buffer" });
  for (const name of names) {
    const at = Buffer.concat([Buffer.from(folder), SLASH, name]);
    if (name.toString() !== but && lstatSync(at).uid === uid) {
      remove(at);
    }
  }
}
