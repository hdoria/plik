// Tells by email what `npm run installations` finds wrong, once when it begins
// and once when it is over (docs/new-client.md, "Be told by email"). What it
// needs is the host's own, in <root>/_alerts, and no installation is asked to
// send anything: the one that fell could not.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { mailConfig } from "../src/server/mail-config";
import type { MailConfig } from "../src/server/mail-config";
import { signInEmail } from "../src/shared/sign-in-email";
import {
  checkRoot,
  dropHalf,
  printable,
  privateDir,
  readEnv,
  takeTurn,
  writeFile,
} from "./installation";
import type { HostStatus } from "./installations";
import { rootFlag } from "./new-client";
import { NotSentError, sendEmail } from "./smtp";
import type { Email, Sending } from "./smtp";

// Something is told when a later run still finds it, and over when a later run
// still doesn't. An update, or a site that missed one answer, tells nobody. The
// timer runs every 5 minutes.
const LATER = 4 * 60_000;
// Of what is kept between runs.
const FORMAT = 1;

export interface Deps extends Sending {
  now: () => number;
  say: (line: string) => void;
}

interface Found {
  kind: string;
  // Of the host itself when `null`.
  slug: string | null;
  text: string;
}

export interface Entry extends Found {
  at: number;
  // `due` is what an email has to say and none did yet.
  stage: "due" | "new" | "told";
  // Since when no run finds it.
  wellAt: number | null;
}

interface Reading {
  found: Found[];
  slugs: string[];
  // What this run could not look at, which stays as it was.
  unknown: (one: Found) => boolean;
}

const same =
  (one: Found) =>
  (other: Found): boolean =>
    one.kind === other.kind && one.slug === other.slug;

const saying = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// A disk that is full, or that went read-only, is one of the things to tell. So
// what only prepares the folder doesn't stop there.
const NOTHING_FITS = new Set<unknown>(["EDQUOT", "ENOSPC", "EROFS"]);
function ifItFits<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      NOTHING_FITS.has(error.code)
    ) {
      return undefined;
    }
    throw error;
  }
}

function readingOf(host: HostStatus): Reading {
  const rows = [{ ...host, slug: null }, ...host.installations];
  return {
    found: rows.flatMap(({ kinds, problems, slug }) =>
      problems.map((text, i) => ({ kind: kinds[i] ?? "other", slug, text }))
    ),
    slugs: host.installations.map(({ slug }) => slug),
    unknown: ({ kind, slug }) =>
      rows.some((row) => row.slug === slug && row.unchecked.includes(kind)),
  };
}

// Docker didn't answer, no installation is there, or what nobody expected.
function failedReading(error: unknown): Reading {
  const named =
    error instanceof Error && "kind" in error && "slugs" in error
      ? error
      : { kind: "check", slugs: [] };
  return {
    found: [{ kind: String(named.kind), slug: null, text: saying(error) }],
    slugs: Array.isArray(named.slugs) ? named.slugs.map(String) : [],
    // A root that is empty has what was wrong with an installation no more.
    unknown: ({ slug }) => named.kind !== "empty" || slug === null,
  };
}

// This run has to have looked, and not only an earlier one.
const overIn =
  (reading: Reading, now: number) =>
  (entry: Entry): boolean =>
    entry.wellAt !== null &&
    now - entry.wellAt >= LATER &&
    !reading.unknown(entry);

function entriesAfter(before: Entry[], reading: Reading, now: number): Entry[] {
  const isOver = overIn(reading, now);
  const known = before
    .map((entry): Entry => {
      const seen = reading.found.find(same(entry));
      if (seen) {
        const lasts = entry.stage === "new" && now - entry.at >= LATER;
        return {
          ...entry,
          stage: lasts ? "due" : entry.stage,
          text: seen.text,
          wellAt: null,
        };
      }
      return reading.unknown(entry)
        ? entry
        : { ...entry, wellAt: entry.wellAt ?? now };
    })
    // Gone before it was worth telling.
    .filter((entry) => entry.stage !== "new" || !isOver(entry));
  const fresh = reading.found
    .filter((one) => !before.some(same(one)))
    .map((one): Entry => ({ ...one, at: now, stage: "new", wellAt: null }));
  return [...known, ...fresh];
}

