// The files of a desktop in one run of bytes, to be kept by the link and brought
// back when it opens again (docs/adr/0021, "A pasta guardada"). A line of JSON
// says what each thing is, and a file's bytes follow its line. Names are bytes
// too, in base64, since a program may give one that is no text. The last bytes
// are the digest of all before them.
//
// What is given has to come back, since it takes the place of the one before: what
// the folder can't hold again is never packed. Only files and folders go in, and a
// program may have made any of it, or the whole package. So whoever takes one out counts and checks everything again,
// and tidy.ts what may stay in the folder.
import { createHash } from "node:crypto";
import type { Hash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  futimesSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  statfsSync,
  writeSync,
} from "node:fs";
import { Transform } from "node:stream";
import type { Readable } from "node:stream";

import { firstLine, isRecord, lineOf, readable } from "../protocol.ts";
import { mayStay, within } from "./files.ts";

export const PACKAGE = {
  digest: 32,
  // Bytes of a line. A name has at most 255, and a third more in base64.
  line: 1000,
  part: 256 * 1024,
  // Files and folders. Each costs memory to whoever counts them.
  things: 20_000,
} as const;

const SLASH = Buffer.from("/");
// A file may say any day, also one that is no whole number any more.
const LAST_DAY = Number.MAX_SAFE_INTEGER;
const newHash = (): Hash => createHash("sha256");

// ---------- into one ----------

// isOne: a file or a folder, and not where a folder ends.
type Thing = { isOne: boolean; line: string } & (
  | { at: Buffer; size: number }
  | { at?: never }
);

// It is the person's own, whatever a program did to its permissions.
const opened = (at: Buffer): number => {
  // Two flags, each a bit of its own. What was a file may be a pipe by now.
  const how = constants.O_NOFOLLOW + constants.O_NONBLOCK;
  try {
    return openSync(at, how);
  } catch {
    chmodSync(at, 0o600);
    return openSync(at, how);
  }
};

function* thingsIn(folder: Buffer): Generator<Thing> {
  for (const { at, name } of within(folder)) {
    const it = lstatSync(at);
    const called = name.toString("base64");
    if (!mayStay(name, it)) {
      continue;
    }
    if (it.isDirectory()) {
      yield { isOne: true, line: lineOf({ folder: called }) };
      yield* thingsIn(at);
      yield { isOne: false, line: lineOf({ up: true }) };
    } else {
      const { mtimeMs, size } = it;
      const line = lineOf({
        changed: Math.min(LAST_DAY, Math.max(0, Math.trunc(mtimeMs))),
        file: called,
        size,
      });
      yield { at, isOne: true, line, size };
    }
  }
  // The caller says where it ends.
}

function* bytesOf(at: Buffer, size: number): Generator<Buffer> {
  const file = opened(at);
  try {
    if (!fstatSync(file).isFile()) {
      throw new Error("Not a file any more");
    }
    for (let left = size; left > 0;) {
      const part = Buffer.allocUnsafe(Math.min(left, PACKAGE.part));
      const got = readSync(file, part);
      if (got === 0) {
        throw new Error("The file got shorter");
      }
      left -= got;
      yield part.subarray(0, got);
    }
  } finally {
    closeSync(file);
  }
}

export interface Packed {
  parts: () => Generator<Buffer>;
  size: number;
}

// All there is where the folder is, and not what is left: when the files come
// back, nothing else is there.
export interface Room {
  block: number;
  blocks: number;
}
const roomAt = (folder: Buffer): Room => {
  const { blocks, bsize } = statfsSync(folder);
  return { block: bsize, blocks };
};

// Nothing may change in the folder until its parts were read. Undefined: more
// than `most` bytes, too many things, or files that wouldn't fit there again.
// One with holes, or with many names, takes more by then than it does now. Throws,
// with nothing touched, when there is no folder but a way to somewhere else.
export function packed(
  folder: Buffer,
  most: number,
  { block, blocks }: Room = roomAt(folder)
): Packed | undefined {
  if (!lstatSync(folder).isDirectory()) {
    throw new Error("Not a folder");
  }
  const things: Thing[] = [];
  let count = 0;
  let left = blocks;
  let size = PACKAGE.digest;
  const end = { isOne: false, line: lineOf({ end: true }) };
  const adds = (thing: Thing): boolean => {
    things.push(thing);
    size += Buffer.byteLength(thing.line) + (thing.at ? thing.size : 0);
    return size <= most;
  };
  for (const thing of thingsIn(folder)) {
    count += thing.isOne ? 1 : 0;
    left -= thing.at ? Math.ceil(thing.size / block) : 0;
    if (!adds(thing) || count > PACKAGE.things || left < 0) {
      return undefined;
    }
  }
  if (!adds(end)) {
    return undefined;
  }
  const parts = function* parts(): Generator<Buffer> {
    const hash = newHash();
    for (const { line, ...file } of things) {
      const said = Buffer.from(line);
      hash.update(said);
      yield said;
      for (const part of file.at ? bytesOf(file.at, file.size) : []) {
        hash.update(part);
        yield part;
      }
    }
    yield hash.digest();
  };
  return { parts, size };
}

// ---------- whole ----------

