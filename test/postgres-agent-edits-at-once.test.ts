// Two people changing the same agent (docs/postgres-agents.md#two-people-on-the-same-agent), each through a signed-in
// page of a server of their own over one database, so only the database makes them take turns. A page says what it had
// read of the fields it changes; the server compares and writes in one transaction. Real PostgreSQL in Docker: only
// with POSTGRES_PROOF=1.
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { serveChannels } from "../src/server/postgres-channels";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { colorOf } from "../src/shared/agents";
import type { Agent, Person } from "../src/shared/types";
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

const CHANGED = "changed";
const NOTE = "Answer in Portuguese";
const HERS = "Answer in two lines";
const THEIRS = "Answer with the price first";

const someone = (id: string, name: string, role: Person["role"]): Person => ({
  about: "",
  id,
  name,
  role,
});
const ana = someone(FIXTURE.owner, "Ana", "owner");
const bia = someone("person-bia", "Bia", "admin");
/** Manages agents, and sees none of these. */
const enzo = someone("person-enzo", "Enzo", "member");
/** Sees every agent, and manages none. */
const caio = someone("person-caio", "Caio", "member");
const PEOPLE = new Map([ana, bia, enzo, caio].map((p) => [p.id, p]));

interface End {
  code: string | null;
  // All that the page got with the refusal.
  said: string;
}
const DONE: End = { code: null, said: "" };

