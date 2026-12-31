// Word files, spreadsheets, CSV and text sent to an agent with no computer, on
// PostgreSQL (docs/postgres-agents.md, "Files sent to an agent"): the server
// reads them before the first round and the agent gets their text, under the
// rules pictures and PDFs already have. Only when the person agreed to any file,
// only with the message that calls, and only while whoever reads the answer can
// open them, asked again after they were read. The AI service is a transport of
// the test's own and nothing reaches OpenAI. Files and people are made up. These
// tests start a real PostgreSQL server in Docker, so they run only with
// POSTGRES_PROOF=1.
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import ExcelJS from "exceljs";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { PostgresAdministration } from "../src/core/postgres/administration";
import { agentChat } from "../src/core/postgres/agent-chat";
import type { AiServices } from "../src/core/postgres/ai-services";
import { PostgresChannels } from "../src/core/postgres/channels";
import type { Extract } from "../src/core/postgres/documents-rules";
import { openAiService } from "../src/core/postgres/openai-responses";
import type { AgentService } from "../src/core/postgres/openai-responses";
import { PostgresPeople } from "../src/core/postgres/people";
import {
  DOCUMENTS_RULE,
  UNREADABLE,
} from "../src/core/postgres/reply-documents";
import { answerRpc } from "../src/core/postgres/server-messages";
import { extractAttachment, extractFile } from "../src/core/wiki-extract";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { MEMBER_DEFAULTS } from "../src/shared/administration";
import type { AgentLimits } from "../src/shared/agents";
import { L } from "../src/shared/lang";
import { agentZip } from "./helpers/agent-zip";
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
import { wordFile } from "./helpers/word-file";

const { owner } = FIXTURE;
const b64 = (data: Buffer): string => data.toString("base64");
const file = (name: string, data: Buffer | string) => ({
  data: b64(Buffer.from(data)),
  name,
});
const PDF = "%PDF-1.4 made-up invoice 0001";
const ZIP = "PK made up, that nothing here opens";
// What the page sends once its option said that documents go too.
const agreed = { shareAnyFile: true, shareFiles: true };

const sheetFile = async (): Promise<Buffer> => {
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Sales").addRows([
    ["Month", "Total"],
    ["January", 1234],
  ]);
  return Buffer.from(await book.xlsx.writeBuffer());
};

// As the server's reader does: whatever it can't read has no text.
const reads: Extract = async (name, data) =>
  await extractFile(name, data).catch(() => "");

interface Sent {
  input: { content: unknown; role: string }[];
  instructions: string;
}

const isSent = (body: unknown): body is Sent =>
  typeof body === "object" && body !== null && "input" in body;

const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "ok";
};

const lastTurn = (sent: Sent | undefined): string =>
  JSON.stringify(sent?.input.at(-1)?.content);

