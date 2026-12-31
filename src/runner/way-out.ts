// The way out of a box whose environment was given a network (docs/adr/0016), on
// the link's side. The box has none: what its code sends to a proxy comes here,
// over calls this side left waiting in the box, and goes on to a container of
// its own (out.ts), which reads it and connects. That one meets what anyone on
// the internet wrote, so it has no key, and nothing here waits for it for long
// or counts by what it says.
//
// Every connection asks the server first, which knows who may and where.
import { randomUUID } from "node:crypto";
import type { Socket } from "node:net";
import { finished, pipeline } from "node:stream/promises";
import { setImmediate as tick } from "node:timers/promises";

import { BoxError } from "./box-error.ts";
import { plainName } from "./kept.ts";
import type { KeptFrom } from "./kept.ts";
import type { AnyOut, Read } from "./outs.ts";
import type { BoxKind } from "./protocol.ts";
import { bareName, placeUrl, REFUSED_TOLD } from "./wire.ts";
import type { Refused, RefusedFor } from "./wire.ts";

export interface WayOutOptions {
  // Whether the server lets the code go there. Rejects when it doesn't say.
  ask: (host: string, port: number) => Promise<RefusedFor | "yes">;
  // A call of the code's, once there is one.
  call: (signal: AbortSignal) => Promise<Socket>;
  env: string;
  // What the code is kept from besides what isn't of the internet: the server's
  // names and addresses, and those that whoever runs the link named.
  kept: () => Promise<KeptFrom>;
  out: Pick<AnyOut, "drop" | "go" | "kind" | "read">;
  // For tests: how long the head of a request may take, how long a call may say
  // nothing, before and after the site has said it all, and the most bytes.
  halfMs?: number;
  headMs?: number;
  idleMs?: number;
  most?: number;
}

// Of an environment, by the kind of its box. asked: questions the server has at
// once. A script may try places as fast as it can, and with every box doing so
// the link still has to get through (WIRE.requests). calls: all there may be at
// once.
const AT_ONCE: Record<BoxKind, { asked: number; calls: number }> = {
  code: { asked: 2, calls: 32 },
  // It has no way out yet (docs/adr/0021).
  desk: { asked: 0, calls: 0 },
};
// Calls left waiting in the box.
const SPARE = 4;
// Each question takes one of its places for at least this long, and each call
// one of its own, whatever it is for.
const PACE_MS = 100;
const AGAIN_MS = 500;
// For the whole head of a request, from when its call came.
const HEAD_MS = 10_000;
// A call where neither side says anything.
const IDLE_MS = 5 * 60_000;
// Both ways together, for as long as the environment lasts.
const MOST_BYTES = 1024 * 1024 * 1024;
const COUNT_MS = 100;
// The same, once the site has said it all.
const HALF_MS = 10_000;
// For whoever called to read the last of it.
const LINGER_MS = 500;
// Of a call: what goes each way takes a few more than Node warns about.
const LISTENERS = 20;

// refused: told to whoever wrote the script. failed: as any site may.
type Way = "failed" | "open" | "refused";

const STATUS = {
  failed: "502 Bad Gateway",
  refused: "403 Forbidden",
  unread: "400 Bad Request",
} as const;

const say = (call: Socket, why: keyof typeof STATUS): void => {
  call.end(
    `HTTP/1.1 ${STATUS[why]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`
  );
};

// Nothing is said of one that was under way, or that never said it all.
const giveUp = (
  error: unknown,
  line: Socket | undefined,
  call: Socket
): void => {
  const why = error instanceof BoxError ? error.code : "broken";
  if (line !== undefined || why === "timeout") {
    line?.destroy();
    call.destroy();
  } else {
    say(call, why === "invalid" ? "unread" : "failed");
  }
};

const cut = (calls: Set<Socket>): void => {
  for (const one of calls) {
    one.destroy();
  }
};

export class WayOut {
  private readonly o: WayOutOptions;
  private readonly over = new AbortController();
  private readonly atOnce: { asked: number; calls: number };
  private readonly calls = new Set<Socket>();
  // Of those, the ones that were let go somewhere.
  private readonly led = new Set<Socket>();
  private waiting = 0;
  // Places of calls that were over sooner than one may be.
  private resting = 0;
  private asking = 0;
  private readonly turns: (() => void)[] = [];
  private gone = 0;
  private spent = false;
  private readonly refused = new Map<string, RefusedFor>();
  private readonly counting: NodeJS.Timeout;

  constructor(o: WayOutOptions) {
    this.o = o;
    this.atOnce = AT_ONCE[o.out.kind];
    this.counting = setInterval(() => {
      if (this.isSpent()) {
        // Once: no other is led after this. Those that weren't are told why.
        clearInterval(this.counting);
        cut(this.led);
      }
    }, COUNT_MS);
    this.fill();
  }

  // What the code was kept from since this was last asked.
  told(): Refused[] {
    const all = [...this.refused].map(([place, why]) => ({ place, why }));
    this.refused.clear();
    return all.slice(0, REFUSED_TOLD);
  }

  end(): void {
    this.over.abort();
    clearInterval(this.counting);
    cut(this.calls);
  }

