// What the panel knows of one server, and what each summary of it changes
// (docs/installations-panel.md). Every time here is the panel's own, of when a
// summary arrived: the clock of a server may be wrong, and one that is off has
// no clock at all.
import type { InstallationSummary, Problem, Summary } from "./summary";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
// A server tells every 5 minutes. After this long it is one without news.
export const QUIET = 20 * MINUTE;
// An older summary that comes this soon after a newer one is late. Later than
// that, the clock of its server went back.
const LATE = 10 * MINUTE;
// How long an installation that left the summaries stays in sight.
export const GONE_DAYS = 7;
// How long what is over is kept, and how many of each server.
export const KEEP_DAYS = 90;
const MOST_PAST = 500;
// What a server that lies may fill: a real one has far less.
const MOST_OPEN = 1000;
const LONGEST = 1000;

// What only the panel can find wrong. No server can say these (summary.ts).
export const GONE = "_gone";
export const SILENCE = "_silence";

export interface Trouble extends Problem {
  from: number;
  // Of the server itself when `null`.
  slug: string | null;
}

export interface Ended extends Trouble {
  to: number;
}

export interface ServerRecord {
  last: { at: number; summary: Summary } | null;
  // What is wrong, each since when.
  open: Trouble[];
  // What is over, the newest first.
  past: Ended[];
}

export const NEW_RECORD: ServerRecord = { last: null, open: [], past: [] };

const slugsOf = (summary: Summary): string[] =>
  "unmeasured" in summary
    ? summary.slugs
    : summary.installations.map(({ slug }) => slug);

interface Reading {
  found: Omit<Trouble, "from">[];
  // What this summary doesn't know, so it stays as it was.
  isUnknown: (one: Trouble) => boolean;
}

// One kind that an installation has twice is one trouble with both texts.
function joined(slug: string | null, problems: Problem[]): Reading["found"] {
  return [...new Set(problems.map(({ kind }) => kind))].map((kind) => ({
    kind,
    slug,
    text: problems
      .filter((one) => one.kind === kind)
      .map(({ text }) => text)
      .join("; ")
      .slice(0, LONGEST),
  }));
}

function readingOf(summary: Summary): Reading {
  if ("unmeasured" in summary) {
    return {
      found: joined(null, [summary.unmeasured]),
      isUnknown: () => true,
    };
  }
  const rows = [{ ...summary, slug: null }, ...summary.installations];
  return {
    found: rows.flatMap(({ problems, slug }) => joined(slug, problems)),
    isUnknown: ({ kind, slug }) =>
      rows.some((row) => row.slug === slug && row.unchecked.includes(kind)),
  };
}

// The installations that were there and are not now.
function goneAfter(before: ServerRecord, slugs: string[]): Reading["found"] {
  const were = [
    ...(before.last ? slugsOf(before.last.summary) : []),
    ...before.open.flatMap(({ kind, slug }) =>
      kind === GONE && slug !== null ? [slug] : []
    ),
  ];
  return [...new Set(were)]
    .filter((slug) => !slugs.includes(slug))
    .map((slug) => ({ kind: GONE, slug, text: "" }));
}

const isSame = (one: Omit<Trouble, "from">, other: Trouble): boolean =>
  one.kind === other.kind && one.slug === other.slug;

// Forgotten after a while, and never more than there is room for.
const recent = (past: Ended[], at: number): Ended[] =>
  past.filter(({ to }) => at - to < KEEP_DAYS * DAY).slice(0, MOST_PAST);

