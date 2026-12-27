// A desktop that an agent and a person use in turns (docs/adr/0021). This
// program holds it: it is root in a container as closed as the one code runs in
// (../box.ts), starts the screen as one user and everything on it as another,
// and is asked for pictures and acts on lines of their own, each with the turn
// it is of. How the box is opened and ends is any box's (../holder.ts).
import type { Socket } from "node:net";

import { hold } from "../holder.ts";
import type { Asked, Refuse } from "../holder.ts";
import {
  BOX_LIMITS,
  firstLine,
  isRecord,
  isTurn,
  lineOf,
} from "../protocol.ts";
import { askingOf, wordsOf } from "./acts.ts";
import { did } from "./did.ts";
import { Turns } from "./passing.ts";
import type { Picture } from "./picture.ts";
import { CHECK, USER } from "./programs.ts";
import { Session } from "./session.ts";

const PROBE_MS = 15_000;
// How long a request for a picture waits for something to change.
const STILL_MS = 20_000;
// Bytes of a request on one of the lines, with the most a text may take.
const REQUEST = 16_000;

const session = new Session();
const turns = new Turns(session);
// Whoever checks it does so before anything is on it.
let passed = false;

async function probed(): Promise<Record<string, unknown>> {
  const as = { env: { PATH: "/usr/bin" }, timeout: PROBE_MS };
  const found = await Promise.all([
    // As the desktop's user, with a group that may run Node.
    did(process.execPath, ["/opt/runner/probe.ts"], {
      ...as,
      gid: CHECK,
      uid: USER,
    }),
    did(process.execPath, [`${import.meta.dirname}/probe.ts`], as),
  ]);
  const [any, own] = found.map((said): unknown => JSON.parse(said));
  if (!isRecord(any) || !isRecord(own)) {
    throw new Error("The check said nothing");
  }
  return { ...any, ...own };
}

// One request after the other, until whoever asks hangs up.
async function each(
  link: Socket,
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

const say = async (link: Socket, v: object, data?: Buffer): Promise<void> => {
  link.write(lineOf(v));
  const isTaken = data === undefined || link.write(data);
  if (!isTaken && !link.destroyed) {
    // oxlint-disable-next-line promise/avoid-new -- a socket has events, not promises
    await new Promise<void>((resolve) => {
      link.once("drain", resolve).once("close", resolve);
    });
  }
};

const OLD = { error: "turn", ok: false };
const INVALID = { error: "invalid", ok: false };
const BROKEN = { error: "broken", ok: false };

const screen = async (link: Socket): Promise<void> => {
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
      picture = await session.pictures.after(Number(after), until, goes);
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

const hands = async (link: Socket): Promise<void> => {
  let isHeld = false;
  try {
    await each(link, async (asked) => {
      const asking = askingOf(asked);
      if (asking === undefined) {
        await say(link, INVALID);
        return;
      }
      const { act, turn } = asking;
      isHeld = act.do === "press" || (isHeld && act.do !== "release");
      try {
        const isDone = await session.do(wordsOf(act), () => turns.is(turn));
        await say(link, isDone ? { ok: true } : OLD);
      } catch {
        await say(link, BROKEN);
      }
    });
  } finally {
    // Whoever held a button down is gone.
    if (isHeld) {
      await session.release();
    }
  }
};

const LINES = new Map([
  ["hands", hands],
  ["screen", screen],
]);

async function answer(
  request: Asked,
  link: Socket,
  refuse: Refuse
): Promise<void> {
  if (request.op === "probe") {
    if (passed) {
      refuse("busy");
      return;
    }
    const found = await probed();
    link.end(lineOf({ found, ok: true }));
  } else if (request.op === "pass") {
    if (!turns.may(request.turn)) {
      refuse("invalid");
      return;
    }
    passed = true;
    try {
      if (await turns.pass(request.turn, request.fresh)) {
        link.end(lineOf({ ok: true }));
      } else {
        refuse("invalid");
      }
    } catch {
      // Nobody can say what is on it, so nobody gets it.
      refuse("timeout");
      leave();
    }
  } else if (request.op === "attach") {
    const line = LINES.get(request.to);
    if (line === undefined) {
      refuse("missing");
      return;
    }
    link.write(lineOf({ ok: true }));
    try {
      await line(link);
    } catch {
      // It hung up, or said what is no request.
    }
    link.destroy();
  } else {
    // It runs no command, gives and takes no file, and has no network.
    refuse("missing");
  }
}

const leave = hold({
  answer,
  lifeMs: BOX_LIMITS.deskMs,
  opens: async ({ network }) => await Promise.resolve(network !== true),
});
