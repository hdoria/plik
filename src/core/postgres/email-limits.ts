// How often codes may be asked for, counted in the database so a restart
// forgets nothing (docs/adr/0013). Each count is a window that starts with its
// first request.
import { isIPv6 } from "node:net";

import type { PoolClient } from "pg";

import type { EmailSecrets } from "./email-secrets";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const LONGEST_WINDOW = 24 * HOUR;

interface Lane {
  most: number;
  // What it counts by. The same words always count together.
  of: readonly string[];
  window: number;
}

// Whoever asks for a code: from which address, and the browser when this email
// signed in there before (known-browsers.ts).
export interface Asker {
  browser?: string | undefined;
  // One person's invite whose link they came by, by its hash.
  invite?: string | undefined;
  ip: string;
  // The link for several people they came by, by its hash.
  link?: string | undefined;
}

// The block a provider hands to one customer: whoever holds a /48 can send
// from any address in it.
export function networkOf(ip: string): string {
  const plain = ip.replace(/^::ffff:(?=\d+\.)/iu, "");
  if (!isIPv6(plain)) {
    return plain;
  }
  const [head = ""] = plain.toLowerCase().split("::", 1);
  const groups = head.split(":").filter(Boolean);
  const network = [...groups, "0", "0", "0"].slice(0, 3);
  return network.map((group) => group.replace(/^0+(?=.)/u, "")).join(":");
}

// The narrowest first: one that refuses leaves the wider ones uncounted, so
// one network's insisting spends little of what others share. No single network
// reaches what an email gets in an hour or a day. Nothing here is counted for
// everyone together: made-up addresses would spend it (see `sendLane`).
//
// By a link for several people each network counts within that link, with room
// for a whole team in one office. The link counts too, since it is what lets
// codes go to addresses nobody here wrote: little of what this server may send,
// and more than one network can spend.
//
// By one person's invite, a network counts within that invite and not with the
// address, which the page says only in part. Only what an address gets in all
// counts both ways.
function strangerLanes(email: string, { invite, ip, link }: Asker): Lane[] {
  const network = networkOf(ip);
  const [narrow, whose] =
    invite === undefined ? ["email", email] : ["invite", invite];
  const wide: Lane[] =
    link === undefined
      ? [{ most: 40, of: ["network", network], window: 15 * MINUTE }]
      : [
          { most: 110, of: ["link and network", link, network], window: HOUR },
          {
            most: 150,
            of: ["link and network today", link, network],
            window: LONGEST_WINDOW,
          },
          { most: 150, of: ["link", link], window: HOUR },
          { most: 400, of: ["link today", link], window: LONGEST_WINDOW },
        ];
  return [
    { most: 5, of: [`${narrow} and network`, whose, network], window: HOUR },
    {
      most: 10,
      of: [`${narrow} and network today`, whose, network],
      window: LONGEST_WINDOW,
    },
    ...wide,
    { most: 30, of: ["email", email], window: HOUR },
    { most: 60, of: ["email today", email], window: LONGEST_WINDOW },
  ];
}

// What the SMTP server is given in an hour, whoever asked: sign-in codes and
// invites. Counted when a message is about to go, never when it is asked for, so
// only addresses that may come in spend it, and the page that asked says the same.
export const sendLane: Lane = { most: 3000, of: ["sent"], window: HOUR };

export const confirmLanes = (personId: string): Lane[] => [
  { most: 5, of: ["person", personId], window: HOUR },
  { most: 15, of: ["person today", personId], window: LONGEST_WINDOW },
];

// Counts one request in each lane, and says when to try again once one is full.
// Everyone takes the rows in the same order, one at a time.
export async function limited(
  c: PoolClient,
  secrets: EmailSecrets,
  [lane, ...wider]: readonly Lane[],
  now: number
): Promise<number | undefined> {
  if (!lane) {
    return undefined;
  }
  const { rows } = await c.query<{ n: number; since: string }>(
    `INSERT INTO email_limits AS l (key, since, n) VALUES ($1, $2, 1)
     ON CONFLICT (key) DO UPDATE SET
       n = CASE WHEN l.since <= $3 THEN 1 ELSE least(l.n, $4) + 1 END,
       since = CASE WHEN l.since <= $3 THEN $2 ELSE l.since END
     RETURNING n, since`,
    [secrets.mark("limit", ...lane.of), now, now - lane.window, lane.most]
  );
  const [row] = rows;
  if (row && row.n > lane.most) {
    return Number(row.since) + lane.window;
  }
  return await limited(c, secrets, wider, now);
}

// One request for a sign-in code. A browser that signed in before counts apart,
// so strangers can't stop it. Once such browsers spent their day, it counts as a
// stranger: one that signed out can't stop the others either, and the most an
// email gets in a day is still the two sums.
export async function signInLimited(
  c: PoolClient,
  secrets: EmailSecrets,
  p: { asker: Asker; email: string },
  now: number
): Promise<number | undefined> {
  const strangers = strangerLanes(p.email, p.asker);
  if (p.asker.browser === undefined) {
    return await limited(c, secrets, strangers, now);
  }
  const own: Lane = {
    most: 10,
    of: ["known", p.email, p.asker.browser],
    window: 15 * MINUTE,
  };
  const insisting = await limited(c, secrets, [own], now);
  if (insisting !== undefined) {
    return insisting;
  }
  const today: Lane = {
    most: 40,
    of: ["known today", p.email],
    window: LONGEST_WINDOW,
  };
  const spent = await limited(c, secrets, [today], now);
  if (spent === undefined) {
    return undefined;
  }
  const refused = await limited(c, secrets, strangers, now);
  return refused === undefined ? undefined : Math.min(spent, refused);
}
