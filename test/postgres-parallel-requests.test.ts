import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import JSZip from "jszip";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { AgentService, ReplyRequest } from "../src/core/ai/service";
import { agentChat } from "../src/core/postgres/agent-chat";
import { DmSummaries } from "../src/core/postgres/dm-summaries";
import { PostgresMessageEdits } from "../src/core/postgres/message-edits";
import { answerRpc } from "../src/core/postgres/server-messages";
import { ThreadSummaries } from "../src/core/postgres/thread-summaries";
import { AGENT_EFFORTS } from "../src/shared/effort";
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

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "independent agent requests in PostgreSQL",
  () => {
    let root = "";
    const { member, owner } = FIXTURE;
    let pool: Pool;
    let server: ReturnType<typeof agentChat>;
    let conversationId: string;
    let installation: ReturnType<typeof loadProof>[number];
    let release: (() => void) | undefined;
    const firstRound = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: ReplyRequest[] = [];

    beforeAll(async () => {
      root = mkdtempSync(path.join(tmpdir(), "pg-parallel-requests-"));
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (!alpha) {
        throw new Error("Missing installation");
      }
      installation = alpha;
      pool = await startInstallation(alpha);
      const service: AgentService = {
        efforts: AGENT_EFFORTS,
        model: "test",
        reply: async (request, signal) => {
          calls.push(request);
          const last = request.input.at(-1)?.text;
          if (calls.length <= 3) {
            await Promise.race([
              firstRound,
              new Promise<void>((resolve) => {
                signal.addEventListener(
                  "abort",
                  () => {
                    resolve();
                  },
                  { once: true }
                );
              }),
            ]);
          }
          if ((request.reads?.length ?? 0) === 0 && last !== "interruption") {
            return {
              calls: [
                {
                  arguments: JSON.stringify({
                    format: "docx",
                    message: "Ready.",
                    name: "result",
                  }),
                  name: "make_file",
                },
              ],
              continuation: { callIds: ["call_file"], items: [] },
              cut: false,
              ok: true,
              text: "",
            };
          }
          return { cut: false, ok: true, text: last ?? "" };
        },
      };
      server = agentChat(pool, { revocations: revocationsOf(alpha), service });
      const agent = await server.agents.create(owner, {
        handle: "parallel",
        name: "Lia",
      });
      const dm = await server.agents.openDm(member, agent.id);
      conversationId = dm.id;
      await server.replies.stop();
    }, 300_000);

    afterAll(async () => {
      release?.();
      await server?.replies.stop();
      await pool?.end();
      if (root !== "" && existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      if (root !== "") {
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    it("keeps separate prompts, work rows, attachments and control for three queued requests", async () => {
      for (const text of ["coffee", "ice", "interruption"]) {
        // oxlint-disable-next-line no-await-in-loop -- preserve the order of successive sends
        await answerRpc(server.chat, { id: member }, "sendMessage", {
          conversationId,
          text,
        });
      }
      const replies = async () =>
        await server.replies.replies(member, conversationId);
      const pending = await replies();
      expect(
        pending
          .map((r) => r.work?.requestText ?? "")
          .toSorted((a, b) => a.localeCompare(b))
      ).toStrictEqual(["coffee", "ice", "interruption"]);
      expect(new Set(pending.map((r) => r.work?.batch)).size).toBe(1);
      expect(pending[0]?.work?.batch).toBeTruthy();
      await expect(
        answerRpc(server.chat, { id: member }, "sendMessage", {
          conversationId,
          text: "too many",
        })
      ).rejects.toMatchObject({ code: "busy" });
      const direction = {
        clientId: "direction-once",
        conversationId,
        mode: "steer",
        steerTo: pending.find((r) => r.work?.requestText === "coffee")?.id,
        text: "black cover",
      };
      await expect(
        answerRpc(server.chat, { id: owner }, "sendMessage", direction)
      ).rejects.toBeDefined();
      await expect(
        answerRpc(server.chat, { id: member }, "sendMessage", {
          ...direction,
          sharePersonalDocs: true,
        })
      ).rejects.toBeDefined();
      await server.replies.start();
      await vi.waitFor(
        () => {
          expect(calls).toHaveLength(3);
        },
        { timeout: 7000 }
      );
      expect(calls.map((r) => r.input.map((m) => m.text))).toStrictEqual(
        expect.arrayContaining([["coffee"], ["ice"], ["interruption"]])
      );
      await answerRpc(server.chat, { id: member }, "sendMessage", direction);
      await answerRpc(server.chat, { id: member }, "sendMessage", direction);
      const directed = await replies();
      expect(
        directed.find((r) => r.id === direction.steerTo)?.steer?.receipts
      ).toStrictEqual(["direction-once"]);
      const {
        rows: [sentDirection],
      } = await pool.query<{ id: string }>(
        "SELECT id FROM messages WHERE steer_reply_id = $1",
        [direction.steerTo]
      );
      expect(sentDirection).toBeDefined();
      const edits = new PostgresMessageEdits(
        pool,
        server.chat,
        () => {},
        server.replies
      );
      await expect(
        edits.edit(
          member,
          {
            messageId: sentDirection?.id ?? "",
            text: `${"n".repeat(1000)} then stop`,
          },
          Date.now()
        )
      ).rejects.toMatchObject({ code: "too-long" });
      const interrupted = pending.find(
        (r) => r.work?.requestText === "interruption"
      );
      await server.replies.cancel(member, interrupted?.id ?? "");
      const stopped = await replies();
      expect(stopped.find((r) => r.id === interrupted?.id)?.status).toBe(
        "cancelled"
      );
      await expect(
        edits.edit(
          member,
          {
            answerAgain: true,
            expectedAt: 0,
            messageId: sentDirection?.id ?? "",
            text: "A new direction",
          },
          Date.now()
        )
      ).rejects.toMatchObject({ code: "invalid" });
      release?.();
      await server.replies.idle();
      await server.chat.idle();
      expect(
        calls
          .filter((r) => r.input.some((m) => m.text === "black cover"))
          .map((r) => r.input.map((m) => m.text))
      ).toStrictEqual([
        ["coffee", "black cover"],
        ["coffee", "black cover"],
      ]);
      const out = await replies();
      expect(out.filter((r) => r.status === "done")).toHaveLength(2);
      const { rows } = await pool.query<{ data: Buffer; name: string }>(
        "SELECT name, data FROM message_attachments WHERE message_id = ANY($1) ORDER BY data",
        [out.flatMap((r) => r.answerId ?? [])]
      );
      expect(rows.map(({ name }) => name)).toStrictEqual([
        "result.docx",
        "result.docx",
      ]);
      const contents = await Promise.all(
        rows.map(async ({ data }) => {
          const zip = await JSZip.loadAsync(data);
          return (await zip.file("word/document.xml")?.async("string")) ?? "";
        })
      );
      expect(
        contents.filter(
          (xml) => xml.includes("black cover") && !xml.includes(">ice<")
        )
      ).toHaveLength(1);
      expect(
        contents.filter(
          (xml) => xml.includes(">ice<") && !xml.includes("black cover")
        )
      ).toHaveLength(1);
      await expect(
        answerRpc(server.chat, { id: member }, "sendMessage", {
          ...direction,
          clientId: "too-late",
        })
      ).rejects.toMatchObject({ code: "not-found" });
      await expect(
        answerRpc(server.chat, { id: member }, "sendMessage", direction)
      ).resolves.toBeUndefined();
      const summaries: ReplyRequest[] = [];
      const model: AgentService = {
        efforts: AGENT_EFFORTS,
        model: "summary-test",
        reply: async (request) => {
          summaries.push(request);
          return { cut: false, ok: true, text: "The poster requests." };
        },
      };
      await new DmSummaries(pool, server.chat, model).generate(
        member,
        conversationId
      );
      expect(summaries).toHaveLength(1);
      expect(summaries[0]?.input.map((turn) => turn.text)).toContain("coffee");
      expect(summaries[0]?.input.map((turn) => turn.text)).not.toContain(
        "black cover"
      );
      await expect(
        new ThreadSummaries(pool, model).summarize(
          member,
          sentDirection?.id ?? ""
        )
      ).rejects.toBeDefined();
      expect(summaries).toHaveLength(1);
    }, 60_000);

    it("preserves a request's context when an older cancelled request is retried during provider admission", async () => {
      await server.replies.stop();
      let resume: (() => void) | undefined;
      const parked = new Promise<void>((resolve) => {
        resume = resolve;
      });
      let context: string[] | undefined;
      let admitted: boolean | undefined;
      const fresh = agentChat(pool, {
        revocations: revocationsOf(installation),
        service: {
          efforts: AGENT_EFFORTS,
          model: "admission-test",
          reply: async (request) => {
            const text = request.input.at(-1)?.text ?? "";
            if (text === "new request") {
              context = request.input.map((turn) => turn.text);
              await parked;
              admitted = await request.still?.();
              if (admitted === false) {
                return { ok: false, reason: "unavailable", unsent: true };
              }
            }
            return { ok: true, cut: false, text: "Done." };
          },
        },
      });
      try {
        await fresh.replies.stop();
        const agent = await fresh.agents.create(owner, {
          handle: "racing",
          name: "Tom",
        });
        const dm = await fresh.agents.openDm(member, agent.id);
        const send = async (text: string) =>
          await fresh.chat.sendMessage(
            { id: member },
            { conversationId: dm.id, text }
          );
        const old = await send("old request");
        const [prior] = await fresh.replies.replies(member, dm.id);
        expect(prior?.requestId).toBe(old?.id);
        await fresh.replies.cancel(member, prior?.id ?? "");
        const next = await send("new request");
        await fresh.replies.start();
        await vi.waitFor(() => {
          expect(context).toStrictEqual(["old request", "new request"]);
        });
        await fresh.replies.retry(member, prior?.id ?? "");
        resume?.();
        await fresh.replies.idle();
        expect(admitted).toBeTruthy();
        const ended = await fresh.replies.replies(member, dm.id);
        expect(
          ended.find((reply) => reply.requestId === next?.id)?.status
        ).toBe("done");
      } finally {
        resume?.();
        await fresh.replies.stop();
      }
    }, 60_000);

    it("separates a retry and a new request created in the same millisecond", async () => {
      const prompts: string[][] = [];
      const fresh = agentChat(pool, {
        revocations: revocationsOf(installation),
        service: {
          efforts: AGENT_EFFORTS,
          model: "tied-requests-test",
          reply: async (request) => {
            prompts.push(request.input.map((turn) => turn.text));
            return { cut: false, ok: true, text: "Done." };
          },
        },
      });
      try {
        await fresh.replies.stop();
        const agent = await fresh.agents.create(owner, {
          handle: "tied-requests",
          name: "Ana",
        });
        const dm = await fresh.agents.openDm(member, agent.id);
        const send = async (text: string) =>
          await fresh.chat.sendMessage(
            { id: member },
            { conversationId: dm.id, text }
          );
        const old = await send("old request");
        const [prior] = await fresh.replies.replies(member, dm.id);
        expect(prior?.requestId).toBe(old?.id);
        await fresh.replies.cancel(member, prior?.id ?? "");
        await fresh.replies.retry(member, prior?.id ?? "");
        const next = await send("new request");
        const tiedAt = Date.now();
        await pool.query(
          "UPDATE agent_replies SET finished_at = $2 WHERE id = $1",
          [prior?.id, tiedAt - 1]
        );
        await pool.query(
          "UPDATE agent_replies SET created_at = $3 WHERE parent_reply_id = $1 OR request_id = $2",
          [prior?.id, next?.id, tiedAt]
        );

        await fresh.replies.start();
        await fresh.replies.idle();

        expect(
          prompts.find((prompt) => prompt.at(-1) === "new request")
        ).toStrictEqual(["new request"]);
        const ended = await fresh.replies.replies(member, dm.id);
        expect(
          ended.find((reply) => reply.requestId === next?.id)?.status
        ).toBe("done");
      } finally {
        await fresh.replies.stop();
      }
    }, 60_000);

    it("uses a direction accepted before a failed round is published", async () => {
      const turns: string[] = [];
      const fresh = agentChat(pool, {
        revocations: revocationsOf(installation),
        service: {
          efforts: AGENT_EFFORTS,
          model: "failed-round-test",
          reply: async (request) => {
            const text = request.input.at(-1)?.text ?? "";
            turns.push(text);
            return text === "Try again with tea."
              ? { cut: false, ok: true, text: "Tea is ready." }
              : { ok: false, reason: "unavailable" };
          },
        },
      });
      try {
        await fresh.replies.stop();
        const agent = await fresh.agents.create(owner, {
          handle: "failed-round",
          name: "Nina",
        });
        const { id } = await fresh.agents.openDm(member, agent.id);
        const sent = await fresh.chat.sendMessage(
          { id: member },
          { conversationId: id, text: "Make coffee." }
        );
        const pending = await fresh.replies.replies(member, id);
        const reply = pending.find((item) => item.requestId === sent?.id);
        const publish = fresh.chat.agentMessage.bind(fresh.chat);
        vi.spyOn(fresh.chat, "agentMessage").mockImplementationOnce(
          async (...args) => {
            await answerRpc(fresh.chat, { id: member }, "sendMessage", {
              clientId: "direction-before-failure",
              conversationId: id,
              mode: "steer",
              steerTo: reply?.id,
              text: "Try again with tea.",
            });
            return await publish(...args);
          }
        );
        await fresh.replies.start();
        await fresh.replies.idle();
        const ended = await fresh.replies.replies(member, id);
        expect(turns).toStrictEqual(["Make coffee.", "Try again with tea."]);
        expect(ended.find((item) => item.id === reply?.id)?.status).toBe(
          "done"
        );
      } finally {
        await fresh.replies.stop();
      }
    }, 60_000);

    it("never supplies a summary of parallel work to a request that already waits", async () => {
      await server.replies.stop();
      const prompts: ReplyRequest[] = [];
      const model: AgentService = {
        efforts: AGENT_EFFORTS,
        model: "recap-test",
        reply: async (request) => {
          prompts.push(request);
          return { cut: false, ok: true, text: "Earlier poster recap" };
        },
      };
      const fresh = agentChat(pool, {
        revocations: revocationsOf(installation),
        service: model,
      });
      try {
        await fresh.replies.stop();
        const agent = await fresh.agents.create(owner, {
          handle: "recaps",
          name: "Rui",
        });
        const { id } = await fresh.agents.openDm(member, agent.id);
        const send = async (text: string) =>
          await fresh.chat.sendMessage(
            { id: member },
            { conversationId: id, text }
          );
        const first = await send("older poster");
        const second = await send("new poster");
        const summaries = new DmSummaries(pool, fresh.chat, model);
        await expect(summaries.generate(member, id)).rejects.toBeDefined();
        expect(prompts).toHaveLength(0);
        const pending = await fresh.replies.replies(member, id);
        await fresh.replies.cancel(
          member,
          pending.find((r) => r.requestId === first?.id)?.id ?? ""
        );
        // The recap is now allowed to cover the earlier request, but was made after the new one had already been sent.
        await summaries.generate(member, id);
        expect(prompts[0]?.input.map((turn) => turn.text)).toStrictEqual([
          "older poster",
        ]);
        await fresh.replies.start();
        await fresh.replies.idle();
        expect(prompts[1]?.input.map((turn) => turn.text)).toStrictEqual([
          "new poster",
        ]);
        const finished = await fresh.replies.replies(member, id);
        expect(finished.find((r) => r.requestId === second?.id)?.status).toBe(
          "done"
        );
      } finally {
        await fresh.replies.stop();
      }
    }, 60_000);
  }
);
