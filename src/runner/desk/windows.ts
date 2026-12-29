// The windows as the screen itself knows them: which program each is of, which
// is typed in, and which is under a point. X11, as much of it as asking that
// takes. A program can say what it likes of its windows on the bus (bus.ts), and
// whose they are is the kernel's word here.
import { once } from "node:events";
import { connect } from "node:net";
import type { Socket } from "node:net";

import { readable } from "../protocol.ts";

export const SCREEN_AT = "/tmp/.X11-unix/X0";

const FIXED = 32;
const ANSWER = 1;
const REFUSAL = 0;
// No answer here is longer, in bytes.
const MOST = 65_536;
// Of a window's name, or of the list of windows, in fours.
const PART = 1024;
// How many windows may be inside one another, or be listed.
const DEEP = 16;
const LISTED = 64;

const OP = {
  extension: 98,
  focus: 43,
  geometry: 14,
  name: 16,
  property: 20,
  translate: 40,
} as const;
// Of the extension that says whose a window is.
const WHOSE = { op: 4, pid: 2 } as const;

export interface Place {
  height: number;
  width: number;
  x: number;
  y: number;
}

export interface Under {
  // Of the outermost window, with the frame it may have.
  at: Place;
  // Whether it has no frame: a menu, or a note next to the pointer.
  isLoose: boolean;
  pid: number;
}

export interface Listed {
  id: number;
  pid: number;
  title: string;
}

const four = (at: number): number => Math.ceil(at / 4) * 4;

const taken = async (link: Socket, size: number): Promise<Buffer> => {
  for (;;) {
    const part: unknown = size === 0 ? Buffer.alloc(0) : link.read(size);
    if (Buffer.isBuffer(part) && part.length === size) {
      return part;
    }
    // oxlint-disable-next-line no-await-in-loop -- one part after the other
    await readable(link);
  }
};

const words = (op: number, data: number, ...all: number[]): Buffer => {
  const asked = Buffer.alloc(4 + all.length * 4);
  asked.writeUInt8(op, 0);
  asked.writeUInt8(data, 1);
  asked.writeUInt16LE(1 + all.length, 2);
  for (const [nth, word] of all.entries()) {
    asked.writeUInt32LE(word, 4 + nth * 4);
  }
  return asked;
};

const named = (op: number, name: string): Buffer => {
  const asked = Buffer.alloc(8 + four(name.length));
  asked.writeUInt8(op, 0);
  asked.writeUInt16LE(asked.length / 4, 2);
  asked.writeUInt16LE(name.length, 4);
  asked.write(name, 8, "latin1");
  return asked;
};

export class Windows {
  private readonly atoms = new Map<string, number>();
  private readonly link: Socket;
  private root = 0;
  private whose = 0;

  private constructor(link: Socket) {
    this.link = link;
    link.on("error", () => {
      // Whoever asks next hears of it.
    });
  }

  static async open(at: string = SCREEN_AT): Promise<Windows> {
    const link = connect({ path: at });
    const windows = new Windows(link);
    await once(link, "connect");
    await windows.greets();
    return windows;
  }

  end(): void {
    this.link.destroy();
  }

  // The program that is typed in, or whose window is in front while a list over
  // it takes the keys.
  async front(): Promise<number | undefined> {
    const said = await this.asked(words(OP.focus, 0));
    const pid = await this.pidOf(said?.readUInt32LE(8) ?? 0);
    if (pid !== undefined) {
      return pid;
    }
    const active = await this.property(this.root, "_NET_ACTIVE_WINDOW");
    return await this.pidOf(active.length < 4 ? 0 : active.readUInt32LE());
  }

