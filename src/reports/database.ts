// The database of reports, as this service reaches it: one short transaction
// that only reads for each report, with one end for all of it. PostgreSQL
// itself cancels what takes longer, so nothing keeps running there after this
// side stopped waiting. What the database says of an error stays here: it
// could carry a row, the statement or the address.
import { Client, Pool } from "pg";
import type { PoolClient, PoolConfig } from "pg";

import { accountSays } from "./account";
import type { AccountSays } from "./account";
import type { Catalog, Report } from "./catalog";
import { fits } from "./columns";
import { ReadError } from "./read-error";
import { statementOf } from "./statement";
import type { Given, Statement } from "./statement";

// Readings at once. One more is told to come back, and doesn't wait in a line
// longer than whoever asked would.
export const AT_ONCE = 4;
const CONNECT_MS = 3000;
// How long PostgreSQL has to say that it cancelled, before the connection is
// dropped.
const GRACE_MS = 1000;
const IDLE_MS = 30_000;

export interface Found {
  // Whether there is more than these rows.
  more: boolean;
  rows: (string | null)[][];
}

const ignored = (): void => {
  // Whoever is using the connection hears of it from their own query.
};

const codeOf = (error: unknown): string | undefined =>
  error instanceof Error &&
  "code" in error &&
  typeof error.code === "string" &&
  /^[0-9A-Z]{5}$/u.test(error.code)
    ? error.code
    : undefined;
// Cancelled, by its time or by someone.
const CANCELLED = "57014";
// PostgreSQL's class for a statement it can't take: no such view or column, not
// allowed, or types that don't compare.
const NOT_TAKEN = "42";

export class ReportDatabase {
  private readonly catalog: Catalog;
  private readonly pool: Pool;
  private reading = 0;

  constructor(address: PoolConfig, catalog: Catalog) {
    this.catalog = catalog;
    this.pool = new Pool({
      ...address,
      application_name: "plik-reports",
      connectionTimeoutMillis: CONNECT_MS,
      idleTimeoutMillis: IDLE_MS,
      max: AT_ONCE,
    });
    // A connection lost while nobody uses it, or while someone does.
    this.pool.on("error", ignored);
    this.pool.on("connect", (client) => {
      client.on("error", ignored);
    });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  // What is wrong with the account, before the service answers anyone.
  async account(): Promise<AccountSays> {
    return await this.within(
      async (client) => await accountSays(client, this.catalog)
    );
  }

  // Whether the database takes this report as it is written: its view, its
  // columns and what they are compared with. It asks for no row, so the view
  // itself doesn't run.
  async takes(report: Report): Promise<boolean> {
    const all = new Map(report.filters.map((f) => [f.name, null]));
    try {
      return await this.within(async (client) => {
        const fit = await fits(client, report);
        if (fit) {
          await this.rowsOf(client, statementOf(report, all, 0));
        }
        return fit;
      });
    } catch (error) {
      if (
        error instanceof ReadError &&
        error.code?.startsWith(NOT_TAKEN) === true
      ) {
        return false;
      }
      throw error;
    }
  }

  async read(report: Report, given: Given): Promise<Found> {
    if (this.reading >= AT_ONCE) {
      throw new ReadError("busy");
    }
    this.reading += 1;
    try {
      return await this.within(async (client, left) => {
        const { problem } = await accountSays(client, this.catalog);
        if (problem !== undefined) {
          throw new ReadError("account", problem);
        }
        // The check's own time is not given twice.
        await this.limit(client, left());
        // PLANTED: PostgreSQL is no longer told to stop.
        const without = process.env.PLANT_NO_CANCEL;
        if (without === "all" || without === report.name) {
          await client.query(
            "SELECT pg_catalog.set_config('statement_timeout', '0', true)"
          );
        }
        const rows = await this.rowsOf(
          client,
          statementOf(report, given, report.rows + 1)
        );
        if (report.columns.length > 0) {
          return {
            more: rows.length > report.rows,
            rows: rows.slice(0, report.rows),
          };
        }
        // One row with the totals, and how many rows they are made of.
        return {
          more: false,
          rows: rows
            .filter((row) => row.at(-1) !== "0")
            .map((row) => row.slice(0, -1)),
        };
      });
    } finally {
      this.reading -= 1;
    }
  }

  // Always with values, which keeps it to one statement: PostgreSQL takes no
  // second one in that form.
  // oxlint-disable-next-line class-methods-use-this -- part of how this class asks
  private async rowsOf(
    client: PoolClient,
    { text, values }: Statement
  ): Promise<(string | null)[][]> {
    const { rows } = await client.query<(string | null)[]>({
      rowMode: "array",
      text,
      values,
    });
    return rows;
  }

  // oxlint-disable-next-line class-methods-use-this -- part of how this class asks
  private async limit(client: PoolClient, ms: number): Promise<void> {
    // Days are always written as 2026-12-31, whatever the database prefers: a
    // filter takes them that way.
    await client.query(
      "SELECT pg_catalog.set_config('statement_timeout', $1, true), pg_catalog.set_config('DateStyle', 'ISO', true)",
      [String(Math.max(1, Math.ceil(ms)))]
    );
  }

  // `work` in one transaction that only reads, on a connection that is dropped
  // after anything went wrong. `left`: what remains of its time.
  private async within<T>(
    work: (client: PoolClient, left: () => number) => Promise<T>
  ): Promise<T> {
    const ends = performance.now() + this.catalog.seconds * 1000;
    const left = (): number => ends - performance.now();
    let client: PoolClient | undefined;
    let late = false;
    const letGo = (broken?: Error): void => {
      // PLANTED: a connection that takes this long to close.
      const slow = Number(process.env.PLANT_SLOW_CLOSE ?? 0);
      if (client instanceof Client && broken !== undefined && slow > 0) {
        const end = client.end.bind(client);
        Object.assign(client, {
          end: (done: () => void) => {
            setTimeout(() => {
              end(done);
            }, slow);
          },
        });
      }
      client?.release(broken);
      client = undefined;
    };
    // For a database that stopped answering at all.
    const stop = setTimeout(() => {
      late = true;
      letGo(new Error("too late"));
    }, left() + GRACE_MS);
    try {
      const held = await this.pool.connect();
      client = held;
      if (late) {
        throw new ReadError("too_slow");
      }
      await held.query("BEGIN TRANSACTION READ ONLY");
      await this.limit(held, left());
      const out = await work(held, left);
      await held.query("ROLLBACK");
      letGo();
      return out;
    } catch (error) {
      letGo(new Error("not used again"));
      if (error instanceof ReadError) {
        throw error;
      }
      const code = codeOf(error);
      throw new ReadError(
        late || code === CANCELLED ? "too_slow" : "unavailable",
        code
      );
    } finally {
      clearTimeout(stop);
    }
  }
}
