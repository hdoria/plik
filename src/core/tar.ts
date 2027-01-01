// Reads a .tgz that came from anywhere, in memory and without a library. Nothing in
// it is written or opened: a name is only what a caller looks up. What a tar can say
// and a package of texts never needs, such as a link or a device, refuses all of it,
// and so does a name that would leave its folder or that another one already has.
import { gunzipSync } from "node:zlib";
import type { Gunzip } from "node:zlib";

const BLOCK = 512;
const PATH_CHARS = 512;
const CHECKSUM = { end: 156, start: 148 } as const;

// `file` and `total`: bytes once unpacked. `packed`: bytes as it came.
export interface TarCaps {
  entries: number;
  file: number;
  packed: number;
  total: number;
}

export type TarProblem = "big" | "broken" | "unsafe";

export class TarError extends Error {
  readonly problem: TarProblem;
  constructor(problem: TarProblem) {
    super(problem);
    this.name = "TarError";
    this.problem = problem;
  }
}

const stop = (problem: TarProblem): never => {
  throw new TarError(problem);
};

// What `info` adds to the answer, which the types of Node leave out.
const isRead = (value: unknown): value is { buffer: Buffer; engine: Gunzip } =>
  typeof value === "object" &&
  value !== null &&
  "buffer" in value &&
  "engine" in value;

const unpacked = (packed: Uint8Array, caps: TarCaps): Buffer => {
  if (packed.length > caps.packed) {
    stop("big");
  }
  // Each entry takes a header, and its bytes go up to a whole block.
  const most = caps.total + (caps.entries * 2 + 2) * BLOCK;
  try {
    const read: unknown = gunzipSync(packed, {
      info: true,
      maxOutputLength: most,
    });
    // It passes over what comes after its end, and another reader may not.
    return isRead(read) && read.engine.bytesWritten === packed.length
      ? read.buffer
      : stop("broken");
  } catch (error) {
    if (error instanceof TarError) {
      throw error;
    }
    const big =
      error instanceof Error &&
      "code" in error &&
      error.code === "ERR_BUFFER_TOO_LARGE";
    return stop(big ? "big" : "broken");
  }
};

const decoded = (bytes: Uint8Array): string => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return stop("broken");
  }
};
// A field of the header, which ends at its first empty byte.
const textIn = (bytes: Uint8Array): string => {
  const end = bytes.indexOf(0);
  return decoded(end === -1 ? bytes : bytes.subarray(0, end));
};

// A size is written in octal. The other way, for more than 8 GB, is none of a
// package of texts.
const octal = (bytes: Uint8Array): number => {
  const digits = /^ *(?<n>[0-7]{1,11}) *$/u.exec(textIn(bytes))?.groups?.n;
  return digits === undefined ? stop("broken") : Number.parseInt(digits, 8);
};

interface Header {
  name: string;
  size: number;
  type: string;
}

const headerOf = (block: Buffer): Header => {
  let sum = 0;
  for (const [i, byte] of block.entries()) {
    sum += i >= CHECKSUM.start && i < CHECKSUM.end ? 32 : byte;
  }
  if (sum !== octal(block.subarray(CHECKSUM.start, CHECKSUM.end))) {
    stop("broken");
  }
  const posix = block.toString("latin1", 257, 263) === "ustar\0";
  const prefix = posix ? textIn(block.subarray(345, 500)) : "";
  const name = textIn(block.subarray(0, 100));
  return {
    name: prefix === "" ? name : `${prefix}/${name}`,
    size: octal(block.subarray(124, 136)),
    type: block.toString("latin1", 156, 157),
  };
};

// A long name, or one with an accent, comes in an entry of its own before the one
// it names, as "<length> path=<name>\n". Only the name matters here. A size there
// would make two readers see two different files.
const longName = (bytes: Buffer): string | undefined => {
  let name: string | undefined;
  let at = 0;
  while (at < bytes.length) {
    const space = bytes.indexOf(32, at);
    const digits = bytes.toString("latin1", at, Math.max(at, space));
    // Written any other way, another reader would take it for another length.
    const length = /^[1-9]\d{0,8}$/u.test(digits) ? Number(digits) : 0;
    const end = at + length;
    if (end <= space || end > bytes.length || bytes[end - 1] !== 10) {
      stop("broken");
    }
    const [key = "", ...value] = decoded(
      bytes.subarray(space + 1, end - 1)
    ).split("=");
    if (key === "size") {
      stop("broken");
    }
    if (key === "path") {
      name = value.join("=");
    }
    at = end;
  }
  return name;
};

// A path inside a package: each step has a name, and none goes up, out or to a drive.
export const isPlainPath = (path: string): boolean =>
  !/^[A-Za-z]:|[\\\p{Cc}]/u.test(path) &&
  path.split("/").every((step) => !["", ".", ".."].includes(step));

// Some systems take two such names for the same file, and then one hides the other.
export const samePath = (path: string): string =>
  path.normalize("NFC").toLowerCase();

const isEmpty = (bytes: Uint8Array): boolean =>
  bytes.every((byte) => byte === 0);

// The name of a file, or nothing for a folder. One with a size has something that
// other readers would show.
const fileNamed = (
  name: string,
  { size, type }: Header
): string | undefined => {
  const folder = type === "5" || (type === "\0" && name.endsWith("/"));
  const kept = folder || type === "0" || type === "\0";
  const path = folder ? name.replace(/\/$/u, "") : name;
  if (
    !kept ||
    (folder && size > 0) ||
    path.length > PATH_CHARS ||
    !isPlainPath(path)
  ) {
    stop("unsafe");
  }
  return folder ? undefined : name;
};

// Its files, by their names. Throws a TarError.
export function filesInTgz(
  packed: Uint8Array,
  caps: TarCaps
): Map<string, Uint8Array> {
  const tar = unpacked(packed, caps);
  const files = new Map<string, Uint8Array>();
  const seen = new Set<string>();
  let at = 0;
  let entries = 0;
  let total = 0;
  let long: string | undefined;
  while (at + BLOCK <= tar.length) {
    const block = tar.subarray(at, at + BLOCK);
    if (isEmpty(block)) {
      // The end. Anything after it would be there for no one to see.
      return long === undefined && isEmpty(tar.subarray(at))
        ? files
        : stop("broken");
    }
    const header = headerOf(block);
    const { name: short, size, type } = header;
    const start = at + BLOCK;
    entries += 1;
    total += size;
    if (entries > caps.entries || size > caps.file || total > caps.total) {
      stop("big");
    }
    if (start + size > tar.length) {
      stop("broken");
    }
    const bytes = tar.subarray(start, start + size);
    at = start + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "x") {
      long = longName(bytes) ?? long;
      continue;
    }
    const name = fileNamed(long ?? short, header);
    long = undefined;
    if (name !== undefined) {
      const same = samePath(name);
      if (seen.has(same)) {
        stop("unsafe");
      }
      seen.add(same);
      files.set(name, bytes);
    }
  }
  return stop("broken");
}
