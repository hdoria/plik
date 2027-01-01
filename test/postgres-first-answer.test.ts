// What a page hears ahead of its state, on PostgreSQL: the same as the state
// shows that person at that moment, for a part of it, and nothing they lost
// since. Real PostgreSQL in Docker: only with POSTGRES_PROOF=1.
/* oxlint-disable no-await-in-loop -- one scenario's steps go in order */
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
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
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { firstAnswerFor } from "../src/core/postgres/first-answer";
import { openingFor } from "../src/core/postgres/opening";
import { Refusal } from "../src/core/postgres/refusal";
import { serveChannels } from "../src/server/postgres-channels";
import { PostgresChatPages } from "../src/server/postgres-chat";
import {
  FIRST_ANSWER,
  FIRST_ANSWER_MOST,
  firstAnswer,
} from "../src/shared/first-answer";
import type { FirstAnswer } from "../src/shared/first-answer";
import { lang, setLang } from "../src/shared/lang";
import type { Snapshot } from "../src/shared/rpc";
import type { Person } from "../src/shared/types";
import {
  FIRST_INVITE,
  seedOpening,
  VIEWERS,
} from "./helpers/postgres-opening-fixture";
import { waitFor } from "./helpers/postgres-page";
import {
  cleanProof,
  connection,
  defaultRevocations,
  discardRevocations,
  loadProof,
  prepareProof,
  revocationsOf,
  startInstallation,
} from "./helpers/postgres-proof";
import type { ProofInstallation } from "./helpers/postgres-proof";

const PAGE = "Mozilla/5.0";
const PHONE = "Tucano/12 CFNetwork/1568.100.1 Darwin/24.0.0";
const NOBODY = "someone-else";

const person = (id: string, role: Person["role"] = "member"): Person => ({
  about: "",
  id,
  name: id,
  role,
});
const PEOPLE = new Map(
  [
    person("owner", "owner"),
    person("admin", "admin"),
    person("member"),
    person("peer"),
    person(NOBODY),
  ].map((p) => [p.id, p])
);

interface Said {
  data: string;
  event: string;
}

