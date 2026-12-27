// The agents file someone gives new-client for the owner (docs/new-client.md, "With
// a team ready"), looked at before anything is written: whether it is one, whole and
// of a version this knows. The server reads the rest of it, with
// src/core/postgres/agent-transfer-format.ts, and test/ready-team-file.test.ts
// checks that both take the same ones. Apart from that reader because this runs on
// a host where the packages were never installed.
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

const MOST = 1_000_000;
// A character takes four bytes at most.
const MOST_BYTES = MOST * 4;
// Markdown for a person, and the same team as JSON in a block of its own.
const TUCANO = /```json (?:tucano-team|agent-desk-team)\n/u;

const DAMAGED = "it is cut short or damaged. Export it again";
const NOT_ONE = "it isn't an agents file";
const TOO_LONG = "it has too much text for one file. Use fewer agents";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const textOf = (bytes: Uint8Array): string => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Never the error's own words: they could quote the file.
    throw new Error(NOT_ONE);
  }
};

const parsed = (json: string): Record<string, unknown> => {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error(DAMAGED);
  }
  if (!isRecord(value)) {
    throw new Error(DAMAGED);
  }
  return value;
};

// What it says, and the newest version of that kind of file.
const opened = (text: string): [Record<string, unknown>, number] => {
  if (text.startsWith("{")) {
    const data = parsed(text);
    if (data.format !== "popos-agents") {
      throw new Error(NOT_ONE);
    }
    return [data, 2];
  }
  const opening = TUCANO.exec(text);
  if (!opening) {
    throw new Error(NOT_ONE);
  }
  const start = opening.index + opening[0].length;
  const end = text.indexOf("\n```", start);
  if (end === -1) {
    throw new Error(DAMAGED);
  }
  return [parsed(text.slice(start, end)), 1];
};

export function checkAgentsText(given: string): void {
  if (given.length > MOST) {
    throw new Error(TOO_LONG);
  }
  const text = given
    .replace(/^\uFEFF/u, "")
    .replaceAll("\r\n", "\n")
    .trim();
  const [data, newest] = opened(text);
  const { agents, version } = data;
  if (typeof version === "number" && version > newest) {
    throw new Error(
      "it comes from a newer version. Bring this checkout up to date to use it"
    );
  }
  if ((version !== 1 && version !== newest) || !Array.isArray(agents)) {
    throw new Error(DAMAGED);
  }
  if (agents.length === 0) {
    throw new Error("there are no agents in it");
  }
}

export function agentsFile(given: string): { file: string; text: string } {
  const file = path.resolve(given);
  const found = statSync(file, { throwIfNoEntry: false });
  if (found?.isFile() !== true) {
    throw new Error(`There is no agents file at ${file}`);
  }
  try {
    if (found.size > MOST_BYTES) {
      throw new Error(TOO_LONG);
    }
    const text = textOf(readFileSync(file));
    checkAgentsText(text);
    return { file, text };
  } catch (error) {
    const why = error instanceof Error ? error.message : "it can't be read";
    throw new Error(`Cannot use ${file}: ${why}`, { cause: error });
  }
}
