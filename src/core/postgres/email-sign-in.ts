// Signing in with a code sent by email (docs/adr/0013): asking for one and
// using it.
//
// Asking never looks at who the address belongs to. It does the same work and
// answers the same for everyone, and whether anything is sent is decided later,
// when the message's turn comes (email-outbox.ts). A code opens only for the
// browser or app that asked: the row's id is the hash of a secret that one
// alone holds.
import { randomBytes } from "node:crypto";

import type { Pool, PoolClient } from "pg";

import type { Lang } from "../../shared/lang";
import { maskedEmail, typedCode } from "../../shared/sign-in-email";
import type { PendingEmail } from "../../shared/sign-in-email";
import type { Invite, InviteInfo, Person } from "../../shared/types";
import { hashSecret } from "../people-rules";
import { shareAdministration } from "./administration";
import { isSecondClick, keepKey } from "./device-keys";
import {
  CODE_COLUMNS,
  codeMatches,
  deleteCode,
  isSpent,
  langIn,
  missedCode,
  pendingOf,
  spendCode,
  takesCodeAgain,
  writeCode,
  writeProof,
} from "./email-codes";
import type { CodeRow, Wrong } from "./email-codes";
import { signInLimited } from "./email-limits";
import type { EmailSecrets } from "./email-secrets";
import {
  invitationFor,
  mayJoin,
  openInviteById,
  openSharedInvite,
} from "./invite-rows";
import type { InviteRow, Newcomer } from "./invite-rows";
import { knownBrowser, rememberBrowser } from "./known-browsers";
import type { PostgresPeople } from "./people";
import { emailTaken } from "./person-emails";
import { openSince, reopeningsNow } from "./person-suspension";
import { transaction } from "./transaction";

// Once the code was right, how long someone new has to say their name.
const JOIN_MS = 30 * 60_000;
// A request made from one person's invite has that invite's id after its secret.
// The row goes by the hash of it all, so nobody can take it off or put another:
// the server always knows which invite it was, and that the address isn't known
// to whoever asked.
const FLOW = /^[\w-]{43}(?:-(?<invite>[\w-]{43}))?$/u;
const inviteIn = (flow: unknown): string | undefined =>
  typeof flow === "string" ? FLOW.exec(flow)?.groups?.invite : undefined;
const madeFrom = (secret: string, invite: string | undefined): string =>
  invite === undefined ? secret : `${secret}-${invite}`;

const newSecret = (): string => randomBytes(32).toString("base64url");
const secretIn = (flow: unknown): string =>
  typeof flow === "string" ? flow : "";

export type Asked =
  | ({ flow: string; status: "sent" } & PendingEmail)
  // This browser's last code is too recent for another. It still works.
  | ({ status: "early" } & PendingEmail)
  | { retryAt: number; status: "limited" }
  // The invite or the link it came by lets nobody in any more.
  | { status: "closed" };

type Again = { key: string; status: "in" } | { status: "gone" };

export type Used =
  | Again
  // The address is proved, but the invite or the link they came by stopped
  // meanwhile.
  | { status: "closed" }
  // The address is proved and an invite waits for it. `flow`: the secret that
  // holds the proof from now on, unless it is the one that came with the code.
  | { flow?: string; status: "join" }
  | Wrong;

// `link`: the link it came by, by its hash. `own`: that one was one person's
// invite, and `email` is only part of the address.
export type Flow = PendingEmail & {
  lang: Lang;
  link?: string;
  own?: true;
  proven: boolean;
};

export type Joined =
  | { changed: Offer }
  // `closed`: the invite or the link they came by lets nobody in any more.
  | { closed?: true; error: string }
  | { invite: Invite; key: string; person: Person }
  // The same yes again, just after the one that let them in.
  | { key: string };

// What lets someone in on a request: the code, or the invite their page showed,
// by its mark, with their name.
type Yes = readonly ["code" | "invite", string];
const yesByCode = (code: unknown): Yes => ["code", typedCode(code) ?? ""];

// An invite as its page shows it. `shown` comes back with the person's yes and
// says which one that was for.
export interface Offer {
  info: InviteInfo;
  shown: string;
}

// Good only with the request it was made for, and tells nothing of the invite.
const markOf = (row: CodeRow, invite: InviteRow): string =>
  hashSecret(`${row.id}:${invite.hash}`);

// A request, and the invite whose link it was made from.
type Held = CodeRow & { invite: string | undefined };

const newcomerOf = (row: Held): Newcomer => ({
  email: row.email,
  invite: row.invite,
  shared: row.shared_invite,
});

// The address as whoever asked may read it.
const toldOf = ({ invite }: Pick<Held, "invite">, email: string): string =>
  invite === undefined ? email : maskedEmail(email);

