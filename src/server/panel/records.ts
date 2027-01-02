// The record of each server in a file of its own, named by the id that its key
// leads to and by nothing a server says. So no server reaches another's.
import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";

import { kept, keep, KeptError } from "./kept";
import { NEW_RECORD } from "./record";
import type { ServerRecord } from "./record";
import { summaryIn } from "./summary";

const FORMAT = 1;
const folderIn = (folder: string): string => path.join(folder, "servers");
const fileOf = (folder: string, id: string): string =>
  path.join(folderIn(folder), `${id}.json`);

type Fields = Partial<Record<string, unknown>>;
const fieldsOf = (v: unknown): Fields =>
  typeof v === "object" && v !== null ? { ...v } : {};

const isTrouble = (v: unknown): boolean => {
  const { from, kind, slug, text } = fieldsOf(v);
  return (
    Number.isSafeInteger(from) &&
    typeof kind === "string" &&
    typeof text === "string" &&
    (slug === null || typeof slug === "string")
  );
};
const isLast = (v: unknown): boolean => {
  if (v === null) {
    return true;
  }
  const { at, summary } = fieldsOf(v);
  try {
    summaryIn(summary);
    return Number.isSafeInteger(at);
  } catch {
    return false;
  }
};
const isRecord = (v: unknown): v is ServerRecord => {
  const { format, last, open, past } = fieldsOf(v);
  return (
    format === FORMAT &&
    isLast(last) &&
    Array.isArray(open) &&
    open.every(isTrouble) &&
    Array.isArray(past) &&
    past.every(
      (one) => isTrouble(one) && Number.isSafeInteger(fieldsOf(one).to)
    )
  );
};

// One that is damaged is put aside, and that server begins again as one that
// told nothing yet: never as one that is well. One that can't be read is thrown
// on and stays where it is, or its server would lose what was known of it.
export function recordOf(
  folder: string,
  id: string,
  say: (line: string) => void
): ServerRecord {
  const file = fileOf(folder, id);
  let found: unknown;
  try {
    found = kept(file);
    if (found === undefined) {
      return NEW_RECORD;
    }
  } catch (error) {
    if (!(error instanceof KeptError && error.isDamaged)) {
      throw error;
    }
  }
  if (isRecord(found)) {
    return found;
  }
  renameSync(file, `${file}.damaged`);
  say(`${path.basename(file)} was damaged and is now beside it, as .damaged`);
  return NEW_RECORD;
}

export function keepRecord(
  folder: string,
  id: string,
  { last, open, past }: ServerRecord
): void {
  keep(fileOf(folder, id), { format: FORMAT, last, open, past });
}

const namesIn = (folder: string): string[] =>
  existsSync(folderIn(folder)) ? readdirSync(folderIn(folder)) : [];

// Of a server that was removed nothing stays.
export function dropOthers(folder: string, ids: string[]): void {
  for (const name of namesIn(folder)) {
    if (!ids.includes(name.split(".", 1)[0] ?? "")) {
      rmSync(path.join(folderIn(folder), name), { force: true });
    }
  }
}

// What a write that was cut short left (kept.ts), for when nothing is writing.
export function dropHalves(folder: string): void {
  for (const name of namesIn(folder)) {
    if (/\.json\.[0-9a-f]{12}$/u.test(name)) {
      rmSync(path.join(folderIn(folder), name), { force: true });
    }
  }
}
