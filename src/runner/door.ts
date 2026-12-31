// How the link calls what is beside it: a box (boxes.ts) or the way out of one
// (outs.ts), each at a socket in a folder that only the two share. The link
// asks, one request a connection, and whatever comes back may have been written
// by an agent's code, so it is checked and bounded here.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
} from "node:fs";
import { connect } from "node:net";
import type { Socket } from "node:net";
import path from "node:path";
import type { Readable } from "node:stream";

import { BoxError } from "./box-error.ts";
import {
  BOX_KINDS,
  BOX_LIMITS,
  firstLine,
  isBoxRefusal,
  isRecord,
  lineOf,
  LITTLE_WAITS,
} from "./protocol.ts";
import type { BoxKind } from "./protocol.ts";

// Only names a file, without opening it. Node has no name for it.
const O_PATH = 0x20_00_00;

// How the other side is called, each time.
export type Door = () => Socket;

// Whoever is called writes in the folder its socket is in, so what is there may
// be a way to another one's, or something that never opens. This dials the very
// socket that was looked at.
export const doorAt =
  (socket: string): Door =>
  () => {
    let at: number | undefined;
    try {
      // Two flags, each a bit of its own.
      at = openSync(socket, O_PATH + constants.O_NOFOLLOW);
    } catch {
      throw new BoxError("away");
    }
    const here = at;
    if (!fstatSync(here).isSocket()) {
      closeSync(here);
      throw new BoxError("broken");
    }
    const link = connect({
      ...LITTLE_WAITS,
      allowHalfOpen: true,
      path: `/proc/self/fd/${here}`,
    });
    link.once("close", () => {
      closeSync(here);
    });
    return link;
  };

export const hasDoor = (socket: string): boolean =>
  lstatSync(socket, { throwIfNoEntry: false }) !== undefined;

// What was answered, once it is a yes. The connection ends with it, unless
// `hand` takes it.
export async function tell(
  door: Door,
  request: object,
  ms: number,
  o: {
    // Follows the request.
    data?: Readable;
    hand?: (link: Socket, said: Record<string, unknown>) => void;
    // Bytes of the answer's line.
    most?: number;
    rest?: (said: Record<string, unknown>, link: Socket) => Promise<void>;
    signal?: AbortSignal | undefined;
    // What to call it when the other side hangs up without a byte of an answer.
    // It may have done what it was asked, so only who can ask again says "away".
    unanswered?: "away" | "broken";
  } = {}
): Promise<Record<string, unknown>> {
  // One that already stopped would never say so again, and nothing would
  // end the call.
  o.signal?.throwIfAborted();
  const link = door();
  const stop = (): void => {
    link.destroy();
  };
  // A signal of its own (AbortSignal.timeout) would be kept until its time,
  // however soon the call is over, and a call may have half an hour.
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    stop();
  }, ms);
  o.signal?.addEventListener("abort", stop, { once: true });
  let there = false;
  let handed = false;
  link.once("connect", () => {
    there = true;
  });
  // Told by the reading below, which ends with it.
  link.on("error", stop);
  try {
    link.write(lineOf(request));
    o.data?.pipe(link);
    const said: unknown = JSON.parse(
      await firstLine(link, o.most ?? BOX_LIMITS.line)
    );
    if (!isRecord(said)) {
      throw new BoxError("broken");
    }
    if (said.ok !== true) {
      throw new BoxError(isBoxRefusal(said.error) ? said.error : "broken");
    }
    await o.rest?.(said, link);
    if (o.hand !== undefined) {
      handed = true;
      o.hand(link, said);
    }
    return said;
  } catch (error) {
    o.signal?.throwIfAborted();
    if (late) {
      throw new BoxError("timeout");
    }
    if (error instanceof BoxError) {
      throw error;
    }
    if (!there) {
      throw new BoxError("away");
    }
    const { unanswered = "broken" } = o;
    throw new BoxError(link.bytesRead === 0 ? unanswered : "broken");
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener("abort", stop);
    if (!handed) {
      link.destroy();
    }
  }
}

// The folders mounted under `root`, each at <kind>/<name>.
export function foldersIn(
  root: string
): { at: string; kind: BoxKind; name: string }[] {
  return BOX_KINDS.flatMap((kind) => {
    const folder = path.join(root, kind);
    let names: string[] = [];
    try {
      names = readdirSync(folder).toSorted();
    } catch {
      return [];
    }
    return names.map((name) => ({ at: path.join(folder, name), kind, name }));
  });
}
