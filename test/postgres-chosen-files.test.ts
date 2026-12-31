// A file already in a conversation, read by the agents a message calls once
// whoever writes it chose it (src/core/postgres/chosen-files.ts,
// docs/postgres-agents.md, "A file already in the conversation"). It may be
// anyone's, but only from the same place, only while whoever asks and everyone
// who will read the answer can open it, and only with that message. Asked when
// the message is written, when the file is about to leave and before the answer
// is published. The AI service is a transport of the test's own and nothing
// reaches OpenAI. Files and people are made up. These tests start a real
// PostgreSQL server, so they run only with POSTGRES_PROOF=1.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { PostgresAdministration } from "../src/core/postgres/administration";
import { agentChat } from "../src/core/postgres/agent-chat";
import { aiServices } from "../src/core/postgres/ai-services";
import { PostgresChannels } from "../src/core/postgres/channels";
import { CHOOSE_RULE, FILES_RULE } from "../src/core/postgres/files-note";
import { PostgresMessageEdits } from "../src/core/postgres/message-edits";
import { openAiService } from "../src/core/postgres/openai-responses";
import { PostgresPeople } from "../src/core/postgres/people";
import { answerRpc } from "../src/core/postgres/server-messages";
import { extractFile } from "../src/core/wiki-extract";
import { FILES_CHOSEN, FILES_OTHER_AGENTS } from "../src/shared/agent-files";
import type { AgentLimits } from "../src/shared/agents";
import { L } from "../src/shared/lang";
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
const b64 = (data: Buffer | string): string =>
  Buffer.from(data).toString("base64");
const file = (name: string, data: Buffer | string) => ({
  data: b64(data),
  name,
});
const PDF = "%PDF-1.4 made-up contract 0001";
const OTHER = "%PDF-1.4 made-up contract 0002";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x10]);
const picture = { data: b64(PNG), mime: "image/png", name: "plan.png" };
const ZIP = "PK made up, that nothing here opens";
const MB = 1024 * 1024;
const heavy = (n: number, bytes: number): string =>
  `%PDF-1.4 ${n}`.padEnd(bytes, "x");

interface Sent {
  input: { content: unknown; role: string }[];
  instructions: string;
  tools?: { name: string }[];
}
const isSent = (body: unknown): body is Sent =>
  typeof body === "object" && body !== null && "input" in body;

const EVERY_KIND = { images: true, pdfs: true };
// An AI service that says what it was sent, takes these files, and lets
// something happen while it answers.
const ai = (takes = EVERY_KIND) => {
  const sent: Sent[] = [];
  const its: { during?: () => Promise<unknown> } = {};
  const service = openAiService(
    { TUCANO_OPENAI_API_KEY: "sk-test-not-a-real-key-0000" },
    async (_url, init) => {
      const body: unknown = JSON.parse(init.body);
      if (isSent(body)) {
        sent.push(body);
      }
      await its.during?.();
      const content = [{ text: "Read it", type: "output_text" }];
      return {
        json: async () =>
          await Promise.resolve({
            output: [{ content, type: "message" }],
            status: "completed",
          }),
        status: 200,
      };
    }
  );
  if (service === undefined) {
    throw new Error("No service");
  }
  return { its, sent, service: { ...service, takes } };
};
type Ai = ReturnType<typeof ai>;

// Why something was refused, with its code.
const refusal = async (
  p: Promise<unknown>
): Promise<{ code: unknown; message: string } | "ok"> => {
  try {
    await p;
  } catch (error) {
    if (error instanceof Error) {
      return {
        code: "code" in error ? error.code : undefined,
        message: error.message,
      };
    }
  }
  return "ok";
};
const chosen = (
  key: string,
  params?: Record<string, number>
): { code: string; message: string } => ({
  code: FILES_CHOSEN,
  message: L(`core.postgresAgentFiles.${key}`, params),
});
const GONE = () => chosen("chosenGone");

const lastTurn = (sent: Sent | undefined): string =>
  JSON.stringify(sent?.input.at(-1)?.content);
