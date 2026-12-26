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
// To look a name up and to connect to the place, which has ten of them.
const GO_MS = 25_000;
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
  // The connection it serves an environment as long as.
  private lease: { env: string; link: Socket } | undefined;
  private dropping = 0;

  constructor(kind: BoxKind, name: string, door: Door) {
    this.kind = kind;
    this.name = name;
    this.door = door;
  }

  private async tell(
    request: OutRequest,
    ms: number,
    o: Parameters<typeof tell>[3] = {}
  ): Promise<Record<string, unknown>> {
    return await tell(this.door, request, ms, { ...o, most: ANSWER_LINE });
  }

  // Whether there is one, in use or not.
  async isThere(): Promise<boolean> {
    try {
      await this.tell({ op: "look" }, SHORT_MS);
      return true;
    } catch {
      return false;
    }
  }

  async open(env: string): Promise<void> {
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

  // It exits, with all it had open, and comes back as it was made. One that was
  // taken over may not: see docs/agent-computers.md.
  close(env: string): void {
    if (this.lease?.env === env) {
      this.lease.link.destroy();
      this.lease = undefined;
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
  "close" | "drop" | "go" | "isThere" | "kind" | "name" | "open" | "read"
>;

// The ones mounted under `root`, each at <kind>/<name>/out.sock, as its box is.
export const outsAt = (root: string): Out[] =>
  foldersIn(root).map(
    ({ at, kind, name }) =>
      new Out(kind, name, doorAt(path.join(at, "out.sock")))
  );
