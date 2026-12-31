// The link's side of a box (docs/adr/0016): it opens an environment in one,
// runs commands there and moves files in and out. Whatever a box answers may
// have been written by the code it ran, so it is checked and bounded here too.
import type { Socket } from "node:net";
import path from "node:path";
import { Readable } from "node:stream";
import type { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { BoxError } from "./box-error.ts";
import { Sealed } from "./desk/package.ts";
import { doorAt, foldersIn, hasDoor, tell } from "./door.ts";
import type { Door } from "./door.ts";
import { BOX_LIMITS, Counted, ranOf } from "./protocol.ts";
import type { BoxKind, BoxRequest, Ran } from "./protocol.ts";

// What a call may take past the time the box itself gives it.
const GRACE_MS = 10_000;
const SHORT_MS = 10_000;
const FILE_MS = 60_000;
const PROBE_MS = 15_000;

export class Box {
  readonly kind: BoxKind;
  readonly name: string;
  private readonly at: string;
  private readonly door: Door;
  // The connection an environment lasts as long as.
  private lease: { env: string; link: Socket } | undefined;

  constructor(kind: BoxKind, name: string, socket: string) {
    this.kind = kind;
    this.name = name;
    this.at = socket;
    this.door = doorAt(socket);
  }

  // Whether the box is closed is not known here: openClosed (closed.ts) is how
  // an environment is opened for an agent.
  async open(env: string, lifeMs: number, network = false): Promise<void> {
    const request = { env, lifeMs, op: "open" } as const;
    await tell(
      this.door,
      network ? { ...request, network } : request,
      SHORT_MS,
      {
        hand: (link) => {
          this.lease = { env, link };
          const stop = (): void => {
            link.destroy();
          };
          // The box ended first, and its half of the connection is not enough
          // to close this one. Or it says what nobody asked for.
          link.once("end", stop).on("data", stop);
        },
        // One that is ending hangs up on whoever had just come, and is on its
        // way back. Whatever it did open ended with this connection (holder.ts),
        // so asking again never leaves two.
        unanswered: "away",
      }
    );
  }

  // A line to what the code sends out, once it does. Whoever gets it ends it.
  async out(env: string, signal: AbortSignal): Promise<Socket> {
    return await this.lineTo({ env, op: "out" }, BOX_LIMITS.lifeMs, signal);
  }

  // A line to what goes by that name in the box. Whoever gets it ends it.
  async attach(env: string, to: string): Promise<Socket> {
    return await this.lineTo({ env, op: "attach", to }, SHORT_MS);
  }

  // The desktop is this turn's and nobody else's. When this fails, whatever is
  // on it is nobody's: the environment has to end.
  async pass(env: string, turn: number, fresh: boolean): Promise<void> {
    await tell(this.door, { env, fresh, op: "pass", turn }, BOX_LIMITS.passMs);
  }

  // What the check of a desktop finds. Any other runs it as a command.
  async probe(env: string): Promise<unknown> {
    const { found } = await tell(
      this.door,
      { env, op: "probe" },
      PROBE_MS + GRACE_MS
    );
    return found;
  }

  // Whether something was ever started there. A company that starts no desktop
  // still has its folder, with nothing in it.
  isThere(): boolean {
    return this.kind === "code" || hasDoor(this.at);
  }

  // Ends with everything the command started, also when `signal` stops it.
  async run(
    env: string,
    o: {
      command: string;
      output?: number;
      signal?: AbortSignal;
      timeoutMs: number;
    }
  ): Promise<Ran> {
    const { command, output = BOX_LIMITS.output, signal, timeoutMs } = o;
    const said = await tell(
      this.door,
      { command, env, op: "run", output, timeoutMs },
      timeoutMs + GRACE_MS,
      { signal }
    );
    const ran = ranOf(said.ran, output);
    if (ran === undefined) {
      throw new BoxError("broken");
    }
    return ran;
  }

  async put(env: string, to: string, data: Uint8Array): Promise<void> {
    if (data.length > BOX_LIMITS.file) {
      throw new BoxError("too-big");
    }
    await tell(
      this.door,
      { env, op: "put", path: to, size: data.length },
      FILE_MS + GRACE_MS,
      { data: Readable.from([data]) }
    );
  }

  async get(
    env: string,
    from: string,
    most: number = BOX_LIMITS.file
  ): Promise<Buffer<ArrayBuffer>> {
    let file: Buffer<ArrayBuffer> | undefined;
    await tell(
      this.door,
      { env, most, op: "get", path: from },
      FILE_MS + GRACE_MS,
      {
        rest: async (said, link) => {
          const { size } = said;
          if (typeof size !== "number" || !(size >= 0 && size <= most)) {
            throw new BoxError("broken");
          }
          const counted = new Counted(size);
          // Held once: the link has little memory and more than one box.
          const whole = Buffer.alloc(size);
          let at = 0;
          counted.on("data", (part: Buffer) => {
            at += part.copy(whole, at);
          });
          await pipeline(link, counted);
          file = counted.left === 0 ? whole : undefined;
        },
      }
    );
    if (file === undefined) {
      throw new BoxError("broken");
    }
    return file;
  }

  // The person's files, whole or not at all: it rejects when anything of them
  // didn't come as the box said, and what was written is of no use. How many
  // bytes they are, all in all.
  async keep(
    env: string,
    to: Writable,
    { ends, most = BOX_LIMITS.kept }: { ends: boolean; most?: number }
  ): Promise<number> {
    let size = 0;
    await tell(
      this.door,
      { ends, env, most, op: "keep" },
      BOX_LIMITS.passMs + BOX_LIMITS.keepMs + GRACE_MS,
      {
        rest: async (said, link) => {
          size = typeof said.size === "number" ? said.size : 0;
          if (!(size > 0 && size <= most)) {
            throw new BoxError("broken");
          }
          await pipeline(link, new Sealed(size), to);
        },
      }
    );
    return size;
  }

  // What was kept, before the desktop is anybody's. When this fails, the
  // environment has to end.
  async bring(env: string, from: Readable, size: number): Promise<void> {
    await tell(
      this.door,
      { env, op: "bring", size },
      BOX_LIMITS.keepMs + GRACE_MS,
      { data: from }
    );
  }

  // The box exits, and comes back empty.
  async close(env: string): Promise<void> {
    try {
      await tell(this.door, { env, op: "close" }, SHORT_MS);
    } finally {
      // Ends it even when the box didn't answer, but never another one's.
      if (this.lease?.env === env) {
        this.lease.link.destroy();
      }
    }
  }

  private async lineTo(
    request: BoxRequest,
    ms: number,
    signal?: AbortSignal
  ): Promise<Socket> {
    let line: Socket | undefined;
    await tell(this.door, request, ms, {
      hand: (link) => {
        line = link;
      },
      signal,
    });
    if (line === undefined) {
      throw new BoxError("broken");
    }
    return line;
  }
}

// What the rest of the link uses of a box.
export type AnyBox = Pick<
  Box,
  | "attach"
  | "bring"
  | "close"
  | "get"
  | "isThere"
  | "keep"
  | "kind"
  | "name"
  | "open"
  | "out"
  | "pass"
  | "probe"
  | "put"
  | "run"
>;

// The boxes mounted under `root`, each at <kind>/<name>/box.sock.
export const boxesAt = (root: string): Box[] =>
  foldersIn(root).map(
    ({ at, kind, name }) => new Box(kind, name, path.join(at, "box.sock"))
  );
