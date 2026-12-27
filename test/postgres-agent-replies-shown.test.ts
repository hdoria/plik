// Which of a person's replies in a conversation come (docs/postgres-agents.md, "Which replies come"), on PostgreSQL: a
// conversation with more of them than an opening brings of its messages.
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { agentChat } from "../src/core/postgres/agent-chat";
import type { ChatDelivery } from "../src/core/postgres/chat";
import { OPENING_PAGE } from "../src/core/postgres/opening";
import { PostgresAgentPages } from "../src/server/postgres-agents";
import type { AgentReplyView } from "../src/shared/agents";
import { Gate } from "./helpers/gate";
import { seedOpening } from "./helpers/postgres-opening-fixture";
import type { Who } from "./helpers/postgres-opening-fixture";
import {
  cleanProof,
  connection,
  defaultRevocations,
  discardRevocations,
  loadProof,
  prepareProof,
  revocationsOf,
  startInstallation,
} from "./helpers/postgres-proof";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// For what a busy machine takes long to read from the database.
const PATIENT = { timeout: 10_000 };
// One an hour: the ones that don't come ended days ago.
const MORE = OPENING_PAGE + 30;

interface Reply {
  agent?: string;
  // When its message asked for it.
  at: number;
  ended?: number | null;
  id: string;
  parent?: string;
  picked?: "auto" | "choosing" | "lead";
  reason?: string;
  // The message, when it isn't its own.
  request?: string;
  status?: string;
  where?: string;
  who?: Who;
}

