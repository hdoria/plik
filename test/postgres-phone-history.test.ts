// The older messages of a conversation, on the Android app's own Store and Link against the real server and a real
// PostgreSQL: what was edited, deleted or gone while the phone had no line is there as the server has it once it is back.
// The iPhone's Store reads the same pages, and its Core goes through one of these on a Mac, with IPHONE_PROOF=1. Only with
// POSTGRES_PROOF=1.
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { Pool } from "pg";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { hashSecret } from "../src/core/people-rules";
import { PostgresPeople } from "../src/core/postgres/people";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { serveMessageEdits } from "../src/server/postgres-message-edits";
import { iphone, isMac } from "./helpers/iphone-core";
import { lossyLine } from "./helpers/lossy-line";
import { phoneApp } from "./helpers/phone-app";
import type { PhoneApp, PhoneLink, PhoneStore } from "./helpers/phone-app";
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
const SOON = { interval: 50, timeout: 20_000 };
const CHAT = FIXTURE.general;
/** A long conversation: only the last hundred come with the opening. */
const LONG = "conversation-long";

const isLink = (link: unknown): link is PhoneLink =>
  typeof link === "object" && link !== null && "call" in link;

/** How many messages an answer brought: a page, or a thread. */
const howMany = (answer: unknown): number => {
  if (typeof answer === "object" && answer !== null && "messages" in answer) {
    return howMany(answer.messages);
  }
  return Array.isArray(answer) ? answer.length : 0;
};

const nothing = (): void => {
  // Nobody is told.
};

