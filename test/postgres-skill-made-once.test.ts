// A new skill asked for again after its answer was lost (saveSkill's clientId,
// src/core/postgres/made-once.ts), through signed-in pages: one skill, whatever
// was done to it meanwhile, and nothing for whoever may no longer make one. Real
// PostgreSQL in Docker: only with POSTGRES_PROOF=1.
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { beginFormSave } from "../src/core/postgres/form-save-window";
import { RECEIPT_RETENTION_MS } from "../src/core/postgres/message-receipts";
import { SKILLS_LOCK } from "../src/core/postgres/skills";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { L } from "../src/shared/lang";
import type { Person, Skill, SkillVersion } from "../src/shared/types";
import { openPage, waitFor } from "./helpers/postgres-page";
import type { Page } from "./helpers/postgres-page";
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

const owner: Person = {
  about: "",
  id: FIXTURE.owner,
  name: "Ana",
  role: "owner",
};
const admin: Person = {
  about: "",
  id: "person-admin",
  name: "Duda",
  role: "admin",
};
const PEOPLE = new Map([owner, admin].map((person) => [person.id, person]));

const recipe = {
  agents: [] as string[],
  body: "1. Read the numbers.",
  description: "When asked for the week.",
  name: "weekly",
};

const refusal = async (asked: Promise<unknown>): Promise<string> => {
  try {
    await asked;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "ok";
};

const create = async (
  page: Page,
  clientId?: string,
  skill: object = recipe
): Promise<Skill> =>
  await page.call<Skill>("saveSkill", {
    skill,
    ...(clientId === undefined ? {} : { clientId }),
  });

const madeBy = async (page: Page, clientId: string): Promise<string | null> =>
  await page.call<string | null>("skillMade", { clientId });

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a skill asked for again on PostgreSQL",
  () => {
    let root = "";
    let sql: Pool;
    let pool: Pool;
    let http: Server;
    let pages: PostgresChatPages;
    let base = "";
    let mine: Page;
    let theirs: Page;

    const pageOf = async (who: Person): Promise<Page> =>
      await openPage(base, { "x-person": who.id });
    const listed = async (): Promise<Skill[]> =>
      await mine.call<Skill[]>("listSkills");
    // How many times the other page was told that the library changed.
    const told = (): number =>
      theirs.events().filter(({ type }) => type === "skills_changed").length;
    // A change of the other person's, which that page hears of after all that
    // came before it.
    const archived = async (skill: Skill): Promise<void> => {
      await theirs.call("archiveSkill", {
        archived: true,
        expectedAt: skill.updatedAt,
        id: skill.id,
      });
    };

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-once-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (alpha === undefined) {
        throw new Error("An installation is needed");
      }
      sql = new Pool({
        ...connection(alpha, "admin"),
        connectionTimeoutMillis: 5000,
        statement_timeout: 10_000,
      });
      sql.on("error", () => {});
      await sql.query(
        "INSERT INTO people (id, name, role, created_at) VALUES ($1, $2, 'admin', 1)",
        [admin.id, admin.name]
      );
      await sql.query(
        "INSERT INTO agents (id, name, handle, created_at, updated_at) VALUES ('desk', 'Desk', 'desk', 1, 1)"
      );
      pool = await startInstallation(alpha);
      pages = new PostgresChatPages(pool, revocationsOf(alpha), {
        installation: { name: "Pomar" },
        log: () => {},
      });
      await pages.start();
      http = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        // The server's sign-in, in short: whom the header names.
        const who = PEOPLE.get(String(req.headers["x-person"]));
        if (who === undefined || !pages.handles(url.pathname)) {
          res.writeHead(401).end();
          return;
        }
        pages.handle(req, res, url, who);
      });
      http.listen(0, "127.0.0.1");
      await once(http, "listening");
      // oxlint-disable-next-line no-unsafe-type-assertion -- it listens on a port, never on a pipe
      const { port } = http.address() as AddressInfo;
      base = `http://127.0.0.1:${port}`;
    }, 300_000);

    beforeEach(async () => {
      await sql.query("DELETE FROM skills");
      await sql.query("DELETE FROM made_receipts");
      await sql.query("UPDATE agents SET archived_at = NULL");
      await sql.query("UPDATE people SET role = 'admin' WHERE id = $1", [
        admin.id,
      ]);
      mine = await pageOf(owner);
      theirs = await pageOf(admin);
    });

    afterEach(() => {
      mine.close();
      theirs.close();
    });

    afterAll(async () => {
      await pages?.stop();
      http?.closeAllConnections();
      http?.close();
      await pool?.end();
      await sql?.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    it("uses the server deadline for skill creations and rolls back expired reservations", async () => {
      const expired = beginFormSave(Date.now() - RECEIPT_RETENTION_MS);
      await expect(create(mine, expired)).rejects.toMatchObject({
        code: "form-expired",
      });
      const reservations = await sql.query(
        "SELECT 1 FROM made_receipts WHERE client_id = $1",
        [expired]
      );
      expect(reservations.rows).toHaveLength(0);
      await expect(madeBy(mine, expired)).resolves.toBeNull();
      await expect(listed()).resolves.toStrictEqual([]);
      const id = await mine.call<string>("beginFormSave");
      const made = await create(mine, id);
      await expect(create(mine, id)).resolves.toStrictEqual(made);
      await expect(madeBy(mine, id)).resolves.toBe(made.id);
      await expect(listed()).resolves.toStrictEqual([made]);
    });

    it("can still locate the original after the retry deadline until cleanup runs", async () => {
      const id = await mine.call<string>("beginFormSave");
      const made = await create(mine, id);
      const issued = Date.now() - RECEIPT_RETENTION_MS;
      const expired = beginFormSave(issued);
      await sql.query(
        "UPDATE made_receipts SET client_id = $1, at = $2 WHERE client_id = $3",
        [expired, issued, id]
      );
      await expect(create(mine, expired)).rejects.toMatchObject({
        code: "form-expired",
      });
      await expect(madeBy(mine, expired)).resolves.toBe(made.id);
      await expect(listed()).resolves.toStrictEqual([made]);
    });

    it("is the one someone else renamed and edited meanwhile, as it is now", async () => {
      const made = await create(mine, "one");
      expect(made).toMatchObject({ ...recipe, state: "active" });
      const edited = await theirs.call<Skill>("saveSkill", {
        expectedAt: made.updatedAt,
        skill: {
          agents: ["desk"],
          body: "1. Ask first.",
          description: made.description,
          id: made.id,
          name: "monthly",
        },
      });
      await expect(create(mine, "one")).resolves.toStrictEqual(edited);
      await expect(listed()).resolves.toStrictEqual([edited]);
      const versions = await mine.call<SkillVersion[]>("skillVersions", {
        skillId: made.id,
      });
      expect(versions).toHaveLength(1);
    });

    it("is the one someone else archived meanwhile, as its agent, and stays archived", async () => {
      const skill = { ...recipe, agents: ["desk"] };
      const made = await create(mine, "one", skill);
      await archived(made);
      await sql.query("UPDATE agents SET archived_at = 2 WHERE id = 'desk'");
      const again = await create(mine, "one", skill);
      expect(again).toMatchObject({ id: made.id, state: "archived" });
      await expect(listed()).resolves.toStrictEqual([again]);
    });

    it("tells no one again", async () => {
      const made = await create(mine, "one");
      await create(mine, "one");
      await create(mine, "one");
      await archived(made);
      await waitFor("the archiving", () => told() >= 2);
      expect(told()).toBe(2);
    });

    it("is one when both come at the same time", async () => {
      const holder = await sql.connect();
      let both: Promise<Skill[]>;
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT pg_advisory_xact_lock($1)", [SKILLS_LOCK]);
        both = Promise.all([create(mine, "one"), create(mine, "one")]);
        await waitFor("both waiting", async () => {
          const { rows } = await sql.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
          );
          return rows[0]?.n === 2;
        });
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
      const [first, second] = await both;
      expect(second).toStrictEqual(first);
      await expect(listed()).resolves.toStrictEqual([first]);
    });

    it("is another request with another id, from another person, or with none", async () => {
      const made = await create(mine, "one");
      await archived(made);
      const second = await create(mine, "two");
      await archived(second);
      const other = await create(theirs, "one");
      await archived(other);
      const plain = await create(mine);
      expect(new Set([made.id, second.id, other.id, plain.id])).toHaveProperty(
        "size",
        4
      );
      // Without an id nothing is known again, and the name is what refuses it.
      await expect(refusal(create(mine))).resolves.toBe(
        L("core.skills.theresAlreadyASkillCalled", { name: "weekly" })
      );
    });

    it("is refused with other words under the same id", async () => {
      const made = await create(mine, "one");
      await archived(made);
      for (const change of [
        { body: "Other" },
        { description: "Other" },
        { name: "other" },
        { agents: ["desk"] },
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one library is shared: its steps go in order
        const said = await refusal(
          create(mine, "one", { ...recipe, ...change })
        );
        expect(said).toBe(L("core.madeOnce.conflict"));
      }
      await expect(listed()).resolves.toHaveLength(1);
    });

    it("isn't made again once someone deleted it, and says so", async () => {
      const made = await create(mine, "one");
      await theirs.call("removeSkill", {
        expectedAt: made.updatedAt,
        id: made.id,
      });
      const again = create(mine, "one");
      await expect(again).rejects.toThrow(
        L("core.index.thatSkillNoLongerExists")
      );
      await expect(listed()).resolves.toStrictEqual([]);
      await expect(create(mine, "two")).resolves.toMatchObject(recipe);
    });

    it("is told by its id to whoever asked for it, and asking makes none", async () => {
      await expect(madeBy(mine, "one")).resolves.toBeNull();
      const made = await create(mine, "one");
      const other = await create(theirs, "two", { ...recipe, name: "monthly" });
      await expect(madeBy(mine, "one")).resolves.toBe(made.id);
      await expect(madeBy(theirs, "two")).resolves.toBe(other.id);
      await expect(madeBy(theirs, "one")).resolves.toBeNull();
      await expect(madeBy(mine, "two")).resolves.toBeNull();
      // The same id names another request in another method.
      await sql.query(
        "UPDATE made_receipts SET method = 'importSkills' WHERE client_id = 'two'"
      );
      await expect(madeBy(theirs, "two")).resolves.toBeNull();
      await expect(refusal(madeBy(mine, "with space"))).resolves.toBe(
        L("shared.rpcShapes.invalidRequestField", { field: "clientId" })
      );
      await expect(listed()).resolves.toHaveLength(2);
      await theirs.call("removeSkill", {
        expectedAt: made.updatedAt,
        id: made.id,
      });
      await expect(madeBy(mine, "one")).resolves.toBeNull();
      await expect(listed()).resolves.toHaveLength(1);
    });

    it("says nothing to someone who is no longer an administrator", async () => {
      await create(theirs, "one");
      await sql.query("UPDATE people SET role = 'member' WHERE id = $1", [
        admin.id,
      ]);
      for (const asked of [create(theirs, "one"), madeBy(theirs, "one")]) {
        // oxlint-disable-next-line no-await-in-loop -- one answer after the other
        await expect(refusal(asked)).resolves.toBe(
          L("core.postgresTasks.notAllowed")
        );
      }
    });

    it("takes an id only for a new skill, and only one that can be an id", async () => {
      const made = await create(mine, "one");
      const wrong = L("shared.rpcShapes.invalidRequestField", {
        field: "clientId",
      });
      const edit = mine.call("saveSkill", {
        clientId: "two",
        expectedAt: made.updatedAt,
        skill: { ...recipe, body: "Other", id: made.id },
      });
      await expect(refusal(edit)).resolves.toBe(wrong);
      for (const clientId of ["", "with space"]) {
        // oxlint-disable-next-line no-await-in-loop -- one library is shared: its steps go in order
        const said = await refusal(create(mine, clientId));
        expect(said).toBe(wrong);
      }
      await expect(refusal(create(mine, "x".repeat(101)))).resolves.not.toBe(
        "ok"
      );
      await expect(listed()).resolves.toStrictEqual([made]);
    });

    it("keeps nothing of a request that was refused or failed: the next one makes it", async () => {
      await expect(
        refusal(create(mine, "one", { ...recipe, agents: ["nobody"] }))
      ).resolves.toBe(L("core.postgresTasks.invalid"));
      await sql.query(`
        CREATE FUNCTION fail_skill() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$;
        CREATE CONSTRAINT TRIGGER fail_skill AFTER INSERT ON skills DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW EXECUTE FUNCTION fail_skill()`);
      try {
        const said = await refusal(create(mine, "one"));
        expect(said).not.toBe("ok");
        expect(said).not.toContain("test failure");
      } finally {
        await sql.query(
          "DROP TRIGGER fail_skill ON skills; DROP FUNCTION fail_skill()"
        );
      }
      await expect(listed()).resolves.toStrictEqual([]);
      const made = await create(mine, "one");
      await expect(listed()).resolves.toStrictEqual([made]);
    });
  }
);