  // For good: a call that is cut no longer counts what it had still to take.
  private isSpent(): boolean {
    let bytes = this.gone;
    for (const { bytesRead, bytesWritten } of this.calls) {
      bytes += bytesRead + bytesWritten;
    }
    this.spent ||= bytes > (this.o.most ?? MOST_BYTES);
    return this.spent;
  }

  // ---------- the calls ----------

  private fill(): void {
    while (
      !this.over.signal.aborted &&
      this.waiting < SPARE &&
      this.waiting + this.resting + this.calls.size < this.atOnce.calls
    ) {
      this.waiting += 1;
      void this.wait();
    }
  }

  private async wait(): Promise<void> {
    try {
      const call = await this.o.call(this.over.signal);
      const from = Date.now();
      this.calls.add(call);
      call.setMaxListeners(LISTENERS);
      call.once("close", () => {
        this.calls.delete(call);
        this.led.delete(call);
        this.gone += call.bytesRead + call.bytesWritten;
        this.resting += 1;
        const rested = setTimeout(
          () => {
            this.resting -= 1;
            this.fill();
          },
          Math.max(0, PACE_MS - (Date.now() - from))
        );
        rested.unref();
      });
      call.on("error", () => {
        call.destroy();
      });
      if (this.over.signal.aborted) {
        call.destroy();
      } else {
        void this.serve(call);
      }
      this.waiting -= 1;
      this.fill();
    } catch {
      // The environment is ending, or the box is busy with something else.
      const again = setTimeout(() => {
        this.waiting -= 1;
        this.fill();
      }, AGAIN_MS);
      again.unref();
    }
  }

  // One request, and then the call is over. Nothing may be thrown from here: it
  // would end the link, and with it the environments of everyone else.
  private async serve(call: Socket): Promise<void> {
    const { env, out } = this.o;
    const id = randomUUID();
    let line: Socket | undefined;
    call.setTimeout(this.o.idleMs ?? IDLE_MS, () => {
      call.destroy();
    });
    const gone = new AbortController();
    call.once("close", () => {
      gone.abort();
      // The line doesn't end by itself, and the way out may be at the site
      // still, with nothing to tell it.
      line?.destroy();
      out.drop(env, id);
    });
    try {
      const head = this.o.headMs ?? HEAD_MS;
      const read = await out.read(env, id, call, head, gone.signal);
      ({ line } = read);
      const way = await this.way(id, read, call, gone.signal);
      if (way === "open") {
        // What the code says goes there since it was read, and goes on for as
        // long as it does once the site has said it all.
        await pipeline(line, call);
        call.setTimeout(this.o.halfMs ?? HALF_MS);
        await finished(line);
      } else {
        this.led.delete(call);
        say(call, way);
        line.destroy();
      }
    } catch (error) {
      giveUp(error, line, call);
    }
    call.unpipe();
    call.resume();
    const late = setTimeout(() => {
      call.destroy();
    }, LINGER_MS);
    late.unref();
  }

  // ---------- where it leads ----------

  private keptFrom(url: URL, why: RefusedFor): "refused" {
    if (this.refused.size < REFUSED_TOLD) {
      this.refused.set(url.host, why);
    }
    return "refused";
  }

  private async ask(
    host: string,
    port: number,
    call: Socket
  ): Promise<RefusedFor | "yes"> {
    if (this.turns.length >= this.atOnce.calls) {
      throw new Error("Too many wait to ask");
    }
    if (this.asking >= this.atOnce.asked) {
      // oxlint-disable-next-line promise/avoid-new -- given by the one before
      await new Promise<void>((resolve) => {
        this.turns.push(resolve);
      });
    } else {
      this.asking += 1;
    }
    const from = Date.now();
    try {
      // Whoever called may have gone while it waited. Nobody is reading from the
      // call, so it only tells its end when it is asked.
      call.read(0);
      await tick();
      if (this.over.signal.aborted || call.destroyed || call.readableEnded) {
        throw new Error("Nobody waits for it");
      }
      return await this.o.ask(host, port);
    } finally {
      const next = setTimeout(
        () => {
          this.pass();
        },
        Math.max(0, PACE_MS - (Date.now() - from))
      );
      next.unref();
    }
  }

  private pass(): void {
    const turn = this.turns.shift();
    if (turn === undefined) {
      this.asking -= 1;
    } else {
      turn();
    }
  }

  private async way(
    id: string,
    { host, port }: Read,
    call: Socket,
    signal: AbortSignal
  ): Promise<Way> {
    const url = placeUrl(host, port);
    if (url === undefined) {
      return "failed";
    }
    if (this.isSpent()) {
      return this.keptFrom(url, "much");
    }
    try {
      const said = await this.ask(host, port, call);
      if (said !== "yes") {
        return this.keptFrom(url, said);
      }
      const { names, ranges } = await this.o.kept();
      if (names.has(plainName(bareName(url)))) {
        return this.keptFrom(url, "inside");
      }
      // Too much may have been sent while it waited, and then nobody counts any
      // more. Nothing may come between this and its being led.
      if (this.isSpent()) {
        return this.keptFrom(url, "much");
      }
      this.led.add(call);
      const went = await this.o.out.go(this.o.env, id, ranges, signal);
      return went === "inside" ? this.keptFrom(url, went) : went;
    } catch {
      return "failed";
    }
  }
}
