// A note, a file or a link given to the wiki again after its answer was lost
// (the clientId of wikiAddNote, wikiAddFile and wikiAddLink,
// src/core/postgres/made-once.ts): one source, whatever was done to it
// meanwhile, and nothing for whoever has no access any more. No site is
// contacted: the readers are the test's. Real PostgreSQL in Docker: only with
// POSTGRES_PROOF=1.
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

import { DOC_LIMITS } from "../src/core/postgres/documents-rules";
import { Refusal } from "../src/core/postgres/refusal";
import { WIKI_LOCK } from "../src/core/postgres/wiki";
import type {
  LinkRead,
  WikiSourcesOptions,
} from "../src/core/postgres/wiki-sources";
import type { PostgresMethod } from "../src/server/postgres-chat";
import { serveWikiSources } from "../src/server/postgres-wiki-sources";
import { L, setLang } from "../src/shared/lang";
import type { WikiSource } from "../src/shared/types";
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

const { member, owner }: Record<"member" | "owner", string> = FIXTURE;
const base64 = (text: string): string => Buffer.from(text).toString("base64");

const NOTE = {
  method: "wikiAddNote",
  others: [
    { text: "Closed on Sundays", title: "Hours" },
    { text: "Closed on Mondays", title: "Days" },
    { text: "Closed on Mondays" },
  ],
  params: { text: "Closed on Mondays", title: "Hours" },
  what: "a note",
};
const TEXT_FILE = {
  method: "wikiAddFile",
  others: [
    { data: base64("Closed on Sundays"), name: "hours.txt" },
    { data: base64("Closed on Mondays"), name: "days.txt" },
  ],
  params: { data: base64("Closed on Mondays"), name: "hours.txt" },
  what: "a text file",
};
const PDF_FILE = {
  method: "wikiAddFile",
  others: [
    { data: base64("%PDF-1.4 other"), name: "hours.pdf" },
    { data: base64("%PDF-1.4 hours"), name: "days.pdf" },
  ],
  params: { data: base64("%PDF-1.4 hours"), name: "hours.pdf" },
  what: "a PDF",
};
const LINK = {
  method: "wikiAddLink",
  others: [{ url: "https://example.com/days" }],
  params: { url: "https://example.com/hours" },
  what: "a link",
};
const KINDS = [NOTE, TEXT_FILE, PDF_FILE, LINK];
type Kind = (typeof KINDS)[number];

