import { once } from "node:events";
import { existsSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { PostgresAdministration } from "../src/core/postgres/administration";
import { PostgresAiConnections } from "../src/core/postgres/ai-connections";
import { aiKeys } from "../src/core/postgres/ai-keys";
import { PostgresReports } from "../src/core/postgres/operations-reports";
import { PostgresWiki } from "../src/core/postgres/wiki";
import type { NewWikiChange } from "../src/core/postgres/wiki-changes";
import { due, proposedText } from "../src/core/postgres/wiki-reading-rules";
import { readForWiki } from "../src/core/postgres/wiki-readings";
import { WIKI_LIMITS } from "../src/core/postgres/wiki-rules";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { serveWikiCapture } from "../src/server/postgres-wiki-capture";
import { serveWikiChanges } from "../src/server/postgres-wiki-changes";
import type { Snapshot } from "../src/shared/rpc";
import type { Person, WikiChange } from "../src/shared/types";
import { noPrograms } from "./helpers/fake-claude";
import { openPage, waitFor } from "./helpers/postgres-page";
import type { Page } from "./helpers/postgres-page";
import {
  cleanProof,
  defaultRevocations,
  discardRevocations,
  FIXTURE,
  loadProof,
  prepareProof,
  restartProof,
  revocationsOf,
  startInstallation,
} from "./helpers/postgres-proof";
import type { ProofInstallation } from "./helpers/postgres-proof";

const { general, owner, member } = FIXTURE;

test("waits ten minutes since the last message unless twelve have arrived", () => {
  expect(due(0, 0, 600_000)).toBeFalsy();
  expect(due(11, 1, 600_000)).toBeFalsy();
  expect(due(1, 1, 600_001)).toBeTruthy();
  expect(due(12, 1, 1)).toBeTruthy();
});

test("discards broken, incomplete and empty answers", () => {
  const answer = { ok: true, text: "A decision", cut: false } as const;
  expect(proposedText(answer)).toBe("A decision");
  expect(proposedText({ ...answer, cut: true })).toBeUndefined();
  expect(
    proposedText({ ...answer, calls: [{ name: "wiki_read", arguments: "{}" }] })
  ).toBeUndefined();
  expect(proposedText({ ok: false, reason: "timeout" })).toBeUndefined();
  for (const text of [
    " SKIP ",
    " ",
    "---\nunsafe",
    "a".repeat(8001),
    "\u0000",
  ]) {
    expect(proposedText({ ...answer, text })).toBeUndefined();
  }
});

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "automatic proposals through the PostgreSQL server",
  () => {
    let root = "";
    let alpha: ProofInstallation;
    let pool: Pool;
    let ai: PostgresAiConnections;
    let boss: Page;
    let reader: Page;
    let stop: () => Promise<void>;
    let stopClock: () => Promise<void>;
    const calls: string[] = [];
    const proposals: NewWikiChange[] = [];
    let during: (() => Promise<void>) | undefined;
    let failures = 0;
    let status = 200;

    async function start(): Promise<void> {
      pool = await startInstallation(alpha);
      ai = new PostgresAiConnections(pool, {
        env: { TUCANO_OPENAI_API_KEY: "fixture-not-a-real-key-123456789" },
        keys: aiKeys(
          Buffer.from(alpha.secrets.serverKey, "base64"),
          alpha.identity.id
        ),
        programs: noPrograms(),
        transport: async (_url, { body }) => {
          calls.push(body);
          await during?.();
          return {
            status,
            json: async () =>
              await Promise.resolve({
                status: "completed",
                output: [
                  {
                    type: "message",
                    content: [
                      {
                        type: "output_text",
                        text:
                          calls.length === 1
                            ? "The release is Friday."
                            : "Meet at noon.",
                      },
                    ],
                  },
                ],
                usage: { total_tokens: 37 },
              }),
          };
        },
      });
      const pages = new PostgresChatPages(pool, revocationsOf(alpha), {
        installation: { name: "Garden" },
        agents: { service: ai },
      });
      serveWikiChanges(pages, pool);
      await pages.start();
      stopClock = await serveWikiCapture(
        pages,
        pool,
        ai,
        (change) => {
          proposals.push(change);
        },
        () => {
          failures += 1;
        }
      );
      const server = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const id = req.headers["x-person"] === owner ? owner : member;
        const who: Person = {
          id,
          role: id === owner ? "owner" : "member",
          name: id,
          about: "",
        };
        pages.handle(req, res, url, who);
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const addr = server.address();
      if (addr === null || typeof addr === "string") {
        throw new Error("Missing test port");
      }
      const base = `http://127.0.0.1:${addr.port}`;
      boss = await openPage(base, { "x-person": owner });
      reader = await openPage(base, { "x-person": member });
      stop = async () => {
        reader.close();
        boss.close();
        server.closeAllConnections();
        server.close();
        await stopClock();
        await pages.stop();
        await pool.end();
      };
    }

    beforeAll(async () => {
      root = mkdtempSync(path.join(tmpdir(), "wiki-capture-"));
      await prepareProof(root);
      const [first] = loadProof(root);
      if (!first) {
        throw new Error("Missing installation");
      }
      alpha = first;
    }, 300_000);

    beforeEach(async () => {
      proposals.length = 0;
      calls.length = 0;
      failures = 0;
      status = 200;
      during = undefined;
      await start();
    });

    afterEach(async () => {
      await stopClock();
      await pool.query(
        "DELETE FROM wiki_captures; DELETE FROM wiki_changes; DELETE FROM wiki_pages; DELETE FROM ai_limit; DELETE FROM ai_person_limits; DELETE FROM ai_usage; DELETE FROM ai_months; DELETE FROM ai_person_months; UPDATE people SET access=NULL WHERE role='member'"
      );
      await stop();
      if (failures > 0) {
        throw new Error("Wiki reading failed");
      }
    });

    afterAll(async () => {
      if (root && existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      if (root) {
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    const toggle = async (
      on: boolean,
      page = boss,
      conversationId: string = general
    ) => await page.call("setWikiCapture", { conversationId, on });
    const send = async (text: string) =>
      await reader.call("sendMessage", { conversationId: general, text });
    const pending = async () => {
      const result = await pool.query("SELECT 1 FROM wiki_readings");
      return result.rowCount;
    };
    const quiet = async () =>
      await pool.query("UPDATE wiki_readings SET queued_at=queued_at-600000");
    const suggest = async (text: string) => {
      await send(text);
      await quiet();
      const proposal = await readForWiki(pool, ai);
      if (proposal === undefined) {
        throw new Error("Missing proposal");
      }
      return proposal;
    };
    const approve = async ({ id }: WikiChange) => {
      await expect(boss.call("wikiApplyChange", { id })).resolves.toMatchObject(
        { state: "applied" }
      );
    };
    const restrict = async () => {
      await pool.query("UPDATE people SET access=$1 WHERE id=$2", [
        { mode: "picked", agents: [], sectors: [], channels: [] },
        member,
      ]);
    };
    const snapshot = async () => {
      const state = await reader.call<Snapshot>("snapshot");
      return state.conversations.find((c) => c.id === general)?.wikiCapture;
    };
    const seen = (on: boolean) =>
      reader
        .events()
        .some(
          (e) =>
            e.type === "conversation" &&
            e.conversation.id === general &&
            e.conversation.wikiCapture === on
        );

    it("starts off, refuses non-admins, private conversations and invalid input, and tells readers both ways", async () => {
      await expect(snapshot()).resolves.toBeUndefined();
      await send("Earlier");
      await expect(pending()).resolves.toBe(0);
      await expect(toggle(true, reader)).rejects.toThrow(Error);
      await expect(
        boss.call("setWikiCapture", { conversationId: general, on: "true" })
      ).rejects.toThrow(Error);
      await pool.query(
        "INSERT INTO conversations (id,kind,name,closed,pair,owner,created_by,created_at) VALUES ('dm','dm','agent',false,false,$1,$1,1),('pair','channel','pair',true,true,null,$1,1)",
        [owner]
      );
      await expect(toggle(true, boss, "dm")).rejects.toThrow(Error);
      await expect(toggle(true, boss, "pair")).rejects.toThrow(Error);
      await expect(toggle(true, boss, FIXTURE.closed)).rejects.toThrow(Error);
      await toggle(true);
      await waitFor("capture enabled", () => seen(true));
      await expect(snapshot()).resolves.toBeTruthy();
      await send("Waiting");
      await expect(pending()).resolves.toBe(1);
      await toggle(false);
      await waitFor("capture disabled", () => seen(false));
      await expect(pending()).resolves.toBe(0);
      await restrict();
      await expect(toggle(true)).rejects.toThrow(Error);
      expect(calls).toStrictEqual([]);
    });

    it("keeps eligible messages when the first invite sets a history boundary", async () => {
      await stopClock();
      await toggle(true);
      await send("Earlier than history");
      await pool.query(
        "UPDATE messages SET at=at-10000 WHERE id IN (SELECT message_id FROM wiki_readings)"
      );
      await new PostgresAdministration(pool).createInvite(owner, {
        role: "member",
      });
      await send("After the invite");
      await expect(pending()).resolves.toBe(2);
      await quiet();
      await readForWiki(pool, ai);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("After the invite");
      expect(calls[0]).not.toContain("Earlier than history");
      await expect(pending()).resolves.toBe(0);
    });

    it("resumes the quiet wait across server and database restarts, counts one call, and requires approval", async () => {
      await send("Before consent");
      await toggle(true);
      await send("New release");
      await pool.query(
        "UPDATE wiki_readings SET batch='interrupted-before-dispatch'"
      );
      await stop();
      await restartProof(root);
      await start();
      await expect(snapshot()).resolves.toBeTruthy();
      await expect(pending()).resolves.toBe(1);
      expect(calls).toStrictEqual([]);
      await quiet();
      await waitFor("proposal", () => proposals.length === 1);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("New release");
      expect(calls[0]).not.toContain("Before consent");
      await expect(pending()).resolves.toBe(0);
      const report = await new PostgresReports(pool).usage(owner);
      expect(report.others).toContainEqual({
        what: "wiki",
        calls: 1,
        tokens: 37,
      });
      expect(report.limit).toMatchObject({ used: 37, held: 0 });
      const usage = await pool.query(
        "SELECT person_id FROM ai_usage WHERE purpose='wiki'"
      );
      expect(usage.rows).toStrictEqual([{ person_id: owner }]);
      await stop();
      await start();
      await stopClock();
      expect(calls).toHaveLength(1);
      const changes = await reader.call<WikiChange[]>("wikiChanges", {});
      expect(changes).toMatchObject([
        {
          state: "pending",
          ops: [{ op: "create", text: "The release is Friday." }],
        },
      ]);
      // Nobody asked for it: it is news to whoever enabled the reading too.
      const id = changes[0]?.id;
      expect(proposals).toStrictEqual([{ asked: false, id }]);
      await expect(reader.call("wikiApplyChange", { id })).rejects.toThrow(
        Error
      );
      const published = async () => {
        const result = await pool.query(
          "SELECT 1 FROM wiki_pages WHERE body LIKE '%release is Friday%'"
        );
        return result.rowCount;
      };
      await expect(published()).resolves.toBe(0);
      await boss.call("wikiApplyChange", { id });
      await expect(published()).resolves.toBe(1);
    }, 120_000);

    it("reads twelve without a pause and keeps messages arriving during the call separate", async () => {
      await toggle(true);
      await Promise.all(
        Array.from({ length: 11 }, async (_, i) => await send(`Entry ${i}.`))
      );
      await expect(pending()).resolves.toBe(11);
      await readForWiki(pool, ai);
      expect(calls).toStrictEqual([]);
      during = async () => {
        await send("Later");
      };
      await send("Twelfth");
      await waitFor("twelve", () => proposals.length === 1);
      expect(calls[0]).toContain("Twelfth");
      expect(calls[0]).not.toContain("Later");
      await expect(pending()).resolves.toBe(1);
      during = undefined;
      await quiet();
      await waitFor("later", () => proposals.length === 2);
      expect(calls[1]).toContain("Later");
      expect(calls[1]).not.toContain("Twelfth");
      await expect(
        boss.call("wikiApplyWaiting", { ids: proposals.map(({ id }) => id) })
      ).resolves.toMatchObject({ applied: 2, left: 0 });
      const pages = await pool.query<{ body: string }>(
        "SELECT body FROM wiki_pages"
      );
      const written = pages.rows.map(({ body }) => body).join("\n");
      expect(written).toContain("The release is Friday.");
      expect(written).toContain("Meet at noon.");
      expect(calls).toHaveLength(2);
    });

    it("allows decisions in reverse order and leaves published numbered pages intact", async () => {
      await stopClock();
      await toggle(true);
      const first = await suggest("First");
      const second = await suggest("Second");
      const third = await suggest("Third");
      await approve(third);
      await approve(second);
      await approve(first);
      const next = await suggest("Fourth");
      expect(next.ops).toMatchObject([
        { op: "append", page: first.ops[0]?.page },
      ]);
      const last = await suggest("Fifth");
      expect(last.ops).toMatchObject([
        { op: "create", page: `${first.ops[0]?.page} (4)` },
      ]);
      await approve(last);
      await approve(next);
      expect(calls).toHaveLength(5);
    });

    it("proposes a numbered page when the channel page cannot fit the decision", async () => {
      await stopClock();
      await toggle(true);
      const title = `#${alpha.name}-general`;
      await new PostgresWiki(pool).save(owner, {
        body: "x".repeat(WIKI_LIMITS.body - 8),
        title,
      });
      const proposal = await suggest("Set the release date.");
      expect(proposal.ops).toMatchObject([
        { op: "create", page: `${title} (2)` },
      ]);
      await expect(pending()).resolves.toBe(0);
      await approve(proposal);
      expect(calls).toHaveLength(1);
    });

    it("checks all readers again before sending and before saving", async () => {
      await stopClock();
      await toggle(true);
      await send("Not for a restricted reader");
      await restrict();
      await quiet();
      await readForWiki(pool, ai);
      expect(calls).toStrictEqual([]);
      await pool.query("UPDATE people SET access=NULL WHERE id=$1", [member]);
      await send("Now visible");
      await quiet();
      during = restrict;
      await expect(readForWiki(pool, ai)).resolves.toBeUndefined();
      expect(calls).toHaveLength(1);
      await expect(
        pool.query("SELECT 1 FROM wiki_changes")
      ).resolves.toMatchObject({ rowCount: 0 });
    });

    it("withdraws a demoted administrator's grant permanently", async () => {
      await stopClock();
      const admin = new PostgresAdministration(pool);
      await admin.setBaseRole(owner, member, "admin");
      await toggle(true, reader);
      await send("No longer authorized");
      await expect(pending()).resolves.toBe(1);
      const effect = await admin.setBaseRole(owner, member, "member");
      expect(effect.changedChannels).toContain(general);
      await expect(pending()).resolves.toBe(0);
      await expect(snapshot()).resolves.toBeUndefined();
      await send("Nothing scheduled");
      await expect(pending()).resolves.toBe(0);
    });

    it("excludes a restricted invitation and messages sent while it is open", async () => {
      await stopClock();
      const admin = new PostgresAdministration(pool);
      await toggle(true);
      await send("Shared once");
      const invite = await admin.createInvite(owner, {
        role: "member",
        access: { mode: "picked", channels: [], sectors: [], agents: [] },
      });
      try {
        await send("Not shared");
        await expect(pending()).resolves.toBe(1);
        await quiet();
        await readForWiki(pool, ai);
        expect(calls).toStrictEqual([]);
        await expect(pending()).resolves.toBe(0);
      } finally {
        await admin.revokeInvite(owner, invite.id);
      }
    });

    it("keeps an ambiguous provider failure across restart without sending it again", async () => {
      await stopClock();
      await toggle(true);
      await send("Unconfirmed");
      await quiet();
      status = 504;
      await expect(readForWiki(pool, ai)).resolves.toBeUndefined();
      expect(calls).toHaveLength(1);
      await stop();
      await start();
      await stopClock();
      await readForWiki(pool, ai);
      await expect(pending()).resolves.toBe(1);
      expect(calls).toHaveLength(1);
      expect(proposals).toStrictEqual([]);
    });

    it("retries an explicitly unbilled rejection only once", async () => {
      await stopClock();
      await toggle(true);
      await send("Not billed");
      await quiet();
      status = 503;
      await readForWiki(pool, ai);
      await readForWiki(pool, ai);
      expect(calls).toHaveLength(1);
      await pool.query("UPDATE wiki_captures SET retry_at=0");
      await readForWiki(pool, ai);
      expect(calls).toHaveLength(2);
      await expect(pending()).resolves.toBe(0);
      expect(proposals).toStrictEqual([]);
    });

    it("withdraws a grant and cancels the queue as a channel closes", async () => {
      await stopClock();
      const id = "closing";
      await pool.query(
        "INSERT INTO conversations (id,kind,name,closed,created_by,created_at) VALUES ($1,'channel',$1,false,$2,1)",
        [id, owner]
      );
      await toggle(true, boss, id);
      await reader.call("sendMessage", {
        conversationId: id,
        text: "Open until now",
      });
      await expect(pending()).resolves.toBe(1);
      await boss.call("setChannelPeople", { id, people: [member] });
      await expect(pending()).resolves.toBe(0);
      await expect(
        pool.query("SELECT 1 FROM wiki_captures WHERE conversation_id=$1", [id])
      ).resolves.toMatchObject({ rowCount: 0 });
      await expect(toggle(true, boss, id)).rejects.toThrow(Error);
      expect(calls).toStrictEqual([]);
    });

    it("does not spend beyond the limit or accept a late answer after off and on", async () => {
      await stopClock();
      await toggle(true);
      await send("Limit");
      await quiet();
      await pool.query("INSERT INTO ai_limit(tokens) VALUES(1)");
      await readForWiki(pool, ai);
      expect(calls).toStrictEqual([]);
      await expect(pending()).resolves.toBe(1);
      await pool.query(
        "DELETE FROM ai_limit; UPDATE wiki_captures SET retry_at=0"
      );
      await pool.query(
        "INSERT INTO ai_person_limits(person_id,tokens) VALUES($1,1)",
        [owner]
      );
      await readForWiki(pool, ai);
      expect(calls).toStrictEqual([]);
      await expect(pending()).resolves.toBe(1);
      await pool.query(
        "DELETE FROM ai_person_limits; UPDATE wiki_captures SET retry_at=0"
      );
      during = async () => {
        await toggle(false);
        await toggle(true);
      };
      await expect(readForWiki(pool, ai)).resolves.toBeUndefined();
      expect(calls).toHaveLength(1);
      await expect(pending()).resolves.toBe(0);
    });
  }
);
