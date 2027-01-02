// The interface a connected service offers with what an agent read there
// (docs/adr/0011), opened in a card by whoever asked: who allows it, who may
// open it, what its page may ask for, who approves a change, and what each
// lost permission or unfit page leaves. The service and the AI are the test's
// own. Real PostgreSQL in Docker: only with POSTGRES_PROOF=1.

/* oxlint-disable no-await-in-loop -- one installation is shared: its steps go in order */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { serviceFor } from "../src/core/ai/providers";
import type { Transport } from "../src/core/ai/service";
import { PostgresAdministration } from "../src/core/postgres/administration";
import { agentChat } from "../src/core/postgres/agent-chat";
import { PostgresChannels } from "../src/core/postgres/channels";
import { ConnectorScreens } from "../src/core/postgres/connector-screens";
import { PostgresConnectors } from "../src/core/postgres/connectors";
import { inboxFor } from "../src/core/postgres/inbox";
import { PostgresMessageEdits } from "../src/core/postgres/message-edits";
import { PostgresPeople } from "../src/core/postgres/people";
import { PostgresRoutines } from "../src/core/postgres/routines";
import { sealer } from "../src/core/postgres/sealing";
import { PostgresTeamHistory } from "../src/core/postgres/team-history";
import { remoteFetch } from "../src/core/remote-mcp/reach";
import type { AgentReplyView } from "../src/shared/agents";
import { AI_CATALOG } from "../src/shared/ai-providers";
import { SCREEN_LIMITS } from "../src/shared/connector-screen";
import type { ScreenAnswer } from "../src/shared/connector-screen";
import { placeOf } from "../src/shared/destinations";
import { L } from "../src/shared/lang";
import { fakeRemote, text } from "./helpers/fake-remote-mcp";
import type { FakeRemote } from "./helpers/fake-remote-mcp";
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
import { says } from "./helpers/provider-answers";
import type { Said } from "./helpers/provider-answers";

const AI_KEY = "fixture-ai-key-that-opens-nothing-1234";
const TOKEN = "fixture-service-token-that-opens-nothing-AbC1";
const { owner } = FIXTURE;

const ADDRESS = "ui://tracker/issues";
const HTML = "<!doctype html><p>private-page</p>";
const page = (o: Record<string, unknown> = {}) => ({
  contents: [
    {
      mimeType: "text/html;profile=mcp-app",
      text: HTML,
      uri: ADDRESS,
      ...o,
    },
  ],
});
const reads = { annotations: { readOnlyHint: true } };
const FIND = {
  ...reads,
  _meta: { ui: { resourceUri: ADDRESS } },
  description: "Finds issues",
  name: "find_issues",
};
const PLAIN = { ...reads, description: "Counts issues", name: "count_issues" };
// For the page alone, and for the agent alone.
const DETAILS = {
  ...reads,
  _meta: { ui: { visibility: ["app"] } },
  description: "Details for the card",
  name: "issue_details",
};
const INSIDE = {
  ...reads,
  _meta: { ui: { visibility: ["model"] } },
  description: "Only for the agent",
  name: "agent_notes",
};
const ERASE = {
  _meta: { ui: { visibility: ["model"] } },
  description: "Erases an issue, for the agent",
  name: "erase_issue",
};
const CREATE = {
  _meta: { ui: { resourceUri: ADDRESS } },
  description: "Creates an issue",
  inputSchema: {
    properties: { title: { type: "string" } },
    required: ["title"],
    type: "object",
  },
  name: "create_issue",
};
const COPY = {
  description: "Copies an issue",
  inputSchema: CREATE.inputSchema,
  name: "copy_issue",
};
const TREE = { title: "Pear tree" };
const QUERY = { q: "private-query" };

type Step = (sent: string) => Said;
let calls = 0;
const calling =
  (name: string, args: Record<string, unknown>): Step =>
  () => ({ calls: [{ args, id: `call_${(calls += 1)}`, name }] });
const read = (tool = FIND.name, args: Record<string, unknown> = QUERY): Step =>
  calling("service_read", {
    arguments: JSON.stringify(args),
    service: "Tracker",
    tool,
  });
const propose = (): Step =>
  calling("service_propose", {
    arguments: JSON.stringify(TREE),
    service: "Tracker",
    tool: CREATE.name,
  });
const say =
  (words: string): Step =>
  () => ({ text: words });

