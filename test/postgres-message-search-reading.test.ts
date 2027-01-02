// What the message search reads on PostgreSQL to answer as if it had read every message: that it finds the same, in the
// same order, and how little it takes. test/postgres-message-search.test.ts has what it finds and who sees it.
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Pool, PoolClient, QueryResult } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { searchMessages } from "../src/core/postgres/history";
import { openPool } from "../src/core/postgres/installation";
import { PostgresPeople } from "../src/core/postgres/people";
import { foldText } from "../src/shared/fold-text";
import type { MessageHit } from "../src/shared/types";
import {
  cleanProof,
  connection,
  defaultRevocations,
  discardRevocations,
  FIXTURE,
  loadProof,
  prepareProof,
  startInstallation,
} from "./helpers/postgres-proof";

const { owner, general, closed } = FIXTURE;
const NOW = Date.UTC(2026, 5, 1);
const INVITED = NOW - 60_000;

interface Said {
  at: number;
  conversation?: string;
  text: string;
}
type Row = Record<string, unknown>;

// The same numbers on every run.
function numbers(seed: number): (below: number) => number {
  let last = seed;
  return (below) => {
    last = (last * 48_271) % 2_147_483_647;
    return last % below;
  };
}

// Letters whose accents are written in one character, in two, in another order or in none of PostgreSQL's tables, what
// a regular expression reads as syntax, other alphabets and emoji.
const PIECES = [
  "a,A,á,Á,ã,Å,é,ê,i,I,ı,İ,o,O,õ,ö,u,ü,c,ç,ñ,ß,1,0,9",
  "-,.,*,+,?,^,$,(,),[,],{,},|,%,_,\\,/, ,\n,\u00A0",
  "a\u0301,A\u030A,i\u0307,c\u0327\u0301,e\u0300\u0316,е\u0308",
  "\u212B,\u212A,\u1EA5,\u1E9E,\uFB01,\u2260,\u037E,\u1112,\uFE0F",
  "Σ,σ,ς,Ё,Ж,ж,한,하,が,か,字,𠮷,✅,…,“,—,Ɓ,ɓ,ſ,ŉ,👍🏽,👩‍💻",
].flatMap((line) => line.split(","));
const WRITTEN: ((text: string) => string)[] = [
  (text) => text,
  foldText,
  (text) => text.toUpperCase(),
  (text) => text.toLowerCase(),
  (text) => text.normalize("NFD"),
  (text) => text.normalize("NFC"),
];

