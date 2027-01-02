// Tells by email when a server goes quiet and when it is back
// (docs/installations-panel.md). One that is off can't say so itself: the emails
// of `npm run installations -- --alert` come from it (ops/alerts.ts). What is
// wrong on a server that still tells is in those emails, and never here.
import { renameSync, rmSync } from "node:fs";
import path from "node:path";

import { NotSentError, sendEmail } from "../../../ops/smtp";
import type { Email } from "../../../ops/smtp";
import type { MailConfig } from "../mail-config";
import { accessIn } from "./access";
import type { Logged } from "./door";
import { codeOf, keep, kept, KeptError } from "./kept";
import { QUIET } from "./record";
import { recordOf } from "./records";

const MINUTE = 60_000;
export const CHECK = MINUTE;
// Without a check for this long the panel was stopped, or its clock jumped.
const ASLEEP = 3 * MINUTE;
// A server tells every 5 minutes, so those that stop together are found less
// than this apart, and go in one email.
const TOGETHER = 6 * MINUTE;
// How long until the same is tried again. Longer when the mail server may have
// taken it, or whoever reads would get it every 5 minutes.
const AGAIN = 5 * MINUTE;
const AGAIN_IF_TAKEN = 60 * MINUTE;

export interface Alerts {
  mail: MailConfig;
  to: string;
}

export interface AlarmOptions extends Alerts {
  folder: string;
  log: (line: Logged) => void;
  now: () => number;
  // The address people open.
  origin: string;
  // How long each step of an email may take, when a test says less.
  stepMs?: number;
  timeZone: string;
}

// One time without news, until the email that says it is over.
interface Silence {
  // When the panel found the last thing there is to tell of it.
  at: number;
  backAt: number | null;
  // The last news before it.
  from: number;
  isTold: boolean;
  server: string;
}

interface Row {
  heardAt: number | undefined;
  id: string;
  // Since when the panel hears it without a break.
  listening: number;
  name: string;
}

const isSilence = (v: unknown): v is Silence => {
  const one: Partial<Record<string, unknown>> =
    typeof v === "object" && v !== null ? { ...v } : {};
  return (
    Number.isSafeInteger(one.at) &&
    Number.isSafeInteger(one.from) &&
    (one.backAt === null || Number.isSafeInteger(one.backAt)) &&
    typeof one.isTold === "boolean" &&
    typeof one.server === "string"
  );
};

const fileIn = (folder: string): string => path.join(folder, "silences.json");

// With email turned off nobody follows them, so they say nothing by the time it
// is turned on again.
export const forgetSilences = (folder: string): void => {
  rmSync(fileIn(folder), { force: true });
};

function silencesIn(folder: string, say: (what: string) => void): Silence[] {
  const file = fileIn(folder);
  try {
    const found = kept(file);
    if (found === undefined) {
      return [];
    }
    const { format, silences }: Partial<Record<string, unknown>> =
      typeof found === "object" && found !== null ? { ...found } : {};
    if (format === 1 && Array.isArray(silences) && silences.every(isSilence)) {
      return silences;
    }
  } catch (error) {
    if (!(error instanceof KeptError && error.isDamaged)) {
      throw error;
    }
  }
  renameSync(file, `${file}.damaged`);
  say(
    "silences.json was damaged and is now beside it, as .damaged. Who is still without news is told again"
  );
  return [];
}

// How long a server has had to tell. While the panel was off, or couldn't read
// its own files, it heard nobody, so each one has all of its time again. A time
// ahead of now is of a clock that went back.
const waited = (heardAt: number, listening: number, now: number): number =>
  now - (heardAt > now ? listening : Math.max(heardAt, listening));

// Of a server that was removed, or that told nothing yet, there is nothing.
function silencesAfter(before: Silence[], rows: Row[], now: number): Silence[] {
  return rows.flatMap(({ heardAt, id, listening }): Silence[] => {
    const one = before.find(({ server }) => server === id);
    if (heardAt === undefined || one?.from === heardAt) {
      return one ? [one] : [];
    }
    if (waited(heardAt, listening, now) > QUIET) {
      return [
        { at: now, backAt: null, from: heardAt, isTold: false, server: id },
      ];
    }
    if (one?.backAt === null) {
      return [{ ...one, at: now, backAt: heardAt }];
    }
    return one ? [one] : [];
  });
}

const isNews = ({ backAt, isTold }: Silence): boolean =>
  backAt !== null || !isTold;