async function held(
  c: PoolClient,
  flow: unknown,
  now: number
): Promise<Held | undefined> {
  if (typeof flow !== "string" || !FLOW.test(flow)) {
    return undefined;
  }
  const { rows } = await c.query<CodeRow>(
    `SELECT ${CODE_COLUMNS} FROM email_codes
      WHERE id = $1 AND purpose = 'sign-in' AND expires_at > $2 FOR UPDATE`,
    [hashSecret(flow), now]
  );
  const [row] = rows;
  return row && { ...row, invite: inviteIn(flow) };
}

// Where a code goes, and by what: one person's invite sends it to the address it
// was made for, whatever was typed, and the link for several people to the one
// typed. Unset: the link lets nobody in any more.
async function wayBy(
  c: PoolClient,
  link: string,
  typed: string | undefined,
  now: number
): Promise<Newcomer | undefined> {
  const hash = hashSecret(link);
  const invite = await openInviteById(c, hash, now);
  if (invite) {
    return invite.email === null
      ? undefined
      : { email: invite.email, invite: hash, shared: null };
  }
  return typed !== undefined && (await openSharedInvite(c, hash, now))
    ? { email: typed, shared: hash }
    : undefined;
}

// Whoever signs in with this address and may come in now. An account reactivated
// after the code was asked for takes only newer ones.
async function personWith(
  c: PoolClient,
  row: CodeRow
): Promise<string | undefined> {
  const { rows } = await c.query<{ id: string }>(
    `SELECT p.id FROM person_emails e JOIN people p ON p.id = e.person_id
      WHERE e.email = $1 AND p.active AND ${openSince("$2")} FOR SHARE`,
    [row.email, row.reopenings]
  );
  return rows[0]?.id;
}

// Whether they came by a link, and it lets nobody in any more.
async function cameByClosed(
  c: PoolClient,
  { invite, shared_invite: shared }: Held,
  now: number
): Promise<boolean> {
  if (invite !== undefined) {
    return (await openInviteById(c, invite, now)) === undefined;
  }
  return shared !== null && !(await openSharedInvite(c, shared, now));
}

export class EmailSignIn {
  private readonly kick: () => void;
  private readonly people: PostgresPeople;
  private readonly pool: Pool;
  private readonly secrets: EmailSecrets;

  // `kick`: a message waits to go.
  constructor(
    pool: Pool,
    o: { kick: () => void; people: PostgresPeople; secrets: EmailSecrets }
  ) {
    this.kick = o.kick;
    this.people = o.people;
    this.pool = pool;
    this.secrets = o.secrets;
  }

  // A code for whoever asks, known here or not. `flow`: the secret this browser
  // got the last time, whose code this one replaces. Someone else's asking for
  // the same address leaves this one alone, or anyone could undo it. `known`: the
  // secret of a browser that signed in before. `link`: the code of the link they
  // came by, one person's invite or the one for several. Whether it still works
  // is all that is said of it, and that has nothing to do with the address.
  // `email`: needed unless the invite says it.
  async ask(
    p: {
      device: string;
      email: string | undefined;
      ip: string;
      known?: string | undefined;
      lang: Lang;
      link?: string | undefined;
    },
    flow: unknown,
    now = Date.now()
  ): Promise<Asked> {
    // Never the secret that came with the request: whoever planted it in this
    // browser would hold it too.
    const secret = newSecret();
    const asked = await transaction<Asked>(this.pool, async (c) => {
      const reopenings = await reopeningsNow(c);
      const last = await held(c, flow, now);
      // Another code for the same address goes on by the link it came by.
      const typed: Newcomer | undefined =
        p.email === undefined
          ? undefined
          : {
              email: p.email,
              shared: last?.email === p.email ? last.shared_invite : null,
            };
      const way =
        p.link === undefined ? typed : await wayBy(c, p.link, p.email, now);
      if (!way) {
        return { status: "closed" };
      }
      const { email, invite, shared } = way;
      const told = toldOf({ invite }, email);
      // One made from an invite is never told apart by an address someone types:
      // that would say which it is.
      if (
        last?.email === email &&
        last.invite === invite &&
        last.proven_at === null &&
        last.shared_invite === shared
      ) {
        const pending = pendingOf(last);
        if (pending.resendAt > now) {
          return { status: "early", ...pending, email: told };
        }
      }
      const browser = await knownBrowser(c, p.known, email, now);
      const retryAt = await signInLimited(
        c,
        this.secrets,
        {
          asker: { browser, invite, ip: p.ip, link: shared ?? undefined },
          email,
        },
        now
      );
      if (retryAt !== undefined) {
        return { retryAt, status: "limited" };
      }
      if (last) {
        await deleteCode(c, last.id);
      }
      const own = madeFrom(secret, invite);
      const made = await writeCode(c, this.secrets, {
        device: p.device,
        email,
        id: hashSecret(own),
        lang: p.lang,
        now,
        reopenings,
        shared,
      });
      return { flow: own, status: "sent", ...made, email: told };
    });
    if (asked.status === "sent") {
      this.kick();
    }
    return asked;
  }

