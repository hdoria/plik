// The link's side of the way out of a box (docs/adr/0016): it hands over what
// the code sends and says what may go. The other side (out.ts) reads what
// anyone on the internet wrote, so the link believes nothing it says: it waits
// only so long, and counts and paces by itself (way-out.ts).
import type { Socket } from "node:net";
import path from "node:path";

import { BoxError } from "./box-error.ts";
import { doorAt, foldersIn, tell } from "./door.ts";
import type { Door } from "./door.ts";
import { ANSWER_LINE, WENT } from "./out-protocol.ts";
import type { OutRequest, Range, Went } from "./out-protocol.ts";
import type { BoxKind } from "./protocol.ts";

const SHORT_MS = 10_000;
// To hear whether one is ready, from what does nothing else. Someone waits.
const READY_MS = 2000;
// To look a name up and to connect to the place, which has ten of them.
const GO_MS = 25_000;
// To end it and see that nothing of it is left (ending.ts).
const END_MS = 10_000;
// Docker waits twice as long before each start, up to a minute, of a container
// that keeps ending sooner than ten seconds after it started. So one is given to
// an environment only once it would not count as that, however soon it ends.
const LEAST_MS = 11_000;
// Calls it may be told to let go of at once, while it says nothing back.
const MOST_DROPS = 8;

// A call of the code's that was read, and where it wants to go.
export interface Read {
  host: string;
  line: Socket;
  port: number;
}

export class Out {
  readonly kind: BoxKind;
  readonly name: string;
  private readonly door: Door;
  // Of who ends it (ender.ts), which can't be taken over with it.
  private readonly ender: Door;
  // new: it has served nobody. unknown: it may have, so it is ended before it
  // serves anyone.
  private state: "new" | "unknown" | "used" = "unknown";
  private renewing: Promise<boolean> | undefined;
  // The connection it serves an environment as long as.
  private lease: { env: string; link: Socket } | undefined;
  private dropping = 0;

  constructor(kind: BoxKind, name: string, door: Door, ender: Door) {
    this.kind = kind;
    this.name = name;
    this.door = door;
    this.ender = ender;
  }

  private async tell(
    request: OutRequest,
    ms: number,
    o: Parameters<typeof tell>[3] = {}
  ): Promise<Record<string, unknown>> {
    return await tell(this.door, request, ms, { ...o, most: ANSWER_LINE });
  }

  // Whether there is one, in use or not, and who ends it.
  async isThere(): Promise<boolean> {
    try {
      const look = { op: "look" } as const;
      await tell(this.ender, look, SHORT_MS, { most: ANSWER_LINE });
      await this.tell(look, SHORT_MS);
      return true;
    } catch {
      return false;
    }
  }

  // Whether nothing is left of one that served an environment before. False:
  // nobody can say, and it serves no other. One in use stays as it is.
  async renewed(): Promise<boolean> {
    if (this.state !== "unknown") {
      return true;
    }
    this.renewing ??= this.renew();
    return await this.renewing;
  }

  private async renew(): Promise<boolean> {
    try {
      await tell(this.ender, { op: "end" }, END_MS, { most: ANSWER_LINE });
      this.state = "new";
      return true;
    } catch {
      return false;
    } finally {
      this.renewing = undefined;
    }
  }

  private isNew(): boolean {
    return this.state === "new";
  }

  // Whether it may be given to an environment now. Who ends it says for how long
  // it has been up, by the kernel's clock, whatever ended the one before. It
  // answers soon: one that has to be ended first is not ready.
  async isReady(): Promise<boolean> {
    if (!this.isNew()) {
      void this.renewed();
      return false;
    }
    try {
      const look = { op: "look" } as const;
      const o = { most: ANSWER_LINE };
      const { upMs } = await tell(this.ender, look, READY_MS, o);
      return typeof upMs === "number" && upMs >= LEAST_MS;
    } catch {
      return false;
    }
  }

  async open(env: string): Promise<void> {
    if (this.state === "used") {
      throw new BoxError("taken");
    }
    await this.renewed();
    // It may have been given to another since it was asked.
    if (!(await this.isReady()) || !this.isNew()) {
      throw new BoxError("away");
    }
    this.state = "used";
    try {
      await this.lend(env);
    } catch (error) {
      // Nobody was there to hear it: it is still on its way back.
      const isAway = error instanceof BoxError && error.code === "away";
      this.state = isAway ? "new" : "unknown";
      throw error;
    }
  }

  private async lend(env: string): Promise<void> {
    await this.tell({ env, op: "open" }, SHORT_MS, {
      hand: (link) => {
        this.lease = { env, link };
        const stop = (): void => {
          link.destroy();
        };
        // It has nothing more to say here, and reading that would cost as much
        // as it likes.
        link.once("end", stop).on("data", stop);
      },
    });
  }

  // It is ended, with all it had open, and comes back as it was made. When who
  // ends it doesn't answer, that is asked again before it serves anyone.
  close(env: string): void {
    if (this.lease?.env === env) {
      this.lease.link.destroy();
      this.lease = undefined;
      this.state = "unknown";
      void this.renewed();
    }
  }

  // Hands over what the call says, from its first byte. invalid: it isn't a
  // request. timeout: it didn't say it all in time. signal: nobody waits for it.
  async read(
    env: string,
    id: string,
    call: Socket,
    ms: number,
    signal?: AbortSignal
  ): Promise<Read> {
    let line: Socket | undefined;
    const { host, port } = await this.tell({ env, id, op: "read" }, ms, {
      data: call,
      hand: (link) => {
        line = link;
      },
      signal,
    });
    if (
      line === undefined ||
      typeof host !== "string" ||
      typeof port !== "number"
    ) {
      line?.destroy();
      throw new BoxError("broken");
    }
    return { host, line, port };
  }

  async go(
    env: string,
    id: string,
    kept: Range[],
    signal?: AbortSignal
  ): Promise<Went> {
    const request = { env, id, kept, op: "go" } as const;
    const said = await this.tell(request, GO_MS, { signal });
    const went = WENT.find((one) => one === said.went);
    if (went === undefined) {
      throw new BoxError("broken");
    }
    return went;
  }

  // Never waited for: it ends with the environment at the latest. One that
  // doesn't listen isn't told of more. It finds out by itself, a bit later,
  // since the call's own line is gone too.
  drop(env: string, id: string): void {
    if (this.dropping < MOST_DROPS) {
      this.dropping += 1;
      void this.dropped(env, id);
    }
  }

  private async dropped(env: string, id: string): Promise<void> {
    try {
      await this.tell({ env, id, op: "drop" }, SHORT_MS);
    } catch {
      // It may have ended.
    } finally {
      this.dropping -= 1;
    }
  }
}

// What the rest of the link uses of one.
export type AnyOut = Pick<
  Out,
  | "close"
  | "drop"
  | "go"
  | "isReady"
  | "isThere"
  | "kind"
  | "name"
  | "open"
  | "read"
  | "renewed"
>;

// The ones mounted under `root`, each at <kind>/<name>/out.sock, as its box is,
// and who ends each at the same place under `enders`.
export const outsAt = (root: string, enders: string): Out[] =>
  foldersIn(root).map(
    ({ at, kind, name }) =>
      new Out(
        kind,
        name,
        doorAt(path.join(at, "out.sock")),
        doorAt(path.join(enders, kind, name, "end.sock"))
      )
  );
