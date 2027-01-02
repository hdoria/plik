// The search's page of results on PostgreSQL (searchResults): what each filter and each page brings, and that none of
// them tells of a conversation, an author or a message that whoever asks doesn't see. Everyone and everything is made up.
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { PostgresChat } from "../src/core/postgres/chat";
import { PostgresDocuments } from "../src/core/postgres/documents";
import { PostgresPeople } from "../src/core/postgres/people";
import { Refusal } from "../src/core/postgres/refusal";
import { PostgresWiki } from "../src/core/postgres/wiki";
import type { PostgresMethod } from "../src/server/postgres-chat";
import { serveSearchResults } from "../src/server/postgres-search";
import { setLang } from "../src/shared/lang";
import type {
  SearchRequest,
  SearchResults,
} from "../src/shared/search-results";
import type { PersonAccess } from "../src/shared/types";
import {
  cleanProof,
  defaultRevocations,
  discardRevocations,
  FIXTURE,
  loadProof,
  prepareProof,
  revocationsOf,
  startInstallation,
} from "./helpers/postgres-proof";

const { owner, general, closed } = FIXTURE;
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 5, 1);
// A channel's messages from before it are the owner's (the first invitation).
const INVITED = NOW - 100 * DAY;

interface Said {
  at?: number;
  author?: string;
  conversation?: string;
  id?: string;
  text: string;
  thread?: string;
}
type Asked = Partial<SearchRequest>;
type Hits<K extends SearchResults["kind"]> = Extract<
  SearchResults,
  { kind: K }
>["hits"];

const messageIds = (page: SearchResults): string[] =>
  page.kind === "messages" ? page.hits.map((hit) => hit.messageId) : [];
// The conversations its messages are of.
const wheres = (page: SearchResults): string[] =>
  page.kind === "messages"
    ? [...new Set(page.hits.map((hit) => hit.conversationId))]
    : [];
const titles = (page: SearchResults): string[] =>
  page.kind === "wiki" ? page.hits.map((hit) => hit.title) : [];
const wikiHits = (answered: SearchResults): Hits<"wiki"> =>
  answered.kind === "wiki" ? answered.hits : [];
const files = (page: SearchResults): string[] =>
  page.kind === "documents" ? page.hits.map((hit) => hit.doc.name) : [];
// Any text, as one of these answers has it.
const SOME: unknown = expect.any(String);
const COLLECTIVE: unknown = expect.stringContaining("coletivas");
const SIGNED: unknown = expect.stringMatching(/^[\w-]{22}$/u);
const inside = (cursor: string | undefined): object => {
  const place: unknown = JSON.parse(
    Buffer.from(cursor ?? "", "base64url").toString("utf-8")
  );
  return typeof place === "object" && place !== null ? place : {};
};
const made = (place: unknown): string =>
  Buffer.from(JSON.stringify(place)).toString("base64url");
