// The files of agents' desktops on the runner's own disk (docs/adr/0021, "A
// pasta guardada"): one file for each agent of an installation, with a line that
// says which copy it is and then the package its box gave. Only the link has
// this folder, and it reads nothing of a package but its digest.
import { open, readdir, rename, rm, statfs } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { BoxError } from "./box-error.ts";
import { PACKAGE, Sealed } from "./desk/package.ts";
import { BOX_LIMITS, isRecord, lineOf } from "./protocol.ts";
import { copyOf, JobError } from "./wire.ts";
import type { Copy, Mark, Owner } from "./wire.ts";

// Bytes its first line may have.
const HEAD = 1000;
// Bytes left for whatever else is on that disk, which may be the server's too.
const SPARE = 1024 * 1024 * 1024;
// Of one that isn't whole yet. No owner's id has this sign.
const NEW = "~new";

const nameOf = ({ agent, installation }: Owner): string =>
  `${installation}.${agent}`;

const isCode = (error: unknown, code: string): boolean =>
  isRecord(error) && error.code === code;

const problemOf = (error: unknown): BoxError | JobError => {
  if (error instanceof BoxError || error instanceof JobError) {
    return error;
  }
  return new JobError(isCode(error, "ENOSPC") ? "no-room" : "unkept");
};

const parsed = (line: string): unknown => {
  try {
    const said: unknown = JSON.parse(line);
    return said;
  } catch {
    return undefined;
  }
};

// Which copy it is, and where its package begins.
async function headOf(file: FileHandle): Promise<{ copy: Copy; from: number }> {
  const { size: all } = await file.stat();
  const head = Buffer.alloc(HEAD);
  await file.read(head, 0, HEAD, 0);
  const from = head.indexOf("\n") + 1;
  const said = parsed(head.toString("utf-8", 0, from));
  const copy = copyOf(isRecord(said) ? { ...said, size: all - from } : said);
  if (copy === undefined) {
    throw new JobError("spoiled");
  }
  return { copy, from };
}

// The streams a file makes by itself keep it from closing until they do, however
// they ended.
async function* bytesOf(
  file: FileHandle,
  from: number
): AsyncGenerator<Buffer> {
  for (let at = from; ;) {
    const part = Buffer.allocUnsafe(PACKAGE.part);
    // oxlint-disable-next-line no-await-in-loop -- one part after the other
    const { bytesRead } = await file.read(part, 0, part.length, at);
    if (bytesRead === 0) {
      return;
    }
    at += bytesRead;
    yield part.subarray(0, bytesRead);
  }
}

const wrote = async (
  file: FileHandle,
  part: Buffer,
  done: (error?: Error) => void
): Promise<void> => {
  try {
    await file.writeFile(part);
  } catch (error) {
    done(error instanceof Error ? error : new Error("It wasn't written"));
    return;
  }
  done();
};
const into = (file: FileHandle): Writable =>
  new Writable({
    write: (part: Buffer, _encoding, done) => {
      void wrote(file, part, done);
    },
  });

// A new file, whole and on the disk. How many bytes `fill` wrote after its head.
async function written(
  at: string,
  head: string,
  fill: (to: Writable) => Promise<number>
): Promise<number> {
  await rm(at, { force: true });
  const file = await open(at, "wx", 0o600);
  // Whoever fills it only says that it couldn't.
  let wrong: Error | undefined;
  try {
    await file.write(head);
    const to = into(file);
    to.once("error", (error) => {
      wrong = error;
    });
    const size = await fill(to);
    const { size: all } = await file.stat();
    if (all !== Buffer.byteLength(head) + size) {
      throw new Error("Not all of it is there");
    }
    await file.sync();
    return size;
  } catch (error) {
    throw wrong ?? error;
  } finally {
    await file.close();
  }
}

// kept: the copy that stayed.
export interface Erased {
  erased: boolean;
  kept?: Copy | undefined;
}

export class Store {
  private readonly folder: string;
  private readonly spare: number;

  constructor(folder: string, spare: number = SPARE) {
    this.folder = folder;
    this.spare = spare;
  }

