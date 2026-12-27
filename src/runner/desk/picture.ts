// The desktop's picture (docs/adr/0021): the newest one and nothing older, in
// memory only. The screen keeps it as a file of plain dots in a folder of its
// own, which only it and the box's program can open. Whoever watches asks for
// one at a time, so a slow line gets fewer pictures and never late ones.
import { spawn } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import { buffer } from "node:stream/consumers";

import { SCREEN } from "./programs.ts";

export const SIZE = { height: 800, width: 1280 } as const;
const DOT = 4;
const DOTS = SIZE.width * SIZE.height * DOT;
const FILE = "/screen/Xvfb_screen0";
// Its first part says how the rest is laid out, in numbers of four bytes.
const HEAD = { colors: 19, head: 0, height: 5, line: 12, width: 4 } as const;
const COLOR = 12;
const MOST = 6 * 1024 * 1024;
const QUALITY = 60;
const JPEG_MS = 5000;
export const JPEG_MOST = 4 * 1024 * 1024;

// A BMP's own, for dots of four bytes, the last line first.
const BMP = 54;
const bmpHead = (): Buffer => {
  const head = Buffer.alloc(BMP);
  head.write("BM");
  head.writeUInt32LE(BMP + DOTS, 2);
  head.writeUInt32LE(BMP, 10);
  head.writeUInt32LE(BMP - 14, 14);
  head.writeInt32LE(SIZE.width, 18);
  head.writeInt32LE(SIZE.height, 22);
  head.writeUInt16LE(1, 26);
  head.writeUInt16LE(DOT * 8, 28);
  return head;
};

// The dots alone, by lines from the top. Throws when it isn't that screen's.
export function dotsOf(file: Buffer): Buffer {
  const at = (nth: number): number => file.readUInt32BE(nth * 4);
  const from = at(HEAD.head) + at(HEAD.colors) * COLOR;
  if (
    at(HEAD.width) !== SIZE.width ||
    at(HEAD.height) !== SIZE.height ||
    at(HEAD.line) !== SIZE.width * DOT ||
    file.length < from + DOTS
  ) {
    throw new Error("Not the screen's picture");
  }
  return file.subarray(from, from + DOTS);
}

export function bmpOf(dots: Buffer): Buffer {
  const line = SIZE.width * DOT;
  const bmp = Buffer.concat([bmpHead(), Buffer.alloc(DOTS)]);
  for (let y = 0; y < SIZE.height; y += 1) {
    dots.copy(
      bmp,
      BMP + (SIZE.height - 1 - y) * line,
      y * line,
      (y + 1) * line
    );
  }
  return bmp;
}

export function readDots(): Buffer {
  // Two flags, each a bit of its own.
  const at = openSync(
    FILE,
    constants.O_NOFOLLOW + constants.O_NONBLOCK + constants.O_RDONLY
  );
  try {
    const it = fstatSync(at);
    if (!it.isFile() || it.size > MOST) {
      throw new Error("Not the screen's picture");
    }
    return dotsOf(readFileSync(at));
  } finally {
    closeSync(at);
  }
}

// Cut in the middle, it has no end, and what is inside never looks like one.
const END = Buffer.from([0xff, 0xd9]);
export const isWhole = (jpeg: Buffer): boolean =>
  jpeg.length <= JPEG_MOST && jpeg.subarray(-END.length).equals(END);

export async function jpegOf(dots: Buffer): Promise<Buffer> {
  const making = spawn("/usr/bin/cjpeg", ["-quality", String(QUALITY)], {
    env: {},
    gid: SCREEN,
    stdio: ["pipe", "pipe", "ignore"],
    timeout: JPEG_MS,
    uid: SCREEN,
  });
  // oxlint-disable-next-line promise/avoid-new -- a process has events, not promises
  const failed = new Promise<never>((_resolve, reject) => {
    making.once("error", reject);
  });
  making.stdin.on("error", () => {
    // It ended first: what it made says so.
  });
  making.stdin.end(bmpOf(dots));
  const jpeg = await Promise.race([buffer(making.stdout), failed]);
  if (!isWhole(jpeg)) {
    throw new Error("No picture was made");
  }
  return jpeg;
}

export interface Picture {
  jpeg: Buffer;
  seq: number;
}

const LOOK_MS = 80;

export class Pictures {
  private dots: Buffer | undefined;
  // How many times what was there was forgotten.
  private era = 0;
  private making: Promise<Picture | undefined> | undefined;
  private newest: Picture | undefined;
  private seq = 0;
  private readonly read: () => Buffer;
  private readonly make: (dots: Buffer) => Promise<Buffer>;

  constructor(
    read: () => Buffer = readDots,
    make: (dots: Buffer) => Promise<Buffer> = jpegOf
  ) {
    this.read = read;
    this.make = make;
  }

  // The next one is new to everyone, and one being made is nobody's.
  forget(): void {
    this.dots = undefined;
    this.era += 1;
    this.making = undefined;
    this.newest = undefined;
  }

  // One newer than the last this one saw, once there is. Undefined: none in
  // time, or nobody waits any more.
  async after(
    seen: number,
    until: number,
    goes: () => boolean
  ): Promise<Picture | undefined> {
    while (goes()) {
      // oxlint-disable-next-line no-await-in-loop -- one look after the other
      const now = await this.now();
      if (now !== undefined && now.seq > seen && goes()) {
        return now;
      }
      if (Date.now() >= until) {
        return undefined;
      }
      // oxlint-disable-next-line no-await-in-loop, promise/avoid-new -- as above
      await new Promise<void>((resolve) => {
        setTimeout(resolve, LOOK_MS);
      });
    }
    return undefined;
  }

  // However many watch, each is made once.
  private async now(): Promise<Picture | undefined> {
    const { era } = this;
    if (this.making === undefined) {
      const making = this.look();
      this.making = making;
      try {
        await making;
      } finally {
        if (this.making === making) {
          this.making = undefined;
        }
      }
    }
    const made = await (this.making ?? this.newest);
    return this.era === era ? made : undefined;
  }

  private async look(): Promise<Picture | undefined> {
    const { era } = this;
    const dots = this.read();
    if (this.newest !== undefined && this.dots?.equals(dots) === true) {
      return this.newest;
    }
    const jpeg = await this.make(dots);
    if (this.era !== era) {
      return undefined;
    }
    this.seq += 1;
    this.dots = dots;
    this.newest = { jpeg, seq: this.seq };
    return this.newest;
  }
}
