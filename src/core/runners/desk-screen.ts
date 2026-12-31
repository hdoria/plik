// The pictures of one turn of a desktop, as the server gets them. One is only
// passed on when it is a picture, of the size it should be: the box that made it
// is one that nobody trusts.
import type { Duplex } from "node:stream";
import { setTimeout } from "node:timers/promises";

import { isWhole, JPEG_MOST, SIZE } from "../../runner/desk/picture.ts";
import type { Picture } from "../../runner/desk/picture.ts";
import { readable } from "../../runner/protocol.ts";
import { DeskLine } from "./desk-line";
import type { Attach } from "./desk-line";

// More than the box waits for something to change.
const PICTURE_MS = 35_000;

const START = 0xff_d8;
const MARK = 0xff;
// The part of a JPEG that says its size, and all that the box's own program puts
// before it. Anything else, such as a part without a length, could make this
// read another size than a browser does.
const SIZE_PART = 0xc0;
const BEFORE: ReadonlySet<number> = new Set([0xc4, 0xdb, 0xe0, 0xfe]);
const LEAST = 2;
const SIZED = 9;

// Its first part with a size says the desktop's: a small file may claim a
// picture of gigabytes.
export function isScreen(jpeg: Buffer): boolean {
  if (jpeg.length < SIZED || jpeg.readUInt16BE(0) !== START || !isWhole(jpeg)) {
    return false;
  }
  let at = 2;
  while (at + SIZED <= jpeg.length && jpeg[at] === MARK) {
    const part = jpeg[at + 1] ?? 0;
    const length = jpeg.readUInt16BE(at + 2);
    if (part === SIZE_PART) {
      return (
        jpeg.readUInt16BE(at + 5) === SIZE.height &&
        jpeg.readUInt16BE(at + 7) === SIZE.width
      );
    }
    if (!BEFORE.has(part) || length < LEAST) {
      return false;
    }
    at += 2 + length;
  }
  return false;
}

async function bytesOf(link: Duplex, size: number): Promise<Buffer> {
  const held = Buffer.allocUnsafeSlow(size);
  let at = 0;
  while (at < size) {
    const chunk: unknown = link.read();
    if (Buffer.isBuffer(chunk)) {
      const taken = chunk.copy(held, at);
      at += taken;
      if (taken < chunk.length) {
        link.unshift(chunk.subarray(taken));
      }
    } else {
      // oxlint-disable-next-line no-await-in-loop -- one part after the other
      await readable(link);
    }
  }
  return held;
}

const isSize = (v: unknown): v is number =>
  Number.isSafeInteger(v) && Number(v) >= 0 && Number(v) <= JPEG_MOST;

// However many people watch, each picture comes once, and nobody gets one that
// is no longer how the desktop looks.
export class DeskScreen {
  private asking:
    | { after: number; answer: Promise<Picture | undefined> }
    | undefined;
  private readonly line: DeskLine;
  // When the box was last asked, and when the last one that didn't wait was.
  private askedAt = Number.NEGATIVE_INFINITY;
  private hurriedAt = Number.NEGATIVE_INFINITY;
  // The next one doesn't wait for its time.
  private hurries = false;
  private newest: Picture | undefined;
  private pause: AbortController | undefined;
  private readonly pictureMs: number;
  private readonly turn: number;

  constructor(attach: Attach, o: { pictureMs: number; turn: number }) {
    this.line = new DeskLine(attach);
    this.pictureMs = o.pictureMs;
    this.turn = o.turn;
  }

  end(): void {
    this.line.end();
    this.pause?.abort();
  }

  // Something was done by hand, and whoever did it waits to see it. Not more
  // often than a picture may come, so that acting all the time at most doubles
  // how many do.
  hurry(): void {
    const now = performance.now();
    if (now - this.hurriedAt >= this.pictureMs) {
      this.hurriedAt = now;
      this.hurries = true;
      this.pause?.abort();
    }
  }

  // One that is not the last this person saw, once there is. Undefined: nothing
  // changed for a while.
  async after(seen: number): Promise<Picture | undefined> {
    for (;;) {
      const { asking, newest } = this;
      // The box is waiting for this one to change.
      if (
        newest !== undefined &&
        newest.seq !== seen &&
        asking?.after === newest.seq
      ) {
        return newest;
      }
      const { answer } = asking ?? this.ask(newest?.seq === seen ? seen : 0);
      // oxlint-disable-next-line no-await-in-loop -- each asks after the last
      const picture = await answer;
      if (picture?.seq !== seen) {
        return picture;
      }
    }
  }

  private ask(after: number): { answer: Promise<Picture | undefined> } {
    const asking = { after, answer: this.next(after) };
    this.asking = asking;
    return asking;
  }

  // Until the box may be asked again. After a while without a change it was
  // asked long ago, and nothing waits.
  private async due(): Promise<void> {
    const ms = this.askedAt + this.pictureMs - performance.now();
    if (ms > 0 && !this.hurries) {
      this.pause = new AbortController();
      const { signal } = this.pause;
      await setTimeout(ms, undefined, { signal }).catch(() => null);
    }
    this.hurries = false;
    this.askedAt = performance.now();
  }

  private async next(after: number): Promise<Picture | undefined> {
    try {
      await this.due();
      const picture = await this.line.ask(
        { after, turn: this.turn },
        PICTURE_MS,
        async ({ ok, seq, size, turn }, link) => {
          if (ok !== true || turn !== this.turn || !isSize(size)) {
            throw new Error("Not a picture of this turn");
          }
          const jpeg = await bytesOf(link, size);
          const nth = Number.isSafeInteger(seq) ? Number(seq) : 0;
          if (size > 0 && !(isScreen(jpeg) && nth > after)) {
            throw new Error("Not the desktop's next picture");
          }
          return size > 0 ? { jpeg, seq: nth } : undefined;
        }
      );
      this.newest = picture ?? this.newest;
      return picture;
    } finally {
      this.asking = undefined;
    }
  }
}
