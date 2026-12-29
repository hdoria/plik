// Many pages opening together on PostgreSQL: their openings are read a few at
// a time, one person after another, through signed-in pages. Real PostgreSQL
// in Docker: only with POSTGRES_PROOF=1.

import { randomBytes } from "node:crypto";
/* oxlint-disable no-await-in-loop -- one scenario's steps go in order */
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { Refusal } from "../src/core/postgres/refusal";
import { linkReader } from "../src/server/document-reader";
import type { Room } from "../src/server/opening-room";
import { serveChannels } from "../src/server/postgres-channels";
import { PostgresChatPages } from "../src/server/postgres-chat";
import type { PostgresMethod } from "../src/server/postgres-chat";
import { ANY_DESTINATION } from "../src/shared/destinations";
import { L } from "../src/shared/lang";
import { FAILED } from "../src/shared/rpc";
import type { Method, Snapshot } from "../src/shared/rpc";
import type { Person } from "../src/shared/types";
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
import type { ProofInstallation } from "./helpers/postgres-proof";

const owner: Person = {
  about: "",
  id: FIXTURE.owner,
  name: "Ana",
  role: "owner",
};
const member: Person = {
  about: "",
  id: FIXTURE.member,
  name: "Bia",
  role: "member",
};
const caio: Person = {
  about: "",
  id: "person-caio",
  name: "Caio",
  role: "member",
};
const dora: Person = {
  about: "",
  id: "person-dora",
  name: "Dora",
  role: "member",
};
// Whoever has a large opening: a closed channel of theirs alone holds it.
const eva: Person = {
  about: "",
  id: "person-eva",
  name: "Eva",
  role: "member",
};
// Someone the database doesn't have any more.
const removed: Person = {
  about: "",
  id: "person-gone",
  name: "Gil",
  role: "member",
};
const PEOPLE = new Map(
  [owner, member, caio, dora, eva, removed].map((p) => [p.id, p])
);
const MB = 1024 * 1024;
const PAGE = "Mozilla/5.0";
// A phone app's line: its answers go as they are, with no compression.
const PHONE = "Tucano/12 CFNetwork/1568.100.1 Darwin/24.0.0";

// What a call was answered: "answered", or the words of its refusal.
const said = async (call: Promise<unknown>): Promise<string> => {
  try {
    await call;
    return "answered";
  } catch (error) {
    return error instanceof Error ? error.message : "";
  }
};

const failureOf = async (call: Promise<unknown>): Promise<unknown> => {
  try {
    return await call;
  } catch (error) {
    return error;
  }
};

// Reads a line to its end and keeps nothing.
const drained = async (
  reader: ReadableStreamDefaultReader<Uint8Array> | undefined
): Promise<void> => {
  try {
    for (;;) {
      const part = await reader?.read();
      if (part === undefined || part.done) {
        return;
      }
    }
  } catch {
    // Closed by the test.
  }
};

// Backends that wait for the table every opening reads last: the openings
// being read right now.
const WAITING = `FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
  WHERE c.relname = 'message_reactions' AND NOT l.granted`;

