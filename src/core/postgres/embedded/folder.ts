// The folder of an embedded database: whose it is while it's open, and which PostgreSQL wrote it. PGlite looks at
// neither, and two processes on one folder, or another version's files, would ruin what is in it.
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";

// Of the PostgreSQL in the PGlite this project pins (test/embedded-database.test.ts holds the two together).
export const POSTGRES_MAJOR = "18";

// A process may have as few as 256 files open.
const SYNCED_AT_ONCE = 16;

type FolderRefusal = "in-use" | "not-a-database" | "version";

export class FolderError extends Error {
  override name = "FolderError";
  readonly reason: FolderRefusal;

  constructor(reason: FolderRefusal, message: string, options?: ErrorOptions) {
    super(message, options);
    this.reason = reason;
  }
}

// Two ways to write one folder (a link, a relative path) are one folder.
export function realFolder(folder: string): string {
  const asked = path.resolve(folder);
  mkdirSync(path.dirname(asked), { mode: 0o700, recursive: true });
  return existsSync(asked)
    ? realpathSync(asked)
    : path.join(realpathSync(path.dirname(asked)), path.basename(asked));
}

const isCode = (error: unknown, codes: readonly string[]): boolean =>
  error instanceof Error &&
  "code" in error &&
  codes.includes(String(error.code));

function inUse(file: string): FolderError {
  let who = "another process";
  try {
    const pid = readFileSync(file, "utf-8").trim();
    who = /^\d+$/u.test(pid) ? `process ${pid}` : who;
  } catch {
    // Windows lets nobody else read it.
  }
  return new FolderError(
    "in-use",
    `The database folder is already open in ${who}. Close it first`
  );
}

// Node has no name for these: open the file only if nobody else has it open so. macOS (sys/fcntl.h) says it at once
// with O_NONBLOCK. Windows is libuv's UV_FS_O_EXLOCK.
const EXCLUSIVE: Partial<Record<NodeJS.Platform, number>> = {
  // oxlint-disable-next-line eslint/no-bitwise -- flags of a file are bits
  darwin: 0x20 | constants.O_NONBLOCK,
  win32: 0x10_00_00_00,
};

// The folder for this process alone, until it gives it back or ends, however it ends: the system itself keeps the
// lock. It is beside the folder, since what is inside it is PostgreSQL's.
export async function lockFolder(folder: string): Promise<() => void> {
  const file = `${folder}.lock`;
  const exclusive = EXCLUSIVE[process.platform];
  // oxlint-disable-next-line eslint/no-bitwise -- flags of a file are bits
  const flags = constants.O_RDWR | constants.O_CREAT;
  let fd: number;
  try {
    // oxlint-disable-next-line eslint/no-bitwise -- flags of a file are bits
    fd = openSync(file, flags | (exclusive ?? 0), 0o600);
  } catch (error) {
    throw isCode(error, ["EAGAIN", "EBUSY"]) ? inUse(file) : error;
  }
  let unlock = (): void => {
    closeSync(fd);
  };
  if (exclusive === undefined) {
    // Linux has no such flag. A name in its own list of sockets, which is no file, goes with the process as well.
    const name = createHash("sha256").update(folder).digest("hex");
    const taken = createServer().unref();
    try {
      taken.listen(`\0plik-database-${name}`);
      await once(taken, "listening");
    } catch (error) {
      closeSync(fd);
      throw isCode(error, ["EADDRINUSE"]) ? inUse(file) : error;
    }
    unlock = () => {
      taken.close();
      closeSync(fd);
    };
  }
  ftruncateSync(fd);
  writeSync(fd, `${process.pid}\n`, 0);
  return unlock;
}

// Whether there is a database in the folder. Refuses another version's before anything opens it.
export function hasDatabase(folder: string): boolean {
  const mark = path.join(folder, "PG_VERSION");
  if (!existsSync(mark)) {
    return false;
  }
  const wrote = readFileSync(mark, "utf-8").trim();
  if (wrote !== POSTGRES_MAJOR) {
    throw new FolderError(
      "version",
      `The database folder was written by PostgreSQL ${wrote}, and this version runs PostgreSQL ${POSTGRES_MAJOR}`
    );
  }
  // PGlite writes files anyone may read. As in PostgreSQL, nobody else on the computer gets to them.
  chmodSync(folder, 0o700);
  return true;
}

// Windows syncs no folder.
async function syncPath(at: string, isFolder: boolean): Promise<void> {
  if (isFolder && process.platform === "win32") {
    return;
  }
  const file = await open(at, isFolder ? "r" : "r+");
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

// PGlite makes most of a new database without asking for any of it to be on the disk. There are about a thousand
// files, and a Mac takes 5 ms for each when they are asked for one after the other.
async function syncAll(folder: string): Promise<void> {
  const rest = readdirSync(folder, { recursive: true, withFileTypes: true });
  const some = async (): Promise<void> => {
    const entry = rest.pop();
    if (entry === undefined) {
      return;
    }
    if (entry.isFile() || entry.isDirectory()) {
      const at = path.join(entry.parentPath, entry.name);
      await syncPath(at, entry.isDirectory());
    }
    await some();
  };
  await Promise.all(Array.from({ length: SYNCED_AT_ONCE }, some));
  await syncPath(folder, true);
}

// What `make` leaves in the folder it is given takes the place of `folder`. The lock is held, so an unfinished one from
// before is nobody's.
export async function putInPlace(
  folder: string,
  make: (making: string) => Promise<void>,
  sync = true
): Promise<void> {
  const making = `${folder}.making`;
  if (existsSync(folder)) {
    // An empty one is in the way. Anything else in it is someone's, and `rmdir` refuses it.
    try {
      rmdirSync(folder);
    } catch (error) {
      throw new FolderError(
        "not-a-database",
        `The database folder ${folder} has something in it that is not a database`,
        { cause: error }
      );
    }
  }
  rmSync(making, { force: true, recursive: true });
  mkdirSync(making, { mode: 0o700 });
  await make(making);
  if (sync) {
    await syncAll(making);
  }
  renameSync(making, folder);
  if (sync) {
    await syncPath(path.dirname(folder), true);
  }
}
