// The link that lets several people in (docs/adr/0020-link-de-convite-geral.md),
// against a real PostgreSQL: who may make one, who comes in by it and as what,
// what turns it off, and what is kept of it. The pages are
// test/postgres-shared-invites-web.test.ts. They start PostgreSQL in Docker, so
// they run only with POSTGRES_PROOF=1.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Mail } from "../src/core/mail/mailer";
import { hashSecret } from "../src/core/people-rules";
import { PostgresAdministration } from "../src/core/postgres/administration";
import { ChannelSummaries } from "../src/core/postgres/channel-summaries";
import { EmailOutbox } from "../src/core/postgres/email-outbox";
import { emailSecrets } from "../src/core/postgres/email-secrets";
import type { EmailSecrets } from "../src/core/postgres/email-secrets";
import { EmailSignIn } from "../src/core/postgres/email-sign-in";
import { historyLimit } from "../src/core/postgres/opening";
import { PostgresPeople } from "../src/core/postgres/people";
import { reconcile } from "../src/core/postgres/restore";
import { PostgresSharedInvites } from "../src/core/postgres/shared-invites";
import { PostgresTeams } from "../src/core/postgres/teams";
import { emailText } from "../src/server/sign-in-email";
import { MEMBER_DEFAULTS } from "../src/shared/administration";
import type { NewSharedInvite } from "../src/shared/shared-invite";
import { waitFor } from "./helpers/postgres-page";
import {
  cleanProof,
  connection,
  defaultRevocations,
  discardRevocations,
  FIXTURE,
  loadProof,
  prepareProof,
  revocationsOf,
  startInstallation,
} from "./helpers/postgres-proof";
import type { ProofInstallation } from "./helpers/postgres-proof";

const PROOF = process.env.POSTGRES_PROOF === "1";
const LATE = 60_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const WEEK = 7 * 24 * HOUR;

let alpha: ProofInstallation;
let root = "";
let pool: Pool;
let people: PostgresPeople;
let admin: PostgresAdministration;
let shared: PostgresSharedInvites;
let secrets: EmailSecrets;
let signIn: EmailSignIn;
let outbox: EmailOutbox;
let mails: (Mail & { code: string })[] = [];
let count = 0;

const address = (): string => `gente-${randomUUID().slice(0, 8)}@example.com`;
const personName = (): string => `Pessoa Ficticia ${randomUUID().slice(0, 8)}`;
const codeOf = (email: string): string =>
  mails.findLast((mail) => mail.to === email)?.code ?? "";
const mailsTo = (email: string): number =>
  mails.filter((mail) => mail.to === email).length;
const wrongFor = (code: string): string =>
  code === "111111" ? "222222" : "111111";

async function emptied(): Promise<void> {
  await pool.query("UPDATE email_outbox SET next_at = 0 WHERE attempts = 0");
  outbox.kick();
  await waitFor("an empty queue", async () => {
    const { rowCount } = await pool.query("SELECT 1 FROM email_outbox");
    return rowCount === 0;
  });
}

// A new link by the owner, in place of whatever there is.
async function link(what: NewSharedInvite = {}, now?: number) {
  const { link: open } = await shared.state(FIXTURE.owner);
  return await shared.create(
    FIXTURE.owner,
    { ...what, ...(open ? { replaces: open.id } : {}) },
    now
  );
}

// Asks from a network of its own, so no test spends another's limits.
const asking = async (
  email: string,
  code: string | undefined,
  o: { flow?: string | undefined; ip?: string; now?: number } = {}
) => {
  count += 1;
  return await signIn.ask(
    {
      device: "Chrome · macOS",
      email,
      ip: o.ip ?? `198.51.${count % 250}.${Math.floor(count / 250) + 1}`,
      lang: "en",
      link: code,
    },
    o.flow,
    o.now
  );
};