const refusalOf = async (asked: Promise<unknown>): Promise<unknown> => {
  try {
    await asked;
  } catch (error) {
    return error;
  }
  return "no refusal";
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a wiki source given again on PostgreSQL",
  () => {
    let root = "";
    let sql: Pool;
    let pool: Pool;

    // A server, the readings it asked for and how many times its pages were told that the wiki changed.
    const serving = (readers: WikiSourcesOptions = {}) => {
      const methods = new Map<string, PostgresMethod>();
      const tell = vi.fn<() => void>();
      const extract = vi.fn<NonNullable<WikiSourcesOptions["extract"]>>(
        readers.extract ??
          (async () => await Promise.resolve("Closed on Mondays"))
      );
      const readLink = vi.fn<NonNullable<WikiSourcesOptions["readLink"]>>(
        readers.readLink ??
          (async () =>
            await Promise.resolve({
              text: "Closed on Mondays",
              title: "Hours",
            }))
      );
      serveWikiSources(
        {
          onAccess: () => {},
          register: (method, answer) => {
            methods.set(method, answer);
          },
          tell,
          tellAdministrators: async () => {
            await Promise.resolve();
          },
        },
        pool,
        { extract, proposed: () => {}, readLink }
      );
      const call = async (
        who: string,
        method: string,
        params: object
      ): Promise<unknown> =>
        await methods.get(method)?.({
          now: Date.now(),
          params,
          person: { about: "", id: who, name: "Someone", role: "member" },
        });
      return {
        add: async (
          { method, params }: Pick<Kind, "method" | "params">,
          clientId?: string,
          who = member
        ): Promise<WikiSource> =>
          // oxlint-disable-next-line no-unsafe-type-assertion -- the three methods answer with a source
          (await call(who, method, {
            ...params,
            ...(clientId === undefined ? {} : { clientId }),
          })) as WikiSource,
        extract,
        readLink,
        remove: async (id: string): Promise<unknown> =>
          await call(owner, "wikiRemoveSource", { id }),
        tell,
      };
    };

    const kept = async (): Promise<string[]> => {
      const { rows } = await sql.query<{ id: string }>(
        "SELECT id FROM wiki_sources ORDER BY added_at, id"
      );
      return rows.map(({ id }) => id);
    };
    const receipts = async (): Promise<number> => {
      const { rows } = await sql.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM made_receipts"
      );
      return rows[0]?.n ?? 0;
    };
    // Runs these with the wiki's turn taken, until so many of them wait for it.
    const together = async <T>(
      count: number,
      ask: () => Promise<T>[]
    ): Promise<T[]> => {
      const holder = await sql.connect();
      let all: Promise<T[]>;
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT pg_advisory_xact_lock($1)", [WIKI_LOCK]);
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
      setLang("en");
      root = mkdtempSync(path.join(tmpdir(), "pg-wiki-once-"));
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (alpha === undefined) {
        throw new Error("An installation is needed");
      }
      pool = await startInstallation(alpha);
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
    }, 300_000);

    beforeEach(async () => {
      await sql.query("DELETE FROM wiki_changes");
      await sql.query("DELETE FROM wiki_sources");
      await sql.query("DELETE FROM made_receipts");
      await sql.query("DELETE FROM allowed_destinations");
      await sql.query("UPDATE people SET removed_at = NULL");
    });

    afterAll(async () => {
      await Promise.all([pool?.end(), sql?.end()]);
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    it.each(KINDS)(
      "is the one $what made the first time, as it is now",
      async (kind) => {
        const server = serving();
        const made = await server.add(kind, "one");
        await sql.query(
          `INSERT INTO wiki_changes (id, at, proposed_by, source_id, state, ops, base, decided_at)
           VALUES ('change', 2, $1, $2, 'refused', '[{}]', '{}', 3)`,
          [owner, made.id]
        );
        await expect(server.add(kind, "one")).resolves.toStrictEqual({
          ...made,
          changes: 1,
        });
        await expect(kept()).resolves.toStrictEqual([made.id]);
      }
    );

    it.each(KINDS)("tells no page again of $what", async (kind) => {
      const server = serving();
      await server.add(kind, "one");
      await server.add(kind, "one");
      expect(server.tell).toHaveBeenCalledOnce();
      await server.add(kind, "two");
      expect(server.tell).toHaveBeenCalledTimes(2);
    });

    it.each(KINDS)(
      "is another with another id, from another person, or with none, for $what",
      async (kind) => {
        const server = serving();
        const made = [
          await server.add(kind, "one"),
          await server.add(kind, "two"),
          await server.add(kind, "one", owner),
          await server.add(kind),
          await server.add(kind),
        ];
        expect(new Set(made.map(({ id }) => id))).toHaveProperty("size", 5);
        await expect(kept()).resolves.toHaveLength(5);
        await expect(receipts()).resolves.toBe(3);
      }
    );

    // Two servers, as while one takes the other's place: one alone reads a person's links one by one.
    it.each(KINDS)(
      "is one when $what comes twice at the same time",
      async (kind) => {
        const servers = [serving(), serving()];
        const [first, second] = await together(2, () =>
          servers.map(async (server) => await server.add(kind, "one"))
        );
        expect(second).toStrictEqual(first);
        await expect(kept()).resolves.toStrictEqual([first?.id]);
        const told = servers.flatMap(({ tell }) => tell.mock.calls);
        expect(told).toHaveLength(1);
      }
    );

    it("is one link when it is asked for again while the first is still being read", async () => {
      let come: ((page: LinkRead) => void) | undefined;
      // oxlint-disable-next-line promise/avoid-new -- the page comes when the test says so
      const page = new Promise<LinkRead>((resolve) => {
        come = resolve;
      });
      const server = serving({ readLink: async () => await page });
      const first = server.add(LINK, "one");
      await waitFor(
        "the reading",
        () => server.readLink.mock.calls.length === 1
      );
      await expect(server.add(LINK, "one")).rejects.toThrow(
        L("core.postgresWiki.linksBusy")
      );
      come?.({ text: "Closed on Mondays", title: "Hours" });
      const made = await first;
      await expect(server.add(LINK, "one")).resolves.toStrictEqual(made);
      await expect(kept()).resolves.toStrictEqual([made.id]);
    });

    it("is the link another server saved while this one read its page and found nothing", async () => {
      const [first, second] = [serving(), serving()];
      let made: WikiSource | undefined;
      second.readLink.mockImplementation(async () => {
        made = await first.add(LINK, "one");
        return { text: " ", title: "" };
      });
      const found = await second.add(LINK, "one");
      expect(found).toStrictEqual(made);
      expect(second.tell).not.toHaveBeenCalled();
      await expect(kept()).resolves.toStrictEqual([found.id]);
    });

    it.each(KINDS)(
      "is refused with other content under the id of $what",
      async (kind) => {
        const server = serving();
        const made = await server.add(kind, "one");
        server.extract.mockClear();
        server.readLink.mockClear();
        for (const params of kind.others) {
          // oxlint-disable-next-line no-await-in-loop -- one wiki is shared: its steps go in order
          await expect(
            // oxlint-disable-next-line no-unsafe-type-assertion -- the content of the same method
            server.add({ ...kind, params: params as Kind["params"] }, "one")
          ).rejects.toThrow(L("core.madeOnce.conflict"));
        }
        expect(server.extract).not.toHaveBeenCalled();
        expect(server.readLink).not.toHaveBeenCalled();
        await expect(kept()).resolves.toStrictEqual([made.id]);
      }
    );

    it.each(KINDS)(
      "isn't made again once someone removed $what, and says so",
      async (kind) => {
        const server = serving();
        const made = await server.add(kind, "one");
        await server.remove(made.id);
        server.tell.mockClear();
        const said = await refusalOf(server.add(kind, "one"));
        expect(said).toBeInstanceOf(Refusal);
        expect(said).toMatchObject({
          code: "not-found",
          message: L("core.postgresWiki.sourceGone"),
        });
        await expect(kept()).resolves.toStrictEqual([]);
        expect(server.tell).not.toHaveBeenCalled();
        await expect(server.add(kind, "two")).resolves.toMatchObject({
          title: made.title,
        });
      }
    );

    it.each(KINDS)(
      "says nothing of $what to someone who lost their access",
      async (kind) => {
        const server = serving();
        const made = await server.add(kind, "one");
        await sql.query("UPDATE people SET removed_at = 1 WHERE id = $1", [
          member,
        ]);
        const other = {
          ...kind,
          // oxlint-disable-next-line no-unsafe-type-assertion -- the content of the same method
          params: kind.others[0] as Kind["params"],
        };
        // The same words for one it has, for other content under its id, and for one never sent.
        const said = [
          await refusalOf(server.add(kind, "one")),
          await refusalOf(server.add(other, "one")),
          await refusalOf(server.add(kind, "never")),
        ];
        expect(said[2]).toBeInstanceOf(Refusal);
        expect(said).toStrictEqual([said[2], said[2], said[2]]);
        await server.remove(made.id);
        await expect(refusalOf(server.add(kind, "one"))).resolves.toStrictEqual(
          said[2]
        );
      }
    );

    it.each(KINDS)(
      "finds $what that took the last place, and refuses a new one",
      async (kind) => {
        const server = serving();
        await sql.query(
          `INSERT INTO wiki_sources (id, file, title, kind, body, added_by, added_at)
           SELECT 'full-' || n, 'fontes/full-' || n, 'Full', 'note', 'Full', $1, 1 FROM generate_series(1, $2::int) n`,
          [owner, DOC_LIMITS.teamFiles - 1]
        );
        const made = await server.add(kind, "one");
        await expect(server.add(kind, "one")).resolves.toStrictEqual(made);
        await expect(server.add(kind, "two")).rejects.toThrow(
          L("core.postgresWiki.tooManySources", { max: DOC_LIMITS.teamFiles })
        );
        await expect(receipts()).resolves.toBe(1);
      }
    );

    it.each(KINDS)(
      "leaves no receipt when $what failed halfway: the next one makes it",
      async (kind) => {
        const server = serving();
        await sql.query(`
          CREATE FUNCTION fail_source() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$;
          CREATE CONSTRAINT TRIGGER fail_source AFTER INSERT ON wiki_sources DEFERRABLE INITIALLY DEFERRED
            FOR EACH ROW EXECUTE FUNCTION fail_source()`);
        try {
          await expect(server.add(kind, "one")).rejects.toThrow("test failure");
        } finally {
          await sql.query(
            "DROP TRIGGER fail_source ON wiki_sources; DROP FUNCTION fail_source()"
          );
        }
        expect(server.tell).not.toHaveBeenCalled();
        await expect(receipts()).resolves.toBe(0);
        const made = await server.add(kind, "one");
        await expect(kept()).resolves.toStrictEqual([made.id]);
      }
    );

    it("leaves no receipt of a link that could not be read or was stopped by the team's list", async () => {
      const server = serving();
      server.readLink.mockResolvedValueOnce(undefined);
      await expect(server.add(LINK, "one")).rejects.toThrow(
        L("core.postgresWiki.pageUnreadable")
      );
      await expect(receipts()).resolves.toBe(0);
      server.readLink.mockResolvedValueOnce({ blocked: "other.example" });
      await expect(server.add(LINK, "one")).rejects.toThrow(
        L("core.destinations.blocked", { place: "other.example" })
      );
      await expect(receipts()).resolves.toBe(0);
      const made = await server.add(LINK, "one");
      await expect(kept()).resolves.toStrictEqual([made.id]);
    });

    it("leaves no receipt of a file that had no text", async () => {
      const server = serving();
      server.extract.mockResolvedValueOnce(" ");
      await expect(server.add(PDF_FILE, "one")).rejects.toThrow(
        L("core.postgresDocuments.noText")
      );
      await expect(receipts()).resolves.toBe(0);
      const made = await server.add(PDF_FILE, "one");
      await expect(kept()).resolves.toStrictEqual([made.id]);
    });

    it("opens the site of a saved link once, even if the site is gone or the team left it out since", async () => {
      const server = serving();
      const made = await server.add(LINK, "one");
      server.readLink.mockRejectedValue(new Error("The site is down"));
      await expect(server.add(LINK, "one")).resolves.toStrictEqual(made);
      await sql.query(
        `INSERT INTO allowed_destinations (restricted, domains, revision) VALUES (true, '["other.example"]', 1)`
      );
      await expect(server.add(LINK, "one")).resolves.toStrictEqual(made);
      expect(server.readLink).toHaveBeenCalledOnce();
      // One that wasn't saved is still held to the list.
      await expect(server.add(LINK, "two")).rejects.toThrow(
        L("core.destinations.blocked", { place: "example.com" })
      );
      expect(server.readLink).toHaveBeenCalledOnce();
    });

    it("reads a saved file once, even if no reader is free since", async () => {
      const server = serving();
      const made = await server.add(PDF_FILE, "one");
      server.extract.mockRejectedValue(new Refusal("No reader is free"));
      await expect(server.add(PDF_FILE, "one")).resolves.toStrictEqual(made);
      expect(server.extract).toHaveBeenCalledOnce();
    });

    it("holds no connection while a page or a file is read", async () => {
      const held: number[] = [];
      const look = (): void => {
        held.push(pool.totalCount - pool.idleCount);
      };
      const server = serving({
        extract: async () => {
          look();
          return await Promise.resolve("Closed on Mondays");
        },
        readLink: async () => {
          look();
          return await Promise.resolve({ text: "Closed", title: "Hours" });
        },
      });
      await server.add(LINK, "one");
      await server.add(PDF_FILE, "one");
      expect(held).toStrictEqual([0, 0]);
    });

    it.each(KINDS)(
      "takes only an id that can be one, for $what",
      async (kind) => {
        const server = serving();
        for (const clientId of ["", "with space"]) {
          // oxlint-disable-next-line no-await-in-loop -- one wiki is shared: its steps go in order
          await expect(server.add(kind, clientId)).rejects.toThrow(
            L("shared.rpcShapes.invalidRequestField", { field: "clientId" })
          );
        }
        await expect(server.add(kind, "x".repeat(101))).rejects.toBeInstanceOf(
          Refusal
        );
        expect(server.readLink).not.toHaveBeenCalled();
        await expect(kept()).resolves.toStrictEqual([]);
      }
    );
  }
);
