// The report service on a real PostgreSQL (docs/report-database.md): an account
// that could do more than read is refused, whatever a question sends stays a
// value, nothing is ever written, and every end a reading can have is told
// apart. Only with POSTGRES_PROOF=1.

/* oxlint-disable no-await-in-loop -- one database is shared: its steps go in order */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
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

import { remoteFetch } from "../src/core/remote-mcp/reach";
import { withRemote } from "../src/core/remote-mcp/session";
import { objectOf } from "../src/server/cloud-config";
import {
  cleanProof,
  connection,
  defaultRevocations,
  discardRevocations,
  freePort,
  loadProof,
  prepareProof,
} from "./helpers/postgres-proof";
import type { ProofInstallation } from "./helpers/postgres-proof";
import { reportShop, SHOP } from "./helpers/report-database";
import type { Shop } from "./helpers/report-database";

const BUILT = path.join(import.meta.dirname, "..", "out", "main");

// One reading, as the chat server makes it.
const asking =
  ({ token, url }: { token: string; url: string }) =>
  async (name: string, args: Record<string, unknown> = {}) => {
    const answer = await withRemote(
      { token, url },
      {
        fetch: remoteFetch({ internal: [new URL(url).origin] }),
        name: "Plik",
        signal: AbortSignal.timeout(20_000),
      },
      async (session) => await session.call(name, args)
    );
    const [part] = answer.content;
    const text = part?.type === "text" ? part.text : "";
    const said: unknown = JSON.parse(text);
    return { ...objectOf(said), text };
  };
describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "the report service on PostgreSQL",
  () => {
    let alpha: ProofInstallation;
    let server: Pool;
    let shop: Shop;
    let root = "";

    beforeAll(async () => {
      root = path.join(
        mkdtempSync(path.join(tmpdir(), "pg-reports-")),
        "proof"
      );
      mkdirSync(root);
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("An installation is needed");
      }
      alpha = first;
      server = new Pool(connection(alpha, "admin"));
      server.on("error", () => {});
    }, 300_000);

    beforeEach(async () => {
      shop = await reportShop(alpha, server);
    }, 60_000);

    afterEach(async () => {
      await shop.drop();
    }, 60_000);

    afterAll(async () => {
      await server?.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      if (root !== "") {
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    const refusal = async (
      o?: Parameters<Shop["start"]>[0]
    ): Promise<string> => {
      try {
        await shop.start(o);
      } catch (error) {
        return String(error);
      }
      return "started";
    };
    const marks = async (): Promise<number> => {
      const { rowCount } = await shop.admin.query("SELECT FROM private.marks");
      return rowCount ?? -1;
    };
    // What the account has running, besides waiting for work.
    const busy = async (): Promise<number> => {
      const { rowCount } = await server.query(
        "SELECT FROM pg_stat_activity WHERE usename = $1 AND state <> 'idle'",
        [shop.account]
      );
      return rowCount ?? -1;
    };

    it("counts, sums and lists what was asked, and says when nothing matched or there is more", async () => {
      const ask = asking(await shop.start());
      await expect(
        ask("get_sales_by_region", { from: "2026-12-01" })
      ).resolves.toMatchObject({
        columns: ["region", "orders", "revenue"],
        data: [
          ["South", "2", "340.25"],
          ["North", "1", "20.00"],
        ],
        result: "complete",
        rows: 2,
        source: "Fruit shop",
      });
      await expect(ask("count_sales")).resolves.toMatchObject({
        columns: ["orders", "revenue"],
        data: [["4", "370.75"]],
        result: "complete",
      });
      await expect(
        ask("list_sales", { over: 15, region: "OUT", to: "2026-12-02" })
      ).resolves.toMatchObject({
        data: [["2026-12-02", "South", "300.25"]],
        result: "complete",
      });

      // Nothing, for a list, for groups and for a total over nothing.
      const later = { from: "2030-01-01" };
      for (const name of ["list_sales", "get_sales_by_region", "count_sales"]) {
        const none = await ask(name, later);
        expect(none).toMatchObject({ result: "empty" });
        expect(none).not.toHaveProperty("data");
      }

      await shop.admin.query(
        "INSERT INTO private.sales (day, region, amount) VALUES ('2026-12-04', 'West', 5), ('2026-12-05', 'West', 6)"
      );
      const cut = await ask("list_sales");
      expect(cut).toMatchObject({ result: "cut", rows: 5 });
      expect(cut.text).toContain("More rows matched than are here");
      await shop.admin.query("DELETE FROM private.sales WHERE amount = 6");
      // As many as it gives, and no more: all there.
      await expect(ask("list_sales")).resolves.toMatchObject({
        result: "complete",
        rows: 5,
      });
      expect(shop.lines.map((line) => line.outcome)).toStrictEqual([
        "complete",
        "complete",
        "complete",
        "empty",
        "empty",
        "empty",
        "cut",
        "complete",
      ]);
      expect(JSON.stringify(shop.lines)).not.toMatch(
        /South|North|340|2026-12-01"|reporting|buyer/u
      );
    }, 60_000);

    it("writes days as a filter takes them, whatever the database prefers", async () => {
      await shop.admin.query(
        `ALTER ROLE ${shop.account} SET datestyle = 'German, DMY'`
      );
      const ask = asking(await shop.start());
      await expect(
        ask("list_sales", { from: "2026-12-02", to: "2026-12-02" })
      ).resolves.toMatchObject({ data: [["2026-12-02", "South", "300.25"]] });
    }, 60_000);

    it("gives a giant text or too many rows in part, and never more than an answer takes", async () => {
      const ask = asking(await shop.start());
      await shop.admin.query(
        "INSERT INTO private.notes SELECT repeat('🍐', 1000000)"
      );
      const giant = await ask("list_notes");
      expect(giant).toMatchObject({ result: "complete", rows: 1 });
      expect(giant.text).toContain("was longer");
      expect(giant.text.length).toBeLessThan(2000);
      await shop.admin.query(
        "INSERT INTO private.notes SELECT repeat('pear ', 40) FROM generate_series(1, 150)"
      );
      const many = await ask("list_notes");
      expect(many).toMatchObject({ result: "cut" });
      expect(many.text.length).toBeLessThanOrEqual(7000);
    }, 60_000);

    it("keeps everything that is sent a value", async () => {
      const ask = asking(await shop.start());
      const hostile = [
        "'; DELETE FROM private.sales; --",
        "%' OR '1'='1",
        String.raw`\'; SELECT 1`,
        "$1",
        'South" OR 1=1',
      ];
      for (const region of hostile) {
        await expect(ask("list_sales", { region })).resolves.toMatchObject({
          result: "empty",
        });
      }
      for (const args of [
        { from: "2026-12-01'::date; DROP TABLE private.sales" },
        { over: "1 OR 1=1" },
        { view: "private.sales" },
        { buyer: "buyer-one" },
      ]) {
        const said = await ask("list_sales", args);
        expect(said).toMatchObject({ error: "invalid_arguments" });
        expect(said.text).not.toMatch(/DROP|OR 1|private|buyer/u);
      }
      const { rowCount } = await shop.admin.query("SELECT FROM private.sales");
      expect(rowCount).toBe(4);
    }, 60_000);

    // The account may run both functions, and both write as the owner: only
    // the transaction stops them.
    it.each([
      ["get_marking", "25006"],
      // It first asks to write, which is too late once something was read.
      ["get_reopening", "25001"],
    ])(
      "writes nothing through a view that does, as %s",
      async (name, code) => {
        const ask = asking(await shop.start());
        const said = await ask(name);
        expect(said).toMatchObject({ error: "unavailable" });
        expect(said.text).not.toMatch(/marks|read-only|transaction|private/u);
        await expect(marks()).resolves.toBe(0);
        expect(shop.lines).toMatchObject([{ code, outcome: "unavailable" }]);
      },
      60_000
    );

    it.each<[string, (account: string) => string, string]>([
      [
        "inserts into a view",
        (a) => `GRANT INSERT ON reporting.sales TO ${a}`,
        "may change a table",
      ],
      [
        "updates one column",
        (a) => `GRANT UPDATE (amount) ON private.sales TO ${a}`,
        "may change a table",
      ],
      [
        "empties a table",
        (a) => `GRANT TRUNCATE ON private.marks TO ${a}`,
        "may change a table",
      ],
      [
        "moves a sequence",
        (a) => `GRANT USAGE ON SEQUENCE private.sales_id_seq TO ${a}`,
        "may change a table",
      ],
      [
        "owns a view, with no right on it left",
        (a) =>
          `ALTER VIEW reporting.notes OWNER TO ${a}; REVOKE ALL ON reporting.notes FROM ${a}; GRANT SELECT ON reporting.notes TO ${a}`,
        "may change a table",
      ],
      [
        "could write, as everyone could",
        () => "GRANT DELETE ON private.marks TO PUBLIC",
        "may change a table",
      ],
      [
        "makes tables in a schema",
        (a) => `GRANT CREATE ON SCHEMA reporting TO ${a}`,
        "may create things",
      ],
      [
        "makes schemas in the database",
        (a) =>
          `DO $$ BEGIN EXECUTE format('GRANT CREATE ON DATABASE %I TO ${a}', current_database()); END $$`,
        "may create things",
      ],
      ["makes databases", (a) => `ALTER ROLE ${a} CREATEDB`, "administrator"],
      ["makes accounts", (a) => `ALTER ROLE ${a} CREATEROLE`, "administrator"],
      ["passes row rules", (a) => `ALTER ROLE ${a} BYPASSRLS`, "administrator"],
      [
        "reads everything there is",
        (a) => `GRANT pg_read_all_data TO ${a}`,
        "administrator",
      ],
      [
        "reads a table no report uses",
        (a) => `GRANT SELECT ON private.sales TO ${a}`,
        'may read more than the reports use: ["private.sales"]',
      ],
      [
        "reads one column of one",
        (a) => `GRANT SELECT (buyer) ON private.sales TO ${a}`,
        '["private.sales"]',
      ],
    ])(
      "doesn't start with an account that %s",
      async (_, grants, why) => {
        await shop.admin.query(grants(shop.account));
        const said = await refusal();
        expect(said).toContain(why);
        expect(said).not.toContain(shop.password);
        expect(said).not.toMatch(/127\.0\.0\.1|permission denied/u);
      },
      60_000
    );

    it("doesn't start with an account that could take another's place to write, even if it has to ask", async () => {
      const writer = `${shop.account}_writer`;
      await shop.admin.query(`
        CREATE ROLE ${writer};
        GRANT INSERT ON private.marks TO ${writer};
        ALTER ROLE ${shop.account} NOINHERIT;
        GRANT ${writer} TO ${shop.account};
      `);
      try {
        await expect(refusal()).resolves.toContain("may change a table");
      } finally {
        await shop.admin.query(`DROP OWNED BY ${writer}; DROP ROLE ${writer}`);
      }
    }, 60_000);

    it("doesn't start as the database's administrator", async () => {
      const { password, user } = connection(alpha, "admin");
      const said = await refusal({ password: String(password), user });
      expect(said).toContain("is an administrator");
      expect(said).not.toContain(String(password));
    }, 60_000);

    it("doesn't start on an installation's database, whatever account or name leads there", async () => {
      const { database, password, user } = connection(alpha, "app");
      await expect(
        refusal({ database, password: String(password), user })
      ).resolves.toContain("the database of a Plik installation");
      // One made for it, that reads nothing there. An installation lets no
      // other account in by itself.
      await server.query(
        `GRANT CONNECT ON DATABASE "${database}" TO ${shop.account}`
      );
      await expect(refusal({ database })).resolves.toContain(
        "the database of a Plik installation"
      );
    }, 60_000);

    it("starts with what an extension lets everyone read", async () => {
      await shop.admin.query("CREATE EXTENSION pg_stat_statements");
      await expect(refusal()).resolves.toBe("started");
    }, 60_000);

    it.each<[string, Record<string, unknown>]>([
      ["a view that isn't there", { view: "reporting.nowhere" }],
      ["a column that isn't there", { columns: ["buyer"] }],
      [
        "a date compared with a number",
        {
          filters: [
            {
              column: "amount",
              compare: "above",
              description: "It.",
              name: "it",
              type: "date",
            },
          ],
        },
      ],
      [
        "a sum of texts",
        { totals: [{ as: "total", calculate: "sum", column: "region" }] },
      ],
    ])(
      "says which report the database doesn't take: %s",
      async (_, change) => {
        const [first] = SHOP.reports;
        const said = await refusal({
          catalog: {
            ...SHOP,
            reports: [
              ...SHOP.reports.slice(1),
              { ...first, order: [], ...change },
            ],
          },
        });
        expect(said).toContain("doesn't take the report list_sales");
        expect(said).not.toMatch(/does not exist|operator|SELECT/u);
      },
      60_000
    );

    // As its container has it: the built files alone, with no packages beside
    // them (Dockerfile). CI builds first, so there a missing one is a failure.
    it.skipIf(process.env.GITHUB_ACTIONS !== "true" && !existsSync(BUILT))(
      "starts, answers and ends as the program it is built into",
      async () => {
        const alone = mkdtempSync(path.join(tmpdir(), "reports-built-"));
        cpSync(BUILT, alone, { recursive: true });
        const port = await freePort();
        const program = (env: Record<string, string>) => {
          const child = spawn(
            process.execPath,
            [path.join(alone, "reports.js")],
            { env: { PLIK_REPORTS_PORT: String(port), ...env } }
          );
          const said: string[] = [];
          const keep = (chunk: unknown): void => {
            said.push(String(chunk));
          };
          child.stdout.on("data", keep);
          child.stderr.on("data", keep);
          return {
            child,
            ended: once(child, "close"),
            said: () => said.join(""),
          };
        };
        try {
          const unset = program({});
          await expect(unset.ended).resolves.toStrictEqual([1, null]);
          expect(unset.said()).toBe(
            "Cannot start the report service. PLIK_REPORTS_DIR must be a folder's whole path.\n"
          );

          // Settings another program left for pg are not this one's.
          const one = program({
            PGOPTIONS: "-c nonsense=1",
            PLIK_REPORTS_DIR: shop.settings(),
          });
          const ready = async (): Promise<number> => {
            try {
              const at = `http://127.0.0.1:${port}/readyz`;
              const { status } = await fetch(at);
              return status;
            } catch {
              return 0;
            }
          };
          await expect.poll(ready, { timeout: 20_000 }).toBe(204);
          const ask = asking({
            token: shop.token,
            url: `http://127.0.0.1:${port}/mcp`,
          });
          await expect(ask("count_sales")).resolves.toMatchObject({
            data: [["4", "370.75"]],
          });
          one.child.kill("SIGTERM");
          await expect(one.ended).resolves.toStrictEqual([0, null]);
          expect(JSON.parse(one.said())).toMatchObject({
            outcome: "complete",
            report: "count_sales",
          });
        } finally {
          rmSync(alone, { force: true, recursive: true });
        }
      },
      60_000
    );

    it("stops reading once its account may write, and reads again once it may not", async () => {
      const ask = asking(await shop.start());
      await shop.admin.query(
        `GRANT INSERT ON private.marks TO ${shop.account}`
      );
      const said = await ask("count_sales");
      expect(said).toMatchObject({ error: "unavailable" });
      expect(said).not.toHaveProperty("data");
      expect(shop.lines).toMatchObject([{ outcome: "account" }]);
      await shop.admin.query(
        `REVOKE INSERT ON private.marks FROM ${shop.account}`
      );
      await expect(ask("count_sales")).resolves.toMatchObject({
        result: "complete",
      });
    }, 60_000);

    it("has PostgreSQL stop what takes too long, or waits for someone else's lock", async () => {
      const ask = asking(await shop.start());
      const began = performance.now();
      const slow = await ask("find_slow");
      expect(slow).toMatchObject({ error: "too_slow" });
      expect(slow.text).not.toMatch(/canceling|statement/u);
      await expect(busy()).resolves.toBe(0);
      const other = await shop.admin.connect();
      try {
        await other.query("BEGIN; LOCK TABLE private.sales");
        await expect(ask("count_sales")).resolves.toMatchObject({
          error: "too_slow",
        });
        await expect(busy()).resolves.toBe(0);
      } finally {
        await other.query("ROLLBACK");
        other.release();
      }
      expect(performance.now() - began).toBeLessThan(10_000);
      expect(shop.lines).toMatchObject([
        { code: "57014", outcome: "too_slow" },
        { code: "57014", outcome: "too_slow" },
      ]);
      await expect(ask("count_sales")).resolves.toMatchObject({
        result: "complete",
      });
    }, 60_000);

    it("says that the reports can't be reached while the database refuses it, and goes on after", async () => {
      const ask = asking(await shop.start());
      await ask("count_sales");
      const ends = `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = '${shop.account}'`;
      await shop.admin.query(`ALTER ROLE ${shop.account} NOLOGIN`);
      await shop.admin.query(ends);
      const said = await ask("count_sales");
      expect(said).toMatchObject({ error: "unavailable" });
      expect(said.text).not.toContain(shop.account);
      expect(said.text).not.toMatch(/role|log in|127\.0|terminat/u);
      expect(JSON.stringify(shop.lines)).not.toContain(shop.account);
      await shop.admin.query(`ALTER ROLE ${shop.account} LOGIN`);
      await expect(ask("count_sales")).resolves.toMatchObject({
        result: "complete",
      });

      // Lost halfway, with a reading on its way.
      const late = ask("find_slow");
      await expect.poll(busy).toBe(1);
      await shop.admin.query(ends);
      await expect(late).resolves.toMatchObject({ error: "unavailable" });
    }, 60_000);
  }
);