const isDue = ({ stage, wellAt }: Entry): boolean =>
  stage === "due" && wellAt === null;

const time = (at: number): string =>
  `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;

const nameOf = ({ slug }: Found): string => slug ?? "this host";

// "acme (server, site), this host (disk)"
function namesOf(entries: Entry[]): string {
  const kinds = new Map<string, string[]>();
  for (const one of entries) {
    kinds.set(nameOf(one), [...(kinds.get(nameOf(one)) ?? []), one.kind]);
  }
  return [...kinds]
    .map(([name, all]) => `${name} (${all.join(", ")})`)
    .join(", ");
}

// Only what the command itself shows, and nothing in it that breaks a line.
function emailOf(
  entries: Entry[],
  o: { note: string[]; now: number; reading: Reading; root: string }
): Omit<Email, "to"> | undefined {
  const { slugs } = o.reading;
  const due = entries.filter(isDue);
  const over = entries.filter(overIn(o.reading, o.now));
  if (due.length + over.length === 0) {
    return undefined;
  }
  const subject = (say: (some: Entry[]) => string): string =>
    `PopOS: ${[
      ...(due.length > 0 ? [`problem: ${say(due)}`] : []),
      ...(over.length > 0 ? [`over: ${say(over)}`] : []),
    ].join("; ")}`;
  const part = (
    title: string,
    some: Entry[],
    when: (one: Entry) => string
  ): string[] =>
    some.length === 0
      ? []
      : [
          title,
          ...some.map((one) => {
            const what = printable(one.text.replaceAll(/\s*[\r\n]\s*/gu, " "));
            return `- ${printable(nameOf(one))}: ${what} (${when(one)})`;
          }),
          "",
        ];
  const since = ({ at }: Entry): string => `since ${time(at)}`;
  const between = ({ at, slug, wellAt }: Entry): string => {
    const gone = slug !== null && !slugs.includes(slug);
    return `${time(at)} to ${time(wellAt ?? o.now)}${gone ? `, and it is not in ${o.root} any more` : ""}`;
  };
  const rest = entries.filter(
    (one) => one.stage === "told" && !over.includes(one)
  );
  const whole = subject(namesOf);
  const flag = rootFlag(o.root);
  return {
    subject:
      whole.length <= 120 ? whole : subject((some) => String(some.length)),
    text: [
      ...part("PROBLEM", due, since),
      ...part("OVER", over, between),
      ...part("NOT OVER YET", rest, since),
      ...o.note.flatMap((line) => [line, ""]),
      ...(slugs.length > 0
        ? [`This host has: ${printable(slugs.join(", "))}`]
        : []),
      `Seen at ${time(o.now)}. To see how it is now: npm run installations${flag && ` --${flag}`}`,
      "",
    ].join("\n"),
  };
}

const isTime = (value: unknown): boolean =>
  Number.isSafeInteger(value) && Number(value) >= 0;

const isEntry = (value: unknown): value is Entry => {
  const one: Partial<Record<keyof Entry, unknown>> =
    typeof value === "object" && value !== null ? value : {};
  return (
    typeof one.kind === "string" &&
    typeof one.text === "string" &&
    (one.slug === null || typeof one.slug === "string") &&
    isTime(one.at) &&
    (one.wellAt === null || isTime(one.wellAt)) &&
    ["due", "new", "told"].includes(String(one.stage))
  );
};

const isKept = (value: unknown): value is { entries: Entry[] } =>
  typeof value === "object" &&
  value !== null &&
  "format" in value &&
  value.format === FORMAT &&
  "entries" in value &&
  Array.isArray(value.entries) &&
  value.entries.every(isEntry);

// What the last run left. When it can't be read, everything is told again,
// which is better than nothing told.
function entriesIn(file: string, { now, say }: Deps): Entry[] {
  if (!existsSync(file)) {
    return [];
  }
  try {
    const kept: unknown = JSON.parse(readFileSync(file, "utf-8"));
    if (isKept(kept)) {
      const at = now();
      // A clock that was ahead must not hold one back.
      return kept.entries.map((one) => ({
        ...one,
        at: Math.min(one.at, at),
        wellAt: one.wellAt === null ? null : Math.min(one.wellAt, at),
      }));
    }
  } catch {
    // Said below.
  }
  say(`${file} can't be read, so what is still wrong is told again`);
  return [];
}

