// What an agent proposed in a channel, once it is taken out of there or another answers in its place
// (src/core/postgres/proposal-standing.ts): what nobody could approve any more ends with the change, as when the agent
// is archived, and what still could goes on. And what waits that nobody could approve for now, for whatever reason: its
// card says so, by the rule of the approval itself (proposal-approval.ts), and offers it again once it can. Through
// signed-in pages; the AI service is the test's own: nothing reaches the network. Real PostgreSQL in Docker: only with
// POSTGRES_PROOF=1.

/* oxlint-disable no-await-in-loop -- one installation is shared: its steps go in order */
import { AsyncLocalStorage } from "node:async_hooks";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { Client, Pool } from "pg";
import type { PoolClient } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { CHANNEL_NAMES_LOCK } from "../src/core/postgres/channels";
import { openAiService } from "../src/core/postgres/openai-responses";
import type { Transport } from "../src/core/postgres/openai-responses";
import { canApprove } from "../src/core/postgres/tool-approvals";
import { transaction } from "../src/core/postgres/transaction";
import { serveChannels } from "../src/server/postgres-channels";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { MEMBER_DEFAULTS } from "../src/shared/administration";
import type { Permission } from "../src/shared/administration";
import type { AgentReplyView } from "../src/shared/agents";
import { L } from "../src/shared/lang";
import type { ToolProposalView } from "../src/shared/tool-approvals";
import type { Agent, Conversation, Inbox, Person } from "../src/shared/types";
import { openPage, waitFor } from "./helpers/postgres-page";
import type { Page } from "./helpers/postgres-page";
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

const person = (id: string, name: string, role: Person["role"]): Person => ({
  about: "",
  id,
  name,
  role,
});
const owner = person(FIXTURE.owner, "Ana", "owner");
const admin = person("person-admin", "Caio", "admin");
const member = person(FIXTURE.member, "Bia", "member");
const PEOPLE = new Map([owner, admin, member].map((p) => [p.id, p]));

const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "ok";
};

const answers = async (
  boss: Page,
  id: string,
  how: NonNullable<Conversation["answers"]> | Agent
): Promise<void> => {
  await boss.call(
    "setChannelAnswers",
    typeof how === "string"
      ? { answers: how, id }
      : { agentId: how.id, answers: "lead", id }
  );
};
const members = async (
  boss: Page,
  id: string,
  ...agents: Agent[]
): Promise<void> => {
  await boss.call("setChannelMembers", {
    agentIds: agents.map((a) => a.id),
    id,
  });
};

// The card of that proposal, as whoever asked reads it.
const card = async (
  page: Page,
  conversationId: string,
  id: string
): Promise<ToolProposalView | undefined> => {
  const views = await page.call<AgentReplyView[]>("agentReplies", {
    conversationId,
  });
  return views.find((v) => v.proposal?.id === id)?.proposal;
};
// How that proposal's card stands, over the field and in "For you": whether each offers its approval.
const HELD = ["held", "held"];
const LEFT_OUT = ["held", "gone"];
const GONE = ["gone", "gone"];
const OFFERED = ["offered", "offered"];
const stands = async (
  page: Page,
  conversationId: string,
  id: string
): Promise<string[]> => {
  const views = await page.call<AgentReplyView[]>("agentReplies", {
    conversationId,
  });
  const { toolProposals = [] } = await page.call<Inbox>("inbox", {});
  const cards = [views, toolProposals].map((all) =>
    all.find((one) => one.proposal?.id === id)
  );
  return cards.map((one) => {
    if (one?.proposal?.status !== "pending") {
      return "gone";
    }
    // Never inside the proposal: a phone app shows none with something it doesn't know in it.
    expect(one.proposal).not.toHaveProperty("approvalUnavailable");
    return one.approvalUnavailable === true ? "held" : "offered";
  });
};
// The read being counted, over every query that comes of it. What else goes on in the server isn't its own: a page hears
// of an answer from a read that nothing waits for, which may still be going.
const reading = new AsyncLocalStorage<symbol | undefined>();
let counted: symbol | undefined;
// How many queries this read takes, whether it asks the server or a page does.
const queries = async (read: () => Promise<unknown>): Promise<number> => {
  const own = Symbol("read");
  let asked = 0;
  const ask: unknown = Reflect.get(Client.prototype, "query");
  if (typeof ask !== "function") {
    throw new TypeError("Nothing asks the database");
  }
  const counting = new Proxy(ask, {
    apply: (query, client, args: unknown[]): unknown => {
      if (reading.getStore() === own) {
        asked += 1;
      }
      return Reflect.apply(query, client, args);
    },
  });
  Reflect.set(Client.prototype, "query", counting);
  counted = own;
  try {
    await reading.run(own, read);
    return asked;
  } finally {
    counted = undefined;
    Reflect.set(Client.prototype, "query", ask);
  }
};
const approve = async (page: Page, id: string): Promise<string> =>
  await refusal(page.call("decideApproval", { decision: "approved", id }));

