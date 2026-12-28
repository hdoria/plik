// The two lines to a desktop (docs/adr/0021): one gives pictures, the other
// takes acts. Each request says the turn it is of, and one of a turn that is
// over gets nothing and does nothing.
import type { Duplex } from "node:stream";

import { firstLine, isRecord, isTurn, lineOf } from "../protocol.ts";
import { askingOf, stepsOf } from "./acts.ts";
import type { Step } from "./acts.ts";
import type { Turns } from "./passing.ts";
import type { Picture, Pictures } from "./picture.ts";

// How long a request for a picture waits for something to change.
const STILL_MS = 20_000;
// Bytes of a request on one of the lines, with the most a text may take.
const REQUEST = 16_000;

export interface Desktop {
  // Whether all of it was done. It stops as soon as `goes` says no.
  do: (steps: readonly Step[], goes: () => boolean) => Promise<boolean>;
  pictures: Pick<Pictures, "after">;
  release: (goes: () => boolean) => Promise<void>;
}

// One request after the other, until whoever asks hangs up.
async function each(
  link: Duplex,
  take: (asked: unknown) => Promise<void>
): Promise<void> {
  while (!link.destroyed && !link.readableEnded) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    const line = await firstLine(link, REQUEST);
    const asked: unknown = JSON.parse(line);
    // oxlint-disable-next-line no-await-in-loop -- as above
    await take(asked);
  }
}

const say = async (link: Duplex, v: object, data?: Buffer): Promise<void> => {
  link.write(lineOf(v));
  const isTaken = data === undefined || link.write(data);
  if (!isTaken && !link.destroyed) {
    // oxlint-disable-next-line promise/avoid-new -- a stream has events, not promises
    await new Promise<void>((resolve) => {
      link.once("drain", resolve).once("close", resolve);
    });
  }
};

const OLD = { error: "turn", ok: false };
const INVALID = { error: "invalid", ok: false };
const BROKEN = { error: "broken", ok: false };

type Line = (link: Duplex) => Promise<void>;

const screenOf =
  (desktop: Desktop, turns: Pick<Turns, "is">): Line =>
  async (link) => {
    await each(link, async (asked) => {
      const { after, turn } = isRecord(asked) ? asked : {};
      if (!isTurn(turn) || !Number.isSafeInteger(after)) {
        await say(link, INVALID);
        return;
      }
      const goes = (): boolean => turns.is(turn) && !link.destroyed;
      if (!goes()) {
        await say(link, OLD);
        return;
      }
      let picture: Picture | undefined;
      try {
        const until = Date.now() + STILL_MS;
        picture = await desktop.pictures.after(Number(after), until, goes);
      } catch {
        await say(link, BROKEN);
        return;
      }
      if (!goes()) {
        await say(link, OLD);
      } else if (picture === undefined) {
        await say(link, { ok: true, seq: after, size: 0, turn });
      } else {
        const { jpeg, seq } = picture;
        await say(link, { ok: true, seq, size: jpeg.length, turn }, jpeg);
      }
    });
  };

const handsOf =
  (desktop: Desktop, turns: Pick<Turns, "is">): Line =>
  async (link) => {
    // The buttons held down by this line, and the turn that does.
    const holds = new Set<string>();
    let holder: number | undefined;
    try {
      await each(link, async (asked) => {
        const asking = askingOf(asked);
        if (asking === undefined) {
          await say(link, INVALID);
          return;
        }
        const { act, turn } = asking;
        const goes = (): boolean => turns.is(turn);
        if (goes() && act.do === "press") {
          if (holder !== turn) {
            holds.clear();
          }
          holder = turn;
          holds.add(act.button);
        } else if (goes() && act.do === "release") {
          holds.delete(act.button);
        } else if (goes() && act.do === "free") {
          holds.clear();
        }
        try {
          const isDone = await desktop.do(stepsOf(act), goes);
          await say(link, isDone ? { ok: true } : OLD);
        } catch {
          await say(link, BROKEN);
        }
      });
    } finally {
      // Whoever held it is gone. What an earlier turn held was let go when the
      // desktop passed on, and what is held now is somebody else's.
      const held = holder;
      if (held !== undefined && holds.size > 0) {
        await desktop.release(() => turns.is(held));
      }
    }
  };

export const linesOf = (
  desktop: Desktop,
  turns: Pick<Turns, "is">
): ReadonlyMap<string, Line> =>
  new Map([
    ["hands", handsOf(desktop, turns)],
    ["screen", screenOf(desktop, turns)],
  ]);
