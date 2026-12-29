// A desktop that an agent and a person use in turns (docs/adr/0021). This
// program holds it: it is root in a container as closed as the one code runs in
// (../box.ts), starts the screen as one user and everything on it as another,
// and is asked for pictures and acts on lines of their own (lines.ts). How the box is opened and ends is any box's (../holder.ts).
import type { Socket } from "node:net";

import { hold } from "../holder.ts";
import type { Asked, Refuse } from "../holder.ts";
import { BOX_LIMITS, isRecord, lineOf } from "../protocol.ts";
import type { BoxRefusal } from "../protocol.ts";
import { did } from "./did.ts";
import { bring, keep } from "./keeping.ts";
import { linesOf } from "./lines.ts";
import { Turns } from "./passing.ts";
import { CHECK, USER } from "./programs.ts";
import { Session } from "./session.ts";

const PROBE_MS = 15_000;

const session = new Session();
const turns = new Turns(session);
// Whoever checks it, or brings its files, does so before anything is on it.
let isUsed = false;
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

const lines = linesOf(session, turns);

async function kept(
  { ends, most }: Extract<Asked, { op: "keep" }>,
  link: Socket
): Promise<BoxRefusal | undefined> {
  let wrong: BoxRefusal | undefined = "timeout";
  const keeps = async (): Promise<void> => {
    wrong = await keep(most, link);
  };
  try {
    if (ends) {
      await turns.end();
      await turns.between(keeps);
    } else {
      await turns.between(async () => {
        await session.still(keeps);
      });
    }
  } catch {
    // Something of it couldn't be confirmed.
  }
  return wrong;
}

async function answer(
  request: Asked,
  link: Socket,
  refuse: Refuse
): Promise<void> {
  if (request.op === "probe") {
    if (isUsed) {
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
    isUsed = true;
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
  } else if (request.op === "bring") {
    if (isUsed) {
      refuse("busy");
      return;
    }
    isUsed = true;
    let wrong: BoxRefusal | undefined = "timeout";
    try {
      await turns.first(async () => {
        wrong = await bring(request.size, link);
        if (wrong !== undefined) {
          throw new Error("Not all of the files are there");
        }
      });
      link.end(lineOf({ ok: true }));
    } catch {
      refuse(wrong);
      leave();
    }
  } else if (request.op === "keep") {
    const wrong = passed ? await kept(request, link) : "invalid";
    if (wrong !== undefined) {
      refuse(wrong);
    }
  } else if (request.op === "attach") {
    const line = lines.get(request.to);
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
    // It runs no command, gives and takes no single file, and has no network.
    refuse("missing");
  }
}

const leave = hold({
  answer,
  lifeMs: BOX_LIMITS.deskMs + BOX_LIMITS.leaveMs,
  opens: async ({ network }) => await Promise.resolve(network !== true),
});
