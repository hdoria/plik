// An agent asked for again after its answer was lost (the clientId of
// createAgent, src/core/postgres/made-once.ts), through signed-in pages: one
// agent, and nothing of what was done to it since for whoever doesn't see it.
// Real PostgreSQL in Docker: only with POSTGRES_PROOF=1.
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

import { NAME_LOCK } from "../src/core/postgres/person-names";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { AGENT_LIMITS } from "../src/shared/agents";
import { FACE } from "../src/shared/felt";
import { L } from "../src/shared/lang";
import type { Agent, Person, PersonAccess } from "../src/shared/types";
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

const someone = (id: string, name: string, role: Person["role"]): Person => ({
  about: "",
  id,
  name,
  role,
});
const owner = someone(FIXTURE.owner, "Ana", "owner");
// Manages agents, and sees only the ones picked for them.
const picked = someone("person-picked", "Enzo", "member");
const PEOPLE = new Map([owner, picked].map((p) => [p.id, p]));
const seeing = (agents: string[]): PersonAccess => ({
  agents,
  channels: [],
  mode: "picked",
  sectors: [],
});

const LIA = {
  effort: "high",
  handle: "lia",
  instructions: "Answer about leave.",
  look: { avatar: FACE, avatarFinish: "felt", color: "rose" },
  name: "Lia",
  role: "People",
  testing: true,
  wiki: "read",
} as const;

const create = async (
  page: Page,
  clientId?: string,
  asked: object = LIA
): Promise<Agent> =>
  await page.call<Agent>("createAgent", {
    ...asked,
    ...(clientId === undefined ? {} : { clientId }),
  });

const refusal = async (
  asked: Promise<unknown>
): Promise<{ code?: unknown; message: string }> => {
  try {
    await asked;
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    return {
      message: error.message,
      ...("code" in error ? { code: error.code } : {}),
    };
  }
  return { message: "ok" };
};

