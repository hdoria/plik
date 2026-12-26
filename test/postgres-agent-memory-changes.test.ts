// Two people over the same memory of an agent (docs/postgres-agent-memories.md),
// through signed-in pages of the built server and a real PostgreSQL. A page says
// which words it read; the server compares them and writes in one transaction, so
// whoever comes second is told, and nobody's words go unseen. What a phone sends
// is in test/postgres-phone-memories.test.ts.
// Needs `npm run build` and Docker: runs only with POSTGRES_PROOF=1.
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { keepMemory, signedIn } from "./helpers/kept-memory";
import type { MemoryPlace } from "./helpers/kept-memory";
import { openPage, waitFor } from "./helpers/postgres-page";
import type { Page } from "./helpers/postgres-page";

const NOTE = "Invoices leave on the 5th";
const CHANGED = "changed";
const GONE = "not-found";

interface End {
  code: string | null;
  // All that the page got with the refusal.
  said: string;
}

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
  return { code: null, said: "" };
};

describe.skipIf(!builtServerReady)(
  "an agent's memory two people change",
  () => {
    let server: BuiltServer;
    let place: MemoryPlace;
    // Whoever approved it, and the owner, who may change it too.
    let bia: Page;
    let ana: Page;
    // Reads the channel, and may not change it.
    let caio: Page;
    let id = "";

    const words = async (): Promise<string[]> => {
      const { rows } = await server.admin.query<{ body: string }>(
        "SELECT body FROM agent_memories WHERE id = $1",
        [id]
      );
      return rows.map((row) => row.body);
    };
    const edit = async (
      page: Page,
      text: string,
      was?: unknown
    ): Promise<End> =>
      await endOf(
        page.call("editAgentMemory", {
          id,
          text,
          ...(was === undefined ? {} : { was }),
        })
      );
    const remove = async (page: Page, was?: unknown): Promise<End> =>
      await endOf(
        page.call("removeAgentMemory", {
          id,
          ...(was === undefined ? {} : { was }),
        })
      );
    // Every one of these reaches the memory while someone else holds it, so none
    // read it after another had written.
    const atOnce = async (
      ...asks: (() => Promise<End>)[]
    ): Promise<(string | null)[]> => {
      const c = await server.admin.connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT 1 FROM agent_memories WHERE id = $1 FOR UPDATE", [
          id,
        ]);
        const ends = asks.map(async (ask) => await ask());
        await waitFor("both waiting for the memory", async () => {
          const { rows } = await server.admin.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%agent_memories%'"
          );
          return rows[0]?.n === asks.length;
        });
        await c.query("COMMIT");
        const all = await Promise.all(ends);
        return all.map((end) => end.code);
      } finally {
        c.release();
      }
    };

    beforeAll(async () => {
      server = await builtServer("Pomar");
      const people = await signedIn(server, ["Bia", "Caio"]);
      const pages = await Promise.all(
        people.map(
          async ({ key }) =>
            await openPage(server.url, { cookie: `tucano=${key}` })
        )
      );
      const [first, second, third] = pages;
      const [, approver] = people;
      if (!(first && second && third && approver)) {
        throw new Error("Three people are needed");
      }
      [ana, bia, caio] = [first, second, third];
      const agent = await ana.call<{ id: string }>("createAgent", {
        name: "Vera",
      });
      const channel = await ana.call<string>("createChannel", {
        name: "vendas",
      });
      await bia.call("sendMessage", {
        conversationId: channel,
        text: "keep this",
      });
      place = {
        agentId: agent.id,
        conversationId: channel,
        keptBy: approver.id,
      };
    }, 300_000);

    beforeEach(async () => {
      id = randomUUID();
      await keepMemory(server, place, id, NOTE);
    });

    afterAll(async () => {
      for (const page of [ana, bia, caio]) {
        page?.close();
      }
      await server?.clean();
    }, 120_000);

    it("keeps one of two changes made at once, and tells the other, who may then go over it", async () => {
      const ends = await atOnce(
        async () => await edit(ana, "On the 6th", NOTE),
        async () => await edit(bia, "On the 7th", NOTE)
      );
      expect([
        [CHANGED, null],
        [null, CHANGED],
      ]).toContainEqual(ends);
      const [kept, loser, theirs] =
        ends[0] === null
          ? ["On the 6th", bia, "On the 7th"]
          : (["On the 7th", ana, "On the 6th"] as const);
      await expect(words()).resolves.toStrictEqual([kept]);
      // Again over what they had read: still told, and nothing written.
      await expect(edit(loser, theirs, NOTE)).resolves.toMatchObject({
        code: CHANGED,
      });
      await expect(words()).resolves.toStrictEqual([kept]);
      // Over the words there now.
      await expect(edit(loser, theirs, kept)).resolves.toMatchObject({
        code: null,
      });
      await expect(words()).resolves.toStrictEqual([theirs]);
    }, 60_000);

    it("never loses a change to someone who deletes it at the same time", async () => {
      const [changed, deleted] = await atOnce(
        async () => await edit(ana, "On the 6th", NOTE),
        async () => await remove(bia, NOTE)
      );
      // Whichever came first, the other did nothing and was told why.
      expect([
        [null, CHANGED, ["On the 6th"]],
        [GONE, null, []],
      ]).toContainEqual([changed, deleted, await words()]);
    }, 60_000);

    it("is not deleted over words nobody read, and is over the ones there now", async () => {
      await edit(ana, "On the 6th", NOTE);
      await expect(remove(bia, NOTE)).resolves.toMatchObject({ code: CHANGED });
      await expect(words()).resolves.toStrictEqual(["On the 6th"]);
      await expect(remove(bia, "On the 6th")).resolves.toMatchObject({
        code: null,
      });
      await expect(words()).resolves.toStrictEqual([]);
      // Gone, it says which refusal it is: a page has nothing left to delete.
      await expect(remove(ana, NOTE)).resolves.toMatchObject({ code: GONE });
      await expect(edit(ana, "On the 8th", NOTE)).resolves.toMatchObject({
        code: GONE,
      });
    }, 60_000);

    it("reads an empty text as words that aren't there, and the same words twice as one change", async () => {
      await expect(edit(ana, "Mine", "")).resolves.toMatchObject({
        code: CHANGED,
      });
      await expect(remove(ana, "")).resolves.toMatchObject({ code: CHANGED });
      await expect(words()).resolves.toStrictEqual([NOTE]);
      // The first answer was lost on the way, and the page asks again.
      await edit(ana, "On the 6th", NOTE);
      await expect(edit(ana, " On the 6th ", NOTE)).resolves.toMatchObject({
        code: null,
      });
      await expect(words()).resolves.toStrictEqual(["On the 6th"]);
      await expect(edit(ana, "Mine", 6)).resolves.toMatchObject({
        code: "none",
      });
    }, 60_000);

    it("goes on as before for a page that doesn't say what it read", async () => {
      await edit(ana, "On the 6th", NOTE);
      await expect(edit(bia, "On the 7th")).resolves.toMatchObject({
        code: null,
      });
      await expect(edit(bia, "On the 8th", null)).resolves.toMatchObject({
        code: null,
      });
      await expect(words()).resolves.toStrictEqual(["On the 8th"]);
      await expect(remove(bia)).resolves.toMatchObject({ code: null });
      await expect(words()).resolves.toStrictEqual([]);
    }, 60_000);

    it("tells its words, or that they changed, to nobody who may not change it", async () => {
      await edit(ana, "On the 6th", NOTE);
      // Reads the channel, but neither approved it nor manages agents.
      const refused = await Promise.all([
        edit(caio, "Mine", NOTE),
        remove(caio, NOTE),
      ]);
      expect(refused.map((end) => end.code)).toStrictEqual(["none", "none"]);
      expect(JSON.stringify(refused)).not.toContain("On the");
      await ana.call("setChannelPeople", {
        id: place.conversationId,
        people: [place.keptBy],
      });
      // Out of the channel, it is as if it weren't there, whatever they say of it.
      const gone = await Promise.all(
        [NOTE, "On the 6th"].flatMap((was) => [
          edit(caio, "Mine", was),
          remove(caio, was),
        ])
      );
      expect(new Set(gone.map((end) => end.code))).toStrictEqual(
        new Set([GONE])
      );
      expect(JSON.stringify(gone)).not.toContain("On the");
      await expect(words()).resolves.toStrictEqual(["On the 6th"]);
    }, 60_000);
  }
);