  // The key a yes gives comes from it and from the server's own key, as when a
  // server moves into a folder (src/server/folder-key.ts): the same yes twice
  // gives the same one. Without the request's secret nobody can tell it, and
  // that is kept nowhere here.
  private keyFor(flow: unknown, [kind, said]: Yes): string {
    return `p_${this.secrets.mark("key", kind, secretIn(flow), said)}`;
  }

  // The secret of a proved address, which comes from the code that proved it the
  // same way. From there on no code is asked for, so whoever planted the
  // request's own secret in this browser must not be able to tell this one. It is
  // still of the invite the request was made from.
  private proofFor(flow: unknown, code: unknown): string {
    const said = typedCode(code) ?? "";
    const proof = this.secrets.mark("proof", secretIn(flow), said);
    return madeFrom(proof, inviteIn(flow));
  }

  // The same yes again on a request that has just let someone in: a second click,
  // whose first answer the browser gave up on. It gives the key the first one
  // gave, and never another. Whatever ends a person's access takes their keys or
  // their address, and disconnecting a device takes its key: finding both is
  // enough. Anything else ends the request, or whoever held its secret could go on
  // guessing the code. The caller holds the request and shares the administration
  // lock.
  private async again(
    c: PoolClient,
    row: CodeRow,
    o: { flow: unknown; now: number; yes: Yes }
  ): Promise<Again> {
    const key = this.keyFor(o.flow, o.yes);
    const { rowCount } = await c.query(
      `SELECT 1 FROM person_keys k JOIN person_emails e ON e.person_id = k.person_id
        WHERE k.hash = $1 AND e.email = $2`,
      [hashSecret(key), row.email]
    );
    if (rowCount === 1 && isSecondClick(Number(row.proven_at), o.now)) {
      return { key, status: "in" };
    }
    await deleteCode(c, row.id);
    return { status: "gone" };
  }

  // The same right code again from someone new, whose name isn't said yet: the
  // proof the first one made is still there, and only just.
  private static async justProved(
    c: PoolClient,
    proof: string,
    now: number
  ): Promise<boolean> {
    const row = await held(c, proof, now);
    return (
      row !== undefined &&
      !isSpent(row) &&
      isSecondClick(Number(row.proven_at), now)
    );
  }

  // What this browser is waiting for, to show the right step again. Opened again
  // before the answer to its code came, it asks for the code as it did while the
  // same one still opens: no secret does without it. Once a name was accepted
  // there is nothing left to ask for.
  async flow(flow: unknown, now = Date.now()): Promise<Flow | undefined> {
    return await transaction(
      this.pool,
      async (c): Promise<Flow | undefined> => {
        const row = await held(c, flow, now);
        if (!row || (isSpent(row) && !takesCodeAgain(row, now))) {
          return undefined;
        }
        const link = row.invite ?? row.shared_invite;
        return {
          ...pendingOf(row),
          email: toldOf(row, row.email),
          lang: langIn(row.lang),
          ...(link === null ? {} : { link }),
          ...(row.invite === undefined ? {} : { own: true }),
          proven: row.proven_at !== null && !isSpent(row),
        };
      }
    );
  }

  async forget(flow: unknown): Promise<void> {
    if (typeof flow === "string" && FLOW.test(flow)) {
      await this.pool.query(
        "DELETE FROM email_codes WHERE id = $1 AND purpose = 'sign-in'",
        [hashSecret(flow)]
      );
    }
  }