// The record with this summary in it, or nothing when it has a newer one.
export function heard(
  before: ServerRecord,
  summary: Summary,
  at: number
): ServerRecord | undefined {
  const { last, past } = before;
  if (
    last &&
    summary.checkedAt <= last.summary.checkedAt &&
    Math.abs(at - last.at) < LATE
  ) {
    return undefined;
  }
  // The panel's own clock may have gone back: nothing began after now.
  const open = before.open.map((one) => ({
    ...one,
    from: Math.min(one.from, at),
  }));
  const gone = goneAfter(before, slugsOf(summary));
  const { found, isUnknown } = readingOf(summary);
  const all = [...found, ...gone];
  const isGone = ({ slug }: Trouble): boolean =>
    gone.some((one) => one.slug === slug);
  const stays = (one: Trouble): boolean => {
    if (one.kind === GONE) {
      return isGone(one) && at - one.from < GONE_DAYS * DAY;
    }
    // With an installation that is gone ends all that was wrong with it.
    return (
      !isGone(one) &&
      (all.some((other) => isSame(other, one)) || isUnknown(one))
    );
  };
  const isNow = (one: Trouble): boolean =>
    found.some((other) => isSame(other, one));
  const wrong = [
    ...open.filter(stays).map((one) => ({
      ...one,
      text: all.find((other) => isSame(other, one))?.text ?? one.text,
    })),
    ...all
      .filter((one) => !open.some((other) => isSame(one, other)))
      .map((one): Trouble => ({ ...one, from: at })),
  ];
  const over = open
    .filter((one) => !stays(one))
    .map((one): Ended => ({ ...one, to: at }));
  const silence: Ended[] =
    last && at - last.at > QUIET
      ? [{ from: last.at, kind: SILENCE, slug: null, text: "", to: at }]
      : [];
  return {
    last: { at, summary },
    // What is wrong now first: names that someone made up with a stolen key
    // can't take its room.
    open: [...wrong.filter(isNow), ...wrong.filter((one) => !isNow(one))].slice(
      0,
      MOST_OPEN
    ),
    past: recent([...over, ...silence, ...past], at),
  };
}

// The worst first, which is the order of the page.
export const STATES = [
  "problem",
  "silent",
  "unmeasured",
  "waiting",
  "well",
] as const;
export type State = (typeof STATES)[number];

const worst = (states: State[]): State =>
  STATES.find((state) => states.includes(state)) ?? "unmeasured";

// "site-unchecked" says that nobody could look at the site.
const ofProblems = (
  problems: Problem[],
  unchecked: string[]
): State | undefined => {
  if (problems.some(({ kind }) => !kind.endsWith("-unchecked"))) {
    return "problem";
  }
  return problems.length + unchecked.length > 0 ? "unmeasured" : undefined;
};

const HEALTHY = "healthy";

// Well is only what was measured and is as it should be, whatever its server
// says or leaves out.
export function stateOf(one: InstallationSummary): State {
  const said = ofProblems(one.problems, one.unchecked);
  if (said !== undefined) {
    return said;
  }
  if (
    one.server !== HEALTHY ||
    one.database !== HEALTHY ||
    typeof one.backupAt === "string"
  ) {
    return "problem";
  }
  return [one.backupAt, one.databaseBytes, one.replies, one.version].includes(
    null
  )
    ? "unmeasured"
    : "well";
}

// A time ahead of now is of a clock that went back, and says nothing either.
export const isSilent = ({ last }: ServerRecord, now: number): boolean =>
  last !== null && Math.abs(now - last.at) > QUIET;

export function serverState(record: ServerRecord, now: number): State {
  const { last, open } = record;
  if (!last) {
    return "waiting";
  }
  if (isSilent(record, now)) {
    return "silent";
  }
  const { summary } = last;
  // The panel itself saw that it left, also when nothing else could be measured.
  const gone: State[] = open.some(({ kind }) => kind === GONE)
    ? ["problem"]
    : [];
  if ("unmeasured" in summary) {
    return worst([...gone, "unmeasured"]);
  }
  const own =
    ofProblems(summary.problems, summary.unchecked) ??
    (summary.disk && summary.installations.length > 0 ? "well" : "unmeasured");
  return worst([own, ...summary.installations.map(stateOf), ...gone]);
}
