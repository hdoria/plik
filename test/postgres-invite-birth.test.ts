// One person's invite after the installation starts or stops sending email
// (docs/adr/0013), against a real PostgreSQL: it goes on as it was made, and
// another link is made as the server is now. The pages, the list and the desktop
// app are test/postgres-invite-code-web.test.ts. They start PostgreSQL in Docker,
// so they run only with POSTGRES_PROOF=1.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PostgresAdministration } from "../src/core/postgres/administration";
import { settleOlderInvites } from "../src/core/postgres/invite-birth";
import { openInviteById } from "../src/core/postgres/invite-rows";
import { PostgresPeople } from "../src/core/postgres/people";
import { PostgresSharedInvites } from "../src/core/postgres/shared-invites";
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
const LATE = 60_000;
const NEEDS_ANOTHER =
  "This invite can’t be accepted right now. It asks for a code by email, and this server isn’t sending email. Ask whoever invited you for another invite.";
const OVER =
  "That invite is no longer valid. Ask whoever invited you for a new one.";

let pool: Pool;
let root = "";
let count = 0;
// The same installation, with email on and with it off.
let sending: { admin: PostgresAdministration; people: PostgresPeople };
let quiet: typeof sending;

const address = (): string => `pessoa-${randomUUID().slice(0, 8)}@example.com`;
const someName = (): string => {
  count += 1;
  return `Pessoa Ficticia ${count}`;
};
const invited = async ({ admin }: typeof sending, email = address()) => {
  const made = await admin.createInvite(FIXTURE.owner, {
    email,
    role: "member",
  });
  return { ...made, email };
};
type Made = Awaited<ReturnType<typeof invited>>;

const joins = async (
  { people }: typeof sending,
  { code }: Pick<Made, "code">
): Promise<string> => {
  const said = await people.join(code, someName(), Date.now(), { lang: "en" });
  return "error" in said ? said.error : "in";
};
// By an address they proved, by the company's account or by a code.
const comesProved = async (
  { people }: typeof sending,
  { email, id }: Made
): Promise<string> => {
  const said = await people.accept(
    async (c) => {
      const invite = await openInviteById(c, id, Date.now());
      return invite === undefined ? null : { email, invite };
    },
    someName(),
    Date.now(),
    { label: "x", lang: "en" }
  );
  return "error" in said ? said.error : "in";
};
const listed = async ({ admin }: typeof sending, id: string, now?: number) => {
  const all = await admin.invites(FIXTURE.owner, now);
  return all.find((one) => one.id === id);
};
const people = async (): Promise<number | undefined> => {
  const { rows } = await pool.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM people"
  );
  return rows[0]?.n;
};
// As the ones made before the server kept how they were born.
const older = async ({ id }: Made): Promise<void> => {
  await pool.query("UPDATE invites SET needs_code = NULL WHERE hash = $1", [
    id,
  ]);
};