  // The code, once, or a few times in a row. A right one from someone who may not
  // come in now (suspended, removed or never here) reads as a wrong one. The
  // person is held until their key is written: a suspension under way ends first
  // and wins, and one that comes after takes the key with the others.
  async use(
    flow: unknown,
    code: unknown,
    label: string,
    now = Date.now()
  ): Promise<Used> {
    return await transaction<Used>(this.pool, async (c) => {
      await shareAdministration(c);
      const row = await held(c, flow, now);
      if (!row) {
        return { status: "gone" };
      }
      const proof = this.proofFor(flow, code);
      if (isSpent(row)) {
        return (await EmailSignIn.justProved(c, proof, now))
          ? { flow: proof, status: "join" }
          : await this.again(c, row, { flow, now, yes: yesByCode(code) });
      }
      if (row.proven_at !== null) {
        return { status: "join" };
      }
      if (!codeMatches(this.secrets, row, code)) {
        return await missedCode(c, row);
      }
      const person = await personWith(c, row);
      if (person !== undefined) {
        await spendCode(c, row.id, now);
        const key = this.keyFor(flow, yesByCode(code));
        await keepKey(c, key, { label, now, personId: person });
        return { key, status: "in" };
      }
      if (await mayJoin(c, newcomerOf(row), now)) {
        // The request stays for a second click, as any that was used.
        await writeProof(c, row, {
          expiresAt: now + JOIN_MS,
          id: hashSecret(proof),
          now,
        });
        await spendCode(c, row.id, now);
        return { flow: proof, status: "join" };
      }
      if (await cameByClosed(c, row, now)) {
        await deleteCode(c, row.id);
        return { status: "closed" };
      }
      return await missedCode(c, row);
    });
  }

  // The invite whoever proved this address may accept: the one whose link they
  // came by, or the newest made for it, or else the link for several people.
  async invite(
    flow: unknown,
    now = Date.now()
  ): Promise<Offer | { info: InviteInfo; shown?: undefined }> {
    return await transaction(this.pool, async (c) => {
      const row = await held(c, flow, now);
      if (!row || row.proven_at === null || isSpent(row)) {
        return { info: {} };
      }
      const invite = await invitationFor(c, newcomerOf(row), now);
      return invite ? await this.offer(c, row, invite) : { info: {} };
    });
  }

  private async offer(
    c: PoolClient,
    row: CodeRow,
    invite: InviteRow
  ): Promise<Offer> {
    return {
      info: await this.people.infoOf(c, invite),
      shown: markOf(row, invite),
    };
  }

  // The link for several people, by its code: what its page shows, nothing once
  // it stopped, and unset for a code that never was one.
  async link(code: string, now = Date.now()): Promise<InviteInfo | undefined> {
    return await this.people.sharedInviteInfo(code, now);
  }

  // What one person's invite says before the code, and nothing of one that no
  // longer lets anyone in.
  async ownInvite(code: string, now = Date.now()): Promise<InviteInfo> {
    return await this.people.inviteInfo(code, now);
  }

  // Someone new comes in by the address they proved, as an invite's link does,
  // and only by the invite they were shown. The newest one may be another by
  // now, with another role: then nothing is written, and they see that one first.
  // The same yes twice in a row makes one person, and each answer lets them in.
  async join(
    flow: unknown,
    name: unknown,
    more: {
      about?: unknown;
      label: string;
      lang: Lang;
      shown: string | undefined;
    },
    now = Date.now()
  ): Promise<Joined> {
    const yes: Yes = ["invite", more.shown ?? ""];
    const seen: { closed?: boolean; other?: Offer; spent?: boolean } = {};
    const joined = await this.people.accept(
      async (c) => {
        const row = await held(c, flow, now);
        seen.spent = row && isSpent(row);
        if (
          !row ||
          seen.spent === true ||
          row.proven_at === null ||
          (await emailTaken(c, row.email))
        ) {
          return null;
        }
        const invite = await invitationFor(c, newcomerOf(row), now, true);
        if (!invite) {
          seen.closed = await cameByClosed(c, row, now);
          return null;
        }
        if (markOf(row, invite) !== more.shown) {
          seen.other = await this.offer(c, row, invite);
          return null;
        }
        await spendCode(c, row.id, now);
        return { email: row.email, invite };
      },
      name,
      now,
      { ...more, key: this.keyFor(flow, yes) }
    );
    if (seen.other !== undefined) {
      return { changed: seen.other };
    }
    if (seen.closed === true && "error" in joined) {
      return { ...joined, closed: true };
    }
    if (seen.spent !== true) {
      return joined;
    }
    const second = await transaction<Again>(this.pool, async (c) => {
      await shareAdministration(c);
      const row = await held(c, flow, now);
      return row && isSpent(row)
        ? await this.again(c, row, { flow, now, yes })
        : { status: "gone" };
    });
    return second.status === "in" ? { key: second.key } : joined;
  }

  // What a browser that just came in keeps, so its next requests count apart from
  // strangers'. It opens nothing. A second click has the same key, and gets the
  // same here.
  async remember(
    key: string,
    before: unknown,
    now = Date.now()
  ): Promise<string> {
    const secret = this.secrets.mark("known", key);
    await transaction(this.pool, async (c) => {
      await rememberBrowser(c, { before, key, now, secret });
    });
    return secret;
  }
}