  // Whether files can be kept there. What was being written when the link last
  // stopped goes.
  async isReady(): Promise<boolean> {
    try {
      const names = await readdir(this.folder);
      await Promise.all(
        names
          .filter((name) => name.endsWith(NEW))
          .map(async (name) => {
            await rm(path.join(this.folder, name));
          })
      );
      const probe = path.join(this.folder, `probe${NEW}`);
      const file = await open(probe, "wx", 0o600);
      await file.close();
      await rm(probe);
      return true;
    } catch {
      return false;
    }
  }

  // Undefined: nothing is kept of this one.
  async find(owner: Owner): Promise<Copy | undefined> {
    const file = await this.opened(owner);
    if (file === undefined) {
      return undefined;
    }
    try {
      const { copy } = await headOf(file);
      return copy;
    } finally {
      await file.close();
    }
  }

  // `fill` writes no more than `most` bytes, and says how many. What it wrote
  // takes the place of the copy before all at once, and only when it is whole
  // and on the disk. Whatever fails, that one is still there.
  async save(
    owner: Owner,
    { id, n }: Mark,
    fill: (to: Writable, most: number) => Promise<number>
  ): Promise<Copy> {
    const at = path.join(this.folder, nameOf(owner));
    const mark = { at: Date.now(), id, n };
    try {
      const most = Math.min(BOX_LIMITS.kept, await this.room());
      if (most <= 0) {
        throw new JobError("no-room");
      }
      const size = await written(`${at}${NEW}`, lineOf(mark), async (to) => {
        try {
          return await fill(to, most);
        } catch (error) {
          // It may have, but not here.
          const isDisk = most < BOX_LIMITS.kept && isCode(error, "too-big");
          throw isDisk ? new JobError("no-room") : error;
        }
      });
      await rename(`${at}${NEW}`, at);
      await this.settled();
      return { ...mark, size };
    } catch (error) {
      await rm(`${at}${NEW}`, { force: true }).catch(() => {
        // It goes when the link starts again.
      });
      throw problemOf(error);
    }
  }

  // Any other than these stays, and is what it says is there. spoiled: also one
  // that doesn't say which it is, which nobody could ask for by its id.
  async erase(
    owner: Owner,
    { ids, spoiled }: { ids: readonly string[]; spoiled: boolean }
  ): Promise<Erased> {
    try {
      const kept = await this.find(owner);
      if (kept === undefined || !ids.includes(kept.id)) {
        return { erased: false, kept };
      }
    } catch (error) {
      if (!(error instanceof JobError) || error.code !== "spoiled") {
        throw error;
      }
      if (!spoiled) {
        return { erased: false };
      }
    }
    try {
      await rm(path.join(this.folder, nameOf(owner)));
      await this.settled();
      return { erased: true };
    } catch (error) {
      throw problemOf(error);
    }
  }

  // Gives the package that was kept, once all of it was read and found to be it.
  async take(
    owner: Owner,
    give: (from: Readable, size: number) => Promise<void>
  ): Promise<void> {
    const file = await this.opened(owner);
    if (file === undefined) {
      throw new JobError("another");
    }
    try {
      const { copy, from } = await headOf(file);
      const parts = (): Readable =>
        Readable.from(bytesOf(file, from), { objectMode: false });
      try {
        const nowhere = new Writable({
          write: (_part, _encoding, done) => {
            done();
          },
        });
        await pipeline(parts(), new Sealed(copy.size), nowhere);
      } catch {
        throw new JobError("spoiled");
      }
      const again = parts();
      // Whoever takes it sees that it isn't whole.
      again.on("error", () => {
        // And the environment ends with that.
      });
      try {
        await give(again, copy.size);
      } finally {
        again.destroy();
      }
    } finally {
      await file.close();
    }
  }

  // Bytes a copy may have now, with the one before still there.
  private async room(): Promise<number> {
    const { bavail, bsize } = await statfs(this.folder);
    return bavail * bsize - this.spare;
  }

  // That one took the place of the other is on the disk too.
  private async settled(): Promise<void> {
    const folder = await open(this.folder, "r");
    try {
      await folder.sync();
    } finally {
      await folder.close();
    }
  }

  private async opened(owner: Owner): Promise<FileHandle | undefined> {
    try {
      return await open(path.join(this.folder, nameOf(owner)), "r");
    } catch (error) {
      if (isCode(error, "ENOENT")) {
        return undefined;
      }
      throw problemOf(error);
    }
  }
}
