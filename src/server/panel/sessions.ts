// The browsers that came in, each with its own cookie, and the links that were
// used (docs/installations-panel.md). Only the panel writes this file.
import path from "node:path";

import { accessIn, digest, isOf, newSecret } from "./access";
import type { Person } from "./access";
import { kept, keep, KeptError } from "./kept";

const DAY = 86_400_000;
export const SESSION_DAYS = 30;
// Of each person. One more takes the place of the oldest.
const MOST = 10;

interface Session {
  at: number;
  // What its cookie proves to be.
  cookie: string;
  person: string;
}

interface Sessions {
  format: 1;
  sessions: Session[];
  // The codes that let someone in, until no link has them.
  used: string[];
}

const isSessions = (v: unknown): v is Sessions => {
  const { format, sessions, used }: Partial<Record<string, unknown>> =
    typeof v === "object" && v !== null ? { ...v } : {};
  return (
    format === 1 &&
    Array.isArray(used) &&
    used.every((code) => typeof code === "string") &&
    Array.isArray(sessions) &&
    sessions.every(
      (one: Partial<Record<string, unknown>> | null) =>
        typeof one?.cookie === "string" &&
        typeof one.person === "string" &&
        Number.isSafeInteger(one.at)
    )
  );
};

const fileIn = (folder: string): string => path.join(folder, "sessions.json");

function sessionsIn(folder: string): Sessions {
  const found = kept(fileIn(folder));
  if (found === undefined) {
    return { format: 1, sessions: [], used: [] };
  }
  if (!isSessions(found)) {
    throw new KeptError("sessions.json is damaged", true);
  }
  return found;
}

// A clock that went back doesn't make one last longer.
const isLive = ({ at }: Session, now: number): boolean =>
  Math.abs(now - at) < SESSION_DAYS * DAY;

// Whose browser this is, if anyone's who may still look.
export function personOf(
  folder: string,
  cookie: string | undefined,
  now: number
): Person | undefined {
  if (cookie === undefined) {
    return undefined;
  }
  const session = sessionsIn(folder).sessions.find(
    (one) => isOf(cookie, one.cookie) && isLive(one, now)
  );
  return session
    ? accessIn(folder).people.find(({ id }) => id === session.person)
    : undefined;
}

// The cookie of a new browser, if the code still lets someone in. It does once:
// that it was used and who came in are written together.
export function enter(
  folder: string,
  code: string,
  now: number
): { cookie: string; person: Person } | undefined {
  const { people } = accessIn(folder);
  const { sessions, used } = sessionsIn(folder);
  const person = people.find(
    ({ link }) =>
      link !== undefined &&
      isOf(code, link.code) &&
      now < link.until &&
      !used.includes(link.code)
  );
  if (!person) {
    return undefined;
  }
  const cookie = newSecret();
  const live = sessions.filter(
    (one) => isLive(one, now) && people.some(({ id }) => id === one.person)
  );
  const theirs = live
    .filter((one) => one.person === person.id)
    .toSorted((one, other) => other.at - one.at)
    .slice(0, MOST - 1);
  const links = new Set(people.flatMap(({ link }) => link?.code ?? []));
  keep(fileIn(folder), {
    format: 1,
    sessions: [
      { at: now, cookie: digest(cookie), person: person.id },
      ...theirs,
      ...live.filter((one) => one.person !== person.id),
    ],
    used: [...used.filter((one) => links.has(one)), digest(code)],
  } satisfies Sessions);
  return { cookie, person };
}

export function leave(folder: string, cookie: string): void {
  const before = sessionsIn(folder);
  const sessions = before.sessions.filter((one) => !isOf(cookie, one.cookie));
  if (sessions.length < before.sessions.length) {
    keep(fileIn(folder), { ...before, sessions });
  }
}