// The page of a conversation, up to its latest message.
const pageOf = (conversationId: string, through?: string) => ({
  before: Number.MAX_SAFE_INTEGER,
  conversationId,
  ...(through === undefined ? {} : { through }),
});

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "openings read a few at a time on PostgreSQL",
  () => {
    let alpha: ProofInstallation;
    let root = "";
    let sql: Pool;
    const pools: Pool[] = [];
    const running: {
      http: Server;
      lines: AbortController[];
      list: Page[];
      pages: PostgresChatPages;
      stopped: boolean;
    }[] = [];
    const letGo: (() => Promise<void>)[] = [];

    // `openings`: left out, the server's own numbers.
    const server = async (
      openings: {
        atOnce?: number;
        beatMs?: number;
        phoneWaitMs?: number;
        room?: Partial<Room>;
        turnMs?: number;
      } = {}
    ) => {
      const pool = await startInstallation(alpha);
      pools.push(pool);
      const logged: string[] = [];
      const pages = new PostgresChatPages(pool, revocationsOf(alpha), {
        installation: { name: "Pomar" },
        log: (line) => {
          logged.push(line);
        },
        openings,
      });
      serveChannels(pages, pool);
      await pages.start();
      // The server's sign-in, in short: whom the header names.
      const http = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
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
      const base = `http://127.0.0.1:${port}`;
      const one = {
        http,
        lines: [] as AbortController[],
        list: [] as Page[],
        pages,
        stopped: false,
      };
      running.push(one);
      // Asks for a line's opening and returns once the server took the
      // request, without waiting for the opening.
      const ask = async (
        line: string,
        who: Person,
        id = 1,
        method = "snapshot",
        params: unknown = {}
      ): Promise<void> => {
        const taken = await fetch(`${base}/rpc?c=${encodeURIComponent(line)}`, {
          body: JSON.stringify({ id, method, params }),
          headers: {
            "content-type": "application/json",
            origin: base,
            "x-person": who.id,
          },
          method: "POST",
        });
        expect(taken.status).toBe(204);
      };
      return {
        ask: async (page: Page, who: Person): Promise<void> => {
          await ask(page.id, who);
        },
        // A line as it is on the wire, every event with its name: what a
        // page's bridge hears. Its opening is asked for with `ask`.
        line: async (who: Person, agent = "node") => {
          const gone = new AbortController();
          one.lines.push(gone);
          const answer = await fetch(`${base}/events`, {
            headers: { origin: base, "user-agent": agent, "x-person": who.id },
            signal: gone.signal,
          });
          let heard = "";
          let taken = 0;
          let ended = false;
          const read = async (): Promise<void> => {
            try {
              for await (const part of answer.body?.pipeThrough(
                new TextDecoderStream()
              ) ?? []) {
                taken += part.length;
                // A large answer is only counted: its text is not looked at.
                if (heard.length < MB) {
                  heard += part;
                }
              }
            } catch {
              // Closed by the test.
            }
            ended = true;
          };
          void read();
          await waitFor("the line's hello", () => heard.includes("\n\n"));
          const id = /^data: (?<id>.*)$/mu.exec(heard)?.groups?.id ?? "";
          return {
            ask: async (call?: number, method?: string): Promise<void> => {
              await ask(id, who, call, method);
            },
            ended: () => ended,
            heard: () => heard,
            // How much it was sent so far, in characters.
            taken: () => taken,
          };
        },
        chat: pages.chat,
        peopleChanged: pages.peopleChanged.bind(pages),
        logged: () => logged,
        // One more method its pages may call.
        register: (method: Method, answer: PostgresMethod): void => {
          pages.register(method, answer);
        },
        // A file given to the server's own reader, as an upload gives it.
        read: async (): Promise<string> =>
          await pages.extractDocument("a.txt", Buffer.from("a")),
        // A phone app's line that takes its hello and nothing after it, and
        // asks for its opening. What it is sent stays with the server.
        sleeper: async (who: Person) => {
          const gone = new AbortController();
          one.lines.push(gone);
          const answer = await fetch(`${base}/events`, {
            headers: { origin: base, "user-agent": PHONE, "x-person": who.id },
            signal: gone.signal,
          });
          const reader = answer.body?.getReader();
          const first = await reader?.read();
          const hello = new TextDecoder().decode(first?.value);
          const id = /^data: (?<id>.*)$/mu.exec(hello)?.groups?.id ?? "";
          await ask(id, who);
          return {
            // A call on this line: taken by the server, its answer not waited for.
            call: async (method: string, params?: unknown): Promise<void> => {
              await ask(id, who, 2, method, params);
            },
            leave: (): void => {
              gone.abort();
            },
            // Takes everything it is sent from here on. Settles when the
            // line ends.
            wake: async (): Promise<void> => {
              await drained(reader);
            },
          };
        },
        // `late`: its opening not asked for yet.
        page: async (who: Person, late = false): Promise<Page> => {
          const page = await openPage(base, { "x-person": who.id }, late);
          one.list.push(page);
          return page;
        },
        stop: async (): Promise<void> => {
          one.stopped = true;
          await pages.stop();
        },
      };
    };

    // Every opening stops where it reads the reactions, until what this
    // returns is called.
    const hold = async (): Promise<() => Promise<void>> => {
      const client = await sql.connect();
      await client.query(
        "BEGIN; LOCK TABLE message_reactions IN ACCESS EXCLUSIVE MODE"
      );
      let held = true;
      const open = async (): Promise<void> => {
        if (!held) {
          return;
        }
        held = false;
        await client.query("COMMIT");
        client.release();
      };
      letGo.push(open);
      return open;
    };
    const reading = async (): Promise<number> => {
      const { rows } = await sql.query<{ n: number }>(
        `SELECT count(*)::int AS n ${WAITING}`
      );
      return rows[0]?.n ?? 0;
    };
    const reads = async (n: number): Promise<void> => {
      await waitFor(`${n} openings being read`, async () => {
        const now = await reading();
        return now === n;
      });
    };
    // The most being read at once over a while: long enough for one that was
    // let in by mistake to reach the database.
    const mostRead = async (): Promise<number> => {
      let most = 0;
      for (let i = 0; i < 12; i += 1) {
        most = Math.max(most, await reading());
        await wait(40);
      }
      return most;
    };

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-turns-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("An installation is needed");
      }
      alpha = first;
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
      await sql.query(
        "INSERT INTO people (id, name, role, created_at) VALUES ($1, $2, 'member', 1), ($3, $4, 'member', 2)",
        [caio.id, caio.name, dora.id, dora.name]
      );
      // An opening of about 24 MB that hardly compresses, for one person.
      const now = Date.now();
      await sql.query(
        "INSERT INTO people (id, name, role, created_at) VALUES ($1, $2, 'member', 3)",
        [eva.id, eva.name]
      );
      await sql.query(
        "INSERT INTO conversations (id, kind, name, closed, created_by, created_at) VALUES ('conversation-large', 'channel', 'large', true, $1, $2)",
        [eva.id, now]
      );
      await sql.query(
        "INSERT INTO conversation_people (conversation_id, person_id, joined_at) VALUES ('conversation-large', $1, $2)",
        [eva.id, now]
      );
      for (let n = 0; n < 8; n += 1) {
        await sql.query(
          "INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at) VALUES ($1, 'conversation-large', 'person', $2, $3, $4)",
          [
            `message-large-${n}`,
            eva.id,
            randomBytes(2.25 * MB).toString("base64"),
            now + n,
          ]
        );
      }
      // A few messages that are a large page where a call counts for little
      // (PAGES), and a conversation that is not.
      await sql.query(
        "INSERT INTO conversations (id, kind, name, closed, created_by, created_at) VALUES ('conversation-long', 'channel', 'long', false, $1, $2), ('conversation-short', 'channel', 'short', false, $1, $2)",
        [owner.id, now]
      );
      await sql.query(
        `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at, thread_id) VALUES
         ('long-1', 'conversation-long', 'person', $1, repeat('a', 3000), $2, NULL),
         ('long-2', 'conversation-long', 'person', $1, repeat('b', 3000), $2 + 1, 'long-1'),
         ('long-3', 'conversation-long', 'person', $1, repeat('c', 3000), $2 + 2, NULL),
         ('short-1', 'conversation-short', 'person', $1, 'oi', $2, NULL)`,
        [owner.id, now]
      );
    }, 300_000);

    // Room where the pages of conversation-long are large.
    const PAGES = { callBytes: 2000 };
    const AGAIN = {
      code: FAILED,
      message: L("server.postgresChat.couldntAnswerTryAgain"),
    };

    afterEach(async () => {
      for (const open of letGo.splice(0)) {
        await open();
      }
      for (const one of running.splice(0)) {
        for (const page of one.list) {
          page.close();
        }
        for (const line of one.lines) {
          line.abort();
        }
        if (!one.stopped) {
          await one.pages.stop();
        }
        one.http.closeAllConnections();
        one.http.close();
      }
    }, 60_000);

    afterAll(async () => {
      await Promise.all(
        pools.map(async (pool) => {
          await pool.end();
        })
      );
      await sql?.end();
      if (root && existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      if (root) {
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    it("reads no more openings at once than it was told, and all of them in the end", async () => {
      const s = await server({ atOnce: 2 });
      const open = await hold();
      const people = [owner, member, caio, dora, owner];
      const pages: Page[] = [];
      for (const who of people) {
        pages.push(await s.page(who, true));
      }
      const asked = pages.map(
        async (page) => await page.call<Snapshot>("snapshot", {})
      );
      await reads(2);
      await expect(mostRead()).resolves.toBe(2);

      await open();
      const openings = await Promise.all(asked);
      expect(openings.map((o) => o.you)).toStrictEqual(people.map((p) => p.id));
    }, 60_000);

    it("reads two at once when it is told nothing", async () => {
      const s = await server();
      const open = await hold();
      const people = [owner, member, caio, dora];
      const pages: Page[] = [];
      for (const who of people) {
        pages.push(await s.page(who, true));
      }
      const asked = pages.map(
        async (page) => await page.call<Snapshot>("snapshot", {})
      );
      await reads(2);
      await expect(mostRead()).resolves.toBe(2);

      await open();
      await Promise.all(asked);
    }, 60_000);

    it("starts no opening at the hard limit of bytes not yet sent", async () => {
      // A limit of nothing: whatever is unsent is already at it.
      const s = await server({ room: { hardBytes: 0 } });
      await hold();
      const page = await s.page(owner, true);
      await s.ask(page, owner);
      await expect(mostRead()).resolves.toBe(0);
    }, 60_000);

    it("keeps its turn until an opening is ready and counted, and reads nobody's at the hard limit", async () => {
      // One at a time: the second is looked at when the first gives its turn back.
      const s = await server({
        atOnce: 1,
        room: { hardBytes: 10 * MB, softBytes: 1024 * MB },
      });
      const asleep = await s.sleeper(eva);
      const page = await s.page(dora, true);
      const waiting = said(page.call<Snapshot>("snapshot", {}));
      // Eva's opening stays with the server, over the limit: Dora's waits,
      // though she has nothing unsent.
      await expect(
        Promise.race([waiting, wait(4000).then(() => "still waiting")])
      ).resolves.toBe("still waiting");

      asleep.leave();
      await expect(waiting).resolves.toBe("answered");
    }, 180_000);

    it("makes a person with more than their share unsent wait, and nobody else", async () => {
      // Half the soft ceiling is 12 MB and a share of it 3 MB: Eva's sleeping
      // line holds more than both, under the ceiling itself.
      const s = await server({
        atOnce: 1,
        room: { hardBytes: 1024 * MB, softBytes: 24 * MB },
      });
      const asleep = await s.sleeper(eva);
      const hers = await s.line(eva);
      await hers.ask();
      const other = await s.page(dora, true);
      const opening = await other.call<Snapshot>("snapshot", {});
      expect(opening.you).toBe(dora.id);
      await wait(4000);
      expect(hers.taken()).toBeLessThan(MB);

      asleep.leave();
      await waitFor("her own opening", () => hers.taken() > 20 * MB, 150_000);
    }, 180_000);

    it("reads no page or file while more than the readers' limit is unsent, and says so after its wait", async () => {
      // Nothing is unsent, which is already at this limit.
      const s = await server({
        room: { readerWaitMs: 300, readersBelowBytes: 0 },
      });
      await expect(s.read()).rejects.toThrow(
        L("core.postgresDocuments.readersBusy")
      );
    }, 180_000);

    it("reads a file while one person's sleeping line holds more than the readers' limit", async () => {
      // Eva's line holds more than 10 MB, and counts for her share: 8 MB.
      const s = await server({
        atOnce: 1,
        room: {
          readerWaitMs: 2000,
          readersAloneBelowBytes: 1024 * MB,
          readersBelowBytes: 10 * MB,
          softBytes: 64 * MB,
        },
      });
      await s.sleeper(eva);
      const page = await s.page(dora, true);
      await page.call<Snapshot>("snapshot", {});
      // No reader is built beside the tests, so there is no text: it was
      // started, which is what the room lets it.
      await expect(s.read()).resolves.toBe("");
    }, 180_000);

    it("reads no file while a sleeping line holds more than even a reader alone has room for", async () => {
      const s = await server({
        atOnce: 1,
        room: {
          readerWaitMs: 1000,
          readersAloneBelowBytes: 12 * MB,
          readersBelowBytes: 10 * MB,
          softBytes: 64 * MB,
        },
      });
      await s.sleeper(eva);
      const page = await s.page(dora, true);
      await page.call<Snapshot>("snapshot", {});
      await expect(s.read()).rejects.toThrow(
        L("core.postgresDocuments.readersBusy")
      );
    }, 180_000);

    it("counts each of two people with a sleeping line for their own share", async () => {
      // A share is 8 MB: one person's lines are under the readers' limit,
      // however many, and two people's are over it.
      const s = await server({
        atOnce: 1,
        room: {
          readerWaitMs: 2000,
          readersAloneBelowBytes: 1024 * MB,
          readersBelowBytes: 12 * MB,
          softBytes: 64 * MB,
        },
      });
      await sql.query(
        "INSERT INTO conversation_people (conversation_id, person_id, joined_at) VALUES ('conversation-large', $1, $2)",
        [caio.id, Date.now()]
      );
      try {
        const page = await s.page(dora, true);
        for (let nth = 0; nth < 2; nth += 1) {
          await s.sleeper(eva);
          // Hers comes once theirs is ready, one at a time.
          await page.call<Snapshot>("snapshot", {});
        }
        await expect(s.read()).resolves.toBe("");

        await s.sleeper(caio);
        await page.call<Snapshot>("snapshot", {});
        await expect(s.read()).rejects.toThrow(
          L("core.postgresDocuments.readersBusy")
        );
      } finally {
        await sql.query(
          "DELETE FROM conversation_people WHERE conversation_id = 'conversation-large' AND person_id = $1",
          [caio.id]
        );
      }
    }, 180_000);

    it("reads no file beside another reader while a sleeping line holds more than the readers' limit", async () => {
      const s = await server({
        atOnce: 1,
        room: {
          readerWaitMs: 2000,
          readersAloneBelowBytes: 1024 * MB,
          readersBelowBytes: 10 * MB,
          softBytes: 64 * MB,
        },
      });
      const dir = mkdtempSync(path.join(tmpdir(), "pg-beside-"));
      const reader = path.join(dir, "reader.mjs");
      // Its site never answers. It says that it was asked.
      writeFileSync(
        reader,
        `import { writeFileSync } from "node:fs";
process.once("message", ({ url }) => writeFileSync(${JSON.stringify(dir)} + new URL(url).pathname, ""));
process.once("disconnect", () => process.exit());`
      );
      const asker = new AbortController();
      const link = linkReader(reader, 120_000)(
        "https://example.com/first",
        ANY_DESTINATION,
        asker.signal
      );
      await waitFor("the site to be asked", () =>
        existsSync(path.join(dir, "first"))
      );
      await s.sleeper(eva);
      const page = await s.page(dora, true);
      await page.call<Snapshot>("snapshot", {});
      await expect(s.read()).rejects.toThrow(
        L("core.postgresDocuments.readersBusy")
      );

      asker.abort();
      await expect(link).resolves.toBeUndefined();
      // Alone now, and hers counts for her share.
      await expect(s.read()).resolves.toBe("");
    }, 180_000);

    it("gives a reading one of the turns the openings take", async () => {
      // Eva's opening stays with the server, over the hard limit: nobody's
      // turn comes, a reading's neither, though the readers' own limit is far.
      const s = await server({
        atOnce: 1,
        room: {
          hardBytes: 10 * MB,
          readerWaitMs: 2000,
          readersBelowBytes: 1024 * MB,
          softBytes: 1024 * MB,
        },
      });
      const asleep = await s.sleeper(eva);
      const page = await s.page(dora, true);
      const waiting = said(page.call<Snapshot>("snapshot", {}));
      await wait(4000);
      await expect(s.read()).rejects.toThrow(
        L("core.postgresDocuments.readersBusy")
      );

      asleep.leave();
      await expect(waiting).resolves.toBe("answered");
      // No reader is built beside the tests, so there is no text: it was
      // started, which is what a turn lets it.
      await expect(s.read()).resolves.toBe("");
    }, 180_000);

    it("opens the app and reads a file while a site is slow, and asks no other site meanwhile", async () => {
      // One turn for everything: a page that is downloaded has none. The second
      // link waits as long as the test may take.
      const s = await server({ atOnce: 1, room: { readerWaitMs: 170_000 } });
      const dir = mkdtempSync(path.join(tmpdir(), "pg-slow-"));
      const reader = path.join(dir, "reader.mjs");
      // Its site never answers. It says that it was asked.
      writeFileSync(
        reader,
        `import { writeFileSync } from "node:fs";
process.once("message", ({ url }) => writeFileSync(${JSON.stringify(dir)} + new URL(url).pathname, ""));
process.once("disconnect", () => process.exit());`
      );
      const asker = new AbortController();
      const links = ["/first", "/second"].map(
        async (at) =>
          await linkReader(reader, 120_000)(
            `https://example.com${at}`,
            ANY_DESTINATION,
            asker.signal
          )
      );
      await waitFor("the first site to be asked", () =>
        existsSync(path.join(dir, "first"))
      );
      const page = await s.page(dora, true);
      const opening = await page.call<Snapshot>("snapshot", {});
      expect(opening.you).toBe(dora.id);
      // As above: no text, and not refused.
      await expect(s.read()).resolves.toBe("");
      expect(existsSync(path.join(dir, "second"))).toBeFalsy();
      asker.abort();
      await expect(Promise.all(links)).resolves.toStrictEqual([
        undefined,
        undefined,
      ]);
    }, 180_000);

    it("makes the next call of a line that holds much wait until it left, and no other line's", async () => {
      const answered = vi.spyOn(
        // oxlint-disable-next-line no-unsafe-type-assertion -- the test looks at what the server answers, which the class keeps to itself
        PostgresChatPages.prototype as unknown as {
          answer: (who: Person, method: string) => Promise<unknown>;
        },
        "answer"
      );
      const asked = (): string[] =>
        answered.mock.calls
          .map(([, method]) => method)
          .filter((method) => method.startsWith("asked-by"));
      try {
        // One at a time: Dora's opening is read once Eva's is ready and with
        // the server, where it is far more than this ceiling for one line.
        const s = await server({ atOnce: 1, room: { lineBytes: MB } });
        const asleep = await s.sleeper(eva);
        const other = await s.page(dora, true);
        await other.call<Snapshot>("snapshot", {});
        await asleep.call("asked-by-the-full-line");
        const hers = await s.page(eva, true);
        await said(hers.call("asked-by-her-other-line"));
        await said(other.call("asked-by-someone-else"));
        await wait(2000);
        expect(asked()).toStrictEqual([
          "asked-by-her-other-line",
          "asked-by-someone-else",
        ]);

        void asleep.wake();
        await waitFor(
          "the call that waited",
          () => asked().includes("asked-by-the-full-line"),
          60_000
        );
      } finally {
        answered.mockRestore();
      }
    }, 180_000);

    it("makes one call more wait while as many run on its line as it has room for, and no other line's", async () => {
      const over = new Map<string, () => void>();
      const asked: string[] = [];
      const answered = vi
        .spyOn(
          // oxlint-disable-next-line no-unsafe-type-assertion -- as above
          PostgresChatPages.prototype as unknown as {
            answer: (who: Person, method: string) => Promise<unknown>;
          },
          "answer"
        )
        .mockImplementation(async (_who, method) => {
          asked.push(method);
          // oxlint-disable-next-line promise/avoid-new -- the test says when each call is answered
          await new Promise<void>((resolve) => {
            over.set(method, resolve);
          });
          return method;
        });
      try {
        // Nothing is unsent: only what the running calls may answer counts.
        const s = await server({ room: { callBytes: MB, lineBytes: 2 * MB } });
        const page = await s.page(dora, true);
        const other = await s.page(dora, true);
        const first = page.call("first");
        const second = page.call("second");
        await waitFor("two calls to run", () => asked.length === 2);
        const third = page.call("third");
        const elsewhere = other.call("elsewhere");
        await waitFor("the other line's call", () =>
          asked.includes("elsewhere")
        );
        await wait(500);
        expect(asked).not.toContain("third");

        over.get("first")?.();
        await expect(first).resolves.toBe("first");
        await waitFor("the call that waited", () => asked.includes("third"));
        for (const method of ["second", "third", "elsewhere"]) {
          over.get(method)?.();
        }
        await expect(
          Promise.all([second, third, elsewhere])
        ).resolves.toStrictEqual(["second", "third", "elsewhere"]);
      } finally {
        answered.mockRestore();
      }
    }, 60_000);

    it("tells a call that waited too long that it failed, in the same words, and a refusal that it isn't one", async () => {
      const over: (() => void)[] = [];
      const asked: string[] = [];
      const answered = vi
        .spyOn(
          // oxlint-disable-next-line no-unsafe-type-assertion -- as above
          PostgresChatPages.prototype as unknown as {
            answer: (who: Person, method: string) => Promise<unknown>;
          },
          "answer"
        )
        .mockImplementation(async (_who, method) => {
          asked.push(method);
          if (method === "refused") {
            throw new Refusal("Not yours to see.");
          }
          // oxlint-disable-next-line promise/avoid-new -- the test says when each call is answered
          await new Promise<void>((resolve) => {
            over.push(resolve);
          });
          return method;
        });
      try {
        const s = await server({
          room: { callBytes: MB, lineBytes: 2 * MB, lineWaitMs: 300 },
        });
        const page = await s.page(dora, true);
        const held = [page.call("first"), page.call("second")];
        await waitFor("two calls to run", () => asked.length === 2);
        const late = await failureOf(page.call("late"));
        expect(late).toMatchObject({ code: FAILED });
        expect(late).toHaveProperty(
          "message",
          L("server.postgresChat.couldntAnswerTryAgain")
        );
        expect(asked).not.toContain("late");
        for (const end of over) {
          end();
        }
        await expect(Promise.all(held)).resolves.toStrictEqual([
          "first",
          "second",
        ]);

        const refused = await failureOf(page.call("refused"));
        expect(refused).toHaveProperty("message", "Not yours to see.");
        expect(refused).not.toHaveProperty("code");
      } finally {
        answered.mockRestore();
      }
    }, 60_000);

    it("lets the next call of a line run after one that was refused, one that failed and one whose answer can't be written", async () => {
      // One call at a time: whatever keeps its place has the next one wait.
      const s = await server({
        room: { callBytes: MB, lineBytes: MB, lineWaitMs: 1000 },
      });
      s.register("wikiSchema", async () => {
        throw new Refusal("Not yours to see.");
      });
      s.register("wikiSources", async () => {
        throw new Error("The database went away.");
      });
      // JSON has no way to write it.
      s.register("wikiGitStatus", async () => ({ words: 1n }));
      s.register("wikiChanges", async () => "Its words");
      const page = await s.page(dora);
      const failed = {
        code: FAILED,
        message: L("server.postgresChat.couldntAnswerTryAgain"),
      };

      const refused = await failureOf(page.call("wikiSchema"));
      expect(refused).toHaveProperty("message", "Not yours to see.");
      await expect(page.call("wikiChanges")).resolves.toBe("Its words");
      await expect(page.call("wikiSources")).rejects.toMatchObject(failed);
      await expect(page.call("wikiChanges")).resolves.toBe("Its words");
      await expect(page.call("wikiGitStatus")).rejects.toMatchObject(failed);
      await expect(page.call("wikiChanges")).resolves.toBe("Its words");
      expect(s.logged()).toStrictEqual([
        "[server] postgres wikiSources failed: Error",
        "[server] postgres wikiGitStatus failed: TypeError",
      ]);
    }, 60_000);

    it("lets the next call of a line run once one the database doesn't answer ran long enough, and still answers that one", async () => {
      const s = await server({
        room: { callBytes: MB, callMs: 1000, lineBytes: MB },
      });
      const page = await s.page(owner);
      s.register("wikiChanges", async () => "Its words");
      const open = await hold();
      let came = false;
      const stuck = page
        .call("olderMessages", {
          before: Date.now() + 60_000,
          conversationId: FIXTURE.general,
        })
        .finally(() => {
          came = true;
        });
      await reads(1);
      await expect(page.call("wikiChanges")).resolves.toBe("Its words");
      expect(came).toBeFalsy();

      await open();
      await expect(stuck).resolves.toHaveProperty("messages");
    }, 60_000);

    it("lets no other call of a line run before the answer of one that ran is counted", async () => {
      // One call at a time, and an answer far over what the system takes for a
      // line nobody reads.
      const s = await server({
        room: { callBytes: MB, lineBytes: MB },
      });
      const large = randomBytes(12 * MB).toString("base64");
      const begun: string[] = [];
      s.register("wikiSchema", async () => {
        begun.push("large");
        return large;
      });
      s.register("wikiChanges", async () => {
        begun.push("next");
        return "Its words";
      });
      const asleep = await s.sleeper(dora);
      await asleep.call("wikiSchema");
      await asleep.call("wikiChanges");
      await waitFor("the large answer", () => begun.includes("large"));
      await wait(3000);
      expect(begun).toStrictEqual(["large"]);

      void asleep.wake();
      await waitFor("the call that waited", () => begun.includes("next"));
    }, 60_000);

    it("never answers a call that waited when its line closes", async () => {
      const answered = vi.spyOn(
        // oxlint-disable-next-line no-unsafe-type-assertion -- as above
        PostgresChatPages.prototype as unknown as {
          answer: (who: Person, method: string) => Promise<unknown>;
        },
        "answer"
      );
      try {
        const s = await server({ atOnce: 1, room: { lineBytes: MB } });
        const asleep = await s.sleeper(eva);
        const other = await s.page(dora, true);
        await other.call<Snapshot>("snapshot", {});
        await asleep.call("asked-by-the-full-line");
        // Closing lets go of everything the line held, all at once.
        asleep.leave();
        await wait(3000);
        expect(
          answered.mock.calls.filter(([, method]) =>
            method.startsWith("asked-by")
          )
        ).toStrictEqual([]);
      } finally {
        answered.mockRestore();
      }
    }, 180_000);

    it("runs the removal of a device at once on a line that holds much", async () => {
      const answered = vi.spyOn(
        // oxlint-disable-next-line no-unsafe-type-assertion -- as above
        PostgresChatPages.prototype as unknown as {
          answer: (who: Person, method: string) => Promise<unknown>;
        },
        "answer"
      );
      try {
        const s = await server({ atOnce: 1, room: { lineBytes: MB } });
        const asleep = await s.sleeper(eva);
        const other = await s.page(dora, true);
        await other.call<Snapshot>("snapshot", {});
        await asleep.call("asked-by-the-full-line");
        await asleep.call("removeDevice");
        await waitFor("the removal", () =>
          answered.mock.calls.some(([, method]) => method === "removeDevice")
        );
        expect(
          answered.mock.calls.filter(([, method]) =>
            method.startsWith("asked-by")
          )
        ).toStrictEqual([]);
      } finally {
        answered.mockRestore();
      }
    }, 180_000);

    it("ends a line whose waiting calls came with more than a line may hold for them", async () => {
      const answered = vi.spyOn(
        // oxlint-disable-next-line no-unsafe-type-assertion -- as above
        PostgresChatPages.prototype as unknown as {
          answer: (who: Person, method: string) => Promise<unknown>;
        },
        "answer"
      );
      try {
        const s = await server({
          atOnce: 1,
          room: { lineBytes: MB, lineWaitingBytes: 1024 },
        });
        const asleep = await s.sleeper(eva);
        const other = await s.page(dora, true);
        await other.call<Snapshot>("snapshot", {});
        const held = "x".repeat(600);
        await asleep.call("asked-by-the-full-line-first", { held });
        await asleep.call("asked-by-the-full-line-second", { held });
        const line = await Promise.race([
          asleep.wake().then(() => "ended"),
          wait(20_000).then(() => "still open"),
        ]);
        expect(line).toBe("ended");
        expect(
          answered.mock.calls.filter(([, method]) =>
            method.startsWith("asked-by")
          )
        ).toStrictEqual([]);
      } finally {
        answered.mockRestore();
      }
    }, 180_000);

    it("ends a line that holds much and keeps calling, with none of its calls answered", async () => {
      const answered = vi.spyOn(
        // oxlint-disable-next-line no-unsafe-type-assertion -- as above
        PostgresChatPages.prototype as unknown as {
          answer: (who: Person, method: string) => Promise<unknown>;
        },
        "answer"
      );
      try {
        const s = await server({
          atOnce: 1,
          room: { lineBytes: MB, lineCalls: 2 },
        });
        const asleep = await s.sleeper(eva);
        const other = await s.page(dora, true);
        await other.call<Snapshot>("snapshot", {});
        // Two wait, and the third is one too many.
        for (const nth of ["first", "second", "third"]) {
          await asleep.call(`asked-by-the-full-line-${nth}`);
        }
        const line = await Promise.race([
          asleep.wake().then(() => "ended"),
          wait(20_000).then(() => "still open"),
        ]);
        expect(line).toBe("ended");
        expect(
          answered.mock.calls.filter(([, method]) =>
            method.startsWith("asked-by")
          )
        ).toStrictEqual([]);
      } finally {
        answered.mockRestore();
      }
    }, 180_000);

    it("ends a sleeping line sooner when its own person's next opening waits on it", async () => {
      // Left alone the sleeping line would stay ten minutes.
      const s = await server({
        atOnce: 1,
        room: {
          hardBytes: 1024 * MB,
          softBytes: 24 * MB,
          stallHeldMs: 200,
          stallMs: 600_000,
        },
      });
      await s.sleeper(eva);
      const hers = await s.line(eva);
      await hers.ask();
      // Nobody leaves: the line that takes nothing is ended, and hers follows.
      await waitFor("her own opening", () => hers.taken() > 20 * MB, 150_000);
      expect(hers.taken()).toBeGreaterThan(20 * MB);
    }, 180_000);

    it("reads one opening at a time for one person, whatever is free", async () => {
      const s = await server({ atOnce: 2 });
      const open = await hold();
      const pages = [await s.page(member, true), await s.page(member, true)];
      const asked = pages.map(
        async (page) => await page.call<Snapshot>("snapshot", {})
      );
      await reads(1);
      await expect(mostRead()).resolves.toBe(1);

      await open();
      const openings = await Promise.all(asked);
      expect(openings.map((o) => o.you)).toStrictEqual([member.id, member.id]);
    }, 60_000);

    it("tells a line whose opening waits that it waits, in place of the beat", async () => {
      const s = await server({ atOnce: 1, beatMs: 40 });
      const open = await hold();
      const first = await s.line(owner);
      await first.ask();
      await reads(1);
      const second = await s.line(member);
      await second.ask();
      await waitFor("the second line hearing that it waits", () =>
        second.heard().includes("event: wait\n")
      );
      // The one being read is on its way: it hears the beat a page counts.
      await waitFor("the first line's beat", () =>
        first.heard().includes("event: ping\n")
      );
      expect(first.heard()).not.toContain("event: wait\n");

      await open();
      await waitFor("the second line's opening", () =>
        second.heard().includes('data: {"id":1,"result"')
      );
      const after = second.heard().length;
      await waitFor("a beat after it", () =>
        second.heard().slice(after).includes("event: ping\n")
      );
      expect(second.heard().slice(after)).not.toContain("event: wait\n");
    }, 60_000);

    it("ends a phone app's line that waits too long, and keeps the place of its person", async () => {
      const s = await server({ atOnce: 1, phoneWaitMs: 1500 });
      await hold();
      const first = await s.line(owner, PAGE);
      await first.ask();
      await reads(1);
      const phone = await s.line(member, PHONE);
      await phone.ask();
      const behind = await s.line(caio, PAGE);
      await behind.ask();

      // Before the app gives up by itself: it comes back on a new line and asks again.
      await waitFor("the end of the phone's line", () => phone.ended());
      expect(phone.heard()).not.toContain('"id":1');
      const back = await s.line(member, PHONE);
      await back.ask();
      // The one being read fails, and the turn is the phone's again, not Caio's, who asked before it came back.
      await sql.query(`SELECT pg_cancel_backend(l.pid) ${WAITING}`);
      await waitFor("the first line's answer", () =>
        first.heard().includes('"id":1')
      );
      await reads(1);
      await sql.query(`SELECT pg_cancel_backend(l.pid) ${WAITING}`);
      await waitFor("the phone's answer", () =>
        back.heard().includes('"id":1')
      );
      expect(behind.heard()).not.toContain('"id":1');
      // A page is told to wait instead, however long it takes.
      expect(behind.ended()).toBeFalsy();
    }, 60_000);

    it("never cuts short the opening a phone app is being read, though it asked again meanwhile", async () => {
      const s = await server({ atOnce: 1, phoneWaitMs: 500 });
      const open = await hold();
      const phone = await s.line(member, PHONE);
      await phone.ask();
      await reads(1);
      // Asked again while the first is read: longer than any call may wait in line.
      await phone.ask(2);
      await wait(1500);
      expect(phone.ended()).toBeFalsy();

      await open();
      await waitFor("the opening that was being read", () =>
        phone.heard().includes('data: {"id":1,"result"')
      );
    }, 60_000);

    it("keeps one opening for a line: the newest call takes its place, and nothing is read beside it", async () => {
      const s = await server({ atOnce: 2 });
      const boss = await s.page(owner);
      const open = await hold();
      const busy = await s.page(caio, true);
      const ahead = busy.call<Snapshot>("snapshot", {});
      const other = await s.page(dora, true);
      const beside = other.call<Snapshot>("snapshot", {});
      await reads(2);

      // In line: the first call is told to try again, and the second has its place.
      const page = await s.page(member, true);
      const refused = said(page.call<Snapshot>("snapshot", {}));
      await wait(100);
      const newest = page.call<Snapshot>("snapshot", {});
      await expect(refused).resolves.toBe(
        L("server.postgresChat.couldntAnswerTryAgain")
      );
      // Being read: a new call for that line is read after it, never with it.
      const again = busy.call<Snapshot>("snapshot", {});
      await expect(mostRead()).resolves.toBe(2);
      const words = "said while an opening waited";
      await boss.call("sendMessage", {
        conversationId: FIXTURE.general,
        text: words,
      });

      await open();
      const openings = await Promise.all([ahead, beside, newest, again]);
      expect(openings.map((o) => o.you)).toStrictEqual([
        caio.id,
        dora.id,
        member.id,
        caio.id,
      ]);
      // What happened meanwhile reaches the page once, after its opening.
      await waitFor("the message said meanwhile", () =>
        page.events().some((e) => e.type === "message")
      );
      expect(
        page
          .events()
          .filter((e) => e.type === "message" && e.message.text === words)
      ).toHaveLength(1);
    }, 60_000);

    it("reads nothing for a page that left while its opening waited", async () => {
      const s = await server({ atOnce: 1 });
      await hold();
      const first = await s.page(owner, true);
      const asked = first.call<Snapshot>("snapshot", {});
      await reads(1);
      const gone = await s.page(member, true);
      await s.ask(gone, member);
      await expect(mostRead()).resolves.toBe(1);
      gone.close();
      await waitFor("the line's end", () => gone.ended());
      await wait(200);

      // The first one fails: the turn passes to a line that is no longer there.
      await sql.query(`SELECT pg_cancel_backend(l.pid) ${WAITING}`);
      await expect(asked).rejects.toThrow(
        L("server.postgresChat.couldntAnswerTryAgain")
      );
      await expect(mostRead()).resolves.toBe(0);
    }, 60_000);

    it("reads nothing, and reports no failure, for openings in line when the server stops", async () => {
      const s = await server({ atOnce: 1 });
      const open = await hold();
      const first = await s.page(owner, true);
      await s.ask(first, owner);
      await reads(1);
      const next = await s.page(member, true);
      await s.ask(next, member);
      await expect(mostRead()).resolves.toBe(1);

      const stopped = s.stop();
      await open();
      await stopped;
      await expect(mostRead()).resolves.toBe(0);
      expect(s.logged()).toStrictEqual([]);
    }, 60_000);

    it("sends the answer of a call that still runs when the server stops, and ends its line in a while without one", async () => {
      const s = await server();
      const goOn = new EventTarget();
      let begun = 0;
      const answering =
        (when: string): PostgresMethod =>
        async () => {
          begun += 1;
          await once(goOn, when);
          return "Its words";
        };
      s.register("wikiSchema", answering("soon"));
      s.register("wikiSources", answering("late"));
      const idle = await s.page(owner);
      const told = await s.page(member);
      const kept = await s.sleeper(caio);
      const answer = told.call("wikiSchema");
      await kept.call("wikiSources");
      await waitFor("both calls", () => begun === 2);
      let left = false;
      const leaves = async (): Promise<void> => {
        await kept.wake();
        left = true;
      };
      const gone = leaves();

      const stopped = s.stop();
      await waitFor("the end of the line with no call", () => idle.ended());
      expect(told.ended()).toBeFalsy();
      goOn.dispatchEvent(new Event("soon"));
      await expect(answer).resolves.toBe("Its words");
      // With it, and not when the time of the other is up.
      await waitFor("the end of its line", () => told.ended(), 1000);
      expect(left).toBeFalsy();
      await gone;
      goOn.dispatchEvent(new Event("late"));
      await stopped;
      expect(s.logged()).toStrictEqual([]);
    }, 60_000);

    it("sends the answer of a call that ran longer than it counts when the server stops", async () => {
      const s = await server({ room: { callMs: 100 } });
      const goOn = new EventTarget();
      let begun = false;
      s.register("wikiSchema", async () => {
        begun = true;
        await once(goOn, "soon");
        return "Its words";
      });
      const page = await s.page(member);
      const answer = page.call("wikiSchema");
      await waitFor("the call", () => begun);
      await wait(500);

      const stopped = s.stop();
      goOn.dispatchEvent(new Event("soon"));
      await expect(answer).resolves.toBe("Its words");
      await stopped;
    }, 60_000);

    it("sends no opening on a line kept for an answer when the server stops", async () => {
      const s = await server();
      const goOn = new EventTarget();
      let begun = false;
      s.register("wikiSchema", async () => {
        begun = true;
        await once(goOn, "answer");
        return "Its words";
      });
      const open = await hold();
      const line = await s.line(member);
      await line.ask(1);
      await reads(1);
      await line.ask(2, "wikiSchema");
      await waitFor("the call", () => begun);

      const stopped = s.stop();
      await open();
      await reads(0);
      // Long enough for the opening to be written, were it sent.
      await wait(200);
      goOn.dispatchEvent(new Event("answer"));
      await waitFor("the line's end", () => line.ended());
      await stopped;
      expect(line.heard()).toContain('data: {"id":2,"result":"Its words"}');
      expect(line.heard()).not.toContain('"id":1');
    }, 60_000);

    it("gives the turn to the next page when an opening fails", async () => {
      const s = await server({ atOnce: 1 });
      const open = await hold();
      const first = await s.page(owner, true);
      const failed = first.call<Snapshot>("snapshot", {});
      await reads(1);
      const next = await s.page(member, true);
      const asked = next.call<Snapshot>("snapshot", {});
      await expect(mostRead()).resolves.toBe(1);

      await sql.query(`SELECT pg_cancel_backend(l.pid) ${WAITING}`);
      await expect(failed).rejects.toThrow(
        L("server.postgresChat.couldntAnswerTryAgain")
      );
      await reads(1);
      await open();
      const opening = await asked;
      expect(opening.you).toBe(member.id);
    }, 60_000);

    it("marks an opening that failed in a way that may pass, and no refusal", async () => {
      const s = await server();
      const open = await hold();
      const line = await s.line(owner);
      await line.ask();
      await reads(1);
      await sql.query(`SELECT pg_cancel_backend(l.pid) ${WAITING}`);
      const again = L("server.postgresChat.couldntAnswerTryAgain");
      await waitFor("the failure", () => line.heard().includes(again));
      expect(line.heard()).toContain(
        `data: {"id":1,"error":"${again}","passing":true}\n\n`
      );

      const refused = await s.line(removed);
      await refused.ask();
      const no = L("core.people.thatPersonIsNoLongerHere");
      await waitFor("the refusal", () => refused.heard().includes(no));
      expect(refused.heard()).toContain(`data: {"id":1,"error":"${no}"}\n\n`);
      await open();
    }, 60_000);

    it("lets the next page in when an opening keeps its turn too long", async () => {
      const s = await server({ atOnce: 1, turnMs: 300 });
      const open = await hold();
      const stuck = await s.page(owner, true);
      const slow = stuck.call<Snapshot>("snapshot", {});
      await reads(1);
      const next = await s.page(member, true);
      const asked = next.call<Snapshot>("snapshot", {});
      // The first is still being read: the second joins it once the limit passed.
      await reads(2);

      await open();
      const openings = await Promise.all([slow, asked]);
      expect(openings.map((o) => o.you)).toStrictEqual([owner.id, member.id]);
    }, 60_000);

    it("never shows a channel its person was taken out of while the opening waited", async () => {
      const s = await server({ atOnce: 1 });
      const boss = await s.page(owner);
      const words = "only for whoever is in the room";
      const room = await boss.call<string>("createChannel", {
        name: "room",
        people: [owner.id, member.id],
      });
      await boss.call("sendMessage", { conversationId: room, text: words });
      const before = await s.page(member);
      const seen = await before.call<Snapshot>("snapshot", {});
      expect(seen.conversations.map((c) => c.id)).toContain(room);

      const open = await hold();
      const first = await s.page(caio, true);
      const ahead = first.call<Snapshot>("snapshot", {});
      await reads(1);
      const late = await s.page(member, true);
      const asked = late.call<Snapshot>("snapshot", {});
      // In line, not in the database: what it reads, it reads after the change below.
      await expect(mostRead()).resolves.toBe(1);
      await boss.call("setChannelPeople", { id: room, people: [owner.id] });

      await open();
      await ahead;
      const opening = await asked;
      expect(opening.you).toBe(member.id);
      expect(opening.conversations.map((c) => c.id)).not.toContain(room);
      expect(JSON.stringify(opening)).not.toContain(words);
    }, 60_000);

    it("reads one large page or thread at a time, whoever asks, with a turn left for the openings, and each comes whole", async () => {
      const s = await server({ room: PAGES });
      const lines = [
        await s.page(dora),
        await s.page(caio),
        await s.page(member),
      ] as const;
      const opens = await s.page(owner, true);
      const { chat } = s;
      const whole = [
        await chat.olderMessages(dora, pageOf("conversation-long")),
        await chat.threadMessages(caio, { rootId: "long-1" }),
        await chat.olderMessages(member, pageOf("conversation-long", "long-2")),
      ];
      const open = await hold();
      const asked = [
        lines[0].call("olderMessages", pageOf("conversation-long")),
        lines[1].call("threadMessages", { rootId: "long-1" }),
        lines[2].call("olderMessages", pageOf("conversation-long", "long-2")),
      ];
      await reads(1);
      await expect(mostRead()).resolves.toBe(1);
      const opening = opens.call<Snapshot>("snapshot", {});
      await reads(2);

      await open();
      await expect(Promise.all(asked)).resolves.toStrictEqual(whole);
      await expect(opening).resolves.toHaveProperty("you", owner.id);
      expect(s.logged()).toStrictEqual([]);
    }, 60_000);

    it("reads an ordinary page at once while a large one has its turn", async () => {
      const s = await server({ room: PAGES });
      const large = await s.page(dora);
      const other = await s.page(caio);
      const open = await hold();
      const first = large.call("olderMessages", pageOf("conversation-long"));
      await reads(1);
      const second = other.call("olderMessages", pageOf("conversation-short"));
      await reads(2);
      await open();
      await expect(first).resolves.toHaveProperty("messages.length", 3);
      await expect(second).resolves.toHaveProperty("messages.length", 1);
    }, 60_000);

    it("gives another person a turn before more pages from the current reader", async () => {
      const s = await server({ room: PAGES });
      const first = await s.page(dora);
      const second = await s.page(dora);
      const third = await s.page(caio);
      const queued: string[] = [];
      const admitted: string[] = [];
      const original = s.chat.olderMessages.bind(s.chat);
      const spy = vi.spyOn(s.chat, "olderMessages");
      spy.mockImplementation(async (who, params, large) => {
        if (large === undefined) {
          return await original(who, params);
        }
        return await original(who, params, {
          ...large,
          wait: async (bytes) => {
            queued.push(who.id);
            await large.wait(bytes);
            admitted.push(who.id);
          },
        });
      });
      try {
        const open = await hold();
        const params = pageOf("conversation-long");
        const holding = first.call("olderMessages", params);
        await reads(1);
        const same = second.call("olderMessages", params);
        await expect.poll(() => queued).toStrictEqual([dora.id, dora.id]);
        const other = third.call("olderMessages", params);
        await expect
          .poll(() => queued)
          .toStrictEqual([dora.id, dora.id, caio.id]);
        await open();
        await Promise.all([holding, same, other]);
        expect(admitted).toStrictEqual([dora.id, caio.id, dora.id]);
      } finally {
        spy.mockRestore();
      }
    }, 60_000);

    it("reads no file beside a large page", async () => {
      const s = await server({ room: { ...PAGES, readerWaitMs: 1000 } });
      const page = await s.page(dora);
      const open = await hold();
      const large = page.call("olderMessages", pageOf("conversation-long"));
      await reads(1);
      await expect(s.read()).rejects.toThrow(
        L("core.postgresDocuments.readersBusy")
      );
      await open();
      await large;
      // As above: no text, and not refused.
      await expect(s.read()).resolves.toBe("");
    }, 60_000);

    it("tells whoever waited too long for a large page to try again, counted from when they asked, and reads it the next time", async () => {
      // One call at a time on a line: the page first waits for that.
      const s = await server({
        room: { ...PAGES, lineBytes: 2000, lineWaitMs: 5000 },
      });
      s.register("wikiChanges", async () => {
        await wait(4000);
        return "Its words";
      });
      const first = await s.page(dora);
      const second = await s.page(caio);
      const open = await hold();
      const large = first.call("olderMessages", pageOf("conversation-long"));
      await reads(1);
      const began = Date.now();
      const slow = second.call("wikiChanges");
      const late = await failureOf(
        second.call("threadMessages", { rootId: "long-1" })
      );
      const took = Date.now() - began;
      expect(late).toMatchObject(AGAIN);
      expect(took).toBeGreaterThan(4500);
      expect(took).toBeLessThan(8000);
      await expect(slow).resolves.toBe("Its words");
      expect(s.logged()).toStrictEqual([
        "[server] postgres threadMessages failed: Error",
      ]);

      await open();
      await large;
      await expect(
        second.call("threadMessages", { rootId: "long-1" })
      ).resolves.toHaveLength(2);
    }, 60_000);

    it("reads no large page while more than the readers' limit is unsent, and ordinary ones as ever", async () => {
      // Nothing is unsent, which is already at this limit.
      const s = await server({
        room: { ...PAGES, lineWaitMs: 500, readersBelowBytes: 0 },
      });
      const page = await s.page(dora);
      await expect(
        page.call("olderMessages", pageOf("conversation-long"))
      ).rejects.toMatchObject(AGAIN);
      await expect(
        page.call("olderMessages", pageOf("conversation-short"))
      ).resolves.toHaveProperty("messages.length", 1);
    }, 60_000);

    it("lets the next large page in when one keeps its turn too long, and passes over whoever left", async () => {
      const s = await server({ room: PAGES, turnMs: 3000 });
      const [first, leaves, next] = [
        await s.page(dora),
        await s.page(caio),
        await s.page(member),
      ];
      const open = await hold();
      const params = pageOf("conversation-long");
      const stuck = first.call("olderMessages", params);
      await reads(1);
      void said(leaves.call("olderMessages", params));
      await wait(300);
      leaves.close();
      await wait(300);
      const asked = next.call("olderMessages", params);
      await expect(mostRead()).resolves.toBe(1);
      // The first is still being read. Only one joins it.
      await reads(2);
      await expect(mostRead()).resolves.toBe(2);

      await open();
      await expect(stuck).resolves.toHaveProperty("messages.length", 3);
      await expect(asked).resolves.toHaveProperty("messages.length", 3);
      expect(s.logged()).toStrictEqual([]);
    }, 60_000);

    it("never shows a large page of a channel its person was taken out of while it waited", async () => {
      const s = await server({ room: PAGES });
      const boss = await s.page(owner);
      const room = await boss.call<string>("createChannel", {
        name: "pages",
        people: [owner.id, member.id],
      });
      await boss.call("sendMessage", {
        conversationId: room,
        text: "only for whoever is in the room ".repeat(100),
      });
      const ahead = await s.page(dora);
      const theirs = await s.page(member);
      const open = await hold();
      const first = ahead.call("olderMessages", pageOf("conversation-long"));
      await reads(1);
      const asked = failureOf(theirs.call("olderMessages", pageOf(room)));
      // It weighed the page while they were still in.
      await wait(500);
      await boss.call("setChannelPeople", { id: room, people: [owner.id] });
      await open();
      await first;
      const refused = await asked;
      expect(refused).toHaveProperty(
        "message",
        L("core.people.thatConversationBelongsTo")
      );
      expect(refused).not.toHaveProperty("code");
    }, 60_000);

    it("keeps a small page readable when its reader leaves another channel", async () => {
      const s = await server({ room: PAGES });
      const boss = await s.page(owner);
      const room = await boss.call<string>("createChannel", {
        name: "other channel",
        people: [owner.id, member.id],
      });
      const page = await s.page(member);
      const open = await hold();
      const asked = page.call("olderMessages", pageOf("conversation-short"));
      await reads(1);
      await boss.call("setChannelPeople", { id: room, people: [owner.id] });
      await open();
      await expect(asked).resolves.toMatchObject({
        messages: [{ id: "short-1" }],
        since: 0,
      });
    }, 60_000);

    it("keeps a large thread readable across a roster refresh and returns its turn", async () => {
      const s = await server({ room: PAGES });
      const page = await s.page(member);
      const open = await hold();
      const asked = page.call("threadMessages", { rootId: "long-1" });
      await reads(1);
      await s.peopleChanged();
      await open();
      await expect(asked).resolves.toMatchObject([
        { id: "long-1" },
        { id: "long-2" },
      ]);
      await expect(s.read()).resolves.toBe("");
    }, 60_000);

    it("stops rereading history when the roster keeps changing", async () => {
      const s = await server({ room: PAGES });
      const page = await s.page(member);
      const read = s.chat.olderMessages.bind(s.chat);
      const spy = vi.spyOn(s.chat, "olderMessages");
      spy.mockImplementation(async (...args) => {
        const result = await read(...args);
        if (spy.mock.calls.length <= 5) {
          await s.peopleChanged();
        }
        return result;
      });
      try {
        await expect(
          page.call("olderMessages", pageOf("conversation-short"))
        ).rejects.toMatchObject(AGAIN);
        expect(spy).toHaveBeenCalledTimes(5);
      } finally {
        spy.mockRestore();
      }
    }, 60_000);

    it("lets no history answer out if access changed after its read started", async () => {
      const s = await server({ room: PAGES });
      const boss = await s.page(owner);
      const room = await boss.call<string>("createChannel", {
        name: "history access",
        people: [owner.id, member.id],
      });
      await boss.call("sendMessage", {
        conversationId: room,
        text: "examples for the channel ".repeat(100),
      });
      const theirs = await s.page(member);
      const open = await hold();
      const asked = failureOf(theirs.call("olderMessages", pageOf(room)));
      await reads(1);
      await boss.call("setChannelPeople", { id: room, people: [owner.id] });
      await open();
      await expect(asked).resolves.toMatchObject(AGAIN);
      expect(s.logged()).toStrictEqual([]);
    }, 60_000);

    it("does not keep a server that stops waiting for a large page's turn", async () => {
      const s = await server({ room: PAGES });
      const first = await s.page(dora);
      const second = await s.page(caio);
      const open = await hold();
      const large = first.call("olderMessages", pageOf("conversation-long"));
      await reads(1);
      const waiting = failureOf(
        second.call("olderMessages", pageOf("conversation-long"))
      );
      await wait(500);
      const began = Date.now();
      const stopping = s.stop();
      await expect(waiting).resolves.toMatchObject(AGAIN);
      expect(Date.now() - began).toBeLessThan(5000);
      await open();
      await large;
      await stopping;
    }, 60_000);
  }
);