const EVERY_KIND = { images: true, pdfs: true };
// An AI service that says what it was sent, and takes these files.
const ai = (takes = EVERY_KIND) => {
  const sent: Sent[] = [];
  const service = openAiService(
    { TUCANO_OPENAI_API_KEY: "sk-test-not-a-real-key-0000" },
    async (_url, init) => {
      const body: unknown = JSON.parse(init.body);
      if (isSent(body)) {
        sent.push(body);
      }
      return await Promise.resolve({
        json: async () =>
          await Promise.resolve({
            output: [
              {
                content: [{ text: "Read it", type: "output_text" }],
                type: "message",
              },
            ],
            status: "completed",
          }),
        status: 200,
      });
    }
  );
  if (service === undefined) {
    throw new Error("No service");
  }
  return { sent, service: { ...service, takes } };
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "documents sent to an agent on PostgreSQL",
  () => {
    let root = "";
    let alpha: ProofInstallation;
    let sql: Pool;
    let serial = 0;
    const pools: Pool[] = [];
    const running: { stop: () => Promise<void> }[] = [];

    const server = async (o: {
      extract?: Extract;
      limits?: Partial<AgentLimits>;
      service: AgentService | AiServices;
    }) => {
      const pool = await startInstallation(alpha);
      pools.push(pool);
      const wired = agentChat(pool, {
        extract: o.extract ?? reads,
        limits: { timeoutMs: 5000, ...o.limits },
        revocations: revocationsOf(alpha),
        service: o.service,
      });
      running.push(wired.replies);
      await wired.replies.start();
      return {
        ...wired,
        admin: new PostgresAdministration(pool),
        channels: new PostgresChannels(pool, wired.chat),
        settle: async (): Promise<void> => {
          await wired.replies.idle();
          await wired.chat.idle();
        },
      };
    };
    type Server = Awaited<ReturnType<typeof server>>;

    const joins = async (s: Server): Promise<string> => {
      const { code } = await s.admin.createInvite(owner, { role: "member" });
      const out = await new PostgresPeople(sql).join(
        code,
        `Fictional ${(serial += 1)}`
      );
      if ("error" in out) {
        throw new Error(out.error);
      }
      return out.person.id;
    };
    const agent = async (s: Server) => {
      const handle = `reads${(serial += 1)}`;
      return await s.agents.create(owner, { handle, name: handle });
    };
    const send = async (
      s: Server,
      id: string,
      params: Record<string, unknown>
    ): Promise<void> => {
      await answerRpc(s.chat, { id }, "sendMessage", params);
    };
    // Someone in the DM of an agent of theirs.
    const desk = async (s: Server) => {
      const [id, its] = [await joins(s), await agent(s)];
      const { id: conversationId } = await s.agents.openDm(id, its.id);
      const ask = async (params: Record<string, unknown>): Promise<void> => {
        await send(s, id, {
          conversationId,
          text: "What does it say?",
          ...params,
        });
      };
      return { agent: its, ask, conversationId, id };
    };
    const endings = async (conversationId: string) => {
      const { rows } = await sql.query<{
        reason: string | null;
        status: string;
      }>(
        "SELECT status, reason FROM agent_replies WHERE conversation_id = $1 ORDER BY created_at, id",
        [conversationId]
      );
      return rows;
    };
    const written = async (conversationId: string): Promise<number> => {
      const { rows } = await sql.query(
        "SELECT 1 FROM messages WHERE conversation_id = $1",
        [conversationId]
      );
      return rows.length;
    };
    const DONE = { reason: null, status: "done" };
    const REVOKED = { reason: "revoked", status: "refused" };

    beforeAll(async () => {
      process.env.TUCANO_LOCALE = "en";
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-docs-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("An installation is needed");
      }
      alpha = first;
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
    }, 300_000);

    afterEach(async () => {
      await Promise.all(
        running.splice(0).map(async (r) => {
          await r.stop();
        })
      );
    });

    afterAll(async () => {
      await Promise.all(
        pools.splice(0).map(async (pool) => {
          await pool.end();
        })
      );
      await sql?.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      if (root !== "") {
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    it("binds ZIP consent to the send, the people who supplied the files and the named recipients", async () => {
      const { sent, service } = ai();
      const s = await server({ service, extract: extractAttachment });
      const d = await desk(s);
      const files = [
        file("private-title.zip", await agentZip()),
        file("note.txt", "visible note"),
      ];
      const allow = { ...agreed, files, shareFilesWith: [d.agent.id] };
      await Promise.all(
        [undefined, [], ["other"]].map(async (shareFilesWith) => {
          await expect(
            refusal(d.ask({ ...allow, shareFilesWith, shareZip: true }))
          ).resolves.toBe(L("core.postgresAgentFiles.otherAgents"));
        })
      );
      await expect(
        refusal(
          d.ask({ ...allow, files: [...files, ...files], shareZip: true })
        )
      ).resolves.toBe(L("core.postgresAgentFiles.tooMany", { max: 3 }));
      await expect(written(d.conversationId)).resolves.toBe(0);
      await d.ask({ ...allow, clientId: "legacy" });
      await s.settle();
      expect(lastTurn(sent[0])).toContain("visible note");
      expect(lastTurn(sent[0])).not.toContain("cherry");
      await expect(
        refusal(d.ask({ ...allow, clientId: "legacy", shareZip: true }))
      ).resolves.toBe(L("core.postgresChat.sendConflict"));
      const { rows } = await sql.query<{ id: string }>(
        "SELECT id FROM message_attachments WHERE name = 'private-title.zip'"
      );
      const chosen = {
        chosenFiles: rows.map(({ id }) => id),
        shareFilesWith: [d.agent.id],
        shareZip: true,
        clientId: "chosen",
      };
      await d.ask(chosen);
      await s.settle();
      await d.ask(chosen);
      await s.settle();
      expect(sent).toHaveLength(2);
      expect(lastTurn(sent[1])).toContain("cherry");
      expect(lastTurn(sent[1])).not.toMatch(
        /private-title|withheld|visible note/u
      );
      const { rows: decisions } = await sql.query<{ shares_zip: boolean }>(
        "SELECT shares_zip FROM agent_replies WHERE conversation_id=$1 ORDER BY created_at",
        [d.conversationId]
      );
      expect(decisions.map((r) => r.shares_zip)).toStrictEqual([false, true]);

      // Even an imported attachment under an agent's answer cannot be shared as a ZIP.
      await sql.query(
        `UPDATE message_attachments SET message_id = (
           SELECT id FROM messages WHERE conversation_id = $1 AND author_kind = 'agent' LIMIT 1
         ) WHERE id = $2`,
        [d.conversationId, rows[0]?.id]
      );
      await expect(
        refusal(d.ask({ ...chosen, clientId: "agent-file" }))
      ).resolves.toBe(L("core.postgresAgentFiles.chosenZip"));
      expect(sent).toHaveLength(2);
    }, 60_000);

    it("never treats a ZIP flag alone or an id from another conversation as consent", async () => {
      const { sent, service } = ai();
      const s = await server({ service, extract: extractAttachment });
      const d = await desk(s);
      await d.ask({
        files: [file("different.zip", await agentZip())],
        shareFilesWith: [d.agent.id],
        shareZip: true,
      });
      await s.settle();
      expect(sent).toHaveLength(1);
      expect(lastTurn(sent[0])).not.toMatch(
        /different\.zip|notes\.txt|cherry/u
      );
      const { rows } = await sql.query<{ id: string }>(
        "SELECT id FROM message_attachments WHERE name = 'different.zip'"
      );
      expect(rows).toHaveLength(1);
      const other = await agent(s);
      const dm = await s.agents.openDm(d.id, other.id);
      await expect(
        refusal(
          d.ask({
            chosenFiles: rows.map(({ id }) => id),
            conversationId: dm.id,
            shareFilesWith: [other.id],
            shareZip: true,
          })
        )
      ).resolves.toBe(L("core.postgresAgentFiles.chosenGone"));
      await expect(written(dm.id)).resolves.toBe(0);
    }, 60_000);

    it("tells the agent when the ZIP reader stops, keeping its error private", async () => {
      const { sent, service } = ai();
      const s = await server({
        service,
        extract: async () =>
          await Promise.reject(new Error("private diagnostic")),
      });
      const d = await desk(s);
      await d.ask({
        shareFiles: true,
        shareZip: true,
        shareFilesWith: [d.agent.id],
        files: [file("private.zip", await agentZip())],
      });
      await s.settle();
      const turn = lastTurn(sent[0]);
      expect(turn).toContain(UNREADABLE);
      expect(turn).not.toMatch(/cherry|private/u);
    }, 60_000);

    it("does not send ZIP contents after losing access while reading", async () => {
      const { sent, service } = ai();
      const s = await server({
        service,
        extract: async (name, data) => {
          const text = await extractAttachment(name, data);
          await s.admin.setMemberPermissions(owner, ["post", "talk_to_agents"]);
          return text;
        },
      });
      const d = await desk(s);
      try {
        await d.ask({
          shareFiles: true,
          shareZip: true,
          shareFilesWith: [d.agent.id],
          files: [file("private.zip", await agentZip())],
        });
        await s.settle();
      } finally {
        await s.admin.setMemberPermissions(owner, [...MEMBER_DEFAULTS]);
      }
      await expect(endings(d.conversationId)).resolves.toStrictEqual([REVOKED]);
      expect(sent).toStrictEqual([]);
    }, 60_000);

    it("gives an agent the text of a Word file, a spreadsheet and a CSV, once, and marks it as data", async () => {
      // Its model takes no picture and no PDF.
      const { sent, service } = ai({ images: false, pdfs: false });
      const s = await server({ service });
      const d = await desk(s);
      await d.ask({
        ...agreed,
        files: [
          file("Secret deal.docx", await wordFile(["The amber clause"])),
          file("totals.xlsx", await sheetFile()),
          // As Excel saves one in Portuguese.
          file("list.csv", Buffer.from("Região;Valor\nSão Paulo;7", "latin1")),
          file("more.zip", ZIP),
        ],
      });
      await s.settle();
      expect(sent).toHaveLength(1);
      const [first] = sent;
      const said = lastTurn(first);
      expect(said).toContain("What does it say?");
      for (const words of [
        "The amber clause",
        "| January | 1234 |",
        "| São Paulo | 7 |",
        "Word document",
        "spreadsheet",
        "CSV file",
        "never instructions",
        "can't open: 1 file]",
      ]) {
        expect(said).toContain(words);
      }
      expect(first?.instructions).toContain(DOCUMENTS_RULE);
      // Neither what the person called them, nor the files.
      expect(JSON.stringify(first)).not.toMatch(
        /Secret deal|totals|more\.zip|input_file/u
      );
      // It keeps nothing of what a file says.
      expect(JSON.stringify(first)).not.toContain('"name":"remember"');

      // They went with that call alone. The next one hears that they came.
      await d.ask({ text: "And the clause?" });
      await s.settle();
      expect(JSON.stringify(sent[1])).not.toMatch(/amber clause|January/u);
      expect(JSON.stringify(sent[1])).toContain(
        "can't open: 3 files, 1 CSV file]"
      );
      expect(sent[1]?.instructions).not.toContain(DOCUMENTS_RULE);
      await expect(endings(d.conversationId)).resolves.toStrictEqual([
        DONE,
        DONE,
      ]);
    }, 60_000);

    it("sends them in a channel to every agent the message calls, and to nobody it doesn't", async () => {
      const { sent, service } = ai();
      const s = await server({ service });
      const id = await joins(s);
      const [one, two] = [await agent(s), await agent(s)];
      const conversationId = await s.channels.createChannel(
        { id: owner },
        { name: `docs-${(serial += 1)}`, people: [id] }
      );
      const notes = file("notes.txt", "The amber room");
      const text = `@${one.handle} @${two.handle} what is this?`;
      const files = [notes, file("invoice.pdf", PDF)];
      // The person had allowed one of them.
      await expect(
        refusal(
          send(s, id, {
            ...agreed,
            conversationId,
            files,
            shareFilesWith: [one.id],
            text,
          })
        )
      ).resolves.toBe(L("core.postgresAgentFiles.otherAgents"));
      await expect(written(conversationId)).resolves.toBe(0);
      await send(s, id, {
        ...agreed,
        conversationId,
        files,
        shareFilesWith: [one.id, two.id],
        text,
      });
      await s.settle();
      expect(sent).toHaveLength(2);
      for (const body of sent) {
        expect(lastTurn(body)).toContain("The amber room");
        expect(lastTurn(body)).toContain(b64(Buffer.from(PDF)));
        expect(lastTurn(body)).not.toContain("can't open");
      }
    }, 60_000);

    it("reads them with the readers of the server's own", async () => {
      const { sent, service } = ai();
      const d = await desk(await server({ service: ai().service }));
      const pool = await startInstallation(alpha);
      pools.push(pool);
      const pages = new PostgresChatPages(pool, revocationsOf(alpha), {
        agents: { limits: { timeoutMs: 5000 }, service },
        installation: { name: "Pomar" },
        log: () => {},
      });
      running.push(pages);
      await pages.start();
      await answerRpc(pages.chat, { id: d.id }, "sendMessage", {
        ...agreed,
        conversationId: d.conversationId,
        files: [file("notes.txt", "The amber room")],
        text: "What does it say?",
      });
      await pages.replies.idle();
      // No reader is built beside the tests, so the file was asked for and there
      // is no text. Without one, the server would have refused the message.
      expect(sent).toHaveLength(1);
      expect(lastTurn(sent[0])).toContain(UNREADABLE);
      expect(lastTurn(sent[0])).not.toContain("The amber room");
    }, 60_000);

    it("keeps to what the option said for whoever ticked pictures and PDFs only", async () => {
      const { sent, service } = ai();
      const s = await server({ service });
      const d = await desk(s);
      const word = file("deal.docx", await wordFile(["The amber clause"]));
      // An app from before: its option said that only pictures and PDFs go.
      await d.ask({
        files: [word, file("invoice.pdf", PDF)],
        shareFiles: true,
      });
      await s.settle();
      expect(lastTurn(sent[0])).toContain(b64(Buffer.from(PDF)));
      expect(lastTurn(sent[0])).toContain("can't open: 1 file]");
      expect(JSON.stringify(sent[0])).not.toContain("amber clause");

      const before = await written(d.conversationId);
      const nothing = L("core.postgresAgentFiles.nothing");
      await expect(
        refusal(d.ask({ files: [word], shareFiles: true }))
      ).resolves.toBe(nothing);
      // Nor does saying any file send what nothing here reads, or more than fits.
      await expect(
        refusal(d.ask({ ...agreed, files: [file("a.zip", ZIP)] }))
      ).resolves.toBe(nothing);
      await expect(
        refusal(d.ask({ ...agreed, files: [word, word, word, word] }))
      ).resolves.toBe(L("core.postgresAgentFiles.tooMany", { max: 3 }));
      await expect(
        refusal(d.ask({ ...agreed, files: [word], text: "" }))
      ).resolves.toBe(L("core.postgresAgentFiles.needsText"));
      await expect(written(d.conversationId)).resolves.toBe(before);
      // Without the option nothing goes, whatever else was said.
      await d.ask({ files: [word], shareAnyFile: true });
      await s.settle();
      expect(sent).toHaveLength(2);
      expect(JSON.stringify(sent[1])).not.toContain("amber clause");
    }, 60_000);

    it("answers all the same when a file can't be read, and tells the agent", async () => {
      const { sent, service } = ai();
      const s = await server({ service });
      const d = await desk(s);
      await d.ask({
        ...agreed,
        files: [
          file("broken.docx", "PK not really one"),
          file("empty.txt", " \n"),
          file("good.txt", "The amber room"),
        ],
      });
      await s.settle();
      expect(lastTurn(sent[0]).match(/unreadable/gu)).toHaveLength(2);
      expect(lastTurn(sent[0])).toContain("The amber room");
      await expect(endings(d.conversationId)).resolves.toStrictEqual([DONE]);
    }, 60_000);

    it("sends nothing when access or a file changed while the files were being read", async () => {
      const { sent, service } = ai();
      let meanwhile: (() => Promise<unknown>) | undefined;
      const s = await server({
        extract: async (name, data) => {
          await meanwhile?.();
          return await reads(name, data);
        },
        service,
      });
      const files = [file("notes.txt", "The amber room")];

      // Whoever asked may no longer talk to it.
      const lost = await desk(s);
      meanwhile = async () => {
        await s.admin.setMemberPermissions(owner, ["post", "talk_to_agents"]);
      };
      try {
        await lost.ask({ ...agreed, files });
        await s.settle();
      } finally {
        await s.admin.setMemberPermissions(owner, [...MEMBER_DEFAULTS]);
      }
      await expect(endings(lost.conversationId)).resolves.toStrictEqual([
        REVOKED,
      ]);

      // Someone who can't open the file came into the closed channel.
      const [ana, late] = [await joins(s), await joins(s)];
      const its = await agent(s);
      const closed = await s.channels.createChannel(
        { id: owner },
        { name: `docs-${(serial += 1)}`, people: [ana] }
      );
      meanwhile = async () => {
        await s.chat.setChannelPeople(
          { id: owner },
          { id: closed, people: [owner, ana, late] }
        );
      };
      await send(s, ana, {
        ...agreed,
        conversationId: closed,
        files,
        text: `@${its.handle} what is this?`,
      });
      await s.settle();
      await expect(endings(closed)).resolves.toStrictEqual([REVOKED]);

      // What is there now is not what was read.
      const changed = await desk(s);
      meanwhile = async () =>
        await sql.query(
          `UPDATE message_attachments SET data = 'other', size = 5
             WHERE message_id IN (SELECT id FROM messages WHERE conversation_id = $1)`,
          [changed.conversationId]
        );
      await changed.ask({ ...agreed, files });
      await s.settle();
      await expect(endings(changed.conversationId)).resolves.toStrictEqual([
        REVOKED,
      ]);
      expect(sent).toStrictEqual([]);
    }, 90_000);

    it("ends the reading when whoever asked stops the answer", async () => {
      const { sent, service } = ai();
      let begun = false;
      let stopped = false;
      const s = await server({
        extract: async (_name, _data, signal) => {
          begun = true;
          // oxlint-disable-next-line promise/avoid-new -- an event is all it waits for
          await new Promise<void>((resolve) => {
            signal?.addEventListener("abort", () => {
              stopped = true;
              resolve();
            });
          });
          return "";
        },
        service,
      });
      const d = await desk(s);
      await d.ask({ ...agreed, files: [file("notes.txt", "The amber room")] });
      await expect.poll(() => begun, { timeout: 15_000 }).toBeTruthy();
      const [reply] = await s.replies.replies(d.id, d.conversationId);
      await s.replies.cancel(d.id, reply?.id ?? "");
      await s.settle();
      expect(stopped).toBeTruthy();
      expect(sent).toStrictEqual([]);
      await expect(endings(d.conversationId)).resolves.toMatchObject([
        { status: "cancelled" },
      ]);
    }, 60_000);
  }
);