// Whether others are about to go quiet, or to be back, with the ones there is
// something to tell of. They have a while for it, and no more.
function isHeld(silences: Silence[], rows: Row[], now: number): boolean {
  const news = silences.filter(isNews);
  const first = Math.min(...news.map(({ at }) => at));
  if (Math.abs(now - first) >= TOGETHER) {
    return false;
  }
  const quiet = silences.filter(({ backAt }) => backAt === null);
  return (
    rows.some(
      ({ heardAt, id, listening }) =>
        heardAt !== undefined &&
        !quiet.some(({ server }) => server === id) &&
        waited(heardAt, listening, now) > QUIET - TOGETHER
    ) ||
    (news.some(({ backAt }) => backAt !== null) &&
      quiet.some(({ isTold }) => isTold))
  );
}

const part = (title: string, lines: string[]): string[] =>
  lines.length === 0 ? [] : [title, ...lines.map((line) => `- ${line}`), ""];

function emailOf(
  silences: Silence[],
  rows: Row[],
  {
    origin,
    timeZone,
    unsaved,
  }: Pick<AlarmOptions, "origin" | "timeZone"> & { unsaved: string }
): Omit<Email, "to"> {
  const time = new Intl.DateTimeFormat("sv-SE", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone,
  });
  const nameOf = ({ server }: Silence): string =>
    rows.find(({ id }) => id === server)?.name ?? "";
  const quiet = silences.filter(({ backAt }) => backAt === null);
  const fresh = quiet.filter(isNews);
  const back = silences.filter(({ backAt }) => backAt !== null);
  const subject = (say: (some: Silence[]) => string): string =>
    `PopOS: ${[
      ...(fresh.length > 0 ? [`no news: ${say(fresh)}`] : []),
      ...(back.length > 0 ? [`back: ${say(back)}`] : []),
    ].join("; ")}`;
  const whole = subject((some) => some.map(nameOf).join(", "));
  const since = (one: Silence): string =>
    `${nameOf(one)}: since ${time.format(one.from)}`;
  return {
    subject:
      whole.length <= 120 ? whole : subject((some) => `${some.length} servers`),
    text: [
      ...part("NO NEWS", fresh.map(since)),
      ...(fresh.length > 0
        ? [
            "A server without news may be off, without internet or no longer telling the panel. Until it is back, nobody knows how its installations are.",
            "",
          ]
        : []),
      // Then what a server tells is lost too, and the fault isn't the server's.
      ...(unsaved === "" || fresh.length === 0
        ? []
        : [
            `The panel can't keep what it is told (${unsaved}), so these servers may be well. Look at the panel's disk first.`,
            "",
          ]),
      ...part(
        "BACK",
        back.map(
          (one) =>
            `${nameOf(one)}: no news from ${time.format(one.from)} to ${time.format(one.backAt ?? one.at)}`
        )
      ),
      ...part(
        "STILL WITHOUT NEWS",
        quiet.filter((one) => !isNews(one)).map(since)
      ),
      `Times are of ${timeZone}. To see how each one is now: ${origin}`,
      "",
    ].join("\n"),
  };
}

const keyOf = ({ backAt, from, server }: Silence): string =>
  `${server} ${from} ${backAt ?? ""}`;

interface Tried {
  at: number;
  of: string[];
  wait: number;
}

// Something new doesn't wait behind an email that didn't go.
const isTooSoon = (
  tried: Tried | undefined,
  of: string[],
  now: number
): boolean =>
  tried !== undefined &&
  Math.abs(now - tried.at) < tried.wait &&
  of.every((key) => tried.of.includes(key));

export interface Alarm {
  check: () => Promise<void>;
  // Once the email that is on its way ended, or it could go again.
  close: () => Promise<void>;
}

