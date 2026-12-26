// A message from the Android app whose answer doesn't say whether it was written: its own Store and Link against the real
// server and a real PostgreSQL. The app finds it in the conversation, or keeps it in doubt, and sent again it is still
// one message. The iPhone's Store does the same. Only with POSTGRES_PROOF=1.
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { hashSecret } from "../src/core/people-rules";
import { PostgresPeople } from "../src/core/postgres/people";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { phoneApp } from "./helpers/phone-app";
import type { PhoneMedia, PhoneStore } from "./helpers/phone-app";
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

const PROOF = process.env.POSTGRES_PROOF === "1";
const SOON = { interval: 50, timeout: 25_000 };
const NO_FILES: PhoneMedia = { docs: [], images: [] };
const UNSURE = "Envio sem confirmação. Confira a conversa antes de repetir.";

const nothing = (): void => {
  // Nobody is told.
};

/** What fails in the database, as the server hears it. */
interface Faults {
  /** The next message written: its transaction ends, and the server hears that it failed. `kept`: the database has it. */
  message: { kept: boolean } | null;
  /** No page of a conversation can be read. */
  reading: boolean;
}

const textOf = (query: unknown): string => {
  const text: unknown =
    typeof query === "object" && query !== null
      ? Reflect.get(query, "text")
      : query;
  return typeof text === "string" ? text : "";
};

/** What `target` has by that name, as its own. */
const own = (target: object, key: string | symbol): unknown => {
  const value: unknown = Reflect.get(target, key);
  if (typeof value !== "function") {
    return value;
  }
  const bound: unknown = value.bind(target);
  return bound;
};

/** A pool whose connections fail as `faults` says. */
const failing = (base: Pool, faults: Faults): Pool => {
  const wrap = (client: PoolClient): PoolClient => {
    let wrote = false;
    const ownQuery = client.query.bind(client);
    const query = async (...args: unknown[]): Promise<unknown> => {
      const text = textOf(args[0]);
      if (faults.reading && text.startsWith("SELECT at FROM messages")) {
        throw new Error("Connection terminated unexpectedly");
      }
      const lost = text === "COMMIT" && wrote ? faults.message : null;
      if (text === "BEGIN" || text === "COMMIT") {
        wrote = false;
      }
      if (lost !== null) {
        faults.message = null;
        await client.query(lost.kept ? "COMMIT" : "ROLLBACK");
        throw new Error("Connection terminated unexpectedly");
      }
      const answer: unknown = await Reflect.apply(ownQuery, undefined, args);
      wrote ||= /^insert into "messages"/iu.test(text);
      return answer;
    };
    return new Proxy(client, {
      get: (target, key) => {
        if (key === "query") {
          return query;
        }
        return own(target, key);
      },
    });
  };
  return new Proxy(base, {
    get: (target, key) => {
      if (key === "connect") {
        return async () => wrap(await target.connect());
      }
      return own(target, key);
    },
  });
};

