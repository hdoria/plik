// What the runner's link and the way out of a box say to each other
// (docs/adr/0016), as the link and a box do (protocol.ts): one request a
// connection, a line of JSON. Only the link calls. The way out can answer, never
// ask, and the link takes it for one that an agent's code may have taken over.
import { isIP } from "node:net";

import { isRecord } from "./protocol.ts";

export type OutRequest =
  // It is over, whatever became of it.
  | { op: "drop"; env: string; id: string }
  // The server lets the code go where it asked, but for these addresses.
  | { op: "go"; env: string; id: string; kept: Range[] }
  // Whether it is there at all.
  | { op: "look" }
  // It serves this environment for as long as the connection lasts, and exits.
  | { op: "open"; env: string }
  // The bytes of a call of the code's follow. Answered with where it wants to
  // go, and once it may, with what comes back from there.
  | { op: "read"; env: string; id: string };

export type Range = [net: string, bits: number];

// How it went. inside: an address the code is kept from.
export const WENT = ["failed", "inside", "open"] as const;
export type Went = (typeof WENT)[number];

// Of an answer's line. The longest has the name of a place.
export const ANSWER_LINE = 1000;

const ID = /^[\w-]{1,64}$/u;

const isId = (v: unknown): v is string => typeof v === "string" && ID.test(v);

const isRange = (v: unknown): v is Range =>
  Array.isArray(v) &&
  v.length === 2 &&
  typeof v[0] === "string" &&
  isIP(v[0]) !== 0 &&
  Number.isSafeInteger(v[1]) &&
  Number(v[1]) >= 0 &&
  Number(v[1]) <= (isIP(v[0]) === 6 ? 128 : 32);

// Undefined: not a request a way out takes.
export function outRequest(v: unknown): OutRequest | undefined {
  if (!isRecord(v)) {
    return undefined;
  }
  const { env, id, kept, op } = v;
  if (op === "look") {
    return { op };
  }
  if (!isId(env)) {
    return undefined;
  }
  if (op === "open") {
    return { env, op };
  }
  if (!isId(id)) {
    return undefined;
  }
  if (op === "drop" || op === "read") {
    return { env, id, op };
  }
  return op === "go" && Array.isArray(kept) && kept.every(isRange)
    ? { env, id, kept, op }
    : undefined;
}