// So many people asking, a few at a time, each with an address of their own.
async function askedBy(
  most: number,
  code: string,
  o: { ip?: string; now: number }
): Promise<string[]> {
  const said: string[] = [];
  while (said.length < most) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- no more at once than there are connections
    const some = await Promise.all(
      Array.from(
        { length: Math.min(5, most - said.length) },
        async () => await asking(address(), code, o)
      )
    );
    said.push(...some.map(({ status }) => status));
  }
  return said;
}

async function asked(
  email: string,
  code: string | undefined,
  now?: number
): Promise<string> {
  const answer = await asking(email, code, now === undefined ? {} : { now });
  if (answer.status !== "sent") {
    throw new Error(`asking answered ${answer.status}`);
  }
  await emptied();
  return answer.flow;
}

// The secret of someone whose address was proved, with the page at their name.
async function proved(
  email: string,
  code: string,
  now?: number
): Promise<string> {
  const flow = await asked(email, code, now);
  const used = await signIn.use(flow, codeOf(email), "x", now);
  if (used.status !== "join" || used.flow === undefined) {
    throw new Error(`the code answered ${used.status}`);
  }
  return used.flow;
}

const say = async (
  flow: string,
  name: string,
  shown: string | undefined,
  now?: number
) => await signIn.join(flow, name, { label: "x", lang: "en", shown }, now);

async function sayNow(flow: string, name = personName(), now?: number) {
  const { shown } = await signIn.invite(flow, now);
  return await say(flow, name, shown, now);
}

// Someone who came in by this link.
async function joined(code: string, email = address()) {
  const done = await sayNow(await proved(email, code));
  if (!("person" in done)) {
    throw new Error(JSON.stringify(done));
  }
  return { email, key: done.key, person: done.person };
}

async function colleague(role: "admin" | "member"): Promise<string> {
  const { code } = await admin.createInvite(FIXTURE.owner, { role });
  const done = await people.join(code, personName());
  if ("error" in done) {
    throw new Error(done.error);
  }
  return done.person.id;
}

const headcount = async (): Promise<number> => {
  const { rowCount } = await pool.query("SELECT 1 FROM people");
  return rowCount ?? 0;
};
const countOf = async (id: string): Promise<number | undefined> => {
  const { rows } = await pool.query<{ joined: number }>(
    "SELECT joined FROM shared_invites WHERE hash = $1",
    [id]
  );
  return rows[0]?.joined;
};
const stateNow = async (now?: number) => await shared.state(FIXTURE.owner, now);