// Whoever the AI names when it chooses who answers. Asked anything else, it proposes a channel of a new name.
const line = { choice: "", serial: 0 };
const transport: Transport = async (_url, { body }) => {
  const said = JSON.stringify({ agent: line.choice, why: "cuida disso" });
  const choice = {
    content: [{ text: said, type: "output_text" }],
    type: "message",
  };
  line.serial += 1;
  const proposing = {
    arguments: JSON.stringify({ name: `plano-${line.serial}`, topic: null }),
    call_id: `call_${line.serial}`,
    name: "create_channel",
    type: "function_call",
  };
  return {
    json: async () =>
      await Promise.resolve({
        output: [
          body.includes("You decide which AI agent") ? choice : proposing,
        ],
        status: "completed",
      }),
    status: 200,
  };
};

const PENDING = {
  channel_id: null,
  decided: false,
  decided_by: null,
  status: "pending",
};
const SOME: unknown = expect.any(String);
const ANY: unknown = expect.anything();
const REVOKED = { ...PENDING, decided: true, status: "revoked" };

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "what an agent proposed in a channel it no longer answers in",
  () => {
    let alpha: ProofInstallation;
    let root = "";
    let sql: Pool;
    let pool: Pool;
    let base = "";
    let serial = 0;
    const open: Page[] = [];
    const running: { http: Server; pages: PostgresChatPages }[] = [];

    // Signed-in pages over that database, as one more server of the installation.
    const serve = async (): Promise<string> => {
      const service = openAiService(
        { TUCANO_OPENAI_API_KEY: "fixture-ai-key-that-opens-nothing-1234" },
        transport
      );
      if (service === undefined) {
        throw new Error("No such model");
      }
      const pages = new PostgresChatPages(pool, revocationsOf(alpha), {
        agents: { limits: { timeoutMs: 30_000 }, service },
        installation: { name: "Pomar" },
        log: () => {},
      });
      serveChannels(pages, pool);
      await pages.start();
      const http = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const who = PEOPLE.get(String(req.headers["x-person"]));
        if (who === undefined || !pages.handles(url.pathname)) {
          res.writeHead(401).end();
          return;
        }
        // What a page asks while a read is counted is that read: nothing else asks meanwhile.
        reading.run(counted, () => {
          pages.handle(req, res, url, who);
        });
      });
      http.listen(0, "127.0.0.1");
      await once(http, "listening");
      running.push({ http, pages });
      // oxlint-disable-next-line no-unsafe-type-assertion -- it listens on a port, never on a pipe
      const { port } = http.address() as AddressInfo;
      return `http://127.0.0.1:${port}`;
    };
    const pageOf = async (who: Person, at = base): Promise<Page> => {
      const page = await openPage(at, { "x-person": who.id });
      open.push(page);
      return page;
    };
    const settle = async (): Promise<void> => {
      for (const { pages } of running) {
        await pages.replies.idle();
        await pages.chat.idle();
      }
    };

    const make = async (boss: Page): Promise<Agent> => {
      serial += 1;
      return await boss.call<Agent>("createAgent", {
        handle: `guide-${serial}`,
        name: `Guide ${serial}`,
      });
    };
    // A new open channel with those agents. The first leads it, unless `how` says otherwise.
    const room = async (
      boss: Page,
      agents: Agent[],
      how: "auto" | "lead" | null = "lead"
    ): Promise<string> => {
      serial += 1;
      const id = await boss.call<string>("createChannel", {
        agentIds: agents.map((a) => a.id),
        name: `room-${serial}`,
      });
      const [first] = agents;
      if (how !== null && first !== undefined) {
        await answers(boss, id, how === "lead" ? first : how);
      }
      return id;
    };
    // What the answer to that message proposed, waiting for whoever wrote it.
    const proposed = async (
      page: Page,
      conversationId: string,
      text: string
    ): Promise<string> => {
      const { rows: had } = await sql.query<{ id: string }>(
        "SELECT id FROM tool_approvals"
      );
      await page.call("sendMessage", { conversationId, text });
      await settle();
      const { rows } = await sql.query<{ id: string }>(
        "SELECT id FROM tool_approvals WHERE conversation_id = $1 AND status = 'pending' AND id <> ALL($2)",
        [conversationId, had.map((r) => r.id)]
      );
      const [one] = rows;
      if (one === undefined || rows.length > 1) {
        throw new Error(`${rows.length} proposals`);
      }
      return one.id;
    };
    const stored = async (id: string) => {
      const { rows } = await sql.query<{
        channel_id: string | null;
        decided: boolean;
        decided_by: string | null;
        status: string;
      }>(
        "SELECT channel_id, decided_at IS NOT NULL AS decided, decided_by, status FROM tool_approvals WHERE id = $1",
        [id]
      );
      return rows[0];
    };
    const ends = async (ids: string[]) =>
      await Promise.all(ids.map(async (id) => await stored(id)));
    // It could still be approved, and it makes its channel.
    const approved = async (page: Page, id: string): Promise<void> => {
      await expect(stored(id)).resolves.toStrictEqual(PENDING);
      await expect(approve(page, id)).resolves.toBe("ok");
      await expect(stored(id)).resolves.toMatchObject({
        channel_id: SOME,
        status: "done",
      });
    };
    const channels = async (): Promise<number> => {
      const { rows } = await sql.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM conversations WHERE name LIKE 'plano-%'"
      );
      return rows[0]?.n ?? 0;
    };
    // What every member may do from then on.
    const allowed = async (...permissions: Permission[]): Promise<void> => {
      await sql.query("UPDATE member_permissions SET permissions = $1", [
        permissions,
      ]);
    };
    // Everyone but the owner away, or back.
    const alone = async (on: boolean): Promise<void> => {
      await sql.query("UPDATE people SET suspended_at = $2 WHERE id <> $1", [
        owner.id,
        on ? 1 : null,
      ]);
    };

    // So many things in the database wait for another to end.
    const waiting = async (many: number): Promise<void> => {
      await waitFor(
        `${many} waiting`,
        async () => {
          const { rowCount } = await sql.query(
            "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
          );
          return (rowCount ?? 0) >= many;
        },
        // Less than a test may take, so what it holds is let go even when nothing waits.
        3000
      );
    };
    // With what `hold` takes in the database, until `meanwhile` is done with it.
    const holding = async <T>(
      hold: (c: PoolClient) => Promise<unknown>,
      meanwhile: () => Promise<T>
    ): Promise<T> => {
      const c = await sql.connect();
      try {
        await c.query("BEGIN");
        await hold(c);
        return await meanwhile();
      } finally {
        await c.query("ROLLBACK");
        c.release();
      }
    };

    beforeAll(async () => {
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-left-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("An installation is needed");
      }
      alpha = first;
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
      await sql.query(
        "INSERT INTO people (id, name, role, created_at) VALUES ($1, $2, $3, 1)",
        [admin.id, admin.name, admin.role]
      );
      pool = await startInstallation(alpha);
      base = await serve();
    }, 300_000);

    afterEach(async () => {
      await alone(false);
      await allowed(...MEMBER_DEFAULTS);
      await sql.query("UPDATE people SET access = NULL");
      await settle();
      for (const page of open.splice(0)) {
        page.close();
      }
    });

    afterAll(async () => {
      for (const { http, pages } of running) {
        await pages.stop();
        http.closeAllConnections();
        http.close();
      }
      await pool?.end();
      await sql?.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      discardRevocations(defaultRevocations(root));
    }, 120_000);

    it("ends with the agent out of the channel, as with one archived, and only whoever asked hears", async () => {
      const boss = await pageOf(owner);
      const caio = await pageOf(admin);
      const bia = await pageOf(member);
      const [gone, archived] = [await make(boss), await make(boss)];
      const id = await room(boss, [gone]);
      const other = await room(boss, [archived]);
      const one = await proposed(bia, id, "Abre um canal?");
      const two = await proposed(bia, other, "Abre outro?");
      await expect(card(bia, id, one)).resolves.toMatchObject({
        editable: ANY,
        status: "pending",
      });
      const before = await channels();
      const heard = [boss, caio, bia].map((page) => page.events().length);

      await members(boss, id);
      await expect(stored(one)).resolves.toStrictEqual(REVOKED);
      const news = (page: Page, at: number) =>
        page
          .events()
          .slice(heard[at])
          .filter((e) => e.type === "agent_replies" && e.conversationId === id);
      await waitFor("the news", () => news(bia, 2).length > 0);
      expect(news(bia, 2)).toMatchObject([
        {
          conversationId: id,
          replies: [{ proposal: { id: one, status: "revoked" } }],
        },
      ]);
      // Its buttons go, with nothing left to edit.
      const seen = await card(bia, id, one);
      expect(seen).toMatchObject({ status: "revoked" });
      expect(seen).not.toHaveProperty("editable");
      await settle();
      for (const [at, page] of [boss, caio].entries()) {
        expect(news(page, at)).toStrictEqual([]);
        expect(JSON.stringify(page.events().slice(heard[at]))).not.toContain(
          one
        );
      }

      // The same end as with the agent archived.
      await expect(stored(two)).resolves.toStrictEqual(PENDING);
      await boss.call("archiveAgent", { archived: true, id: archived.id });
      await expect(stored(two)).resolves.toStrictEqual(await stored(one));

      // Back in the channel, it stays closed: nothing is made.
      await members(boss, id, gone);
      await answers(boss, id, gone);
      await expect(approve(bia, one)).resolves.toBe(
        L("core.toolApprovals.decided")
      );
      await expect(channels()).resolves.toBe(before);
    });

    it("ends as expired what was past its time", async () => {
      const boss = await pageOf(owner);
      const bia = await pageOf(member);
      const gone = await make(boss);
      const id = await room(boss, [gone]);
      const late = await proposed(bia, id, "Abre um canal?");
      await sql.query(
        "UPDATE tool_approvals SET expires_at = created_at + 1 WHERE id = $1",
        [late]
      );
      await members(boss, id);
      await expect(stored(late)).resolves.toStrictEqual({
        ...REVOKED,
        status: "expired",
      });
    });

    it("ends what the AI's choice, or the only agent of someone alone, proposed", async () => {
      const boss = await pageOf(owner);
      const [stays, gone] = [await make(boss), await make(boss)];
      let id = await room(boss, [stays, gone], "auto");
      line.choice = gone.handle;
      const chosen = await proposed(boss, id, "Abre um canal?");
      await members(boss, id, stays);
      await expect(stored(chosen)).resolves.toStrictEqual(REVOKED);

      await alone(true);
      id = await room(boss, [gone], null);
      const only = await proposed(boss, id, "Abre um canal?");
      // Nobody leaves when another comes, and who answers from then on is still to be chosen.
      await members(boss, id, gone, stays);
      await expect(stored(only)).resolves.toStrictEqual(PENDING);
      await members(boss, id, gone);
      await members(boss, id);
      await expect(stored(only)).resolves.toStrictEqual(REVOKED);
    });

    // Nobody chose who answers: only the one agent of someone alone does, and it proposed while that held.
    const heldBy: [
      why: string,
      come: (at: { boss: Page; first: Agent; id: string }) => Promise<Agent[]>,
    ][] = [
      [
        "a second agent came",
        async ({ boss, first, id }) => {
          const second = await make(boss);
          await members(boss, id, first, second);
          return [second];
        },
      ],
      [
        "someone else came",
        async () => {
          await alone(false);
          return await Promise.resolve([]);
        },
      ],
    ];

    it.each(heldBy)(
      "ends what the only agent proposed once it leaves, though %s before",
      async (_why, come) => {
        const boss = await pageOf(owner);
        const first = await make(boss);
        await alone(true);
        const id = await room(boss, [first], null);
        const one = await proposed(boss, id, "Abre um canal?");
        const named = await proposed(
          boss,
          id,
          `@${first.handle} abre um canal?`
        );
        const stay = await come({ boss, first, id });
        // It may still be given back: nothing is over yet.
        await expect(stored(one)).resolves.toStrictEqual(PENDING);
        await members(boss, id, ...stay);
        await expect(stored(one)).resolves.toStrictEqual(REVOKED);
        await approved(boss, named);
      }
    );

    it("ends what the only agent proposed once, of two, the other is chosen, and not when it is", async () => {
      const boss = await pageOf(owner);
      const [first, second] = [await make(boss), await make(boss)];
      await alone(true);
      const both = async (): Promise<{ id: string; one: string }> => {
        const id = await room(boss, [first], null);
        const one = await proposed(boss, id, "Abre um canal?");
        await members(boss, id, first, second);
        return { id, one };
      };
      const lost = await both();
      await answers(boss, lost.id, second);
      await expect(stored(lost.one)).resolves.toStrictEqual(REVOKED);
      const kept = await both();
      await answers(boss, kept.id, first);
      await approved(boss, kept.one);
    });

    it("leaves what may still be approved: called with an @, elsewhere, or by another agent", async () => {
      const boss = await pageOf(owner);
      const bia = await pageOf(member);
      const [stays, gone] = [await make(boss), await make(boss)];
      const id = await room(boss, [stays, gone], "auto");
      const other = await room(boss, [gone]);
      const dm = await bia.call<string>("openDm", { agentId: gone.id });
      line.choice = stays.handle;
      const kept = [
        await proposed(bia, id, `@${gone.handle} abre um canal?`),
        await proposed(bia, id, "E o outro?"),
        await proposed(bia, other, "Abre um canal?"),
        await proposed(bia, dm, "Abre um canal?"),
      ];
      line.choice = gone.handle;
      const over = await proposed(bia, id, "E mais um?");
      await members(boss, id, stays);
      await expect(stored(over)).resolves.toStrictEqual(REVOKED);
      for (const one of kept) {
        await approved(bia, one);
      }
    });

    it("leaves what was decided, and what is running, as it is", async () => {
      const boss = await pageOf(owner);
      const bia = await pageOf(member);
      const gone = await make(boss);
      const id = await room(boss, [gone]);
      const refused = await proposed(bia, id, "Abre um canal?");
      await bia.call("decideApproval", { decision: "refused", id: refused });
      const done = await proposed(bia, id, "E outro?");
      await approved(bia, done);
      const runs = await proposed(bia, id, "E mais um?");
      await sql.query(
        "UPDATE tool_approvals SET status = 'running', decided_at = 7, decided_by = requested_by WHERE id = $1",
        [runs]
      );
      const rows = async () => {
        const all = await sql.query<Record<string, unknown>>(
          "SELECT * FROM tool_approvals WHERE conversation_id = $1 ORDER BY id",
          [id]
        );
        return all.rows;
      };
      const before = await rows();
      await members(boss, id);
      await expect(rows()).resolves.toStrictEqual(before);
      await sql.query("DELETE FROM tool_approvals WHERE id = $1", [runs]);
    });

    it("leaves what somebody may approve once their role calls agents again", async () => {
      const boss = await pageOf(owner);
      const bia = await pageOf(member);
      const gone = await make(boss);
      const id = await room(boss, [gone]);
      const one = await proposed(bia, id, `@${gone.handle} abre um canal?`);
      await allowed("post");
      await members(boss, id);
      await expect(stored(one)).resolves.toStrictEqual(PENDING);
      await allowed(...MEMBER_DEFAULTS);
      await approved(bia, one);
    });

    it("ends what the lead proposed once another answers there, or nobody", async () => {
      const boss = await pageOf(owner);
      const bia = await pageOf(member);
      const [lead, next] = [await make(boss), await make(boss)];
      const id = await room(boss, [lead, next]);
      const led = await proposed(bia, id, "Abre um canal?");
      const named = await proposed(bia, id, `@${lead.handle} abre um canal?`);
      await answers(boss, id, next);
      await expect(stored(led)).resolves.toStrictEqual(REVOKED);
      const second = await proposed(bia, id, "E agora?");
      await answers(boss, id, "mention");
      await expect(stored(second)).resolves.toStrictEqual(REVOKED);
      await approved(bia, named);

      // The AI may choose the lead of before.
      await answers(boss, id, lead);
      const third = await proposed(bia, id, "E depois?");
      await answers(boss, id, "auto");
      // Nor does what says nothing of who answers end it: another agent there, another name.
      await members(boss, id, lead, next, await make(boss));
      await boss.call("setTopic", { id, topic: "Planos" });
      await approved(bia, third);
    });

    it("makes it whole when the approval came first, though its agent leaves meanwhile", async () => {
      const boss = await pageOf(owner);
      const bia = await pageOf(member);
      const gone = await make(boss);
      const id = await room(boss, [gone]);
      const one = await proposed(bia, id, "Abre um canal?");
      const before = await channels();
      const [said] = await holding(
        async (c) =>
          await c.query("SELECT pg_advisory_xact_lock($1)", [
            CHANNEL_NAMES_LOCK,
          ]),
        async () => {
          const deciding = approve(bia, one);
          await waiting(1);
          const leaving = members(boss, id);
          await waiting(2);
          return [deciding, leaving] as const;
        }
      );
      await expect(said).resolves.toBe("ok");
      await waitFor("the agent out", async () => {
        const { rows } = await sql.query<{ agent_ids: string[] }>(
          "SELECT agent_ids FROM conversations WHERE id = $1",
          [id]
        );
        return rows[0]?.agent_ids.length === 0;
      });
      await expect(stored(one)).resolves.toMatchObject({
        channel_id: SOME,
        decided_by: member.id,
        status: "done",
      });
      await expect(channels()).resolves.toBe(before + 1);
    });

    it("makes nothing when its agent left first, though the approval was already on its way", async () => {
      const boss = await pageOf(owner);
      const bia = await pageOf(member);
      const gone = await make(boss);
      const id = await room(boss, [gone]);
      const one = await proposed(bia, id, "Abre um canal?");
      const before = await channels();
      const [leaving, said] = await holding(
        async (c) =>
          await c.query(
            "SELECT 1 FROM tool_approvals WHERE id = $1 FOR UPDATE",
            [one]
          ),
        async () => {
          const out = members(boss, id);
          await waiting(1);
          const deciding = approve(bia, one);
          await waiting(2);
          return [out, deciding] as const;
        }
      );
      await leaving;
      await expect(said).resolves.toBe(L("core.toolApprovals.decided"));
      await expect(stored(one)).resolves.toStrictEqual(REVOKED);
      await expect(channels()).resolves.toBe(before);
    });

    it("ends what each of two proposed, taken out together or from two servers at once", async () => {
      const boss = await pageOf(owner);
      const caio = await pageOf(admin, await serve());
      const agents = [await make(boss), await make(boss), await make(boss)];
      const [one, two, stays] = agents;
      if (one === undefined || two === undefined || stays === undefined) {
        throw new Error("Three agents are needed");
      }
      // What each of the three proposed there.
      const all = async (): Promise<{ id: string; made: string[] }> => {
        const id = await room(boss, agents, "auto");
        const made: string[] = [];
        for (const { handle } of agents) {
          line.choice = handle;
          made.push(await proposed(boss, id, `Abre um canal, ${handle}?`));
        }
        return { id, made };
      };

      let { id, made } = await all();
      await members(boss, id, stays);
      await expect(ends(made)).resolves.toStrictEqual([
        REVOKED,
        REVOKED,
        PENDING,
      ]);

      ({ id, made } = await all());
      await holding(
        async (c) =>
          await c.query(
            "SELECT 1 FROM conversations WHERE id = $1 FOR UPDATE",
            [id]
          ),
        async () => {
          const both = [
            members(boss, id, two, stays),
            members(caio, id, one, stays),
          ];
          await waiting(2);
          return both;
        }
      ).then(async (both) => await Promise.all(both));
      await expect(ends(made)).resolves.toStrictEqual([
        REVOKED,
        REVOKED,
        PENDING,
      ]);
    });

    // What takes the approval away and gives it back, from whoever asked in that channel.
    interface Asking {
      boss: Page;
      gone: Agent;
      id: string;
    }
    const takings: [
      why: string,
      o: {
        back: (at: Asking) => Promise<unknown>;
        // Alone in the installation, in a channel where nobody chose who answers.
        solo?: true;
        take: (at: Asking) => Promise<unknown>;
        // How its card stands meanwhile. "For you" has nothing from an agent they can't call, and no page from one they
        // don't see.
        meanwhile?: string[];
      },
    ][] = [
      [
        "their role calls no agent",
        {
          back: async () => {
            await allowed(...MEMBER_DEFAULTS);
          },
          take: async () => {
            await allowed("post", "create_channels");
          },
          meanwhile: LEFT_OUT,
        },
      ],
      [
        "their role makes no channel",
        {
          back: async () => {
            await allowed(...MEMBER_DEFAULTS);
          },
          take: async () => {
            await allowed("post", "talk_to_agents", "dm_agents");
          },
        },
      ],
      [
        "they don't see the agent",
        {
          back: async () => {
            await sql.query("UPDATE people SET access = NULL WHERE id = $1", [
              member.id,
            ]);
          },
          take: async ({ id }) => {
            await sql.query("UPDATE people SET access = $2 WHERE id = $1", [
              member.id,
              { agents: [], channels: [id], mode: "picked", sectors: [] },
            ]);
          },
          meanwhile: GONE,
        },
      ],
      [
        "a second agent comes to where only one was",
        {
          back: async ({ boss, gone, id }) => {
            await members(boss, id, gone);
          },
          solo: true,
          take: async ({ boss, gone, id }) => {
            await members(boss, id, gone, await make(boss));
          },
        },
      ],
      [
        "someone comes to where they were alone",
        {
          back: async () => {
            await alone(true);
          },
          solo: true,
          take: async () => {
            await alone(false);
          },
        },
      ],
    ];

    it.each(takings)(
      "offers no approval while %s, ends nothing by itself, and offers it again after",
      async (_why, { back, solo, take, meanwhile = HELD }) => {
        const boss = await pageOf(owner);
        const gone = await make(boss);
        await alone(solo === true);
        const id = await room(boss, [gone], solo ? null : "lead");
        const asks = async () => (solo ? boss : await pageOf(member));
        const at = { boss, gone, id };
        const one = await proposed(await asks(), id, "Abre um canal?");
        const two = await proposed(await asks(), id, "E mais um?");
        await expect(stands(await asks(), id, one)).resolves.toStrictEqual(
          OFFERED
        );

        await take(at);
        // Asked at once by a page that opens then: a change of what they see ends the one before.
        const page = await asks();
        await expect(stands(page, id, one)).resolves.toStrictEqual(meanwhile);
        await expect(stands(page, id, two)).resolves.toStrictEqual(meanwhile);
        await expect(stored(one)).resolves.toStrictEqual(PENDING);
        // The approval would have said the same: nothing is made.
        const before = await channels();
        await expect(approve(page, two)).resolves.toBe("ok");
        await expect(stored(two)).resolves.toMatchObject({
          channel_id: null,
          status: "revoked",
        });
        await expect(channels()).resolves.toBe(before);

        await back(at);
        const again = await asks();
        await expect(stands(again, id, one)).resolves.toStrictEqual(OFFERED);
        await approved(again, one);
      }
    );

    it("lets them refuse what they can't approve", async () => {
      const boss = await pageOf(owner);
      const bia = await pageOf(member);
      const id = await room(boss, [await make(boss)]);
      const one = await proposed(bia, id, "Abre um canal?");
      await allowed("post");
      await expect(stands(bia, id, one)).resolves.toStrictEqual(LEFT_OUT);
      await bia.call("decideApproval", { decision: "refused", id: one });
      await expect(stored(one)).resolves.toMatchObject({ status: "refused" });
      await expect(stands(bia, id, one)).resolves.toStrictEqual(GONE);
    });

    // Trying an answer again takes more than approving what it proposed.
    it("hides nothing that may be approved: asked before anyone was invited", async () => {
      const boss = await pageOf(owner);
      const bia = await pageOf(member);
      const id = await room(boss, [await make(boss)]);
      const one = await proposed(bia, id, "Abre um canal?");
      await sql.query(
        "INSERT INTO invites (hash, role, created_by, created_at, expires_at) VALUES ('later', 'member', $1, $2::bigint, $2::bigint + 1)",
        [owner.id, Date.now() + 60_000]
      );
      try {
        await expect(stands(bia, id, one)).resolves.toStrictEqual(OFFERED);
        await approved(bia, one);
      } finally {
        await sql.query("DELETE FROM invites WHERE hash = 'later'");
      }
    });

    it("leaves the pause to the pages, which hear of it by themselves", async () => {
      const boss = await pageOf(owner);
      const bia = await pageOf(member);
      const id = await room(boss, [await make(boss)]);
      const one = await proposed(bia, id, "Abre um canal?");
      await boss.call("pauseAgents", { paused: true });
      await expect(stands(bia, id, one)).resolves.toStrictEqual(OFFERED);
      await expect(approve(bia, one)).resolves.toBe(
        L("core.agentPause.paused")
      );
      await boss.call("pauseAgents", { paused: false });
      await approved(bia, one);
    });

    it("takes an agent out with as many queries whatever waits there, and tells apart what each asked", async () => {
      const boss = await pageOf(owner);
      const caio = await pageOf(admin);
      const bia = await pageOf(member);
      const left = async (
        ask: (id: string, gone: Agent) => Promise<string[]>
      ): Promise<{ asked: number; made: string[] }> => {
        const [gone, stays] = [await make(boss), await make(boss)];
        const id = await room(boss, [gone, stays]);
        const made = await ask(id, gone);
        // In the change itself: what tells each person of it comes after.
        let asked = 0;
        const { pages } = running[0] ?? {};
        const change = pages?.chat.changeChannel.bind(pages.chat);
        if (pages === undefined || change === undefined) {
          throw new Error("No server");
        }
        const counting = vi
          .spyOn(pages.chat, "changeChannel")
          .mockImplementation(async (at, edit) => {
            await change(at, async (c) => {
              let out: Awaited<ReturnType<typeof edit>> = [];
              asked = await queries(async () => {
                out = await edit(c);
              });
              return out;
            });
          });
        try {
          await members(boss, id, stays);
        } finally {
          counting.mockRestore();
        }
        return { asked, made };
      };

      const few = await left(async (id) => [
        await proposed(bia, id, "Abre um canal?"),
      ]);
      await expect(ends(few.made)).resolves.toStrictEqual([REVOKED]);
      const many = await left(async (id, gone) => [
        await proposed(bia, id, "Abre um canal?"),
        await proposed(caio, id, "Abre outro?"),
        await proposed(bia, id, `@${gone.handle} abre mais um?`),
        await proposed(caio, id, `@${gone.handle} abre o meu?`),
        await proposed(boss, id, "E um para mim?"),
        await proposed(bia, id, "E o último?"),
      ]);
      await expect(ends(many.made)).resolves.toStrictEqual([
        REVOKED,
        REVOKED,
        PENDING,
        PENDING,
        REVOKED,
        REVOKED,
      ]);
      expect(few.asked).toBeGreaterThan(0);
      expect(many.asked).toBe(few.asked);
    });

    const apart: [why: string, take: (id: string) => Promise<unknown>][] = [
      [
        "came in again after asking",
        async (id) =>
          await sql.query(
            "UPDATE conversation_people SET kept_access = false, joined_after_seq = (SELECT max(seq) FROM messages) WHERE conversation_id = $1 AND person_id = $2",
            [id, member.id]
          ),
      ],
      [
        "may call no agent",
        async () => {
          await allowed("post");
        },
      ],
    ];

    it.each(apart)(
      "looks at each person who asked apart, when one of them %s",
      async (_why, take) => {
        const boss = await pageOf(owner);
        const caio = await pageOf(admin);
        const bia = await pageOf(member);
        const gone = await make(boss);
        serial += 1;
        const id = await boss.call<string>("createChannel", {
          agentIds: [gone.id],
          name: `room-${serial}`,
          people: [admin.id, member.id],
        });
        await answers(boss, id, gone);
        const hers = await proposed(bia, id, "Abre um canal?");
        const his = await proposed(caio, id, "Abre outro?");
        await take(id);
        await members(boss, id);
        // Hers couldn't be approved before either: this change isn't what took it.
        await expect(ends([hers, his])).resolves.toStrictEqual([
          PENDING,
          REVOKED,
        ]);
      }
    );

    it("counts a proposal as one to approve only for whoever asked", async () => {
      const boss = await pageOf(owner);
      const bia = await pageOf(member);
      const agent = await make(boss);
      const one = await proposed(
        bia,
        await room(boss, [agent]),
        "Abre um canal?"
      );
      const may = async (who: Person): Promise<boolean> =>
        await transaction(
          pool,
          async (c) => await canApprove(c, who.id, one, Date.now(), {})
        );
      expect([await may(member), await may(owner)]).toStrictEqual([
        true,
        false,
      ]);
      await approved(bia, one);
    });

    it("asks the database as much for many that wait as for one", async () => {
      const boss = await pageOf(owner);
      const bia = await pageOf(member);
      const agents = [await make(boss), await make(boss), await make(boss)];
      const id = await room(boss, agents, "auto");
      const [server] = running;
      const both = async (): Promise<number[]> => [
        await queries(
          async () => await server?.pages.replies.replies(member.id, id)
        ),
        await queries(async () => await bia.call("inbox", {})),
      ];
      const ask = async ({ handle }: Agent): Promise<void> => {
        line.choice = handle;
        await proposed(bia, id, `Abre um canal, ${handle}?`);
      };
      await sql.query("DELETE FROM tool_approvals WHERE status = 'pending'");
      for (const one of agents.slice(0, 1)) {
        await ask(one);
      }
      const few = await both();
      for (const one of [...agents, ...agents]) {
        await ask(one);
      }
      await expect(both()).resolves.toStrictEqual(few);
      expect(Math.min(...few)).toBeGreaterThan(0);
    });
  }
);