  // What a click there would reach. Undefined: nothing but the background.
  async under(x: number, y: number): Promise<Under | undefined> {
    const path: number[] = [];
    for (let at = this.root; path.length < DEEP;) {
      const ask = words(OP.translate, 0, this.root, at, 0);
      ask.writeInt16LE(x, 12);
      ask.writeInt16LE(y, 14);
      // oxlint-disable-next-line no-await-in-loop -- each is inside the last
      const said = await this.asked(ask);
      at = said?.readUInt32LE(8) ?? 0;
      if (at === 0) {
        break;
      }
      path.push(at);
    }
    const [outer] = path;
    const inner = path.at(-1);
    if (outer === undefined || inner === undefined) {
      return undefined;
    }
    const said = await this.asked(words(OP.geometry, 0, outer));
    const pid = await this.pidOf(inner);
    if (said === undefined || pid === undefined) {
      return undefined;
    }
    return {
      at: {
        height: said.readUInt16LE(18),
        width: said.readUInt16LE(16),
        x: said.readInt16LE(12),
        y: said.readInt16LE(14),
      },
      isLoose: (await this.pidOf(outer)) === pid,
      pid,
    };
  }

  // Those with a frame, also when they are put away.
  async all(): Promise<Listed[]> {
    const list = await this.property(this.root, "_NET_CLIENT_LIST");
    const ids = Array.from(
      { length: Math.min(LISTED, Math.floor(list.length / 4)) },
      (_none, nth) => list.readUInt32LE(nth * 4)
    );
    const found: Listed[] = [];
    for (const id of ids) {
      // oxlint-disable no-await-in-loop -- the screen answers one at a time
      const pid = await this.pidOf(id);
      const title = await this.property(id, "_NET_WM_NAME");
      // oxlint-enable no-await-in-loop
      if (pid !== undefined) {
        found.push({ id, pid, title: title.toString() });
      }
    }
    return found;
  }

  private async greets(): Promise<void> {
    // Little numbers first, version 11, and no word to be let in by.
    this.link.write(Buffer.from([0x6c, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    const head = await taken(this.link, 8);
    const rest = await taken(this.link, head.readUInt16LE(6) * 4);
    if (head.readUInt8(0) !== 1) {
      throw new Error("The screen let nobody in");
    }
    // After the name of who made it and the kinds of picture it takes.
    const vendor = four(rest.readUInt16LE(16));
    this.root = rest.readUInt32LE(32 + vendor + rest.readUInt8(21) * 8);
    const said = await this.asked(named(OP.extension, "X-Resource"));
    if (said === undefined || said.readUInt8(8) === 0) {
      throw new Error("The screen doesn't say whose a window is");
    }
    this.whose = said.readUInt8(9);
  }

  private async pidOf(window: number): Promise<number | undefined> {
    // Nothing, or whatever is under the pointer.
    if (window <= 1) {
      return undefined;
    }
    const said = await this.asked(
      words(this.whose, WHOSE.op, 1, window, WHOSE.pid)
    );
    return said !== undefined &&
      said.readUInt32LE(8) > 0 &&
      said.length >= FIXED + 16
      ? said.readUInt32LE(FIXED + 12)
      : undefined;
  }

  private async atomOf(name: string): Promise<number> {
    const had = this.atoms.get(name);
    if (had !== undefined) {
      return had;
    }
    const said = await this.asked(named(OP.name, name));
    const atom = said?.readUInt32LE(8) ?? 0;
    this.atoms.set(name, atom);
    return atom;
  }

  private async property(window: number, name: string): Promise<Buffer> {
    const atom = await this.atomOf(name);
    const said = await this.asked(
      words(OP.property, 0, window, atom, 0, 0, PART)
    );
    if (said === undefined) {
      return Buffer.alloc(0);
    }
    const size = said.readUInt32LE(16) * (said.readUInt8(1) / 8);
    return said.subarray(FIXED, FIXED + size);
  }

  // Undefined: it refused, as when the window is gone. One at a time.
  private async asked(ask: Buffer): Promise<Buffer | undefined> {
    this.link.write(ask);
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- until the one that answers
      const head = await taken(this.link, FIXED);
      const kind = head.readUInt8(0);
      if (kind === REFUSAL) {
        return undefined;
      }
      if (kind === ANSWER) {
        const more = head.readUInt32LE(4) * 4;
        if (more > MOST) {
          throw new Error("The screen says too much");
        }
        // oxlint-disable-next-line no-await-in-loop -- as above
        return Buffer.concat([head, await taken(this.link, more)]);
      }
      // What it tells everyone, such as that the keyboard changed.
    }
  }
}