describe.skipIf(!PROOF)("the link for several people on PostgreSQL", () => {
  beforeAll(async () => {
    root = path.join(mkdtempSync(path.join(tmpdir(), "pg-shared-")), "proof");
    mkdirSync(root);
    await prepareProof(root);
    const [installation] = loadProof(root);
    if (!installation) {
      throw new Error("no installation to test on");
    }
    alpha = installation;
    pool = await startInstallation(alpha);
    people = new PostgresPeople(pool);
    admin = new PostgresAdministration(pool);
    shared = new PostgresSharedInvites(pool, { available: true });
    secrets = emailSecrets(randomBytes(32), alpha.identity.id);
    outbox = new EmailOutbox(pool, {
      mailer: {
        close: () => {
          mails = [];
        },
        send: async (mail) => {
          await Promise.resolve();
          const code = /^\d{6}$/mu.exec(mail.text)?.[0] ?? "";
          mails.push({ ...mail, code });
        },
      },
      secrets,
      write: emailText,
    });
    signIn = new EmailSignIn(pool, {
      kick: () => {
        outbox.kick();
      },
      people,
      secrets,
    });
  }, 300_000);

  beforeEach(async () => {
    await pool.query("DELETE FROM email_codes");
    await pool.query("DELETE FROM email_limits");
    mails = [];
  });

  afterAll(async () => {
    await outbox.stop();
    await pool.end();
    if (existsSync(path.join(root, "proof.json"))) {
      await cleanProof(root);
    }
    discardRevocations(defaultRevocations(root));
  }, 120_000);

  // Before any other: only the first invite of all marks it.
  it(
    "marks, the first one of all, since when whoever arrives may read",
    async () => {
      const summaries = new ChannelSummaries(pool, undefined);
      const { updatedAt: before } = await summaries.edit(
        FIXTURE.owner,
        FIXTURE.general,
        "Antes de todos",
        null
      );
      const at = (before ?? 0) + 1;
      const first = await link({}, at);
      expect(first.summaryFloor).toBe(at);
      await expect(historyLimit(pool)).resolves.toBe(at);
      const { person } = await joined(first.code);
      const read = async (): Promise<string> => {
        const { text } = await summaries.read(person.id, FIXTURE.general);
        return text;
      };
      await expect(read()).resolves.toBe("");
      await summaries.edit(FIXTURE.owner, FIXTURE.general, "Depois", before);
      await expect(read()).resolves.toBe("Depois");
      // One in its place moves nothing.
      const second = await link({}, at + 1);
      expect(second.summaryFloor).toBeUndefined();
      await expect(historyLimit(pool)).resolves.toBe(at);
    },
    LATE
  );

  it(
    "ends what else was made for the address of whoever comes in by it",
    async () => {
      const [email, other] = [address(), address()];
      const old = Date.now() - 2 * WEEK;
      const [theirs, another] = [
        await admin.createInvite(FIXTURE.owner, { email, role: "member" }, old),
        await admin.createInvite(
          FIXTURE.owner,
          { email: other, role: "member" },
          old
        ),
      ];
      const { code } = await link();
      await joined(code, email);
      const { rows } = await pool.query<{ hash: string }>(
        "SELECT hash FROM invites WHERE hash = ANY($1) AND revoked_at IS NULL",
        [[theirs.id, another.id]]
      );
      expect(rows).toStrictEqual([{ hash: another.id }]);
      const { rows: said } = await pool.query<{ reason: string }>(
        "SELECT detail::jsonb->>'reason' AS reason FROM activity WHERE kind = 'invite.revoked' AND target = $1",
        [theirs.id]
      );
      expect(said).toStrictEqual([{ reason: "address-in-use" }]);
    },
    LATE
  );

  it(
    "lets two people in, each with an account they come back to with a code",
    async () => {
      const { code, expiresAt, id } = await link();
      expect(expiresAt - Date.now()).toBeGreaterThan(WEEK - MINUTE);
      const [first, second] = [await joined(code), await joined(code)];
      expect(first.person.id).not.toBe(second.person.id);
      expect([first.person.role, second.person.role]).toStrictEqual([
        "member",
        "member",
      ]);
      await expect(countOf(id)).resolves.toBe(2);
      for (const { email, person } of [first, second]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
        const flow = await asked(email, undefined);
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
        const back = await signIn.use(flow, codeOf(email), "another device");
        expect(back.status).toBe("in");
        const key = back.status === "in" ? back.key : "";
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
        await expect(people.authenticate(key)).resolves.toMatchObject({
          id: person.id,
        });
      }
      await expect(countOf(id)).resolves.toBe(2);
    },
    LATE
  );

  it(
    "gives what was picked when it was made, and never a role that is asked for",
    async () => {
      const { team } = await new PostgresTeams(pool).createTeam(FIXTURE.owner, {
        name: `Vendas ${randomUUID().slice(0, 8)}`,
      });
      const access = {
        agents: [],
        channels: [FIXTURE.general],
        mode: "picked" as const,
        sectors: [],
      };
      const { code, id } = await link({ access, teams: [team.id] });
      const { link: open } = await stateNow();
      expect(open).toMatchObject({
        createdBy: FIXTURE.owner,
        id,
        joined: 0,
        picked: true,
        status: "open",
        teams: [team.name],
      });
      const flow = await proved(address(), code);
      const { info, shown } = await signIn.invite(flow);
      // Nobody but whoever made it is named to someone who only holds a link.
      expect(info).toMatchObject({
        access: "picked",
        people: [],
        role: "member",
      });
      const more = { label: "x", lang: "en" as const, role: "admin", shown };
      const done = await signIn.join(flow, personName(), more);
      expect(done).toMatchObject({ person: { role: "member" } });
      const who = "person" in done ? done.person.id : "";
      const { rows } = await pool.query(
        `SELECT p.role, p.access, array_agg(t.team_id) AS teams FROM people p
           JOIN team_people t ON t.person_id = p.id WHERE p.id = $1 GROUP BY p.id`,
        [who]
      );
      expect(rows).toStrictEqual([
        { access, role: "member", teams: [team.id] },
      ]);
    },
    LATE
  );

  it(
    "never lets in more than its limit, however many come at the same time",
    async () => {
      const { code, id } = await link();
      const flows = await Promise.all(
        Array.from({ length: 6 }, async () => {
          const email = address();
          const answer = await asking(email, code);
          return { email, flow: answer.status === "sent" ? answer.flow : "" };
        })
      );
      await emptied();
      const pages = await Promise.all(
        flows.map(async ({ email, flow }) => {
          const used = await signIn.use(flow, codeOf(email), "x");
          const proof = used.status === "join" ? (used.flow ?? "") : "";
          const { shown } = await signIn.invite(proof);
          return { proof, shown };
        })
      );
      await pool.query(
        "UPDATE shared_invites SET joined = 98 WHERE hash = $1",
        [id]
      );
      const before = await headcount();
      const all = await Promise.all(
        pages.map(
          async ({ proof, shown }) => await say(proof, personName(), shown)
        )
      );
      expect(all.filter((one) => "key" in one)).toHaveLength(2);
      expect(all.filter((one) => "error" in one)).toHaveLength(4);
      await expect(headcount()).resolves.toBe(before + 2);
      await expect(countOf(id)).resolves.toBe(100);
      await expect(stateNow()).resolves.toMatchObject({
        link: { joined: 100, status: "full" },
      });
      await expect(asking(address(), code)).resolves.toStrictEqual({
        status: "closed",
      });
      await expect(
        pool.query("UPDATE shared_invites SET joined = 101 WHERE hash = $1", [
          id,
        ])
      ).rejects.toThrow("shared_invites_joined_check");
    },
    LATE
  );

  it(
    "makes one person of the same yes sent again, and counts them once",
    async () => {
      const { code, id } = await link();
      const flow = await proved(address(), code);
      const { shown } = await signIn.invite(flow);
      const name = personName();
      const before = await headcount();
      const at = Date.now();
      const twice = await Promise.all([
        say(flow, name, shown, at),
        say(flow, name, shown, at),
      ]);
      const keys = twice.map((one) => ("key" in one ? one.key : ""));
      expect(keys[0]).toMatch(/^p_/u);
      expect(keys[1]).toBe(keys[0]);
      await expect(headcount()).resolves.toBe(before + 1);
      await expect(countOf(id)).resolves.toBe(1);
      await expect(say(flow, name, shown, at + 11_000)).resolves.toHaveProperty(
        "error"
      );
      await expect(countOf(id)).resolves.toBe(1);
    },
    LATE
  );

  it(
    "lets nobody in once it is turned off, wherever their page was",
    async () => {
      const { code, id } = await link();
      const [atCode, atName, unsent] = [address(), address(), address()];
      const waiting = await asked(atCode, code);
      const named = await proved(atName, code);
      const { shown } = await signIn.invite(named);
      // One whose message is still to go: nothing leaves after the link stops.
      const quiet = new EmailSignIn(pool, {
        kick: () => {
          count += 1;
        },
        people,
        secrets,
      });
      const late = await quiet.ask(
        {
          device: "x",
          email: unsent,
          ip: "203.0.113.9",
          lang: "en",
          link: code,
        },
        undefined
      );
      expect(late.status).toBe("sent");
      const before = await headcount();
      await shared.close(FIXTURE.owner, id);

      await expect(asking(address(), code)).resolves.toStrictEqual({
        status: "closed",
      });
      await expect(
        signIn.use(waiting, codeOf(atCode), "x")
      ).resolves.toMatchObject({ status: "closed" });
      await expect(signIn.invite(named)).resolves.toStrictEqual({ info: {} });
      await expect(say(named, personName(), shown)).resolves.toMatchObject({
        closed: true,
      });
      await expect(headcount()).resolves.toBe(before);
      await expect(countOf(id)).resolves.toBe(0);
      await expect(stateNow()).resolves.toStrictEqual({ available: true });
      await expect(shared.close(FIXTURE.owner, id)).rejects.toMatchObject({
        code: "not-found",
      });
      await emptied();
      expect(codeOf(unsent)).toBe("");
    },
    LATE
  );

  it(
    "stops after seven days, for a page already open too",
    async () => {
      const now = Date.now();
      const { code, id } = await link({}, now - WEEK + MINUTE);
      const flow = await proved(address(), code, now);
      const { shown } = await signIn.invite(flow, now);
      const later = now + 2 * MINUTE;
      await expect(
        asking(address(), code, { now: later })
      ).resolves.toStrictEqual({ status: "closed" });
      await expect(
        say(flow, personName(), shown, later)
      ).resolves.toMatchObject({ closed: true });
      await expect(countOf(id)).resolves.toBe(0);
      await expect(stateNow(later)).resolves.toMatchObject({
        link: { id, status: "expired" },
      });
    },
    LATE
  );

  it(
    "takes someone who is here to their own account, and counts nobody",
    async () => {
      const first = await link();
      const { email, person } = await joined(first.code);
      const { code, id } = await link();
      const flow = await asked(email, code);
      const back = await signIn.use(flow, codeOf(email), "x");
      expect(back.status).toBe("in");
      const key = back.status === "in" ? back.key : "";
      await expect(people.authenticate(key)).resolves.toMatchObject({
        id: person.id,
      });
      await expect(countOf(id)).resolves.toBe(0);
    },
    LATE
  );

  it(
    "gives a suspended person no way back, and says nothing of it",
    async () => {
      const first = await link();
      const { email, person } = await joined(first.code);
      await admin.suspendPerson(FIXTURE.owner, person.id);
      const { code } = await link();
      const before = await headcount();
      const sentBefore = mailsTo(email);
      const theirs = await asking(email, code);
      const stranger = await asking(address(), code);
      expect(Object.keys(theirs)).toStrictEqual(Object.keys(stranger));
      expect(theirs.status).toBe(stranger.status);
      const flow = theirs.status === "sent" ? theirs.flow : "";
      const { rows } = await pool.query<{ code_hash: string; id: string }>(
        "SELECT id, code_hash FROM email_codes WHERE id = $1",
        [hashSecret(flow)]
      );
      expect(rows).toHaveLength(1);
      await emptied();
      expect(mailsTo(email)).toBe(sentBefore);
      // Even the right code, had chance said it, reads as a wrong one.
      await pool.query("UPDATE email_codes SET code_hash = $2 WHERE id = $1", [
        hashSecret(flow),
        secrets.codeHash(hashSecret(flow), "123456"),
      ]);
      await expect(signIn.use(flow, "123456", "x")).resolves.toStrictEqual({
        left: 4,
        status: "wrong",
      });
      await expect(headcount()).resolves.toBe(before);
    },
    LATE
  );

  it(
    "puts the invite made for that address first, and shows which one it is",
    async () => {
      const { code, id } = await link();
      const email = address();
      const own = await admin.createInvite(FIXTURE.owner, {
        email,
        name: "Bia Prado",
        role: "admin",
      });
      const flow = await proved(email, code);
      const offer = await signIn.invite(flow);
      expect(offer.info).toMatchObject({ name: "Bia Prado", role: "admin" });
      // That one is taken back with the page open: the link is another yes.
      await admin.revokeInvite(FIXTURE.owner, own.id);
      const said = await say(flow, personName(), offer.shown);
      expect(said).toMatchObject({ changed: { info: { role: "member" } } });
      await expect(countOf(id)).resolves.toBe(0);
      const shown = "changed" in said ? said.changed.shown : "";
      await expect(say(flow, personName(), shown)).resolves.toMatchObject({
        person: { role: "member" },
      });

      const other = address();
      await admin.createInvite(FIXTURE.owner, { email: other, role: "admin" });
      const done = await sayNow(await proved(other, code));
      expect(done).toMatchObject({ person: { role: "admin" } });
      await expect(countOf(id)).resolves.toBe(1);
    },
    LATE
  );

  it(
    "limits the codes asked for by address and by link, and the tries of each",
    async () => {
      const { code } = await link();
      const now = Date.now();
      const email = address();
      const each: string[] = [];
      for (let n = 0; n < 6; n += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
        const answer = await asking(email, code, { ip: "203.0.113.7", now });
        each.push(answer.status);
      }
      expect(each).toStrictEqual([
        ...Array.from({ length: 5 }, () => "sent"),
        "limited",
      ]);

      // From as many networks and for as many addresses as anyone likes.
      await pool.query("DELETE FROM email_limits");
      const many = await askedBy(155, code, { now });
      expect(many.filter((status) => status === "sent")).toHaveLength(150);
      // Whoever signs in without the link goes on as before.
      const own = await asking(address(), undefined, { now });
      expect(own.status).toBe("sent");
      await pool.query("DELETE FROM email_codes");
      await pool.query("DELETE FROM email_limits");

      const flow = await asked(email, code);
      const wrong = wrongFor(codeOf(email));
      const left: unknown[] = [];
      for (let n = 0; n < 6; n += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
        const used = await signIn.use(flow, wrong, "x");
        left.push(used.status === "wrong" ? used.left : used.status);
      }
      expect(left).toStrictEqual([4, 3, 2, 1, 0, "gone"]);
    },
    LATE
  );

  it(
    "limits each network within a link, with room for a whole team in one office",
    async () => {
      const { code } = await link();
      const now = Date.now();
      const sent = async (
        most: number,
        o: { ip?: string; now: number }
      ): Promise<number> => {
        const said = await askedBy(most, code, o);
        return said.filter((status) => status === "sent").length;
      };
      const office = "203.0.113.8";
      await expect(sent(100, { ip: office, now })).resolves.toBe(100);
      await expect(sent(15, { ip: office, now })).resolves.toBe(10);
      // Whoever is elsewhere still gets theirs, in the same hour.
      await expect(sent(5, { now })).resolves.toBe(5);
      // The rest of that network's day.
      const later = now + HOUR;
      await expect(sent(45, { ip: office, now: later })).resolves.toBe(40);
      await expect(sent(5, { now: later })).resolves.toBe(5);
    },
    2 * LATE
  );

  it(
    "limits what a link asks for in a day, from however many networks",
    async () => {
      const { code } = await link();
      const now = Date.now();
      const said: string[] = [];
      for (const [hours, most] of [
        [0, 150],
        [1, 150],
        [2, 105],
      ] as const) {
        said.push(
          // oxlint-disable-next-line eslint/no-await-in-loop -- one hour after the other
          ...(await askedBy(most, code, { now: now + hours * HOUR }))
        );
      }
      expect(said.filter((status) => status === "sent")).toHaveLength(400);
      expect(said.slice(400)).toStrictEqual(
        Array.from({ length: 5 }, () => "limited")
      );
    },
    2 * LATE
  );

  // Each written straight to the database, so it is the link itself that is
  // looked at again, and not whatever closes it with the change.
  it.each([
    ["its maker is a member, even one who may invite", "role"],
    ["a channel it gives was closed", "channel"],
  ] as const)(
    "lets nobody in once %s",
    async (_what, change) => {
      await admin.setMemberPermissions(FIXTURE.owner, [
        ...MEMBER_DEFAULTS,
        "invite_members",
      ]);
      const maker = await colleague("admin");
      const channel = randomUUID();
      await pool.query(
        "INSERT INTO conversations (id, kind, name, closed, pair, created_by, created_at) VALUES ($1, 'channel', $1, false, false, $2, 1)",
        [channel, FIXTURE.owner]
      );
      const { link: before } = await stateNow();
      const access = {
        agents: [],
        channels: [channel],
        mode: "picked" as const,
        sectors: [],
      };
      const { code, id } = await shared.create(maker, {
        ...(change === "channel" ? { access } : {}),
        ...(before ? { replaces: before.id } : {}),
      });
      const email = address();
      const waiting = await asked(email, code);
      const named = await proved(address(), code);
      const { info, shown } = await signIn.invite(named);
      expect(info).toMatchObject({ role: "member" });
      await (change === "role"
        ? pool.query("UPDATE people SET role = 'member' WHERE id = $1", [maker])
        : pool.query("UPDATE conversations SET closed = true WHERE id = $1", [
            channel,
          ]));

      await expect(asking(address(), code)).resolves.toStrictEqual({
        status: "closed",
      });
      await expect(
        signIn.use(waiting, codeOf(email), "x")
      ).resolves.toMatchObject({ status: "closed" });
      await expect(signIn.invite(named)).resolves.toStrictEqual({ info: {} });
      await expect(say(named, personName(), shown)).resolves.toHaveProperty(
        "error"
      );
      await expect(countOf(id)).resolves.toBe(0);
      await expect(stateNow()).resolves.toMatchObject({
        link: { id, status: "stale" },
      });
      await admin.setMemberPermissions(FIXTURE.owner, [...MEMBER_DEFAULTS]);
    },
    LATE
  );

  it(
    "goes on by the link when another code is asked for",
    async () => {
      const { code, id } = await link();
      const email = address();
      const now = Date.now();
      // The first message arrives before another code is asked for. Still on its
      // way, it could arrive last, with a code that is over.
      const flow = await asked(email, code, now);
      const later = now + MINUTE;
      const again = await asking(email, undefined, { flow, now: later });
      expect(again.status).toBe("sent");
      await emptied();
      const used = await signIn.use(
        again.status === "sent" ? again.flow : "",
        codeOf(email),
        "x",
        later
      );
      expect(used.status).toBe("join");
      // A code for the same address with no link lets no stranger in.
      const alone = await asking(address(), undefined);
      expect(alone.status).toBe("sent");
      await emptied();
      await expect(countOf(id)).resolves.toBe(0);
    },
    LATE
  );

  it(
    "is the owner's and admins' to make, see and turn off",
    async () => {
      const [member, boss] = [
        await colleague("member"),
        await colleague("admin"),
      ];
      await expect(shared.state(member)).rejects.toMatchObject({
        code: "not-allowed",
      });
      await expect(shared.create(member, {})).rejects.toMatchObject({
        code: "not-allowed",
      });
      const { id } = await link();
      await expect(shared.close(member, id)).rejects.toMatchObject({
        code: "not-allowed",
      });
      // Of two who make one at once, the second is told and turns nothing off.
      const both = await Promise.allSettled([
        shared.create(FIXTURE.owner, { replaces: id }),
        shared.create(boss, { replaces: id }),
      ]);
      expect(both.map(({ status }) => status).toSorted()).toStrictEqual([
        "fulfilled",
        "rejected",
      ]);
      await expect(shared.create(boss, {})).rejects.toMatchObject({
        code: "changed",
      });
      const { link: open } = await stateNow();
      await shared.close(boss, open?.id ?? "");
      const without = new PostgresSharedInvites(pool, { available: false });
      await expect(without.create(FIXTURE.owner, {})).rejects.toMatchObject({
        code: "needs-email",
      });
      await expect(without.state(FIXTURE.owner)).resolves.toStrictEqual({
        available: false,
      });
    },
    LATE
  );

  it(
    "falls with whoever made it, and when anyone is suspended or removed",
    async () => {
      const boss = await colleague("admin");
      const { link: before } = await stateNow();
      const theirs = await shared.create(
        boss,
        before ? { replaces: before.id } : {}
      );
      const { email, person } = await joined(theirs.code);
      const waiting = await proved(address(), theirs.code);
      const { shown } = await signIn.invite(waiting);
      const effects = await admin.setBaseRole(FIXTURE.owner, boss, "member");
      expect(effects.invitesRevoked).toContain(theirs.id);
      await expect(stateNow()).resolves.toMatchObject({
        ended: { why: "maker" },
      });
      await expect(say(waiting, personName(), shown)).resolves.toHaveProperty(
        "error"
      );
      // Whoever came in by it stays.
      await expect(people.person(person.id)).resolves.toBeDefined();

      for (const end of ["suspendPerson", "removePerson"] as const) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
        const { code, id } = await link();
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
        const ended = await admin[end](FIXTURE.owner, person.id);
        expect(ended.invitesRevoked).toContain(id);
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
        const state = await stateNow();
        expect(state).toMatchObject({ ended: { why: "person-gone" } });
        expect(state.link).toBeUndefined();
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
        const answer = await asking(email, code);
        expect(answer.status).toBe("closed");
      }
      const { link: gone } = await stateNow();
      expect(gone).toBeUndefined();
      const { id } = await link();
      await admin.leave(boss);
      await expect(countOf(id)).resolves.toBe(0);
      await expect(stateNow()).resolves.toMatchObject({
        ended: { why: "person-gone" },
      });
    },
    LATE
  );

  it(
    "keeps the code nowhere, and says in the history only who did what",
    async () => {
      const { code, id } = await link();
      const { person } = await joined(code);
      const next = await link();
      await shared.close(FIXTURE.owner, next.id);
      const { rows } = await pool.query<{
        detail: unknown;
        kind: string;
        person_id: string;
        target: string;
      }>(
        `SELECT kind, person_id, target, detail::jsonb AS detail FROM activity
          WHERE target = ANY($1) ORDER BY at, kind DESC`,
        [[id, next.id, person.id]]
      );
      expect(rows).toStrictEqual(
        expect.arrayContaining([
          {
            detail: null,
            kind: "shared_invite.created",
            person_id: FIXTURE.owner,
            target: id,
          },
          {
            detail: { reason: "replaced" },
            kind: "shared_invite.closed",
            person_id: FIXTURE.owner,
            target: id,
          },
          {
            detail: { reason: "off" },
            kind: "shared_invite.closed",
            person_id: FIXTURE.owner,
            target: next.id,
          },
          {
            detail: { invitedBy: FIXTURE.owner, role: "member", shared: true },
            kind: "person.joined",
            person_id: person.id,
            target: person.id,
          },
        ])
      );
      const { rows: tables } = await pool.query<{ name: string }>(
        "SELECT quote_ident(tablename) AS name FROM pg_tables WHERE schemaname = 'public'"
      );
      const holding = await Promise.all(
        tables.map(async ({ name }) => {
          const found = await pool.query(
            `SELECT 1 FROM ${name} t WHERE t::text LIKE '%' || $1 || '%' LIMIT 1`,
            [code]
          );
          return found.rowCount === 0 ? [] : [name];
        })
      );
      expect(holding.flat()).toStrictEqual([]);
      expect(JSON.stringify(await stateNow())).not.toContain(code);
    },
    LATE
  );

  it(
    "counts as an invite for what newcomers may read, and stops after a restore",
    async () => {
      const { code, id } = await link();
      const { rows } = await pool.query<{ at: string }>(
        "SELECT least((SELECT min(created_at) FROM invites), (SELECT min(created_at) FROM shared_invites)) AS at"
      );
      await expect(historyLimit(pool)).resolves.toBe(Number(rows[0]?.at));
      const sql = new Pool(connection(alpha, "admin"));
      try {
        await reconcile(
          sql,
          revocationsOf(alpha, defaultRevocations(root)),
          Date.now()
        );
      } finally {
        await sql.end();
      }
      await expect(asking(address(), code)).resolves.toStrictEqual({
        status: "closed",
      });
      await expect(countOf(id)).resolves.toBe(0);
      await expect(stateNow()).resolves.toMatchObject({
        ended: { why: "restored" },
      });
    },
    LATE
  );
});
