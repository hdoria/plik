// A file of the panel's own, as JSON: whole or not at all, and only for the
// user the panel runs as. One that can't be read is an error, and never the
// same as none: what it said of who may come in would be forgotten.
import { randomBytes } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

export class KeptError extends Error {
  override name = "KeptError";
  // It was read, and isn't what the panel wrote: only such a one may be put
  // aside. One that can't be read now may be good, and is there on the next try.
  readonly isDamaged: boolean;

  constructor(message: string, isDamaged: boolean) {
    super(message);
    this.isDamaged = isDamaged;
  }
}

// "ENOSPC", and never the whole error: it has the path, and could have more.
export function codeOf(error: unknown): string {
  const code =
    error instanceof Error && "code" in error ? String(error.code) : "";
  return /^[A-Z][A-Z0-9_]{1,60}$/u.test(code) ? code : "it failed";
}

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

export function kept(file: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, "utf-8");
  } catch (error) {
    if (isMissing(error)) {
      return undefined;
    }
    throw new KeptError(`${path.basename(file)} can't be read`, false);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new KeptError(`${path.basename(file)} is damaged`, true);
  }
}

export function keep(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { mode: 0o700, recursive: true });
  const beside = `${file}.${randomBytes(6).toString("hex")}`;
  try {
    const fd = openSync(beside, "wx", 0o600);
    try {
      writeFileSync(fd, `${JSON.stringify(value)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(beside, file);
  } catch (error) {
    rmSync(beside, { force: true });
    throw error;
  }
}
