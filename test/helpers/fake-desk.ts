// A desktop's box that is only an object (fake-box.ts), whose two lines are
// answered by the box's own program (src/runner/desk/lines.ts). What it shows is
// some words, kept in the picture where a test can read them.
import type { Socket } from "node:net";
import { setTimeout } from "node:timers/promises";

import { BoxError } from "../../src/runner/box-error.ts";
import type { AgentAsk, Answer } from "../../src/runner/desk/agent.ts";
import { linesOf } from "../../src/runner/desk/lines.ts";
import type { Look } from "../../src/runner/desk/look.ts";
import { Pictures, SIZE } from "../../src/runner/desk/picture.ts";
import { FakeBox } from "./fake-box";

const part = (mark: number, inside: Buffer): Buffer => {
  const head = Buffer.from([0xff, mark, 0, 0]);
  head.writeUInt16BE(inside.length + 2, 2);
  return Buffer.concat([head, inside]);
};

// As much of a JPEG as says its size, with a note in it.
export function jpegOf(
  words: string,
  { height, width }: { height: number; width: number } = SIZE
): Buffer {
  const size = Buffer.from([8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  size.writeUInt16BE(height, 1);
  size.writeUInt16BE(width, 3);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    part(0xfe, Buffer.from(words)),
    part(0xc0, size),
    Buffer.from([0xff, 0xd9]),
  ]);
}

export const wordsIn = (jpeg: Buffer | undefined): string =>
  jpeg === undefined
    ? ""
    : jpeg.subarray(6, 4 + jpeg.readUInt16BE(4)).toString();

const NOTHING: Look = {
  front: undefined,
  items: [],
  whole: true,
  windows: [],
};

export class FakeDesk extends FakeBox {
  // What its screen shows, and how it makes a picture of that.
  shows = "at first";
  draws: (words: string) => Buffer | Promise<Buffer> = jpegOf;
  // What the hands did, in the words of the program that does it.
  readonly done: string[] = [];
  // Set, a handover waits for it.
  holds: Promise<void> | undefined;
  // Set, what the hands do waits for it.
  typing: Promise<void> | undefined;
  // Set, it is on its way back from the one before, and answers nobody.
  away = false;
  // What an agent asked of it, and what it hears.
  readonly asked: AgentAsk[] = [];
  answer: Answer = { did: "yes", look: NOTHING };
  // Requests for a picture that wait for it to change.
  waiting = 0;
  private turn = 0;
  private readonly pictures = new Pictures(
    () => Buffer.from(this.shows),
    async (dots) => await Promise.resolve(this.draws(dots.toString()))
  );

  constructor(name: string) {
    super(name, "desk");
  }

  override async open(...asked: Parameters<FakeBox["open"]>): Promise<void> {
    if (this.away) {
      throw new BoxError("away");
    }
    await super.open(...asked);
  }

  override async pass(
    env: string,
    turn: number,
    fresh: boolean
  ): Promise<void> {
    await this.holds;
    this.turn = 0;
    await super.pass(env, turn, fresh);
    if (fresh) {
      this.shows = "nothing";
    }
    this.pictures.forget();
    this.turn = turn;
  }

  override async attach(env: string, to: string): Promise<Socket> {
    const link = await super.attach(env, to);
    const here = this.attached.get(to);
    const lines = linesOf(
      {
        agent: async (ask, goes) => {
          await (this.typing ?? setTimeout(1));
          if (goes()) {
            this.asked.push(ask);
          }
          return goes() ? this.answer : undefined;
        },
        do: async (steps, goes) => {
          await (this.typing ?? setTimeout(1));
          if (goes()) {
            this.done.push(
              ...steps.map((one) =>
                typeof one === "string" ? one : JSON.stringify(one)
              )
            );
          }
          return goes();
        },
        pictures: {
          after: async (...asked) => {
            this.waiting += 1;
            try {
              return await this.pictures.after(...asked);
            } finally {
              this.waiting -= 1;
            }
          },
        },
        release: async () => {
          await setTimeout(0);
        },
      },
      { is: (turn) => turn === this.turn }
    );
    const answers = async (): Promise<void> => {
      try {
        if (here !== undefined) {
          await lines.get(to)?.(here);
        }
      } catch {
        // Whoever asked hung up.
      }
    };
    void answers();
    return link;
  }
}
