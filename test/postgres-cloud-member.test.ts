// Real installations and the application database role. The directory sends
// only a keyed lookup, and never receives the installation's device key.
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { hashSecret } from "../src/core/people-rules";
import { PostgresAdministration } from "../src/core/postgres/administration";
import { CloudMembers } from "../src/core/postgres/cloud-member";
import { PostgresPeople } from "../src/core/postgres/people";
import { setEmail } from "../src/core/postgres/person-emails";
import { reopenAllRestored } from "../src/core/postgres/person-suspension";
import { transaction } from "../src/core/postgres/transaction";
import { cloudDirectory } from "../src/server/cloud-directory";
import { makeCloudMember } from "../src/server/cloud-member";
import { heldKey } from "../src/server/key-cookie";
import { waitFor } from "./helpers/postgres-page";
import {
  cleanProof,
  connection,
  defaultRevocations,
  discardRevocations,
  FIXTURE,
  loadProof,
  prepareProof,
  startInstallation,
} from "./helpers/postgres-proof";

const token = () => randomBytes(32).toString("base64url");
const secret = token();
const find = (email: string) =>
  createHmac("sha256", secret).update(`member:${email}`).digest("base64url");
const label = "Laptop · macos";
let root = "";
let pool: Pool;
let admin: PostgresAdministration;
let members: CloudMembers;

const confirm = async (id: string, email: string, at: number) =>
  await transaction(pool, async (c) => await setEmail(c, id, email, at));

async function resident(role: "member" | "admin" = "member") {
  const id = randomUUID();
  const email = `${id}@example.org`;
  await pool.query(
    "INSERT INTO people (id, name, role, created_at) VALUES ($1, $1, $2, $3)",
    [id, role, Date.now()]
  );
  await confirm(id, email, 101);
  return { email, id, lookup: find(email) };
}

async function issued() {
  const person = await resident();
  const { lookup } = person;
  const { stamp } = (await members.member(lookup))!;
  const { ticket } = (await members.issue(lookup, stamp))!;
  return { ...person, stamp, ticket };
}

