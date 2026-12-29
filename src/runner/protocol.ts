// What the runner's link and its boxes say to each other over a box's socket
// (docs/adr/0016): one request a connection, a line of JSON, then the file's
// bytes when there is one. Only the link calls. A box can answer, never ask.
import { once } from "node:events";
import { Transform } from "node:stream";
import type { Readable } from "node:stream";

import { PASS_MS } from "./desk/passing.ts";

// Each kind has boxes of its own: code never runs where a browser keeps
// somebody's sign-ins. The link knows a box's kind by where its socket is
// mounted, never by what the box says.
export const BOX_KINDS = ["code", "desk"] as const;
export type BoxKind = (typeof BOX_KINDS)[number];

export const isBoxKind = (v: unknown): v is BoxKind =>
  BOX_KINDS.some((kind) => kind === v);

export const BOX_LIMITS = {
  command: 64_000,
  // Linux takes no longer argument than 128 KB.
  commandBytes: 120_000,
  // Bytes of a file going in or out.
  file: 32 * 1024 * 1024,
  // Bytes of the folder a desktop's files are in, at most.
  files: 512 * 1024 * 1024,
  // Bytes of those files, as they are kept (desk/package.ts): the whole folder,
  // and what is said of each thing in it.
  kept: 544 * 1024 * 1024,
  // To write them, or to put them back. Its programs stand still meanwhile.
  keepMs: 60_000,
  // A line of JSON, with the most a command may say in it.
  line: 1_000_000,
  // How long an environment may last, whatever the link does.
  lifeMs: 30 * 60_000,
  // One a person signs in to, between answers too (docs/adr/0021).
  deskMs: 12 * 60 * 60_000,
  // How much longer its box waits for its files to be kept: for a copy that may
  // be under way, and then the last one.
  leaveMs: 10 * 60_000,
  // Characters of a command's output, of each of its two streams.
  output: 30_000,
  // What the link gives a desktop to pass on, since whatever is on one that took
  // longer is lost: a handover, the one before it that may be under way, and
  // some for a slow machine. A third that waits for both isn't counted, so ask
  // for one at a time.
  passMs: 2 * PASS_MS + 10_000,
  path: 1000,
  runMs: 10 * 60_000,
} as const;

export type BoxRequest =
  // A line to something that goes on in it, such as its screen. Once answered,
  // the connection is that line.
  | { op: "attach"; env: string; to: string }
  // Of a desktop: the size of what was kept of its files and then its bytes,
  // to put back before anybody has it.
  | { op: "bring"; env: string; size: number }
  | { op: "close"; env: string }
  | { op: "get"; env: string; path: string; most: number }
  // Of a desktop: the person's files, no more than `most` bytes. ends: the
  // programs are closed first, as when it passes on empty, and nobody has it
  // again. Otherwise they stand still for as long as it takes. Ask for nothing
  // else but lines until it is answered.
  | { op: "keep"; env: string; ends: boolean; most: number }
  // network: what runs in it may be let out, one address at a time (way-out.ts).
  | { op: "open"; env: string; lifeMs: number; network?: true }
  // Answered once the code calls out, and from then on the two are one line.
  | { op: "out"; env: string }
  // Of a desktop: from now on it is of this turn, and what was asked in another
  // is refused. fresh: nothing of the one before is left on it. Answered once
  // all that is done, which may take BOX_LIMITS.passMs.
  | { op: "pass"; env: string; fresh: boolean; turn: number }
  // What its own check finds (desk/probe.ts).
  | { op: "probe"; env: string }
  | { op: "put"; env: string; path: string; size: number }
  | {
      op: "run";
      env: string;
      command: string;
      output: number;
      timeoutMs: number;
    };

export type BoxRefusal =
  // Something else is running in it.
  | "busy"
  // Nothing more can be started in it.
  | "crowded"
  | "invalid"
  // No such file, or not one that can be read or written there.
  | "missing"
  // It has no room left for the file.
  | "no-room"
  // Not the environment it was opened for.
  | "not-open"
  | "taken"
  | "timeout"
  | "too-big";

const REFUSALS: ReadonlySet<unknown> = new Set<BoxRefusal>([
  "busy",
  "crowded",
  "invalid",
  "missing",
  "no-room",
  "not-open",
  "taken",
  "timeout",
  "too-big",
]);

export const isBoxRefusal = (v: unknown): v is BoxRefusal => REFUSALS.has(v);

