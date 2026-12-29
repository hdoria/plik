// Holds the one that reads the windows (reader.ts), as another holds the hands
// (hands.ts). It is started when an agent first looks, so a desktop that only a
// person uses has none, and again after one that took too long: what that one says
// late would pass for the answer to what is asked next.
import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";

import { firstLine, isRecord, lineOf } from "../protocol.ts";
import { LOOK_LIMITS, lookOf, SECRETS, titledOf } from "./look.ts";
import type { Look, Secret, Titled } from "./look.ts";
import { PASSING } from "./passing.ts";
import type { Listed, Place, Under } from "./windows.ts";

// It has little to hold, and a tree that was made to be too much ends it.
const MEMORY = "--max-old-space-size=96";

export interface Seen {
  // Where the window in front is, with its frame.
  at: Place | undefined;
  look: Look;
  // The processes of the menu over the windows, and of the one in front.
  over: number | undefined;
  pid: number | undefined;
  secret: Secret;
}

export type Opened = Listed & Titled;

const isWhole = (v: unknown): v is number => Number.isSafeInteger(v);

const placeOf = (v: unknown): Place | undefined => {
  const { height, width, x, y } = isRecord(v) ? v : {};
  return isWhole(height) && isWhole(width) && isWhole(x) && isWhole(y)
    ? { height, width, x, y }
    : undefined;
};

const underOf = (v: unknown): Under | undefined => {
  const { at, isLoose, pid } = isRecord(v) ? v : {};
  const place = placeOf(at);
  return place !== undefined && typeof isLoose === "boolean" && isWhole(pid)
    ? { at: place, isLoose, pid }
    : undefined;
};

const openedOf = (v: unknown): Opened[] =>
  Array.isArray(v)
    ? v.flatMap((one: unknown) => {
        const { id, pid } = isRecord(one) ? one : {};
        const titled = titledOf(one);
        return isWhole(id) && isWhole(pid) && titled !== undefined
          ? [{ ...titled, id, pid }]
          : [];
      })
    : [];

export class Eyes {
  private reader: ChildProcessByStdio<Writable, Readable, null> | undefined;
  private last: Promise<unknown> = Promise.resolve();
  private readonly start: () => ChildProcessByStdio<Writable, Readable, null>;

  constructor(
    start = () =>
      spawn(process.execPath, [MEMORY, `${import.meta.dirname}/reader.ts`], {
        env: {},
        stdio: ["pipe", "pipe", "ignore"],
      })
  ) {
    this.start = start;
  }

  end(): void {
    this.reader?.kill("SIGKILL");
    this.reader = undefined;
  }

  async look(): Promise<Seen> {
    const said = await this.ask({ do: "look" });
    const {
      at,
      look: found,
      over,
      pid,
      secret: has,
    } = isRecord(said) ? said : {};
    const look = lookOf(found);
    const secret = SECRETS.find((one) => one === has);
    if (look === undefined || secret === undefined) {
      throw new Error("Not a look");
    }
    return {
      at: placeOf(at),
      look,
      over: isWhole(over) ? over : undefined,
      pid: isWhole(pid) ? pid : undefined,
      secret,
    };
  }

  async under(x: number, y: number): Promise<Under | undefined> {
    return underOf(await this.ask({ do: "under", x, y }));
  }

  async windows(): Promise<Opened[]> {
    return openedOf(await this.ask({ do: "windows" }));
  }

  // One at a time.
  private async ask(what: Record<string, unknown>): Promise<unknown> {
    const before = this.last;
    const own = (async (): Promise<unknown> => {
      try {
        await before;
      } catch {
        // Whoever asked for that one hears so.
      }
      return await this.answer(what);
    })();
    this.last = own.catch(() => {
      // As above.
    });
    return await own;
  }

  private async answer(what: Record<string, unknown>): Promise<unknown> {
    if (this.reader === undefined) {
      this.reader = this.start();
      this.reader.on("error", () => {
        // It says nothing then.
      });
      this.reader.stdin.on("error", () => {
        // As above.
      });
    }
    const { reader } = this;
    const late = setTimeout(() => {
      reader.kill("SIGKILL");
      reader.stdout.destroy();
    }, PASSING.eyesMs);
    try {
      reader.stdin.write(lineOf(what));
      const said: unknown = JSON.parse(
        await firstLine(reader.stdout, LOOK_LIMITS.size)
      );
      return said;
    } catch (error) {
      if (this.reader === reader) {
        this.end();
      }
      throw error;
    } finally {
      clearTimeout(late);
    }
  }
}