describe.skipIf(!PROOF)("a message in doubt, from a phone", () => {
  const faults: Faults = { message: null, reading: false };
  const chat = FIXTURE.general;
  let root = "";
  let sql: Pool;
  let pool: Pool;
  let pages: PostgresChatPages;
  let http: Server;
  let store: PhoneStore;

  beforeAll(async () => {
    const phone = await phoneApp();
    root = path.join(mkdtempSync(path.join(tmpdir(), "pg-phone-")), "proof");
    mkdirSync(root);
    await prepareProof(root);
    const [alpha] = loadProof(root);
    if (alpha === undefined) {
      throw new Error("No installation was prepared");
    }
    sql = new Pool(connection(alpha, "admin"));
    sql.on("error", nothing);
    pool = await startInstallation(alpha);
    const people = new PostgresPeople(pool);
    pages = new PostgresChatPages(failing(pool, faults), revocationsOf(alpha), {
      installation: { name: "Pomar" },
      log: nothing,
    });
    await pages.start();
    http = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const key = /tucano=(?<key>[^;]+)/u.exec(req.headers.cookie ?? "")?.groups
        ?.key;
      void (async () => {
        const person = await people.authenticate(key);
        if (person === undefined || !pages.handles(url.pathname)) {
          res.writeHead(401).end();
          return;
        }
        pages.handle(req, res, url, person);
      })();
    });
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    const key = `p_${randomBytes(32).toString("base64url")}`;
    await sql.query(
      "INSERT INTO person_keys (hash, person_id, label, created_at) VALUES ($1, $2, 'phone', $3)",
      [hashSecret(key), FIXTURE.owner, Date.now()]
    );
    const address = http.address();
    if (address === null || typeof address === "string") {
      throw new Error("The server has no port");
    }
    store = new phone.Store(
      {
        id: randomUUID(),
        origin: `http://127.0.0.1:${address.port}`,
        pin: null,
      },
      key
    );
    store.start();
    await vi.waitUntil(() => store.phase === "live", SOON);
  }, 300_000);

  afterAll(async () => {
    store?.stop();
    await pages?.stop();
    http?.closeAllConnections();
    http?.close();
    await pool?.end();
    await sql?.end();
    if (root !== "" && existsSync(path.join(root, "proof.json"))) {
      await cleanProof(root);
    }
    if (root !== "") {
      discardRevocations(defaultRevocations(root));
    }
  }, 120_000);

  const written = async (text: string): Promise<number> => {
    const { rows } = await sql.query<{ n: string }>(
      "SELECT count(*) AS n FROM messages WHERE text = $1",
      [text]
    );
    return Number(rows[0]?.n);
  };
  const sent = async (): Promise<void> => {
    await vi.waitFor(() => {
      expect(store.offline.pending).toStrictEqual([]);
    }, SOON);
  };
  /** The one message waiting, once the app gave up looking for it. */
  const doubted = async (text: string) =>
    await vi.waitFor(() => {
      const [item] = store.offline.pending;
      expect(item).toMatchObject({ doubt: true, state: "failed", text });
      if (item === undefined) {
        throw new Error("Nothing is waiting");
      }
      return item;
    }, SOON);

  it("written by a server that failed after it, and that told no one, is found in the conversation", async () => {
    store.problem = null;
    faults.message = { kept: true };
    store.enqueue(chat, null, "Found", NO_FILES, null);
    await sent();
    expect(faults.message).toBeNull();
    expect(store.problem).toBeNull();
    expect([...store.messages.values()].map((m) => m.text)).toContain("Found");
    await expect(written("Found")).resolves.toBe(1);
  }, 60_000);

  it.each([
    ["was written", true, 1],
    ["wasn't", false, 0],
  ])(
    "that %s and can't be found stays in doubt, and the same send again leaves one message",
    async (_what, kept, before) => {
      const text = kept ? "Kept" : "Lost";
      faults.message = { kept };
      faults.reading = true;
      store.enqueue(chat, null, text, NO_FILES, null);
      const item = await doubted(text);
      expect(store.problem).toBe(UNSURE);
      await expect(written(text)).resolves.toBe(before);
      faults.reading = false;
      store.retryPending(item);
      await sent();
      await expect(written(text)).resolves.toBe(1);
    },
    60_000
  );

  it("that wasn't written isn't taken for another one with the same words: both are there in the end", async () => {
    store.problem = null;
    faults.message = { kept: false };
    store.enqueue(chat, null, "Twice", NO_FILES, null);
    await vi.waitUntil(() => faults.message === null, SOON);
    await expect(
      store.send("Twice", chat, store.todaySends)
    ).resolves.toBeTruthy();
    await sent();
    expect(store.problem).toBeNull();
    await expect(written("Twice")).resolves.toBe(2);
  }, 60_000);

  it("asked in Today is one message too, and the same words later are another", async () => {
    faults.message = { kept: true };
    faults.reading = true;
    const ask = async () => await store.send("Plan it", chat, store.todaySends);
    await expect(ask()).resolves.toBeFalsy();
    expect(store.problem).toBe(UNSURE);
    faults.reading = false;
    await expect(ask()).resolves.toBeTruthy();
    await expect(written("Plan it")).resolves.toBe(1);
    await expect(ask()).resolves.toBeTruthy();
    await expect(written("Plan it")).resolves.toBe(2);
  }, 60_000);
});
