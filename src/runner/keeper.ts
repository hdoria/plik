// Which environment has whose files, and when they are kept (docs/adr/0021, "A
// pasta guardada"). They are of one environment at a time, also while it is on
// its way out. The server says when to keep them, and the link does it by itself
// when one ends without that: the server may be gone.
import { BoxError } from "./box-error.ts";
import type { AnyBox } from "./boxes.ts";
import type { Erased, Store } from "./store.ts";
import { JobError } from "./wire.ts";
import type { Copy, Files, Mark, Owner, SaveRequest } from "./wire.ts";

interface Held {
  box: AnyBox | undefined;
  files: Files;
  // One thing at a time is asked of its box.
  last: Promise<unknown>;
  // They were kept for the last time.
  over: boolean;
  // Of the copy the link makes by itself.
  spare: Mark;
  // Somebody had it, so there may be something to keep.
  used: boolean;
}

const isSame = (a: Files, b: Files): boolean =>
  a.agent === b.agent && a.installation === b.installation;

// One after the other, whatever became of the one before.
async function after<T>(one: Held, act: () => Promise<T>): Promise<T> {
  const before = one.last;
  const own = (async (): Promise<T> => {
    await before;
    return await act();
  })();
  one.last = own.catch(() => {
    // Whoever asked for it hears so.
  });
  return await own;
}

export class Keeper {
  private readonly held = new Map<string, Held>();
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  // False: another environment still has them.
  claim(env: string, files: Files): boolean {
    if ([...this.held.values()].some((one) => isSame(one.files, files))) {
      return false;
    }
    this.held.set(env, {
      box: undefined,
      files,
      last: Promise.resolve(),
      over: false,
      spare: files.spare,
      used: false,
    });
    return true;
  }

  // Lets go of files that no box had.
  drop(env: string): void {
    if (this.held.get(env)?.box === undefined) {
      this.held.delete(env);
    }
  }

  async find(owner: Owner): Promise<Copy | undefined> {
    return await this.store.find(owner);
  }

  // Claimed before, so that no desktop has them or is still keeping them.
  async erase(
    env: string,
    which: { ids: readonly string[]; spoiled: boolean }
  ): Promise<Erased> {
    return await this.store.erase(this.of(env).files, which);
  }

  // Before a box is opened for them: that the copy here is the one the server
  // means, or that it means none and there is none.
  async expect(env: string): Promise<void> {
    const { files } = this.of(env);
    const kept = await this.store.find(files);
    if (kept?.id !== files.opens) {
      throw new JobError("another", kept);
    }
  }

  // Before anybody has the box. When it fails, the environment has to end, and
  // the copy is as it was.
  async bring(env: string, box: AnyBox): Promise<void> {
    const one = this.held.get(env);
    if (one === undefined) {
      return;
    }
    one.box = box;
    if (one.files.opens !== undefined) {
      await after(one, async () => {
        try {
          await this.store.take(one.files, async (from, size) => {
            await box.bring(env, from, size);
          });
        } catch (error) {
          // It came as it was written, and yet no desktop takes it.
          const isBad = error instanceof BoxError && error.code === "invalid";
          throw isBad ? new JobError("spoiled") : error;
        }
      });
    }
  }

  // Passes it on, or does whatever else its box takes no other request during.
  async pass(env: string, act: () => Promise<void>): Promise<void> {
    const one = this.held.get(env);
    if (one === undefined) {
      await act();
      return;
    }
    one.used = true;
    await after(one, act);
  }

  async save({ ends, env, mark, spare }: SaveRequest): Promise<Copy> {
    const one = this.held.get(env);
    if (one === undefined) {
      // It is open, without files to keep, and goes on.
      throw new JobError("invalid");
    }
    return await after(one, async () => {
      one.spare = spare;
      return await this.kept(env, one, mark, ends);
    });
  }

  // Undefined: there is nothing to wait for. Otherwise its box is still needed
  // until this is over, and it rejects when what changed was not kept.
  leave(env: string): Promise<void> | undefined {
    const one = this.held.get(env);
    if (one?.used === true) {
      return this.left(env, one);
    }
    // Without a box it is still looking for one, and drop is what ends that.
    if (one?.box !== undefined) {
      this.held.delete(env);
    }
    return undefined;
  }

  private async left(env: string, one: Held): Promise<void> {
    try {
      await after(one, async () => {
        if (!one.over) {
          await this.kept(env, one, one.spare, true);
        }
      });
    } finally {
      this.held.delete(env);
    }
  }

  private async kept(
    env: string,
    one: Held,
    mark: Mark,
    ends: boolean
  ): Promise<Copy> {
    const { box, files } = one;
    if (box === undefined || one.over) {
      throw new JobError("not-open");
    }
    const copy = await this.store.save(
      files,
      mark,
      async (to, most) => await box.keep(env, to, { ends, most })
    );
    // Not before: one that failed may go well when it is tried again.
    one.over = ends;
    return copy;
  }

  private of(env: string): Held {
    const one = this.held.get(env);
    if (one === undefined) {
      throw new JobError("not-open");
    }
    return one;
  }
}