// No installation can have this name, since a slug has no underscore.
const folderIn = (root: string): string => path.join(root, "_alerts");

function settingsIn(root: string): { mail: MailConfig; to: string } {
  const folder = folderIn(root);
  const file = path.join(folder, "email.env");
  if (!existsSync(file)) {
    throw new Error(
      `${file} is missing, so nobody can be told. docs/new-client.md, "Be told by email", says what goes in it`
    );
  }
  // The file has a password, and a closed folder keeps everyone else from it.
  ifItFits(() => {
    privateDir(folder);
  });
  const env = readEnv(file);
  let mail: MailConfig | undefined;
  try {
    mail = mailConfig(env);
  } catch (error) {
    throw new Error(`${file}: ${saying(error)}`, { cause: error });
  }
  if (!mail) {
    throw new Error(`${file}: TUCANO_SMTP_HOST is missing`);
  }
  const to = signInEmail(env.POPOS_ALERTS_TO);
  if (to === undefined) {
    throw new Error(
      `${file}: POPOS_ALERTS_TO must be the address to tell, like ops@example.com`
    );
  }
  return { mail, to };
}

async function read(
  look: () => Promise<HostStatus>,
  d: Deps
): Promise<Reading> {
  try {
    return readingOf(await look());
  } catch (error) {
    d.signal.throwIfAborted();
    d.say(saying(error));
    return failedReading(error);
  }
}

// Whether it went.
async function send(mail: MailConfig, email: Email, d: Deps): Promise<boolean> {
  try {
    await sendEmail(mail, email, d);
    d.say(`Told ${email.to}: ${email.subject}`);
    return true;
  } catch (error) {
    if (!(error instanceof NotSentError)) {
      throw error;
    }
    d.say(
      `The email ${error.perhaps ? "may not have gone" : "did not go"}, so the next run sends it again. ${error.message}`
    );
    return false;
  }
}

// False when it could not tell someone, or not keep what it told.
export async function alert(
  given: string,
  look: () => Promise<HostStatus>,
  d: Deps
): Promise<boolean> {
  const root = checkRoot(given);
  const { mail, to } = settingsIn(root);
  const file = path.join(folderIn(root), "state.json");
  const save = (entries: Entry[]): void => {
    writeFile(
      file,
      `${JSON.stringify({ entries, format: FORMAT }, null, 2)}\n`
    );
  };
  // A turn of its own: whoever changes the installations isn't held.
  const done = ifItFits(() => takeTurn(folderIn(root)));
  try {
    dropHalf(file);
    const reading = await read(look, d);
    const now = d.now();
    const note: string[] = [];
    let entries = entriesAfter(entriesIn(file, d), reading, now);
    // Before the email, or one that doesn't go could be forgotten.
    try {
      save(entries);
    } catch (error) {
      // A full disk is one of the things to tell, and no later run will know
      // that this one found it.
      note.push(
        `What was told can't be kept, so every run tells it again: ${printable(saying(error))}`
      );
      d.say(note.join(" "));
      entries = entries.map((one) =>
        one.stage === "new" ? { ...one, stage: "due" } : one
      );
    }
    const email = emailOf(entries, { note, now, reading, root });
    if (email && !(await send(mail, { ...email, to }, d))) {
      return false;
    }
    if (note.length > 0) {
      return false;
    }
    if (email) {
      const isOver = overIn(reading, now);
      save(
        entries
          .filter((one) => !isOver(one))
          .map((one) => (isDue(one) ? { ...one, stage: "told" } : one))
      );
    }
    return true;
  } finally {
    done?.();
  }
}

export async function alertTest(given: string, d: Deps): Promise<void> {
  const { mail, to } = settingsIn(checkRoot(given));
  const test = {
    subject: "PopOS: a test of the alerts",
    text: "This is only a test. When an installation of this host has a problem, an email like this one says so.\n",
    to,
  };
  try {
    await sendEmail(mail, test, d);
  } catch (error) {
    throw error instanceof NotSentError && error.perhaps
      ? new Error(
          `Could not confirm that the test went, so look for it at ${to}. ${error.message}`,
          { cause: error }
        )
      : error;
  }
  d.say(`Sent a test to ${to}`);
}
