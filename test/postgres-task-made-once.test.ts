// A new to-do asked for again after its answer was lost (saveTask's clientId,
// src/core/postgres/made-once.ts), through signed-in pages: one to-do, whatever
// was done to it meanwhile, and nothing for whoever is no longer here. Real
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

import { PostgresTasks, TASKS_LOCK } from "../src/core/postgres/tasks";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { serveTasks } from "../src/server/postgres-tasks";
import { L } from "../src/shared/lang";
import type { Person, Task } from "../src/shared/types";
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
const member: Person = {
  about: "",
  id: "person-bia",
  name: "Bia",
  role: "member",
};
const PEOPLE = new Map([owner, member].map((person) => [person.id, person]));
const CHANNEL = "tasks-channel";

const wanted = { agentId: "desk", notes: "Ask for the price.", title: "Quote" };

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
  task: object = wanted
): Promise<Task> =>
  await page.call<Task>("saveTask", {
    task,
    ...(clientId === undefined ? {} : { clientId }),
  });

const listed = async (page: Page): Promise<Task[]> =>
  await page.call<Task[]>("tasks");

const told = (page: Page): number =>
  page.events().filter(({ type }) => type === "tasks").length;

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a to-do asked for again on PostgreSQL",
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
    // Asked for while the person's turn is taken, and answered once all wait.
    const together = async (
      ask: () => Promise<Task>[],
      count: number
    ): Promise<Task[]> => {
      const holder = await sql.connect();
      let all: Promise<Task[]>;
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT pg_advisory_xact_lock($1, hashtext($2))", [
          TASKS_LOCK,
          owner.id,
        ]);
        all = Promise.all(ask());
        await waitFor("all of them waiting", async () => {
          const { rows } = await sql.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
          );
          return rows[0]?.n === count;
        });
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
      return await all;
    };

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-once-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (alpha === undefined) {
        throw new Error("An installation is needed");
      }
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
      await sql.query(
        "INSERT INTO people (id, name, role, created_at) VALUES ($1, $2, 'member', 1)",
        [member.id, member.name]
      );
      await sql.query(
        "INSERT INTO agents (id, name, handle, created_at, updated_at) VALUES ('desk', 'Desk', 'desk', 1, 1), ('lamp', 'Lamp', 'lamp', 1, 1)"
      );
      await sql.query(
        "INSERT INTO conversations (id, kind, name, agent_ids, created_by, created_at) VALUES ($1, 'channel', 'tasks', '{desk}', $2, 1)",
        [CHANNEL, owner.id]
      );
      pool = await startInstallation(alpha);
      pages = new PostgresChatPages(pool, revocationsOf(alpha), {
        agents: {
          service: {
            model: "fake",
            reply: async () =>
              await Promise.resolve({ cut: false, ok: true, text: "Noted." }),
          },
        },
        installation: { name: "Pomar" },
        log: () => {},
      });
      serveTasks(pages, pool);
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
      await sql.query("DELETE FROM tasks");
      await sql.query("DELETE FROM made_receipts");
      await sql.query("UPDATE agents SET archived_at = NULL");
      await sql.query("UPDATE people SET suspended_at = NULL");
      mine = await pageOf(owner);
      theirs = await pageOf(member);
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

    it("is the one the first made, in its place on the list", async () => {
      const made = await create(mine, "one");
      expect(made).toMatchObject(wanted);
      const above = await create(mine, "two", { title: "Later" });
      await expect(create(mine, "one")).resolves.toStrictEqual(made);
      await expect(listed(mine)).resolves.toStrictEqual([above, made]);
    });

    it("is one when both come at the same time", async () => {
      const [first, second] = await together(
        () => [create(mine, "one"), create(mine, "one")],
        2
      );
      expect(second).toStrictEqual(first);
      await expect(listed(mine)).resolves.toStrictEqual([first]);
    });

    it("is the one changed meanwhile, as it is now", async () => {
      const { id } = await create(mine, "one");
      const changed = await create(mine, undefined, {
        agentId: "lamp",
        dueAt: 1_800_000_000_000,
        id,
        notes: "",
        position: 7,
        title: "Order",
      });
      await expect(create(mine, "one")).resolves.toStrictEqual(changed);
      await expect(listed(mine)).resolves.toStrictEqual([changed]);
    });

    it("is there without its agent once that one was set aside, instead of refused", async () => {
      const made = await create(mine, "one");
      await sql.query("UPDATE agents SET archived_at = 2 WHERE id = 'desk'");
      const { agentId, ...rest } = made;
      expect(agentId).toBe("desk");
      await expect(create(mine, "one")).resolves.toStrictEqual(rest);
      await expect(listed(mine)).resolves.toStrictEqual([rest]);
    });

    it("tells the person's own pages again, which may have missed the first time, and no one else's", async () => {
      await create(mine, "one");
      await create(mine, "one");
      await waitFor("both told of", () => told(mine) === 2);
      await create(theirs, "one");
      await waitFor("their own", () => told(theirs) > 0);
      expect(told(theirs)).toBe(1);
    });

    it("is another request with another id, from another person, or with none", async () => {
      const made = await create(mine, "one");
      const other = await create(theirs, "one", { title: "Theirs" });
      const second = await create(mine, "two");
      const plain = await create(mine);
      const more = await create(mine);
      expect(other).toMatchObject({ owner: member.id, title: "Theirs" });
      await expect(listed(theirs)).resolves.toStrictEqual([other]);
      await expect(listed(mine)).resolves.toStrictEqual([
        more,
        plain,
        second,
        made,
      ]);
    });

    it("is refused with anything else in it under the same id", async () => {
      const made = await create(mine, "one");
      for (const change of [
        { title: "Order" },
        { notes: "Other" },
        { notes: "" },
        { agentId: "lamp" },
        { agentId: "" },
        { conversationId: CHANNEL },
        { dueAt: 1_800_000_000_000 },
        { position: 3 },
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one list is shared: its steps go in order
        const said = await refusal(
          create(mine, "one", { ...wanted, ...change })
        );
        expect(said).toBe(L("core.madeOnce.conflict"));
      }
      await expect(listed(mine)).resolves.toStrictEqual([made]);
    });

    it("is the same request with a field empty or left out, and with spaces the server doesn't keep", async () => {
      const made = await create(mine, "one", { title: "Quote" });
      const again = await create(mine, "one", {
        agentId: "",
        conversationId: null,
        dueAt: 0,
        id: "",
        notes: " ",
        title: "  Quote ",
      });
      expect(again).toStrictEqual(made);
      await expect(listed(mine)).resolves.toStrictEqual([made]);
    });

    it("isn't made again once removed, and says so", async () => {
      const { id } = await create(mine, "one");
      await mine.call("removeTask", { id });
      await expect(create(mine, "one")).rejects.toMatchObject({
        code: "not-found",
        message: L("core.postgresTasks.madeAndGone"),
      });
      await expect(listed(mine)).resolves.toStrictEqual([]);
      await expect(create(mine, "two")).resolves.toMatchObject(wanted);
    });

    it("isn't made again once started: its agent has it already", async () => {
      const { id } = await create(mine, "one");
      await mine.call("startTask", { id });
      await expect(create(mine, "one")).rejects.toMatchObject({
        code: "not-found",
        message: L("core.postgresTasks.madeAndGone"),
      });
      await expect(listed(mine)).resolves.toStrictEqual([]);
      await pages.replies.idle();
    });

    it("says nothing to someone who is no longer here", async () => {
      await create(theirs, "one");
      await sql.query("UPDATE people SET suspended_at = 1 WHERE id = $1", [
        member.id,
      ]);
      const list = new PostgresTasks(pool);
      for (const title of [wanted.title, "Other"]) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        const said = await refusal(
          list.save(member.id, { ...wanted, title }, 1, "one")
        );
        expect(said).toBe(L("core.postgresTasks.notAllowed"));
      }
    });

    it("is found on a full list, where another one is refused and leaves nothing behind", async () => {
      const list = new PostgresTasks(pool, { limit: 1 });
      const save = async (clientId: string): Promise<Task> =>
        await list.save(owner.id, wanted, 1, clientId);
      const made = await save("one");
      await expect(save("one")).resolves.toStrictEqual(made);
      await expect(refusal(save("two"))).resolves.toBe(
        L("core.postgresTasks.tooMany")
      );
      await list.remove(owner.id, made.id);
      const second = await save("two");
      await expect(listed(mine)).resolves.toStrictEqual([second]);
    });

    it("takes an id only for a new to-do, and only one that can be an id", async () => {
      const made = await create(mine, "one");
      const wrong = L("shared.rpcShapes.invalidRequestField", {
        field: "clientId",
      });
      await expect(
        refusal(create(mine, "two", { id: made.id, title: "Order" }))
      ).resolves.toBe(wrong);
      for (const clientId of ["", "with space"]) {
        // oxlint-disable-next-line no-await-in-loop -- one list is shared: its steps go in order
        const said = await refusal(create(mine, clientId));
        expect(said).toBe(wrong);
      }
      await expect(refusal(create(mine, "x".repeat(101)))).resolves.toContain(
        "clientId"
      );
      await expect(listed(mine)).resolves.toStrictEqual([made]);
    });

    it("keeps nothing of a request that failed: the next one makes it", async () => {
      await expect(
        refusal(create(mine, "one", { ...wanted, agentId: "nobody" }))
      ).resolves.toBe(L("core.index.pickOneOfTheTeamsAgents"));
      await sql.query(`
        CREATE FUNCTION fail_task() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$;
        CREATE CONSTRAINT TRIGGER fail_task AFTER INSERT ON tasks DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW EXECUTE FUNCTION fail_task()`);
      try {
        const said = await refusal(create(mine, "one"));
        expect(said).not.toBe("ok");
        expect(said).not.toContain("test failure");
      } finally {
        await sql.query(
          "DROP TRIGGER fail_task ON tasks; DROP FUNCTION fail_task()"
        );
      }
      await expect(listed(mine)).resolves.toStrictEqual([]);
      const made = await create(mine, "one");
      await expect(listed(mine)).resolves.toStrictEqual([made]);
    });
  }
);
