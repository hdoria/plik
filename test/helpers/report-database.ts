// A made-up fruit shop's database of reports, for the report service
// (docs/report-database.md): private tables, the views its owner lets out and
// an account that only reads them. Nothing in it is anybody's.
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Pool } from "pg";

import type { Logged } from "../../src/reports/door";
import { startReports } from "../../src/reports/start";
import type { Running } from "../../src/reports/start";
import { scratchDatabase } from "./postgres-proof";
import type { ProofInstallation } from "./postgres-proof";

const FROM = {
  column: "day",
  compare: "at_least",
  description: "First day, like 2026-12-31.",
  name: "from",
  type: "date",
};
const report = (
  name: string,
  view: string,
  columns: string[],
  more: Record<string, unknown> = {}
) => ({ columns, description: `Fixture: ${name}.`, name, view, ...more });

export const SHOP = {
  reports: [
    report("list_sales", "reporting.sales", ["day", "region", "amount"], {
      filters: [
        FROM,
        { ...FROM, compare: "at_most", name: "to" },
        {
          column: "region",
          compare: "contains",
          description: "Part of a region's name.",
          name: "region",
          type: "text",
        },
        {
          column: "amount",
          compare: "above",
          description: "More than this.",
          name: "over",
          type: "number",
        },
        {
          column: "sold_at",
          compare: "at_least",
          description: "First moment, like 2026-12-31T18:00:00Z.",
          name: "since",
          type: "time",
        },
      ],
      order: [{ by: "day" }, { by: "amount", descending: true }],
      rows: 5,
    }),
    report("get_sales_by_region", "reporting.sales", ["region"], {
      filters: [{ ...FROM, required: true }],
      order: [{ by: "revenue", descending: true }],
      totals: [
        { as: "orders", calculate: "count" },
        { as: "revenue", calculate: "sum", column: "amount" },
      ],
    }),
    report("count_sales", "reporting.sales", [], {
      filters: [FROM],
      totals: [
        { as: "orders", calculate: "count" },
        { as: "revenue", calculate: "sum", column: "amount" },
      ],
    }),
    report("list_notes", "reporting.notes", ["note"], { rows: 200 }),
    report("find_slow", "reporting.slow", ["done"]),
    report("get_marking", "reporting.marking", ["marked"]),
    report("get_reopening", "reporting.reopening", ["marked"]),
  ],
  seconds: 2,
  source: "Fruit shop",
};

const SCHEMA = `
  CREATE SCHEMA private;
  CREATE TABLE private.sales (
    id serial PRIMARY KEY, day date, region text, amount numeric(12, 2), buyer text);
  INSERT INTO private.sales (day, region, amount, buyer) VALUES
    ('2026-11-30', 'North', 10.50, 'buyer-one'),
    ('2026-12-01', 'North', 20.00, 'buyer-two'),
    ('2026-12-02', 'South', 300.25, 'buyer-three'),
    ('2026-12-03', 'South', 40.00, 'buyer-four');
  CREATE TABLE private.marks (at timestamptz);
  CREATE TABLE private.notes (note text);
  CREATE FUNCTION private.mark() RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS
    $$ BEGIN INSERT INTO private.marks VALUES (now()); RETURN 'marked'; END $$;
  CREATE FUNCTION private.reopen() RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS
    $$ BEGIN
      PERFORM set_config('transaction_read_only', 'off', true);
      INSERT INTO private.marks VALUES (now());
      RETURN 'marked';
    END $$;
  CREATE SCHEMA reporting;
  CREATE VIEW reporting.sales AS
    SELECT day, region, amount, day::timestamptz AS sold_at, day::timestamp AS sold_local
    FROM private.sales;
  CREATE VIEW reporting.notes AS SELECT note FROM private.notes;
  CREATE VIEW reporting.slow AS SELECT pg_sleep(30)::text AS done;
  CREATE VIEW reporting.marking AS SELECT private.mark() AS marked;
  CREATE VIEW reporting.reopening AS SELECT private.reopen() AS marked;
`;

interface Settings {
  catalog?: unknown;
  database?: string;
  password?: string;
  user?: string;
}

export interface Shop {
  // The account the service signs in with.
  account: string;
  // Whoever owns the database.
  admin: Pool;
  drop: () => Promise<void>;
  // What the service was given to log.
  lines: Logged[];
  password: string;
  // The private folder it is started from.
  settings: (o?: Settings) => string;
  // Starts the service, or throws what it says.
  start: (o?: Settings) => Promise<Running & { token: string; url: string }>;
  token: string;
}

export async function reportShop(
  installation: ProofInstallation,
  server: Pool
): Promise<Shop> {
  const { drop, pool: admin } = await scratchDatabase(installation, server);
  const account = `reports_${randomBytes(6).toString("hex")}`;
  const password = randomBytes(24).toString("hex");
  const token = randomBytes(32).toString("base64url");
  const folder = mkdtempSync(path.join(tmpdir(), "reports-shop-"));
  const running = new Set<Running>();
  const lines: Logged[] = [];
  await admin.query(`
    ${SCHEMA}
    CREATE ROLE ${account} LOGIN PASSWORD '${password}';
    GRANT USAGE ON SCHEMA reporting TO ${account};
    GRANT SELECT ON ALL TABLES IN SCHEMA reporting TO ${account};
  `);
  const settings = (o: Settings = {}): string => {
    const at = path.join(folder, randomBytes(6).toString("hex"));
    mkdirSync(at, { mode: 0o700 });
    const { database = admin.options.database ?? "" } = o;
    const user = `${o.user ?? account}:${o.password ?? password}`;
    writeFileSync(
      path.join(at, "database-url"),
      `postgres://${user}@127.0.0.1:${installation.port}/${database}?sslmode=disable`
    );
    writeFileSync(
      path.join(at, "reports.json"),
      JSON.stringify(o.catalog ?? SHOP)
    );
    writeFileSync(path.join(at, "token"), token);
    return at;
  };
  return {
    account,
    admin,
    async drop() {
      await Promise.all(
        [...running].map(async (one) => {
          await one.close();
        })
      );
      await admin.query(`DROP OWNED BY ${account}`);
      await drop();
      await server.query(`DROP ROLE ${account}`);
      rmSync(folder, { force: true, recursive: true });
    },
    lines,
    password,
    settings,
    async start(o) {
      const one = await startReports(
        { PLIK_REPORTS_DIR: settings(o), PLIK_REPORTS_PORT: "0" },
        (line) => {
          lines.push(line);
        }
      );
      running.add(one);
      return {
        async close() {
          running.delete(one);
          await one.close();
        },
        port: one.port,
        token,
        url: `http://127.0.0.1:${one.port}/mcp`,
      };
    },
    token,
  };
}
