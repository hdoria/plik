// Tells by email what `npm run installations` finds wrong, once when it begins
// and once when it is over (docs/new-client.md, "Be told by email"). What it
// needs is the host's own, in <root>/_alerts, and no installation is asked to
// send anything: the one that fell could not.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, rmSync } from "node:fs";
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
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LATER = 4 * MINUTE;
// Of what is kept between runs.
const FORMAT = 1;

// What only the alerts can find wrong: an installation's folder that was there
// and isn't, and a disk that doesn't keep what was told.
const FOLDER = "folder";
const MEMORY = "alerts";

export interface Deps extends Sending {
  now: () => number;
  // The folder in memory that systemd gives to the service, if it does
  // (RuntimeDirectory= in deploy/systemd/popos-installations.service).
  runtime?: string | undefined;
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

// What goes from one run to the next.
interface Kept {
  // When. Always later than the one before it, even if the clock went back, so
  // that of two the newest is known.
  at: number;
  entries: Entry[];
  // How long the last runs were apart, which says how often the timer runs.
  gaps: number[];
  // The installations that were there.
  slugs: string[];
  // Since when it isn't known whether an email went.
  telling?: number | undefined;
}

interface Reading {
  found: Found[];
  // The installations that are there. `null` when nobody could look, which is
  // not the same as none.
  slugs: string[] | null;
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
      : { kind: "check", slugs: null };
  return {
    found: [{ kind: String(named.kind), slug: null, text: saying(error) }],
    slugs: Array.isArray(named.slugs) ? named.slugs.map(String) : null,
    unknown: () => true,
  };
}

// With the installations that were there before and are not now. What was wrong
// with one of them isn't over: it stays until the email that says it is gone.
function withGone(reading: Reading, before: string[], root: string): Reading {
  const { slugs } = reading;
  const gone =
    slugs === null ? [] : before.filter((slug) => !slugs.includes(slug));
  return {
    found: [
      ...reading.found,
      ...gone.map((slug) => ({
        kind: FOLDER,
        slug,
        text: `folder: missing from ${root}`,
      })),
    ],
    slugs,
    unknown: (one) => {
      if (one.kind === FOLDER) {
        return slugs === null;
      }
      // Every run tries to keep what it told.
      return (
        one.kind !== MEMORY &&
        ((one.slug !== null && gone.includes(one.slug)) || reading.unknown(one))
      );
    },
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

// Whether something waited until this run to be worth telling, so that no email
// can have told it. Once `due` it stays so until an email is answered, also when
// it comes and goes, so it is the first time only once.
const isFirstTime = (before: Entry[], entries: Entry[]): boolean =>
  entries.some((one) => isDue(one) && before.find(same(one))?.stage === "new");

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

// What an email has to say. An installation that is gone takes along all that
// was wrong with it, and nothing of it is kept once that is told.
interface News {
  due: Entry[];
  gone: Entry[];
  over: Entry[];
  // Not of one that is gone.
  staying: Entry[];
  // What was told of those that are gone.
  taken: Entry[];
}

function newsIn(entries: Entry[], reading: Reading, now: number): News {
  const gone = entries.filter((one) => one.kind === FOLDER && isDue(one));
  const isOfGone = ({ slug }: Entry): boolean =>
    gone.some((one) => one.slug === slug);
  const staying = entries.filter((one) => !isOfGone(one));
  return {
    due: staying.filter(isDue),
    gone,
    over: staying.filter(overIn(reading, now)),
    staying,
    taken: entries.filter(
      (one) => isOfGone(one) && one.kind !== FOLDER && one.stage === "told"
    ),
  };
}

const isNews = ({ due, gone, over }: News): boolean =>
  due.length + gone.length + over.length > 0;

const entriesOnceTold = ({ over, staying }: News): Entry[] =>
  staying
    .filter((one) => !over.includes(one))
    .map((one) => (isDue(one) ? { ...one, stage: "told" } : one));

const names = (some: Entry[]): string => some.map(nameOf).join(", ");
const count = (some: Entry[]): string => String(some.length);

// Only what the command itself shows, and nothing in it that breaks a line.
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

function emailOf(
  { due, gone, over, staying, taken }: News,
  o: { now: number; root: string; slugs: string[] }
): Omit<Email, "to"> {
  const { slugs } = o;
  const subject = (say: typeof names, sayGone: typeof names): string =>
    `PopOS: ${[
      ...(due.length > 0 ? [`problem: ${say(due)}`] : []),
      ...(gone.length > 0 ? [`gone: ${sayGone(gone)}`] : []),
      ...(over.length > 0 ? [`over: ${say(over)}`] : []),
    ].join("; ")}`;
  const since = ({ at }: Entry): string => `since ${time(at)}`;
  const between = ({ at, wellAt }: Entry): string =>
    `${time(at)} to ${time(wellAt ?? o.now)}`;
  const andTaken = (one: Entry): string => {
    const kinds = taken
      .filter(({ slug }) => slug === one.slug)
      .map(({ kind }) => kind);
    return `${since(one)}${kinds.length > 0 ? `, and with it ends what was told of it: ${kinds.join(", ")}` : ""}`;
  };
  const rest = staying.filter(
    (one) => one.stage === "told" && !over.includes(one)
  );
  const whole = subject(namesOf, names);
  const flag = rootFlag(o.root);
  return {
    subject: whole.length <= 120 ? whole : subject(count, count),
    text: [
      ...part("PROBLEM", due, since),
      ...part("GONE", gone, andTaken),
      ...(gone.length > 0
        ? [
            'If this was on purpose, there is nothing else to do, and no other email comes about it. If not, docs/backup.md, "Restore", says how to bring an installation back.',
            "",
          ]
        : []),
      ...part("OVER", over, between),
      ...part("NOT OVER YET", rest, since),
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

// The first version of the alerts kept only `entries`.
const isKept = (
  value: unknown
): value is Partial<Kept> & Pick<Kept, "entries"> => {
  const one: Partial<Record<"format" | keyof Kept, unknown>> =
    typeof value === "object" && value !== null ? value : {};
  const { at = 0, entries, format, gaps = [], slugs = [], telling = 0 } = one;
  return (
    format === FORMAT &&
    Array.isArray(entries) &&
    entries.every(isEntry) &&
    isTime(at) &&
    isTime(telling) &&
    Array.isArray(gaps) &&
    gaps.every(isTime) &&
    Array.isArray(slugs) &&
    slugs.every((slug) => typeof slug === "string")
  );
};

function keptIn(file: string, now: number): Kept | undefined {
  let kept: unknown;
  try {
    kept = JSON.parse(readFileSync(file, "utf-8"));
  } catch {
    return undefined;
  }
  if (!isKept(kept)) {
    return undefined;
  }
  const { at = 0, entries, gaps = [], slugs = [], telling } = kept;
  return {
    at,
    // A clock that was ahead must not hold one back.
    entries: entries.map((one) => ({
      ...one,
      at: Math.min(one.at, now),
      wellAt: one.wellAt === null ? null : Math.min(one.wellAt, now),
    })),
    gaps,
    slugs: [
      ...new Set([...slugs, ...entries.flatMap(({ slug }) => slug ?? [])]),
    ],
    telling,
  };
}

// What the last run left. When it can't be read, everything is told again,
// which is better than nothing told.
function lastKept(files: string[], now: number, d: Deps): Kept {
  const there = files.filter((file) => existsSync(file));
  const [last] = there
    .flatMap((file) => keptIn(file, now) ?? [])
    .toSorted((one, other) => other.at - one.at);
  if (last) {
    return last;
  }
  for (const file of there) {
    d.say(`${file} can't be read, so what is still wrong is told again`);
  }
  return { at: 0, entries: [], gaps: [], slugs: [] };
}

// Where to keep it while the disk doesn't. Only in a folder of this user alone:
// in any other, someone else on the host could write that all was told.
function spareIn(root: string, { runtime, say }: Deps): string | undefined {
  const folder = runtime?.split(":")[0];
  if (folder === undefined || folder === "") {
    return undefined;
  }
  try {
    const stat = lstatSync(folder);
    if (
      stat.isDirectory() &&
      stat.uid === process.getuid?.() &&
      // Closed to its group and to the others, the last two digits.
      stat.mode % 0o100 === 0
    ) {
      // One name for each root, since the services of two may share the folder.
      const name = createHash("sha256").update(root).digest("hex");
      return path.join(folder, `${name.slice(0, 16)}.json`);
    }
  } catch {
    // Said below.
  }
  say(
    `${folder} is not a folder that only this user can open, so nothing is kept there`
  );
  return undefined;
}

// The disk has a newer one, which is the one that counts.
function dropSpare(spare: string | undefined): void {
  try {
    if (spare !== undefined) {
      rmSync(spare, { force: true });
    }
  } catch {
    // The next run tries again.
  }
}

// With no way to know what was told, only the clock can space the emails: the
// first run after the last thing that was kept, and then the one nearest to each
// time that comes about once an hour. Which one that is depends on how often they
// run. The longest gap but one says it: runs by hand are closer, and a night with
// the host off is longer. With too few to know, every run tells.
function isTimeToRepeat(since: number, gaps: number[]): boolean {
  const usual = gaps.toSorted((one, other) => one - other).at(-2);
  if (usual === undefined || gaps.length < 3) {
    return true;
  }
  const age = Math.abs(since);
  // Not a whole hour, or a timer that is slower than it seemed could always run
  // at the same minute, away from all of them.
  const step = HOUR + Math.min(usual, 5 * MINUTE);
  const away = Math.abs(age - Math.round(age / step) * step);
  // Not all gaps are the same, so a little more than one gap and than half.
  return age < 1.8 * usual || away < 0.6 * usual;
}

// Whether this run leaves its email to another one.
function isHeld(
  last: Kept,
  entries: Entry[],
  isSaved: boolean,
  now: number
): boolean {
  // The run before this one was killed with its email on the way, or the emails
  // that nobody answered for can't have told what this one has to say.
  if (
    isSaved &&
    (last.telling === last.at || isFirstTime(last.entries, entries))
  ) {
    return false;
  }
  const since = last.telling ?? (isSaved ? undefined : last.at);
  return since !== undefined && !isTimeToRepeat(now - since, last.gaps);
}

function gapsAfter({ at, gaps }: Kept, now: number): number[] {
  const gap = now - at;
  return at > 0 && gap > 0 ? [...gaps, gap].slice(-10) : gaps;
}

// No installation can have this name, since a slug has no underscore.
export const folderIn = (root: string): string => path.join(root, "_alerts");

// The files in it have a password or a key, and a closed folder keeps everyone
// else from them.
export const closeFolder = (root: string): void => {
  ifItFits(() => {
    privateDir(folderIn(root));
  });
};

function settingsIn(root: string): { mail: MailConfig; to: string } {
  const file = path.join(folderIn(root), "email.env");
  if (!existsSync(file)) {
    throw new Error(
      `${file} is missing, so nobody can be told. docs/new-client.md, "Be told by email", says what goes in it`
    );
  }
  closeFolder(root);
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

// Whether it went. It may have when the server took all of it and the answer
// was lost.
async function send(
  mail: MailConfig,
  email: Email,
  d: Deps
): Promise<"no" | "perhaps" | "yes"> {
  try {
    await sendEmail(mail, email, d);
    d.say(`Told ${email.to}: ${email.subject}`);
    return "yes";
  } catch (error) {
    if (!(error instanceof NotSentError)) {
      throw error;
    }
    d.say(
      `The email ${error.perhaps ? "may not have gone" : "did not go"}, so a later run sends it again. ${error.message}`
    );
    return error.perhaps ? "perhaps" : "no";
  }
}

// False when it could not tell someone, or keep anywhere what it told.
export async function alert(
  given: string,
  look: () => Promise<HostStatus>,
  d: Deps
): Promise<boolean> {
  const root = checkRoot(given);
  const { mail, to } = settingsIn(root);
  const file = path.join(folderIn(root), "state.json");
  const spare = spareIn(root, d);
  const files = [file, ...(spare === undefined ? [] : [spare])];
  // A turn of its own: whoever changes the installations isn't held.
  const done = ifItFits(() => takeTurn(folderIn(root)));
  try {
    // Without the turn, another run may be writing it now.
    if (done) {
      ifItFits(() => {
        dropHalf(file);
      });
    }
    const measured = await read(look, d);
    const now = d.now();
    const last = lastKept(files, now, d);
    const reading = withGone(measured, last.slugs, root);

    const gaps = gapsAfter(last, now);
    let slugs = reading.slugs ?? last.slugs;
    let { at } = last;
    // Why it wasn't kept, if it wasn't.
    const keep = (
      where: string,
      entries: Entry[],
      telling?: number
    ): string | undefined => {
      at = Math.max(now, at + 1);
      const kept: Kept = { at, entries, gaps, slugs, telling };
      try {
        writeFile(
          where,
          `${JSON.stringify({ ...kept, format: FORMAT }, null, 2)}\n`
        );
        return undefined;
      } catch (error) {
        return printable(saying(error));
      }
    };
    // Before the email, or one that doesn't go could be forgotten.
    const keepFirst = (where: string, entries: Entry[]): string | undefined => {
      if (!isNews(newsIn(entries, reading, now))) {
        // Still nobody answered, or a problem that comes and goes would send an
        // email each time. But one that a killed run was sending doesn't wait.
        const isKilled = last.telling === last.at;
        return keep(where, entries, isKilled ? undefined : last.telling);
      }
      // An older one stays, or runs that are killed one after the other would
      // all send. But what is told for the first time doesn't wait behind it.
      const since = isFirstTime(last.entries, entries)
        ? undefined
        : last.telling;
      // The time that `keep` gives to this run, which the next one looks for.
      return keep(where, entries, since ?? Math.max(now, at + 1));
    };
    // A disk that keeps nothing is one more thing that is wrong with this host.
    const entriesWith = (trouble: string): Entry[] => {
      const text = `alerts: ${trouble}`;
      const found = [...reading.found, { kind: MEMORY, slug: null, text }];
      return entriesAfter(last.entries, { ...reading, found }, now);
    };

    let entries = entriesAfter(last.entries, reading, now);
    const why = keepFirst(file, entries);
    let isSaved = true;
    if (why === undefined) {
      dropSpare(spare);
    } else {
      d.say(`What was told can't be kept on the disk: ${why}`);
      entries = entriesWith(
        `what was told is kept only in memory, until this host restarts: ${why}`
      );
      isSaved = spare !== undefined && keepFirst(spare, entries) === undefined;
    }
    if (!isSaved) {
      // No later run will know what this one found, nor what it found no more.
      entries = entriesWith(
        `what was told can't be kept, so until that is repaired an email like this one comes about once an hour, with all that is wrong by then: ${why}`
      )
        .map((one): Entry =>
          one.stage === "new" ? { ...one, stage: "due" } : one
        )
        .filter(({ wellAt }) => wellAt !== now);
    }

    const news = newsIn(entries, reading, now);
    if (!isNews(news)) {
      return isSaved;
    }
    if (isHeld(last, entries, isSaved, now)) {
      d.say(
        "No email goes now, because it isn't known what the last ones told. Until it is, one goes about once an hour"
      );
      return false;
    }
    const email = emailOf(news, { now, root, slugs: reading.slugs ?? [] });
    const went = await send(mail, { ...email, to }, d);
    if (!isSaved) {
      return false;
    }
    if (went === "yes") {
      entries = entriesOnceTold(news);
      slugs = slugs.filter(
        (slug) => !news.gone.some((one) => one.slug === slug)
      );
    }
    if (went === "perhaps") {
      // Whoever may have read that it is over is told if it comes back.
      entries = entries.map((one) =>
        news.over.includes(one) ? { ...one, stage: "due" } : one
      );
    }
    const telling = went === "perhaps" ? (last.telling ?? now) : undefined;
    if (files.every((where) => keep(where, entries, telling) !== undefined)) {
      d.say("How this email ended can't be kept, so it may come again");
      return false;
    }
    return went === "yes";
  } finally {
    if (done) {
      ifItFits(done);
    }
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