// What a page heard since the first thing it heard was taken back, once it
// has another in its place. One change may take back more than one.
const since = async (
  firsts: () => (FirstAnswer | null)[]
): Promise<FirstAnswer[]> => {
  await waitFor("another first answer, after the one taken back", () => {
    const heard = firsts();
    return heard.includes(null) && heard.at(-1) !== null;
  });
  const heard = firsts();
  expect(heard[0]).not.toBeNull();
  expect(heard[1]).toBeNull();
  return heard.slice(2).filter((answer) => answer !== null);
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "the first answer of an opening on PostgreSQL",
  () => {
    const spoken = lang();
    let alpha: ProofInstallation;
    let root = "";
    let sql: Pool;
    let app: Pool;
    const closing: (() => Promise<void>)[] = [];

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-first-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("An installation is needed");
      }
      alpha = first;
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
      app = await startInstallation(alpha);
      setLang("en");
    }, 300_000);

    beforeEach(async () => {
      await seedOpening(sql, 7);
    });

    afterEach(async () => {
      for (const close of closing.splice(0).toReversed()) {
        await close();
      }
    }, 60_000);

    afterAll(async () => {
      setLang(spoken);
      await app?.end();
      await sql?.end();
      if (root && existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      if (root) {
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    const read = async (id: string, open = ""): Promise<FirstAnswer> =>
      await firstAnswerFor(app, { id }, open);

    const messagesIn = async (id: string, open: string) => {
      const answer = await read(id, open);
      return answer.open?.messages ?? [];
    };

    // The same answer, made of what the whole opening shows this person now.
    const fromState = async (id: string, open: string) => {
      const state = await openingFor(app, { id });
      return firstAnswer({
        ...state,
        open: state.conversations.some((c) => c.id === open)
          ? {
              id: open,
              messages: state.messages.filter((m) => m.conversationId === open),
            }
          : undefined,
      });
    };

    const say = async (
      id: string,
      conversationId: string,
      more: { at?: number; author?: string; text?: string } = {}
    ): Promise<void> => {
      await sql.query(
        "INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at) VALUES ($1, $2, 'person', $3, $4, $5)",
        [
          id,
          conversationId,
          more.author ?? "member",
          more.text ?? id,
          more.at ?? FIRST_INVITE + 900_000,
        ]
      );
    };

    const unread = async (): Promise<unknown[]> => {
      const { rows } = await sql.query<Record<string, unknown>>(
        "SELECT * FROM unread ORDER BY 1, 2"
      );
      return rows;
    };

    const access = async (
      id: string,
      picked: { agents: string[]; channels: string[] }
    ): Promise<void> => {
      await sql.query("UPDATE people SET access = $1 WHERE id = $2", [
        { ...picked, mode: "picked", sectors: [] },
        id,
      ]);
    };

    it("is what the state shows, for everyone, in every conversation", async () => {
      // From before the limit, in a channel that is short enough to get there.
      await say("ops-old", "ops", { at: FIRST_INVITE - 1000, author: "owner" });
      await say("long", "ops", {
        text: "🦜".repeat(FIRST_ANSWER_MOST.messageLetters + 10),
      });
      await say("gone", "ops", { text: "" });
      await sql.query("UPDATE messages SET deleted_at = at WHERE id = 'gone'");
      // An answer replaced by another: kept with its message, and nobody's to read.
      await say("replaced", "ops", { text: "" });
      await sql.query(
        "UPDATE messages SET saved_answer = 'the answer before', deleted_at = at WHERE id = 'replaced'"
      );
      await sql.query(
        "UPDATE agents SET archived_at = $1 WHERE id = 'planner'",
        [Date.now()]
      );
      await access("member", { agents: [], channels: ["general"] });
      await sql.query("UPDATE people SET suspended_at = $1 WHERE id = 'peer'", [
        Date.now(),
      ]);
      const { rows } = await sql.query<{ id: string }>(
        "SELECT id FROM conversations"
      );
      const places = [...rows.map((r) => r.id), "", "never-was"];
      let opened = 0;
      for (const id of VIEWERS.filter((who) => who !== "peer")) {
        for (const place of places) {
          const answer = await read(id, place);
          expect(answer, `${id} in ${place}`).toStrictEqual(
            await fromState(id, place)
          );
          opened += Number(answer.open !== undefined);
        }
      }
      // The owner: general, ops and their DM. The admin: general and project-x.
      // The member, with no agents: general, ops, project-x and the pair.
      expect(opened).toBe(9);

      const ops = await messagesIn("member", "ops");
      expect(ops.map((m) => m.id)).toStrictEqual([
        "heritage:ops",
        "ops-1",
        "ops-2",
        "long",
        "gone",
      ]);
      expect(ops.at(-2)).toMatchObject({ cut: true });
      expect(ops.at(-1)).toMatchObject({ deleted: true, text: "" });
      const theirs = await messagesIn("owner", "ops");
      expect(theirs[0]?.text).toBe("ops-old");
      // Who wrote it, for whoever may know: the planner is not the member's to see.
      const estimate = async (id: string) => {
        const said = await messagesIn(id, "project-x");
        return said.find((m) => m.author.kind === "agent")?.author;
      };
      await expect(estimate("admin")).resolves.toHaveProperty(
        "name",
        "Planner"
      );
      await expect(estimate("member")).resolves.toStrictEqual({
        id: "planner",
        kind: "agent",
      });
      // Someone who no longer has access still has a name where they wrote.
      const pair = await read("member", "member-and-peer");
      expect(pair.open?.messages.at(-1)?.author.name).toBe("Pat");
      expect(pair.conversations).toContainEqual({
        id: "member-and-peer",
        kind: "channel",
        name: "Pat",
        pair: true,
      });
      expect(pair.you).toStrictEqual({ id: "member", name: "Mia" });
    }, 60_000);

    it("brings the newest messages outside threads, in their order", async () => {
      const { open } = await read("member", "general");
      expect(open?.messages.map((m) => m.text)).toStrictEqual(
        Array.from(
          { length: FIRST_ANSWER_MOST.messages },
          (_, n) => `general ${String(n + 61).padStart(3, "0")}`
        )
      );
    });

    it("says the same of a conversation that is someone else's as of one that never was", async () => {
      const list = await read("peer");
      expect(list).not.toHaveProperty("open");
      expect(list.conversations.map((c) => c.id)).not.toContain("ops");
      for (const id of [
        "ops",
        "project-x",
        "dm-owner",
        "never-was",
        "' OR 1",
      ]) {
        await expect(read("peer", id)).resolves.toStrictEqual(list);
      }
    });

    it("refuses whoever is not here", async () => {
      await expect(read(NOBODY, "general")).rejects.toBeInstanceOf(Refusal);
      await sql.query("UPDATE people SET suspended_at = 1 WHERE id = 'member'");
      await expect(read("member", "general")).rejects.toBeInstanceOf(Refusal);
    });

    // A server, and lines as they are on the wire.
    const server = async (more: { firstAnswer?: boolean } = {}) => {
      const pool = await startInstallation(alpha);
      const logged: string[] = [];
      const pages = new PostgresChatPages(pool, revocationsOf(alpha), {
        ...more,
        installation: { name: "Pomar" },
        log: (line) => {
          logged.push(line);
        },
      });
      serveChannels(pages, pool);
      await pages.start();
      const http: Server = createServer((req, res) => {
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
      const lines: AbortController[] = [];
      closing.push(async () => {
        for (const line of lines) {
          line.abort();
        }
        await pages.stop();
        http.closeAllConnections();
        http.close();
        await pool.end();
      });
      // `first`: the conversation its page names. Left out, it asks for none.
      const line = async (who: string, first?: string, agent = PAGE) => {
        const gone = new AbortController();
        lines.push(gone);
        const headers = { origin: base, "user-agent": agent, "x-person": who };
        const answer = await fetch(
          `${base}/events${first === undefined ? "" : `?first=${encodeURIComponent(first)}`}`,
          { headers, signal: gone.signal }
        );
        const said: Said[] = [];
        const hear = async (): Promise<void> => {
          let text = "";
          try {
            for await (const part of answer.body?.pipeThrough(
              new TextDecoderStream()
            ) ?? []) {
              const blocks = (text + part).split("\n\n");
              text = blocks.pop() ?? "";
              for (const block of blocks) {
                said.push({
                  data: /^data: (?<data>.*)$/mu.exec(block)?.groups?.data ?? "",
                  event:
                    /^event: (?<event>.*)$/mu.exec(block)?.groups?.event ??
                    "message",
                });
              }
            }
          } catch {
            // Closed by the test.
          }
        };
        void hear();
        const hello = () => said.find((s) => s.event === "hello")?.data;
        await waitFor("the line's hello", () => hello() !== undefined);
        const firsts = (): (FirstAnswer | null)[] =>
          said
            .filter((s) => s.event === FIRST_ANSWER)
            // oxlint-disable-next-line no-unsafe-type-assertion -- what this server wrote, which the tests look into
            .map((s) => JSON.parse(s.data) as FirstAnswer | null);
        const state = (): Snapshot | undefined =>
          said
            .filter((s) => s.event === "message")
            .map(
              // oxlint-disable-next-line no-unsafe-type-assertion -- as above
              (s) => JSON.parse(s.data) as { id?: number; result?: Snapshot }
            )
            .find((m) => m.id === 0)?.result;
        return {
          call: async (method: string, params: unknown = {}, id = 0) => {
            const taken = await fetch(`${base}/rpc?c=${hello() ?? ""}`, {
              body: JSON.stringify({ id, method, params }),
              headers: { ...headers, "content-type": "application/json" },
              method: "POST",
            });
            expect(taken.status).toBe(204);
          },
          firsts,
          // It was sent this many of them, `null` included.
          hears: async (n: number): Promise<void> => {
            await waitFor(`${n} first answers`, () => firsts().length === n);
          },
          said,
          state,
        };
      };
      return { line, logged, pages };
    };

    // Whatever reads this table waits, until what this returns is called. The
    // opening reads a person's memories, and neither the first answer nor a
    // channel's deletion does. Both answers read agents.
    const hold = async (
      table: "agents" | "personal_memories"
    ): Promise<() => Promise<void>> => {
      const client = await sql.connect();
      await client.query(`BEGIN; LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
      let held = true;
      const open = async (): Promise<void> => {
        if (held) {
          held = false;
          await client.query("COMMIT");
          client.release();
        }
      };
      closing.push(open);
      return open;
    };
    const waiting = async (table: string): Promise<number> => {
      const { rows } = await sql.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_locks l JOIN pg_class c ON c.oid = l.relation WHERE c.relname = $1 AND NOT l.granted",
        [table]
      );
      return rows[0]?.n ?? 0;
    };
    const waits = async (table: string, n: number): Promise<void> => {
      await waitFor(
        `${n} waiting for ${table}`,
        async () => (await waiting(table)) === n
      );
    };

    it("goes ahead of the state, which comes whole behind it, and reads nothing for its person", async () => {
      const s = await server();
      const open = await hold("personal_memories");
      const before = await unread();
      const page = await s.line("member", "ops");
      await page.call("snapshot");
      await waits("personal_memories", 1);
      await page.hears(1);
      expect(page.state()).toBeUndefined();
      expect(page.firsts()).toStrictEqual([await read("member", "ops")]);
      await open();
      await waitFor("the state", () => page.state() !== undefined);
      expect(page.state()?.you).toBe("member");
      expect(page.firsts()).toHaveLength(1);
      await expect(unread()).resolves.toStrictEqual(before);
      expect(s.logged).toStrictEqual([]);
    }, 60_000);

    it("goes to no line that didn't ask for it: a page from before, or a phone app", async () => {
      const s = await server();
      for (const agent of [PAGE, PHONE]) {
        const line = await s.line("member", undefined, agent);
        await line.call("snapshot");
        await waitFor("the state", () => line.state() !== undefined);
        expect(line.firsts()).toStrictEqual([]);
      }
    }, 60_000);

    it("goes to no one from a server that sends none, and the page opens as ever", async () => {
      const s = await server({ firstAnswer: false });
      const page = await s.line("member", "ops");
      await page.call("snapshot");
      await waitFor("the state", () => page.state() !== undefined);
      expect(page.said.map((m) => m.event)).toStrictEqual(["hello", "message"]);
    }, 60_000);

    it("names nothing of a channel its person was taken out of with the app closed", async () => {
      const s = await server();
      await sql.query(
        "DELETE FROM conversation_people WHERE conversation_id = 'ops' AND person_id = 'member'"
      );
      const page = await s.line("member", "ops");
      await page.hears(1);
      expect(page.firsts()[0]).not.toHaveProperty("open");
      expect(JSON.stringify(page.firsts())).not.toContain("ops");
    }, 60_000);

    // Each way to lose something between the first answer and the state.
    it.each([
      [
        "its person taken out of the channel",
        "setChannelPeople",
        { id: "ops", people: ["owner"] },
      ],
      ["the channel deleted", "deleteConversation", { id: "ops" }],
    ])(
      "is taken back at once with %s, while the state still waits",
      async (_what, method, params) => {
        const lost = "ops";
        const s = await server();
        const boss = await s.line("owner");
        const open = await hold("personal_memories");
        const page = await s.line("member", lost);
        await page.call("snapshot");
        await page.hears(1);
        expect(page.firsts()[0]?.open?.id).toBe(lost);
        await boss.call(method, params, 1);
        for (const again of await since(page.firsts)) {
          expect(again.conversations.length).toBeGreaterThan(0);
          expect(again).not.toHaveProperty("open");
          expect(JSON.stringify(again)).not.toContain(lost);
        }
        expect(page.state()).toBeUndefined();
        await open();
        await waitFor("the state", () => page.state() !== undefined);
        expect(page.state()?.conversations.map((c) => c.id)).not.toContain(
          lost
        );
        expect(page.firsts().at(-1)).not.toBeNull();
      },
      60_000
    );

    it.each([
      ["channels", "general", { agents: ["scribe"], channels: [] }],
      ["agents", "dm-member", { agents: [], channels: ["general"] }],
    ])(
      "is taken back at once when fewer %s are theirs (a role, a team, a choice)",
      async (_what, lost, picked) => {
        const s = await server();
        const open = await hold("personal_memories");
        const page = await s.line("member", lost);
        await page.call("snapshot");
        await page.hears(1);
        expect(page.firsts()[0]?.open?.id).toBe(lost);
        await access("member", picked);
        void s.pages.peopleChanged();
        const now = await read("member", lost);
        expect(now.conversations.map((c) => c.id)).not.toContain(lost);
        await expect(since(page.firsts)).resolves.toStrictEqual([now]);
        await open();
        await waitFor("the state", () => page.state() !== undefined);
      },
      60_000
    );

    it("is never one that was read before their access changed", async () => {
      const s = await server();
      const open = await hold("agents");
      const page = await s.line("member", "ops");
      // Its snapshot was taken, with the channel in it.
      await waits("agents", 1);
      await sql.query(
        "DELETE FROM conversation_people WHERE conversation_id = 'ops' AND person_id = 'member'"
      );
      void s.pages.peopleChanged();
      await open();
      await page.hears(1);
      expect(JSON.stringify(page.said)).not.toContain("ops");
    }, 60_000);

    it("starts the page over when an agent's change does, and says nothing more on that line", async () => {
      const s = await server();
      const page = await s.line("member", "ops");
      await page.hears(1);
      s.pages.reopenPerson("member");
      await waitFor("the line's end", () =>
        page.said.some((m) => m.event === "reopen")
      );
      expect(page.said.at(-1)?.event).toBe("reopen");
    }, 60_000);

    it("says nothing to someone removed while it was read", async () => {
      const s = await server();
      const open = await hold("agents");
      const page = await s.line("member", "ops");
      await waits("agents", 1);
      s.pages.closePerson("member");
      await open();
      await waits("agents", 0);
      await wait(200);
      expect(page.firsts()).toStrictEqual([]);
      const nobody = await s.line(NOBODY, "ops");
      await wait(200);
      expect(nobody.firsts()).toStrictEqual([]);
      // Turned down, which is no failure.
      expect(s.logged).toStrictEqual([]);
    }, 60_000);

    it("is not read for someone whose line ended while it waited its turn", async () => {
      const s = await server();
      const open = await hold("agents");
      const first = await s.line("owner", "general");
      const second = await s.line("admin", "general");
      await waits("agents", 2);
      const page = await s.line("member", "general");
      s.pages.closePerson("member");
      // Behind the two being read, and ahead of whatever is read after them.
      const again = hold("agents");
      await waits("agents", 3);
      await open();
      const done = await again;
      await first.hears(1);
      await second.hears(1);
      await wait(200);
      await expect(waiting("agents")).resolves.toBe(0);
      await done();
      expect(page.firsts()).toStrictEqual([]);
    }, 60_000);

    it("that the database doesn't answer is given up, and the page opens as ever", async () => {
      const s = await server();
      const open = await hold("agents");
      const page = await s.line("member", "ops");
      await waitFor("the failure", () => s.logged.length > 0);
      expect(s.logged).toStrictEqual([
        expect.stringContaining("postgres first-answer failed"),
      ]);
      await open();
      await page.call("snapshot");
      await waitFor("the state", () => page.state() !== undefined);
      expect(page.firsts()).toStrictEqual([]);
      expect(page.said.map((m) => m.event)).toStrictEqual(["hello", "message"]);
    }, 60_000);

    it("is read for two people at a time, beside the openings, and for everyone in the end", async () => {
      const s = await server();
      const open = await hold("agents");
      const pages = [];
      for (const who of ["owner", "admin", "member", "peer", "owner"]) {
        pages.push(await s.line(who, "general"));
      }
      await waits("agents", 2);
      for (let n = 0; n < 8; n += 1) {
        await wait(40);
        await expect(waiting("agents")).resolves.toBe(2);
      }
      await open();
      for (const page of pages) {
        await page.hears(1);
      }
      expect(pages.map((p) => p.firsts()[0]?.you.id)).toStrictEqual([
        "owner",
        "admin",
        "member",
        "peer",
        "owner",
      ]);
    }, 60_000);
  }
);
