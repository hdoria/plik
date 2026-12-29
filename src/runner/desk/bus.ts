// One end of the bus the desktop's programs say their windows on, which only
// asks (bus-wire.ts). Many questions may be under way at once, and all of them
// end with the time of the one who asks.
import { connect } from "node:net";
import type { Socket } from "node:net";

import {
  ANSWER,
  BUS_LIMITS,
  callOf,
  heardIn,
  REFUSAL,
  sizeOf,
} from "./bus-wire.ts";
import type { Call } from "./bus-wire.ts";

// It has no file, so no program can put another in its place, and it is gone
// with whoever holds it.
const NAME = "popos-windows";
export const BUS_ADDRESS = `unix:abstract=${NAME}`;
const HERE = `\0${NAME}`;

// The bus itself, which knows who each of the others is.
export const ITSELF = {
  interface: "org.freedesktop.DBus",
  path: "/org/freedesktop/DBus",
  to: "org.freedesktop.DBus",
} as const;

interface Waiting {
  failed: (error: Error) => void;
  heard: (body: unknown[]) => void;
}

// Nothing more is answered, unlike one question that is refused.
export const GONE = new Error("The bus is gone");

export type Ask = (call: Call) => Promise<unknown[]>;

export class Bus {
  private had = Buffer.alloc(0);
  private readonly link: Socket;
  private serial = 0;
  private readonly waiting = new Map<number, Waiting>();
  private isIn = false;

  private constructor(link: Socket) {
    this.link = link;
    link.on("data", (part: Buffer) => {
      try {
        this.takes(part);
      } catch {
        link.destroy();
      }
    });
    link.on("error", () => {
      // How it closes says the rest.
    });
    link.on("close", () => {
      for (const one of this.waiting.values()) {
        one.failed(GONE);
      }
      this.waiting.clear();
    });
  }

  // As the user this process is: the kernel tells the bus who that is.
  static async open(
    uid = process.getuid?.() ?? 0,
    at: string = HERE
  ): Promise<Bus> {
    const link = connect({ path: at });
    const bus = new Bus(link);
    const id = Buffer.from(String(uid)).toString("hex");
    link.write(`\0AUTH EXTERNAL ${id}\r\nBEGIN\r\n`);
    await bus.ask({ ...ITSELF, member: "Hello" });
    return bus;
  }

  // One that is gone stays so: whoever wants to ask more opens another.
  get isOpen(): boolean {
    return !this.link.destroyed;
  }

  readonly ask: Ask = async (call) =>
    // oxlint-disable-next-line promise/avoid-new -- a socket has events, not promises
    await new Promise((resolve, reject) => {
      if (this.link.destroyed) {
        reject(GONE);
        return;
      }
      this.serial += 1;
      this.waiting.set(this.serial, { failed: reject, heard: resolve });
      this.link.write(callOf(call, this.serial));
    });

  end(): void {
    this.link.destroy();
  }

  private takes(part: Buffer): void {
    this.had = Buffer.concat([this.had, part]);
    if (!this.isIn) {
      const end = this.had.indexOf("\r\n");
      if (end === -1 && this.had.length < BUS_LIMITS.things) {
        return;
      }
      if (!this.had.toString("latin1", 0, end).startsWith("OK ")) {
        throw new Error("The bus let nobody in");
      }
      this.isIn = true;
      this.had = this.had.subarray(end + 2);
    }
    for (;;) {
      const size = sizeOf(this.had);
      if (size === undefined || this.had.length < size) {
        return;
      }
      const message = this.had.subarray(0, size);
      this.had = this.had.subarray(size);
      this.hears(message);
    }
  }

  private hears(message: Buffer): void {
    const { body, reply, type } = heardIn(message);
    const one = reply === undefined ? undefined : this.waiting.get(reply);
    if (reply === undefined || one === undefined) {
      return;
    }
    this.waiting.delete(reply);
    if (type === ANSWER) {
      try {
        one.heard(body());
      } catch {
        one.failed(new Error("Not an answer"));
      }
    } else if (type === REFUSAL) {
      one.failed(new Error("Refused"));
    }
  }
}
