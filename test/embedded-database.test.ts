// The database inside the server's own process (src/core/postgres/embedded/, docs/adr/0028): whose folder it is, what
// is left after a crash, and what PGlite doesn't do by itself. What the rest of the server asks of it is held by the
// PostgreSQL proof, which runs on it with POSTGRES_EMBEDDED=1 (docs/postgres-proof.md).
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import type { Pool, PoolClient } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { EmbeddedDatabase } from "../src/core/postgres/embedded/database";
import type { EmbeddedOptions } from "../src/core/postgres/embedded/database";
import { POSTGRES_MAJOR } from "../src/core/postgres/embedded/folder";
import { Upkeep } from "../src/core/postgres/embedded/upkeep";
import { openPool } from "../src/core/postgres/installation";
import { REASONS } from "./helpers/embedded-exceptions";

const EMBEDDED = path.join(
  import.meta.dirname,
  "..",
  "src",
  "core",
  "postgres",
  "embedded"
);
// Longer than any limit below, and an answer that takes PostgreSQL's own time.
const SLOW = "SELECT count(*) FROM generate_series(1, 2000000000)";
// PL/pgSQL that takes this long on any computer.
const busyFor = (ms: number): string =>
  `WHILE clock_timestamp() < statement_timestamp() + interval '${ms} ms' LOOP END LOOP;`;

const url = (file: string): string =>
  JSON.stringify(pathToFileURL(path.join(EMBEDDED, file)).href);

// Windows lets nobody read the file that says who.
const openIn = (pid: number | undefined): string =>
  process.platform === "win32"
    ? "already open in another process"
    : `already open in process ${pid}`;

const source = (file: string): string =>
  readFileSync(path.join(import.meta.dirname, "..", file), "utf-8");

let root = "";
let made = "";
let copies = 0;
const ends: (() => Promise<void>)[] = [];

// A folder with a database that has one table and nobody using it.
function folder(): string {
  copies += 1;
  const at = path.join(root, `copy-${copies}`);
  cpSync(made, at, { recursive: true });
  return at;
}

async function open(
  at = folder(),
  options: EmbeddedOptions = {}
): Promise<{ database: EmbeddedDatabase; pool: Pool }> {
  const database = await EmbeddedDatabase.open(at, {
    sync: false,
    ...options,
  });
  const pool = openPool(database.connection);
  ends.push(async () => {
    await pool.end();
    await database.close();
  });
  return { database, pool };
}

const notes = async (db: Pool | PoolClient): Promise<string[]> => {
  const { rows } = await db.query<{ text: string }>(
    "SELECT text FROM notes ORDER BY text"
  );
  return rows.map(({ text }) => text);
};

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "embedded-database-"));
  made = path.join(root, "made");
  const database = await EmbeddedDatabase.open(made, { sync: false });
  await database.session.alone("CREATE TABLE notes (text text NOT NULL)");
  await database.close();
}, 60_000);

afterEach(async () => {
  for (const end of ends.splice(0).toReversed()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
    await end();
  }
});

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});