const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "ok";
};
const nothing = async (): Promise<[]> => await Promise.resolve([]);
const approvalOf = (answer: ScreenAnswer): string =>
  "approval" in answer ? answer.approval : "";

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a connected service's own interface on PostgreSQL",
  () => {
    let alpha: ProofInstallation;
    let sql: Pool;
    let root = "";
    const pools: Pool[] = [];
    const fakes: FakeRemote[] = [];
    const running: { stop: () => unknown }[] = [];
    let logged: unknown[][] = [];
    const keepLog = (...args: unknown[]): void => {
      logged.push(args);
    };
    let serial = 0;

    const service = async (): Promise<FakeRemote> => {
      const fake = await fakeRemote({
        auth: { token: TOKEN },
        tools: [FIND, PLAIN, DETAILS, INSIDE, ERASE, CREATE, COPY],
      });
      fake.resources[ADDRESS] = page();
      fake.answers[FIND.name] = () => ({
        content: [{ text: "private-answer", type: "text" }],
        structuredContent: { issues: [7] },
      });
      fakes.push(fake);
      return fake;
    };

    const server = async () => {
      const pool = await startInstallation(alpha);
      pools.push(pool);
      const internal = fakes.map((f) => f.origin);
      const key = Buffer.from(alpha.secrets.serverKey, "base64");
      const reach = remoteFetch({ internal });
      // What happens between a request being let go and it leaving.
      const way: { on?: (body: string) => Promise<void> } = {};
      const connectors = new PostgresConnectors(pool, {
        callback: "https://popos.example/connectors/callback",
        fetch: async (at, init) => {
          await way.on?.(typeof init?.body === "string" ? init.body : "");
          return await reach(at, init);
        },
        internal,
        name: "PopOS",
        sealer: sealer(key, alpha.identity.id, "connectors v1"),
      });
      const sent: string[] = [];
      const steps: Step[] = [];
      const transport: Transport = async (_url, init) => {
        sent.push(init.body);
        return says("openai", (steps.shift() ?? say("Done"))(init.body));
      };
      const ai = serviceFor(
        { model: AI_CATALOG.openai.models[0].id, provider: "openai" },
        AI_KEY,
        transport
      );
      if (ai === undefined) {
        throw new Error("No such model");
      }
      const wired = agentChat(pool, {
        connectors,
        deliver: () => {},
        limits: { timeoutMs: 5000 },
        revocations: revocationsOf(alpha),
        service: ai,
      });
      const changed = vi.fn<(person: string, conversation: string) => void>();
      const screens = new ConnectorScreens(pool, connectors, { changed });
      running.push(wired.replies, wired.tools, screens);
      await wired.replies.start();
      await wired.tools.start();
      return {
        admin: new PostgresAdministration(pool),
        changed,
        connectors,
        people: new PostgresPeople(pool),
        pool,
        screens,
        sent,
        steps,
        way,
        ...wired,
      };
    };
    type Server = Awaited<ReturnType<typeof server>>;

    const joins = async (
      s: Server,
      role: "admin" | "member" = "member"
    ): Promise<string> => {
      const { code } = await s.admin.createInvite(owner, { role });
      const out = await s.people.join(code, `Fictional ${(serial += 1)}`);
      if ("error" in out) {
        throw new Error(out.error);
      }
      return out.person.id;
    };

    // A service whose interfaces may open, an agent that may change things
    // there, and somebody in a direct message with it.
    const desk = async (
      o: { allowed?: boolean; level?: "read" | "write" } = {}
    ) => {
      const fake = await service();
      const s = await server();
      const made = await s.connectors.connect(owner, {
        auth: "token",
        name: "Tracker",
        token: TOKEN,
        url: fake.url,
      });
      const id = "id" in made ? made.id : "";
      const allow = async (on: boolean): Promise<void> => {
        await s.connectors.setScreens(owner, { id, on, origin: fake.origin });
      };
      if (o.allowed !== false) {
        await allow(true);
      }
      const actor = await joins(s);
      const handle = `card-${(serial += 1)}`;
      const agent = await s.agents.create(owner, {
        handle,
        name: `Card ${serial}`,
        wiki: "none",
      });
      const grant = async (level: string): Promise<void> => {
        await s.connectors.setAccess(owner, { agentId: agent.id, id, level });
      };
      await grant(o.level ?? "write");
      const dm = await s.agents.openDm(actor, agent.id);
      const edits = new PostgresMessageEdits(
        s.pool,
        s.chat,
        (ended) => {
          s.replies.archived(ended);
        },
        s.replies
      );
      // The message that asked, in their own conversation.
      const question = async (): Promise<string> => {
        const { rows } = await sql.query<{ id: string }>(
          "SELECT id FROM messages WHERE conversation_id = $1 AND author_kind = 'person'",
          [dm.id]
        );
        return rows[0]?.id ?? "";
      };
      const settle = async (): Promise<void> => {
        await s.replies.idle();
        await s.chat.idle();
      };
      const reply = async (
        conversationId = dm.id,
        by = actor
      ): Promise<AgentReplyView> => {
        const all = await s.replies.replies(by, conversationId);
        const [newest] = all.toSorted((a, b) => b.createdAt - a.createdAt);
        if (newest === undefined) {
          throw new Error("Nobody answered");
        }
        return newest;
      };
      const ask = async (
        steps: Step[] = [read(), say("One issue is open")],
        conversationId = dm.id,
        words = "Which issues are open?"
      ): Promise<AgentReplyView> => {
        s.steps.push(...steps);
        await s.chat.sendMessage(
          { id: actor },
          { conversationId, text: words }
        );
        await settle();
        return await reply(conversationId);
      };
      const call = async (
        replyId: string,
        tool: string,
        args: unknown = {},
        by = actor,
        clientId: string = randomUUID()
      ): Promise<ScreenAnswer> =>
        await s.screens.call(by, replyId, { arguments: args, clientId, tool });
      const approve = async (approval: string): Promise<string> => {
        await s.tools.decide(actor, approval, "approved");
        await s.tools.idle();
        const { rows } = await sql.query<{ status: string }>(
          "SELECT status FROM tool_approvals WHERE id = $1",
          [approval]
        );
        return rows[0]?.status ?? "";
      };
      return {
        actor,
        agent,
        allow,
        approve,
        ask,
        call,
        dm,
        edits,
        fake,
        grant,
        handle,
        id,
        question,
        reply,
        s,
        settle,
      };
    };
    type Desk = Awaited<ReturnType<typeof desk>>;
    // Nothing of a card that closed: neither its page, nor a reading, nor a
    // request. All at once, so each has somebody waiting for its refusal.
    const closed = async (d: Desk, replyId: string): Promise<void> => {
      const said = await Promise.all([
        refusal(d.s.screens.open(d.actor, replyId)),
        refusal(d.call(replyId, FIND.name)),
        refusal(d.call(replyId, CREATE.name, TREE)),
      ]);
      expect(new Set(said)).toStrictEqual(
        new Set([L("shared.connectorScreen.closed")])
      );
    };

    const history = async (kind: string) => {
      const { rows } = await sql.query<{
        actor: string;
        detail: Record<string, unknown>;
      }>(
        "SELECT person_id AS actor, detail::json AS detail FROM activity WHERE kind = $1 ORDER BY at, id",
        [kind]
      );
      return rows;
    };

    beforeAll(async () => {
      process.env.TUCANO_LOCALE = "en";
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-cards-")), "proof");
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

    beforeEach(() => {
      logged = [];
      for (const level of ["log", "info", "warn", "error"] as const) {
        vi.spyOn(console, level).mockImplementation(keepLog);
      }
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      for (const one of running.splice(0)) {
        await one.stop();
      }
      for (const fake of fakes.splice(0)) {
        await fake.close();
      }
      await sql.query("DELETE FROM connectors");
      await sql.query("DELETE FROM activity WHERE kind LIKE 'connector.%'");
      await sql.query(
        "UPDATE agents SET archived_at = $1 WHERE handle LIKE 'card-%' AND archived_at IS NULL",
        [Date.now()]
      );
      for (const pool of pools.splice(0)) {
        await pool.end();
      }
    });

    afterAll(async () => {
      await sql?.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      if (root !== "") {
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    it("keeps to the text where nobody allowed it, and the service hears of no card", async () => {
      const d = await desk({ allowed: false });
      const reply = await d.ask();
      expect(reply).toMatchObject({ status: "done" });
      expect(reply.screen).toBeUndefined();
      expect(d.fake.greeted).not.toHaveLength(0);
      for (const said of d.fake.greeted) {
        expect(said).toStrictEqual({});
      }
      await expect(refusal(d.s.screens.open(d.actor, reply.id))).resolves.toBe(
        L("shared.connectorScreen.closed")
      );
      expect(d.fake.asked.some((a) => a.rpc === "resources/read")).toBeFalsy();
      // And a tool meant for a card alone is still the agent's.
      await d.ask([read(DETAILS.name), say("Here")]);
      expect(d.fake.calls.at(-1)?.name).toBe(DETAILS.name);
    }, 60_000);

    it("is allowed by an administrator who saw where it comes from, and kept in the history", async () => {
      const d = await desk({ allowed: false });
      const { connectors } = d.s;
      const { origin } = d.fake;
      const asked = { id: d.id, on: true, origin };
      await expect(
        refusal(connectors.setScreens(d.actor, asked))
      ).resolves.not.toBe("ok");
      await expect(
        refusal(
          connectors.setScreens(owner, {
            ...asked,
            origin: "https://other.example",
          })
        )
      ).resolves.toBe(L("core.remote.configurationChanged"));
      await expect(history("connector.screens")).resolves.toStrictEqual([]);

      const listed = async () => {
        const { connections } = await connectors.list(owner);
        return connections[0]?.screens;
      };
      await expect(listed()).resolves.toBeUndefined();
      await connectors.setScreens(owner, asked);
      await connectors.setScreens(owner, asked);
      await expect(listed()).resolves.toBe(2);
      expect(d.fake.greeted.at(-1)).toMatchObject({
        extensions: { "io.modelcontextprotocol/ui": {} },
      });
      await connectors.setScreens(owner, { ...asked, on: false });
      await expect(listed()).resolves.toBeUndefined();
      const entry = (on: string) => ({
        actor: owner,
        detail: { name: "Tracker", on, origin },
      });
      await expect(history("connector.screens")).resolves.toStrictEqual([
        entry("yes"),
        entry("no"),
      ]);
      const team = await new PostgresTeamHistory(d.s.pool).activity(owner, {
        kind: "connector",
      });
      expect(team.map((e) => e.detail?.origin)).toContain(origin);
    }, 60_000);

    it("opens what the agent read, for whoever asked, once for each opening", async () => {
      const d = await desk();
      const reply = await d.ask();
      expect(reply).toMatchObject({ screen: { service: "Tracker" } });
      const opened = await d.s.screens.open(d.actor, reply.id);
      expect(opened).toMatchObject({
        arguments: QUERY,
        result: {
          content: [{ text: "private-answer", type: "text" }],
          structuredContent: { issues: [7] },
        },
      });
      // What its page may read, which leaves no request behind.
      expect(opened.reads).toStrictEqual([FIND.name, PLAIN.name, DETAILS.name]);
      expect(d.fake.calls).toStrictEqual([
        { args: QUERY, name: FIND.name },
        { args: QUERY, name: FIND.name },
      ]);
      const id = opened.page.split("/").at(-1) ?? "";
      expect(d.s.screens.take(owner, id)).toBeUndefined();
      const given = d.s.screens.take(d.actor, id) ?? "";
      expect(given).toContain(HTML);
      expect(given).not.toContain(TOKEN);
      // With a key of this opening, which only our own words in it know.
      expect(given.indexOf(opened.key)).toBeLessThan(given.indexOf(HTML));
      expect(d.s.screens.take(d.actor, id)).toBeUndefined();

      // Pages that nobody came for make room for that person's next ones.
      const ids: string[] = [];
      for (let i = 0; i < 6; i += 1) {
        const next = await d.s.screens.open(d.actor, reply.id);
        expect(next.key).not.toBe(opened.key);
        ids.push(next.page.split("/").at(-1) ?? "");
      }
      expect(
        ids.map((one) => d.s.screens.take(d.actor, one) !== undefined)
      ).toStrictEqual([false, true, true, true, true, true]);
    }, 60_000);

    it("leaves nothing of the page, the query or the answer in the database, the history or the logs", async () => {
      const d = await desk();
      const reply = await d.ask();
      await d.s.screens.open(d.actor, reply.id);
      await d.call(reply.id, FIND.name, { q: "private-typed" });
      await refusal(d.call(reply.id, "private-tool", { q: "private-typed" }));
      const used = {
        agent: d.agent.name,
        name: "Tracker",
        outcome: "done",
        screen: "yes",
        tool: FIND.name,
      };
      const { screen: _, ...read_ } = used;
      await expect(history("connector.used")).resolves.toStrictEqual([
        { actor: d.actor, detail: read_ },
        { actor: d.actor, detail: used },
        { actor: d.actor, detail: used },
      ]);
      const { rows } = await sql.query<{ name: string }>(
        "SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'"
      );
      const all: unknown[] = [];
      for (const { name } of rows) {
        const { rows: held } = await sql.query(`SELECT * FROM "${name}"`);
        all.push(held);
      }
      const dump = JSON.stringify(all);
      for (const words of ["private-page", "private-answer", "private-typed"]) {
        expect(dump).not.toContain(words);
      }
      expect(JSON.stringify(logged)).not.toMatch(/private-|fixture-service/u);
    }, 60_000);

    it("is nobody else's, in a channel too", async () => {
      const d = await desk();
      const other = await joins(d.s);
      const room = await new PostgresChannels(d.s.pool, d.s.chat).createChannel(
        { id: owner },
        {
          agentIds: [d.agent.id],
          name: `cards-${(serial += 1)}`,
          people: [d.actor, other],
        }
      );
      const reply = await d.ask(
        [read(), say("One issue is open")],
        room,
        `@${d.handle} which issues are open?`
      );
      expect(reply.screen).toBeDefined();
      const theirs = await d.s.replies.replies(other, room);
      expect(JSON.stringify(theirs)).not.toContain("Tracker");
      for (const by of [other, owner]) {
        await expect(refusal(d.s.screens.open(by, reply.id))).resolves.toBe(
          L("shared.connectorScreen.closed")
        );
        await expect(
          refusal(d.call(reply.id, FIND.name, {}, by))
        ).resolves.toBe(L("shared.connectorScreen.closed"));
      }
      expect(d.fake.calls).toHaveLength(1);
    }, 60_000);

    it("comes only with a reading that has one, and never with a change or a routine's run", async () => {
      const d = await desk();
      const plain = await d.ask([read(PLAIN.name), say("Three")]);
      expect(plain.screen).toBeUndefined();
      d.fake.answers[FIND.name] = () => ({
        content: [],
        isError: true,
      });
      const broken = await d.ask();
      expect(broken.screen).toBeUndefined();
      d.fake.answers[FIND.name] = () => text("private-answer");
      const changing = await d.ask([read(), propose()]);
      expect(changing.proposal).toBeDefined();
      expect(changing.approvalFromScreen).toBeUndefined();
      expect(changing.screen).toBeUndefined();

      const { id } = await new PostgresRoutines(d.s.pool).save(d.actor, {
        agentId: d.agent.id,
        conversationId: d.dm.id,
        enabled: true,
        name: "Issues",
        prompt: "Sum up the open issues",
        schedule: { days: [1], time: "09:00" },
        scope: "me",
      });
      d.s.steps.push(read(), say("By itself"));
      await d.s.chat.runRoutine({ id: d.actor }, id);
      await d.settle();
      const run = await d.reply();
      expect(run.status).toBe("done");
      expect(run.screen).toBeUndefined();
    }, 60_000);

    it("lets the page read what is its to read, and nothing else", async () => {
      const d = await desk();
      const reply = await d.ask();
      // The agent is not even told of it.
      await d.ask([
        calling("service_tools", { query: "", service: "Tracker" }),
        read(DETAILS.name),
        say("No such tool"),
      ]);
      expect(d.s.sent.at(-1)).toContain(FIND.description);
      expect(d.s.sent.at(-1)).not.toContain(DETAILS.description);
      expect(d.s.sent.at(-1)).toContain("unknown_tool");
      const before = d.fake.calls.length;
      await expect(
        d.call(reply.id, DETAILS.name, { id: 7 })
      ).resolves.toMatchObject({
        result: { content: [{ text: `${DETAILS.name} ran` }] },
      });
      expect(d.fake.calls.slice(before)).toStrictEqual([
        { args: { id: 7 }, name: DETAILS.name },
      ]);
      for (const tool of [
        INSIDE.name,
        ERASE.name,
        "no_such_tool",
        "constructor",
      ]) {
        await expect(refusal(d.call(reply.id, tool))).resolves.toBe(
          L("core.screens.notOffered")
        );
      }
      for (const args of [
        "{",
        [],
        { q: "x".repeat(SCREEN_LIMITS.message) },
        { q: "\u0000" },
        { n: 2 ** 60 },
      ]) {
        await expect(refusal(d.call(reply.id, FIND.name, args))).resolves.toBe(
          L("core.screens.arguments")
        );
      }
      expect(d.fake.calls).toHaveLength(before + 1);
    }, 60_000);

    it("changes nothing until the person approves, exactly as shown, and then once", async () => {
      const d = await desk();
      const reply = await d.ask();
      const before = d.fake.calls.length;
      const made = () =>
        d.fake.calls.slice(before).filter((c) => c.name === CREATE.name);
      const approval = approvalOf(await d.call(reply.id, CREATE.name, TREE));
      expect(d.s.changed).toHaveBeenCalledWith(d.actor, d.dm.id);
      const waiting = await d.reply();
      expect(waiting).toMatchObject({
        approvalFromScreen: true,
        id: reply.id,
        proposal: {
          call: CREATE.name,
          id: approval,
          readOutside: true,
          service: "Tracker",
          status: "pending",
          tool: "service_propose",
        },
        screen: { service: "Tracker" },
      });
      expect(
        waiting.proposal?.tool === "service_propose"
          ? waiting.proposal.arguments
          : ""
      ).toContain("Pear tree");
      expect(made()).toStrictEqual([]);
      const { toolProposals } = await inboxFor(
        d.s.pool,
        { datesFor: nothing, waitingFor: nothing },
        d.actor
      );
      expect(toolProposals).toMatchObject([
        { approvalFromScreen: true, proposal: { id: approval } },
      ]);

      // One at a time, and not without what the tool needs.
      await expect(
        refusal(d.call(reply.id, CREATE.name, { title: "Another" }))
      ).resolves.toBe(L("core.screens.waiting"));
      await expect(d.approve(approval)).resolves.toBe("done");
      expect(made()).toStrictEqual([{ args: TREE, name: CREATE.name }]);
      await expect(refusal(d.call(reply.id, CREATE.name, {}))).resolves.toBe(
        L("core.screens.arguments")
      );

      // Then another, which they refuse.
      const second = approvalOf(
        await d.call(reply.id, CREATE.name, { title: "Another" })
      );
      expect(second).not.toBe(approval);
      await d.s.tools.decide(d.actor, second, "refused");
      await d.s.tools.idle();
      expect(made()).toHaveLength(1);
      const action = (outcome: string) => ({
        actor: d.actor,
        detail: {
          agent: d.agent.name,
          before: "reading",
          name: "Tracker",
          outcome,
          screen: "yes",
          tool: CREATE.name,
        },
      });
      await expect(history("connector.action")).resolves.toStrictEqual([
        action("done"),
        action("refused"),
      ]);
    }, 60_000);

    it("asks for no change after one nobody knows the end of", async () => {
      const d = await desk();
      const reply = await d.ask();
      d.fake.answers[CREATE.name] = (_, res) => {
        res.destroy();
      };
      const approval = approvalOf(await d.call(reply.id, CREATE.name, TREE));
      await expect(d.approve(approval)).resolves.toBe("unknown");
      await expect(refusal(d.call(reply.id, CREATE.name, TREE))).resolves.toBe(
        L("core.screens.unsure")
      );
    }, 60_000);

    // What a card asked for before, as it was sent, oldest first.
    const kept = async (replyId: string) => {
      const { rows } = await sql.query<{
        id: string;
        sent: unknown;
        status: string;
      }>(
        "SELECT id, args->'arguments' AS sent, status FROM connector_screen_requests WHERE reply_id = $1 ORDER BY created_at, id",
        [replyId]
      );
      return rows;
    };
    // One more request of a card, and whether it says that it was made before.
    const asksFor = async (
      d: Desk,
      replyId: string,
      args: Record<string, unknown>,
      tool = CREATE.name
    ): Promise<{ id: string; repeats: boolean }> => {
      const id = approvalOf(await d.call(replyId, tool, args));
      const all = await d.s.replies.replies(d.actor, d.dm.id);
      const proposal = all.find((r) => r.id === replyId)?.proposal;
      expect(proposal).toMatchObject({ id, status: "pending" });
      return {
        id,
        repeats:
          proposal?.tool === "service_propose" && proposal.repeats === true,
      };
    };

    it("keeps a change that was made once the card asks for another, and says when one is the same again", async () => {
      const d = await desk();
      const reply = await d.ask();
      const first = await asksFor(d, reply.id, TREE);
      expect(first.repeats).toBeFalsy();
      await expect(d.approve(first.id)).resolves.toBe("done");
      await expect(kept(reply.id)).resolves.toStrictEqual([]);

      // The page believes that it failed, and asks again.
      const again = await asksFor(d, reply.id, TREE);
      expect(again.repeats).toBeTruthy();
      await expect(kept(reply.id)).resolves.toStrictEqual([
        { id: first.id, sent: TREE, status: "done" },
      ]);
      const { toolProposals } = await inboxFor(
        d.s.pool,
        { datesFor: nothing, waitingFor: nothing },
        d.actor
      );
      expect(toolProposals).toMatchObject([
        { proposal: { id: again.id, repeats: true } },
      ]);
      await d.s.tools.decide(d.actor, again.id, "refused");

      // Another one in between changes nothing of it.
      const other = await asksFor(d, reply.id, { title: "Another" });
      expect(other.repeats).toBeFalsy();
      await expect(d.approve(other.id)).resolves.toBe("done");
      const third = await asksFor(d, reply.id, TREE);
      expect(third.repeats).toBeTruthy();
      await expect(kept(reply.id)).resolves.toStrictEqual([
        { id: first.id, sent: TREE, status: "done" },
        { id: again.id, sent: TREE, status: "refused" },
        { id: other.id, sent: { title: "Another" }, status: "done" },
      ]);
    }, 60_000);

    it("knows one again after its words were changed, and in any order", async () => {
      const d = await desk();
      const reply = await d.ask();
      const first = await asksFor(d, reply.id, {
        title: "Pear",
        where: "East",
      });
      await d.s.tools.decide(d.actor, first.id, "approved", Date.now(), {
        "/title": "Plum",
        "/where": "East",
      });
      await d.s.tools.idle();
      expect(d.fake.calls.at(-1)?.args).toStrictEqual({
        title: "Plum",
        where: "East",
      });
      // What the card asked for, and what went in its place.
      for (const title of ["Pear", "Plum"]) {
        const again = await asksFor(d, reply.id, { where: "East", title });
        expect(again.repeats).toBeTruthy();
        await d.s.tools.decide(d.actor, again.id, "refused");
      }
      const other = await asksFor(d, reply.id, { title: "Pear" });
      expect(other.repeats).toBeFalsy();
    }, 60_000);

    it("is no repetition after one that was not made, nor in another card", async () => {
      const d = await desk();
      const reply = await d.ask();
      const refused = await asksFor(d, reply.id, TREE);
      await d.s.tools.decide(d.actor, refused.id, "refused");
      const failing = await asksFor(d, reply.id, TREE);
      expect(failing.repeats).toBeFalsy();
      d.fake.answers[CREATE.name] = () => ({ content: [], isError: true });
      await expect(d.approve(failing.id)).resolves.toBe("failed");
      d.fake.answers[CREATE.name] = () => text("made");
      const made = await asksFor(d, reply.id, TREE);
      expect(made.repeats).toBeFalsy();
      await expect(d.approve(made.id)).resolves.toBe("done");

      // Nor is another tool with the same words.
      const copied = await asksFor(d, reply.id, TREE, COPY.name);
      expect(copied.repeats).toBeFalsy();
      // By now the one that was made is among those that ended.
      const ended = await kept(reply.id);
      expect(ended.at(-1)).toMatchObject({ id: made.id, status: "done" });
      const next = await d.ask();
      const there = await asksFor(d, next.id, TREE);
      expect(there.repeats).toBeFalsy();
    }, 60_000);

    it("keeps one that nobody decided in time as that, and it was not made", async () => {
      const d = await desk();
      const reply = await d.ask();
      const late = await asksFor(d, reply.id, TREE);
      await sql.query(
        "UPDATE tool_approvals SET expires_at = $2 WHERE id = $1",
        [late.id, Date.now() - 1]
      );
      const next = await asksFor(d, reply.id, TREE);
      expect(next.repeats).toBeFalsy();
      await expect(kept(reply.id)).resolves.toStrictEqual([
        { id: late.id, sent: TREE, status: "expired" },
      ]);
    }, 60_000);

    it("refuses a name that the database can't hold as one that isn't offered", async () => {
      const d = await desk();
      const reply = await d.ask();
      for (const odd of ["create\0issue", "create\uD800"]) {
        await expect(refusal(d.call(reply.id, odd, TREE))).resolves.toBe(
          L("core.screens.notOffered")
        );
      }
    }, 60_000);

    it("leaves one request however many times it is sent, and never takes another's place", async () => {
      const d = await desk();
      const reply = await d.ask();
      const id: string = randomUUID();
      const sent = async (args = TREE, replyId = reply.id, by = id) =>
        await d.call(replyId, CREATE.name, args, d.actor, by);
      await expect(
        Promise.all([sent(), sent(), sent()])
      ).resolves.toStrictEqual([
        { approval: id },
        { approval: id },
        { approval: id },
      ]);
      await expect(d.approve(id)).resolves.toBe("done");
      // Also once it was made: the same one is never a second.
      await expect(sent()).resolves.toStrictEqual({ approval: id });
      await expect(kept(reply.id)).resolves.toStrictEqual([]);

      const wrong = L("shared.rpcShapes.invalidRequestField", {
        field: "clientId",
      });
      const next = await d.ask();
      await expect(refusal(sent(TREE, next.id))).resolves.toBe(wrong);
      await asksFor(d, reply.id, { title: "Another" });
      await expect(refusal(sent(TREE, next.id))).resolves.toBe(wrong);
      for (const odd of ["", "request-1", `${randomUUID()} `]) {
        await expect(refusal(sent(TREE, next.id, odd))).resolves.toBe(wrong);
      }
      expect(d.fake.calls.filter((c) => c.name === CREATE.name)).toHaveLength(
        1
      );
    }, 60_000);

    it("keeps nothing of what a person asked for in a card once their data is erased", async () => {
      const d = await desk();
      const room = await new PostgresChannels(d.s.pool, d.s.chat).createChannel(
        { id: owner },
        {
          agentIds: [d.agent.id],
          name: `cards-${(serial += 1)}`,
          people: [d.actor],
        }
      );
      const reply = await d.ask(
        [read(), say("One issue is open")],
        room,
        `@${d.handle} which issues are open?`
      );
      const first = approvalOf(await d.call(reply.id, CREATE.name, TREE));
      await expect(d.approve(first)).resolves.toBe("done");
      await d.call(reply.id, CREATE.name, { title: "Another" });
      await expect(kept(reply.id)).resolves.toHaveLength(1);
      await d.s.admin.removePerson(owner, d.actor);
      await d.s.admin.purgePerson(owner, d.actor);
      await expect(kept(reply.id)).resolves.toStrictEqual([]);
    }, 60_000);

    it("asks for no change where the agent may only read", async () => {
      const d = await desk({ level: "read" });
      const reply = await d.ask();
      await expect(refusal(d.call(reply.id, CREATE.name, TREE))).resolves.toBe(
        L("core.screens.readOnly")
      );
      const after = await d.reply();
      expect(after.proposal).toBeUndefined();
    }, 60_000);

    const LOST: [string, (d: Desk) => Promise<unknown>][] = [
      [
        "the agent lost the service",
        async (d) => {
          await d.grant("none");
        },
      ],
      [
        "the access was given again",
        async (d) => {
          await d.grant("none");
          await d.grant("write");
        },
      ],
      [
        "cards were stopped",
        async (d) => {
          await d.allow(false);
        },
      ],
      [
        "cards were stopped and allowed again",
        async (d) => {
          await d.allow(false);
          await d.allow(true);
        },
      ],
      [
        "the connector was removed",
        async (d) => {
          await d.s.connectors.remove(owner, d.id);
        },
      ],
      [
        "the agent was archived",
        async (d) => await d.s.agents.archive(owner, d.agent.id, true),
      ],
      [
        "the service was signed in to again",
        async (d) =>
          await sql.query(
            "UPDATE connectors SET signed_in_at = signed_in_at + 1 WHERE id = $1",
            [d.id]
          ),
      ],
      [
        "what they asked was deleted",
        async (d) => {
          await d.edits.delete(
            d.actor,
            { messageId: await d.question() },
            Date.now()
          );
        },
      ],
      [
        "the person was suspended",
        async (d) =>
          await sql.query("UPDATE people SET suspended_at = 1 WHERE id = $1", [
            d.actor,
          ]),
      ],
    ];

    it.each(LOST)(
      "closes once %s: nothing opens, is read or is sent",
      async (_, lose) => {
        const d = await desk();
        const reply = await d.ask();
        const approval = approvalOf(await d.call(reply.id, CREATE.name, TREE));
        await lose(d);
        const before = d.fake.calls.length;
        const asked = d.fake.asked.length;
        await closed(d, reply.id);
        expect(d.fake.asked).toHaveLength(asked);
        await refusal(d.approve(approval));
        expect(d.fake.calls).toHaveLength(before);
      },
      60_000
    );

    it("closes while another version of the answer is there, and opens with its own", async () => {
      const d = await desk();
      const reply = await d.ask();
      const messageId = await d.question();
      const again = async (): Promise<number | undefined> =>
        await d.edits.edit(
          d.actor,
          {
            answerAgain: true,
            expectedAt: 0,
            messageId,
            text: "Which ones are closed?",
          },
          Date.now()
        );
      const approval = approvalOf(await d.call(reply.id, CREATE.name, TREE));
      await expect(refusal(again())).resolves.toBe(
        L("core.messageEdits.unsettled")
      );
      await d.s.tools.decide(d.actor, approval, "refused");

      d.s.steps.push(say("None is closed"));
      const expectedAt = await again();
      await d.settle();
      const asked = d.fake.asked.length;
      await closed(d, reply.id);
      expect(d.fake.asked).toHaveLength(asked);

      await d.edits.show(
        d.actor,
        {
          messageId,
          n: 1,
          ...(expectedAt === undefined ? {} : { expectedAt }),
        },
        Date.now()
      );
      const opened = await d.s.screens.open(d.actor, reply.id);
      expect(opened.result.structuredContent).toStrictEqual({ issues: [7] });
    }, 60_000);

    it.each([
      ["the page", "resources/read"],
      ["a reading", "tools/call"],
    ])(
      "gives nothing of %s when the access goes while the service answers",
      async (_, rpc) => {
        const d = await desk();
        const reply = await d.ask();
        let taken = false;
        d.fake.before = async () => {
          // The body was just kept: this is the request it stands for. Its
          // answer only comes once the access is gone.
          if (d.fake.asked.at(-1)?.rpc === rpc && !taken) {
            taken = true;
            await d.grant("none");
          }
          return false;
        };
        const attempt =
          rpc === "tools/call"
            ? d.call(reply.id, FIND.name)
            : d.s.screens.open(d.actor, reply.id);
        await expect(refusal(attempt)).resolves.toBe(
          L("shared.connectorScreen.closed")
        );
        expect(taken).toBeTruthy();
      },
      60_000
    );

    it("does not open what it can't, and says why in our words", async () => {
      const d = await desk();
      const reply = await d.ask();
      const opening = async (): Promise<string> =>
        await refusal(d.s.screens.open(d.actor, reply.id));
      const { resources } = d.fake;
      resources[ADDRESS] = page({ mimeType: "text/html" });
      await expect(opening()).resolves.toBe(L("core.screens.invalid"));
      resources[ADDRESS] = page({
        text: "x".repeat(SCREEN_LIMITS.page + 1),
      });
      await expect(opening()).resolves.toBe(L("core.screens.tooLarge"));
      resources[ADDRESS] = page({
        _meta: { ui: { csp: { connectDomains: ["https://x.example"] } } },
      });
      await expect(opening()).resolves.toBe(L("core.screens.origins"));
      resources[ADDRESS] = page();
      d.fake.answers[FIND.name] = () =>
        text("x".repeat(SCREEN_LIMITS.result + 1));
      await expect(opening()).resolves.toBe(L("core.screens.tooLarge"));
      d.fake.answers[FIND.name] = () => ({
        content: [{ text: "private-error", type: "text" }],
        isError: true,
      });
      await expect(opening()).resolves.toBe(L("core.screens.failed"));
      d.fake.answers[FIND.name] = () => text("private-answer");
      d.fake.before = (_, res) => {
        res.writeHead(503);
        res.end("private-error");
        return true;
      };
      await expect(opening()).resolves.toBe(L("core.screens.failed"));
      delete d.fake.before;
      d.fake.tools = [PLAIN];
      await expect(opening()).resolves.toBe(L("core.screens.gone"));
      // The answer in text never went anywhere.
      await expect(d.reply()).resolves.toMatchObject({ status: "done" });
    }, 60_000);

    // The team lets agents reach another address, and not this one.
    const leavesOut = async (d: Desk): Promise<void> => {
      const { destinations } = await d.s.connectors.list(owner);
      await d.s.connectors.setDestinations(owner, {
        domains: ["example.com"],
        restricted: true,
        revision: destinations.revision,
      });
    };
    const leavesNoneOut = async (): Promise<void> => {
      await sql.query("DELETE FROM allowed_destinations");
      await sql.query("DELETE FROM activity WHERE kind LIKE 'destination.%'");
    };

    it("reaches no service the team left out", async () => {
      const d = await desk();
      const reply = await d.ask();
      await leavesOut(d);
      const before = d.fake.asked.length;
      const said = await refusal(d.s.screens.open(d.actor, reply.id));
      await leavesNoneOut();
      expect(said).toBe(
        L("core.destinations.blocked", { place: placeOf(new URL(d.fake.url)) })
      );
      expect(d.fake.asked).toHaveLength(before);
    }, 60_000);

    it.each([
      ["the page", "resources/read"],
      ["a reading", "tools/call"],
    ])(
      "asks for nothing of %s where the team leaves the service out as it goes",
      async (_, rpc) => {
        const d = await desk();
        const reply = await d.ask();
        const before = d.fake.asked.filter((a) => a.rpc === rpc).length;
        let out = false;
        d.s.way.on = async (body) => {
          if (!out && body.includes(`"${rpc}"`)) {
            out = true;
            await leavesOut(d);
          }
        };
        const said = await refusal(
          rpc === "tools/call"
            ? d.call(reply.id, FIND.name)
            : d.s.screens.open(d.actor, reply.id)
        );
        await leavesNoneOut();
        expect(out).toBeTruthy();
        expect(said).toBe(
          L("core.destinations.blocked", {
            place: placeOf(new URL(d.fake.url)),
          })
        );
        expect(d.fake.asked.filter((a) => a.rpc === rpc)).toHaveLength(before);
      },
      60_000
    );

    it("asks for so many things in a minute, whatever page asks", async () => {
      const d = await desk();
      const reply = await d.ask();
      const said: string[] = [];
      for (let i = 0; i <= SCREEN_LIMITS.perMinute; i += 1) {
        said.push(await refusal(d.call(reply.id, "no_such_tool")));
      }
      expect(said.at(-1)).toBe(L("core.screens.busy"));
      expect(
        said.filter((words) => words === L("core.screens.busy"))
      ).toHaveLength(1);
    }, 60_000);
  }
);