const DONE = { reason: null, status: "done" };
const REVOKED = { reason: "revoked", status: "refused" };

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a file of the conversation, chosen for an agent on PostgreSQL",
  () => {
    let root = "";
    let alpha: ProofInstallation;
    let sql: Pool;
    let serial = 0;
    const pools: Pool[] = [];
    const running: { stop: () => Promise<void> }[] = [];

    const server = async (
      service: Ai["service"],
      limits: Partial<AgentLimits> = {}
    ) => {
      const pool = await startInstallation(alpha);
      pools.push(pool);
      const wired = agentChat(pool, {
        extract: async (name, data) =>
          await extractFile(name, data).catch(() => ""),
        limits: { timeoutMs: 5000, ...limits },
        revocations: revocationsOf(alpha),
        service,
      });
      running.push(wired.replies);
      await wired.replies.start();
      return {
        ...wired,
        admin: new PostgresAdministration(pool),
        channels: new PostgresChannels(pool, wired.chat),
        pool,
        settle: async (): Promise<void> => {
          await wired.replies.idle();
          await wired.chat.idle();
        },
      };
    };
    type Server = Awaited<ReturnType<typeof server>>;
    // One that only keeps what is asked of it, for another to answer later.
    const holding = async (service: Ai["service"]): Promise<Server> =>
      await server(service, { running: 0 });
    const answers = async (service: Ai["service"]): Promise<Server> => {
      const s = await server(service);
      await s.settle();
      return s;
    };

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
    const nameOf = async (id: string): Promise<string> => {
      const { rows } = await sql.query<{ name: string }>(
        "SELECT name FROM people WHERE id = $1",
        [id]
      );
      return rows[0]?.name ?? "";
    };
    const agent = async (s: Server) => {
      const handle = `opens${(serial += 1)}`;
      return await s.agents.create(owner, { handle, name: handle });
    };
    const send = async (
      s: Server,
      id: string,
      params: Record<string, unknown>
    ): Promise<void> => {
      await answerRpc(s.chat, { id }, "sendMessage", params);
    };
    // The newest file with this name there, as a page has its id.
    const fileIn = async (
      conversationId: string,
      name: string
    ): Promise<string> => {
      const { rows } = await sql.query<{ id: string }>(
        `SELECT f.id FROM message_attachments f JOIN messages m ON m.id = f.message_id
          WHERE m.conversation_id = $1 AND f.name = $2 ORDER BY m.seq DESC LIMIT 1`,
        [conversationId, name]
      );
      const [found] = rows;
      if (found === undefined) {
        throw new Error(`No ${name}`);
      }
      return found.id;
    };
    const messageOf = async (fileId: string): Promise<string> => {
      const { rows } = await sql.query<{ id: string }>(
        "SELECT message_id AS id FROM message_attachments WHERE id = $1",
        [fileId]
      );
      return rows[0]?.id ?? "";
    };
    const erase = async (s: Server, id: string, fileId: string) => {
      const edits = new PostgresMessageEdits(s.pool, s.chat, (ended) => {
        s.replies.archived(ended);
      });
      const messageId = await messageOf(fileId);
      await edits.delete(id, { messageId }, Date.now());
    };
    const written = async (conversationId: string): Promise<number> => {
      const { rows } = await sql.query(
        "SELECT 1 FROM messages WHERE conversation_id = $1",
        [conversationId]
      );
      return rows.length;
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
    // A channel with these people and the owner, closed or not, and an agent.
    const channel = async (s: Server, people?: string[]) => {
      const its = await agent(s);
      const id = await s.channels.createChannel(
        { id: owner },
        {
          name: `chosen-${(serial += 1)}`,
          ...(people === undefined ? {} : { people }),
        }
      );
      const asks = async (
        who: string,
        chosenFiles: string[],
        more: Record<string, unknown> = {},
        by: Server = s
      ): Promise<void> => {
        await send(by, who, {
          chosenFiles,
          conversationId: id,
          shareFilesWith: [its.id],
          text: `@${its.handle} what does it say?`,
          ...more,
        });
      };
      return { agent: its, asks, id };
    };

    beforeAll(async () => {
      process.env.TUCANO_LOCALE = "en";
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-chosen-")), "proof");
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

    const stopAll = async (): Promise<void> => {
      await Promise.all(
        running.splice(0).map(async (r) => {
          await r.stop();
        })
      );
    };
    afterEach(stopAll);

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

    it("goes once, with the message it was chosen for, whoever sent it, and nothing else does", async () => {
      const { sent, service } = ai();
      const s = await server(service);
      const [ana, bia] = [await joins(s), await joins(s)];
      const c = await channel(s);
      await send(s, ana, {
        conversationId: c.id,
        files: [file("contract.pdf", PDF)],
        images: [picture],
        text: "from the client",
      });

      // Nobody chose: the agent hears that it can't open them, and how it could.
      await c.asks(bia, []);
      await s.settle();
      expect(JSON.stringify(sent[0])).not.toContain(b64(PDF));
      expect(JSON.stringify(sent[0]?.input)).toContain(
        "can't open: 1 picture, 1 PDF]"
      );
      expect(sent[0]?.instructions).toContain(
        `${FILES_RULE}\n\n${CHOOSE_RULE}`
      );

      // Chosen, one of the two. What this message has, and wasn't ticked, stays.
      await c.asks(bia, [await fileIn(c.id, "contract.pdf")], {
        files: [file("mine.pdf", OTHER)],
      });
      await s.settle();
      const second = JSON.stringify(sent[1]);
      expect(second.split(b64(PDF))).toHaveLength(2);
      expect(lastTurn(sent[1])).toContain(b64(PDF));
      for (const kept of [b64(OTHER), b64(PNG), "contract.pdf", "mine.pdf"]) {
        expect(second).not.toContain(kept);
      }
      expect(lastTurn(sent[1])).toContain(
        `[Came with this message, and you can't open: 1 PDF]\\n[Files of earlier messages here, which came along with this one and you have now: PDF from ${await nameOf(ana)}]`
      );
      // Under its own message only the other one is still out of reach.
      expect(second).toContain(
        "from the client\\n[Came with this message, and you can't open: 1 picture]\\n[Came with this message, and came along with the one you answer: 1 PDF]"
      );
      // What a file says is never kept in the agent's memory.
      expect(
        sent.slice(0, 2).map((b) => b.tools?.some((t) => t.name === "remember"))
      ).toStrictEqual([true, false]);

      // The next message brings none, and says so.
      await c.asks(bia, []);
      await s.settle();
      expect(JSON.stringify(sent[2])).not.toContain(b64(PDF));
      expect(JSON.stringify(sent[2]?.input)).toContain(
        "from the client\\n[Came with this message, and you can't open: 1 picture, 1 PDF]"
      );
      await expect(endings(c.id)).resolves.toStrictEqual([DONE, DONE, DONE]);
    }, 60_000);

    it("goes with the files of the message too, each by its own choice", async () => {
      const { sent, service } = ai();
      const s = await server(service);
      const ana = await joins(s);
      const its = await agent(s);
      const { id: conversationId } = await s.agents.openDm(ana, its.id);
      await send(s, ana, {
        conversationId,
        files: [file("notes.docx", await wordFile(["The amber room"]))],
        text: "",
      });
      await send(s, ana, {
        chosenFiles: [await fileIn(conversationId, "notes.docx")],
        conversationId,
        images: [picture],
        shareFiles: true,
        shareFilesWith: [its.id],
        text: "Compare them",
      });
      await s.settle();
      expect(sent).toHaveLength(1);
      const turn = lastTurn(sent[0]);
      expect(turn).toContain(b64(PNG));
      expect(turn).toContain("The amber room");
      // In private the only other one there is the agent.
      expect(turn).toContain("and you have now: file]");
      // Nor is a message that was only that file empty.
      expect(sent[0]?.input[0]?.content).toBe(
        "[Came with this message, and came along with the one you answer: 1 file]"
      );
      expect(turn).not.toContain("can't open");
    }, 60_000);

    it("refuses a change that cannot queue after the last read, keeping ordinary chat and earlier receipts", async () => {
      const { service, sent } = ai();
      const s = await server(service);
      const ana = await joins(s);
      const its = await agent(s);
      const { id: conversationId } = await s.agents.openDm(ana, its.id);
      await send(s, ana, { conversationId, text: "Draw the map" });
      await s.settle();
      const id = randomUUID();
      await sql.query(
        `INSERT INTO message_attachments (id, message_id, ordinal, kind, name, mime, size, data, created_at)
         SELECT $1, id, 0, 'image', 'map.png', 'image/png', $2, $3, at FROM messages
         WHERE conversation_id = $4 AND author_kind = 'agent'`,
        [id, PNG.length, PNG, conversationId]
      );
      const change = {
        chosenComputer: false,
        pauseRevision: 0,
        chosenFiles: [id],
        clientId: randomUUID(),
        conversationId,
        images: [{ ...picture, marks: id }],
        shareFiles: true,
        shareFilesWith: [its.id],
        text: "Mark the park",
      };
      const read = async () =>
        await answerRpc(s.chat, { id: ana }, "fileChange", {
          clientId: change.clientId,
          id,
        });
      await expect(read()).resolves.toMatchObject({ supported: true });
      const before = await written(conversationId);
      await s.replies.pause(owner, true);
      try {
        await expect(send(s, ana, change)).rejects.toMatchObject({
          code: "change-paused",
          message: L("core.agentPause.paused"),
        });
        await expect(read()).resolves.toMatchObject({
          paused: true,
          pauseRevision: 1,
          sent: false,
          supported: false,
        });
        await expect(written(conversationId)).resolves.toBe(before);
        await send(s, ana, { conversationId, text: "Ordinary chat" });
      } finally {
        await s.replies.pause(owner, false);
      }
      await expect(written(conversationId)).resolves.toBe(before + 1);
      await expect(read()).resolves.toMatchObject({
        paused: false,
        pauseRevision: 2,
        sent: false,
        supported: true,
      });
      await expect(send(s, ana, change)).rejects.toThrow(
        L("shared.fileChange.resumed")
      );
      await expect(
        send(s, ana, { ...change, pauseRevision: undefined })
      ).rejects.toThrow(L("shared.fileChange.resumed"));
      await expect(written(conversationId)).resolves.toBe(before + 1);
      change.pauseRevision = 2;
      const offline = agentChat(s.pool, { revocations: revocationsOf(alpha) });
      await expect(
        answerRpc(offline.chat, { id: ana }, "sendMessage", change)
      ).rejects.toThrow(L("core.postgresTasks.offline"));
      // A configured server may still have lost this agent's provider.
      const disconnected = agentChat(s.pool, {
        revocations: revocationsOf(alpha),
        service: {
          ...aiServices(service),
          resolve: async () =>
            await Promise.resolve("provider-unavailable" as const),
        },
      });
      await expect(
        answerRpc(disconnected.chat, { id: ana }, "sendMessage", change)
      ).rejects.toThrow(L("core.postgresTasks.offline"));
      await expect(read()).resolves.toMatchObject({
        sent: false,
        supported: true,
      });
      await send(s, ana, change);
      await s.settle();
      await s.replies.pause(owner, true);
      try {
        await send(s, ana, change);
        await expect(read()).resolves.toMatchObject({
          sent: true,
          supported: false,
        });
      } finally {
        await s.replies.pause(owner, false);
      }
      await expect(endings(conversationId)).resolves.toStrictEqual([
        DONE,
        DONE,
      ]);
      await expect(written(conversationId)).resolves.toBe(before + 3);
      expect(sent).toHaveLength(2);
    }, 60_000);

    it("offers a change only on the author's readable files and checks the real model again", async () => {
      const { sent, service } = ai({ images: false, pdfs: false });
      const s = await server(service);
      const ana = await joins(s);
      const c = await channel(s, [ana]);
      const outsider = await joins(s);
      const code = Buffer.from(
        "\n  def area(n):\n\n\n    return n * n # answer\u00A0\n"
      );
      const source = randomUUID();
      const first = randomUUID();
      const agentId = c.agent.id;
      const offer = async (id: string, who = ana, clientId?: string) =>
        await answerRpc(s.chat, { id: who }, "fileChange", {
          id,
          open: true,
          clientId,
        });
      await c.asks(ana, []);
      await s.settle();
      await sql.query(
        `INSERT INTO message_attachments (id,message_id,ordinal,kind,name,mime,size,data,created_at)
         SELECT f.id,m.id,f.ordinal,f.kind,f.name,f.mime,octet_length(f.data),f.data,m.at
         FROM messages m CROSS JOIN (VALUES
          ($1::text,0,'image','chart.png','image/png',$2::bytea),
          ($3::text,1,'text','area.py.txt','text/plain; charset=utf-8',$4::bytea)) AS f(id,ordinal,kind,name,mime,data)
         WHERE m.conversation_id=$5 AND m.author_kind='agent'`,
        [first, PNG, source, code, c.id]
      );
      const offline = agentChat(s.pool, {
        revocations: revocationsOf(alpha),
        service: {
          ...aiServices(service),
          resolve: async () =>
            await Promise.reject(new Error("fixture offline")),
        },
      });
      await expect(
        answerRpc(offline.chat, { id: ana }, "fileChange", { id: first })
      ).rejects.toThrow("fixture offline");
      await expect(
        answerRpc(s.chat, { id: ana }, "fileChange", {})
      ).rejects.toThrow(
        L("shared.rpcShapes.invalidRequestField", { field: "id" })
      );
      await expect(offer(source, outsider)).resolves.toBeNull();
      await expect(offer(randomUUID())).resolves.toBeNull();
      await expect(offer(source, ana, "bad id")).resolves.toBeNull();
      await expect(offer(first)).resolves.toMatchObject({
        agentId,
        supported: false,
      });
      await expect(offer(source)).resolves.toMatchObject({
        agentId,
        supported: true,
        code: code.toString(),
      });
      const readThread = await sql.query<{ thread_id: string }>(
        "SELECT thread_id FROM messages WHERE id=$1",
        [await messageOf(source)]
      );
      const threadId = readThread.rows[0]?.thread_id;
      const before = await written(c.id);
      await expect(
        c.asks(ana, [first], { threadId, images: [picture], shareFiles: true })
      ).rejects.toThrow(L("core.ai.filesUnsupported", { name: c.agent.name }));
      await expect(
        c.asks(ana, [source], { threadId, shareFilesWith: [] })
      ).rejects.toMatchObject({ code: FILES_OTHER_AGENTS });
      await expect(written(c.id)).resolves.toBe(before);
      const clientId = randomUUID();
      const request = {
        clientId,
        threadId,
        text: `@${c.agent.handle} area.py.txt line 2: rename\nline 5: multiply`,
      };
      await c.asks(ana, [source], request);
      await c.asks(ana, [source], request);
      await s.settle();
      await expect(offer(source, ana, clientId)).resolves.toMatchObject({
        sent: true,
      });
      expect(sent).toHaveLength(2);
      const turn = lastTurn(sent.at(-1));
      expect(turn).toContain("line 2: rename");
      expect(turn).toContain("line 5: multiply");
      expect(sent.at(-1)?.input.at(-1)?.content).toContain(
        JSON.stringify(code.toString())
      );
      expect(turn).not.toContain(b64(PNG));
      await s.chat.setChannelPeople(
        { id: owner },
        { id: c.id, people: [owner, ana, outsider] }
      );
      await expect(offer(first)).resolves.toBeNull();
      await expect(offer(source)).resolves.toBeNull();
      await expect(c.asks(ana, [source], { threadId })).rejects.toMatchObject({
        code: FILES_CHOSEN,
      });
      await s.chat.setChannelPeople(
        { id: owner },
        { id: c.id, people: [owner, ana] }
      );
      await expect(offer(source)).resolves.toMatchObject({
        agentId,
        supported: true,
        code: code.toString(),
      });
      await expect(offer(source, outsider)).resolves.toBeNull();
      expect(sent).toHaveLength(2);
    }, 60_000);

    it("lets an agent open again what it attached to an answer", async () => {
      const { sent, service } = ai();
      const s = await server(service);
      const ana = await joins(s);
      const its = await agent(s);
      const { id: conversationId } = await s.agents.openDm(ana, its.id);
      await send(s, ana, { conversationId, text: "Make me a list" });
      await s.settle();
      const id = randomUUID();
      const data = Buffer.from("amber;12");
      await sql.query(
        `INSERT INTO message_attachments (id, message_id, ordinal, kind, name, mime, size, data, created_at)
         SELECT $1, id, 0, 'csv', 'list.csv', 'text/plain; charset=utf-8', $3, $4, at FROM messages
          WHERE conversation_id = $2 AND author_kind = 'agent'`,
        [id, conversationId, data.length, data]
      );
      await send(s, ana, { conversationId, text: "Add a line to it" });
      await s.settle();
      expect(sent[1]?.instructions).toContain("can't open them again");
      expect(sent[1]?.instructions).toContain(CHOOSE_RULE);

      await send(s, ana, {
        chosenFiles: [id],
        conversationId,
        shareFilesWith: [its.id],
        text: "Add a line to it",
      });
      await s.settle();
      expect(lastTurn(sent[2])).toContain("| amber | 12 |");
      expect(lastTurn(sent[2])).toContain(
        "and you have now: CSV file from you]"
      );
      expect(sent[2]?.instructions).not.toContain("can't open them again");
    }, 60_000);

    it("comes only from where the message is written, a thread or the conversation", async () => {
      const { sent, service } = ai();
      const s = await server(service);
      const ana = await joins(s);
      const c = await channel(s);
      const put = async (name: string, threadId?: string): Promise<string> => {
        await send(s, ana, {
          conversationId: c.id,
          files: [file(name, `${PDF} ${name}`)],
          text: "",
          ...(threadId === undefined ? {} : { threadId }),
        });
        return await fileIn(c.id, name);
      };
      const start = await put("start.pdf");
      const threadId = await messageOf(start);
      const inside = await put("inside.pdf", threadId);
      const beside = await put("beside.pdf");
      const elsewhere = await put("elsewhere.pdf", await messageOf(beside));
      const before = await written(c.id);

      for (const [wrong, where] of [
        [inside, {}],
        [beside, { threadId }],
        [elsewhere, { threadId }],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await expect(
          refusal(c.asks(ana, [wrong], where))
        ).resolves.toStrictEqual(GONE());
      }
      await expect(written(c.id)).resolves.toBe(before);

      await c.asks(ana, [start, inside], { threadId });
      await s.settle();
      const turn = lastTurn(sent[0]);
      expect(turn).toContain(b64(`${PDF} start.pdf`));
      expect(turn).toContain(b64(`${PDF} inside.pdf`));
      expect(sent).toHaveLength(1);
    }, 60_000);

    it("is refused in the same words whatever else is wrong with it, and writes nothing", async () => {
      const { sent, service } = ai();
      const s = await server(service);
      const [ana, bia] = [await joins(s), await joins(s)];
      const c = await channel(s);
      const withFile = async (
        who: string,
        conversationId: string
      ): Promise<string> => {
        await send(s, who, {
          conversationId,
          files: [file("other.pdf", PDF)],
          text: "",
        });
        return await fileIn(conversationId, "other.pdf");
      };
      const good = await withFile(ana, c.id);
      // Another channel they read, and what they don't: someone's own DM and a
      // closed channel of others.
      const elsewhere = await channel(s);
      const { id: herDm } = await s.agents.openDm(bia, c.agent.id);
      const closed = await channel(s, [bia]);
      // One whose message was deleted.
      const deleted = await withFile(ana, c.id);
      await erase(s, ana, deleted);
      const wrong = [
        await withFile(ana, elsewhere.id),
        await withFile(bia, herDm),
        await withFile(bia, closed.id),
        deleted,
        randomUUID(),
        "../other",
        "\u0000",
      ];
      const before = await written(c.id);
      for (const one of wrong) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await expect(refusal(c.asks(ana, [good, one]))).resolves.toStrictEqual(
          GONE()
        );
      }
      await expect(written(c.id)).resolves.toBe(before);
      await expect(endings(c.id)).resolves.toStrictEqual([]);
      expect(sent).toStrictEqual([]);
    }, 60_000);

    it("goes only while everyone who reads the answer was there for it, whoever asks included", async () => {
      const { sent, service } = ai();
      const s = await server(service);
      const [ana, late] = [await joins(s), await joins(s)];
      const c = await channel(s, [ana]);
      await send(s, ana, {
        conversationId: c.id,
        files: [file("before.pdf", PDF)],
        text: "",
      });
      const early = await fileIn(c.id, "before.pdf");
      await s.chat.setChannelPeople(
        { id: owner },
        { id: c.id, people: [owner, ana, late] }
      );
      const before = await written(c.id);
      for (const who of [late, ana]) {
        // oxlint-disable-next-line no-await-in-loop -- one message after the other
        await expect(refusal(c.asks(who, [early]))).resolves.toStrictEqual(
          chosen("chosenUnread")
        );
      }
      await expect(written(c.id)).resolves.toBe(before);

      // Sent again now, everyone there opens it.
      await send(s, ana, {
        conversationId: c.id,
        files: [file("again.pdf", PDF)],
        text: "",
      });
      await c.asks(late, [await fileIn(c.id, "again.pdf")]);
      await s.settle();
      expect(lastTurn(sent[0])).toContain(b64(PDF));
    }, 60_000);

    it("isn't there from before the first invite, but for the owner, who hears why it can't go", async () => {
      const { sent, service } = ai();
      const s = await server(service);
      const ana = await joins(s);
      const c = await channel(s);
      await send(s, owner, {
        conversationId: c.id,
        files: [file("private.pdf", PDF)],
        text: "",
      });
      const early = await fileIn(c.id, "private.pdf");
      await sql.query(
        "UPDATE messages SET at = (SELECT min(created_at) FROM invites) - 1 WHERE id = $1",
        [await messageOf(early)]
      );
      await expect(refusal(c.asks(ana, [early]))).resolves.toStrictEqual(
        GONE()
      );
      await expect(refusal(c.asks(owner, [early]))).resolves.toStrictEqual(
        chosen("chosenUnread")
      );
      await s.settle();
      expect(sent).toStrictEqual([]);
    }, 60_000);

    it("sends nothing once someone who can't open it came in, or the message it came with was deleted", async () => {
      const { sent, service } = ai();
      const s = await holding(service);
      const [ana, bia, late] = [await joins(s), await joins(s), await joins(s)];
      const c = await channel(s, [ana, bia]);
      const put = async (name: string): Promise<string> => {
        await send(s, bia, {
          conversationId: c.id,
          files: [file(name, PDF)],
          text: "",
        });
        return await fileIn(c.id, name);
      };
      // Two, and only the first is out of reach of whoever comes in.
      const first = await put("first.pdf");
      await s.chat.setChannelPeople(
        { id: owner },
        { id: c.id, people: [owner, ana, bia] }
      );
      const second = await put("second.pdf");
      await c.asks(ana, [first, second]);
      await s.chat.setChannelPeople(
        { id: owner },
        { id: c.id, people: [owner, ana, bia, late] }
      );
      await answers(service);
      await expect(endings(c.id)).resolves.toStrictEqual([REVOKED]);
      await stopAll();

      const again = await holding(service);
      const third = await put("third.pdf");
      await c.asks(ana, [third], {}, again);
      await erase(again, bia, third);
      await answers(service);
      await expect(endings(c.id)).resolves.toStrictEqual([REVOKED, REVOKED]);
      expect(sent).toStrictEqual([]);
    }, 90_000);

    it("publishes nothing once that happened while the agent answered", async () => {
      const { its, sent, service } = ai();
      const s = await server(service);
      const [ana, bia, late] = [await joins(s), await joins(s), await joins(s)];
      const c = await channel(s, [ana, bia]);
      const put = async (name: string): Promise<string> => {
        await send(s, bia, {
          conversationId: c.id,
          files: [file(name, PDF)],
          text: "",
        });
        return await fileIn(c.id, name);
      };
      const first = await put("first.pdf");
      its.during = async () => {
        await erase(s, bia, first);
      };
      await c.asks(ana, [first]);
      await s.settle();

      const second = await put("second.pdf");
      its.during = async () => {
        await s.chat.setChannelPeople(
          { id: owner },
          { id: c.id, people: [owner, ana, bia, late] }
        );
      };
      await c.asks(ana, [second]);
      await s.settle();
      expect(sent).toHaveLength(2);
      await expect(endings(c.id)).resolves.toStrictEqual([REVOKED, REVOKED]);
    }, 60_000);

    it("sends nothing once whoever asked left the channel", async () => {
      const { sent, service } = ai();
      const s = await holding(service);
      const [ana, bia] = [await joins(s), await joins(s)];
      const c = await channel(s, [ana, bia]);
      await send(s, bia, {
        conversationId: c.id,
        files: [file("theirs.pdf", PDF)],
        text: "",
      });
      await c.asks(ana, [await fileIn(c.id, "theirs.pdf")]);
      await s.chat.setChannelPeople(
        { id: owner },
        { id: c.id, people: [owner, bia] }
      );
      await answers(service);
      await expect(endings(c.id)).resolves.toStrictEqual([REVOKED]);
      expect(sent).toStrictEqual([]);
    }, 60_000);

    it("says so when it was taken away to make room before it went", async () => {
      const { its, sent, service } = ai();
      const s = await holding(service);
      const [ana, bia] = [await joins(s), await joins(s)];
      const c = await channel(s, [ana, bia]);
      await send(s, bia, {
        conversationId: c.id,
        files: [file("theirs.pdf", PDF)],
        text: "",
      });
      const takesAway = async (): Promise<void> => {
        // As attachment-release.ts leaves it, which only the owner may ask for
        // where they don't read.
        await sql.query(
          `WITH gone AS (DELETE FROM message_attachments f USING messages m
              WHERE m.id = f.message_id AND m.conversation_id = $1 RETURNING f.message_id)
           UPDATE messages m SET files_removed = 1 FROM gone WHERE m.id = gone.message_id`,
          [c.id]
        );
      };
      await c.asks(ana, [await fileIn(c.id, "theirs.pdf")]);
      await takesAway();
      await answers(service);
      await expect(endings(c.id)).resolves.toStrictEqual([
        { reason: "files-removed", status: "failed" },
      ]);
      expect(sent).toStrictEqual([]);
      await stopAll();

      // Gone while the agent answered, everyone there could still have opened it.
      const next = await server(service);
      await send(next, bia, {
        conversationId: c.id,
        files: [file("later.pdf", PDF)],
        text: "",
      });
      its.during = takesAway;
      await c.asks(ana, [await fileIn(c.id, "later.pdf")], {}, next);
      await next.settle();
      await expect(endings(c.id)).resolves.toMatchObject([{}, DONE]);
      expect(sent).toHaveLength(1);
    }, 60_000);

    it("counts with the attached ones in what goes with a message, and only with those that go", async () => {
      const { sent, service } = ai();
      const s = await server(service);
      const ana = await joins(s);
      const c = await channel(s);
      const names = ["1.pdf", "2.pdf", "3.pdf", "4.pdf"];
      await send(s, ana, {
        conversationId: c.id,
        files: names.map((name) => file(name, `${PDF} ${name}`)),
        text: "",
      });
      const ids = await Promise.all(
        names.map(async (name) => await fileIn(c.id, name))
      );
      await send(s, ana, {
        conversationId: c.id,
        files: [file("big.pdf", heavy(1, 4.5 * MB))],
        text: "",
      });
      const big = await fileIn(c.id, "big.pdf");
      const before = await written(c.id);
      const many = chosen("chosenTooMany", { max: 3, total: 8 });
      const much = chosen("chosenTooMuch", { max: 3, total: 8 });
      const mine = { files: [file("mine.pdf", OTHER)], shareFiles: true };

      await expect(refusal(c.asks(ana, ids))).resolves.toStrictEqual(many);
      await expect(
        refusal(c.asks(ana, ids.slice(0, 3), mine))
      ).resolves.toStrictEqual(many);
      await expect(
        refusal(
          c.asks(ana, [big], {
            files: [file("mine.pdf", heavy(2, 4 * MB))],
            shareFiles: true,
          })
        )
      ).resolves.toStrictEqual(much);
      await expect(
        refusal(c.asks(ana, [...ids, ...ids.map(() => randomUUID())]))
      ).resolves.toStrictEqual(chosen("chosenTooMany", { max: 6, total: 10 }));
      await expect(written(c.id)).resolves.toBe(before);
      await expect(endings(c.id)).resolves.toStrictEqual([]);

      // Without its tick, what is attached stays and counts for nothing. The
      // same one twice is one.
      await c.asks(ana, [...ids.slice(0, 3), ids[0] ?? ""], {
        files: mine.files,
      });
      await s.settle();
      expect(lastTurn(sent[0]).match(/"input_file"/gu)).toHaveLength(3);
    }, 60_000);

    it("refuses the message for all when one of the agents can't open it", async () => {
      const every = ai();
      const s = await server(every.service);
      const ana = await joins(s);
      const c = await channel(s);
      const other = await agent(s);
      await send(s, ana, {
        conversationId: c.id,
        files: [file("bundle.zip", ZIP), file("contract.pdf", PDF)],
        text: "",
      });
      const before = await written(c.id);
      const both = {
        shareFilesWith: [c.agent.id, other.id],
        text: `@${c.agent.handle} @${other.handle} what is it?`,
      };
      // Nothing opens it without a computer.
      await expect(
        refusal(c.asks(ana, [await fileIn(c.id, "bundle.zip")], both))
      ).resolves.toStrictEqual(chosen("chosenKind"));

      // A model that takes no PDF.
      const none = await server(ai({ images: true, pdfs: false }).service);
      await expect(
        refusal(c.asks(ana, [await fileIn(c.id, "contract.pdf")], both, none))
      ).resolves.toMatchObject({
        message: L("core.ai.filesUnsupported", { name: c.agent.name }),
      });
      await expect(written(c.id)).resolves.toBe(before);

      // Each of them gets it otherwise.
      await c.asks(ana, [await fileIn(c.id, "contract.pdf")], both);
      await s.settle();
      expect(
        every.sent.map(lastTurn).map((t) => t.includes(b64(PDF)))
      ).toStrictEqual([true, true]);
    }, 60_000);

    it("goes only to the agents the person chose it for, and only with a call and words", async () => {
      const { sent, service } = ai();
      const s = await server(service);
      const [ana, bia] = [await joins(s), await joins(s)];
      const c = await channel(s);
      const other = await agent(s);
      await send(s, ana, {
        conversationId: c.id,
        files: [file("contract.pdf", PDF)],
        text: "",
      });
      const its = await fileIn(c.id, "contract.pdf");
      const before = await written(c.id);
      const others = {
        code: FILES_OTHER_AGENTS,
        message: L("core.postgresAgentFiles.otherAgents"),
      };
      // No list lets no agent have it: no client from before the list sends one.
      for (const shareFilesWith of [undefined, null, [], [other.id]]) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await expect(
          refusal(c.asks(ana, [its], { shareFilesWith }))
        ).resolves.toStrictEqual(others);
      }
      const says = async (more: Record<string, unknown>): Promise<unknown> => {
        const said = await refusal(c.asks(ana, [its], more));
        return said === "ok" ? said : said.message;
      };
      await expect(says({ text: "no one in particular" })).resolves.toBe(
        L("core.postgresAgentFiles.notCalled")
      );
      await expect(says({ images: [picture], text: "" })).resolves.toBe(
        L("core.postgresAgentFiles.notCalled")
      );

      // Nobody asks an agent that answers by itself to open one.
      await s.channels.setChannelMembers(
        { id: owner },
        { agentIds: [c.agent.id], id: c.id }
      );
      await s.channels.setChannelAnswers(
        { id: owner },
        { agentId: c.agent.id, answers: "lead", id: c.id }
      );
      await expect(says({ text: "what does it say?" })).resolves.toBe(
        L("core.postgresAgentFiles.notCalled")
      );

      // Between two people nothing calls one.
      const pair = await s.channels.openPair({ id: ana }, { personId: bia });
      await send(s, ana, {
        conversationId: pair,
        files: [file("ours.pdf", PDF)],
        text: "",
      });
      await expect(
        refusal(
          send(s, ana, {
            chosenFiles: [await fileIn(pair, "ours.pdf")],
            conversationId: pair,
            shareFilesWith: [c.agent.id],
            text: `@${c.agent.handle} look`,
          })
        )
      ).resolves.toMatchObject({
        message: L("core.postgresAgentFiles.notCalled"),
      });
      await s.settle();
      await expect(written(c.id)).resolves.toBe(before);
      expect(sent).toStrictEqual([]);
    }, 60_000);

    it("writes a send asked again once, and refuses it with another choice", async () => {
      const { sent, service } = ai();
      const s = await server(service);
      const ana = await joins(s);
      const c = await channel(s);
      await send(s, ana, {
        conversationId: c.id,
        files: [file("1.pdf", PDF), file("2.pdf", OTHER)],
        text: "",
      });
      const [one, two] = [
        await fileIn(c.id, "1.pdf"),
        await fileIn(c.id, "2.pdf"),
      ];
      const clientId = { clientId: "send-1" };
      await c.asks(ana, [one], clientId);
      await c.asks(ana, [one], clientId);
      // The file may have gone meanwhile: what was written stands.
      await s.settle();
      await erase(s, ana, one);
      await c.asks(ana, [one], clientId);
      const conflict = {
        code: undefined,
        message: L("core.postgresChat.sendConflict"),
      };
      for (const ids of [[two], [one, two], []]) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await expect(
          refusal(c.asks(ana, ids, clientId))
        ).resolves.toStrictEqual(conflict);
      }
      await s.settle();
      expect(sent).toHaveLength(1);
    }, 60_000);

    it("doesn't go with another attempt or what continues an answer, which hear that they can't open it", async () => {
      const { sent, service } = ai();
      const s = await server(service);
      const ana = await joins(s);
      const its = await agent(s);
      const { id: conversationId } = await s.agents.openDm(ana, its.id);
      await send(s, ana, {
        conversationId,
        files: [file("contract.pdf", PDF)],
        text: "",
      });
      await send(s, ana, {
        chosenFiles: [await fileIn(conversationId, "contract.pdf")],
        conversationId,
        shareFilesWith: [its.id],
        text: "What does it say?",
      });
      await s.settle();
      const { rows } = await sql.query<{ id: string }>(
        "SELECT id FROM agent_replies WHERE conversation_id = $1",
        [conversationId]
      );
      const id = rows[0]?.id ?? "";
      await sql.query(
        "UPDATE agent_replies SET truncated = true WHERE id = $1",
        [id]
      );
      await s.replies.continue(ana, id);
      await s.settle();
      await sql.query("DELETE FROM agent_replies WHERE parent_reply_id = $1", [
        id,
      ]);
      await sql.query(
        "UPDATE agent_replies SET status = 'failed', reason = 'unavailable', truncated = false WHERE id = $1",
        [id]
      );
      await s.replies.retry(ana, id);
      await s.settle();
      expect(sent).toHaveLength(3);
      for (const later of sent.slice(1)) {
        expect(JSON.stringify(later)).not.toContain(b64(PDF));
        expect(JSON.stringify(later.input)).toContain("can't open: 1 PDF]");
      }

      // Not even by mistake: the database takes none.
      await expect(
        sql.query(
          `UPDATE agent_replies SET chosen_files = '{a}', chosen_from = '{b}' WHERE parent_reply_id = $1`,
          [id]
        )
      ).rejects.toMatchObject({ constraint: "agent_replies_sharing_check" });
      for (const wrong of [
        "chosen_files = '{a}', chosen_from = NULL",
        "chosen_files = '{a}', chosen_from = '{b,c}'",
        "chosen_files = '{}', chosen_from = '{}'",
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await expect(
          sql.query(`UPDATE agent_replies SET ${wrong} WHERE id = $1`, [id])
        ).rejects.toMatchObject({ constraint: "agent_replies_chosen_check" });
      }
    }, 60_000);

    it("tells an agent whose model no longer takes it, as with a file of the message", async () => {
      const s = await holding(ai().service);
      const ana = await joins(s);
      const c = await channel(s);
      await send(s, ana, {
        conversationId: c.id,
        files: [file("contract.pdf", PDF)],
        text: "",
      });
      await c.asks(ana, [await fileIn(c.id, "contract.pdf")]);
      const later = ai({ images: true, pdfs: false });
      await answers(later.service);
      await expect(endings(c.id)).resolves.toStrictEqual([
        { reason: "files-unsupported", status: "failed" },
      ]);
      expect(later.sent).toStrictEqual([]);
    }, 60_000);
  }
);