describe.skipIf(!PROOF)("an invite and the server's email", () => {
  beforeAll(async () => {
    root = path.join(mkdtempSync(path.join(tmpdir(), "pg-inv-born-")), "proof");
    mkdirSync(root);
    await prepareProof(root);
    const [alpha] = loadProof(root);
    if (!alpha) {
      throw new Error("no installation to test on");
    }
    pool = await startInstallation(alpha);
    sending = {
      admin: new PostgresAdministration(pool, undefined, { needsEmail: true }),
      people: new PostgresPeople(pool, { emailCodes: true }),
    };
    quiet = {
      admin: new PostgresAdministration(pool),
      people: new PostgresPeople(pool),
    };
  }, 300_000);

  afterAll(async () => {
    await pool?.end();
    if (existsSync(path.join(root, "proof.json"))) {
      await cleanProof(root);
    }
    discardRevocations(defaultRevocations(root));
  }, 120_000);

  // First: the cases after it leave traces of email in the database.
  it(
    "goes on with the link alone where email was never sent, also from before",
    async () => {
      const [now, before] = [await invited(quiet), await invited(quiet)];
      await older(before);
      await settleOlderInvites(pool, false);
      for (const made of [now, before]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
        const info = await quiet.people.inviteInfo(made.code);
        expect(info).toMatchObject({ role: "member" });
        expect(info).not.toHaveProperty("codeTo");
        expect(info).not.toHaveProperty("noCode");
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
        const row = await listed(quiet, made.id);
        expect(row).toMatchObject({ email: made.email });
        expect(row).not.toHaveProperty("needsAnother");
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
        await expect(joins(quiet, made)).resolves.toBe("in");
      }
    },
    LATE
  );

  it(
    "made asking for the code, lets nobody in without it once no email is sent",
    async () => {
      const made = await invited(sending);
      const before = await people();
      await expect(joins(quiet, made)).resolves.toBe(NEEDS_ANOTHER);
      await expect(people()).resolves.toBe(before);
      await expect(quiet.people.inviteInfo(made.code)).resolves.toMatchObject({
        codeTo: "p•••@example.com",
        noCode: true,
      });
      // The same invite works again with email, for whoever proves the address.
      await expect(
        sending.people.inviteInfo(made.code)
      ).resolves.not.toHaveProperty("noCode");
      await expect(joins(sending, made)).resolves.toMatch(/confirms your/u);
      await expect(comesProved(sending, made)).resolves.toBe("in");
    },
    LATE
  );

  it(
    "still lets in whoever proved the address some other way",
    async () => {
      const made = await invited(sending);
      await expect(comesProved(quiet, made)).resolves.toBe("in");
    },
    LATE
  );

  it(
    "gets another link as the server is now, and the first one stops",
    async () => {
      const first = await invited(sending);
      const again = await quiet.admin.renewInvite(FIXTURE.owner, first.id);
      await expect(joins(quiet, first)).resolves.toBe(OVER);
      await expect(listed(quiet, again.id)).resolves.not.toHaveProperty(
        "needsAnother"
      );
      await expect(joins(quiet, again)).resolves.toBe("in");
      // And one made anew for the same address, once the first is cancelled.
      const second = await invited(sending);
      await quiet.admin.revokeInvite(FIXTURE.owner, second.id);
      const anew = await invited(quiet, second.email);
      await expect(joins(quiet, second)).resolves.toBe(OVER);
      await expect(joins(quiet, anew)).resolves.toBe("in");
      // The other way round, it asks again.
      const plain = await invited(quiet);
      const asks = await sending.admin.renewInvite(FIXTURE.owner, plain.id);
      await expect(joins(quiet, asks)).resolves.toBe(NEEDS_ANOTHER);
    },
    LATE
  );

  it(
    "from before, asks where the server sends email or ever did",
    async () => {
      const now = await invited(sending);
      await older(now);
      await settleOlderInvites(pool, true);
      await expect(joins(quiet, now)).resolves.toBe(NEEDS_ANOTHER);
      // Stopped before the update: an invite it emailed tells.
      const late = await invited(sending);
      await pool.query("UPDATE invites SET emailed = true WHERE hash = $1", [
        late.id,
      ]);
      await older(late);
      await settleOlderInvites(pool, false);
      await expect(joins(quiet, late)).resolves.toBe(NEEDS_ANOTHER);
      // What was said once stays, however many times the server starts.
      const plain = await invited(quiet);
      await settleOlderInvites(pool, true);
      await expect(joins(quiet, plain)).resolves.toBe("in");
      // One nobody said it of asks: in doubt, it refuses.
      const unsaid = await invited(quiet);
      await older(unsaid);
      await expect(joins(quiet, unsaid)).resolves.toBe(NEEDS_ANOTHER);
    },
    LATE
  );

  it(
    "says it needs another link only to whoever reads the list",
    async () => {
      const made = await invited(sending);
      await expect(listed(quiet, made.id)).resolves.toMatchObject({
        needsAnother: true,
      });
      await expect(listed(sending, made.id)).resolves.not.toHaveProperty(
        "needsAnother"
      );
      // One past its week says that instead.
      const late = await listed(quiet, made.id, made.expiresAt + 1);
      expect(late).toMatchObject({ expired: true });
      expect(late).not.toHaveProperty("needsAnother");
      await expect(quiet.admin.invites(FIXTURE.member)).rejects.toMatchObject({
        code: "not-allowed",
      });
    },
    LATE
  );

  it.each(["cancelled", "expired"])(
    "%s, says no more than a link that never was",
    async (how) => {
      const made = await invited(sending);
      await (how === "cancelled"
        ? quiet.admin.revokeInvite(FIXTURE.owner, made.id)
        : pool.query("UPDATE invites SET expires_at = 1 WHERE hash = $1", [
            made.id,
          ]));
      const never = { code: "never-was" };
      await expect(quiet.people.inviteInfo(made.code)).resolves.toStrictEqual(
        await quiet.people.inviteInfo(never.code)
      );
      await expect(joins(quiet, made)).resolves.toBe(OVER);
      await expect(joins(quiet, never)).resolves.toBe(OVER);
    },
    LATE
  );

  it(
    "the link for several people waits for email too, and none is made without",
    async () => {
      const links = new PostgresSharedInvites(pool, { available: true });
      const { code } = await links.create(FIXTURE.owner, {});
      await expect(quiet.people.sharedInviteInfo(code)).resolves.toMatchObject({
        noCode: true,
        role: "member",
      });
      await expect(
        sending.people.sharedInviteInfo(code)
      ).resolves.not.toHaveProperty("noCode");
      await expect(joins(quiet, { code })).resolves.toBe(OVER);
      const none = new PostgresSharedInvites(pool, { available: false });
      await expect(none.create(FIXTURE.owner, {})).rejects.toMatchObject({
        code: "needs-email",
      });
      await pool.query(
        "UPDATE shared_invites SET created_at = 0, expires_at = 1"
      );
      await expect(quiet.people.sharedInviteInfo(code)).resolves.toStrictEqual(
        {}
      );
    },
    LATE
  );
});
