// The server stops while someone waits for what they asked of the AI outside a
// conversation with an agent (src/core/ai/call-time.ts askOnce): a suggestion
// for a file, a question about documents, a proposal for the wiki, a summary or
// an agent's draft. The question is let go of at once and leaves nothing
// behind, and what was already answered is saved. The AI is the test's own: it
// says nothing, not even that it was let go of, until it is told what to. Only
// fabricated content. Run with POSTGRES_PROOF=1.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { AgentService, ReplyOutcome } from "../src/core/ai/service";
import { ADMINISTRATION_LOCK } from "../src/core/postgres/administration";
import { refuseUnanswered } from "../src/core/postgres/ai-services";
import { PostgresChat } from "../src/core/postgres/chat";
import { serveAgentDrafts } from "../src/server/postgres-agent-drafts";
import type { PostgresMethod } from "../src/server/postgres-chat";
import { serveDocuments } from "../src/server/postgres-documents";
import { serveKnowledge } from "../src/server/postgres-knowledge";
import { serveWikiSources } from "../src/server/postgres-wiki-sources";
import { L, setLang } from "../src/shared/lang";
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

const { general, owner, welcome } = FIXTURE;
const MINUTE = 60_000;
const file = (name: string) => ({
  data: Buffer.from("The contract ends on 2030-01-08").toString("base64"),
  name,
});

// An AI that thinks until it is told what to say. `asked`: the signal of each question.
const slowAi = () => {
  const asked: AbortSignal[] = [];
  const answer: { says?: (outcome: ReplyOutcome) => void } = {};
  const settled = new Promise<ReplyOutcome>((resolve) => {
    answer.says = resolve;
  });
  const service: AgentService = {
    model: "fake",
    reply: async (_request, signal) => {
      asked.push(signal);
      return await settled;
    },
  };
  return {
    asked,
    // Resolves once it has a question.
    given: async (): Promise<void> => {
      await vi.waitUntil(() => asked.length === 1, { timeout: 20_000 });
    },
    says: (text: string): void => {
      answer.says?.({ cut: false, ok: true, text });
    },
    service,
  };
};

// What it comes to, unless it still waits long after the server stopped.
const soon = async (told: Promise<unknown>): Promise<unknown> =>
  await Promise.race([told, wait(5000).then(() => "still waits")]);

// Why it was not answered.
const refusalOf = async (asked: Promise<unknown>): Promise<unknown> => {
  try {
    await asked;
    return "answered";
  } catch (error) {
    return error;
  }
};

const why = (outcome: ReplyOutcome | undefined, stopped: AbortSignal) => () => {
  refuseUnanswered(outcome, stopped);
};