const why = async (asked: Promise<unknown>): Promise<string> => {
  try {
    await asked;
  } catch (error) {
    return error instanceof Refusal ? error.message : "not a refusal";
  }
  return "answered";
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a page of the search's results on PostgreSQL",
  () => {
    let root = "";
    let pool: Pool;
    let chat: PostgresChat;
    let documents: PostgresDocuments;
    let wiki: PostgresWiki;
    let answer: PostgresMethod;
    // A member who sees everything open, one who sees only some agents and channels.
    let bia = "";
    let carl = "";
    let serial = 0;

    const search = async (
      who: string,
      asked: Asked & { q: string }
    ): Promise<SearchResults> =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what this method answers
      (await answer({
        now: NOW,
        params: { kind: "messages", ...asked },
        person: { about: "", id: who, name: who, role: "member" },
      })) as SearchResults;

    // Every page, one after the other.
    const pages = async (
      who: string,
      asked: Asked & { q: string },
      most = 20
    ): Promise<SearchResults[]> => {
      const all: SearchResults[] = [];
      let cursor: string | undefined;
      do {
        // oxlint-disable-next-line no-await-in-loop -- each page says where the next one starts
        const page = await search(who, {
          ...asked,
          ...(cursor === undefined ? {} : { cursor }),
        });
        all.push(page);
        cursor = page.next;
      } while (cursor !== undefined && all.length < most);
      return all;
    };

    // Messages written in this order. Gives back their ids. By "person:<id>" or "agent:<id>", the owner when not said.
    const say = async (messages: Said[]): Promise<string[]> => {
      const ids = messages.map(({ id }) => {
        serial += 1;
        return id ?? `found-${String(serial).padStart(5, "0")}`;
      });
      const authors = messages.map(({ author = `person:${owner}` }) =>
        author.split(":")
      );
      await pool.query(
        `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at, thread_id)
         SELECT id, conversation, kind, author, text, at, thread
           FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::bigint[], $7::text[])
             WITH ORDINALITY AS said (id, conversation, kind, author, text, at, thread, n) ORDER BY n`,
        [
          ids,
          messages.map(({ conversation = general }) => conversation),
          authors.map(([kind]) => kind),
          authors.map(([, id]) => id),
          messages.map(({ text }) => text),
          messages.map(({ at = NOW }) => at),
          messages.map(({ thread }) => thread ?? null),
        ]
      );
      return ids;
    };
    const many = async (
      count: number,
      one: (i: number) => Said
    ): Promise<string[]> =>
      await say(Array.from({ length: count }, (_, i) => one(i)));

    // Messages nobody looks for, `count` of them, one each millisecond before `until`.
    const straw = async (count: number, until: number): Promise<void> => {
      await pool.query(
        `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at)
         SELECT 'found-straw-' || i, $1, 'person', $2, 'palha ' || i, $3::bigint - i FROM generate_series(1, $4::int) AS t (i)`,
        [general, owner, until, count]
      );
    };

    const join = async (
      name: string,
      access?: PersonAccess
    ): Promise<string> => {
      const people = new PostgresPeople(pool);
      const { code } = await people.createInvite(
        { id: owner },
        { role: "member", ...(access === undefined ? {} : { access }) },
        INVITED
      );
      const joined = await people.join(code, name, INVITED + 1);
      if ("error" in joined) {
        throw new Error(joined.error);
      }
      return joined.person.id;
    };

    const write = async (title: string, body: string, at: number) => {
      await wiki.save(owner, { body, title }, at);
    };

    const file = async (
      folderId: string,
      name: string,
      at: number,
      text = "Texto fictício"
    ) =>
      await documents.add(
        owner,
        { data: Buffer.from(text).toString("base64"), folderId, name },
        at
      );
    const folder = async (
      name: string,
      people: Record<string, "view">
    ): Promise<string> => {
      const { value } = await documents.saveFolder(owner, {
        access: { agents: {}, everyone: null, people, sectors: {} },
        name,
        parentId: null,
        rule: "",
      });
      return value.id;
    };

    beforeAll(async () => {
      setLang("en");
      root = path.join(
        mkdtempSync(path.join(tmpdir(), "pg-results-")),
        "proof"
      );
      await prepareProof(root);
      const [installation] = loadProof(root);
      if (installation === undefined) {
        throw new Error("no installation");
      }
      pool = await startInstallation(installation);
      chat = new PostgresChat(pool, {
        revocations: revocationsOf(installation),
      });
      documents = new PostgresDocuments(pool);
      wiki = new PostgresWiki(pool);
      serveSearchResults(
        {
          register: (_method, registered) => {
            answer = registered;
          },
        },
        pool,
        { documents, wiki }
      );
      await pool.query(
        "INSERT INTO agents (id, name, handle, created_at, updated_at) VALUES ('lia', 'Lia', 'lia', 1, 1), ('sec', 'Secretaria', 'sec', 1, 1)"
      );
      bia = await join("Bia");
      carl = await join("Carl", {
        agents: ["lia"],
        channels: [general],
        mode: "picked",
        sectors: [],
      });
    }, 300_000);

    afterEach(async () => {
      await pool.query("DELETE FROM messages WHERE id LIKE 'found-%'");
    });

    afterAll(async () => {
      await pool.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    it("finds the message, its thread, who wrote it and where, without accents or case", async () => {
      const [first, reply] = await say([
        { at: NOW - 5, id: "found-root", text: "O relatório das Ações saiu" },
        {
          author: "agent:lia",
          id: "found-reply",
          text: "Anexei o RELATÓRIO em março",
          thread: "found-root",
        },
      ]);
      await expect(search(bia, { q: "relatorio" })).resolves.toStrictEqual({
        hits: [
          {
            at: NOW,
            author: "Lia",
            conversationId: general,
            messageId: reply,
            snippet: "Anexei o RELATÓRIO em março",
            threadId: first,
            where: "#alpha-general",
          },
          {
            at: NOW - 5,
            author: SOME,
            conversationId: general,
            messageId: first,
            snippet: "O relatório das Ações saiu",
            where: "#alpha-general",
          },
        ],
        kind: "messages",
      });
    });

    it("keeps to the author, the conversation and the period together, each one leaving something out", async () => {
      const text = "orçamento revisto";
      const from = NOW - 3 * DAY;
      const before = NOW - DAY;
      const [wanted, edge] = await say([
        { at: from, author: "agent:lia", text },
        { at: before - 1, author: "agent:lia", text },
        { at: from - 1, author: "agent:lia", text },
        { at: before, author: "agent:lia", text },
        { at: from, author: "agent:sec", text },
        { at: from, author: "person:lia", text },
        { at: from, author: "agent:lia", conversation: closed, text },
        { at: from, author: "agent:lia", text: "outro assunto" },
      ]);
      const all = {
        author: "agent:lia",
        before,
        conversationId: general,
        from,
        q: "orcamento",
      };
      expect(messageIds(await search(owner, all))).toStrictEqual([
        edge,
        wanted,
      ]);
      // Without one of them, what it left out is there.
      const { author: _a, ...anyone } = all;
      const { conversationId: _c, ...anywhere } = all;
      const { from: _f, ...sinceEver } = all;
      const { before: _b, ...untilNow } = all;
      expect(messageIds(await search(owner, anyone))).toHaveLength(4);
      expect(messageIds(await search(owner, anywhere))).toHaveLength(3);
      expect(messageIds(await search(owner, sinceEver))).toHaveLength(3);
      expect(messageIds(await search(owner, untilNow))).toHaveLength(3);
    });

    it("goes through every message once, newest first, with many of them in one millisecond", async () => {
      const ids = await many(100, (i) => ({
        at: NOW - (i % 5 === 0 ? i : 7),
        conversation: i % 3 === 0 ? closed : general,
        text: `reunião ${i}`,
      }));
      const all = await pages(owner, { q: "reuniao" });
      expect(all.map((page) => page.hits.length)).toStrictEqual([
        30, 30, 30, 10,
      ]);
      expect(all.some((page) => page.searchedTo !== undefined)).toBeFalsy();
      const found = all.flatMap(messageIds);
      expect(found.toSorted()).toStrictEqual(ids.toSorted());
      const times = all.flatMap((page) =>
        page.kind === "messages" ? page.hits.map((hit) => hit.at) : []
      );
      expect(times).toStrictEqual(times.toSorted((a, b) => b - a));
    });

    it("neither repeats nor skips when messages come and go between two pages", async () => {
      const ids = await many(45, (i) => ({
        at: NOW - i,
        text: "ata da reunião",
      }));
      const first = await search(owner, { q: "ata da" });
      expect(messageIds(first)).toStrictEqual(ids.slice(0, 30));
      await say([{ at: NOW + 1, text: "ata da reunião nova" }]);
      // The very one the first page ended on.
      await pool.query("DELETE FROM messages WHERE id = $1", [ids[29]]);
      const second = await search(owner, {
        cursor: first.next ?? "",
        q: "ata da",
      });
      expect(messageIds(second)).toStrictEqual(ids.slice(30));
      expect(second).not.toHaveProperty("next");
    });

    it("finds what is older than what Go to looks at", async () => {
      const [old] = await say([
        { at: NOW - 900 * DAY, text: "contrato antigo" },
      ]);
      expect(
        messageIds(await search(owner, { q: "contrato antigo" }))
      ).toStrictEqual([old]);
    });

    it("says how far back it looked when it stops before the end, and goes on from there", async () => {
      const [needle] = await say([{ at: NOW - 30_000, text: "agulha" }]);
      await straw(20_000, NOW);
      const stopped = await search(owner, { q: "agulha" });
      expect(stopped).toStrictEqual({
        hits: [],
        kind: "messages",
        next: SOME,
        searchedTo: NOW - 20_000,
      });
      const rest = await search(owner, {
        cursor: stopped.next ?? "",
        q: "agulha",
      });
      expect(messageIds(rest)).toStrictEqual([needle]);
      expect(rest).not.toHaveProperty("next");
      // Looking for one author doesn't read any further.
      await expect(
        search(owner, { author: "agent:lia", q: "palha" })
      ).resolves.toMatchObject({ hits: [], searchedTo: NOW - 20_000 });
      // A period starts right at it.
      expect(
        messageIds(await search(owner, { before: NOW - 29_000, q: "agulha" }))
      ).toStrictEqual([needle]);
    }, 60_000);

    it("stops after comparing many texts that only might have the words", async () => {
      const [found] = await say([{ at: NOW - 5000, text: "o ok de ontem" }]);
      // To PostgreSQL each of these may be any letter.
      await many(600, (i) => ({ at: NOW - i, text: "✅✅" }));
      const all = await pages(owner, { q: "ok" });
      expect(all.map((page) => page.hits.length)).toStrictEqual([0, 1]);
      expect(all[0]?.searchedTo).toBe(NOW - 575);
      expect(all.flatMap(messageIds)).toStrictEqual([found]);
    });

    it("stops at so many bytes of text, and brings the rest on the next pages", async () => {
      const ids = await many(12, (i) => ({
        at: NOW - i,
        text: `ofício ${"x".repeat(1_000_000)}`,
      }));
      const all = await pages(owner, { q: "oficio" });
      expect(all.length).toBeGreaterThan(1);
      expect(all[0]?.searchedTo).toBeDefined();
      expect(all.flatMap(messageIds)).toStrictEqual(ids);
    }, 60_000);

    it("gives a conversation that someone doesn't read the answer of one that isn't there", async () => {
      await many(40, (i) => ({
        at: NOW - i,
        conversation: closed,
        text: "salário do time",
      }));
      const none = await search(bia, {
        conversationId: "nowhere",
        q: "salario",
      });
      expect(none).toStrictEqual({ hits: [], kind: "messages" });
      await expect(
        search(bia, { conversationId: closed, q: "salario" })
      ).resolves.toStrictEqual(none);
      await expect(search(bia, { q: "salario" })).resolves.toStrictEqual(none);
      await expect(
        search(owner, { conversationId: closed, q: "salario" })
      ).resolves.toMatchObject({
        hits: { length: 30 },
        next: SOME,
      });
    });

    it("gives an agent that someone doesn't see the answer of one that isn't there, also when it stops short", async () => {
      const text = "plano do trimestre";
      const [hidden] = await say([{ author: "agent:sec", text }]);
      // It is there to read, without its author's name. The filter would tell whose it is.
      await expect(search(carl, { q: "trimestre" })).resolves.toMatchObject({
        hits: [{ author: "", messageId: hidden }],
      });
      const asked = async (who: string, author: string) =>
        await search(who, { author, q: "trimestre" });
      await expect(asked(carl, "agent:sec")).resolves.toStrictEqual(
        await asked(carl, "agent:nobody")
      );
      expect(messageIds(await asked(bia, "agent:sec"))).toStrictEqual([hidden]);
      await straw(20_000, NOW - 1);
      const nobody = await asked(carl, "agent:nobody");
      const secret = await asked(carl, "agent:sec");
      expect(nobody.searchedTo).toBe(NOW - 20_000);
      expect({ ...secret, next: "" }).toStrictEqual({ ...nobody, next: "" });
    }, 60_000);

    it("neither brings, counts nor hints at what is from before the history limit", async () => {
      const before = await many(40, (i) => ({
        at: INVITED - 1 - i,
        text: "folha anterior",
      }));
      const [after] = await say([{ at: INVITED, text: "folha atual" }]);
      await expect(search(bia, { q: "folha" })).resolves.toMatchObject({
        hits: [{ messageId: after }],
      });
      const page = await search(bia, { q: "folha" });
      expect(page).not.toHaveProperty("next");
      expect(page).not.toHaveProperty("searchedTo");
      await expect(
        search(bia, { before: INVITED, q: "folha" })
      ).resolves.toStrictEqual({ hits: [], kind: "messages" });
      const all = await pages(owner, { q: "folha" });
      expect(all.flatMap(messageIds)).toHaveLength(before.length + 1);
      // Nor does how far back it looked: enough of them to stop at, if they were read.
      await straw(20_000, INVITED - 100);
      await expect(search(bia, { q: "agulha" })).resolves.toStrictEqual({
        hits: [],
        kind: "messages",
      });
    }, 60_000);

    it("leaves out a closed channel from the next page on, once someone is taken out of it", async () => {
      await chat.setChannelPeople(
        { id: owner },
        { id: closed, people: [bia] },
        NOW
      );
      await many(80, (i) => ({
        at: NOW - i,
        conversation: i % 2 === 0 ? closed : general,
        text: "pauta da semana",
      }));
      const first = await search(bia, { q: "pauta" });
      expect(wheres(first).toSorted()).toStrictEqual(
        [closed, general].toSorted()
      );
      const alone = await search(bia, { conversationId: closed, q: "pauta" });
      expect(alone.next).toBeDefined();

      await chat.setChannelPeople(
        { id: owner },
        { id: closed, people: [] },
        NOW
      );
      const second = await search(bia, {
        cursor: first.next ?? "",
        q: "pauta",
      });
      expect(wheres(second)).toStrictEqual([general]);
      expect(second).not.toHaveProperty("next");
      await expect(
        search(bia, {
          conversationId: closed,
          cursor: alone.next ?? "",
          q: "pauta",
        })
      ).resolves.toStrictEqual({ hits: [], kind: "messages" });
    });

    it("goes on past answers kept aside, when a page has nothing else to read", async () => {
      const [asked, needle] = await say([
        { at: NOW - 30_000, text: "começo" },
        { at: NOW - 25_000, text: "agulha no palheiro" },
      ]);
      await straw(20_000, NOW);
      await pool.query(
        "UPDATE messages SET saved_answer = $1 WHERE id LIKE 'found-straw-%'",
        [asked]
      );
      const all = await pages(owner, { q: "agulha" });
      expect(all.flatMap(messageIds)).toStrictEqual([needle]);
      expect(all.at(-1)).not.toHaveProperty("next");
    }, 60_000);

    it("leaves out an answer kept aside and a message deleted", async () => {
      const [kept, deleted, here] = await say([
        { text: "resposta guardada" },
        { at: NOW - 1, text: "resposta apagada" },
        { at: NOW - 2, text: "resposta visível" },
      ]);
      await pool.query("UPDATE messages SET saved_answer = $2 WHERE id = $1", [
        kept,
        here,
      ]);
      await pool.query(
        "UPDATE messages SET text = '', deleted_at = 1 WHERE id = $1",
        [deleted]
      );
      expect(messageIds(await search(owner, { q: "resposta" }))).toStrictEqual([
        here,
      ]);
    });

    it("puts nothing in a cursor but the search it is of and the place of a message that was seen", async () => {
      const ids = await many(31, (i) => ({ at: NOW - i, text: "viagem" }));
      const page = await search(owner, { q: "viagem" });
      expect(inside(page.next)).toStrictEqual({
        at: NOW - 29,
        id: ids[29],
        of: SIGNED,
      });
      // One made up starts elsewhere, and brings no more than the same search does there.
      await many(5, () => ({ conversation: closed, text: "viagem sigilosa" }));
      const hers = await search(bia, { q: "viagem" });
      const from = made({
        ...inside(hers.next),
        at: Number.MAX_SAFE_INTEGER,
        id: "zzz",
      });
      expect(
        messageIds(await search(bia, { cursor: from, q: "viagem" }))
      ).toStrictEqual(ids.slice(0, 30));
      // The same search is the same, whoever asks: what makes it theirs is never in the cursor.
      expect(inside(hers.next)).toHaveProperty(
        "of",
        Object.entries(inside(page.next)).find(([name]) => name === "of")?.[1]
      );
    });

    it.each<[string, Asked & { q: string }, string]>([
      ["one letter", { q: " a " }, "Write at least 2 letters to search."],
      [
        "only accents",
        { q: "\u0301\u0301" },
        "Write at least 2 letters to search.",
      ],
      ["too many letters", { q: "a".repeat(201) }, "q"],
      [
        "a period that ends before it starts",
        { before: 5, from: 5, q: "ata" },
        "That period isn't valid: it has to end after it starts.",
      ],
      [
        "a time that is no number of milliseconds",
        { from: 1.5, q: "ata" },
        "That period isn't valid: it has to end after it starts.",
      ],
      ["an author of no kind", { author: "system:x", q: "ata" }, "author"],
      ["an author with no id", { author: "person:", q: "ata" }, "author"],
      [
        "an author of a wiki page",
        { author: "person:x", kind: "wiki", q: "ata" },
        "The author and the conversation filter only messages.",
      ],
      [
        "a document's conversation",
        { conversationId: general, kind: "documents", q: "ata" },
        "The author and the conversation filter only messages.",
      ],
      [
        "a character that no text has",
        { conversationId: "\0", q: "ata" },
        "That request isn't valid.",
      ],
      [
        "a cursor that says nothing",
        { cursor: "???", q: "ata" },
        "This search changed. Start it again.",
      ],
      [
        "a cursor of something else",
        { cursor: made({ at: 1, id: "x", of: "x" }), q: "ata" },
        "This search changed. Start it again.",
      ],
    ])("refuses %s, and says so", async (_name, asked, words) => {
      await expect(why(search(owner, asked))).resolves.toContain(words);
    });

    it("refuses a kind it doesn't have, and the cursor of other words or filters", async () => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as a page that isn't ours may ask
      const other = { kind: "people", q: "ata" } as unknown as Asked & {
        q: string;
      };
      await expect(why(search(owner, other))).resolves.toContain("kind");
      await many(31, (i) => ({ at: NOW - i, text: "ata" }));
      const { next: cursor = "" } = await search(owner, { q: "ata" });
      const changed = "This search changed. Start it again.";
      await expect(why(search(owner, { cursor, q: "atas" }))).resolves.toBe(
        changed
      );
      await expect(
        why(search(owner, { cursor, from: 1, q: "ata" }))
      ).resolves.toBe(changed);
      await expect(
        why(search(owner, { cursor, kind: "wiki", q: "ata" }))
      ).resolves.toBe(changed);
      await expect(
        why(search(owner, { conversationId: general, cursor, q: "ata" }))
      ).resolves.toBe(changed);
      await expect(why(search(owner, { cursor, q: " ata " }))).resolves.toBe(
        "answered"
      );
      const broken = made({ ...inside(cursor), at: "1" });
      await expect(
        why(search(owner, { cursor: broken, q: "ata" }))
      ).resolves.toBe(changed);
    });

    it("refuses whoever is no longer here", async () => {
      await expect(
        why(search("someone-else", { q: "ata" }))
      ).resolves.not.toMatch(/^(?:answered|not a refusal)$/u);
    });

    it("gives up after ten seconds, and fails then instead of finding nothing", async () => {
      await say([{ text: "mensagem de hoje" }]);
      const limits: unknown[] = [];
      const late = {
        connect: async () => {
          const client = await pool.connect();
          return {
            query: async (text: string, values?: unknown[]) => {
              if (text.includes("FROM messages")) {
                const { rows } = await client.query("SHOW statement_timeout");
                limits.push(...(rows as unknown[]));
                await client.query(
                  "DO $$ BEGIN RAISE EXCEPTION 'canceling statement due to statement timeout' USING ERRCODE = '57014'; END $$"
                );
              }
              return await client.query(text, values);
            },
            release: (broken?: Error) => {
              client.release(broken);
            },
          };
        },
      };
      let slow: PostgresMethod = answer;
      serveSearchResults(
        {
          register: (_method, registered) => {
            slow = registered;
          },
        },
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- all of a pool that a search uses
        late as unknown as Pool,
        { documents, wiki }
      );
      await expect(
        slow({
          now: NOW,
          params: { kind: "messages", q: "mensagem" },
          person: { about: "", id: owner, name: "", role: "owner" },
        })
      ).rejects.toThrow(/statement timeout/u);
      expect(limits).toStrictEqual([{ statement_timeout: "10s" }]);
    });

    describe("of the wiki", () => {
      it("goes through every page once, those with the words in their title first, and keeps to the period", async () => {
        const named = Array.from({ length: 23 }, (_, i) => `Férias ${i}`);
        const said = Array.from({ length: 20 }, (_, i) => `Página ${i}`);
        for (const [i, title] of named.entries()) {
          // oxlint-disable-next-line no-await-in-loop -- one page at a time, as people write them
          await write(title, "Nada aqui.", NOW - (i % 4));
        }
        for (const [i, title] of said.entries()) {
          // oxlint-disable-next-line no-await-in-loop -- as above
          await write(
            title,
            "As férias coletivas começam em dezembro.",
            NOW - i
          );
        }
        const all = await pages(bia, { kind: "wiki", q: "ferias" });
        expect(all.map((one) => one.hits.length)).toStrictEqual([20, 20, 3]);
        const order = all.flatMap(titles);
        expect(order.slice(0, 23).toSorted()).toStrictEqual(named.toSorted());
        expect(order.slice(23)).toStrictEqual(said);
        expect(wikiHits(all[2] ?? { hits: [], kind: "wiki" })[0]).toMatchObject(
          {
            at: NOW - 17,
            snippet: COLLECTIVE,
          }
        );
        const period = await pages(bia, {
          before: NOW - 1,
          from: NOW - 3,
          kind: "wiki",
          q: "ferias",
        });
        expect(
          period
            .flatMap(wikiHits)
            .every(({ at }) => at === NOW - 2 || at === NOW - 3)
        ).toBeTruthy();
        expect(period.flatMap(titles)).toHaveLength(13);
      });

      it("goes on with pages that have some of the words once none has them all", async () => {
        for (let i = 0; i < 25; i += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one page at a time, as people write them
          await write(
            `Cliente ${i}`,
            i < 22 ? "Fala de logística." : "Nada.",
            NOW - i
          );
        }
        const all = await pages(bia, {
          kind: "wiki",
          q: "logistica inexistente",
        });
        expect(all.map((one) => one.hits.length)).toStrictEqual([20, 2]);
        expect(new Set(all.flatMap(titles)).size).toBe(22);
      });
    });

    describe("of Documents", () => {
      it("goes through every file once, the latest first, in the folders someone sees and in the period", async () => {
        const open = await folder("Aberta", { [bia]: "view" });
        const shut = await folder("Fechada", {});
        for (let i = 0; i < 23; i += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one file at a time, as people bring them
          await file(open, `proposta ${i}.txt`, NOW - Math.floor(i / 6));
        }
        await file(shut, "proposta secreta.txt", NOW);
        const binned = await file(open, "proposta velha.txt", NOW);
        await documents.trash(owner, binned.id, NOW);

        const all = await pages(bia, { kind: "documents", q: "proposta" });
        expect(all.map((one) => one.hits.length)).toStrictEqual([20, 3]);
        expect(all.flatMap(files).toSorted()).toStrictEqual(
          Array.from({ length: 23 }, (_, i) => `proposta ${i}.txt`).toSorted()
        );
        const period = await search(bia, {
          before: NOW,
          from: NOW - 1,
          kind: "documents",
          q: "proposta",
        });
        expect(files(period).toSorted()).toStrictEqual(
          [6, 7, 8, 9, 10, 11].map((i) => `proposta ${i}.txt`).toSorted()
        );
      });

      it("leaves out a folder from the next page on, once someone loses it", async () => {
        const room = await folder("Sala", { [bia]: "view" });
        for (let i = 0; i < 22; i += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one file at a time, as people bring them
          await file(room, `planta ${i}.txt`, NOW - i);
        }
        const first = await search(bia, { kind: "documents", q: "planta" });
        expect(first).toMatchObject({
          hits: { length: 20 },
          next: SOME,
        });
        await documents.saveFolder(owner, {
          access: { agents: {}, everyone: null, people: {}, sectors: {} },
          id: room,
          name: "Sala",
          parentId: null,
          rule: "",
        });
        await expect(
          search(bia, {
            cursor: first.next ?? "",
            kind: "documents",
            q: "planta",
          })
        ).resolves.toStrictEqual({ hits: [], kind: "documents" });
      });
    });
  }
);