const GONE = {
  code: "not-found",
  message: L("core.index.thatAgentNoLongerExists"),
};
const TAKEN = {
  code: "name-taken",
  message: L("server.postgresAgents.nameTaken"),
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "an agent asked for again on PostgreSQL",
  () => {
    let root = "";
    let sql: Pool;
    let pool: Pool;
    let http: Server;
    let pages: PostgresChatPages;
    let base = "";
    let boss: Page;
    let limited: Page;

    const pageOf = async (who: Person): Promise<Page> =>
      await openPage(base, { "x-person": who.id });
    const count = async (table: "agents" | "made_receipts") => {
      const { rows } = await sql.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table}`
      );
      return rows[0]?.n;
    };
    // What the pages were told of agents.
    const told = (): number =>
      [boss, limited]
        .flatMap((page) => page.events())
        .filter(({ type }) => type === "agent").length;
    const holdRole = async (on: boolean): Promise<void> => {
      await sql.query("DELETE FROM person_roles WHERE person_id = $1", [
        picked.id,
      ]);
      if (on) {
        await sql.query(
          "INSERT INTO person_roles (person_id, role_id, granted_at) VALUES ($1, 'role-agents', 1)",
          [picked.id]
        );
      }
    };
    const pick = async (agents: string[]): Promise<void> => {
      await sql.query("UPDATE people SET access = $2 WHERE id = $1", [
        picked.id,
        seeing(agents),
      ]);
    };
    // Everything someone else may do to it, short of the archive.
    const rework = async (id: string): Promise<Agent> => {
      await boss.call("releaseAgent", { id });
      return await boss.call<Agent>("updateAgent", {
        effort: "medium",
        handle: "payroll",
        id,
        instructions: "Never say what the raise is.",
        look: { color: "teal" },
        name: "Payroll",
        role: "Raises",
        web: true,
        wiki: "none",
      });
    };

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-agent-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (alpha === undefined) {
        throw new Error("An installation is needed");
      }
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
      await sql.query(
        "INSERT INTO people (id, name, role, access, created_at) VALUES ($1, $2, $3, $4, 1)",
        [picked.id, picked.name, picked.role, seeing([])]
      );
      await sql.query(
        "INSERT INTO roles (id, name, permissions, created_at, updated_at) VALUES ('role-agents', 'Agents', '{manage_agents}', 1, 1)"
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
      await sql.query("DELETE FROM agents");
      await sql.query("DELETE FROM made_receipts");
      await holdRole(true);
      await pick([]);
      boss = await pageOf(owner);
      limited = await pageOf(picked);
    });

    afterEach(() => {
      boss.close();
      limited.close();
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

    it("is the one made the first time, as it is now, for whoever sees it, and no one is told again", async () => {
      const made = await create(boss, "one");
      expect(made).toMatchObject({ handle: "lia", testing: true });
      await expect(create(boss, "one")).resolves.toStrictEqual(made);
      const now = await rework(made.id);
      expect(now).toMatchObject({ id: made.id, name: "Payroll" });
      await pages.chat.idle();
      const before = told();
      await expect(create(boss, "one")).resolves.toStrictEqual(now);
      await pages.chat.idle();
      expect(told()).toBe(before);
      await expect(count("agents")).resolves.toBe(1);
    });

    it("is only what they asked for, to whoever doesn't see it, whatever was done to it since", async () => {
      const made = await create(limited, "one");
      expect(made).toMatchObject({
        color: "rose",
        instructions: LIA.instructions,
        name: "Lia",
        testing: true,
      });
      await rework(made.id);
      await expect(create(limited, "one")).resolves.toStrictEqual(made);
      await boss.call("archiveAgent", { archived: true, id: made.id });
      await expect(create(limited, "one")).resolves.toStrictEqual(made);
      await expect(count("agents")).resolves.toBe(1);
      expect(JSON.stringify(limited.events())).not.toContain(made.id);
    });

    it("says no more to them when they asked for little", async () => {
      const made = await create(limited, "one", { name: "Lia" });
      expect(made).not.toHaveProperty("testing");
      await rework(made.id);
      await expect(
        create(limited, "one", { name: "Lia" })
      ).resolves.toStrictEqual(made);
    });

    it("is as it is now to whoever came to see it meanwhile", async () => {
      const made = await create(limited, "one");
      const now = await rework(made.id);
      await pick([made.id]);
      await expect(create(limited, "one")).resolves.toStrictEqual(now);
    });

    it("comes back archived to whoever sees it, and isn't made again", async () => {
      const made = await create(boss, "one");
      await boss.call("archiveAgent", { archived: true, id: made.id });
      await expect(create(boss, "one")).resolves.toStrictEqual({
        ...made,
        archived: true,
      });
      // Its name is still its own, so another could not be made with it.
      await expect(refusal(create(boss, "two"))).resolves.toStrictEqual(TAKEN);
      await expect(count("agents")).resolves.toBe(1);
    });

    it("isn't made again once it was deleted, and the next one asked for is another", async () => {
      const made = [
        await create(boss, "one"),
        await create(limited, "one", { name: "Nico" }),
      ];
      for (const { id } of made) {
        // oxlint-disable-next-line no-await-in-loop -- one installation is shared: its steps go in order
        await boss.call("archiveAgent", { archived: true, id });
        // oxlint-disable-next-line no-await-in-loop -- as above
        await boss.call("deleteAgent", { id });
      }
      await expect(refusal(create(boss, "one"))).resolves.toStrictEqual(GONE);
      await expect(
        refusal(create(limited, "one", { name: "Nico" }))
      ).resolves.toStrictEqual(GONE);
      const { id } = await create(limited, "two", { name: "Nico" });
      expect(made.map((agent) => agent.id)).not.toContain(id);
    });

    it("is one when it is asked for twice at the same time", async () => {
      const again = await pageOf(picked);
      const holder = await sql.connect();
      let both: Promise<Agent[]>;
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT pg_advisory_xact_lock($1)", [NAME_LOCK]);
        both = Promise.all([create(limited, "one"), create(again, "one")]);
        await waitFor("both of them waiting", async () => {
          const { rows } = await sql.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
          );
          return rows[0]?.n === 2;
        });
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
      const [one, other] = await both;
      again.close();
      expect(one).toStrictEqual(other);
      await expect(count("agents")).resolves.toBe(1);
      await expect(count("made_receipts")).resolves.toBe(1);
    });

    it.each([
      { name: "Leo" },
      { handle: "leo" },
      { role: "Sales" },
      { effort: "low" },
      { instructions: "Answer about sales." },
      { look: { color: "teal" } },
      { testing: false },
      { wiki: "none" },
      { ai: { model: "gpt-5.4-mini", provider: "openai" } },
    ])("is refused with other content under the same id: %o", async (other) => {
      await create(limited, "one");
      await expect(
        refusal(create(limited, "one", { ...LIA, ...other }))
      ).resolves.toStrictEqual({ message: L("core.madeOnce.conflict") });
      await expect(count("agents")).resolves.toBe(1);
    });

    it("is the same with its look written in another order, and what the server drops around the words", async () => {
      const made = await create(limited, "one");
      const { avatar, avatarFinish, color } = LIA.look;
      const same = {
        ...LIA,
        instructions: ` ${LIA.instructions}\n`,
        look: { color, avatarFinish, avatar },
        name: " Lia ",
      };
      await expect(create(limited, "one", same)).resolves.toStrictEqual(made);
    });

    it("is another with another id, from another person, or with none", async () => {
      await create(limited, "one");
      await expect(refusal(create(limited, "two"))).resolves.toStrictEqual(
        TAKEN
      );
      await expect(refusal(create(boss, "one"))).resolves.toStrictEqual(TAKEN);
      await expect(refusal(create(limited))).resolves.toStrictEqual(TAKEN);
      await expect(count("made_receipts")).resolves.toBe(1);
    });

    it("says nothing of it to whoever may not manage agents any more", async () => {
      await create(limited, "one");
      await holdRole(false);
      const said = [
        await refusal(create(limited, "one")),
        await refusal(create(limited, "one", { ...LIA, role: "Sales" })),
        await refusal(create(limited, "never", { name: "Nico" })),
      ];
      const denied = {
        code: "not-allowed",
        message: L("server.postgresAgents.notAllowed"),
      };
      expect(said).toStrictEqual([denied, denied, denied]);
    });

    it("is found after it took the last place there is, and a new one is refused", async () => {
      await sql.query(
        "INSERT INTO agents (id, name, handle, created_at, updated_at) SELECT 'full-' || n, 'Full ' || n, 'full-' || n, 1, 1 FROM generate_series(1, $1::int) n",
        [AGENT_LIMITS.agents - 1]
      );
      const made = await create(limited, "one");
      await expect(create(limited, "one")).resolves.toStrictEqual(made);
      await expect(
        refusal(create(limited, "two", { name: "Nico" }))
      ).resolves.toMatchObject({ code: "limit" });
      await expect(count("agents")).resolves.toBe(AGENT_LIMITS.agents);
    });

    it("leaves no receipt when it was refused or failed: the same request makes it later", async () => {
      const { id } = await create(boss);
      await expect(refusal(create(limited, "one"))).resolves.toStrictEqual(
        TAKEN
      );
      await expect(count("made_receipts")).resolves.toBe(0);
      await sql.query("DELETE FROM agents WHERE id = $1", [id]);
      await sql.query(`
        CREATE FUNCTION fail_agent() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$;
        CREATE CONSTRAINT TRIGGER fail_agent AFTER INSERT ON agents DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW EXECUTE FUNCTION fail_agent()`);
      try {
        await expect(create(limited, "one")).rejects.toThrow(/./u);
      } finally {
        await sql.query(
          "DROP TRIGGER fail_agent ON agents; DROP FUNCTION fail_agent()"
        );
      }
      await expect(count("made_receipts")).resolves.toBe(0);
      await expect(create(limited, "one")).resolves.toMatchObject({
        name: "Lia",
      });
      await expect(count("agents")).resolves.toBe(1);
    });

    it("needs no id for the first agent of all, which is found with one or without", async () => {
      const first = { first: true, name: "Lia" };
      const made = await create(boss, undefined, first);
      await expect(create(boss, undefined, first)).resolves.toStrictEqual(made);
      await expect(create(boss, "one", first)).resolves.toStrictEqual(made);
      // What the owner wrote since is no matter of it.
      await expect(
        create(boss, "one", { ...first, name: "Leo" })
      ).resolves.toStrictEqual(made);
      await expect(count("agents")).resolves.toBe(1);
      await expect(count("made_receipts")).resolves.toBe(0);
    });

    it("takes only an id that can be one", async () => {
      const message = L("shared.rpcShapes.invalidRequestField", {
        field: "clientId",
      });
      await expect(refusal(create(boss, ""))).resolves.toStrictEqual({
        message,
      });
      await expect(refusal(create(boss, "with space"))).resolves.toStrictEqual({
        message,
      });
      const long = await refusal(create(boss, "x".repeat(101)));
      expect(long.message).toContain("clientId");
      await expect(count("agents")).resolves.toBe(0);
    });
  }
);
