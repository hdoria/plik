// One open invite per address (docs/adr/0013), against a real PostgreSQL: two
// requests at once, the same one again, and every other way to a second one.
// They start PostgreSQL in Docker, so they run only with POSTGRES_PROOF=1.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  ADMINISTRATION_LOCK,
  PostgresAdministration,
} from "../src/core/postgres/administration";
import { emailSecrets } from "../src/core/postgres/email-secrets";
import { queueInviteEmail } from "../src/core/postgres/invite-email";
import type { InviteEmails } from "../src/core/postgres/invite-email";
import { PostgresPeople } from "../src/core/postgres/people";
import { waitFor } from "./helpers/postgres-page";
import {
  cleanProof,
  defaultRevocations,
  discardRevocations,
  FIXTURE,
  loadProof,
  prepareProof,
  startInstallation,
} from "./helpers/postgres-proof";

const PROOF = process.env.POSTGRES_PROOF === "1";
const DAY = 24 * 60 * 60_000;
const LATE = 60_000;
const INVITED = { code: "email-invited" };

let root = "";
let pool: Pool;
let people: PostgresPeople;
let admin: PostgresAdministration;
let queue: InviteEmails["queue"];
// The codes of the links that went to the queue.
let queuedCodes: string[] = [];

const address = (): string => `um-so-${randomUUID().slice(0, 8)}@example.com`;

// Whoever else may invite.
async function colleague(): Promise<string> {
  const { code } = await admin.createInvite(FIXTURE.owner, { role: "admin" });
  const joined = await people.join(code, `Colega ${randomUUID().slice(0, 8)}`);
  if ("error" in joined) {
    throw new Error(joined.error);
  }
  return joined.person.id;
}

// Both past their first line, and waiting for the same lock, before either goes
// on: which one is first is the database's to say, and not a matter of luck.
async function atOnce<T>(asks: (() => Promise<T>)[]) {
  const gate = await pool.connect();
  try {
    await gate.query("BEGIN");
    await gate.query("SELECT pg_advisory_xact_lock($1)", [ADMINISTRATION_LOCK]);
    const all = Promise.allSettled(asks.map(async (ask) => await ask()));
    await waitFor("every one at the lock", async () => {
      const { rowCount } = await pool.query(
        "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
      );
      return rowCount === asks.length;
    });
    await gate.query("COMMIT");
    return await all;
  } finally {
    await gate.query("ROLLBACK");
    gate.release();
  }
}

const openFor = async (
  email: string,
  now = Date.now()
): Promise<{ id: string; role: string }[]> => {
  const { rows } = await pool.query<{ id: string; role: string }>(
    `SELECT hash AS id, role FROM invites
      WHERE email = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $2`,
    [email, now]
  );
  return rows;
};
const mailsFor = async (email: string): Promise<number> => {
  const { rowCount } = await pool.query(
    "SELECT 1 FROM email_outbox WHERE email = $1",
    [email]
  );
  return rowCount ?? 0;
};