describe.skipIf(!PROOF)("the older messages on a phone", () => {
  let root = "";
  let sql: Pool;
  let pool: Pool;
  let pages: PostgresChatPages;
  let http: Server;
  let phone: PhoneApp;
  let origin = "";
  /** The key of the phone that has no line now. */
  let cut: string | null = null;
  /** When it tried to open one meanwhile, in milliseconds. */
  let tries: number[] = [];
  const stores: PhoneStore[] = [];
  const keys = new Map<PhoneStore, string>();

  const signedIn = async (through = origin): Promise<PhoneStore> => {
    const key = `p_${randomBytes(32).toString("base64url")}`;
    await sql.query(
      "INSERT INTO person_keys (hash, person_id, label, created_at) VALUES ($1, $2, 'phone', $3)",
      [hashSecret(key), FIXTURE.owner, Date.now()]
    );
    const store = new phone.Store(
      { id: randomUUID(), origin: through, pin: null },
      key
    );
    stores.push(store);
    keys.set(store, key);
    store.start();
    await vi.waitUntil(() => store.phase === "live", SOON);
    return store;
  };

  beforeAll(async () => {
    phone = await phoneApp();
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
    pages = new PostgresChatPages(pool, revocationsOf(alpha), {
      installation: { name: "Pomar" },
      log: nothing,
    });
    serveMessageEdits(pages, pool);
    await pages.start();
    http = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const key = /tucano=(?<key>[^;]+)/u.exec(req.headers.cookie ?? "")?.groups
        ?.key;
      if (key !== undefined && key === cut) {
        if (url.pathname === "/events") {
          tries.push(performance.now());
        }
        req.socket.destroy();
        return;
      }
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
    const address = http.address();
    if (address === null || typeof address === "string") {
      throw new Error("The server has no port");
    }
    origin = `http://127.0.0.1:${address.port}`;
    // Enough for the opening to leave some behind, and a thread among the first ones.
    await sql.query(
      `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at)
       SELECT 'old-' || n, $1, 'person', $2, 'words ' || n, 1000 + n * 10 FROM generate_series(1, 450) n`,
      [CHAT, FIXTURE.owner]
    );
    await sql.query(
      `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at, thread_id)
       SELECT 'reply-' || n, $1, 'person', $2, 'reply ' || n, 1000 + 20 * 10 + n, 'old-20' FROM generate_series(1, 2) n`,
      [CHAT, FIXTURE.owner]
    );
    await sql.query(
      "INSERT INTO conversations (id, kind, name, created_by, created_at) VALUES ($1, 'channel', 'long', $2, 1)",
      [LONG, FIXTURE.owner]
    );
    await sql.query(
      `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at)
       SELECT 'far-' || n, $1, 'person', $2, 'words ' || n, 1000 + n * 10 FROM generate_series(1, 3000) n`,
      [LONG, FIXTURE.owner]
    );
    // An old thread, and enough newer replies for the opening to leave it behind.
    await sql.query(
      `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at, thread_id)
       SELECT 'far-reply-' || n, $1, 'person', $2, 'reply ' || n, 2000 + n, 'far-100' FROM generate_series(1, 2) n
       UNION ALL
       SELECT 'near-reply-' || n, $1, 'person', $2, 'reply ' || n, 40000 + n, 'far-2990' FROM generate_series(1, 120) n`,
      [LONG, FIXTURE.owner]
    );
  }, 300_000);

  afterAll(async () => {
    for (const store of stores) {
      store.stop();
    }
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

  /** While the phone has no line, someone does this elsewhere. */
  const away = async (
    store: PhoneStore,
    change: () => Promise<void>
  ): Promise<void> => {
    cut = keys.get(store) ?? null;
    http.closeAllConnections();
    await vi.waitUntil(() => store.phase !== "live", SOON);
    await change();
    cut = null;
    await vi.waitUntil(() => store.phase === "live", SOON);
  };

  it("are as the server has them once the line is back", async () => {
    const [store, other] = [await signedIn(), await signedIn()];
    expect(store.messageById("old-2")).toBeNull();
    while (store.messageById("old-1") === null) {
      // oxlint-disable-next-line no-await-in-loop -- each page starts where the one before it ended
      await expect(store.loadOlder(CHAT)).resolves.toBeTruthy();
    }
    const before = store.messages.size;
    expect(store.messageById("reply-1")?.text).toBe("reply 1");

    await away(store, async () => {
      await vi.waitUntil(() => other.phase === "live", SOON);
      await other.request("editMessage", {
        messageId: "old-20",
        text: "better",
      });
      await other.request("editMessage", {
        messageId: "reply-2",
        text: "better too",
      });
      await other.request("deleteMessage", { messageId: "old-30" });
      await sql.query("DELETE FROM messages WHERE id = ANY($1)", [
        ["old-1", "old-40", "reply-1"],
      ]);
    });
    await vi.waitFor(() => {
      expect(store.messageById("old-20")?.text).toBe("better");
      expect(store.messageById("old-1")).toBeNull();
    }, SOON);
    expect(store.messageById("reply-2")?.text).toBe("better too");
    expect(store.messageById("old-30")?.text ?? "").not.toContain("words");
    expect(store.messageById("old-40")).toBeNull();
    expect(store.messageById("reply-1")).toBeNull();
    // Nothing else moved.
    expect(store.messages.size).toBeGreaterThanOrEqual(before - 4);
    expect(store.messageById("old-2")?.text).toBe("words 2");
    expect(store.messageById("old-150")?.text).toBe("words 150");
    expect(store.problem).toBeNull();
  }, 120_000);

  it("lose a reply deleted in the oldest thread there, with more before it", async () => {
    const readBack = async (): Promise<PhoneStore> => {
      const store = await signedIn();
      await expect(store.loadOlder(CHAT)).resolves.toBeTruthy();
      return store;
    };
    const first = await readBack();
    const [oldest] = [...first.messages.values()]
      .filter((m) => m.conversationId === CHAT && m.threadId === null)
      .toSorted((a, b) => a.at - b.at);
    if (oldest === undefined) {
      throw new Error("Nothing came");
    }
    await sql.query(
      `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at, thread_id)
       SELECT 'last-' || n, $1, 'person', $2, 'last ' || n, $3::bigint + n, $4 FROM generate_series(1, 2) n`,
      [CHAT, FIXTURE.owner, oldest.at, oldest.id]
    );
    const store = await readBack();
    expect(store.messageById("last-1")?.text).toBe("last 1");

    await away(store, async () => {
      await sql.query("DELETE FROM messages WHERE id = 'last-1'");
    });
    await vi.waitFor(() => {
      expect(store.messageById("last-1")).toBeNull();
    }, SOON);
    expect(store.messageById("last-2")?.text).toBe("last 2");
    expect(store.messageById(oldest.id)).not.toBeNull();
    expect(store.messageById("old-2")).toBeNull();
    expect(store.problem).toBeNull();
  }, 120_000);

  it("bring a thread asked for on its own, and the channel never takes its place", async () => {
    const store = await signedIn();
    // Written once the phone was in, so that the opening doesn't bring the thread already.
    await sql.query(
      `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at, thread_id)
       VALUES ('answer-60', $1, 'person', $2, 'answer 60', 1605, 'old-60')`,
      [CHAT, FIXTURE.owner]
    );
    const rows = (): string[] => store.rows(CHAT, "old-60").map(({ id }) => id);
    expect([rows(), store.threadStanding(CHAT, "old-60")]).toStrictEqual([
      [],
      "looking",
    ]);
    await expect(store.lookForThread(CHAT, "old-60")).resolves.toBe("here");
    expect(rows()).toStrictEqual(["old-60", "answer-60"]);
    await expect(store.lookForThread(CHAT, "nowhere")).resolves.toBe("gone");
    expect([store.rows(CHAT, "nowhere"), store.problem]).toStrictEqual([
      [],
      null,
    ]);
  }, 120_000);

  it("bring only what was here once the line is back: the pages, and the thread on its own", async () => {
    const [store, other] = [await signedIn(), await signedIn()];
    await expect(store.loadOlder(LONG)).resolves.toBeTruthy();
    await expect(store.lookForThread(LONG, "far-100")).resolves.toBe("here");
    const here = (): number =>
      [...store.messages.values()].filter((m) => m.conversationId === LONG)
        .length;
    // The opening, with its thread, the page and the thread.
    expect(here()).toBe(100 + 120 + 100 + 3);
    const link: unknown = Reflect.get(store, "link");
    if (!isLink(link)) {
      throw new TypeError("The phone has no link");
    }
    const call = vi.spyOn(link, "call");

    await away(store, async () => {
      await vi.waitUntil(() => other.phase === "live", SOON);
      for (const messageId of ["far-100", "far-reply-2", "far-2850"]) {
        // oxlint-disable-next-line no-await-in-loop -- as one person does it
        await other.request("editMessage", { messageId, text: "better" });
      }
      await sql.query("DELETE FROM messages WHERE id = ANY($1)", [
        ["far-reply-1", "far-2820"],
      ]);
    });
    const text = (id: string): string | undefined =>
      store.messageById(id)?.text;
    await vi.waitFor(() => {
      expect(["far-100", "far-reply-2", "far-2850"].map(text)).toStrictEqual([
        "better",
        "better",
        "better",
      ]);
    }, SOON);
    expect(["far-reply-1", "far-2820"].map(text)).toStrictEqual([
      undefined,
      undefined,
    ]);
    const read: [string, number][] = [];
    for (const [i, [method]] of call.mock.calls.entries()) {
      if (method === "olderMessages" || method === "threadMessages") {
        // oxlint-disable-next-line no-await-in-loop -- all of them were answered already
        read.push([method, howMany(await call.mock.results[i]?.value)]);
      }
    }
    // Asked for as one, they would bring all that lies between: 2,801 messages.
    expect(read).toStrictEqual([
      ["olderMessages", 99],
      ["threadMessages", 2],
    ]);
    expect([here(), store.problem]).toStrictEqual([321, null]);
    // What was never here still comes when it is scrolled to.
    await expect(store.loadOlder(LONG)).resolves.toBeTruthy();
    expect([text("far-2800"), text("far-2700")]).toStrictEqual([
      "words 2800",
      undefined,
    ]);
  }, 120_000);

  it("stay when the line falls again as they are read, and are read whole on the next one", async () => {
    const line = await lossyLine(origin);
    onTestFinished(async () => {
      cut = null;
      await line.close();
    });
    const store = await signedIn(line.origin);
    onTestFinished(() => {
      store.stop();
    });
    const other = await signedIn();
    for (const id of [CHAT, LONG]) {
      // oxlint-disable-next-line no-await-in-loop -- as one person does it
      await expect(store.loadOlder(id)).resolves.toBeTruthy();
    }
    const here = [...store.messages.keys()].toSorted();
    const reads = line.asked("olderMessages");
    const text = (): string | undefined => store.messageById("far-2840")?.text;

    cut = keys.get(store) ?? null;
    http.closeAllConnections();
    await vi.waitUntil(() => store.phase === "offline", SOON);
    await vi.waitUntil(() => other.phase === "live", SOON);
    await other.request("editMessage", {
      messageId: "far-2840",
      text: "said again",
    });
    line.lose("olderMessages", true);
    cut = null;
    await vi.waitUntil(() => line.lost() === 1, SOON);
    await vi.waitUntil(() => store.phase === "offline", SOON);
    // The one that was on its way, and no other after it.
    expect(line.asked("olderMessages") - reads).toBe(1);
    expect([...store.messages.keys()].toSorted()).toStrictEqual(here);
    expect([text(), store.problem]).toStrictEqual(["words 2840", null]);

    await line.up(phone.LineWait.LONGEST * 1000 + phone.Link.OPENING);
    await vi.waitUntil(() => text() === "said again", SOON);
    await vi.waitUntil(() => line.asked("olderMessages") - reads === 3, SOON);
    expect([...store.messages.keys()].toSorted()).toStrictEqual(here);
    expect([store.phase, store.problem]).toStrictEqual(["live", null]);
  }, 120_000);

  it("are as the server has them as soon as the person comes back, without waiting for the next try", async () => {
    const [store, other] = [await signedIn(), await signedIn()];
    onTestFinished(() => {
      cut = null;
    });
    tries = [];
    cut = keys.get(store) ?? null;
    http.closeAllConnections();
    await vi.waitUntil(() => other.phase === "live", SOON);
    // After 1, 2 and 4 seconds, the phone waits 8.
    await vi.waitUntil(() => tries.length === 3, SOON);
    store.pause();
    await other.request("editMessage", {
      messageId: "old-440",
      text: "while away",
    });
    await delay(1500);
    expect([store.phase, tries.length]).toStrictEqual(["offline", 3]);
    cut = null;
    const back = performance.now();
    store.resume();
    await vi.waitUntil(() => store.phase === "live", SOON);
    const took = performance.now() - back;
    expect(store.messageById("old-440")?.text).toBe("while away");
    // Of the 8 seconds, more than 6 were left. On a slow machine, the opening alone takes a while.
    expect(took).toBeLessThan(4000);
    expect(store.problem).toBeNull();
  }, 120_000);

  it.runIf(isMac && process.env.IPHONE_PROOF === "1")(
    "bring only what was here in the iPhone's Core too",
    async () => {
      const store = await signedIn();
      const said = await iphone("LiveReadAgainTests", {
        TUCANO_TEST_AGAIN: JSON.stringify({
          conversation: LONG,
          link: `${origin}/?token=${keys.get(store)}`,
          thread: "far-100",
        }),
      });
      expect(said).toContain("Test run with 1 test in 1 suite passed");
    },
    330_000
  );

  it("archives and brings back a thread across two live Android stores", async () => {
    const store = await signedIn();
    const other = await signedIn();
    const rootId = "old-448";
    await store.request("sendMessage", {
      conversationId: CHAT,
      text: "Phone reply",
      threadId: rootId,
    });
    await vi.waitUntil(() => other.rows(CHAT, rootId).length === 2, SOON);
    const rootOf = (screen: PhoneStore) => {
      const message = screen.messageById(rootId);
      if (!message) {
        throw new Error("No thread");
      }
      return message;
    };
    await store.archiveThread(rootOf(store), true);
    await vi.waitUntil(() => rootOf(other).threadArchivedAt !== null, SOON);
    expect(rootOf(store).threadArchivedAt).toBeGreaterThan(0);
    const [, reply] = other.rows(CHAT, rootId);
    expect(reply?.text).toBe("Phone reply");
    const hits = await other.request("searchMessages", { q: "Phone reply" });
    expect(hits).toMatchObject([{ messageId: reply?.id }]);
    await other.openHit(CHAT, reply?.id ?? "");
    expect(other.toOpen.map(({ route }) => route)).toStrictEqual([
      { kind: "thread", conversationId: CHAT, rootId },
    ]);
    await other.archiveThread(rootOf(other), false);
    await vi.waitUntil(() => rootOf(store).threadArchivedAt === null, SOON);
    await store.archiveThread(rootOf(store), true);
    await vi.waitUntil(() => rootOf(other).threadArchivedAt !== null, SOON);
    await other.request("sendMessage", {
      conversationId: CHAT,
      text: "Back again",
      threadId: rootId,
    });
    await vi.waitUntil(() => rootOf(store).threadArchivedAt === null, SOON);
    expect(store.rows(CHAT, rootId).at(-1)?.text).toBe("Back again");
    expect(store.problem).toBeNull();
  }, 60_000);

  it("take no reply that waited for a first message no longer there, and one taken back still does", async () => {
    const [store, other] = [await signedIn(), await signedIn()];
    const [gone, back] = ["old-450", "old-449"];
    await away(store, async () => {
      store.enqueue(CHAT, gone, "to nobody", { docs: [], images: [] }, null);
      store.enqueue(CHAT, back, "still said", { docs: [], images: [] }, null);
      await sql.query("DELETE FROM messages WHERE id = $1", [gone]);
      await vi.waitUntil(() => other.phase === "live", SOON);
      await other.request("deleteMessage", { messageId: back });
    });
    await vi.waitUntil(() => store.rows(CHAT, back).length === 2, SOON);
    expect(store.offline.pending.map((p) => [p.text, p.state])).toStrictEqual([
      ["to nobody", "failed"],
    ]);
    const { rows } = await sql.query<{ text: string; thread_id: string }>(
      "SELECT text, thread_id FROM messages WHERE text IN ('to nobody', 'still said')"
    );
    expect(rows).toStrictEqual([{ text: "still said", thread_id: back }]);
  }, 120_000);
});