describe("the tests an embedded database is excused from", () => {
  it("are still there, and say why", () => {
    for (const { files, tests, why } of REASONS) {
      expect(why).not.toBe("");
      expect(files.filter((file) => source(file) === "")).toStrictEqual([]);
      for (const [file, titles] of Object.entries(tests)) {
        const text = source(file).replaceAll(/\\(?=['"`])/gu, "");
        expect(titles.filter((title) => !text.includes(title))).toStrictEqual(
          []
        );
      }
    }
  });
});

describe("the folder of an embedded database", () => {
  it("is written by the PostgreSQL this project says it is", async () => {
    const { pool } = await open();
    const { rows } = await pool.query(
      "SELECT current_setting('server_version_num')::int / 10000 AS major, current_setting('server_encoding') = 'UTF8' AS unicode"
    );
    expect(rows).toStrictEqual([
      { major: Number(POSTGRES_MAJOR), unicode: true },
    ]);
  });

  it("is refused when another version wrote it, and left as it is", async () => {
    const at = folder();
    writeFileSync(path.join(at, "PG_VERSION"), "17\n");
    await expect(EmbeddedDatabase.open(at)).rejects.toThrow(
      "written by PostgreSQL 17"
    );
  });

  it("is refused when it has something else in it, and left as it is", async () => {
    const at = path.join(root, "photos");
    mkdirSync(at);
    writeFileSync(path.join(at, "beach.jpg"), "");
    await expect(EmbeddedDatabase.open(at)).rejects.toMatchObject({
      reason: "not-a-database",
    });
    expect(readdirSync(at)).toStrictEqual(["beach.jpg"]);
  });

  it("has a whole database or none: what an interrupted first start left is thrown away", async () => {
    const at = path.join(root, "interrupted");
    mkdirSync(at);
    mkdirSync(`${at}.making`);
    writeFileSync(path.join(`${at}.making`, "PG_VERSION"), "18\n");
    const { pool } = await open(at);
    await expect(pool.query("SELECT 1 AS one")).resolves.toMatchObject({
      rows: [{ one: 1 }],
    });
    expect(existsSync(`${at}.making`)).toBeFalsy();
  });

  it("is one process's at a time, by any of its names, and free again when it closes", async () => {
    const at = folder();
    const link = `${at}-link`;
    symlinkSync(at, link, "junction");
    const first = await EmbeddedDatabase.open(at, { sync: false });
    for (const name of [at, link, path.relative(process.cwd(), at)]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
      await expect(EmbeddedDatabase.open(name)).rejects.toThrow(
        openIn(process.pid)
      );
    }
    await first.close();
    await expect(open(link)).resolves.toBeDefined();
  });

  it("is free again when the opening failed", async () => {
    const at = folder();
    rmSync(path.join(at, "global"), { recursive: true });
    await expect(EmbeddedDatabase.open(at)).rejects.not.toMatchObject({
      reason: "in-use",
    });
    await expect(EmbeddedDatabase.open(at)).rejects.not.toMatchObject({
      reason: "in-use",
    });
  });

  it("is another process's until that one is killed, and has all it confirmed", async () => {
    const at = folder();
    const program = `
      import { once } from "node:events";
      import { Worker } from "node:worker_threads";
      import { lockFolder } from ${url("folder.ts")};
      const folder = process.argv[1];
      await lockFolder(folder);
      const thread = new Worker(new URL(${url("thread.ts")}), { execArgv: [], workerData: { folder, sync: true } });
      await once(thread, "message");
      for (const sql of ["INSERT INTO notes VALUES ('confirmed')", "BEGIN; INSERT INTO notes VALUES ('not yet')"]) {
        thread.postMessage({ kind: "sql", sql });
        await once(thread, "message");
      }
      console.log("written");
      setInterval(() => {}, 1000);`;
    const other = spawn(
      process.execPath,
      ["--input-type=module", "--eval", program, at],
      { stdio: ["ignore", "pipe", "inherit"] }
    );
    const ended = once(other, "exit");
    try {
      const said: unknown[] = await once(other.stdout, "data", {
        signal: AbortSignal.timeout(20_000),
      });
      expect(String(said[0])).toBe("written\n");
      await expect(EmbeddedDatabase.open(at)).rejects.toThrow(
        openIn(other.pid)
      );
    } finally {
      other.kill("SIGKILL");
    }
    await ended;
    const { pool } = await open(at);
    await expect(notes(pool)).resolves.toStrictEqual(["confirmed"]);
  }, 40_000);

  // PGlite's own files say yes without asking the disk.
  it("has each write asked of the disk before it is confirmed", async () => {
    const counted = new SharedArrayBuffer(4);
    const count = new Int32Array(counted);
    const counting = `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import { workerData } from "node:worker_threads";
      const { fsyncSync } = fs;
      const count = new Int32Array(workerData.counted);
      fs.fsyncSync = (fd) => { Atomics.add(count, 0, 1); fsyncSync(fd); };
      syncBuiltinESMExports();`;
    const thread = new Worker(path.join(EMBEDDED, "thread.ts"), {
      execArgv: [
        "--import",
        `data:text/javascript,${encodeURIComponent(counting)}`,
      ],
      workerData: { counted, folder: folder(), sync: true },
    });
    try {
      await once(thread, "message");
      for (const text of ["one", "two", "three"]) {
        const before = Atomics.load(count, 0);
        const sql = `INSERT INTO notes VALUES ('${text}')`;
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a thread has no origin
        thread.postMessage({ kind: "sql", sql });
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
        await expect(once(thread, "message")).resolves.toMatchObject([
          { kind: "sql" },
        ]);
        expect(Atomics.load(count, 0)).toBeGreaterThan(before);
      }
    } finally {
      await thread.terminate();
    }
  });
});

describe("the connections of an embedded database", () => {
  it("have their transactions one after the other", async () => {
    const { pool } = await open();
    const first = await pool.connect();
    await first.query("BEGIN");
    await first.query("INSERT INTO notes VALUES ('first')");
    const second = notes(pool);
    await first.query("INSERT INTO notes VALUES ('still first')");
    await first.query("COMMIT");
    first.release();
    await expect(second).resolves.toStrictEqual(["first", "still first"]);
  });

  it("wait for another's transaction no longer than the limit", async () => {
    const { pool } = await open(folder(), { turnMs: 100 });
    const first = await pool.connect();
    await first.query("BEGIN");
    await expect(notes(pool)).rejects.toMatchObject({ code: "55P03" });
    await first.query("INSERT INTO notes VALUES ('kept')");
    await first.query("COMMIT");
    first.release();
    await expect(notes(pool)).resolves.toStrictEqual(["kept"]);
  });

  it("undo what one of them left open when it closed", async () => {
    const { pool } = await open();
    const first = await pool.connect();
    await first.query("BEGIN");
    await first.query("INSERT INTO notes VALUES ('left open')");
    first.release(true);
    await expect(notes(pool)).resolves.toStrictEqual([]);
  });

  it("are told what PostgreSQL refuses, and go on", async () => {
    const { database, pool } = await open();
    await expect(pool.query("SELECT nothing")).rejects.toMatchObject({
      code: "42703",
    });
    // The upkeep's own statements too, and nothing is lost with one.
    const { epoch } = database.session;
    await expect(
      database.session.alone("SELECT nothing")
    ).rejects.toMatchObject({ code: "42703" });
    expect(database.session.epoch).toBe(epoch);
    await expect(notes(pool)).resolves.toStrictEqual([]);
  });

  it("are refused once it is closed, with whoever was waiting", async () => {
    const database = await EmbeddedDatabase.open(folder(), { sync: false });
    const { session } = database;
    const holder = {};
    await session.take(holder);
    const closing = database.close();
    const waiting = session.alone("SELECT 1");
    session.give(holder);
    await expect(waiting).rejects.toThrow("closed");
    await closing;
    await expect(session.alone("SELECT 1")).rejects.toThrow("closed");
  });
});

describe("the limits of a transaction in an embedded database", () => {
  it("end a statement that takes too long, and the transaction with it", async () => {
    const { pool } = await open();
    await pool.query("INSERT INTO notes VALUES ('before')");
    const client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = '1s'");
    await client.query("INSERT INTO notes VALUES ('inside')");
    await expect(client.query(SLOW)).rejects.toMatchObject({ code: "57014" });
    // Nothing of the transaction runs outside it.
    await expect(
      client.query("INSERT INTO notes VALUES ('after')")
    ).rejects.toMatchObject({ code: "25P02" });
    await expect(client.query("COMMIT")).resolves.toMatchObject({
      command: "ROLLBACK",
    });
    await expect(notes(client)).resolves.toStrictEqual(["before"]);
    client.release();
  }, 20_000);

  it("are gone with the transaction", async () => {
    const { pool } = await open();
    const client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = '50ms'");
    await client.query("COMMIT");
    client.release();
    await expect(
      pool.query(`DO $$ BEGIN ${busyFor(500)} END $$`)
    ).resolves.toMatchObject({ command: "DO" });
  }, 20_000);

  it("never cut its end in the middle", async () => {
    const { pool } = await open();
    await pool.query(`
      CREATE FUNCTION slowly() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${busyFor(1500)} RETURN NULL; END $$;
      CREATE CONSTRAINT TRIGGER slow_end AFTER INSERT ON notes DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION slowly()`);
    const client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = '1s'");
    await client.query("INSERT INTO notes VALUES ('kept')");
    await expect(client.query("COMMIT")).resolves.toMatchObject({
      command: "COMMIT",
    });
    client.release();
    await expect(notes(pool)).resolves.toStrictEqual(["kept"]);
  }, 20_000);

  it("don't hide a database that stopped: the connection ends, and the next one works", async () => {
    const { database, pool } = await open();
    await pool.query("INSERT INTO notes VALUES ('before')");
    const client = await pool.connect();
    await client.query("BEGIN");
    await client.query("INSERT INTO notes VALUES ('inside')");
    const running = client.query(SLOW);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the thread is nobody else's to see
    const { engine } = database.session as unknown as {
      engine: { running: Promise<Worker> };
    };
    const thread = await engine.running;
    await Promise.all([
      expect(running).rejects.toMatchObject({ code: "57P02" }),
      thread.terminate(),
    ]);
    await expect(client.query("SELECT 1")).rejects.toThrow(
      "Connection terminated"
    );
    client.release();
    await expect(notes(pool)).resolves.toStrictEqual(["before"]);
  }, 20_000);
});

describe("the upkeep of an embedded database", () => {
  it("puts the log of changes away once it has grown", async () => {
    const { database, pool } = await open();
    const upkeep = new Upkeep(database.session, 1);
    ends.push(async () => {
      upkeep.stop();
      await Promise.resolve();
    });
    const place = async (): Promise<unknown> => {
      const [row] = await database.session.alone(
        "SELECT redo_lsn::text FROM pg_control_checkpoint()"
      );
      return row?.redo_lsn;
    };
    const before = await place();
    await pool.query("INSERT INTO notes VALUES ('grown')");
    await expect.poll(place).not.toBe(before);
  });

  it("cleans and measures the tables that changed", async () => {
    const { database, pool } = await open();
    const upkeep = new Upkeep(database.session);
    await pool.query(
      "INSERT INTO notes SELECT 'n' FROM generate_series(1, 2000)"
    );
    await upkeep.tidy();
    upkeep.stop();
    const { rows } = await pool.query(
      "SELECT vacuum_count::int AS cleaned, analyze_count::int AS measured FROM pg_stat_user_tables WHERE relname = 'notes'"
    );
    expect(rows).toStrictEqual([{ cleaned: 1, measured: 1 }]);
  });
});
