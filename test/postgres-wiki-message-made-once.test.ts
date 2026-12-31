// A message kept in the wiki again after the answer was lost (the clientId of
// wikiKeepMessage, src/core/postgres/made-once.ts): one note, as it was first
// kept, and nothing for whoever may not keep that message any more. Real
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

import { PostgresAdministration } from "../src/core/postgres/administration";
import { DOC_LIMITS } from "../src/core/postgres/documents-rules";
import { Refusal } from "../src/core/postgres/refusal";
import { WIKI_LOCK } from "../src/core/postgres/wiki";
import { PostgresWikiSources } from "../src/core/postgres/wiki-sources";
import type { PostgresMethod } from "../src/server/postgres-chat";
import { serveWikiMessages } from "../src/server/postgres-wiki-messages";
import { L, setLang } from "../src/shared/lang";
import type { CoreEvent } from "../src/shared/rpc";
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

const {
  general,
  member,
  owner,
}: Record<"general" | "member" | "owner", string> = FIXTURE;
const AT = 1_800_000_000_000;
const NONE = { agents: [], channels: [], mode: "picked", sectors: [] };

const refusalOf = async (asked: Promise<unknown>): Promise<unknown> => {
  try {
    await asked;
  } catch (error) {
    return error;
  }
  return "no refusal";
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a message kept in the wiki again on PostgreSQL",
  () => {
    let root = "";
    let sql: Pool;
    let pool: Pool;

    // A server, and how many times its pages were told that the wiki changed.
    const serving = () => {
      const methods = new Map<string, PostgresMethod>();
      const tell = vi.fn<(event: CoreEvent, who?: string) => void>();
      serveWikiMessages(
        {
          register: (method, answer) => {
            methods.set(method, answer);
          },
          tell,
        },
        pool
      );
      return {
        keep: async (
          clientId?: string,
          messageId = "said",
          who = member
        ): Promise<unknown> =>
          await methods.get("wikiKeepMessage")?.({
            now: AT + 5,
            params: {
              messageId,
              ...(clientId === undefined ? {} : { clientId }),
            },
            person: { about: "", id: who, name: "Someone", role: "member" },
          }),
        tell,
      };
    };

    const kept = async (): Promise<{ body: string; id: string }[]> => {
      const { rows } = await sql.query<{ body: string; id: string }>(
        "SELECT id, body FROM wiki_sources ORDER BY added_at, id"
      );
      return rows;
    };
    const receipts = async (): Promise<number> => {
      const { rows } = await sql.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM made_receipts"
      );
      return rows[0]?.n ?? 0;
    };

    beforeAll(async () => {
      setLang("en");
      root = mkdtempSync(path.join(tmpdir(), "pg-wiki-message-once-"));
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (alpha === undefined) {
        throw new Error("An installation is needed");
      }
      pool = await startInstallation(alpha);
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
      // Someone still to come in, who may read from here on.
      const administration = new PostgresAdministration(pool);
      await administration.createInvite(owner, { role: "member" }, AT);
    }, 300_000);

    beforeEach(async () => {
      await sql.query("DELETE FROM wiki_sources");
      await sql.query("DELETE FROM made_receipts");
      await sql.query("DELETE FROM messages WHERE id IN ('said', 'other')");
      await sql.query("UPDATE people SET removed_at = NULL");
      await sql.query("UPDATE invites SET access = NULL");
      await sql.query("UPDATE conversations SET closed = false WHERE id = $1", [
        general,
      ]);
      await sql.query(
        `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at) VALUES
           ('said', $1, 'person', $2, 'We open at nine', $3),
           ('other', $1, 'person', $2, 'We close at six', $3)`,
        [general, owner, AT]
      );
    });

    afterAll(async () => {
      await Promise.all([pool?.end(), sql?.end()]);
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    it("is the note made the first time, and no page is told again", async () => {
      const server = serving();
      await expect(server.keep("one")).resolves.toBe(0);
      const made = await kept();
      expect(made).toMatchObject([{ body: "We open at nine" }]);
      await expect(server.keep("one")).resolves.toBe(0);
      await expect(kept()).resolves.toStrictEqual(made);
      expect(server.tell.mock.calls).toStrictEqual([[{ type: "wiki" }]]);
    });

    it("is another with another id, from another person, or with none", async () => {
      const server = serving();
      await server.keep("one");
      await server.keep("two");
      await server.keep("one", "said", owner);
      await server.keep();
      await server.keep();
      await expect(kept()).resolves.toHaveLength(5);
      await expect(receipts()).resolves.toBe(3);
      expect(server.tell).toHaveBeenCalledTimes(5);
    });

    it("is one when it is asked for twice at the same time", async () => {
      const servers = [serving(), serving()];
      const holder = await sql.connect();
      let both: Promise<unknown>;
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT pg_advisory_xact_lock($1)", [WIKI_LOCK]);
        both = Promise.all(
          servers.map(async (server) => await server.keep("one"))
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
      await expect(both).resolves.toStrictEqual([0, 0]);
      await expect(kept()).resolves.toHaveLength(1);
      expect(servers.flatMap(({ tell }) => tell.mock.calls)).toHaveLength(1);
    });

    it("is refused with another message under the same id", async () => {
      const server = serving();
      await server.keep("one");
      const made = await kept();
      await expect(server.keep("one", "other")).rejects.toThrow(
        L("core.madeOnce.conflict")
      );
      await expect(kept()).resolves.toStrictEqual(made);
    });

    it("stays with the text it was kept with when the message was edited since", async () => {
      const server = serving();
      await server.keep("one");
      const made = await kept();
      await sql.query(
        "UPDATE messages SET text = 'We open at ten', edited_at = $1 WHERE id = 'said'",
        [AT + 6]
      );
      await expect(server.keep("one")).resolves.toBe(0);
      await expect(kept()).resolves.toStrictEqual(made);
      await server.keep("two");
      const all = await kept();
      expect(all.map(({ body }) => body).toSorted()).toStrictEqual([
        "We open at nine",
        "We open at ten",
      ]);
    });

    it("isn't made again once someone removed the note, and says so", async () => {
      const server = serving();
      await server.keep("one");
      const [made] = await kept();
      await new PostgresWikiSources(pool).removeSource(owner, made?.id ?? "");
      server.tell.mockClear();
      const said = await refusalOf(server.keep("one"));
      expect(said).toBeInstanceOf(Refusal);
      expect(said).toMatchObject({
        code: "not-found",
        message: L("core.postgresWiki.sourceGone"),
      });
      await expect(kept()).resolves.toStrictEqual([]);
      expect(server.tell).not.toHaveBeenCalled();
      await server.keep("two");
      await expect(kept()).resolves.toHaveLength(1);
    });

    it.each([
      {
        change: "UPDATE people SET removed_at = 1 WHERE id = 'person-member'",
        what: "the person lost their access",
      },
      {
        change: `UPDATE conversations SET closed = true WHERE id = '${general}'`,
        what: "the channel was closed",
      },
      {
        change: `UPDATE invites SET access = '${JSON.stringify(NONE)}'`,
        what: "someone to come won't see the channel",
      },
      {
        change:
          "UPDATE messages SET text = '', deleted_at = 1 WHERE id = 'said'",
        what: "the message was deleted",
      },
      {
        change: "DELETE FROM messages WHERE id = 'said'",
        what: "the message went with its conversation",
      },
    ])(
      "says nothing of the note once $what, whether it is there or not",
      async ({ change }) => {
        const server = serving();
        await server.keep("one");
        await server.keep("other", "other");
        const { rowCount } = await sql.query(change);
        expect(rowCount).toBeGreaterThan(0);
        server.tell.mockClear();
        // The same words for the one it has, for one under the id of another, and for one never sent.
        const never = await refusalOf(server.keep("never"));
        expect(never).toBeInstanceOf(Refusal);
        expect(never).not.toHaveProperty("code", "not-found");
        await expect(refusalOf(server.keep("one"))).resolves.toStrictEqual(
          never
        );
        await expect(refusalOf(server.keep("other"))).resolves.toStrictEqual(
          never
        );
        await sql.query("DELETE FROM wiki_sources");
        await expect(refusalOf(server.keep("one"))).resolves.toStrictEqual(
          never
        );
        expect(server.tell).not.toHaveBeenCalled();
      }
    );

    it("is found after it took the last place, and a new one is refused", async () => {
      const server = serving();
      await sql.query(
        `INSERT INTO wiki_sources (id, file, title, kind, body, added_by, added_at)
         SELECT 'full-' || n, 'fontes/full-' || n, 'Full', 'note', 'Full', $1, 1 FROM generate_series(1, $2::int) n`,
        [owner, DOC_LIMITS.teamFiles - 1]
      );
      await server.keep("one");
      await expect(server.keep("one")).resolves.toBe(0);
      await expect(server.keep("two")).rejects.toThrow(
        L("core.postgresWiki.tooManySources", { max: DOC_LIMITS.teamFiles })
      );
      await expect(kept()).resolves.toHaveLength(DOC_LIMITS.teamFiles);
      await expect(receipts()).resolves.toBe(1);
    });

    it("leaves no receipt when it failed: the next one makes it", async () => {
      const server = serving();
      await sql.query(`
        CREATE FUNCTION fail_kept() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$;
        CREATE CONSTRAINT TRIGGER fail_kept AFTER INSERT ON wiki_sources DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW EXECUTE FUNCTION fail_kept()`);
      try {
        await expect(server.keep("one")).rejects.toThrow("test failure");
      } finally {
        await sql.query(
          "DROP TRIGGER fail_kept ON wiki_sources; DROP FUNCTION fail_kept()"
        );
      }
      await expect(receipts()).resolves.toBe(0);
      expect(server.tell).not.toHaveBeenCalled();
      await server.keep("one");
      await expect(kept()).resolves.toHaveLength(1);
    });

    it("takes only an id that can be one", async () => {
      const server = serving();
      for (const clientId of ["", "with space"]) {
        // oxlint-disable-next-line no-await-in-loop -- one wiki is shared: its steps go in order
        await expect(server.keep(clientId)).rejects.toThrow(
          L("shared.rpcShapes.invalidRequestField", { field: "clientId" })
        );
      }
      await expect(server.keep("x".repeat(101))).rejects.toBeInstanceOf(
        Refusal
      );
      await expect(kept()).resolves.toStrictEqual([]);
    });
  }
);