export interface Ran {
  // Null when a signal ended it.
  code: number | null;
  // Whether something was left out of the middle of what it said.
  cut: boolean;
  stderr: string;
  stdout: string;
  timedOut: boolean;
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// Where what runs in a box with a network finds its way out: this address of
// its own, and no other.
export const WAY_OUT = { host: "127.0.0.1", port: 3128 } as const;

const text = (v: unknown, most: number): v is string =>
  typeof v === "string" && v !== "" && v.length <= most && !v.includes("\0");

const whole = (v: unknown, least: number, most: number): v is number =>
  Number.isSafeInteger(v) && Number(v) >= least && Number(v) <= most;

// Each change of hands is a higher one (src/core/browser-control.ts).
export const isTurn = (v: unknown): v is number =>
  whole(v, 1, Number.MAX_SAFE_INTEGER);

const ENVIRONMENT = /^[\w-]{1,64}$/u;
const ATTACHED = /^[a-z][a-z\d-]{0,31}$/u;

function fileRequest(
  { most, op, path, size }: Record<string, unknown>,
  env: string
): BoxRequest | undefined {
  if (!text(path, BOX_LIMITS.path)) {
    return undefined;
  }
  if (op === "put" && whole(size, 0, BOX_LIMITS.file)) {
    return { env, op, path, size };
  }
  return op === "get" && whole(most, 0, BOX_LIMITS.file)
    ? { env, most, op, path }
    : undefined;
}

function runRequest(
  { command, op, output, timeoutMs }: Record<string, unknown>,
  env: string
): BoxRequest | undefined {
  return op === "run" &&
    text(command, BOX_LIMITS.command) &&
    Buffer.byteLength(command) <= BOX_LIMITS.commandBytes &&
    whole(output, 1, BOX_LIMITS.output) &&
    whole(timeoutMs, 1, BOX_LIMITS.runMs)
    ? { command, env, op, output, timeoutMs }
    : undefined;
}

// What only a desktop is asked.
function deskRequest(
  { ends, fresh, most, op, size, turn }: Record<string, unknown>,
  env: string
): BoxRequest | undefined {
  if (op === "pass" && isTurn(turn) && typeof fresh === "boolean") {
    return { env, fresh, op, turn };
  }
  if (op === "bring" && whole(size, 1, BOX_LIMITS.kept)) {
    return { env, op, size };
  }
  return op === "keep" &&
    typeof ends === "boolean" &&
    whole(most, 1, BOX_LIMITS.kept)
    ? { ends, env, most, op }
    : undefined;
}

// Undefined: not a request a box takes.
export function boxRequest(v: unknown): BoxRequest | undefined {
  if (!isRecord(v)) {
    return undefined;
  }
  const { env, lifeMs, network, op, to } = v;
  if (typeof env !== "string" || !ENVIRONMENT.test(env)) {
    return undefined;
  }
  if (op === "close" || op === "out" || op === "probe") {
    return { env, op };
  }
  if (op === "attach" && typeof to === "string" && ATTACHED.test(to)) {
    return { env, op, to };
  }
  if (
    op === "open" &&
    whole(lifeMs, 1, BOX_LIMITS.deskMs + BOX_LIMITS.leaveMs)
  ) {
    return { env, lifeMs, op, ...(network === true ? { network } : {}) };
  }
  return deskRequest(v, env) ?? runRequest(v, env) ?? fileRequest(v, env);
}

// What the line that stands for what was left out may add to an output.
const CUT_LINE = 100;

// What a run that could say so much answered, from a box that is not trusted.
// Undefined: not an answer.
export function ranOf(v: unknown, output: number): Ran | undefined {
  if (!isRecord(v)) {
    return undefined;
  }
  const { code, cut, stderr, stdout, timedOut } = v;
  const most = output + CUT_LINE;
  return (code === null || whole(code, 0, 255)) &&
    typeof cut === "boolean" &&
    typeof timedOut === "boolean" &&
    typeof stderr === "string" &&
    typeof stdout === "string" &&
    stderr.length <= most &&
    stdout.length <= most
    ? { code, cut, stderr, stdout, timedOut }
    : undefined;
}

// For a connection whose other side may write a byte at a time. What waits to be
// read or sent is held as it came, and each piece has a cost of its own, so
// little may wait here. The rest waits where it came from.
export const LITTLE_WAITS = { highWaterMark: 256 } as const;

export const lineOf = (v: unknown): string => `${JSON.stringify(v)}\n`;

const NEWLINE = 10;
// Most lines are shorter.
const LINE_START = 1024;

// Something to read, or its end.
export async function readable(stream: Readable): Promise<void> {
  if (stream.destroyed || stream.readableEnded) {
    throw new Error("The line ended before it was whole");
  }
  const seen = new AbortController();
  const { signal } = seen;
  try {
    await Promise.race(
      ["readable", "end", "close"].map(async (event) => {
        await once(stream, event, { signal });
      })
    );
  } finally {
    seen.abort();
  }
}

// The first line. What came after it goes back to the stream.
export async function firstLine(
  stream: Readable,
  most: number = BOX_LIMITS.line
): Promise<string> {
  // One, and longer when it has to be: a part has a cost of its own, however
  // short it is.
  let held = Buffer.allocUnsafeSlow(Math.min(most, LINE_START));
  let size = 0;
  for (;;) {
    const chunk: unknown = stream.read();
    if (Buffer.isBuffer(chunk)) {
      const at = chunk.indexOf(NEWLINE);
      const part = at === -1 ? chunk : chunk.subarray(0, at);
      const needed = size + part.length;
      if (needed > most) {
        throw new Error("The line is too long");
      }
      if (needed > held.length) {
        const longer = Buffer.allocUnsafeSlow(
          Math.min(most, Math.max(needed, held.length * 2))
        );
        held.copy(longer, 0, 0, size);
        held = longer;
      }
      size += part.copy(held, size);
      if (at !== -1) {
        if (at + 1 < chunk.length) {
          stream.unshift(chunk.subarray(at + 1));
        }
        return held.toString("utf-8", 0, size);
      }
    } else {
      // oxlint-disable-next-line no-await-in-loop -- one part after the other
      await readable(stream);
    }
  }
}

export async function readLine(stream: Readable): Promise<unknown> {
  const said: unknown = JSON.parse(await firstLine(stream));
  return said;
}

// Passes bytes on, up to a size it was told. More than that ends it.
export class Counted extends Transform {
  left: number;

  constructor(size: number) {
    super();
    this.left = size;
  }

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    done: (error?: Error | null, data?: Buffer) => void
  ): void {
    this.left -= chunk.length;
    if (this.left < 0) {
      done(new Error("More bytes than it said"));
    } else {
      done(null, chunk);
    }
  }
}