export function alarmOf(o: AlarmOptions): Alarm {
  const { folder, mail, stepMs, to } = o;
  const say = (what: string, name?: string): void => {
    o.log({
      at: new Date(o.now()).toISOString(),
      what,
      ...(name === undefined ? {} : { name }),
    });
  };
  // What is known stays here too, so a disk that keeps nothing repeats nothing.
  let silences: Silence[] | undefined;
  let saved = "";
  const known = (): Silence[] => {
    if (!silences) {
      silences = silencesIn(folder, say);
      saved = JSON.stringify(silences);
    }
    return silences;
  };
  try {
    known();
  } catch (error) {
    // The pages don't need it. Each check tries again, and the first one says so.
    if (!(error instanceof KeptError)) {
      throw error;
    }
  }
  let trouble = "";
  let listening = o.now();
  // The same of each one whose record couldn't be read: the door can't hear it
  // either, and the others go on being looked at.
  const listeningTo = new Map<string, number>();
  const listenAgain = (now: number): void => {
    listening = now;
    listeningTo.clear();
  };
  let checkedAt = listening;
  let tried: Tried | undefined;
  let isLooking = false;
  let looking = Promise.resolve();

  // The same trouble is said once, and not every minute.
  const sayTrouble = (what: string): void => {
    if (what !== trouble && what !== "") {
      say(what);
    }
    trouble = what;
  };

  const save = (): void => {
    const now = JSON.stringify(silences);
    if (now !== saved) {
      keep(fileIn(folder), { format: 1, silences });
      saved = now;
    }
  };

  const send = async (
    email: Omit<Email, "to">
  ): Promise<"no" | "perhaps" | "yes"> => {
    try {
      await sendEmail(
        mail,
        { ...email, to },
        {
          signal: new AbortController().signal,
          ...(stepMs === undefined ? {} : { stepMs }),
        }
      );
      say(`told by email: ${email.subject}`);
      return "yes";
    } catch (error) {
      const isPerhaps = error instanceof NotSentError && error.perhaps;
      const why = error instanceof NotSentError ? error.message : codeOf(error);
      say(
        `an email ${isPerhaps ? "may not have gone" : "did not go"}, so it is sent again later: ${why}`
      );
      return isPerhaps ? "perhaps" : "no";
    }
  };

  const look = async (): Promise<void> => {
    const now = o.now();
    const unread: string[] = [];
    // Without it nothing is known of this one, so it stays as it was.
    const heardAtOf = (id: string, name: string): number | undefined => {
      try {
        return recordOf(folder, id, (line) => {
          say(line, name);
        }).last?.at;
      } catch (error) {
        if (!(error instanceof KeptError)) {
          throw error;
        }
        listeningTo.set(id, now);
        unread.push(`${name}: ${error.message}`);
        return undefined;
      }
    };
    const before = known();
    const rows = accessIn(folder).servers.map(({ id, name }): Row => {
      const heardAt = heardAtOf(id, name);
      return {
        heardAt,
        id,
        listening: listeningTo.get(id) ?? listening,
        name,
      };
    });
    silences = silencesAfter(before, rows, now);
    let unsaved = "";
    const trySave = (): void => {
      try {
        save();
      } catch (error) {
        unsaved = codeOf(error);
      }
    };
    trySave();
    const of = silences.filter(isNews).map(keyOf);
    if (
      of.length > 0 &&
      !isTooSoon(tried, of, now) &&
      !isHeld(silences, rows, now)
    ) {
      const went = await send(emailOf(silences, rows, { ...o, unsaved }));
      tried = {
        at: now,
        of,
        wait: went === "perhaps" ? AGAIN_IF_TAKEN : AGAIN,
      };
      if (went === "yes") {
        silences = silences
          .filter(({ backAt }) => backAt === null)
          .map((one) => ({ ...one, isTold: true }));
        unsaved = "";
        trySave();
      }
    }
    sayTrouble(
      [
        ...(unread.length > 0
          ? [`could not look for news of ${unread.join(", ")}`]
          : []),
        ...(unsaved === ""
          ? []
          : [
              `what is told of the servers without news can't be kept: ${unsaved}`,
            ]),
      ].join("; ")
    );
  };

  const lookOnce = async (): Promise<void> => {
    isLooking = true;
    try {
      await look();
    } catch (error) {
      // What stops this stops the door too, so nobody was heard. With only
      // silences.json out of reach they were, and who is quiet is told later.
      listenAgain(o.now());
      sayTrouble(
        `could not look for servers without news: ${error instanceof KeptError ? error.message : codeOf(error)}`
      );
    } finally {
      isLooking = false;
    }
  };

  return {
    async check() {
      const now = o.now();
      if (now < checkedAt || now - checkedAt > ASLEEP) {
        listenAgain(now);
      }
      checkedAt = now;
      // One that is still sending goes on, and the next check is a minute away.
      if (!isLooking) {
        looking = lookOnce();
      }
      await looking;
    },
    async close() {
      await looking;
    },
  };
}

export async function testEmail({
  mail,
  stepMs,
  to,
}: Alerts & { stepMs?: number }): Promise<void> {
  await sendEmail(
    mail,
    {
      subject: "PopOS: a test of the panel's alerts",
      text: "This is only a test. When a server goes without news, an email like this one says so.\n",
      to,
    },
    {
      signal: new AbortController().signal,
      ...(stepMs === undefined ? {} : { stepMs }),
    }
  );
}
