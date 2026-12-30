// A file an agent makes and attaches to its answer on PostgreSQL (docs/postgres-agents.md, "Files the agent makes"):
// who opens it, the two rounds it takes, and that an answer that never goes out leaves nothing behind. What is inside
// each file has its own tests (made-files.test.ts). The AI service is a transport of the test's own, through the
// server's own client: nothing reaches OpenAI. These tests start real PostgreSQL servers in Docker, so they run only
// with POSTGRES_PROOF=1.
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { PostgresAdministration } from "../src/core/postgres/administration";
import { agentChat } from "../src/core/postgres/agent-chat";
import { AgentMemories, keepMemory } from "../src/core/postgres/agent-memories";
import type { AttachmentRoom } from "../src/core/postgres/attachment-room";
import { PostgresChannels } from "../src/core/postgres/channels";
import { PostgresDocuments } from "../src/core/postgres/documents";
import { madeFile } from "../src/core/postgres/made-files";
import { PostgresMessageEdits } from "../src/core/postgres/message-edits";
import { openAiService } from "../src/core/postgres/openai-responses";
import { PostgresPeople } from "../src/core/postgres/people";
import { PostgresRoutines } from "../src/core/postgres/routines";
import { answerRpc } from "../src/core/postgres/server-messages";
import { PostgresWiki } from "../src/core/postgres/wiki";
import { extractFile } from "../src/core/wiki-extract";
import {
  FILE_CALLED,
  FILE_TOOL,
  MADE_BEFORE_RULE,
  MADE_FILES,
  NO_FILE_RULE,
  writingRule,
} from "../src/shared/agent-made-files";
import { AGENT_LIMITS, routineFailureNote } from "../src/shared/agents";
import type { AgentLimits } from "../src/shared/agents";
import { noAccess } from "../src/shared/docs";
import { L, setLang } from "../src/shared/lang";
import type { Message, RoutineInput } from "../src/shared/types";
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
import type { ProofInstallation } from "./helpers/postgres-proof";

const { owner } = FIXTURE;

// What the server sends the AI service.
const Sent = z.object({
  input: z.array(
    z.object({
      // A call and its result have none.
      content: z.unknown().optional(),
      output: z.string().optional(),
      role: z.string().optional(),
      type: z.string().optional(),
    })
  ),
  instructions: z.string(),
  max_output_tokens: z.number(),
  tools: z.array(z.object({ name: z.string() })).optional(),
});
type Body = z.infer<typeof Sent>;
type Step = () => unknown;

// An answer the service stopped halfway.
class CutShort {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

let serial = 0;
const says = (text: string) => ({
  content: [{ text, type: "output_text" }],
  type: "message",
});
const makes = (args: object = {}) => {
  serial += 1;
  return {
    arguments: JSON.stringify({
      format: "docx",
      message: "Here is the plan.",
      name: "Launch plan",
      ...args,
    }),
    call_id: `call_${serial}`,
    name: FILE_TOOL,
    type: "function_call",
  };
};
const both = () => [makes(), makes({ name: "Other" })];
const unclear = () => makes({ format: "exe" });
const PAGE = "Open calls";
const looksUp = (name: string, args: object) => {
  serial += 1;
  return {
    arguments: JSON.stringify(args),
    call_id: `call_${serial}`,
    name,
    type: "function_call",
  };
};
const opensPage = () => looksUp("wiki_read", { page: PAGE });
const slowly = async () => {
  await delay(100);
  return opensPage();
};
const names = (body: Body | undefined): string[] =>
  body?.tools?.map((tool) => tool.name) ?? [];

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "files an agent makes on PostgreSQL",
  () => {
    let root = "";
    let alpha: ProofInstallation;
    let pool: Pool;
    let server: ReturnType<typeof agentChat>;
    let bodies: Body[] = [];
    let steps: Step[] = [];
    let failures: unknown[] = [];
    let attachmentRoom: AttachmentRoom | undefined;
    // How many times whoever runs the installation was to be told of the room.
    let nears = 0;

    // The server, as it starts: `steps` are what the model answers next, then "Done." for ever.
    const start = async (limits: Partial<AgentLimits> = {}): Promise<void> => {
      const service = openAiService(
        { TUCANO_OPENAI_API_KEY: "sk-test-not-a-real-key-0000" },
        async (_url, init) => {
          bodies.push(Sent.parse(JSON.parse(init.body)));
          const out = await (steps.shift() ?? (() => says("Done.")))();
          if (out instanceof CutShort) {
            const cut = { output: [says(out.text)], status: "incomplete" };
            return {
              json: async () => await Promise.resolve(cut),
              status: 200,
            };
          }
          return {
            json: async () =>
              await Promise.resolve({
                output: Array.isArray(out) ? out : [out],
                status: "completed",
              }),
            status: 200,
          };
        }
      );
      if (service === undefined) {
        throw new Error("No service");
      }
      server = agentChat(pool, {
        ...(attachmentRoom === undefined ? {} : { attachmentRoom }),
        fileFailed: (error) => {
          failures.push(error);
        },
        limits: { timeoutMs: 5000, ...limits },
        revocations: revocationsOf(alpha),
        roomNear: () => {
          nears += 1;
        },
        service,
      });
      await server.replies.start();
    };

    beforeAll(async () => {
      setLang("en");
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-made-files-")), "p");
      mkdirSync(root);
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("No installation");
      }
      alpha = first;
      pool = await startInstallation(first);
    }, 300_000);

