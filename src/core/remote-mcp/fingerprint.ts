// A tool as its service described it, as one short word: the same as long as
// its name, its description, its arguments and whether it only reads are. And
// what goes to one, the same whatever the order it was written in.
import { createHash } from "node:crypto";

import type { RemoteTool } from "./session";

// The database gives a schema back with its keys in an order of its own.
const ordered = (v: unknown): unknown => {
  if (Array.isArray(v)) {
    return v.map(ordered);
  }
  return typeof v === "object" && v !== null
    ? Object.entries(v)
        .toSorted(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, held]) => [key, ordered(held)])
    : v;
};

const wordFor = (v: unknown): string =>
  createHash("sha256").update(JSON.stringify(v)).digest("base64url");

export const argumentsPrint = (args: Record<string, unknown>): string =>
  wordFor(ordered(args));

export const fingerprintOf = ({
  description,
  inputSchema,
  name,
  reads,
}: Omit<RemoteTool, "audience" | "screen">): string =>
  wordFor([name, reads, description, ordered(inputSchema)]);