// Passes a package on, and ends well only when it is as long as was said and its
// digest is the one of what came.
export class Sealed extends Transform {
  private readonly hash = newHash();
  private left: number;
  private readonly said: Buffer[] = [];

  constructor(size: number) {
    super();
    this.left = size - PACKAGE.digest;
  }

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    done: (error?: Error | null, data?: Buffer) => void
  ): void {
    const inside = chunk.subarray(0, Math.max(0, this.left));
    this.hash.update(inside);
    if (inside.length < chunk.length) {
      this.said.push(chunk.subarray(inside.length));
    }
    this.left -= chunk.length;
    if (this.left < -PACKAGE.digest) {
      done(new Error("More bytes than it said"));
    } else {
      done(null, chunk);
    }
  }

  override _flush(done: (error?: Error | null) => void): void {
    const isWhole = Buffer.concat(this.said).equals(this.hash.digest());
    done(isWhole ? null : new Error("Not what was packed"));
  }
}

// ---------- out of one ----------

type Said =
  | { changed: number; file: Buffer; size: number }
  | { end: true }
  | { folder: Buffer }
  | { up: true };

const NOT_NAMES = new Set(["", ".", ".."]);
const nameOf = (v: unknown): Buffer | undefined => {
  const name = typeof v === "string" ? Buffer.from(v, "base64") : undefined;
  return name === undefined ||
    NOT_NAMES.has(name.toString("latin1")) ||
    name.includes("/") ||
    name.includes("\0")
    ? undefined
    : name;
};

const isCount = (v: unknown): v is number =>
  Number.isSafeInteger(v) && Number(v) >= 0;

const saidOf = (line: string): Said | undefined => {
  const said: unknown = JSON.parse(line);
  if (!isRecord(said)) {
    return undefined;
  }
  if (said.end === true) {
    return { end: true };
  }
  if (said.up === true) {
    return { up: true };
  }
  const folder = nameOf(said.folder);
  if (folder !== undefined) {
    return { folder };
  }
  const { changed, size } = said;
  const file = nameOf(said.file);
  return file !== undefined && isCount(size) && isCount(changed)
    ? { changed, file, size }
    : undefined;
};

const writeAll = (file: number, part: Buffer): void => {
  for (let at = 0; at < part.length;) {
    at += writeSync(file, part, at);
  }
};

async function takeBytes(
  from: Readable,
  size: number,
  file: number
): Promise<void> {
  for (let left = size; left > 0;) {
    const some: unknown = from.read();
    if (Buffer.isBuffer(some)) {
      const part = some.subarray(0, left);
      if (part.length < some.length) {
        from.unshift(some.subarray(part.length));
      }
      writeAll(file, part);
      left -= part.length;
    } else {
      // oxlint-disable-next-line no-await-in-loop -- one part after the other
      await readable(from);
    }
  }
}

async function takeFile(
  at: Buffer,
  { changed, size }: { changed: number; size: number },
  from: Readable
): Promise<void> {
  // Only one that isn't there: a package has nothing twice. Three flags, each a
  // bit of its own.
  const how = constants.O_CREAT + constants.O_EXCL + constants.O_WRONLY;
  const file = openSync(at, how, 0o600);
  try {
    await takeBytes(from, size, file);
    futimesSync(file, changed / 1000, changed / 1000);
  } finally {
    closeSync(file);
  }
}

// Into a folder with nothing in it, where nothing else runs. Rejects when it is
// no package, or it doesn't fit: what is in the folder by then is of no use.
export async function unpack(
  from: Readable,
  size: number,
  folder: Buffer
): Promise<void> {
  const whole = from.pipe(new Sealed(size));
  whole.on("error", () => {
    // Said by the next read.
  });
  from.once("error", (error) => {
    whole.destroy(error);
  });
  const folders = [folder];
  const inside = (name: Buffer): Buffer =>
    Buffer.concat([folders.at(-1) ?? folder, SLASH, name]);
  for (let count = 0; ;) {
    // oxlint-disable-next-line no-await-in-loop -- one thing after the other
    const said = saidOf(await firstLine(whole, PACKAGE.line));
    if (said === undefined) {
      throw new Error("Not a package");
    }
    if ("end" in said) {
      break;
    }
    if ("up" in said) {
      folders.pop();
      if (folders.length === 0) {
        throw new Error("Up from the first folder");
      }
      continue;
    }
    count += 1;
    if (count > PACKAGE.things) {
      throw new Error("Not a package");
    }
    if ("folder" in said) {
      const at = inside(said.folder);
      mkdirSync(at, 0o700);
      folders.push(at);
    } else {
      // oxlint-disable-next-line no-await-in-loop -- as above
      await takeFile(inside(said.file), said, whole);
    }
  }
  if (folders.length !== 1) {
    throw new Error("Not a package");
  }
  // To its end, which only comes if all of it was right.
  let after = 0;
  while (!whole.readableEnded) {
    const rest: unknown = whole.read();
    if (Buffer.isBuffer(rest)) {
      after += rest.length;
    } else {
      // oxlint-disable-next-line no-await-in-loop -- as above
      await readable(whole);
    }
  }
  if (after !== PACKAGE.digest) {
    throw new Error("Not a package");
  }
}
