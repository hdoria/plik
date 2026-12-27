// A live line between the server and a box (docs/adr/0021): bytes both ways,
// in order, for as long as the two want. It is a stream on each side, over one
// WebSocket, and this file is both ends of it: the link dials (live-dial.ts)
// and the server takes the call (src/server/runner-live.ts).
//
// Neither side may send more than the other said it has room for, since a
// WebSocket by itself has no way to say "wait". Binary messages carry the
// bytes. Text ones say how much room came back, and "0" only that this side is
// there. A line that ends says nothing of why: what passes here may be a
// password somebody typed.
import { Duplex } from "node:stream";

export const LIVE = {
  // How often each side says that it is there. Some proxies hang up on a line
  // that is quiet for a minute.
  beatMs: 15_000,
  // Bytes in one message.
  chunk: 64 * 1024,
  // What a message counts for besides its bytes. Each one held has a cost, and
  // whoever writes them may send a byte at a time.
  each: 512,
  // On one environment.
  lines: 8,
  // Silent for longer than this, the other side is gone.
  quietMs: 45_000,
  // What may be on its way, or waiting to be read, in each direction.
  room: 1024 * 1024,
} as const;

// It ended because its owner was done, and all that was sent before came.
const DONE = 1000;
const CUT = 4000;
const ROOM = /^\d{1,7}$/u;

// What the two WebSockets, Node's own and the server's, have in common.
export interface Wire {
  addEventListener: ((
    type: "close",
    heard: (event: { code: number }) => void
  ) => void) &
    ((type: "error", heard: () => void) => void) &
    ((type: "message", heard: (event: { data: unknown }) => void) => void);
  close: (code: number) => void;
  send: (data: string | Uint8Array<ArrayBuffer>) => void;
  // Ends the connection as it is, with whatever was on its way. Node's own has
  // none.
  terminate?: () => void;
}

const costOf = (bytes: number): number => bytes + LIVE.each;

export interface LiveTimes {
  beatMs?: number;
  quietMs?: number;
}

// Ending it ends the line for both sides, once what was written is sent. What
// the other side was still sending is lost, and whoever ends it reads on, or
// destroys it, to see it close. Destroying it cuts it at once. It never emits an
// error: a line that broke closes without having ended.
export class Live extends Duplex {
  private readonly beat: NodeJS.Timeout;
  // Came and was not read yet.
  private readonly came: Buffer[] = [];
  private heardAt = Date.now();
  // Of what came, how much the other side was not told is free again.
  private taken = 0;
  private freed = 0;
  // The other side ended it, or this one did.
  private over = false;
  // What this side may still send.
  private room: number = LIVE.room;
  private wake: (() => void) | undefined;
  private wants = false;
  private readonly wire: Wire;

  // The wire is open, gives what it gets as an ArrayBuffer, and nothing was
  // read from it yet.
  constructor(wire: Wire, { beatMs, quietMs }: LiveTimes = {}) {
    super({
      readableHighWaterMark: LIVE.chunk,
      writableHighWaterMark: LIVE.chunk,
    });
    this.wire = wire;
    wire.addEventListener("message", ({ data }) => {
      this.hears(data);
    });
    wire.addEventListener("close", ({ code }) => {
      if (code !== DONE) {
        this.destroy();
        return;
      }
      this.over = true;
      // Nothing more is to come, and whoever reads may take their time.
      clearInterval(this.beat);
      this.wake?.();
      this.give();
    });
    wire.addEventListener("error", () => {
      // It closes too, and that is all there is to know.
    });
    this.beat = setInterval(() => {
      if (Date.now() - this.heardAt > (quietMs ?? LIVE.quietMs)) {
        this.destroy();
      } else {
        this.wire.send("0");
      }
    }, beatMs ?? LIVE.beatMs);
    // Read to its end, it has nobody to write to either.
    this.once("end", () => {
      this.destroy();
    });
  }

  override _read(): void {
    this.wants = true;
    this.give();
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    done: (error?: Error | null) => void
  ): void {
    void this.pass(chunk, done);
  }

  override _writev(
    chunks: { chunk: Buffer }[],
    done: (error?: Error | null) => void
  ): void {
    void this.pass(Buffer.concat(chunks.map(({ chunk }) => chunk)), done);
  }

  override _final(done: (error?: Error | null) => void): void {
    this.wire.close(DONE);
    done();
  }

  override _destroy(
    _error: Error | null,
    done: (error?: Error | null) => void
  ): void {
    clearInterval(this.beat);
    this.over = true;
    this.came.length = 0;
    this.wake?.();
    if (this.wire.terminate === undefined) {
      this.wire.close(CUT);
    } else {
      this.wire.terminate();
    }
    done(null);
  }

  private hears(data: unknown): void {
    this.heardAt = Date.now();
    if (this.destroyed) {
      return;
    }
    if (typeof data === "string") {
      this.room += Number(data);
      // Not a word of this line, or room it never took.
      if (!ROOM.test(data) || this.room > LIVE.room) {
        this.destroy();
      }
      this.wake?.();
      return;
    }
    const bytes = data instanceof ArrayBuffer ? Buffer.from(data) : undefined;
    this.taken += costOf(bytes?.length ?? 0);
    if (bytes === undefined || bytes.length === 0 || this.taken > LIVE.room) {
      this.destroy();
      return;
    }
    this.came.push(bytes);
    this.give();
  }

  // Up to what whoever reads it wants. Only that makes room for more.
  private give(): void {
    while (this.wants && !this.destroyed) {
      const bytes = this.came.shift();
      if (bytes === undefined) {
        if (this.over) {
          this.wants = false;
          this.push(null);
        }
        break;
      }
      this.freed += costOf(bytes.length);
      this.wants = this.push(bytes);
    }
    this.frees();
  }

  // Not for each message: a word for each byte would cost more than the byte.
  private frees(): void {
    if (this.freed >= LIVE.room / 4 && !this.over) {
      this.wire.send(String(this.freed));
      this.taken -= this.freed;
      this.freed = 0;
    }
  }

  // What is left when the line ends is dropped, as it is on its way.
  private async pass(
    bytes: Buffer,
    done: (error?: Error | null) => void
  ): Promise<void> {
    for (let at = 0; at < bytes.length; at += LIVE.chunk) {
      const part = new Uint8Array(bytes.subarray(at, at + LIVE.chunk));
      // oxlint-disable-next-line no-await-in-loop -- in their order
      await this.hasRoom(costOf(part.length));
      if (this.over) {
        break;
      }
      this.room -= costOf(part.length);
      this.wire.send(part);
    }
    done();
  }

  private async hasRoom(cost: number): Promise<void> {
    while (this.room < cost && !this.over) {
      // oxlint-disable-next-line no-await-in-loop, promise/avoid-new -- woken by a message
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }
}