const ids = (hits: MessageHit[]): string[] => hits.map((hit) => hit.messageId);

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "what a message search reads on PostgreSQL",
  () => {
    let root = "";
    let pool: Pool;
    let member = "";
    let serial = 0;

    // Messages by the owner, written in this order. Gives back their ids.
    async function say(messages: Said[]): Promise<string[]> {
      const names = messages.map(() => {
        serial += 1;
        return `reading-${serial}`;
      });
      await pool.query(
        `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at)
         SELECT id, conversation, 'person', $1, text, at
           FROM unnest($2::text[], $3::text[], $4::text[], $5::bigint[]) WITH ORDINALITY AS said (id, conversation, text, at, n) ORDER BY n`,
        [
          owner,
          names,
          messages.map(({ conversation = general }) => conversation),
          messages.map(({ text }) => text),
          messages.map(({ at }) => at),
        ]
      );
      return names;
    }
    const many = async (
      count: number,
      one: (i: number) => Said
    ): Promise<string[]> =>
      await say(Array.from({ length: count }, (_, i) => one(i)));

    const search = async (
      id: string,
      q: string,
      from = pool
    ): Promise<MessageHit[]> => await searchMessages(from, { id }, { q }, NOW);

    // The same search, telling what the database sends of the messages. `before` goes ahead of their read, and gets it.
    async function watched(
      q: string,
      before?: (
        client: PoolClient,
        text: string,
        values?: unknown[]
      ) => Promise<unknown>
    ): Promise<{ hits: MessageHit[]; sent: Row[][] }> {
      const sent: Row[][] = [];
      const client = await pool.connect();
      const query = async (
        text: string,
        values?: unknown[]
      ): Promise<QueryResult<Row>> => {
        const ofMessages = text.includes("FROM messages");
        if (ofMessages) {
          await before?.(client, text, values);
        }
        const result = await client.query<Row>(text, values);
        if (ofMessages) {
          sent.push(result.rows);
        }
        return result;
      };
      const release = (broken?: Error): void => {
        client.release(broken);
      };
      const connect = async () => await Promise.resolve({ query, release });
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- all of a pool that a search uses
      const one = { connect } as unknown as Pool;
      return {
        hits: await searchMessages(one, { id: owner }, { q }, NOW),
        sent,
      };
    }

    beforeAll(async () => {
      const folder = mkdtempSync(path.join(tmpdir(), "pg-search-reading-"));
      root = path.join(folder, "proof");
      await prepareProof(root);
      const [installation] = loadProof(root);
      if (installation === undefined) {
        throw new Error("no installation");
      }
      pool = await startInstallation(installation);
      const people = new PostgresPeople(pool);
      const { code } = await people.createInvite(
        { id: owner },
        { role: "member" },
        INVITED
      );
      const joined = await people.join(code, "Bia", INVITED + 1);
      if ("error" in joined) {
        throw new Error(joined.error);
      }
      member = joined.person.id;
      await pool.query(
        "INSERT INTO agents (id, name, handle, created_at, updated_at) VALUES ('lia', 'Lia', 'lia', 1, 1)"
      );
      await pool.query(
        "INSERT INTO conversations (id, kind, name, owner, created_at) VALUES ('private', 'dm', 'lia', $1, 1), ('hers', 'dm', 'lia', $2, 1)",
        [owner, member]
      );
    }, 300_000);

    afterEach(async () => {
      await pool.query("DELETE FROM messages WHERE id LIKE 'reading-%'");
    });

    afterAll(async () => {
      await pool.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    it("finds what reading every message would, whatever is written and searched for", async () => {
      const random = numbers(1614);
      const pick = (all: readonly string[]): string =>
        all[random(all.length)] ?? "";
      // Few times and few conversations, so many messages share one.
      const said = Array.from({ length: 300 }, () => ({
        at: NOW - random(40),
        conversation: pick([general, closed, "private"]),
        text: Array.from({ length: 1 + random(14) }, () => pick(PIECES)).join(
          ""
        ),
      }));
      const names = await say(said);
      const newest = said
        .map((one, i) => ({ ...one, id: names[i] }))
        .toReversed()
        .toSorted((a, b) => b.at - a.at);
      // The search as it was when it read them all and compared each one here.
      const readingAll = (q: string): (string | undefined)[] => {
        const found = newest
          .filter(({ text }) => foldText(text).includes(foldText(q)))
          .slice(0, 300);
        const turns = [...new Set(found.map((one) => one.conversation))];
        return turns
          .flatMap((turn) => found.filter((one) => one.conversation === turn))
          .toSorted((a, b) => b.at - a.at)
          .slice(0, 8)
          .map(({ id }) => id);
      };
      const asked = Array.from({ length: 300 }, () => {
        const text = said[random(said.length)]?.text ?? "";
        const from = random(text.length);
        const words = text.slice(from, from + 2 + random(5));
        return (WRITTEN[random(WRITTEN.length)]?.(words) ?? words).trim();
      }).filter((q) => q.length >= 2);
      // All at once, the last one waits for its connection longer than the installation's own pool lets it.
      const patient = openPool({
        ...connection(loadProof(root)[0]!, "app"),
        connectionTimeoutMillis: 60_000,
      });
      try {
        const answers = await Promise.all(
          asked.map(async (q) => ({
            found: ids(await search(owner, q, patient)),
            q,
          }))
        );
        expect(answers).toStrictEqual(
          asked.map((q) => ({ found: readingAll(q), q }))
        );
        const some = answers.filter(({ found }) => found.length > 0);
        expect(some.length).toBeGreaterThan(150);
      } finally {
        await patient.end();
      }
    }, 60_000);

    it("reads a few of the messages with a common word, none without the words, and of each only what it shows", async () => {
      const names = await many(500, (i) => ({
        at: NOW - i,
        text: `o relatório ${i}`,
      }));
      const common = await watched("RELATORIO");
      expect(ids(common.hits)).toStrictEqual(names.slice(0, 8));
      expect(common.sent.map((rows) => rows.length)).toStrictEqual([64]);
      expect(Object.keys(common.sent[0]?.[0] ?? {}).toSorted()).toStrictEqual([
        "at",
        "author_id",
        "author_kind",
        "conversation_id",
        "id",
        "routine_run",
        "text",
        "thread_id",
      ]);
      await expect(watched("pêssego")).resolves.toStrictEqual({
        hits: [],
        sent: [[]],
      });
    });

    it("stops going through the texts once it has as many as it asked for", async () => {
      await many(500, (i) => ({ at: NOW - i, text: `o relatório ${i}` }));
      const plans: string[] = [];
      await watched("relatorio", async (client, text, values) => {
        const { rows } = await client.query<Row>(
          `EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF) ${text}`,
          values
        );
        plans.push(rows.map((row) => String(row["QUERY PLAN"])).join("\n"));
      });
      expect(plans).toHaveLength(1);
      // A text is only read by its place, one place at a time.
      expect(plans[0]).toMatch(/Tid Scan on messages.* loops=64\)/u);
    });

    it("goes on past messages that only looked as if they had the words", async () => {
      const [found] = await say([{ at: NOW - 2000, text: "o ok de ontem" }]);
      // To PostgreSQL each of these may be any letter.
      await many(1100, (i) => ({ at: NOW - i, text: "✅✅" }));
      const { hits, sent } = await watched("ok");
      expect(ids(hits)).toStrictEqual([found]);
      expect(sent.map((rows) => rows.length)).toStrictEqual([64, 1024, 1101]);
      // No message can have this character, and PostgreSQL takes none in a question either.
      await expect(search(owner, "\0\0")).resolves.toStrictEqual([]);
    });

    it("goes on past what is from before the history limit, as far as the 300 newest", async () => {
      const hers = await say([
        { at: INVITED - 1000, conversation: "hers", text: "folha minha" },
      ]);
      const before = (i: number): Said => ({
        at: INVITED - 1 - i,
        text: "folha anterior",
      });
      await many(299, before);
      expect(ids(await search(member, "folha"))).toStrictEqual(hers);
      await say([before(299)]);
      await expect(search(member, "folha")).resolves.toStrictEqual([]);
      await expect(search(owner, "folha")).resolves.toHaveLength(8);
    });

    it("keeps the messages of one millisecond by conversation, also one it hadn't read yet", async () => {
      const [last] = await say([{ at: NOW - 1, text: "girassol" }]);
      const others = await many(70, () => ({
        at: NOW - 1,
        conversation: closed,
        text: "girassol",
      }));
      const [first] = await say([{ at: NOW, text: "girassol" }]);
      expect(ids(await search(owner, "girassol"))).toStrictEqual([
        first,
        last,
        ...others.toReversed().slice(0, 6),
      ]);
    });

    it("leaves out an answer kept aside", async () => {
      const [id] = await say([{ at: NOW, text: "resposta guardada" }]);
      await expect(search(owner, "guardada")).resolves.toHaveLength(1);
      await pool.query(
        "UPDATE messages SET saved_answer = 'outra' WHERE id = $1",
        [id]
      );
      await expect(search(owner, "guardada")).resolves.toStrictEqual([]);
    });

    it("gives up after ten seconds", async () => {
      await say([{ at: NOW, text: "mensagem de hoje" }]);
      const limits: unknown[] = [];
      const { hits } = await watched("mensagem", async (client) => {
        const { rows } = await client.query<Row>("SHOW statement_timeout");
        limits.push(...rows);
      });
      expect(hits).toHaveLength(1);
      expect(limits).toStrictEqual([{ statement_timeout: "10s" }]);
    });

    it("fails when its time is over, instead of finding nothing", async () => {
      await say([{ at: NOW, text: "mensagem de hoje" }]);
      // What PostgreSQL says then, without waiting for it.
      const over =
        "DO $$ BEGIN RAISE EXCEPTION 'canceling statement due to statement timeout' USING ERRCODE = '57014'; END $$";
      await expect(
        watched("mensagem", async (client) => await client.query(over))
      ).rejects.toMatchObject({ code: "57014" });
      await expect(search(owner, "mensagem")).resolves.toHaveLength(1);
    });
  }
);