const ids = (replies: AgentReplyView[]): string[] => replies.map((r) => r.id);
// The latest runs, the newest first.
const latest = (count: number, prefix = "run"): string[] =>
  Array.from({ length: count }, (_, i) => `${prefix}-${i + 1}`);

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a conversation with more replies than come, on PostgreSQL",
  () => {
    let root = "";
    let admin: Pool;
    let app: Pool;
    let server: ReturnType<typeof agentChat>;
    let now = 0;
    const heard: ChatDelivery[] = [];

    const replied = async ({
      agent = "scribe",
      at,
      ended = at + MINUTE,
      id,
      parent,
      picked,
      reason,
      request = `ask-${id}`,
      status = "done",
      where = "general",
      who = "owner",
    }: Reply): Promise<void> => {
      await admin.query(
        `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at)
         VALUES ($1, $4, 'person', $2, 'Look', $3) ON CONFLICT DO NOTHING`,
        [request, who, at, where]
      );
      const values = [id, agent, request, who, status, reason, parent, picked];
      await admin.query(
        `INSERT INTO agent_replies (id, agent_id, conversation_id, request_id, requested_by, status, reason, parent_reply_id, picked, created_at, finished_at)
         VALUES ($1, $2, $11, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [...values, at, ended, where]
      );
    };
    // A routine's, one an hour until now: `run`-1 is the newest.
    const ran = async (
      count: number,
      { agent = "scribe", prefix = "run", who = "owner" } = {}
    ): Promise<void> => {
      await admin.query(
        `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at)
         SELECT $1 || '-ask-' || i, 'general', 'routine', 'daily', 'Look', $2::bigint - i * $3::bigint FROM generate_series(1, $4::int) i`,
        [prefix, now, HOUR, count]
      );
      await admin.query(
        `INSERT INTO agent_replies (id, agent_id, conversation_id, request_id, requested_by, status, created_at, finished_at)
         SELECT $1 || '-' || i, $5, 'general', $1 || '-ask-' || i, $6, 'done', $2::bigint - i * $3::bigint, $2::bigint - i * $3::bigint + 1000 FROM generate_series(1, $4::int) i`,
        [prefix, now, HOUR, count, agent, who]
      );
    };
    // Each waits for its decision for as long as `lasts`.
    const proposed = async (
      replies: string[],
      status: string,
      lasts: number,
      decided: number | null = null
    ): Promise<void> => {
      await admin.query(
        `INSERT INTO tool_approvals (id, reply_id, agent_id, conversation_id, requested_by, tool, args, status, created_at, expires_at, decided_at)
         SELECT 'proposal-' || id, id, agent_id, conversation_id, requested_by, 'create_task', '{"title": "Call Ana", "notes": ""}', $2, created_at, created_at + $3, $4 FROM agent_replies WHERE id = ANY ($1)`,
        [replies, status, lasts, decided]
      );
    };
    const shown = async (
      who: Who = "owner",
      where = "general"
    ): Promise<AgentReplyView[]> => await server.replies.replies(who, where);

    beforeAll(async () => {
      root = path.join(
        mkdtempSync(path.join(tmpdir(), "pg-replies-shown-")),
        "proof"
      );
      mkdirSync(root);
      await prepareProof(root);
      const [alpha] = loadProof(root);
      if (alpha === undefined) {
        throw new Error("An installation is needed");
      }
      admin = new Pool(connection(alpha, "admin"));
      admin.on("error", () => {});
      app = await startInstallation(alpha);
      await seedOpening(admin, 7);
      server = agentChat(app, {
        deliver: (out) => {
          heard.push(...out);
        },
        revocations: revocationsOf(alpha),
      });
    }, 300_000);

    beforeEach(async () => {
      await admin.query("DELETE FROM messages");
      await admin.query("UPDATE people SET access = NULL");
      heard.length = 0;
      now = Date.now();
    });

    afterAll(async () => {
      await app?.end();
      await admin?.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      if (root !== "") {
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    it("brings the latest ones, the newest first, and the same with the news of a change", async () => {
      await ran(MORE);
      const replies = await shown();
      expect(ids(replies)).toStrictEqual(latest(OPENING_PAGE));
      const pages = new PostgresAgentPages(app, {
        ...server,
        log: vi.fn<() => void>(),
      });
      pages.changed("owner", "general");
      await vi.waitFor(() => {
        expect(heard).toStrictEqual([
          {
            event: {
              conversationId: "general",
              replies,
              type: "agent_replies",
            },
            to: "owner",
          },
        ]);
      });
    });

    // The next read by `pages` says when it found something, and waits with it until it is let go.
    const holding = () => {
      const pages = new PostgresAgentPages(app, {
        ...server,
        log: vi.fn<() => void>(),
      });
      const real = server.replies.replies.bind(server.replies);
      const end = new Gate();
      const found = new Gate();
      const read = vi
        .spyOn(server.replies, "replies")
        .mockImplementationOnce(async (who, where) => {
          const replies = await real(who, where);
          found.open();
          await end.passed();
          return replies;
        });
      onTestFinished(() => {
        read.mockRestore();
      });
      return { end, found, pages, read };
    };

    it("reads once more for all that changed during a read, with how it ended", async () => {
      await replied({ at: now, ended: null, id: "asked", status: "pending" });
      const { end, found, pages, read } = holding();
      pages.changed("owner", "general");
      await found.passed();
      for (const status of ["running", "pending", "running", "done"]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one change after the other
        await admin.query(
          "UPDATE agent_replies SET status = $1, finished_at = $2 WHERE id = 'asked'",
          [status, status === "done" ? now : null]
        );
        pages.changed("owner", "general");
      }
      end.open();
      await vi.waitFor(() => {
        expect(heard).toHaveLength(1);
      }, PATIENT);
      await server.chat.idle();
      expect(read).toHaveBeenCalledTimes(2);
      const replies = await shown();
      expect(replies).toMatchObject([{ id: "asked", status: "done" }]);
      expect(heard).toStrictEqual([
        {
          event: { conversationId: "general", replies, type: "agent_replies" },
          to: "owner",
        },
      ]);
    }, 30_000);

    it("checks who reads the conversation at each read, so whoever lost it meanwhile hears nothing", async () => {
      await replied({ at: now, id: "before", who: "member" });
      const { end, found, pages, read } = holding();
      pages.changed("member", "general");
      await found.passed();
      await admin.query(
        `UPDATE people SET access = '{"mode": "picked", "sectors": [], "agents": ["scribe"], "channels": ["ops"]}' WHERE id = 'member'`
      );
      pages.changed("member", "general");
      pages.changed("member", "general");
      end.open();
      await vi.waitFor(() => {
        expect(read).toHaveBeenCalledTimes(2);
      }, PATIENT);
      await expect(read.mock.results[1]?.value).rejects.toMatchObject({
        code: "not-found",
      });
      // Back in, they hear what is there now, and nothing from before.
      await admin.query("UPDATE people SET access = NULL WHERE id = 'member'");
      await replied({ at: now + 1, id: "after", who: "member" });
      pages.changed("member", "general");
      await vi.waitFor(() => {
        expect(heard).not.toHaveLength(0);
      }, PATIENT);
      await server.chat.idle();
      expect(read).toHaveBeenCalledTimes(3);
      expect(heard).toMatchObject([
        {
          event: { replies: [{ id: "after" }, { id: "before" }] },
          to: "member",
        },
      ]);
    }, 30_000);

    it("brings one that goes on, however old, and how it ended once it does", async () => {
      await ran(MORE);
      const at = now - 200 * HOUR;
      await replied({ at, ended: null, id: "waits", status: "pending" });
      await replied({ at: at - 1, ended: null, id: "goes", status: "running" });
      expect(ids(await shown())).toStrictEqual([
        ...latest(OPENING_PAGE),
        "waits",
        "goes",
      ]);
      await admin.query(
        `UPDATE agent_replies SET status = CASE id WHEN 'goes' THEN 'done' ELSE 'cancelled' END, finished_at = $1 WHERE id IN ('goes', 'waits')`,
        [now]
      );
      const replies = await shown();
      expect(replies.slice(OPENING_PAGE)).toMatchObject([
        { id: "waits", status: "cancelled" },
        { id: "goes", status: "done" },
      ]);
    });

    it("brings what waits for a decision and, for a day, how it ended, with a hundred newer ones decided long ago", async () => {
      await ran(MORE);
      await proposed(latest(MORE), "done", HOUR, now - 3 * DAY);
      const at = now - 200 * HOUR;
      await replied({ at, id: "asks" });
      await replied({ at: at - 1, id: "waiting" });
      await replied({ at: at - 2, id: "decided" });
      await replied({ at: at - 3, id: "expired" });
      await proposed(["waiting"], "pending", 201 * HOUR);
      await proposed(["decided"], "refused", 201 * HOUR, now - MINUTE);
      await proposed(["expired"], "pending", 199 * HOUR);
      await replied({ at: at - 4, id: "answered" });
      await admin.query(
        `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at)
         SELECT 'question-' || id, 'general', 'agent', 'scribe', 'Which one?', created_at FROM agent_replies WHERE id IN ('asks', 'answered')`
      );
      await admin.query(
        `INSERT INTO agent_questions (id, reply_id, agent_id, conversation_id, requested_by, message_id, question, status, created_at, expires_at, closed_at)
         SELECT 'question-' || id, id, agent_id, conversation_id, requested_by, 'question-' || id, 'Which one?',
                CASE id WHEN 'asks' THEN 'open' ELSE 'answered' END, created_at, $1, CASE id WHEN 'answered' THEN $2::bigint END
           FROM agent_replies WHERE id IN ('asks', 'answered')`,
        [now + HOUR, now]
      );
      const replies = await shown();
      expect(ids(replies).slice(0, OPENING_PAGE)).toStrictEqual(
        latest(OPENING_PAGE)
      );
      expect(replies.slice(OPENING_PAGE)).toMatchObject([
        { id: "asks", question: { status: "open" } },
        { id: "waiting", proposal: { status: "pending" } },
        { id: "decided", proposal: { status: "refused" } },
        { id: "expired", proposal: { status: "expired" } },
        { id: "answered", question: { status: "answered" } },
      ]);
    });

    it("brings the last ones that proposed something, whose card stays until it is closed", async () => {
      await ran(MORE);
      const at = now - 300 * HOUR;
      await replied({ at, id: "last" });
      await replied({ at: at - 1, id: "before" });
      await proposed(["last", "before"], "done", DAY, at + HOUR);
      const replies = await shown();
      expect(replies.slice(OPENING_PAGE)).toMatchObject([
        { id: "last", proposal: { status: "done" } },
        { id: "before", proposal: { status: "done" } },
      ]);
    });

    it("brings those of every agent the latest message called, to try each again", async () => {
      const failed = { reason: "network", request: "both", status: "failed" };
      const at = now - 200 * HOUR;
      await replied({ ...failed, at, id: "one" });
      await replied({ ...failed, agent: "planner", at, id: "other" });
      await ran(MORE);
      expect(ids(await shown())).toStrictEqual(latest(OPENING_PAGE));
      await replied({ ...failed, at: now, id: "again", parent: "one" });
      expect(ids(await shown())).toStrictEqual([
        "again",
        ...latest(OPENING_PAGE - 1),
        "other",
      ]);
    });

    it("gives no place to an agent this person doesn't see, nor brings anyone else's", async () => {
      const unseen = { agent: "planner", at: now, who: "member" } as const;
      await ran(MORE, { who: "member" });
      await ran(MORE, { agent: "planner", prefix: "unseen", who: "member" });
      await replied({ ...unseen, ended: null, id: "goes", status: "running" });
      await replied({ ...unseen, id: "waits" });
      await proposed(["waits"], "pending", HOUR);
      // An old message called both: what waits on one of them tells nothing once they don't see it.
      const both = {
        at: now - 200 * HOUR,
        request: "both",
        who: "member",
      } as const;
      await replied({ ...both, id: "seen" });
      await replied({ ...both, agent: "planner", id: "beside" });
      await proposed(["beside"], "pending", 201 * HOUR);
      await replied({ at: now, id: "owner's" });
      await replied({ at: now, id: "own", where: "dm-member", who: "member" });
      expect(ids(await shown("member"))).toStrictEqual(
        expect.arrayContaining(["goes", "waits", "run-1", "unseen-1"])
      );
      await admin.query(
        `UPDATE people SET access = '{"mode": "picked", "sectors": [], "agents": ["scribe"], "channels": ["general"]}' WHERE id = 'member'`
      );
      expect(ids(await shown("member"))).toStrictEqual(latest(OPENING_PAGE));
      // But for a choice still being made, which doesn't say whom it holds.
      await replied({
        ...unseen,
        ended: null,
        id: "choice",
        picked: "choosing",
        status: "running",
      });
      const [choice, ...others] = await shown("member");
      expect(choice).toMatchObject({ agentId: "", id: "choice" });
      expect(others).toHaveLength(OPENING_PAGE - 1);
      expect(ids(await shown())).toStrictEqual(["owner's"]);
      await expect(shown("admin")).resolves.toStrictEqual([]);
      await expect(shown("admin", "ops")).rejects.toMatchObject({
        code: "not-found",
      });
    });

    it("doesn't count what a lead had nothing to say to, nor one that was tried again", async () => {
      await ran(MORE);
      await replied({ at: now, id: "nothing", picked: "lead" });
      const failed = { reason: "network", status: "failed" };
      await replied({ ...failed, at: now, id: "first" });
      await replied({
        at: now,
        id: "second",
        parent: "first",
        request: "ask-first",
      });
      expect(ids(await shown())).toStrictEqual([
        "second",
        ...latest(OPENING_PAGE - 1),
      ]);
    });
  }
);