describe("why a question to the AI has no answer", () => {
  const stopped = AbortSignal.abort();

  it("is that the server stopped, unless the service said why before", () => {
    setLang("en");
    const cutShort = L("core.ai.answerCutShort");
    expect(why({ ok: false, reason: "timeout" }, stopped)).toThrow(cutShort);
    expect(why(undefined, stopped)).toThrow(cutShort);
    expect(why({ ok: false, reason: "spending-limit" }, stopped)).toThrow(
      L("core.ai.spendingLimit")
    );
  });

  it("is not that when it was answered, or the server goes on", () => {
    const answer: ReplyOutcome = { cut: false, ok: true, text: "In 2030" };
    expect(why(answer, stopped)).not.toThrow();
    expect(
      why({ ok: false, reason: "timeout" }, new AbortController().signal)
    ).not.toThrow();
  });
});

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a question to the AI when the server stops, on PostgreSQL",
  () => {
    let root = "";
    let pool: Pool;
    let sql: Pool;
    let chat: PostgresChat;
    let docId = "";

    // Everything an answer changes.
    const all = async (): Promise<unknown> => {
      const { rows } = await sql.query(
        `SELECT (SELECT json_agg(d.id ORDER BY d.id) FROM documents d) AS files,
          (SELECT json_agg(a ORDER BY a.document_id) FROM document_arrivals a) AS arrivals,
          (SELECT json_agg(w ORDER BY w.seq) FROM wiki_changes w) AS changes,
          (SELECT json_agg(s) FROM channel_summaries s) AS channels,
          (SELECT json_agg(json_build_array(c.id, c.summary) ORDER BY c.id) FROM conversations c) AS conversations,
          (SELECT json_agg(json_build_array(m.id, m.thread_summary) ORDER BY m.id) FROM messages m) AS threads,
          (SELECT count(*) FROM agents) AS agents`
      );
      return rows;
    };

    // The methods of a server with this AI, asked by its owner.
    const serving = (service: AgentService) => {
      const stopped = new AbortController();
      const methods = new Map<string, PostgresMethod>();
      const pages = {
        chat,
        onAccess: (): void => {},
        register: (method: string, answer: PostgresMethod): void => {
          methods.set(method, answer);
        },
        tell: (): void => {},
        tellAdministrators: async (): Promise<void> => {
          await Promise.resolve();
        },
      };
      serveAgentDrafts(pages, pool, service);
      serveDocuments(pages, pool, { service });
      serveKnowledge(pages, pool, service);
      serveWikiSources(pages, pool, { proposed: () => {}, service });
      return {
        call: async (method: string, params: unknown): Promise<unknown> =>
          await methods.get(method)?.({
            now: 5,
            params,
            person: { about: "", id: owner, name: "Ana", role: "owner" },
            stopped: stopped.signal,
          }),
        stop: (): void => {
          stopped.abort();
        },
      };
    };

    beforeAll(async () => {
      setLang("en");
      root = mkdtempSync(path.join(tmpdir(), "pg-stop-ai-"));
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (alpha === undefined) {
        throw new Error("No installation");
      }
      pool = await startInstallation(alpha);
      sql = new Pool(connection(alpha, "admin"));
      chat = new PostgresChat(pool, {
        deliver: () => {},
        revocations: revocationsOf(alpha),
      });
      await sql.query(
        `INSERT INTO agents (id, name, handle, created_at, updated_at) VALUES ('agent', 'Iris', 'iris', 1, 1)`
      );
      await sql.query(
        `INSERT INTO conversations (id, kind, name, closed, pair, archived, owner, created_by, created_at)
         VALUES ('dm', 'dm', 'agent', false, false, false, $1, $1, 1)`,
        [owner]
      );
      await sql.query(
        `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at)
         VALUES ('in-dm', 'dm', 'person', $1, 'When does it end?', 1)`,
        [owner]
      );
      await sql.query(
        `INSERT INTO wiki_sources (id, title, kind, file, body, added_by, added_at)
         VALUES ('source', 'Contract', 'note', 'contract.md', 'It ends in 2030', $1, 1),
           ('clash', 'Rent', 'note', 'rent.md', 'It is due in March', $1, 1)`,
        [owner]
      );
      await sql.query(
        `INSERT INTO wiki_changes (id, at, proposed_by, source_id, state, ops, base)
         VALUES ('conflict', 1, $1, 'clash', 'conflict', '[{"op":"create","page":"Rent","text":"Due"}]', '{}')`,
        [owner]
      );
      await serving(slowAi().service).call("docInboxAdd", file("contract.txt"));
      const { rows } = await sql.query<{ id: string }>(
        "SELECT id FROM documents"
      );
      docId = rows[0]?.id ?? "";
    }, 300_000);

    afterAll(async () => {
      await Promise.all([pool?.end(), sql?.end()]);
      await cleanProof(root);
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    it.each([
      {
        does: "a question about documents",
        method: "docAsk",
        params: () => ({ consent: true, docId, q: "When does it end?" }),
      },
      {
        does: "a proposal for the wiki",
        method: "wikiIngestAgain",
        params: () => ({ id: "source" }),
      },
      {
        does: "a proposal for the wiki made again",
        method: "wikiRedoChange",
        params: () => ({ id: "conflict" }),
      },
      {
        does: "the summary of a private conversation",
        method: "summarizeNow",
        params: () => ({ conversationId: "dm" }),
      },
      {
        does: "the summary of a channel",
        method: "summarizeNow",
        params: () => ({ conversationId: general, expectedAt: 0 }),
      },
      {
        does: "the summary of a thread",
        method: "summarizeThreadNow",
        params: () => ({ rootId: welcome }),
      },
      {
        does: "the draft of an agent",
        method: "draftAgent",
        params: () => ({ job: "Answers questions about contracts" }),
      },
    ])(
      "lets go of $does, and asks nothing more",
      async ({ method, params }) => {
        const before = await all();
        const ai = slowAi();
        const { call, stop } = serving(ai.service);
        const asked = refusalOf(call(method, params()));
        await ai.given();
        stop();
        const told = {
          message: L("core.ai.answerCutShort"),
          name: "Refusal",
        };
        await expect(soon(asked)).resolves.toMatchObject(told);
        expect(ai.asked.map((signal) => signal.aborted)).toStrictEqual([true]);
        // One that was on its way to the AI is told the same, and doesn't reach it.
        await expect(
          soon(refusalOf(call(method, params())))
        ).resolves.toMatchObject(told);
        expect(ai.asked).toHaveLength(1);
        await expect(all()).resolves.toStrictEqual(before);
      },
      MINUTE
    );

    it(
      "keeps a file sent to Chegada without its suggestion, and asks nothing more",
      async () => {
        const ai = slowAi();
        const { call, stop } = serving(ai.service);
        const sent = call("docInboxAdd", { consent: true, ...file("a.txt") });
        await ai.given();
        stop();
        await expect(soon(sent)).resolves.toMatchObject({ name: "a.txt" });
        expect(ai.asked.map((signal) => signal.aborted)).toStrictEqual([true]);
        // One still being saved then is kept too, and the AI never hears of it.
        await expect(
          soon(call("docInboxAdd", { consent: true, ...file("b.txt") }))
        ).resolves.toMatchObject({ name: "b.txt" });
        expect(ai.asked).toHaveLength(1);
        const { rows } = await sql.query(
          `SELECT d.name, d.body, a.note, a.suggested_name FROM documents d JOIN document_arrivals a ON a.document_id = d.id
            WHERE d.name IN ('a.txt', 'b.txt') ORDER BY d.name`
        );
        const kept = {
          body: "The contract ends on 2030-01-08",
          note: L("core.documentCatalogue.kept"),
          suggested_name: null,
        };
        expect(rows).toStrictEqual([
          { name: "a.txt", ...kept },
          { name: "b.txt", ...kept },
        ]);
      },
      MINUTE
    );

    // What an answer comes to when the server stops with it already given, and whoever asked waits to go on with it.
    const answered = async (
      method: string,
      params: unknown,
      says: string
    ): Promise<unknown> => {
      const ai = slowAi();
      const { call, stop } = serving(ai.service);
      const asked = call(method, params);
      await ai.given();
      await vi.waitUntil(() => pool.idleCount === pool.totalCount, {
        timeout: 20_000,
      });
      const holder = await sql.connect();
      try {
        await holder.query("SELECT pg_advisory_lock($1)", [
          ADMINISTRATION_LOCK,
        ]);
        ai.says(says);
        await vi.waitUntil(
          async () => {
            const { rowCount } = await sql.query(
              "SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted"
            );
            return rowCount === 1;
          },
          { timeout: 20_000 }
        );
        stop();
        await holder.query("SELECT pg_advisory_unlock_all()");
        return await soon(asked);
      } finally {
        holder.release(true);
      }
    };

    // With the draft of an agent nothing is left to do then: it is what the AI said.
    it.each([
      {
        does: "the suggestion for a file sent to Chegada",
        method: "docInboxAdd",
        params: { consent: true, ...file("c.txt") },
        saved: "SELECT 1 FROM document_arrivals WHERE note = 'A contract'",
        says: '{"resumo": "A contract", "pasta": null, "nome": null, "datas": []}',
      },
      {
        does: "a proposal for the wiki",
        method: "wikiIngestAgain",
        params: { id: "source" },
        saved: "SELECT 1 FROM wiki_changes WHERE source_id = 'source'",
        says: "Ends in 2030",
      },
      {
        does: "a proposal for the wiki made again",
        method: "wikiRedoChange",
        params: { id: "conflict" },
        saved:
          "SELECT 1 FROM wiki_changes WHERE source_id = 'clash' AND state = 'pending'",
        says: "Due in March",
      },
      {
        does: "the summary of a private conversation",
        method: "summarizeNow",
        params: { conversationId: "dm" },
        saved:
          "SELECT 1 FROM conversations WHERE summary = 'Asked when it ends'",
        says: "Asked when it ends",
      },
      {
        does: "the summary of a channel",
        method: "summarizeNow",
        params: { conversationId: general, expectedAt: 0 },
        saved: "SELECT 1 FROM channel_summaries WHERE body = 'Said hello'",
        says: "Said hello",
      },
      {
        does: "the summary of a thread",
        method: "summarizeThreadNow",
        params: { rootId: welcome },
        saved: "SELECT 1 FROM messages WHERE thread_summary = 'Began here'",
        says: "Began here",
      },
    ])(
      "saves $does when the AI had answered",
      async ({ method, params, saved, says }) => {
        await expect(answered(method, params, says)).resolves.not.toBe(
          "still waits"
        );
        const { rowCount } = await sql.query(saved);
        expect(rowCount).toBe(1);
      },
      MINUTE
    );

    it(
      "gives the answer about documents when the AI had answered",
      async () => {
        await expect(
          answered(
            "docAsk",
            { consent: true, docId, q: "When does it end?" },
            '{"achou": true, "resposta": "In 2030 [1]"}'
          )
        ).resolves.toMatchObject({ answer: "In 2030 [1]", found: true });
      },
      MINUTE
    );
  }
);