    afterEach(async () => {
      await server.replies.stop();
    });

    afterAll(async () => {
      await pool?.end();
      if (root && existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      if (root) {
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    const newcomer = async (): Promise<string> => {
      const { code } = await new PostgresAdministration(pool).createInvite(
        owner,
        { role: "member" }
      );
      serial += 1;
      const joined = await new PostgresPeople(pool).join(
        code,
        `Person ${serial}`
      );
      if ("error" in joined) {
        throw new Error(joined.error);
      }
      return joined.person.id;
    };

    const setup = async (handle: string, room?: AttachmentRoom) => {
      attachmentRoom = room;
      bodies = [];
      steps = [];
      failures = [];
      await start();
      const actor = await newcomer();
      const agent = await server.agents.create(owner, { handle, name: handle });
      const { id: dm } = await server.agents.openDm(actor, agent.id);
      const settle = async (): Promise<void> => {
        await server.replies.idle();
        await server.chat.idle();
      };
      // Its last answer, once all of them ended.
      const latest = async () => {
        await settle();
        const { rows } = await pool.query<{
          id: string;
          reason: string | null;
          request_id: string;
          status: string;
        }>(
          "SELECT id, status, reason, request_id FROM agent_replies WHERE agent_id = $1 ORDER BY created_at DESC, id LIMIT 1",
          [agent.id]
        );
        const [reply] = rows;
        if (reply === undefined) {
          throw new Error("No reply");
        }
        return reply;
      };
      const ask = async (conversationId = dm, text = "Make me a file") => {
        await answerRpc(server.chat, { id: actor }, "sendMessage", {
          conversationId,
          text,
        });
        return await latest();
      };
      // What the agent said there, oldest first, as this person reads it.
      const said = async (
        conversationId = dm,
        id = actor
      ): Promise<Message[]> => {
        const page = await server.chat.olderMessages(
          { id },
          { before: Date.now() + 60_000, conversationId }
        );
        return page.messages.filter((m) => m.author.kind === "agent");
      };
      const running = async (): Promise<string> => {
        const { rows } = await pool.query<{ id: string }>(
          "SELECT id FROM agent_replies WHERE agent_id = $1 AND status = 'running'",
          [agent.id]
        );
        return rows[0]?.id ?? "";
      };
      return { actor, agent, ask, dm, latest, running, said, settle };
    };

    // Every file kept in the conversation, whoever reads it.
    const kept = async (conversationId: string): Promise<number> => {
      const { rows } = await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM message_attachments a JOIN messages m ON m.id = a.message_id WHERE m.conversation_id = $1",
        [conversationId]
      );
      return rows[0]?.n ?? 0;
    };
    const opens = async (id: string, file: string | undefined) =>
      await server.chat.attachmentFile({ id }, file ?? "");

    it("goes out with the answer, and only who reads the answer opens it", async () => {
      const { actor, ask, said } = await setup("writer");
      const other = await newcomer();
      const stranger = await newcomer();
      const channels = new PostgresChannels(pool, server.chat);
      const room = await channels.createChannel(
        { id: owner },
        { name: "launch", people: [actor, other] }
      );
      steps = [() => makes(), () => says("# Plan\n\nStart on Monday.")];
      await expect(ask(room, "@writer write the plan")).resolves.toMatchObject({
        reason: null,
        status: "done",
      });

      const answers = await said(room, other);
      expect(answers).toHaveLength(1);
      expect(answers[0]).toMatchObject({
        attachments: [{ kind: "file", name: "Launch plan.docx" }],
        text: "Here is the plan.",
      });
      const file = answers[0]?.attachments?.[0]?.id;
      const read = await opens(other, file);
      expect(read).toMatchObject({ kind: "file", name: "Launch plan.docx" });
      await expect(
        extractFile("a.docx", read?.data ?? Buffer.alloc(0))
      ).resolves.toBe("Plan\n\nStart on Monday.");

      // Never in, and no longer in.
      await expect(opens(stranger, file)).resolves.toBeUndefined();
      await server.chat.setChannelPeople(
        { id: owner },
        { id: room, people: [actor] }
      );
      await expect(opens(other, file)).resolves.toBeUndefined();
      await expect(opens(actor, file)).resolves.toBeDefined();

      // It goes with the conversation.
      await channels.deleteConversation({ id: owner }, { id: room });
      await expect(opens(actor, file)).resolves.toBeUndefined();
      const { rowCount } = await pool.query(
        "SELECT 1 FROM message_attachments WHERE id = $1",
        [file]
      );
      expect(rowCount).toBe(0);
    }, 60_000);

    it("asks for what goes in the file in a round of its own, with nothing to call", async () => {
      const { ask } = await setup("rounds");
      steps = [() => makes({ format: "pdf" }), () => says("Text")];
      const reply = await ask();
      expect(bodies).toHaveLength(2);
      const [first, second] = bodies;
      expect(names(first).slice(-2)).toStrictEqual([
        FILE_TOOL,
        "deliver_result",
      ]);
      expect(first?.max_output_tokens).toBe(AGENT_LIMITS.outputTokens);
      expect(names(second)).toStrictEqual([]);
      expect(second?.max_output_tokens).toBe(MADE_FILES.outputTokens);
      expect(second?.instructions).toContain(
        writingRule({ format: "pdf", message: "", name: "" })
      );
      expect(second?.input.at(-1)).toMatchObject({
        output: FILE_CALLED,
        type: "function_call_output",
      });
      // Neither hears that no file goes.
      expect(first?.instructions).not.toContain(NO_FILE_RULE);
      expect(second?.instructions).not.toContain(NO_FILE_RULE);
      const { rows } = await pool.query(
        "SELECT tool, status FROM reply_receipts WHERE reply_id = $1 ORDER BY round",
        [reply.id]
      );
      expect(rows).toStrictEqual([
        { status: "ok", tool: FILE_TOOL },
        { status: "ok", tool: null },
      ]);
    }, 60_000);

    it.each([
      ["pdf", "pdf", "%PDF-"],
      ["xlsx", "file", "PK"],
    ])(
      "makes a %s too",
      async (format, kind, head) => {
        const { actor, ask, said } = await setup(`maker-${format}`);
        steps = [() => makes({ format }), () => says("a,b\n1,=2")];
        await ask();
        const [answer] = await said();
        expect(answer?.attachments).toMatchObject([
          { kind, name: `Launch plan.${format}` },
        ]);
        const file = await opens(actor, answer?.attachments?.[0]?.id);
        expect(file?.data.subarray(0, head.length).toString()).toBe(head);
      },
      60_000
    );

    it("tells the agent, the next time, that it can't open it again", async () => {
      const { ask, dm } = await setup("again");
      steps = [() => makes(), () => says("The plan")];
      await ask();
      expect(bodies[0]?.instructions).not.toContain(MADE_BEFORE_RULE);
      await ask(dm, "Now shorter");
      expect(bodies[2]?.instructions).toContain(MADE_BEFORE_RULE);
      // Its own words come back as it said them, or it would write the note about the file as part of an answer.
      expect(bodies[2]?.input).toContainEqual({
        content: "Here is the plan.",
        role: "assistant",
      });
    }, 60_000);

    it("keeps nothing of an answer stopped while it writes the file", async () => {
      const { actor, ask, dm, running, said } = await setup("stopped");
      steps = [
        () => makes(),
        async () => {
          await server.replies.cancel(actor, await running());
          return says("The plan");
        },
      ];
      await expect(ask()).resolves.toMatchObject({ status: "cancelled" });
      expect(bodies).toHaveLength(2);
      await expect(kept(dm)).resolves.toBe(0);
      await expect(said()).resolves.toStrictEqual([]);
    }, 60_000);

    it("keeps nothing when the message that asked for it is deleted meanwhile", async () => {
      const { actor, ask, dm, said } = await setup("deleted");
      const edits = new PostgresMessageEdits(pool, server.chat, (ended) => {
        server.replies.archived(ended);
      });
      steps = [
        () => makes(),
        async () => {
          const { rows } = await pool.query<{ id: string }>(
            "SELECT id FROM messages WHERE conversation_id = $1 AND author_kind = 'person'",
            [dm]
          );
          await edits.delete(
            actor,
            { messageId: rows[0]?.id ?? "" },
            Date.now()
          );
          return says("The plan");
        },
      ];
      await expect(ask()).resolves.toMatchObject({ status: "cancelled" });
      await expect(kept(dm)).resolves.toBe(0);
      await expect(said()).resolves.toStrictEqual([]);
    }, 60_000);

    it("keeps nothing when a note it was written with is deleted meanwhile", async () => {
      const { actor, agent, ask, dm, said } = await setup("forgetful");
      const first = await ask(dm, "We launch on Monday");
      const memory = {
        id: "note-forgotten-meanwhile",
        text: "The launch is on Monday",
      };
      // Kept as an approved proposal keeps it.
      const c = await pool.connect();
      try {
        await keepMemory(
          c,
          {
            agentId: agent.id,
            conversationId: dm,
            id: memory.id,
            replyId: first.id,
            requestedBy: actor,
          },
          memory.text,
          Date.now()
        );
      } finally {
        c.release();
      }
      bodies = [];
      steps = [
        () => makes(),
        async () => {
          await new AgentMemories(pool).remove(actor, { id: memory.id });
          return says("The plan");
        },
      ];
      await expect(ask()).resolves.toMatchObject({
        reason: "revoked",
        status: "refused",
      });
      // The file was being written with the note in front of the agent.
      expect(bodies).toHaveLength(2);
      expect(JSON.stringify(bodies[1]?.input)).toContain(memory.text);
      await expect(kept(dm)).resolves.toBe(0);
      const answers = await said();
      expect(answers.map(({ text }) => text)).toStrictEqual(["Done."]);
    }, 60_000);

    it("keeps nothing when who asked is taken out of the channel meanwhile", async () => {
      const { actor, ask, said } = await setup("removed");
      const room = await new PostgresChannels(pool, server.chat).createChannel(
        { id: owner },
        { name: "removed", people: [actor] }
      );
      steps = [
        () => makes(),
        async () => {
          await server.chat.setChannelPeople(
            { id: owner },
            { id: room, people: [await newcomer()] }
          );
          return says("The plan");
        },
      ];
      const reply = await ask(room, "@removed write the plan");
      expect(reply.status).not.toBe("done");
      expect(bodies).toHaveLength(2);
      await expect(kept(room)).resolves.toBe(0);
      await expect(said(room, owner)).resolves.toStrictEqual([]);
    }, 60_000);

    it("is not made twice by a server that stops while it writes, or by another attempt", async () => {
      const { actor, ask, dm, said, settle } = await setup("restart");
      let stopping: Promise<void> | undefined;
      steps = [
        () => makes(),
        () => {
          stopping = server.replies.stop();
          return says("The plan");
        },
      ];
      const reply = await ask();
      await stopping;
      expect(reply.status).toBe("running");
      await expect(kept(dm)).resolves.toBe(0);
      await start();
      await settle();
      expect(bodies).toHaveLength(2);
      await expect(kept(dm)).resolves.toBe(0);

      // Another attempt only answers: it is offered no tool, this one included.
      await server.replies.retry(actor, reply.id);
      await settle();
      expect(bodies).toHaveLength(3);
      expect(names(bodies[2])).not.toContain(FILE_TOOL);
      const last = await said();
      expect(last.at(-1)).toMatchObject({ text: "Done." });
      expect(last.at(-1)?.attachments).toBeUndefined();
    }, 60_000);

    it("still gives what was written when the file can't be made", async () => {
      const { ask, dm, said } = await setup("failing");
      steps = [() => makes({ format: "xlsx" }), () => says('""')];
      await expect(ask()).resolves.toMatchObject({ status: "done" });
      expect(failures).toHaveLength(1);
      await expect(kept(dm)).resolves.toBe(0);
      const [answer] = await said();
      expect(answer?.text).toBe(
        `${L("core.postgresMadeFiles.failed")}\n\n\`\`\`\n""\n\`\`\``
      );
    }, 60_000);

    // How many files one answer left in that person's own conversation.
    const makesOne = async (
      handle: string,
      room?: AttachmentRoom
    ): Promise<number> => {
      const { ask, dm } = await setup(handle, room);
      steps = [() => makes(), () => says("The plan")];
      await ask();
      return await kept(dm);
    };

    it("is what takes the team's room to 80%, and only when it fits there", async () => {
      const inAll = async (): Promise<number> => {
        const { rows } = await pool.query<{ bytes: number }>(
          "SELECT COALESCE(sum(size), 0)::float8 AS bytes FROM message_attachments"
        );
        return rows[0]?.bytes ?? 0;
      };
      nears = 0;
      const before = await inAll();
      await expect(makesOne("sized")).resolves.toBe(1);
      const now = await inAll();
      expect(nears).toBe(0);
      const last = { person: 1024 ** 3, team: now + (now - before) };
      await expect(
        makesOne("over", { ...last, team: last.team - 1 })
      ).resolves.toBe(0);
      expect(nears).toBe(0);
      await expect(makesOne("last", last)).resolves.toBe(1);
      expect(nears).toBe(1);
      await pool.query("DELETE FROM attachment_room_near");
    }, 60_000);

    it("counts for the owner of a DM, and in a channel for the team alone", async () => {
      const { actor, ask, dm, said } = await setup("roomy", {
        person: 1,
        team: 1024 ** 3,
      });
      const channel = await new PostgresChannels(
        pool,
        server.chat
      ).createChannel({ id: owner }, { name: "roomy", people: [actor] });
      steps = [() => makes(), () => says("The plan")];
      await ask(channel, "@roomy make me a file");
      await expect(kept(channel)).resolves.toBe(1);
      // None of it is theirs: one byte fits, and no more.
      const sendMine = async (): Promise<void> => {
        await answerRpc(server.chat, { id: actor }, "sendMessage", {
          conversationId: channel,
          files: [{ data: "YQ==", name: "a.txt" }],
          text: "",
        });
      };
      await sendMine();
      await expect(sendMine()).rejects.toThrow(/^Your files in chats/u);

      // In their own conversation it would be, and there is no room left.
      steps = [() => makes(), () => says("The plan")];
      await ask();
      await expect(kept(dm)).resolves.toBe(0);
      const [answer] = await said();
      expect(answer?.text).toBe(
        `${L("core.postgresMadeFiles.noRoom")}\n\nThe plan`
      );
    }, 60_000);

    it("leaves whoever keeps a full DM no room for more, until it is deleted", async () => {
      const { actor, ask, dm } = await setup("keeper", {
        person: 1024 ** 3,
        team: 1024 ** 4,
      });
      steps = [() => makes(), () => says("The plan")];
      await ask();
      await expect(kept(dm)).resolves.toBe(1);
      attachmentRoom = { person: 1, team: 1024 ** 4 };
      await start();
      const channels = new PostgresChannels(pool, server.chat);
      const channel = await channels.createChannel(
        { id: owner },
        { name: "keeper", people: [actor] }
      );
      const sendMine = async (): Promise<void> => {
        await answerRpc(server.chat, { id: actor }, "sendMessage", {
          conversationId: channel,
          files: [{ data: "YQ==", name: "a.txt" }],
          text: "",
        });
      };
      await expect(sendMine()).rejects.toThrow(/^Your files in chats/u);
      await channels.deleteConversation({ id: actor }, { id: dm });
      await sendMine();
      await expect(kept(channel)).resolves.toBe(1);
    }, 60_000);

    it.each([
      ["docx", "# Plan\n\nStart on Monday.", "# Plan\n\nStart on Monday."],
      ["xlsx", "a,b\n1,2", "```\na,b\n1,2\n```"],
    ])(
      "answers with what it wrote when there is no room for a %s",
      async (format, wrote, shown) => {
        const { ask, dm, said } = await setup(`full-${format}`, {
          person: 1024 ** 3,
          team: 0,
        });
        steps = [() => makes({ format }), () => says(wrote)];
        await expect(ask()).resolves.toMatchObject({
          reason: null,
          status: "done",
        });
        await expect(kept(dm)).resolves.toBe(0);
        // Made, and with nowhere to go: no failure for the log.
        expect(failures).toStrictEqual([]);
        const answers = await said();
        expect(answers).toHaveLength(1);
        expect(answers[0]?.attachments).toBeUndefined();
        expect(answers[0]?.text).toBe(
          `${L("core.postgresMadeFiles.noRoom")}\n\n${shown}`
        );
        // The next answer knows of no file of its own.
        await ask(dm, "And now?");
        expect(bodies.at(-1)?.instructions).not.toContain(MADE_BEFORE_RULE);
      },
      60_000
    );

    it("gives the team its room back with the conversation", async () => {
      const { rows } = await pool.query<{ bytes: string }>(
        "SELECT coalesce(sum(size), 0) AS bytes FROM message_attachments"
      );
      // Room for one of these files, and not for two.
      const { file } = await madeFile(
        { format: "pdf", message: "", name: "Launch plan" },
        "The plan",
        { cut: false, limit: 1000 }
      );
      const size = file?.data.length ?? 0;
      expect(size).toBeGreaterThan(0);
      const { actor, agent, ask, dm } = await setup("deleting", {
        person: 1024 ** 3,
        team: Number(rows[0]?.bytes) + Math.round(size * 1.5),
      });
      const make = async (conversationId: string): Promise<void> => {
        steps = [() => makes({ format: "pdf" }), () => says("The plan")];
        await ask(conversationId, "Make me a file");
      };
      await make(dm);
      await make(dm);
      await expect(kept(dm)).resolves.toBe(1);
      await new PostgresChannels(pool, server.chat).deleteConversation(
        { id: actor },
        { id: dm }
      );
      const { id: next } = await server.agents.openDm(actor, agent.id);
      await make(next);
      await expect(kept(next)).resolves.toBe(1);
    }, 60_000);

    it("makes neither of two asked for at once, then the one asked for alone", async () => {
      const { ask, dm } = await setup("two-at-once");
      steps = [both, () => makes(), () => says("# The plan")];
      await expect(ask()).resolves.toMatchObject({ status: "done" });
      expect(JSON.stringify(bodies[1]?.input)).toContain("one_at_a_time");
      await expect(kept(dm)).resolves.toBe(1);

      // It is told so once in an answer. Then whoever asked is.
      const again = await setup("two-at-once-again");
      steps = [both, both];
      await expect(again.ask()).resolves.toMatchObject({ status: "done" });
      const [told] = await again.said();
      expect(told?.text).toBe(
        `${L("shared.toolApprovals.noFile")} ${L("shared.toolApprovals.notMadeTogether")}`
      );
      expect(bodies).toHaveLength(2);
      await expect(kept(again.dm)).resolves.toBe(0);
    }, 60_000);

    it.each([
      ["a format of its own", () => makes({ format: "exe" })],
      ["a path besides the name", () => makes({ path: "/etc" })],
    ])(
      "makes no file when it is asked for %s, and the one it is asked for right after",
      async (_what, call) => {
        serial += 1;
        const { ask, dm, said } = await setup(`refused-${serial}`);
        // Told once: the second time, whoever asked is.
        steps = [call, call];
        await expect(ask()).resolves.toMatchObject({ status: "done" });
        expect(bodies).toHaveLength(2);
        expect(JSON.stringify(bodies[1]?.input)).toContain("not_available");
        const [told] = await said();
        expect(told?.text).toBe(
          `${L("shared.toolApprovals.noFile")} ${L("shared.toolApprovals.notMadeUnclear")}`
        );
        await expect(kept(dm)).resolves.toBe(0);

        steps = [call, () => makes(), () => says("# The plan")];
        await expect(ask()).resolves.toMatchObject({ status: "done" });
        await expect(kept(dm)).resolves.toBe(1);
        const all = await said();
        expect(all.at(-1)?.text).toBe("Here is the plan.");
      },
      60_000
    );

    it("is offered nothing while it writes, and calls nothing there", async () => {
      const { ask, dm } = await setup("nested");
      steps = [() => makes(), () => makes()];
      await expect(ask()).resolves.toMatchObject({
        reason: "empty",
        status: "failed",
      });
      await expect(kept(dm)).resolves.toBe(0);
    }, 60_000);

    const edit = async (body: string): Promise<void> => {
      await new PostgresWiki(pool).save(owner, {
        body,
        kind: "Project",
        title: PAGE,
      });
    };

    describe("when it isn't offered one", () => {
      const PLACES = ["a DM", "a channel", "a routine"] as const;
      const WHYS = ["another try", "the rest of it", "no time left"] as const;
      // Room for a file in the first round, and none for one after `slowly`.
      const LITTLE = { timeoutMs: 5000, workMs: 10_050 };

      it.each(PLACES.flatMap((place) => WHYS.map((why) => ({ place, why }))))(
        "tells the agent that no file goes, in $place with $why",
        async ({ place, why }) => {
          await edit("seven calls wait");
          serial += 1;
          const handle = `no-file-${serial}`;
          const d = await setup(handle);
          await server.agents.update(owner, d.agent.id, { wiki: "read" });
          if (why === "no time left") {
            await server.replies.stop();
            await start(LITTLE);
          }
          const prompt = "Give me the open calls as a spreadsheet";
          const asks = {
            "a DM": async () => await d.ask(d.dm, prompt),
            "a channel": async () => {
              const id = await new PostgresChannels(
                pool,
                server.chat
              ).createChannel(
                { id: owner },
                { name: handle, people: [d.actor] }
              );
              return await d.ask(id, `@${handle} ${prompt}`);
            },
            "a routine": async () => {
              const { id } = await new PostgresRoutines(pool).save(d.actor, {
                agentId: d.agent.id,
                conversationId: d.dm,
                enabled: true,
                name: "Calls",
                prompt,
                schedule: { days: [1], time: "09:00" },
                scope: "me",
              });
              await server.chat.runRoutine({ id: d.actor }, id);
              return await d.latest();
            },
          };
          steps = [
            {
              "another try": () => says(""),
              "no time left": slowly,
              "the rest of it": () => new CutShort("The calls are"),
            }[why],
          ];
          const { id } = await asks[place]();
          if (why === "another try") {
            await server.replies.retry(d.actor, id);
          } else if (why === "the rest of it") {
            await server.replies.continue(d.actor, id);
          }
          await expect(d.latest()).resolves.toMatchObject({ status: "done" });

          expect(bodies).toHaveLength(2);
          const [offered, last] = bodies;
          expect(names(offered)).toContain(FILE_TOOL);
          expect(offered?.instructions).not.toContain(NO_FILE_RULE);
          // The first attempt can finish with a result even when making a file would take too long.
          expect(names(last)).toStrictEqual(
            why === "no time left" ? ["deliver_result"] : []
          );
          expect(last?.instructions).toContain(NO_FILE_RULE);
        },
        60_000
      );

      it("says so after what it is told of its earlier files, which it can't make again there", async () => {
        const { actor, ask, dm, latest } = await setup("no-file-again");
        steps = [() => makes(), () => says("The plan"), () => says("")];
        await ask();
        const { id } = await ask(dm, "Now shorter");
        await server.replies.retry(actor, id);
        await expect(latest()).resolves.toMatchObject({ status: "done" });
        const told = bodies.at(-1)?.instructions.split(MADE_BEFORE_RULE);
        expect(told).toHaveLength(2);
        expect(told?.[1]).toContain(NO_FILE_RULE);
      }, 60_000);
    });

    describe("in a routine", () => {
      const QUIET = "Nothing new.";
      const roomy = { person: 1024 ** 3, team: 1024 ** 4 };

      // An agent that reads the wiki, someone with a routine of theirs in their own conversation with it, and a channel
      // where an administrator wrote one that another runs too.
      const desk = async (handle: string, room: AttachmentRoom = roomy) => {
        await edit("seven calls wait");
        const d = await setup(handle, room);
        await server.agents.update(owner, d.agent.id, { wiki: "read" });
        const [writer, runner] = [await newcomer(), await newcomer()];
        const administration = new PostgresAdministration(pool);
        await administration.setBaseRole(owner, writer, "admin");
        await administration.setBaseRole(owner, runner, "admin");
        const channel = await new PostgresChannels(
          pool,
          server.chat
        ).createChannel(
          { id: owner },
          {
            agentIds: [d.agent.id],
            name: handle,
            people: [writer, runner, d.actor],
          }
        );
        const routines = new PostgresRoutines(pool);
        const input = {
          agentId: d.agent.id,
          enabled: true,
          name: "Calls",
          prompt: "Give me the open calls as a spreadsheet",
          schedule: { days: [1], time: "09:00" },
        } satisfies Partial<RoutineInput>;
        const own = await routines.save(d.actor, {
          ...input,
          conversationId: d.dm,
          scope: "me",
        });
        const shared = await routines.save(writer, {
          ...input,
          conversationId: channel,
          scope: "channel",
        });
        const save = async (change: Partial<RoutineInput>, by = writer) => {
          await routines.save(by, {
            ...input,
            conversationId: channel,
            id: shared.id,
            scope: "channel",
            ...change,
          });
        };
        const answered = async (requestId: string) => {
          await d.settle();
          const { rows } = await pool.query<{
            id: string;
            reason: string | null;
            status: string;
            text: string | null;
          }>(
            `SELECT r.id, r.reason, r.status, m.text FROM agent_replies r LEFT JOIN messages m ON m.id = r.answer_id
              WHERE r.request_id = $1 ORDER BY r.created_at DESC, r.parent_reply_id NULLS LAST LIMIT 1`,
            [requestId]
          );
          return rows[0];
        };
        // A run to its end: of Run now or, with `due`, of the clock. What it answered is read as this person reads it.
        const run = async (
          by: string,
          o: { due?: boolean; routine?: string; steps: Step[] }
        ) => {
          const { due = false, routine = own.id } = o;
          bodies = [];
          steps = [...o.steps];
          const at = due ? Date.now() : undefined;
          if (at !== undefined) {
            await pool.query("UPDATE routines SET next_at = $2 WHERE id = $1", [
              routine,
              at,
            ]);
          }
          const request = await server.chat.runRoutine(
            { id: by },
            routine,
            at,
            at
          );
          const id = request?.id ?? "";
          return { end: await answered(id), id };
        };
        // What a channel's run said, in the thread of its request.
        const thread = async (id: string, rootId: string) => {
          const all = await server.chat.threadMessages({ id }, { rootId });
          return all.filter((m) => m.author.kind === "agent");
        };
        const remove = async () => await routines.remove(writer, shared.id);
        return {
          ...d,
          answered,
          channel,
          remove,
          run,
          runner,
          save,
          shared: shared.id,
          thread,
          writer,
        };
      };
      type Desk = Awaited<ReturnType<typeof desk>>;

      const sheet = [
        () => makes({ format: "xlsx" }),
        () => says("call,days\n1,3"),
      ];

      it("goes out in its person's conversation, on the clock and with Run now, and nothing runs or asks a question", async () => {
        const d = await desk("routine-dm");
        for (const due of [true, false]) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- one run after the other
          const { end } = await d.run(d.actor, { due, steps: sheet });
          expect(end).toMatchObject({
            reason: null,
            status: "done",
            text: "Here is the plan.",
          });
          // It can read, ask for approval, or deliver a result. The file writing round has no tools.
          expect(names(bodies[0])).toStrictEqual([
            "create_task",
            "create_wiki_page",
            "wiki_index",
            "wiki_search",
            "wiki_read",
            FILE_TOOL,
            "deliver_result",
          ]);
          expect(names(bodies[1])).toStrictEqual([]);
        }
        const answers = await d.said();
        expect(answers.map((m) => m.attachments?.length)).toStrictEqual([1, 1]);
        const file = answers[0]?.attachments?.[0];
        expect(file).toMatchObject({ kind: "file", name: "Launch plan.xlsx" });
        const read = await opens(d.actor, file?.id);
        await expect(
          extractFile("a.xlsx", read?.data ?? Buffer.alloc(0))
        ).resolves.toContain("call");
        await expect(opens(owner, file?.id)).resolves.toBeUndefined();
      }, 60_000);

      it("goes out in a channel, on the clock and when someone else runs it, and only its readers open it", async () => {
        const d = await desk("routine-room");
        const stranger = await newcomer();
        for (const [by, due] of [
          [d.runner, false],
          [d.writer, true],
        ] as const) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- one run after the other
          const { end, id } = await d.run(by, {
            due,
            routine: d.shared,
            steps: [opensPage, ...sheet],
          });
          expect(end).toMatchObject({ reason: null, status: "done" });
          expect(JSON.stringify(bodies[2]?.input)).toContain("seven calls");
          // oxlint-disable-next-line eslint/no-await-in-loop -- one run after the other
          const [answer] = await d.thread(d.actor, id);
          expect(answer?.attachments).toMatchObject([
            { name: "Launch plan.xlsx" },
          ]);
          const file = answer?.attachments?.[0]?.id;
          // oxlint-disable-next-line eslint/no-await-in-loop -- one run after the other
          await expect(opens(d.actor, file)).resolves.toBeDefined();
          // oxlint-disable-next-line eslint/no-await-in-loop -- one run after the other
          await expect(opens(stranger, file)).resolves.toBeUndefined();
        }
        await expect(kept(d.channel)).resolves.toBe(2);
      }, 60_000);

      const losses: {
        how: string;
        lose: (d: Desk) => Promise<unknown>;
        reason: string;
      }[] = [
        {
          how: "whoever wrote it is no longer an administrator",
          lose: async (d) =>
            await new PostgresAdministration(pool).setBaseRole(
              owner,
              d.writer,
              "member"
            ),
          reason: "revoked",
        },
        {
          how: "whoever runs it is no longer an administrator",
          lose: async (d) =>
            await new PostgresAdministration(pool).setBaseRole(
              owner,
              d.runner,
              "member"
            ),
          reason: "revoked",
        },
        {
          how: "whoever wrote it is taken out of the channel",
          lose: async (d) => {
            await server.chat.setChannelPeople(
              { id: owner },
              { id: d.channel, people: [owner, d.actor, d.runner] }
            );
          },
          reason: "revoked",
        },
        {
          how: "the agent no longer reads what it was made from",
          lose: async (d) =>
            await server.agents.update(owner, d.agent.id, { wiki: "none" }),
          reason: "revoked",
        },
        {
          how: "the agent leaves the channel",
          lose: async (d) => {
            await new PostgresChannels(pool, server.chat).setChannelMembers(
              { id: owner },
              { agentIds: [], id: d.channel }
            );
          },
          reason: "revoked",
        },
        {
          how: "its request changes",
          lose: async (d) => {
            await d.save({ prompt: "Give me the closed ones" });
          },
          reason: "interrupted",
        },
        {
          how: "someone else saves it",
          lose: async (d) => {
            await d.save({}, owner);
          },
          reason: "interrupted",
        },
        {
          how: "it is turned off",
          lose: async (d) => {
            await d.save({ enabled: false });
          },
          reason: "interrupted",
        },
        {
          how: "it is deleted",
          lose: async (d) => await d.remove(),
          reason: "interrupted",
        },
      ];

      it.each(losses)(
        "leaves neither the message nor the file when $how while it writes",
        async ({ how, lose, reason }) => {
          const d = await desk(
            `routine-loss-${losses.findIndex((l) => l.how === how)}`
          );
          const { end, id } = await d.run(d.runner, {
            routine: d.shared,
            steps: [
              opensPage,
              () => makes(),
              async () => {
                await lose(d);
                return says("The calls");
              },
            ],
          });
          expect(bodies).toHaveLength(3);
          expect(end).toMatchObject({ reason, status: "refused", text: null });
          await expect(kept(d.channel)).resolves.toBe(0);
          await expect(d.thread(owner, id)).resolves.toStrictEqual([]);
        },
        60_000
      );

      it("leaves neither when someone comes into the channel who can't read what it was made from", async () => {
        const d = await desk("routine-newcomer");
        const docs = new PostgresDocuments(pool, {
          extract: async (_name, bytes) => await Promise.resolve(String(bytes)),
        });
        const { value: folder } = await docs.saveFolder(owner, {
          access: {
            ...noAccess(),
            agents: { [d.agent.id]: "read" },
            people: {
              [d.actor]: "view",
              [d.runner]: "view",
              [d.writer]: "view",
            },
          },
          name: "Violet calls",
          needsApproval: false,
          parentId: null,
          rule: "",
        });
        await docs.add(owner, {
          data: Buffer.from("violet calls of the team").toString("base64"),
          folderId: folder.id,
          name: "calls.txt",
        });
        const late = await newcomer();
        const { end, id } = await d.run(d.runner, {
          routine: d.shared,
          steps: [
            () => looksUp("docs_search", { folder: null, query: "violet" }),
            () => makes(),
            async () => {
              await server.chat.setChannelPeople(
                { id: owner },
                {
                  id: d.channel,
                  people: [owner, d.actor, d.runner, d.writer, late],
                }
              );
              return says("The violet calls");
            },
          ],
        });
        expect(JSON.stringify(bodies[2]?.input)).toContain("calls of the team");
        expect(end).toMatchObject({
          reason: "revoked",
          status: "refused",
          text: null,
        });
        await expect(kept(d.channel)).resolves.toBe(0);
        await expect(d.thread(late, id)).resolves.toStrictEqual([]);
      }, 60_000);

      it("makes it again from the page as it is when that is edited meanwhile", async () => {
        const d = await desk("routine-edited");
        const { end } = await d.run(d.actor, {
          steps: [
            opensPage,
            () => makes({ format: "docx" }),
            async () => {
              await edit("three calls wait");
              return says("Seven calls");
            },
            opensPage,
            () => makes({ format: "docx" }),
            () => says("Three calls"),
          ],
        });
        expect(end).toMatchObject({ reason: null, status: "done" });
        await expect(kept(d.dm)).resolves.toBe(1);
        const [answer] = await d.said();
        const file = await opens(d.actor, answer?.attachments?.[0]?.id);
        await expect(
          extractFile("a.docx", file?.data ?? Buffer.alloc(0))
        ).resolves.toBe("Three calls");
      }, 60_000);

      it("leaves no file when the server stops while it writes, nor in a new attempt", async () => {
        const d = await desk("routine-stopped");
        let stopping: Promise<void> | undefined;
        const { end, id } = await d.run(d.actor, {
          steps: [
            () => makes(),
            () => {
              stopping = server.replies.stop();
              return says("The calls");
            },
          ],
        });
        await stopping;
        expect(end).toMatchObject({ status: "running", text: null });
        await start();
        // Only what happened to it.
        await expect(d.answered(id)).resolves.toMatchObject({
          status: "failed",
          text: routineFailureNote("interrupted"),
        });
        expect(bodies).toHaveLength(2);

        await server.replies.retry(d.actor, end?.id ?? "");
        await expect(d.answered(id)).resolves.toMatchObject({ text: "Done." });
        expect(bodies).toHaveLength(3);
        expect(names(bodies[2])).toStrictEqual([]);
        await expect(kept(d.dm)).resolves.toBe(0);
      }, 60_000);

      it.each([
        ["its person's room", { person: 0, team: 1024 ** 4 }, "dm"],
        ["the team's room", { person: 1024 ** 3, team: 0 }, "channel"],
      ] as const)(
        "says what it wrote, and doesn't fail, with %s full",
        async (_whose, room, place) => {
          const d = await desk(`routine-full-${place}`, room);
          const { end } = await (place === "dm"
            ? d.run(d.actor, { steps: sheet })
            : d.run(owner, { routine: d.shared, steps: sheet }));
          expect(end).toMatchObject({
            reason: null,
            status: "done",
            text: `${L("core.postgresMadeFiles.noRoom")}\n\n\`\`\`\ncall,days\n1,3\n\`\`\``,
          });
          await expect(kept(d[place])).resolves.toBe(0);
          expect(failures).toStrictEqual([]);
        },
        60_000
      );

      it("still ends without a word when it finds nothing new, but not once it called for the file", async () => {
        const d = await desk("routine-quiet");
        const quiet = await d.run(d.actor, {
          steps: [opensPage, () => says(QUIET)],
        });
        expect(names(bodies[1])).toContain(FILE_TOOL);
        expect(quiet.end).toMatchObject({
          reason: null,
          status: "done",
          text: null,
        });
        await expect(d.said()).resolves.toStrictEqual([]);
        await expect(kept(d.dm)).resolves.toBe(0);

        const { end } = await d.run(d.actor, {
          steps: [opensPage, () => makes(), () => says(QUIET)],
        });
        expect(end).toMatchObject({
          status: "done",
          text: "Here is the plan.",
        });
        await expect(kept(d.dm)).resolves.toBe(1);
      }, 60_000);

      it("says that there is no file, and that it runs again, when it can't be told which", async () => {
        const d = await desk("routine-unclear");
        const { end } = await d.run(d.actor, { steps: [unclear, unclear] });
        expect(end).toMatchObject({
          status: "done",
          text: `${L("shared.toolApprovals.noFile")} ${L("core.agentNotes.routineRunsAgain")}`,
        });
        await expect(kept(d.dm)).resolves.toBe(0);
      }, 60_000);
    });
  }
);
