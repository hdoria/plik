// A memory of the person's, asked for again after its answer was lost (the
// clientId of addMemory, src/core/postgres/made-once.ts): one memory, whatever
// was done to it meanwhile, and nothing for whoever has no access any more. Real
// PostgreSQL in Docker: only with POSTGRES_PROOF=1.
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { PostgresChat } from "../src/core/postgres/chat";
import { openingFor } from "../src/core/postgres/opening";
import { Refusal } from "../src/core/postgres/refusal";
import type { PostgresMethod } from "../src/server/postgres-chat";
import { serveKnowledge } from "../src/server/postgres-knowledge";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent } from "../src/shared/rpc";
import type { Memory } from "../src/shared/types";
import { personScope } from "../src/shared/types";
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

const { member, owner }: Record<"member" | "owner", string> = FIXTURE;
const TEXT = "I prefer short answers";

const refusalOf = async (asked: Promise<unknown>): Promise<unknown> => {
  try {
    await asked;
  } catch (error) {
    return error;
  }
  return "no refusal";
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a memory asked for again on PostgreSQL",
  () => {
    let root = "";
    let sql: Pool;
    let pool: Pool;
    let chat: PostgresChat;

    // A server, and what it told the pages of whom.
    const serving = () => {
      const methods = new Map<string, PostgresMethod>();
      const tell = vi.fn<(event: CoreEvent, who?: string) => void>();
      serveKnowledge(
        {
          chat,
          register: (method, answer) => {
            methods.set(method, answer);
          },
          tell,
        },
        pool
      );
      const call = async (
        method: string,
        params: object,
        who = member
      ): Promise<unknown> =>
        await methods.get(method)?.({
          now: Date.now(),
          params,
          person: { about: "", id: who, name: "Someone", role: "member" },
        });
      return {
        add: async (
          clientId?: string,
          text = TEXT,
          who = member
        ): Promise<unknown> =>
          await call(
            "addMemory",
            {
              scope: "me",
              text,
              ...(clientId === undefined ? {} : { clientId }),
            },
            who
          ),
        call,
        tell,
      };
    };

    // As a page reads them when it opens.
    const kept = async (who = member): Promise<Memory[]> => {
      const { memories } = await openingFor(pool, { id: who });
      return memories ?? [];
    };
    const only = async (): Promise<Memory> => {
      const [memory, ...others] = await kept();
      expect(others).toStrictEqual([]);
      if (memory === undefined) {
        throw new Error("A memory is needed");
      }
      return memory;
    };
    const receipts = async (): Promise<number> => {
      const { rows } = await sql.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM made_receipts"
      );
      return rows[0]?.n ?? 0;
    };
    const fill = async (count: number, characters: number): Promise<void> => {
      await sql.query(
        `INSERT INTO personal_memories (id, owner, body, forgotten, created_at, confirmed_at)
         SELECT 'full-' || n, $1, repeat('x', $3::int), false, 1, 1 FROM generate_series(1, $2::int) n`,
        [member, count, characters]
      );
    };

    beforeAll(async () => {
      setLang("en");
      root = mkdtempSync(path.join(tmpdir(), "pg-memory-once-"));
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (alpha === undefined) {
        throw new Error("An installation is needed");
      }
      pool = await startInstallation(alpha);
      chat = new PostgresChat(pool, {
        deliver: () => {},
        revocations: revocationsOf(alpha),
      });
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
    }, 300_000);

    beforeEach(async () => {
      await sql.query("DELETE FROM personal_memories");
      await sql.query("DELETE FROM made_receipts");
      await sql.query("UPDATE people SET removed_at = NULL");
    });

    afterAll(async () => {
      await Promise.all([pool?.end(), sql?.end()]);
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    it("is the one made the first time, which the person's pages have again", async () => {
      const server = serving();
      await server.add("one");
      const made = await only();
      server.tell.mockClear();
      // The spaces around it aren't kept, so they make no other memory.
      await server.add("one", ` ${TEXT} `);
      await expect(only()).resolves.toStrictEqual(made);
      expect(server.tell.mock.calls).toStrictEqual([
        [{ memory: made, type: "memory" }, member],
      ]);
    });

    it("is another with another id, from another person, or with none", async () => {
      const server = serving();
      await server.add("one");
      await server.add("two");
      await server.add();
      await server.add();
      await server.add("one", TEXT, owner);
      await expect(kept()).resolves.toHaveLength(4);
      await expect(kept(owner)).resolves.toHaveLength(1);
      await expect(receipts()).resolves.toBe(3);
    });

    // Two servers, as while one takes the other's place: one alone writes a person's memories one by one.
    it("is one when it comes twice at the same time", async () => {
      const servers = [serving(), serving()];
      const holder = await sql.connect();
      let both: Promise<unknown>;
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT 1 FROM people WHERE id = $1 FOR UPDATE", [
          member,
        ]);
        both = Promise.all(
          servers.map(async (server) => await server.add("one"))
        );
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
      await both;
      await expect(kept()).resolves.toHaveLength(1);
      await expect(receipts()).resolves.toBe(1);
    });

    it("is refused with other words under the same id", async () => {
      const server = serving();
      await server.add("one");
      const made = await only();
      server.tell.mockClear();
      await expect(server.add("one", "I prefer long answers")).rejects.toThrow(
        L("core.madeOnce.conflict")
      );
      await expect(only()).resolves.toStrictEqual(made);
      expect(server.tell).not.toHaveBeenCalled();
    });

    it("stays as the person changed it, or forgotten", async () => {
      const server = serving();
      await server.add("one");
      const { id } = await only();
      await server.call("editMemory", { id, text: "I prefer long answers" });
      const edited = await only();
      await server.add("one");
      await expect(only()).resolves.toStrictEqual(edited);
      expect(edited.text).toBe("I prefer long answers");
      await server.call("forgetMemory", { id, reason: "Not any more" });
      const forgotten = await only();
      await server.add("one");
      await expect(only()).resolves.toStrictEqual(forgotten);
      expect(forgotten).toMatchObject({
        reason: "Not any more",
        state: "forgotten",
      });
      expect(server.tell).toHaveBeenLastCalledWith(
        { memory: forgotten, type: "memory" },
        member
      );
    });

    it("isn't made again once the person deleted it, and says so", async () => {
      const server = serving();
      await server.add("one");
      const { id } = await only();
      await server.call("forgetMemory", { id });
      await server.call("purgeMemory", { id });
      server.tell.mockClear();
      const said = await refusalOf(server.add("one"));
      expect(said).toBeInstanceOf(Refusal);
      expect(said).toMatchObject({
        code: "not-found",
        message: L("core.policyPeople.thatMemoryNoLongerExists"),
      });
      await expect(kept()).resolves.toStrictEqual([]);
      expect(server.tell).not.toHaveBeenCalled();
      await server.add("two");
      await expect(only()).resolves.toMatchObject({ text: TEXT });
    });

    it("says nothing of it to someone who lost their access, or for someone else", async () => {
      const server = serving();
      await server.add("one");
      const forOther = async (clientId: string): Promise<unknown> =>
        await refusalOf(
          server.call("addMemory", {
            clientId,
            scope: personScope(owner),
            text: TEXT,
          })
        );
      await expect(forOther("one")).resolves.toStrictEqual(
        await forOther("never")
      );
      await sql.query("UPDATE people SET removed_at = 1 WHERE id = $1", [
        member,
      ]);
      server.tell.mockClear();
      // The same words for the one it has, for other words under its id, and for one never sent.
      const said = [
        await refusalOf(server.add("one")),
        await refusalOf(server.add("one", "Something else")),
        await refusalOf(server.add("never")),
      ];
      expect(said[2]).toBeInstanceOf(Refusal);
      expect(said).toStrictEqual([said[2], said[2], said[2]]);
      expect(server.tell).not.toHaveBeenCalled();
    });

    it.each([
      { characters: 1, count: 199, limit: "memories" },
      // 99,968 of the 100,000 there are: the memory fits once.
      { characters: 4544, count: 22, limit: "characters" },
    ])(
      "is found after it took the last of the $limit there is room for, and a new one is refused",
      async ({ characters, count }) => {
        const server = serving();
        await fill(count, characters);
        await server.add("one");
        await expect(kept()).resolves.toHaveLength(count + 1);
        await server.add("one");
        await expect(kept()).resolves.toHaveLength(count + 1);
        await expect(server.add("two")).rejects.toThrow(
          L("core.postgresTasks.tooMany")
        );
        await expect(receipts()).resolves.toBe(1);
      }
    );

    it("leaves no receipt when it failed: the next one makes it", async () => {
      const server = serving();
      await sql.query(`
        CREATE FUNCTION fail_memory() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$;
        CREATE CONSTRAINT TRIGGER fail_memory AFTER INSERT ON personal_memories DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW EXECUTE FUNCTION fail_memory()`);
      try {
        await expect(server.add("one")).rejects.toThrow("test failure");
      } finally {
        await sql.query(
          "DROP TRIGGER fail_memory ON personal_memories; DROP FUNCTION fail_memory()"
        );
      }
      await expect(receipts()).resolves.toBe(0);
      expect(server.tell).not.toHaveBeenCalled();
      await server.add("one");
      await expect(only()).resolves.toMatchObject({ text: TEXT });
    });

    it("takes only an id that can be one", async () => {
      const server = serving();
      for (const clientId of ["", "with space"]) {
        // oxlint-disable-next-line no-await-in-loop -- one person's memories are shared: the steps go in order
        await expect(server.add(clientId)).rejects.toThrow(
          L("shared.rpcShapes.invalidRequestField", { field: "clientId" })
        );
      }
      await expect(server.add("x".repeat(101))).rejects.toBeInstanceOf(Refusal);
      await expect(kept()).resolves.toStrictEqual([]);
    });
  }
);