describe.skipIf(!PROOF)("one open invite for each address", () => {
  beforeAll(async () => {
    root = path.join(mkdtempSync(path.join(tmpdir(), "pg-one-")), "proof");
    mkdirSync(root);
    await prepareProof(root);
    const [installation] = loadProof(root);
    if (!installation) {
      throw new Error("no installation to test on");
    }
    pool = await startInstallation(installation);
    const secrets = emailSecrets(randomBytes(32), installation.identity.id);
    queue = async (c, invite) => {
      queuedCodes.push(invite.code);
      return await queueInviteEmail(c, secrets, invite);
    };
    people = new PostgresPeople(pool);
    admin = new PostgresAdministration(pool, {
      queue: async (c, invite) => await queue(c, invite),
    });
  }, 300_000);

  beforeEach(async () => {
    queuedCodes = [];
    await pool.query("DELETE FROM email_limits");
  });

  afterAll(async () => {
    await pool.end();
    if (existsSync(path.join(root, "proof.json"))) {
      await cleanProof(root);
    }
    discardRevocations(defaultRevocations(root));
  }, 120_000);

  it(
    "gives the same request sent twice at once the same link, which works, and sends one message",
    async () => {
      const email = address();
      const ask = async (typed: string) =>
        await admin.createInvite(FIXTURE.owner, {
          about: "Compras",
          email: typed,
          name: `Lia ${email}`,
          role: "member",
        });
      const said = await atOnce([
        async () => await ask(email),
        async () => await ask(`  ${email.toUpperCase()} `),
      ]);
      const made = said.flatMap((one) =>
        one.status === "fulfilled" ? [one.value] : []
      );
      expect(made).toHaveLength(2);
      const [first, second] = made;
      const { code, expiresAt, id, mail } = first ?? {};
      expect(second).toMatchObject({ code, expiresAt, id, mail });
      await expect(openFor(email)).resolves.toStrictEqual([
        { id, role: "member" },
      ]);
      await expect(people.inviteInfo(code)).resolves.toMatchObject({
        about: "Compras",
        role: "member",
      });
      await expect(mailsFor(email)).resolves.toBe(1);
      expect(queuedCodes).toStrictEqual([code]);
      const { rowCount } = await pool.query(
        "SELECT 1 FROM activity WHERE target = $1",
        [id]
      );
      expect(rowCount).toBe(1);
    },
    LATE
  );

  it.each([
    ["asks for another role", "role"],
    ["is someone else's", "maker"],
    ["gives another access", "access"],
  ] as const)(
    "keeps the first of two at once and refuses the other when it %s",
    async (_what, differs) => {
      const email = address();
      const maker = differs === "maker" ? await colleague() : FIXTURE.owner;
      const nothing = { agents: [], channels: [], sectors: [] };
      const said = await atOnce([
        async () =>
          await admin.createInvite(FIXTURE.owner, { email, role: "member" }),
        async () =>
          await admin.createInvite(maker, {
            ...(differs === "access"
              ? { access: { ...nothing, mode: "picked" } }
              : {}),
            email,
            role: differs === "role" ? "admin" : "member",
          }),
      ]);
      const made = said.flatMap((one) =>
        one.status === "fulfilled" ? [one.value] : []
      );
      const refused = said.flatMap((one): unknown[] =>
        one.status === "rejected" ? [one.reason] : []
      );
      expect(made).toHaveLength(1);
      expect(refused).toMatchObject([INVITED]);
      const open = await openFor(email);
      expect(open.map(({ id }) => id)).toStrictEqual([made[0]?.id]);
      // The link in someone's hands is the one that works, as it was asked for.
      await expect(people.inviteInfo(made[0]?.code)).resolves.toMatchObject({
        role: open[0]?.role,
      });
    },
    LATE
  );

  it(
    "tells whoever asks later, until that invite is cancelled or late",
    async () => {
      const email = address();
      const start = Date.now();
      const ask = async (now: number) =>
        await admin.createInvite(FIXTURE.owner, { email, role: "member" }, now);
      const first = await ask(start);
      await expect(ask(start + 9000)).resolves.toMatchObject({
        code: first.code,
      });
      await expect(ask(start + 11_000)).rejects.toMatchObject(INVITED);
      await expect(people.inviteOpen(first.code)).resolves.toBeTruthy();

      await admin.revokeInvite(FIXTURE.owner, first.id);
      const second = await ask(start + 1000);
      expect(second.id).not.toBe(first.id);
      await expect(openFor(email)).resolves.toHaveLength(1);

      const later = start + 8 * DAY;
      const third = await ask(later);
      expect(third.id).not.toBe(second.id);
      // The late one is still on the list, and can't come back beside it.
      await expect(
        admin.renewInvite(FIXTURE.owner, second.id, later)
      ).rejects.toMatchObject(INVITED);
      const again = await admin.renewInvite(FIXTURE.owner, third.id, later);
      await expect(openFor(email, later)).resolves.toMatchObject([
        { id: again.id },
      ]);
    },
    LATE
  );

  it(
    "gives no address to an older invite while another one is open for it",
    async () => {
      const email = address();
      const bare = await admin.createInvite(FIXTURE.owner, { role: "member" });
      await admin.createInvite(FIXTURE.owner, { email, role: "member" });
      await expect(
        admin.renewInvite(FIXTURE.owner, bare.id, Date.now(), email)
      ).rejects.toMatchObject(INVITED);
      await expect(people.inviteOpen(bare.code)).resolves.toBeTruthy();
      await expect(openFor(email)).resolves.toHaveLength(1);
    },
    LATE
  );

  it(
    "takes the place of one that lets nobody in",
    async () => {
      const email = address();
      const channel = randomUUID();
      await pool.query(
        "INSERT INTO conversations (id, kind, name, closed, pair, created_by, created_at) VALUES ($1, 'channel', $1, false, false, $2, 1)",
        [channel, FIXTURE.owner]
      );
      const access = {
        agents: [],
        channels: [channel],
        mode: "picked" as const,
        sectors: [],
      };
      const dead = await admin.createInvite(FIXTURE.owner, {
        access,
        email,
        role: "member",
      });
      await pool.query("UPDATE conversations SET closed = true WHERE id = $1", [
        channel,
      ]);
      await expect(people.inviteOpen(dead.code)).resolves.toBeFalsy();
      const made = await admin.createInvite(FIXTURE.owner, {
        email,
        role: "member",
      });
      expect(made.invitesRevoked).toStrictEqual([dead.id]);
      // Nor does it come back with the channel.
      await pool.query(
        "UPDATE conversations SET closed = false WHERE id = $1",
        [channel]
      );
      await expect(openFor(email)).resolves.toMatchObject([{ id: made.id }]);
    },
    LATE
  );

  it(
    "keeps nothing of one that failed, and makes two for nobody in particular",
    async () => {
      const email = address();
      const works = queue;
      queue = async () => {
        await Promise.resolve();
        throw new Error("the queue is down");
      };
      const ask = async () =>
        await admin.createInvite(FIXTURE.owner, { email, role: "member" });
      await expect(ask()).rejects.toThrow("the queue is down");
      queue = works;
      await expect(openFor(email)).resolves.toHaveLength(0);
      const { code } = await ask();
      await expect(people.inviteOpen(code)).resolves.toBeTruthy();

      const bare = [
        await admin.createInvite(FIXTURE.owner, { role: "member" }),
        await admin.createInvite(FIXTURE.owner, { role: "member" }),
      ];
      expect(new Set(bare.map(({ id }) => id)).size).toBe(2);
    },
    LATE
  );
});