const keysOf = async (id: string) => {
  const { rows } = await pool.query<{ hash: string; label: string }>(
    "SELECT hash, label FROM person_keys WHERE person_id = $1",
    [id]
  );
  return rows;
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "Cloud membership at one installation",
  () => {
    beforeAll(async () => {
      root = mkdtempSync(path.join(tmpdir(), "pg-cloud-member-"));
      await prepareProof(root);
      pool = await startInstallation(loadProof(root)[0]!);
      admin = new PostgresAdministration(pool);
      members = new CloudMembers(pool, secret);
    }, 300_000);

    afterAll(async () => {
      await pool?.end();
      if (root && existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    it("recognizes confirmed, active members by the installation's own lookup alone", async () => {
      const address = "owner@example.org";
      await expect(members.member(find(address))).resolves.toBeNull();
      await confirm(FIXTURE.owner, address, 101);
      const owner = await members.member(find(address));
      expect(owner?.stamp).toMatch(/^[\w-]{43}$/u);
      expect(owner).toStrictEqual({ role: "owner", stamp: owner?.stamp });
      const { lookup } = await resident("admin");
      const found = await members.member(lookup);
      expect(found?.stamp).toMatch(/^[\w-]{43}$/u);
      expect(found).toStrictEqual({ role: "admin", stamp: found?.stamp });
      await expect(
        new CloudMembers(pool, token()).member(lookup)
      ).resolves.toBeNull();
      await expect(members.issue(lookup, token())).resolves.toBeUndefined();
      await expect(
        members.issue(find(address), found!.stamp)
      ).resolves.toBeUndefined();
    });

    it("exchanges the real directory's ticket on the installation, once across browser and app", async () => {
      const { email, id } = await resident();
      const directory = cloudDirectory();
      const cloud = "https://cloud.example.org";
      await using server = createServer();
      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
      });
      const at = server.address();
      if (at === null || typeof at === "string") {
        throw new Error("Missing installation port");
      }
      const origin = `http://127.0.0.1:${at.port}`;
      const space = { id: "office", name: "Office", origin, secret };
      const door = makeCloudMember(pool, { cloud, origin, secret });
      server.on("request", (req, res) => {
        void door.handle(req, res, req.url ?? "");
      });
      const found = await directory.lookup(space, email);
      const ticket = await directory.issue(space, email, found!.stamp);
      const answer = await fetch(`${origin}/cloud/enter`, {
        body: new URLSearchParams({ ticket: ticket! }),
        headers: { origin: cloud },
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
      });
      expect(answer.status).toBe(303);
      const cookie = answer.headers.get("set-cookie") ?? "";
      const key = heldKey({ headers: { cookie } }, "/");
      await expect(
        new PostgresPeople(pool).authenticate(key)
      ).resolves.toMatchObject({ id });
      const resume = hashSecret(`resume:${found!.stamp}`);
      await expect(members.resume(key!, resume)).resolves.toBeTruthy();
      await expect(members.resume(key!, token())).resolves.toBeFalsy();
      await expect(members.resume(token(), resume)).resolves.toBeFalsy();
      const replay = await fetch(`${origin}/cloud/enter`, {
        body: JSON.stringify({ name: "Laptop", platform: "macos", ticket }),
        headers: { "content-type": "application/json" },
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
      });
      expect(replay.status).toBe(410);
      await admin.suspendPerson(FIXTURE.owner, id);
      await expect(members.resume(key!, resume)).resolves.toBeFalsy();
      await expect(
        directory.issue(space, email, found!.stamp)
      ).resolves.toBeUndefined();
      await expect(directory.lookup(space, email)).resolves.toBeUndefined();
    });

    it("consumes the ticket once before concurrent checks and stores only a usable device key hash", async () => {
      const { id, lookup, ticket } = await issued();
      expect(ticket).toMatch(/^[\w-]{43}$/u);
      await expect(members.member(lookup)).resolves.toMatchObject({
        role: "member",
      });
      await expect(
        new CloudMembers(pool, secret).enter(ticket, label)
      ).resolves.toBeUndefined();
      const [first, second] = await Promise.all([
        members.enter(ticket, label),
        members.enter(ticket, label),
      ]);
      expect(second).toBeUndefined();
      expect(first?.key).toMatch(/^p_[\w-]{43}$/u);
      const { key } = first!;
      await expect(
        new PostgresPeople(pool).authenticate(key)
      ).resolves.toMatchObject({ id });
      await expect(keysOf(id)).resolves.toStrictEqual([
        { hash: hashSecret(key), label },
      ]);
      await expect(members.enter(ticket, label)).resolves.toBeUndefined();
    });

    it("expires a ticket after one minute of monotonic time", async () => {
      const time = vi.spyOn(performance, "now").mockReturnValue(10);
      try {
        const { id, ticket } = await issued();
        time.mockReturnValue(60_010);
        await expect(members.enter(ticket, label)).resolves.toBeUndefined();
        await expect(keysOf(id)).resolves.toStrictEqual([]);
      } finally {
        time.mockRestore();
      }
    });

    it("limits outstanding tickets and frees a place as soon as one is used", async () => {
      const { lookup } = await resident();
      // The last of 512 at once waits for its connection longer than the installation's own pool lets it.
      const patient = new Pool({
        ...connection(loadProof(root)[0]!, "app"),
        connectionTimeoutMillis: 60_000,
      });
      try {
        const local = new CloudMembers(patient, secret);
        const { stamp } = (await local.member(lookup))!;
        const reserve = async () => await local.issue(lookup, stamp);
        const all = await Promise.all(Array.from({ length: 512 }, reserve));
        await expect(reserve()).rejects.toThrow(
          "Too many pending Cloud tickets"
        );
        await expect(local.enter(all[0]!.ticket, label)).resolves.toBeDefined();
        await expect(reserve()).resolves.toBeDefined();
      } finally {
        await patient.end();
      }
    }, 60_000);

    it("refuses both stages while suspended and after reactivation, then accepts a fresh choice", async () => {
      const { id, lookup, stamp, ticket } = await issued();
      const another = await members.issue(lookup, stamp);
      await admin.suspendPerson(FIXTURE.owner, id);
      await expect(members.member(lookup)).resolves.toBeNull();
      await expect(members.issue(lookup, stamp)).resolves.toBeUndefined();
      await expect(members.enter(ticket, label)).resolves.toBeUndefined();
      await admin.reactivatePerson(FIXTURE.owner, id);
      await expect(members.issue(lookup, stamp)).resolves.toBeUndefined();
      await expect(
        members.enter(another!.ticket, label)
      ).resolves.toBeUndefined();
      await expect(keysOf(id)).resolves.toStrictEqual([]);
      const fresh = await members.member(lookup);
      expect(fresh?.stamp).not.toBe(stamp);
      await expect(members.issue(lookup, fresh!.stamp)).resolves.toBeDefined();
    });

    it("never transfers a stamp to a new owner of the same address, even with the same confirmation date", async () => {
      const { email, id, lookup, stamp, ticket } = await issued();
      await admin.removePerson(FIXTURE.owner, id);
      await expect(members.member(lookup)).resolves.toBeNull();
      const other = await resident();
      await confirm(other.id, email, 101);
      await expect(members.issue(lookup, stamp)).resolves.toBeUndefined();
      await expect(members.enter(ticket, label)).resolves.toBeUndefined();
      await expect(keysOf(other.id)).resolves.toStrictEqual([]);
    });

    it("invalidates a changed address and a change back to the same address", async () => {
      const { email, id, lookup, stamp, ticket } = await issued();
      const another = await members.issue(lookup, stamp);
      await confirm(id, "another@example.org", 101);
      await expect(members.enter(ticket, label)).resolves.toBeUndefined();
      await confirm(id, email, 102);
      await expect(members.issue(lookup, stamp)).resolves.toBeUndefined();
      await expect(
        members.enter(another!.ticket, label)
      ).resolves.toBeUndefined();
      await expect(keysOf(id)).resolves.toStrictEqual([]);
    });

    it("waits for an email change in progress and refuses to write a key for the old address", async () => {
      const { id, ticket } = await issued();
      const { entering } = await transaction(pool, async (c) => {
        await setEmail(c, id, "changed@example.org", 102);
        const { rows } = await c.query<{ pid: number }>(
          "SELECT pg_backend_pid() AS pid"
        );
        const pending = members.enter(ticket, label);
        await waitFor(
          "the last check to wait for the address",
          async () => {
            // Observe from another connection for a fresh activity snapshot.
            const { rowCount } = await pool.query(
              "SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))",
              [rows[0]!.pid]
            );
            return rowCount === 1;
          },
          3000
        );
        return { entering: pending };
      });
      await expect(entering).resolves.toBeUndefined();
      await expect(keysOf(id)).resolves.toStrictEqual([]);
    });

    it("requires a fresh choice after the role shown to the person changes", async () => {
      const { id, lookup, stamp, ticket } = await issued();
      await pool.query("UPDATE people SET role = 'admin' WHERE id = $1", [id]);
      await expect(members.issue(lookup, stamp)).resolves.toBeUndefined();
      await expect(members.enter(ticket, label)).resolves.toBeUndefined();
      await expect(members.member(lookup)).resolves.toMatchObject({
        role: "admin",
      });
      await expect(keysOf(id)).resolves.toStrictEqual([]);
    });

    it("refuses a stamp and a ticket predating a restored installation", async () => {
      const { id, lookup, stamp, ticket } = await issued();
      await transaction(pool, async (c) => {
        await reopenAllRestored(c, Date.now());
      });
      await expect(members.issue(lookup, stamp)).resolves.toBeUndefined();
      await expect(members.enter(ticket, label)).resolves.toBeUndefined();
      await expect(keysOf(id)).resolves.toStrictEqual([]);
    });

    it("rolls back a failed key write without giving the ticket another try", async () => {
      const { id, ticket } = await issued();
      // PostgreSQL text cannot store a zero byte. HTTP cleans labels before admission.
      await expect(members.enter(ticket, "\0")).rejects.toMatchObject({
        code: "22021",
      });
      await expect(members.enter(ticket, label)).resolves.toBeUndefined();
      await expect(keysOf(id)).resolves.toStrictEqual([]);
    });
  }
);