const endOf = async (asked: Promise<unknown>): Promise<End> => {
  try {
    await asked;
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    const code =
      "code" in error && typeof error.code === "string" ? error.code : "none";
    return { code, said: `${code} ${error.message}` };
  }
  return DONE;
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "an agent two people change",
  () => {
    let alpha: ProofInstallation;
    let root = "";
    let sql: Pool;
    let id = "";
    let serial = 0;
    // Ana's page is of the first server, and everyone else's of the second.
    const pages = new Map<string, Page>();
    const closing: (() => Promise<void> | void)[] = [];

    const server = async (): Promise<string> => {
      const pool = await startInstallation(alpha);
      const chat = new PostgresChatPages(pool, revocationsOf(alpha), {
        installation: { name: "Pomar" },
        log: () => {},
      });
      serveChannels(chat, pool);
      await chat.start();
      const http: Server = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const who = PEOPLE.get(String(req.headers["x-person"]));
        if (who === undefined || !chat.handles(url.pathname)) {
          res.writeHead(401).end();
          return;
        }
        chat.handle(req, res, url, who);
      });
      http.listen(0, "127.0.0.1");
      await once(http, "listening");
      closing.push(async () => {
        await chat.stop();
        http.closeAllConnections();
        http.close();
        await pool.end();
      });
      // oxlint-disable-next-line no-unsafe-type-assertion -- it listens on a port, never on a pipe
      return `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    };

    const pageOf = (who: Person): Page => {
      const page = pages.get(who.id);
      if (page === undefined) {
        throw new Error(`no page of ${who.name}`);
      }
      return page;
    };
    const change = async (
      who: Person,
      fields: object,
      was?: unknown
    ): Promise<End> =>
      await endOf(
        pageOf(who).call("updateAgent", {
          id,
          ...fields,
          ...(was === undefined ? {} : { was }),
        })
      );
    const members = async (
      who: Person,
      on: string,
      delta: object
    ): Promise<End> =>
      await endOf(pageOf(who).call("setChannelMembers", { id: on, ...delta }));
    const stored = async (): Promise<Record<string, unknown> | undefined> => {
      const { rows } = await sql.query<Record<string, unknown>>(
        "SELECT name, handle, role, look, effort, instructions, wiki, web, web_search, ai_provider, ai_model FROM agents WHERE id = $1",
        [id]
      );
      return rows[0];
    };
    const waiting = async (): Promise<number[]> => {
      const { rows } = await sql.query<{ pid: number }>(
        "SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
      );
      return rows.map((row) => row.pid);
    };
    // Every one of these reaches the agent while someone else holds it, so all of them started from what it was.
    const atOnce = async (
      asks: (() => Promise<End>)[],
      meanwhile?: (pids: number[]) => Promise<unknown>
    ): Promise<(string | null)[]> => {
      const hold = await sql.connect();
      try {
        await hold.query("BEGIN");
        await hold.query("SELECT 1 FROM agents WHERE id = $1 FOR UPDATE", [id]);
        const ends = Promise.all(asks.map(async (ask) => await ask()));
        await waitFor("all waiting for the agent", async () => {
          const pids = await waiting();
          return pids.length === asks.length;
        });
        await meanwhile?.(await waiting());
        await hold.query("COMMIT");
        const all = await ends;
        return all.map((end) => end.code);
      } finally {
        hold.release(true);
      }
    };

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-edits-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("An installation is needed");
      }
      alpha = first;
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {
        // The container goes away before the pool does.
      });
      await sql.query(
        `INSERT INTO people (id, name, role, access, created_at) VALUES
           ('person-bia', 'Bia', 'admin', NULL, 1), ('person-caio', 'Caio', 'member', NULL, 1),
           ('person-enzo', 'Enzo', 'member', $1, 1)`,
        [{ agents: [], channels: [], mode: "picked", sectors: [] }]
      );
      await sql.query(
        "INSERT INTO roles (id, name, permissions, created_at, updated_at) VALUES ('role-agents', 'Agentes', '{manage_agents}', 1, 1)"
      );
      await sql.query(
        "INSERT INTO person_roles (person_id, role_id, granted_at) VALUES ('person-enzo', 'role-agents', 1)"
      );
      const [one, two] = [await server(), await server()];
      for (const [who, url] of [
        [ana, one],
        [bia, two],
        [caio, two],
        [enzo, two],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one opening at a time
        const page = await openPage(url, { "x-person": who.id });
        pages.set(who.id, page);
        closing.unshift(page.close);
      }
    }, 300_000);

    beforeEach(async () => {
      serial += 1;
      const made = await pageOf(ana).call<Agent>("createAgent", {
        instructions: NOTE,
        name: `Vera ${serial}`,
      });
      ({ id } = made);
    });

    afterAll(async () => {
      for (const close of closing) {
        // oxlint-disable-next-line no-await-in-loop -- the pages before their servers
        await close();
      }
      await sql?.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    it("keeps the first of two changes to the same field, and tells the second, who may then go over it", async () => {
      const was = { instructions: NOTE };
      await expect(
        change(ana, { instructions: HERS }, was)
      ).resolves.toStrictEqual(DONE);
      const late = await change(bia, { instructions: THEIRS }, was);
      expect(late.code).toBe(CHANGED);
      // Not a word of the agent goes with the refusal.
      expect(late.said).not.toMatch(/Answer in|price first/u);
      await expect(stored()).resolves.toMatchObject({ instructions: HERS });
      // Over what is there now, which their page shows by then.
      await expect(
        change(bia, { instructions: THEIRS }, { instructions: HERS })
      ).resolves.toStrictEqual(DONE);
      await expect(stored()).resolves.toMatchObject({ instructions: THEIRS });
    }, 60_000);

    it("keeps one of two changes made at once by two servers", async () => {
      const was = { instructions: NOTE };
      const ends = await atOnce([
        async () => await change(ana, { instructions: HERS }, was),
        async () => await change(bia, { instructions: THEIRS }, was),
      ]);
      expect([
        [null, CHANGED],
        [CHANGED, null],
      ]).toContainEqual(ends);
      await expect(stored()).resolves.toMatchObject({
        instructions: ends[0] === null ? HERS : THEIRS,
      });
    }, 60_000);

    it("keeps both changes when each is to a field of its own", async () => {
      const ends = await atOnce([
        async () =>
          await change(ana, { instructions: HERS }, { instructions: NOTE }),
        async () => await change(bia, { role: "Sells" }, { role: "" }),
      ]);
      expect(ends).toStrictEqual([null, null]);
      await expect(stored()).resolves.toMatchObject({
        instructions: HERS,
        role: "Sells",
      });
      // What was read of a field nobody asks to change is nothing to refuse.
      await expect(
        change(
          ana,
          { effort: "high" },
          { effort: "low", role: "", wiki: "read" }
        )
      ).resolves.toStrictEqual(DONE);
    }, 60_000);

    it("writes none of the fields when one of them was changed", async () => {
      await change(ana, { instructions: HERS }, { instructions: NOTE });
      await expect(
        change(
          bia,
          { effort: "high", instructions: THEIRS, role: "Sells" },
          { effort: "low", instructions: NOTE, role: "" }
        )
      ).resolves.toMatchObject({ code: CHANGED });
      await expect(stored()).resolves.toMatchObject({
        effort: "low",
        instructions: HERS,
        role: "",
      });
    }, 60_000);

    it("tells of a change to any field", async () => {
      // Never the color the random id gives: `look: null` goes back to that one, so it would change nothing, and be taken.
      const look = { color: colorOf(id) === "rose" ? "amber" : "rose" };
      const model = { model: "claude-sonnet-5-6", provider: "anthropic" };
      await sql.query(
        "UPDATE agents SET name = 'Now', handle = 'now', role = 'Now', look = $2, effort = 'medium', wiki = 'read', web = true, web_search = true, ai_provider = $3, ai_model = $4 WHERE id = $1",
        [id, look, model.provider, model.model]
      );
      const before = await stored();
      const over: [object, object][] = [
        [{ name: "Mine" }, { name: "Then" }],
        [{ handle: "mine" }, { handle: "then" }],
        [{ role: "Mine" }, { role: "" }],
        [{ look: { color: "teal" } }, { look: { color: "sky" } }],
        [{ look: null }, { look: { color: "sky" } }],
        [{ effort: "high" }, { effort: "low" }],
        [{ wiki: "none" }, { wiki: "none" }],
        [{ web: false }, { web: false }],
        [{ webSearch: false }, { webSearch: false }],
        [{ ai: null }, { ai: null }],
        // Without the web there is no search, which someone let it have meanwhile.
        [{ web: false }, { web: true, webSearch: false }],
      ];
      for (const [fields, was] of over) {
        // oxlint-disable-next-line no-await-in-loop -- one change at a time on one agent
        const end = await change(bia, fields, was);
        expect({ code: end.code, fields }).toStrictEqual({
          code: CHANGED,
          fields,
        });
      }
      await expect(stored()).resolves.toStrictEqual(before);
      // Over what is there now, all of them go.
      await expect(
        change(
          bia,
          {
            ai: null,
            effort: "high",
            handle: `mine-${serial}`,
            look: { color: "teal" },
            name: `Mine ${serial}`,
            role: "Mine",
            web: false,
            wiki: "none",
          },
          {
            ai: model,
            effort: "medium",
            handle: "now",
            look,
            name: "Now",
            role: "Now",
            web: true,
            webSearch: true,
            wiki: "read",
          }
        )
      ).resolves.toStrictEqual(DONE);
    }, 60_000);

    it("knows the look made from an agent's id, which is kept nowhere", async () => {
      const agent = pageOf(ana)
        .events()
        .flatMap((e) =>
          e.type === "agent" && e.agent.id === id ? e.agent : []
        )
        .at(-1);
      const read = { color: agent?.color };
      const other = read.color === "rose" ? "teal" : "rose";
      await expect(
        change(ana, { look: { color: other } }, { look: read })
      ).resolves.toStrictEqual(DONE);
      await expect(
        change(bia, { look: { color: "amber" } }, { look: read })
      ).resolves.toMatchObject({ code: CHANGED });
      await expect(
        change(bia, { look: { color: "amber" } }, { look: null })
      ).resolves.toMatchObject({ code: CHANGED });
      await expect(stored()).resolves.toMatchObject({ look: { color: other } });
    }, 60_000);

    it("takes the same change twice as one, unless someone changed it in between", async () => {
      const mine = [
        { instructions: HERS, role: "Sells" },
        { instructions: NOTE, role: "" },
      ] as const;
      await change(ana, ...mine);
      // The answer was lost on the way, and the page asks again.
      await expect(change(ana, ...mine)).resolves.toStrictEqual(DONE);
      await change(bia, { instructions: THEIRS }, { instructions: HERS });
      await expect(change(ana, ...mine)).resolves.toMatchObject({
        code: CHANGED,
      });
      await expect(stored()).resolves.toMatchObject({
        instructions: THEIRS,
        role: "Sells",
      });
    }, 60_000);

    it("goes on as before for an app that doesn't say what it read", async () => {
      await change(ana, { instructions: HERS });
      await expect(
        change(bia, { instructions: THEIRS })
      ).resolves.toStrictEqual(DONE);
      await expect(
        change(ana, { instructions: HERS }, null)
      ).resolves.toStrictEqual(DONE);
      // Of one field, and not of the other.
      await expect(
        change(ana, { instructions: NOTE, role: "Sells" }, { role: "" })
      ).resolves.toStrictEqual(DONE);
      await expect(stored()).resolves.toMatchObject({
        instructions: NOTE,
        role: "Sells",
      });
    }, 60_000);

    it("refuses what no page could have read, and writes nothing", async () => {
      for (const was of [
        "x",
        3,
        [],
        { instructions: 3 },
        { name: ["Vera"] },
        { role: true },
        { web: "true" },
        { webSearch: 1 },
        { look: "rose" },
        { ai: "anthropic" },
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one change at a time on one agent
        const end = await change(ana, { instructions: HERS }, was);
        expect(["invalid", "none"]).toContain(end.code);
      }
      await expect(stored()).resolves.toMatchObject({ instructions: NOTE });
    }, 60_000);

    it("tells whoever may not change the agent only that, whatever they say they read", async () => {
      for (const was of [{ instructions: "guess" }, { instructions: NOTE }]) {
        for (const [who, code] of [
          [caio, "not-allowed"],
          [enzo, "not-found"],
        ] as const) {
          // oxlint-disable-next-line no-await-in-loop -- one change at a time on one agent
          await expect(
            change(who, { instructions: THEIRS }, was)
          ).resolves.toMatchObject({ code });
        }
      }
      // Set aside by someone else, it isn't there to change, over anything.
      await pageOf(ana).call("archiveAgent", { archived: true, id });
      await expect(
        change(bia, { instructions: THEIRS }, { instructions: "guess" })
      ).resolves.toMatchObject({ code: "not-found" });
      await expect(stored()).resolves.toMatchObject({ instructions: NOTE });
    }, 60_000);

    it("says a change failed, and not that it was refused, when the database goes, and takes it again", async () => {
      const ask = async () =>
        await change(ana, { instructions: HERS }, { instructions: NOTE });
      await expect(
        atOnce([ask], async ([pid]) => {
          await sql.query("SELECT pg_terminate_backend($1)", [pid]);
        })
      ).resolves.toStrictEqual(["failed"]);
      await expect(stored()).resolves.toMatchObject({ instructions: NOTE });
      await expect(ask()).resolves.toStrictEqual(DONE);
    }, 60_000);

    // Each channel is a call of its own, which says who comes in and who goes out (setChannelMembers).
    it("keeps the channels two people give and take at once", async () => {
      const channel = async (name: string, agentIds: string[]) =>
        await pageOf(ana).call<string>("createChannel", {
          agentIds,
          name: `${name}-${serial}`,
        });
      const [hers, theirs, left, both] = [
        await channel("hers", []),
        await channel("theirs", []),
        await channel("left", [id]),
        await channel("both", []),
      ];
      const ends = await Promise.all([
        members(ana, hers, { add: [id] }),
        members(bia, theirs, { add: [id] }),
        members(ana, left, { remove: [id] }),
        members(ana, both, { add: [id] }),
        members(bia, both, { add: [id] }),
      ]);
      expect(ends).toStrictEqual(ends.map(() => DONE));
      const { rows } = await sql.query<{ id: string }>(
        "SELECT id FROM conversations WHERE kind = 'channel' AND $1 = ANY(agent_ids)",
        [id]
      );
      expect(new Set(rows.map((row) => row.id))).toStrictEqual(
        new Set([hers, theirs, both])
      );
    }, 60_000);
  }
);
