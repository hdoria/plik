import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import JSZip from "jszip";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { AgentService, ReplyRequest } from "../src/core/ai/service";
import { agentChat } from "../src/core/postgres/agent-chat";
import { answerRpc } from "../src/core/postgres/server-messages";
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
      const interrupted = pending.find(
        (r) => r.work?.requestText === "interruption"
      );
      await server.replies.cancel(member, interrupted?.id ?? "");
      const stopped = await replies();
      expect(stopped.find((r) => r.id === interrupted?.id)?.status).toBe(
        "cancelled"
      );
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
    }, 60_000);
  }
);
