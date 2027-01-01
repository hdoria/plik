// What a server with installations tells the team's panel of them
// (docs/installations-panel.md): states, sizes, counts, ages and what is wrong.
// `npm run installations -- --panel` writes it (ops/panel.ts) and the panel
// reads it, each with this file, which needs no package: the commands of a
// server run in a clone without them.
//
// What arrives is not to be trusted, also with the right key. Only what is
// named here is kept, each in its own shape and no larger than it may be.

export const FORMAT = 1;
// Of everything in one body, in bytes.
export const LARGEST = 1_000_000;
const MOST = { installations: 100, kinds: 60, problems: 30 } as const;
// Characters of a problem, of a state or an address, and of a name.
export const TEXT = 300;
export const WORD = 200;
export const NAME = 100;

export interface Problem {
  // What it is about, which stays the same while the text changes.
  kind: string;
  text: string;
}

interface Found {
  problems: Problem[];
  // The kinds that this run could not look at, which doesn't make them well.
  unchecked: string[];
}

// `null` is what wasn't measured.
export interface InstallationSummary extends Found {
  backupAt: number | "damaged" | "never" | null;
  database: string;
  databaseBytes: number | null;
  replies: { oldestMs: number; running: number; waiting: number } | null;
  server: string;
  slug: string;
  url: string | null;
  version: string | null;
}

export interface Measured extends Found {
  // By the clock of that server.
  checkedAt: number;
  disk: { freeBytes: number; totalBytes: number } | null;
  format: typeof FORMAT;
  installations: InstallationSummary[];
}

// Nothing could be looked at, and why. `slugs`: the installations it has.
export interface Unmeasured {
  checkedAt: number;
  format: typeof FORMAT;
  slugs: string[];
  unmeasured: Problem;
}

export type Summary = Measured | Unmeasured;

// Says which field is wrong, and never what was in it.
export class SummaryError extends Error {
  override name = "SummaryError";
}

const wrong = (at: string, why: string): never => {
  throw new SummaryError(`${at} ${why}`);
};

type Fields = Record<string, unknown>;

const fieldsOf = (v: unknown, at: string): Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? { ...v }
    : wrong(at, "must be an object");

// In one line, with nothing that a terminal or a page would hide or obey.
export const lineOf = (text: string): string =>
  text
    .replaceAll(/\s+/gu, " ")
    .replaceAll(/[\p{Cc}\p{Cf}\p{Cs}]/gu, "")
    .trim();

function textOf(v: unknown, at: string, most: number): string {
  if (typeof v !== "string" || v.length > most) {
    return wrong(at, `must be a text of up to ${most} characters`);
  }
  return lineOf(v);
}

function numberOf(v: unknown, at: string): number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0
    ? v
    : wrong(at, "must be a whole number");
}

const orNull = <T>(v: unknown, read: (value: unknown) => T): T | null =>
  v === null ? null : read(v);

function listOf<T>(
  v: unknown,
  at: string,
  most: number,
  each: (value: unknown, where: string) => T
): T[] {
  return Array.isArray(v) && v.length <= most
    ? v.map((one, i) => each(one, `${at}[${i}]`))
    : wrong(at, `must be a list of up to ${most}`);
}

// The name of a folder: an installation's, or whatever someone left beside them.
const slugOf = (v: unknown, at: string): string => {
  const slug = textOf(v, at, NAME);
  return slug === "" ? wrong(at, "must be a name") : slug;
};

// "restore:acme" has the installation in it. One with "_" before is the panel's
// own (record.ts), so no server can say it.
const KIND = /^[a-z][a-z-]{0,40}(?::.+)?$/u;
const kindOf = (v: unknown, at: string): string => {
  const kind = textOf(v, at, NAME + 50);
  return KIND.test(kind) ? kind : wrong(at, "must be the kind of a problem");
};

function problemOf(v: unknown, at: string): Problem {
  const { kind, text } = fieldsOf(v, at);
  return {
    kind: kindOf(kind, `${at}.kind`),
    text: textOf(text, `${at}.text`, TEXT),
  };
}

const foundIn = (fields: Fields, at: string): Found => ({
  problems: listOf(fields.problems, `${at}problems`, MOST.problems, problemOf),
  unchecked: listOf(fields.unchecked, `${at}unchecked`, MOST.kinds, kindOf),
});

function onlyOnce(slugs: string[], at: string): void {
  if (new Set(slugs).size < slugs.length) {
    wrong(at, "has the same installation twice");
  }
}

function diskOf(v: unknown): NonNullable<Measured["disk"]> {
  const { freeBytes, totalBytes } = fieldsOf(v, "disk");
  const disk = {
    freeBytes: numberOf(freeBytes, "disk.freeBytes"),
    totalBytes: numberOf(totalBytes, "disk.totalBytes"),
  };
  return disk.totalBytes > 0 && disk.freeBytes <= disk.totalBytes
    ? disk
    : wrong("disk", "can't have more free than there is");
}

function installationOf(v: unknown, at: string): InstallationSummary {
  const fields = fieldsOf(v, at);
  const { backupAt } = fields;
  return {
    backupAt:
      backupAt === "never" || backupAt === "damaged"
        ? backupAt
        : orNull(backupAt, (time) => numberOf(time, `${at}.backupAt`)),
    database: textOf(fields.database, `${at}.database`, WORD),
    databaseBytes: orNull(fields.databaseBytes, (bytes) =>
      numberOf(bytes, `${at}.databaseBytes`)
    ),
    ...foundIn(fields, `${at}.`),
    replies: orNull(fields.replies, (given) => {
      const replies = fieldsOf(given, `${at}.replies`);
      return {
        oldestMs: numberOf(replies.oldestMs, `${at}.replies.oldestMs`),
        running: numberOf(replies.running, `${at}.replies.running`),
        waiting: numberOf(replies.waiting, `${at}.replies.waiting`),
      };
    }),
    server: textOf(fields.server, `${at}.server`, WORD),
    slug: slugOf(fields.slug, `${at}.slug`),
    url: orNull(fields.url, (url) => textOf(url, `${at}.url`, WORD)),
    version: orNull(fields.version, (name) =>
      textOf(name, `${at}.version`, WORD)
    ),
  };
}

export function summaryIn(input: unknown): Summary {
  const fields = fieldsOf(input, "The summary");
  if (fields.format !== FORMAT) {
    return wrong("format", `must be ${FORMAT}: the two are of other versions`);
  }
  const head = {
    checkedAt: numberOf(fields.checkedAt, "checkedAt"),
    format: FORMAT,
  } as const;
  if (fields.unmeasured !== undefined) {
    const slugs = listOf(fields.slugs, "slugs", MOST.installations, slugOf);
    onlyOnce(slugs, "slugs");
    return {
      ...head,
      slugs,
      unmeasured: problemOf(fields.unmeasured, "unmeasured"),
    };
  }
  const installations = listOf(
    fields.installations,
    "installations",
    MOST.installations,
    installationOf
  );
  onlyOnce(
    installations.map(({ slug }) => slug),
    "installations"
  );
  return {
    ...head,
    disk: orNull(fields.disk, diskOf),
    ...foundIn(fields, ""),
    installations,
  };
}
