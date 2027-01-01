// The database inside the server's own process (src/core/postgres/embedded/, docs/adr/0028): whose folder it is, what
// is left after a crash, and what PGlite doesn't do by itself. What the rest of the server asks of it is held by the
// PostgreSQL proof, which runs on it with POSTGRES_EMBEDDED=1 (docs/postgres-proof.md).
import { execFileSync, spawn, spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { Pool } from "pg";
import type { PoolClient } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { EmbeddedDatabase } from "../src/core/postgres/embedded/database";
import type { EmbeddedOptions } from "../src/core/postgres/embedded/database";
import {
  POSTGRES_MAJOR,
  putInPlace,
} from "../src/core/postgres/embedded/folder";
import { Upkeep } from "../src/core/postgres/embedded/upkeep";
import { openPool } from "../src/core/postgres/installation";
import { transaction } from "../src/core/postgres/transaction";
import { REASONS } from "./helpers/embedded-exceptions";
import {
  nameSlowEnds,
  startEmbedded,
  stopEmbedded,
} from "./helpers/embedded-postgres";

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

const LOCKED = "already open in another process";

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

const mode = (at: string): string =>
  // oxlint-disable-next-line eslint/no-bitwise -- a mode is bits
  (statSync(at).mode & 0o777).toString(8);

const notes = async (db: Pool | PoolClient): Promise<string[]> => {
  const { rows } = await db.query<{ text: string }>(
    "SELECT text FROM notes ORDER BY text"
  );
  return rows.map(({ text }) => text);
};

interface Inside {
  engine: { running?: Promise<Worker>; thread?: Worker };
}
function engineOf(database: EmbeddedDatabase): Inside["engine"] {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the thread is nobody else's to see
  const { engine } = database.session as unknown as Inside;
  return engine;
}

// As when it crashes.
async function stopThread(database: EmbeddedDatabase): Promise<void> {
  await engineOf(database).thread?.terminate();
}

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

// How long a close waits for someone who keeps a transaction. The database's own upkeep takes turns too, and on a busy
// machine one of them is not done in a fraction of this.
const PATIENCE_MS = 2000;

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

  it("leaves a populated sibling alone when it makes a database", async () => {
    const at = path.join(root, "beside");
    const sibling = `${at}.making`;
    mkdirSync(sibling);
    writeFileSync(path.join(sibling, "beach.jpg"), "picture");
    const { pool } = await open(at);
    await expect(pool.query("SELECT 1 AS one")).resolves.toMatchObject({
      rows: [{ one: 1 }],
    });
    expect(readFileSync(path.join(sibling, "beach.jpg"), "utf-8")).toBe(
      "picture"
    );
  });

  it("takes away its incomplete work when making a database fails", async () => {
    const parent = mkdtempSync(path.join(root, "interrupted-"));
    const at = path.join(parent, "database");
    await expect(
      putInPlace(
        at,
        async (making) => {
          writeFileSync(path.join(making, "PG_VERSION"), "18\n");
          await Promise.reject(new Error("could not make the database"));
        },
        false
      )
    ).rejects.toThrow("could not make the database");
    expect(readdirSync(parent)).toStrictEqual([]);
    await expect(open(at)).resolves.toBeDefined();
  });

  it("keeps existing contents of the file beside the database", async () => {
    const at = folder();
    const lock = `${at}.lock`;
    writeFileSync(lock, "someone's file\n");
    const database = await EmbeddedDatabase.open(at, { sync: false });
    await database.close();
    expect(readFileSync(lock, "utf-8")).toBe("someone's file\n");
  });

  it("is one process's at a time, by any of its names, and free again when it closes", async () => {
    const at = folder();
    const link = `${at}-link`;
    symlinkSync(at, link, "junction");
    const first = await EmbeddedDatabase.open(at, { sync: false });
    for (const name of [at, link, path.relative(process.cwd(), at)]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
      await expect(EmbeddedDatabase.open(name)).rejects.toThrow(LOCKED);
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

  it("stays its own until its thread is out, also when someone keeps a transaction open", async () => {
    const at = folder();
    const database = await EmbeddedDatabase.open(at, {
      sync: false,
      turnMs: PATIENCE_MS,
    });
    const pool = openPool(database.connection);
    await pool.query("INSERT INTO notes VALUES ('before')");
    const client = await pool.connect();
    await client.query("BEGIN");
    await client.query("INSERT INTO notes VALUES ('inside')");
    await database.close();
    const { pool: next } = await open(at);
    // Nothing of the first one writes in the folder any more, and it isn't said to have been kept.
    await expect(client.query("COMMIT")).rejects.toMatchObject({
      code: "57P02",
    });
    client.release();
    await pool.end();
    await expect(notes(next)).resolves.toStrictEqual(["before"]);
  }, 20_000);

  it("has no thread in it again when someone leaves a transaction after it closed", async () => {
    const database = await EmbeddedDatabase.open(folder(), {
      sync: false,
      turnMs: PATIENCE_MS,
    });
    const pool = openPool(database.connection);
    const client = await pool.connect();
    await client.query("BEGIN");
    await database.close();
    client.release(new Error("left"));
    await pool.end();
    // Its ROLLBACK is asked for by now, and a thread for it would be on its way.
    await setTimeout(50);
    expect(engineOf(database).running).toBeUndefined();
  }, 20_000);

  it("stays whose it is when someone before closes again", async () => {
    const at = folder();
    const before = await EmbeddedDatabase.open(at, { sync: false });
    await Promise.all([before.close(), before.close()]);
    const now = await EmbeddedDatabase.open(at, { sync: false });
    await before.close();
    await expect(EmbeddedDatabase.open(at)).rejects.toThrow(LOCKED);
    await expect(now.close()).resolves.toBeUndefined();
  }, 20_000);

  it.skipIf(process.platform === "win32")(
    "is nobody else's on the computer to read, new or not",
    async () => {
      const at = path.join(root, "private");
      const making: string[] = [];
      await putInPlace(at, async (place) => {
        making.push(mode(place));
        await Promise.resolve();
      });
      expect(making).toStrictEqual(["700"]);
      const older = folder();
      chmodSync(older, 0o755);
      await open(older);
      expect(mode(older)).toBe("700");
    }
  );

  it("is all on the disk before it is in its place", async () => {
    const program = `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import path from "node:path";
      const { promises: { open }, renameSync } = fs;
      const root = process.argv[1], done = [];
      let staged;
      const named = (at) => path.relative(root, String(at)).replaceAll(path.sep, "/");
      fs.promises.open = async (at, ...rest) => {
        const file = await open(at, ...rest), sync = file.sync.bind(file);
        file.sync = async () => { await sync(); done.push(named(at)); };
        return file;
      };
      fs.renameSync = (from, to) => { renameSync(from, to); done.push("in place"); };
      syncBuiltinESMExports();
      const { putInPlace } = await import(${url("folder.ts")});
      await putInPlace(path.join(root, "db"), async (making) => {
        staged = named(making);
        fs.mkdirSync(path.join(making, "base", "1"), { recursive: true });
        fs.writeFileSync(path.join(making, "PG_VERSION"), "18");
        fs.writeFileSync(path.join(making, "base", "1", "2"), "rows");
      });
      console.log(JSON.stringify({ done, staged }));`;
    const at = path.join(root, "synced");
    mkdirSync(at);
    const said = execFileSync(
      process.execPath,
      ["--input-type=module", "--eval", program, realpathSync(at)],
      { encoding: "utf-8", timeout: 20_000 }
    );
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what the program above says
    const { done, staged } = JSON.parse(said) as {
      done: string[];
      staged: string;
    };
    const files = [`${staged}/PG_VERSION`, `${staged}/base/1/2`];
    const folders = [staged, `${staged}/base`, `${staged}/base/1`];
    const windows = process.platform === "win32";
    const moved = done.indexOf("in place");
    expect(done.slice(0, moved).toSorted()).toStrictEqual(
      [...files, ...(windows ? [] : folders)].toSorted()
    );
    // And the place itself, by the folder around it.
    expect(done.slice(moved + 1)).toStrictEqual(windows ? [] : [""]);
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
      await expect(EmbeddedDatabase.open(at)).rejects.toThrow(LOCKED);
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

// What a new process says while it opens a database, told to free compiled code at once and to say so. It says so only
// once the opening has begun: Node reads TypeScript with WebAssembly of its own, and that isn't what is asked.
const opening = (how: string): SpawnSyncReturns<string> => {
  const program = `
    import { once } from "node:events";
    import { registerHooks } from "node:module";
    import { setFlagsFromString } from "node:v8";
    import { Worker } from "node:worker_threads";
    registerHooks({
      resolve: (name, context, next) => next(/^\\.\\/[^.]+$/u.test(name) ? name + ".ts" : name, context),
    });
    const { Engine } = await import(${url("engine.ts")});
    const data = { folder: process.argv[1], sync: false };
    setFlagsFromString("--stress-wasm-code-gc");
    const opened = ${how};
    await new Promise(setImmediate);
    setFlagsFromString("--trace-wasm-code-gc");
    await opened;
    console.log("open");
    process.exit();`;
  return spawnSync(process.execPath, ["--eval", program, folder()], {
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 40_000,
  });
};

// Node 24 can end the whole process when one thread takes the place of another (engine.ts). That is too seldom for a
// test, so this one asks whether V8 still does what goes wrong there.
describe("the process an embedded database runs in", () => {
  it("frees no compiled code that another of its threads may use", () => {
    expect(opening("new Engine(data).start()")).toMatchObject({
      status: 0,
      stdout: "open\n",
    });
    // The same thread, without what the engine asks of V8 first.
    const alone = `once(new Worker(new URL(${url("thread.ts")}), { workerData: data }), "message")`;
    expect(opening(alone).stdout).toContain("[wasm-gc] Triggering GC");
  }, 90_000);
});

// A database behind a port (helpers/embedded-postgres.ts) whose main thread runs `first` before anything else.
const startWith = async (
  first: string,
  at = folder(),
  limitMs?: number
): Promise<number> => {
  const program = `import { isMainThread, Worker } from "node:worker_threads";
    const { postMessage } = Worker.prototype;
    if (isMainThread) { ${first} }`;
  const before = process.env.NODE_OPTIONS ?? "";
  vi.stubEnv(
    "NODE_OPTIONS",
    `${before} --import=data:text/javascript,${encodeURIComponent(program)}`
  );
  const started = startEmbedded(at, 0, limitMs);
  // The process has its environment by now.
  vi.unstubAllEnvs();
  return await started;
};
const NEVER = "new Promise(() => { setInterval(() => {}, 1000); })";
// Its thread never hears this.
const deafTo = (what: string): string =>
  `Worker.prototype.postMessage = function (asked) {
    if (!(${what})) postMessage.call(this, asked);
  };`;
const poolAt = (port: number): Pool => {
  const pool = new Pool({ host: "127.0.0.1", port, user: "someone" });
  pool.on("error", () => {
    // The database goes away under it, which is what is asked here.
  });
  return pool;
};

// When what starts and ends a database for each installation of the PostgreSQL proof fails, the log is all there is to
// know why.
describe("the process of an embedded database behind a port", () => {
  const killed =
    process.platform === "win32" ? "ended with code 1" : "ended with SIGKILL";

  it.concurrent.each([
    [
      "waiting for whoever has the database",
      deafTo('asked.sql === "ROLLBACK"'),
    ],
    [
      "PostgreSQL is putting the database away",
      deafTo('asked.kind === "close"'),
    ],
    [
      "the thread of the database is ending",
      `Worker.prototype.terminate = () => ${NEVER};`,
    ],
  ])(
    "is ended when it doesn't end by itself, and stopped at: %s",
    async (step, first) => {
      const at = folder();
      const port = await startWith(first, at);
      const pool = poolAt(port);
      const client = await pool.connect();
      client.on("error", () => {
        // As above.
      });
      await client.query("BEGIN");
      await expect(stopEmbedded(port, 5000)).rejects.toThrow(
        `did not end in 5000 ms, and its process was ended. The last it said: ${step}.`
      );
      client.release(true);
      await pool.end();
      // The folder is a process's until that process is gone, and a database that was cut short opens again.
      await stopEmbedded(await startEmbedded(at, 0));
    },
    60_000
  );

  it("says how it ended when it couldn't start, or that it took too long", async () => {
    await expect(startWith("process.exit(7);")).rejects.toThrow(
      "did not start. Its process ended with code 7. The last it said: nothing yet."
    );
    await expect(
      startWith(
        'process.on("worker", () => { setImmediate(() => { process.kill(process.pid, "SIGKILL"); }); });'
      )
    ).rejects.toThrow(
      `did not start. Its process ${killed}. The last it said: a thread of the database is opening.`
    );
    await expect(startWith(`await ${NEVER};`, folder(), 1000)).rejects.toThrow(
      "did not start in 1000 ms, and its process was ended. The last it said: nothing yet."
    );
  }, 60_000);

  it("says how it ended when it was gone before anyone ended it", async () => {
    const port = await startWith(
      `Worker.prototype.postMessage = function (asked) {
        if (Buffer.from(asked.bytes ?? "").includes("goodbye")) process.kill(process.pid, "SIGKILL");
        postMessage.call(this, asked);
      };`
    );
    const pool = poolAt(port);
    await expect(pool.query("SELECT 'goodbye'")).rejects.toThrow(
      /terminated|ECONNRESET/u
    );
    await pool.end();
    const gone = `Its process ${killed}. The last it said: the database is open.`;
    const at = folder();
    // Its connections may say so before the system does.
    await vi.waitFor(async () => {
      await expect(startEmbedded(at, port)).rejects.toThrow(gone);
    }, 20_000);
    await expect(stopEmbedded(port)).rejects.toThrow(gone);
  }, 60_000);

  it("says how it ended when it broke on its way out", async () => {
    const port = await startWith(
      'Worker.prototype.terminate = () => { process.kill(process.pid, "SIGKILL"); };'
    );
    await expect(stopEmbedded(port)).rejects.toThrow(
      `did not end well. Its process ${killed}. The last it said: the thread of the database is ending.`
    );
  }, 60_000);

  it("has the connections named that nobody gives back", async () => {
    const port = await startEmbedded(folder(), 0);
    const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const asBefore = nameSlowEnds(100);
    const pool = poolAt(port);
    try {
      const client = await pool.connect();
      const ended = pool.end();
      await vi.waitFor(() => {
        expect(said).toHaveBeenCalledWith(
          `the connections of someone to port ${port} did not end in 100 ms: 1 still in use\n`
        );
      });
      client.release();
      await ended;
    } finally {
      asBefore();
      said.mockRestore();
      await stopEmbedded(port);
    }
  }, 60_000);
});

describe("a database that breaks under a query", () => {
  it("is over when the disk refuses a write, and never says it was kept", async () => {
    const failing = `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import { workerData } from "node:worker_threads";
      const { fsyncSync } = fs;
      const full = new Int32Array(workerData.shared);
      fs.fsyncSync = (fd) => {
        if (Atomics.exchange(full, 0, 0) === 1) throw new Error("the disk is gone");
        fsyncSync(fd);
      };
      syncBuiltinESMExports();`;
    const shared = new SharedArrayBuffer(4);
    const thread = new Worker(path.join(EMBEDDED, "thread.ts"), {
      execArgv: [
        "--import",
        `data:text/javascript,${encodeURIComponent(failing)}`,
      ],
      workerData: { folder: folder(), shared, sync: true },
    });
    try {
      await once(thread, "message");
      Atomics.store(new Int32Array(shared), 0, 1);
      const sql = "INSERT INTO notes VALUES ('lost')\0";
      const bytes = Buffer.concat([
        Buffer.from("Q\0\0\0"),
        Buffer.from([sql.length + 4]),
        Buffer.from(sql),
      ]);
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a thread has no origin
      thread.postMessage({ bytes, kind: "raw" });
      await expect(once(thread, "message")).resolves.toStrictEqual([
        { kind: "failed", message: "the disk is gone" },
      ]);
    } finally {
      await thread.terminate();
    }
  });

  it("is over when its answer is cut short, and the next one starts again", async () => {
    const { database, pool } = await open();
    await pool.query("INSERT INTO notes VALUES ('kept')");
    const { session } = database;
    const me = {};
    await session.take(me);
    // A flush, which PostgreSQL answers without saying it is ready for more.
    await expect(
      session.run(Buffer.from("H\0\0\0\u0004"))
    ).rejects.toMatchObject({ code: "57P02" });
    session.give(me);
    await expect(notes(pool)).resolves.toStrictEqual(["kept"]);
    expect(session.epoch).toBe(1);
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
    const { pool } = await open(folder(), { turnMs: 1000 });
    const first = await pool.connect();
    await first.query("BEGIN");
    await expect(notes(pool)).rejects.toMatchObject({ code: "55P03" });
    await first.query("INSERT INTO notes VALUES ('kept')");
    await first.query("COMMIT");
    first.release();
    await expect(notes(pool)).resolves.toStrictEqual(["kept"]);
  });

  it("wait for a place in the pool as long as for their turn", async () => {
    const { database } = await open(folder(), { turnMs: 20_000 });
    const pool = openPool({ ...database.connection, max: 1 });
    const holder = {};
    await database.session.take(holder);
    const both = Promise.all([notes(pool), notes(pool)]);
    // Longer than a pool waits for a connection to a server.
    await setTimeout(5500);
    database.session.give(holder);
    await expect(both).resolves.toStrictEqual([[], []]);
    await pool.end();
  }, 30_000);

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

  it("don't wait for what someone who left was still running", async () => {
    const { pool } = await open();
    const client = await pool.connect();
    // `pg` gives up on the answer, which its types don't know a query may ask for.
    const giveUp = { query_timeout: 200, text: SLOW };
    await expect(client.query(giveUp)).rejects.toThrow("timeout");
    client.release(new Error("left"));
    await expect(notes(pool)).resolves.toStrictEqual([]);
  }, 40_000);

  it("don't run what someone asked who left while waiting", async () => {
    const { database, pool } = await open();
    const holder = {};
    await database.session.take(holder);
    const client = await pool.connect();
    const late = {
      query_timeout: 200,
      text: "INSERT INTO notes (text) VALUES ('late')",
    };
    await expect(client.query(late)).rejects.toThrow("timeout");
    client.release(new Error("left"));
    database.session.give(holder);
    await expect(notes(pool)).resolves.toStrictEqual([]);
  });

  it("don't run what someone asked who left while the database was starting again", async () => {
    const { database, pool } = await open(folder(), { turnMs: 3000 });
    const client = await pool.connect();
    await stopThread(database);
    const leave = async (): Promise<void> => {
      // Much less than a thread takes to start.
      await setTimeout(20);
      client.release(new Error("left"));
    };
    await Promise.all([
      expect(client.query(SLOW)).rejects.toThrow("terminated"),
      leave(),
    ]);
    await expect(notes(pool)).resolves.toStrictEqual([]);
  }, 20_000);

  // They share one session, so what one leaves there would be the next one's (docs/adr/0028).
  it("have nothing in the server's code that would stay in their session", () => {
    const stays =
      /["'`]\s*(?:SET\s+(?!LOCAL\b|TRANSACTION\b)(?:SESSION\s+)?(?:\w+_(?:timeout|path|commit|limit)|\w+_mem|timezone|role)\s*(?:=|TO\b)|LISTEN\b|PREPARE\b|CREATE\s+TEMP)|pg_(?:try_)?advisory_lock\b|set_config\([^)]*false\)/iu;
    const from = path.join(import.meta.dirname, "..", "src");
    const files = ["core/postgres", "server"].flatMap((at) =>
      readdirSync(path.join(from, at), { encoding: "utf-8", recursive: true })
        .filter((file) => file.endsWith(".ts"))
        .map((file) => path.join(at, file))
    );
    expect(files.length).toBeGreaterThan(100);
    expect(
      files.filter((file) =>
        stays.test(readFileSync(path.join(from, file), "utf-8"))
      )
      // Not taken with an embedded database.
    ).toStrictEqual([path.join("server", "instance-lock.ts")]);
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

  it("don't refuse an answer that came in time while the process was busy", async () => {
    const { database, pool } = await open();
    await transaction(pool, async (db) => {
      await db.query("SET LOCAL statement_timeout = 300");
      const answer = notes(db);
      setImmediate(() => {
        const until = performance.now() + 800;
        while (performance.now() < until) {
          // Nothing else of the process runs meanwhile, as in a long piece of work of its own.
        }
      });
      await expect(answer).resolves.toStrictEqual([]);
    });
    expect(database.session.epoch).toBe(0);
  });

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

  it("never call a transaction kept that the database lost between two of its statements", async () => {
    const { database, pool } = await open();
    const saved = transaction(pool, async (c) => {
      await c.query("INSERT INTO notes VALUES ('inside')");
      await stopThread(database);
      return "x".length;
    });
    await expect(saved).rejects.toMatchObject({ code: "57P02" });
    await expect(notes(pool)).resolves.toStrictEqual([]);
  }, 20_000);

  it("don't hide a database that stopped: the connection ends, and the next one works", async () => {
    const { database, pool } = await open();
    await pool.query("INSERT INTO notes VALUES ('before')");
    const client = await pool.connect();
    await client.query("BEGIN");
    await client.query("INSERT INTO notes VALUES ('inside')");
    const running = client.query(SLOW);
    await Promise.all([
      expect(running).rejects.toMatchObject({ code: "57P02" }),
      stopThread(database),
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
