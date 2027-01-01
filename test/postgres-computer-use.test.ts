// An agent that runs code to answer on PostgreSQL (docs/agent-computers.md):
// what of a message goes to its computer, who may have it used, that a
// permission lost, a stop or the end of the answer ends it, and that a script
// and a connected service never meet in one answer. The door and the link are
// the real ones, and the boxes, the AI and the service the test's own. Real
// PostgreSQL in Docker: only with POSTGRES_PROOF=1.
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { queryObjects } from "node:v8";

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
import { z } from "zod";

import { serviceFor } from "../src/core/ai/providers";
import type { AgentService, Transport } from "../src/core/ai/service";
import { PostgresAdministration } from "../src/core/postgres/administration";
import { agentChat } from "../src/core/postgres/agent-chat";
import { PostgresAttachmentRoom } from "../src/core/postgres/attachment-release";
import type { AttachmentRoom } from "../src/core/postgres/attachment-room";
import { PostgresChannels } from "../src/core/postgres/channels";
import { ComputerUse } from "../src/core/postgres/computer-use";
import { PostgresComputers } from "../src/core/postgres/computers";
import { PostgresConnectors } from "../src/core/postgres/connectors";
import { PostgresDocuments } from "../src/core/postgres/documents";
import type { Extract } from "../src/core/postgres/documents-rules";
import { olderMessages } from "../src/core/postgres/history";
import { PersonalMemories } from "../src/core/postgres/memories";
import { PostgresMessageEdits } from "../src/core/postgres/message-edits";
import { Computer } from "../src/core/postgres/open-computer";
import { openingFor } from "../src/core/postgres/opening";
import { PostgresPeople } from "../src/core/postgres/people";
import { PostgresRoutines } from "../src/core/postgres/routines";
import { sealer } from "../src/core/postgres/sealing";
import { answerRpc } from "../src/core/postgres/server-messages";
import { PostgresTeamHistory } from "../src/core/postgres/team-history";
import { PostgresWebSearch } from "../src/core/postgres/web-search";
import { PostgresWiki } from "../src/core/postgres/wiki";
import { remoteFetch } from "../src/core/remote-mcp/reach";
import { Runners } from "../src/core/runners/runners.ts";
import { extractAttachment } from "../src/core/wiki-extract";
import { RUN_ONLINE_SPEC, RUN_SPEC } from "../src/shared/agent-computer-tools";
import {
  AGENT_FILES,
  FILES_CHOSEN,
  FILES_OTHER_AGENTS,
} from "../src/shared/agent-files";
import { READ_TOOLS } from "../src/shared/agent-knowledge-tools";
import { FILE_SPEC, NO_FILE_RULE } from "../src/shared/agent-made-files";
import { SERVICE_TOOLS } from "../src/shared/agent-service-tools";
import { WEB_SPEC } from "../src/shared/agent-web-tools";
import { failureNote } from "../src/shared/agents";
import type { AgentLimits, AgentReplyView } from "../src/shared/agents";
import { AI_CATALOG } from "../src/shared/ai-providers";
import { L } from "../src/shared/lang";
import { MESSAGE_ATTACHMENTS } from "../src/shared/message-attachments";
import { TOOL_SPECS } from "../src/shared/tool-approvals";
import { MEMORY_PROMPT_BUDGET } from "../src/shared/types";
import { agentZip } from "./helpers/agent-zip";
import { FakeBox } from "./helpers/fake-box";
import { fakeRemote, text } from "./helpers/fake-remote-mcp";
import type { FakeRemote } from "./helpers/fake-remote-mcp";
import { fakeSearch } from "./helpers/fake-search-service";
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
import { runnerDoor } from "./helpers/runner-door";
import type { RunnerDoor } from "./helpers/runner-door";

const { owner } = FIXTURE;
const SHEET = "city;total\nFictional;1234\n";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x10]);
const b64 = (data: Buffer | string): string =>
  Buffer.from(data).toString("base64");
const csv = { data: b64(SHEET), name: "sales.csv" };
const plan = { data: b64(PNG), mime: "image/png", name: "plan.png" };
const bill = { data: b64("%PDF-1.4 fictional"), name: "bill.pdf" };
// Only a computer opens it.
const bundle = { data: b64("PK made up"), name: "notes.zip" };

// What reads a document for an agent with no computer, as a server always has.
const asText: Extract = async (_, bytes) =>
  await Promise.resolve(bytes.toString());

type Step = (sent: string) => Said | Promise<Said>;
let calls = 0;
const command =
  (name: string, args: Record<string, unknown>): (() => Said) =>
  () => ({ calls: [{ args, id: `call_${(calls += 1)}`, name }] });
const calling = (name: string, args: Record<string, unknown>): Step =>
  command(name, args);
const runs = (script: string, ...attach: string[]): Step =>
  calling("run_code", { attach, script });
const say =
  (words: string): Step =>
  () => ({ text: words });

const deliver = (proof: object, more: object = {}) =>
  command("deliver_result", {
    title: "Sales by city",
    state: "done",
    needs: "Check the totals",
    link: "https://example.org",
    proof,
    ...more,
  });
const observed = (sent: string) => {
  const { input } = z
    .object({ input: z.array(z.object({ output: z.string().optional() })) })
    .parse(JSON.parse(sent));
  return z
    .object({
      check: z.string(),
      images: z.array(z.object({ id: z.string() })).default([]),
    })
    .parse(JSON.parse(input.at(-1)?.output ?? ""));
};

const offers = (sent: string | undefined, tool: { description: string }) =>
  sent?.includes(JSON.stringify(tool.description));

// The round got the sheet as text, and no computer.
const expectText = (sent: string | undefined): void => {
  expect(sent).toContain("Fictional;1234");
  expect(sent).not.toContain("/work/");
  expect(offers(sent, RUN_SPEC)).toBeFalsy();
};

// Whether a round hears that no file goes with its answer.
const noFile = (sent: string | undefined) =>
  sent?.includes(JSON.stringify(NO_FILE_RULE).slice(1, -1));

// Whether a round offers to propose a to-do, and a page of the wiki. The day
// comes after the description each is sent with.
const proposes = (sent: string | undefined) =>
  [TOOL_SPECS.create_task, TOOL_SPECS.create_wiki_page].map((t) =>
    sent?.includes(JSON.stringify(t.description).slice(0, -1))
  );

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "ok";
}

// What the card of a request to a service says that came before it.
const cameBefore = (reply?: AgentReplyView) => {
  if (reply?.proposal?.tool !== "service_propose") {
    throw new Error(`No request: ${JSON.stringify(reply)}`);
  }
  const { ranCode, readOutside } = reply.proposal;
  return { ranCode, readOutside };
};
const NOTHING = { ranCode: undefined, readOutside: undefined };
const READ_ONE = { ranCode: undefined, readOutside: true };

// The names of the tools a round was offered.
const Round = z.object({ tools: z.array(z.object({ name: z.string() })) });
const toolsOf = (sent: string | undefined): string[] =>
  Round.parse(JSON.parse(sent ?? "")).tools.map((t) => t.name);

const cardOf = (reply?: AgentReplyView) => {
  if (reply?.proposal?.tool !== "use_network") {
    throw new Error(`No request: ${JSON.stringify(reply)}`);
  }
  return reply.proposal;
};
// Whether its card offers the approval.
const approvable = (reply?: AgentReplyView): boolean =>
  cardOf(reply).status === "pending" && reply?.approvalUnavailable !== true;
const beforeNetwork = (reply?: AgentReplyView) => {
  const { ranCode, readOutside } = cardOf(reply);
  return { ranCode, readOutside };
};

// Long enough for a busy machine: one second isn't.
const SOON = { timeout: 15_000 };
const tooMany = (max: number): object => ({
  code: FILES_CHOSEN,
  message: L("core.postgresAgentFiles.chosenTooMany", { max }),
});
const started = async (box: FakeBox | undefined): Promise<void> => {
  await vi.waitFor(() => {
    expect(box?.busy).toBeTruthy();
  }, SOON);
};
const ended = async (box: FakeBox | undefined): Promise<void> => {
  await vi.waitFor(() => {
    expect(box?.env).toBeUndefined();
  }, SOON);
};

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "agents running code on PostgreSQL",
  () => {
    let alpha: ProofInstallation;
    let sql: Pool;
    let root = "";
    let pool: Pool;
    let admin: PostgresAdministration;
    let computers: PostgresComputers;
    let runners: Runners;
    let door: RunnerDoor;
    let remote: FakeRemote;
    let serial = 0;
    let analysts = "";
    const running: { stop: () => Promise<void> }[] = [];

    const server = async (
      o: {
        service?: AgentService;
        extract?: Extract;
        limits?: Partial<AgentLimits>;
        room?: AttachmentRoom;
        search?: PostgresWebSearch;
        with?: PostgresComputers;
      } = {}
    ) => {
      const key = Buffer.from(alpha.secrets.serverKey, "base64");
      const internal = [remote.origin];
      const connectors = new PostgresConnectors(pool, {
        callback: "https://popos.example/connectors/callback",
        fetch: remoteFetch({ internal }),
        internal,
        name: "PopOS",
        sealer: sealer(key, alpha.identity.id, "connectors v1"),
      });
      const sent: string[] = [];
      const steps: Step[] = [];
      const transport: Transport = async (_url, init) => {
        sent.push(init.body);
        return says("openai", await (steps.shift() ?? say("Done"))(init.body));
      };
      const service = serviceFor(
        { model: AI_CATALOG.openai.models[0].id, provider: "openai" },
        "fixture-ai-key-that-opens-nothing-1234",
        transport
      );
      if (service === undefined) {
        throw new Error("No such model");
      }
      const wired = agentChat(pool, {
        ...(o.room === undefined ? {} : { attachmentRoom: o.room }),
        computers: o.with ?? computers,
        connectors,
        deliver: () => {},
        extract: o.extract ?? asText,
        limits: { timeoutMs: 5000, ...o.limits },
        readPage: async (url) =>
          await Promise.resolve({
            text: `Ten a month at ${url}`,
            title: "Plans",
          }),
        revocations: revocationsOf(alpha),
        search: o.search,
        service: o.service ?? service,
      });
      running.push(wired.replies, wired.tools);
      await wired.replies.start();
      const settle = async (): Promise<void> => {
        await wired.replies.idle();
        await wired.chat.idle();
      };
      return { ...wired, connectors, sent, settle, steps };
    };
    type Server = Awaited<ReturnType<typeof server>>;

    // A computer whose link came in, with so many boxes.
    const connected = async (many = 1, network = true): Promise<FakeBox[]> => {
      const boxes = Array.from(
        { length: many },
        (_, i) => new FakeBox(`${i + 1}`)
      );
      const { id, key } = await computers.add(owner, `Main ${(serial += 1)}`);
      door.link(key, boxes, network);
      await vi.waitFor(() => {
        expect(runners.line(id).free("code")).toBe(many);
        expect(runners.line(id).free("code", true)).toBe(network ? many : 0);
      }, SOON);
      return boxes;
    };
    const agent = async (s: Server, allowed = true) => {
      const handle = `calc${(serial += 1)}`;
      const made = await s.agents.create(owner, {
        handle,
        name: handle,
        wiki: "read",
      });
      if (allowed) {
        await computers.setAccess(owner, { agentId: made.id, allowed });
      }
      return made;
    };
    // Someone whose role lets them have an agent run code, or not.
    const joins = async (may = true) => {
      const { code } = await admin.createInvite(owner, { role: "member" });
      const out = await new PostgresPeople(pool).join(
        code,
        `Fictional ${(serial += 1)}`
      );
      if ("error" in out) {
        throw new Error(out.error);
      }
      const { id } = out.person;
      // One for all of them: an installation has only so many.
      if (analysts === "") {
        const { role } = await admin.createRole(owner, {
          name: "Analysts",
          permissions: ["use_computers"],
        });
        analysts = role.id;
      }
      const change = async (add: string[], remove: string[]) => {
        await admin.changePersonRoles(owner, id, { add, remove });
      };
      if (may) {
        await change([analysts], []);
      }
      return {
        id,
        loses: async () => {
          await change([], [analysts]);
        },
      };
    };

    const desk = async (
      s: Server,
      o: { agent?: boolean; person?: boolean } = {}
    ) => {
      const person = await joins(o.person);
      const its = await agent(s, o.agent);
      const dm = await s.agents.openDm(person.id, its.id);
      const send = async (more: Record<string, unknown> = {}) => {
        await answerRpc(s.chat, { id: person.id }, "sendMessage", {
          conversationId: dm.id,
          text: "What do the sales add up to?",
          ...more,
        });
      };
      const reply = async (): Promise<AgentReplyView | undefined> => {
        const all = await s.replies.replies(person.id, dm.id);
        return all.toSorted((a, b) => b.createdAt - a.createdAt)[0];
      };
      const ask = async (steps: Step[], more?: Record<string, unknown>) => {
        s.steps.push(...steps);
        await send(more);
        await s.settle();
        return await reply();
      };
      return { agent: its, ask, dm, person, reply, send };
    };
    // Boxes no answer holds, as the server has it right now. Read as soon as an
    // answer ends: the check every few seconds would free one too, only later.
    const free = (): number =>
      runners
        .withRoom("code")
        .reduce((sum, [, line]) => sum + line.free("code"), 0);
    const agreed = { shareAnyFile: true, shareFiles: true };
    const withSheet = { files: [csv], ...agreed };

    beforeAll(async () => {
      process.env.TUCANO_LOCALE = "en";
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-run-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("An installation is needed");
      }
      alpha = first;
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
      remote = await fakeRemote({
        tools: [
          {
            annotations: { readOnlyHint: true },
            description: "Finds issues",
            inputSchema: { properties: {}, type: "object" },
            name: "find_issues",
          },
          {
            description: "Closes an issue",
            inputSchema: { properties: {}, type: "object" },
            name: "close_issue",
          },
        ],
      });
      remote.answers.find_issues = () => text("Two issues");
    }, 300_000);

    beforeEach(async () => {
      remote.calls.length = 0;
      pool = await startInstallation(alpha);
      runners = new Runners();
      computers = new PostgresComputers(pool, {
        runners,
        server: "https://popos.example",
      });
      admin = new PostgresAdministration(pool);
      door = await runnerDoor(computers, runners);
    });

    afterEach(async () => {
      await Promise.all(
        running.splice(0).map(async (r) => {
          await r.stop();
        })
      );
      await door.close();
      await sql.query("DELETE FROM runners");
      await sql.query("DELETE FROM computer_access");
      await sql.query("DELETE FROM agent_pause");
      // An installation has only so many at work.
      await sql.query(
        "UPDATE agents SET archived_at = created_at WHERE archived_at IS NULL"
      );
      await pool.end();
    });

    afterAll(async () => {
      await remote?.close();
      await sql?.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      if (root !== "") {
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    it("reads a spreadsheet sent with the message and answers with what it found", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      let step: unknown;
      const reply = await d.ask(
        [
          runs("cat /work/sales.csv"),
          async () => {
            step = await d.reply();
            // Still the same one.
            expect(box?.env).toBeDefined();
            return await runs("echo 1234")("");
          },
          say("They add up to 1234."),
        ],
        withSheet
      );
      expect(free()).toBe(1);
      expect(reply).toMatchObject({ status: "done" });
      expect(step).toMatchObject({ step: { kind: "computer" } });
      expect(box?.ran).toStrictEqual(["cat /work/sales.csv", "echo 1234"]);

      // The model hears where the file is, and gets only what the script wrote.
      const [first, second] = s.sent;
      expect(offers(first, RUN_SPEC)).toBeTruthy();
      expect(first).toContain(
        String.raw`on your computer: \"/work/sales.csv\"]`
      );
      expect(first).not.toContain("can't open");
      for (const kept of ["Fictional;1234", csv.data]) {
        expect(first).not.toContain(kept);
      }
      expect(second).toContain("Fictional;1234");

      await ended(box);
      const { rows: receipts } = await sql.query(
        "SELECT status, tool FROM reply_receipts WHERE reply_id = $1 ORDER BY round",
        [reply?.id]
      );
      expect(receipts).toStrictEqual([
        { status: "ok", tool: "run_code" },
        { status: "ok", tool: "run_code" },
        { status: "ok", tool: null },
      ]);
      const { rows: used } = await sql.query(
        "SELECT detail FROM activity WHERE kind = 'computer.used' AND person_id = $1",
        [d.person.id]
      );
      expect(used).toHaveLength(1);
      expect(JSON.stringify(used)).not.toMatch(/sales|1234/u);
    }, 60_000);

    it("shows a picture to the model and puts it on the computer too", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      // Any file goes there too only for an agent the person allowed.
      await expect(
        d.send({ ...withSheet, shareFilesWith: ["another"] })
      ).rejects.toMatchObject({ code: FILES_OTHER_AGENTS });
      await d.ask([runs("cat /work/plan.png")], {
        ...withSheet,
        images: [plan],
        shareFilesWith: [d.agent.id],
      });
      expect(s.sent[0]).toContain(b64(PNG));
      expect(s.sent[0]).toContain("/work/sales.csv");
      expect(box?.ran).toHaveLength(1);
      expect(s.sent[1]).not.toContain("No such file");
    }, 60_000);

    it("gives a computer agent the ZIP text without putting the archive in its box", async () => {
      const [box] = await connected();
      const s = await server({ extract: extractAttachment });
      const d = await desk(s);
      await d.ask([runs("cat /work/notes.zip")], {
        ...agreed,
        shareZip: true,
        shareFilesWith: [d.agent.id],
        files: [{ name: "notes.zip", data: b64(await agentZip()) }, csv],
      });
      expect(s.sent[0]).toContain("cherry");
      expect(s.sent[0]).toContain("/work/sales.csv");
      expect(s.sent[0]).not.toMatch(/withheld|notes\.zip/u);
      expect(box?.ran).toHaveLength(1);
      expect(s.sent[1]).toContain("No such file");
    }, 60_000);

    it("still gives only the text of the ZIP when it answers again with the internet", async () => {
      await withNetwork();
      await connected();
      const s = await server({ extract: extractAttachment });
      const d = await desk(s);
      const asked = await d.ask([asksNetwork], {
        ...agreed,
        shareZip: true,
        shareFilesWith: [d.agent.id],
        files: [{ name: "notes.zip", data: b64(await agentZip()) }, csv],
      });
      s.sent.length = 0;
      s.steps.push(runs("cat /work/notes.zip"), say("Read"));
      await s.tools.decide(d.person.id, cardOf(asked).id, "approved");
      await s.settle();
      expect(s.sent[0]).toContain("cherry");
      expect(s.sent[0]).toContain("/work/sales.csv");
      expect(s.sent[0]).not.toContain("notes.zip");
      expect(s.sent[1]).toContain("No such file");
    }, 60_000);

    it("rechecks the ZIP and the other documents if the computer goes away while the call waits", async () => {
      await connected();
      const attempted: string[] = [];
      const service: AgentService = {
        model: "fake",
        reply: async (request) => {
          attempted.push(JSON.stringify(request.input));
          if (attempted.length === 2) {
            // A change to the earlier message requires the first round to start over.
            await sql.query(
              "UPDATE messages SET text = 'Updated', edited_at = at + 1 WHERE text = 'Revise this figure'"
            );
            await sql.query("DELETE FROM runners");
            await door.close();
          }
          if ((await request.still?.()) !== true) {
            return { ok: false, reason: "unavailable" };
          }
          return { ok: true, cut: false, text: "Done" };
        },
      };
      const s = await server({ extract: extractAttachment, service });
      const d = await desk(s);
      await d.ask([], { text: "Revise this figure" });
      const reply = await d.ask([], {
        ...agreed,
        shareZip: true,
        shareFilesWith: [d.agent.id],
        files: [{ name: "notes.zip", data: b64(await agentZip()) }, csv],
      });
      expect(attempted[1]).toContain("/work/sales.csv");
      expect(attempted[2]).toContain("Updated");
      expect(attempted[2]).toContain("cherry");
      expect(attempted[2]).toContain("| Fictional | 1234 |");
      expect(reply?.status).toBe("done");
    }, 60_000);

    it("puts nothing there that the person did not agree to send", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      // Ticked where the option said only pictures and PDFs.
      await d.ask([runs("cat /work/sales.csv")], {
        files: [csv],
        images: [plan],
        shareFiles: true,
      });
      expect(s.sent[0]).toContain(b64(PNG));
      expect(s.sent[0]).toContain("can't open: 1 CSV file");
      expect(s.sent[0]).not.toMatch(/sales\.csv|plan\.png|on your computer:/u);
      expect(s.sent[1]).toContain("No such file");
      expect(box?.ran).toHaveLength(1);
      await ended(box);

      // Sent for any, with one of those it calls without a computer and nothing
      // the server reads for that one.
      const none = await agent(s, false);
      const channels = new PostgresChannels(pool, s.chat);
      const conversationId = await channels.createChannel(
        { id: owner },
        { name: `mixed-${(serial += 1)}`, people: [d.person.id] }
      );
      s.sent.length = 0;
      await d.send({
        ...agreed,
        conversationId,
        files: [bundle],
        images: [plan],
        text: `@${d.agent.handle} @${none.handle} look`,
      });
      await s.settle();
      expect(s.sent).toHaveLength(2);
      for (const body of s.sent) {
        expect(body).toContain("can't open: 1 file");
        expect(body).not.toContain("notes.zip");
      }
    }, 60_000);

    it("tells of the pictures that went only to the computer, once it is gone", async () => {
      await connected();
      const s = await server();
      const d = await desk(s);
      const images = Array.from({ length: 4 }, (_, i) => ({
        ...plan,
        name: `${i}.png`,
      }));
      await d.ask([], { ...agreed, images });
      expect(s.sent[0]).toContain("/work/3.png");
      expect(s.sent[0]).not.toContain(b64(PNG));
      await d.ask([], { text: "And now?" });
      expect(s.sent[1]).toContain("can't open: 4 pictures");
    }, 60_000);

    it("says so when the computer goes away before the first script", async () => {
      await connected();
      const s = await server();
      const d = await desk(s);
      const look = calling("wiki_index", {});
      await d.ask(
        [
          async (sent) => {
            await sql.query("DELETE FROM runners");
            await door.close();
            return await look(sent);
          },
        ],
        withSheet
      );
      expect(s.sent[1]).toContain("You can't run code any more");
      expect(offers(s.sent[1], RUN_SPEC)).toBeFalsy();
    }, 60_000);

    it("never runs code and searches the person's notes in one answer", async () => {
      await connected();
      const s = await server();
      const d = await desk(s);
      const notes = new PersonalMemories(pool, () => {});
      // The two newer ones fill what goes with every message.
      const half = MEMORY_PROMPT_BUDGET / 2 - 1;
      const texts = [
        "Old sale",
        "One".padEnd(half, "."),
        "Two".padEnd(half, "."),
      ];
      for (const [i, note] of texts.entries()) {
        const at = Date.now() - 100 + i;
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await notes.save(
          d.person.id,
          { op: "add", scope: "me", text: note },
          at
        );
      }
      const search = READ_TOOLS.search_memories;
      await d.ask([runs("ls")], withSheet);
      expect(offers(s.sent[0], search)).toBeTruthy();
      expect(offers(s.sent[1], search)).toBeFalsy();
      s.sent.length = 0;
      await d.ask([calling("search_memories", { query: "sale" })], withSheet);
      expect(offers(s.sent[0], RUN_SPEC)).toBeTruthy();
      expect(offers(s.sent[1], RUN_SPEC)).toBeFalsy();
    }, 60_000);

    it("proposes nothing once a script ran, not even a page of the wiki", async () => {
      await connected();
      const s = await server();
      const d = await desk(s);
      const page = { text: "They add up to 1234.", title: "Sales" };
      const reply = await d.ask(
        [
          runs("cat /work/sales.csv"),
          calling("create_wiki_page", page),
          say("They add up to 1234."),
        ],
        withSheet
      );
      expect(proposes(s.sent[0])).toStrictEqual([true, true]);
      expect(proposes(s.sent[1])).toStrictEqual([false, false]);
      const { rows } = await sql.query(
        "SELECT 1 FROM tool_approvals WHERE reply_id = $1",
        [reply?.id]
      );
      expect(rows).toStrictEqual([]);
    }, 60_000);

    it("starts each answer on an empty one, with the files of its message alone", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      await d.ask([runs("cat /work/sales.csv")], withSheet);
      await ended(box);
      // Sent without the choice, a file stays in the chat.
      await d.ask([runs("cat /work/notes.csv")], {
        files: [{ ...csv, name: "notes.csv" }],
      });
      expect(s.sent[2]).toContain("can't open: 1 CSV file");
      expect(s.sent[2]).not.toContain("on your computer:");
      expect(s.sent[3]).toContain("No such file");
      await ended(box);
      await d.ask([runs("cat /work/sales.csv")]);
      expect(s.sent[5]).toContain("No such file");
    }, 60_000);

    it("opens none for an answer that runs nothing", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      const checked = box?.opened.length;
      const reply = await d.ask([say("No need")], withSheet);
      expect(reply).toMatchObject({ status: "done" });
      expect(box?.opened).toHaveLength(checked ?? -1);
    }, 60_000);

    it("is offered only to a person who may, with an agent that may, while a computer is connected", async () => {
      const s = await server();
      const nothing = L("core.postgresAgentFiles.nothing");
      const without = async (d: Awaited<ReturnType<typeof desk>>) => {
        await expect(
          refusal(d.send({ ...agreed, files: [bundle] }))
        ).resolves.toBe(nothing);
        const before = s.sent.length;
        // One that asks for it anyway runs nothing.
        const reply = await d.ask([runs("ls")]);
        expect(offers(s.sent[before], RUN_SPEC)).toBeFalsy();
        expect(reply).toMatchObject({ reason: "incomplete", status: "failed" });
      };
      const early = await desk(s);
      await expect(computers.usableBy(early.person.id)).resolves.toStrictEqual(
        []
      );
      await without(early);

      const [box] = await connected();
      await expect(computers.usableBy(early.person.id)).resolves.toContain(
        early.agent.id
      );
      const unable = await desk(s, { person: false });
      await expect(computers.usableBy(unable.person.id)).resolves.toStrictEqual(
        []
      );
      await without(unable);
      const off = await desk(s, { agent: false });
      await expect(computers.usableBy(off.person.id)).resolves.not.toContain(
        off.agent.id
      );
      await without(off);
      expect(box?.ran).toStrictEqual([]);
    }, 90_000);

    it("sends any file in a channel only when every agent it calls has one", async () => {
      const boxes = await connected(2);
      const s = await server();
      const person = await joins();
      const [one, two, none] = [
        await agent(s),
        await agent(s),
        await agent(s, false),
      ];
      const channels = new PostgresChannels(pool, s.chat);
      const conversationId = await channels.createChannel(
        { id: owner },
        { name: `sheets-${(serial += 1)}`, people: [person.id] }
      );
      const send = async (words: string) =>
        await refusal(
          answerRpc(s.chat, { id: person.id }, "sendMessage", {
            ...agreed,
            conversationId,
            files: [bundle],
            text: words,
          })
        );
      await expect(
        send(`@${one.handle} @${none.handle} add these up`)
      ).resolves.toBe(L("core.postgresAgentFiles.nothing"));
      expect(s.sent).toHaveLength(0);
      await expect(
        send(`@${one.handle} @${two.handle} add these up`)
      ).resolves.toBe("ok");
      await s.settle();
      const views = await s.replies.replies(person.id, conversationId);
      expect(views.map((v) => v.status)).toStrictEqual(["done", "done"]);
      expect(
        s.sent.filter((body) => body.includes("/work/notes.zip"))
      ).toHaveLength(2);
      expect(boxes.flatMap((b) => b.ran)).toStrictEqual([]);
    }, 60_000);

    it("ends what runs once the person may no longer, and offers it no more", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      s.steps.push(runs("wait"), say("I could not"));
      await d.send(withSheet);
      await started(box);
      await d.person.loses();
      await s.settle();
      expect(s.sent[1]).toContain("not_allowed");
      expect(offers(s.sent[1], RUN_SPEC)).toBeFalsy();
      await expect(d.reply()).resolves.toMatchObject({ status: "done" });
      await ended(box);
    }, 60_000);

    it("ends what runs when the person stops the answer", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      s.steps.push(runs("wait"));
      await d.send(withSheet);
      await started(box);
      const view = await d.reply();
      await s.replies.cancel(d.person.id, view?.id ?? "");
      expect(free()).toBe(1);
      await ended(box);
      await s.settle();
      expect(s.sent).toHaveLength(1);
      await expect(d.reply()).resolves.toMatchObject({ status: "cancelled" });
    }, 60_000);

    it("ends what runs when the server stops", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      s.steps.push(runs("wait"));
      await d.send();
      await started(box);
      expect(free()).toBe(0);
      const stopping = s.replies.stop();
      expect(free()).toBe(1);
      await stopping;
      await ended(box);
      expect(s.sent).toHaveLength(1);
    }, 60_000);

    it("ends what runs with the time of the answer", async () => {
      const [box] = await connected();
      const s = await server({ limits: { timeoutMs: 500, workMs: 2000 } });
      const d = await desk(s);
      const before = Date.now();
      const reply = await d.ask([runs("wait")]);
      // Of its 2 seconds, and not of the 10 a script has at least.
      expect(Date.now() - before).toBeLessThan(8000);
      expect(free()).toBe(1);
      expect(reply).toMatchObject({ reason: "timeout", status: "failed" });
      await ended(box);
    }, 60_000);

    it("runs no more once the answer may not go on, whatever the person still may", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      await d.ask([
        runs("echo 1"),
        async (sent) => {
          // As if it had ended elsewhere: nothing tells this server so.
          await sql.query(
            "UPDATE agent_replies SET status = 'cancelled' WHERE requested_by = $1",
            [d.person.id]
          );
          return await runs("echo 2")(sent);
        },
      ]);
      expect(box?.ran).toStrictEqual(["echo 1"]);
      expect(free()).toBe(1);
    }, 60_000);

    it("starts over on an empty one", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      const wiki = new PostgresWiki(pool);
      const title = `Prices ${(serial += 1)}`;
      const write = async (body: string) => {
        await wiki.save(owner, { body, kind: "Project", title });
      };
      await write("One each");
      let left = -1;
      const reply = await d.ask(
        [
          calling("wiki_read", { page: title }),
          runs("cat /work/sales.csv"),
          async (sent) => {
            expect(free()).toBe(0);
            await write("Two each");
            return await say("They cost one each")(sent);
          },
          async (sent) => {
            left = free();
            return await runs("echo again")(sent);
          },
          say("Done again"),
        ],
        withSheet
      );
      expect(left).toBe(1);
      expect(reply).toMatchObject({ status: "done" });
      // Nothing of the first try goes with the second.
      expect(s.sent[3]).not.toContain("Fictional;1234");
      expect(box?.ran).toStrictEqual(["cat /work/sales.csv", "echo again"]);
      expect(free()).toBe(1);
    }, 60_000);

    it("keeps nothing of an answer in memory once it ended", async () => {
      const boxes = await connected(2);
      const s = await server();
      const [one, two] = [await desk(s), await desk(s)];
      await one.ask([runs("cat /work/sales.csv"), say("1234")], withSheet);
      // Nor of one that was stopped.
      s.steps.push(runs("wait"));
      await two.send(withSheet);
      await vi.waitFor(() => {
        expect(boxes.some((b) => b.busy)).toBeTruthy();
      }, SOON);
      const view = await two.reply();
      await s.replies.cancel(two.person.id, view?.id ?? "");
      await s.settle();
      // The check every few seconds may hold one until its next turn.
      await vi.waitFor(
        () => {
          expect({
            open: queryObjects(Computer, { format: "count" }),
            used: queryObjects(ComputerUse, { format: "count" }),
          }).toStrictEqual({ open: 0, used: 0 });
        },
        { interval: 500, timeout: 20_000 }
      );
    }, 60_000);

    it("leaves room for others when one person asks for two at once", async () => {
      const boxes = await connected(2);
      const s = await server();
      const [first, other] = [await desk(s), await desk(s)];
      const second = await s.agents.openDm(first.person.id, other.agent.id);
      s.steps.push(runs("wait"));
      await first.send();
      await vi.waitFor(() => {
        expect(boxes.some((b) => b.busy)).toBeTruthy();
      }, SOON);
      s.steps.push(runs("echo 2"), say("I could not"));
      await first.send({ conversationId: second.id });
      await vi.waitFor(() => {
        expect(s.sent).toHaveLength(3);
      }, SOON);
      // Nothing of the other answer: in a channel, others read what it says.
      expect(s.sent[2]).toContain("The computer is in use, and nothing ran.");
      expect(s.sent[2]).not.toMatch(/another answer|each person/iu);
      expect(free()).toBe(1);

      s.steps.push(runs("echo 3"), say("Done"));
      await other.send();
      await vi.waitFor(() => {
        expect(s.sent).toHaveLength(5);
      }, SOON);
      const ran = boxes.flatMap((b) => b.ran);
      expect(ran.toSorted()).toStrictEqual(["echo 3", "wait"]);

      // Once the first ends, it is theirs again.
      const view = await first.reply();
      await s.replies.cancel(first.person.id, view?.id ?? "");
      await s.settle();
      s.steps.push(runs("echo 4"), say("Done"));
      await first.send({ conversationId: second.id });
      await s.settle();
      expect(boxes.flatMap((b) => b.ran)).toContain("echo 4");
    }, 60_000);

    // The files that went out with the messages of a conversation.
    const sentFiles = async (conversationId: string) => {
      const { rows } = await sql.query<{ data: Buffer; name: string }>(
        `SELECT f.name, f.data FROM message_attachments f
           JOIN messages m ON m.id = f.message_id
          WHERE m.conversation_id = $1 AND m.author_kind = 'agent'
          ORDER BY m.seq, f.ordinal`,
        [conversationId]
      );
      return rows.map(({ data, name }) => [name, data.toString("latin1")]);
    };

    it("ends repeated lookups even when run and image references are fresh", async () => {
      const [box] = await connected();
      box?.makes.set("/work/plot.png", PNG);
      const s = await server();
      const d = await desk(s);
      await d.ask([
        runs("check", "plot.png"),
        runs("check", "plot.png"),
        say("Done"),
      ]);
      expect(observed(s.sent[1] ?? "").check).not.toBe(
        observed(s.sent[2] ?? "").check
      );
      expect(offers(s.sent[2], RUN_SPEC)).toBeFalsy();
    }, 60_000);

    it("binds a result to this reply's run and image through publication and reload", async () => {
      const [box] = await connected();
      box?.makes.set("/work/plot.png", PNG);
      const s = await server();
      const d = await desk(s);
      const reply = await d.ask([
        runs("private-script", "plot.png"),
        (sent) => {
          const { check, images } = observed(sent);
          return deliver({ ran: check, image: images[0]?.id })();
        },
      ]);
      const read = await openingFor(pool, d.person);
      const answer = read.messages.find((m) => m.id === reply?.answerId);
      const image = answer?.attachments?.[0]?.id;
      expect(image).toBeTruthy();
      expect(answer).toMatchObject({
        text: "Sales by city",
        result: {
          status: "checked",
          image,
          run: 1,
          passed: true,
          needs: "Check the totals",
          link: "https://example.org/",
        },
      });
      expect(JSON.stringify(answer)).not.toContain("private-script");
      const older = await olderMessages(pool, d.person, {
        conversationId: d.dm.id,
        before: Date.now() + 1,
      });
      expect(
        older.messages.find((m) => m.id === answer?.id)?.result
      ).toStrictEqual(answer?.result);
      const stranger = await joins();
      await expect(
        olderMessages(pool, stranger, {
          conversationId: d.dm.id,
          before: Date.now() + 1,
        })
      ).rejects.toThrow(/.+/u);
      const old = observed(s.sent[1] ?? "");
      await expect(
        d.ask([runs("new", "plot.png"), deliver({ ran: old.check })])
      ).resolves.toMatchObject({ status: "failed" });
      await expect(
        d.ask([runs("new", "plot.png"), deliver({ image })])
      ).resolves.toMatchObject({ status: "failed" });
    }, 60_000);

    it("keeps a stopped result and a failed check distinct and drops the card on request deletion", async () => {
      await connected();
      const s = await server();
      const d = await desk(s);
      const answer = async (id: string | undefined) => {
        const page = await openingFor(pool, d.person);
        return page.messages.find((m) => m.id === id)?.result;
      };
      const stopped = await d.ask([deliver({}, { state: "stopped" })]);
      await expect(answer(stopped?.answerId)).resolves.toMatchObject({
        status: "stopped",
        needs: "Check the totals",
      });
      await new PostgresMessageEdits(pool, s.chat, () => {}).delete(
        d.person.id,
        { messageId: stopped?.requestId ?? "" },
        Date.now()
      );
      await expect(answer(stopped?.answerId)).resolves.toBeUndefined();
      const failed = await d.ask([
        runs("cat missing"),
        (sent) => deliver({ ran: observed(sent).check })(),
      ]);
      await expect(answer(failed?.answerId)).resolves.toMatchObject({
        status: "unchecked",
        run: 1,
        passed: false,
      });
      const skipped = await d.ask([deliver({ not_checked: "No access" })]);
      await expect(answer(skipped?.answerId)).resolves.toMatchObject({
        status: "unchecked",
        unchecked: "No access",
      });
      await expect(
        d.ask([deliver({ not_checked: "No access" }, { link: "file:///bad" })])
      ).resolves.toMatchObject({ status: "failed" });
    }, 60_000);

    it("withdraws the proof if the files cannot be kept", async () => {
      const [box] = await connected();
      box?.makes.set("/work/plot.png", PNG);
      const s = await server({ room: { person: 1024 ** 3, team: 0 } });
      const d = await desk(s);
      const reply = await d.ask([
        runs("check", "plot.png"),
        (sent) => deliver({ image: observed(sent).images[0]?.id })(),
      ]);
      const read = await openingFor(pool, d.person);
      const answer = read.messages.find((m) => m.id === reply?.answerId);
      expect(answer?.attachments).toBeUndefined();
      expect(answer?.result).toStrictEqual({
        status: "unchecked",
        needs: "Check the totals",
      });
      const stopped = await d.ask([
        runs("check", "plot.png"),
        (sent) =>
          deliver(
            { image: observed(sent).images[0]?.id, not_checked: "No access" },
            { state: "stopped" }
          )(),
      ]);
      const page = await openingFor(pool, d.person);
      expect(
        page.messages.find((m) => m.id === stopped?.answerId)?.result
      ).toStrictEqual({
        status: "stopped",
        needs: "Check the totals",
        unchecked: "No access",
      });
    }, 60_000);

    it("publishes the before and after versions only in their own result", async () => {
      const [box] = await connected();
      box?.makes.set("/work/before.png", PNG);
      box?.makes.set(
        "/work/after.png",
        Buffer.concat([PNG, Buffer.from("updated")])
      );
      const s = await server();
      const d = await desk(s);
      const reply = await d.ask([
        runs("first", "before.png"),
        runs("second", "after.png"),
        (sent) =>
          deliver({
            image_before: observed(s.sent[1] ?? "").images[0]?.id,
            image: observed(sent).images[0]?.id,
          })(),
      ]);
      const read = await openingFor(pool, d.person);
      const answer = read.messages.find((m) => m.id === reply?.answerId);
      expect(answer?.attachments).toHaveLength(2);
      expect(answer?.result).toMatchObject({
        status: "checked",
        imageBefore: answer?.attachments?.[0]?.id,
        image: answer?.attachments?.[1]?.id,
      });
      await expect(
        d.ask([
          runs("first", "before.png"),
          runs("second", "after.png"),
          () => deliver({ image: observed(s.sent[4] ?? "").images[0]?.id })(),
        ])
      ).resolves.toMatchObject({ status: "failed" });
    }, 60_000);

    it("rolls back a result and its files without replaying the check when publication fails", async () => {
      const [box] = await connected();
      box?.makes.set("/work/plot.png", PNG);
      const s = await server();
      const d = await desk(s);
      await sql.query(
        "ALTER TABLE messages ADD CONSTRAINT no_result CHECK (reply_result IS NULL) NOT VALID"
      );
      try {
        await expect(
          d.ask([
            runs("check", "plot.png"),
            (sent) => deliver({ ran: observed(sent).check })(),
          ])
        ).resolves.toMatchObject({ status: "failed", reason: "interrupted" });
        expect(box?.ran).toStrictEqual(["check"]);
        await expect(sentFiles(d.dm.id)).resolves.toStrictEqual([]);
        const read = await openingFor(pool, d.person);
        expect(read.messages.some((m) => m.result !== undefined)).toBeFalsy();
      } finally {
        await sql.query("ALTER TABLE messages DROP CONSTRAINT no_result");
      }
    }, 60_000);

    it("rejects stale result references after replacing a file in one answer", async () => {
      const [box] = await connected();
      box?.makes.set("/work/plot.png", PNG);
      const s = await server();
      const d = await desk(s);
      let old = "";
      let image = "";
      const change: Step = (sent): Said => {
        const seen = observed(sent);
        old = seen.check;
        image = seen.images[0]?.id ?? "";
        box?.makes.set(
          "/work/plot.png",
          Buffer.concat([PNG, Buffer.from("new")])
        );
        return command("run_code", { script: "edit", attach: ["plot.png"] })();
      };
      await expect(
        d.ask([
          runs("check", "plot.png"),
          change,
          () => deliver({ ran: old })(),
        ])
      ).resolves.toMatchObject({ status: "failed" });
      expect(old).toBeTruthy();
      await expect(
        d.ask([runs("check", "plot.png"), change, () => deliver({ image })()])
      ).resolves.toMatchObject({ status: "failed" });
      expect(image).toBeTruthy();
      await expect(
        d.ask([
          runs("check", "plot.png"),
          change,
          (sent) => deliver({ ran: observed(sent).check })(),
        ])
      ).resolves.toMatchObject({ status: "done" });
    }, 60_000);

    it("refuses a ZIP made by the agent before attaching the reply", async () => {
      const [box] = await connected();
      box?.makes.set("/work/result.zip", await agentZip());
      const s = await server();
      const d = await desk(s);
      await d.ask([runs("make", "result.zip"), say("No attachment")]);
      expect(s.sent[1]).toContain("/work/result.zip");
      expect(s.sent[1]).toContain("Only a picture");
      await expect(sentFiles(d.dm.id)).resolves.toStrictEqual([]);
    }, 60_000);

    it("sends the files it made with its answer", async () => {
      const [box] = await connected();
      box?.makes.set("/work/sums.csv", Buffer.from("city,total\n"));
      box?.makes.set("/work/chart.png", PNG);
      box?.makes.set("/work/page.html", Buffer.from("<script>"));
      const s = await server();
      const d = await desk(s);
      const reply = await d.ask(
        [
          runs("make", "sums.csv", "chart.png", "page.html", "none.pdf"),
          say("The sums are attached"),
        ],
        withSheet
      );
      expect(reply).toMatchObject({ status: "done" });
      expect(s.sent[0]).toContain("goes out with your answer");
      const told = s.sent[1] ?? "";
      expect(told).toContain(
        String.raw`\"attached\":[\"sums.csv\",\"chart.png\"]`
      );
      expect(told).toContain("/work/page.html");
      expect(told).toContain("There is no such file.");
      // Nor does it write another file in the same answer.
      expect(offers(s.sent[0], FILE_SPEC)).toBeTruthy();
      expect(offers(told, FILE_SPEC)).toBeFalsy();
      expect(noFile(told)).toBeFalsy();
      await expect(sentFiles(d.dm.id)).resolves.toStrictEqual([
        ["sums.csv", "city,total\n"],
        ["chart.png", PNG.toString("latin1")],
      ]);
      // The next answer has none of them.
      await d.ask([say("Nothing more")]);
      await expect(sentFiles(d.dm.id)).resolves.toHaveLength(2);
    }, 60_000);

    it("says that they didn't go when there is no room for them", async () => {
      const [box] = await connected();
      box?.makes.set("/work/sums.csv", Buffer.from("city,total\n"));
      const s = await server({ room: { person: 1024 ** 3, team: 0 } });
      const d = await desk(s);
      const reply = await d.ask([
        runs("make", "sums.csv"),
        say("The sums are attached"),
      ]);
      expect(reply).toMatchObject({ status: "done" });
      await expect(sentFiles(d.dm.id)).resolves.toStrictEqual([]);
      const { rows } = await sql.query<{ text: string }>(
        "SELECT text FROM messages WHERE conversation_id = $1 AND author_kind = 'agent'",
        [d.dm.id]
      );
      expect(rows).toStrictEqual([
        {
          text: `The sums are attached\n\n${L("core.postgresMadeFiles.notKept")}`,
        },
      ]);
    }, 60_000);

    it("says it before the words of a cut answer, which goes on from where they end", async () => {
      const [box] = await connected();
      box?.makes.set("/work/sums.csv", Buffer.from("city,total\n"));
      const s = await server({ room: { person: 1024 ** 3, team: 0 } });
      const d = await desk(s);
      await d.ask([
        runs("make", "sums.csv"),
        () => ({ end: "cut", text: "The sums are" }),
      ]);
      const { rows } = await sql.query<{ text: string }>(
        "SELECT text FROM messages WHERE conversation_id = $1 AND author_kind = 'agent'",
        [d.dm.id]
      );
      expect(rows).toStrictEqual([
        { text: `${L("core.postgresMadeFiles.notKept")}\n\nThe sums are` },
      ]);
    }, 60_000);

    it.each([
      { attach: [], what: "no file went" },
      { attach: ["sums.csv"], what: "unless one went" },
    ])(
      "tells the rest of a cut answer that no file goes: $what with its first part",
      async ({ attach }) => {
        const [box] = await connected();
        box?.makes.set("/work/sums.csv", Buffer.from("city,total\n"));
        const s = await server();
        const d = await desk(s);
        const cut = await d.ask([
          runs("make", ...attach),
          () => ({ end: "cut", text: "The sums are" }),
        ]);
        await expect(sentFiles(d.dm.id)).resolves.toHaveLength(attach.length);
        await s.replies.continue(d.person.id, cut?.id ?? "");
        await s.settle();
        await expect(d.reply()).resolves.toMatchObject({ status: "done" });
        expect(s.sent.map(noFile)).toStrictEqual([
          false,
          false,
          attach.length === 0,
        ]);
      },
      60_000
    );

    it("sends none when the answer never goes out", async () => {
      const [box] = await connected();
      box?.makes.set("/work/sums.csv", Buffer.from("city,total\n"));
      const s = await server();
      const d = await desk(s);
      s.steps.push(runs("make", "sums.csv"), async () => {
        // Between the script and the answer, the agent is taken away.
        await s.agents.archive(owner, d.agent.id, true);
        return { text: "Attached" };
      });
      await d.send(withSheet);
      await s.settle();
      expect(s.sent[1]).toContain("sums.csv");
      await expect(sentFiles(d.dm.id)).resolves.toStrictEqual([]);
    }, 60_000);

    // A service whose changes an agent may ask for.
    const tracker = async (s: Server) => {
      const name = `Tracker ${(serial += 1)}`;
      const service = await s.connectors.connect(owner, {
        auth: "none",
        name,
        url: remote.url,
      });
      if (!("id" in service)) {
        throw new Error("Not connected");
      }
      return {
        allows: async (agentId: string) => {
          await s.connectors.setAccess(owner, {
            agentId,
            id: service.id,
            level: "write",
          });
        },
        finds: calling("service_read", {
          arguments: "{}",
          service: name,
          tool: "find_issues",
        }),
        lists: calling("service_tools", { query: "issue", service: name }),
        propose: calling("service_propose", {
          arguments: "{}",
          service: name,
          tool: "close_issue",
        }),
      };
    };

    it("says on what it asks of a service that code ran before", async () => {
      await connected();
      const s = await server();
      const [d, quiet] = [await desk(s), await desk(s)];
      const { allows, propose } = await tracker(s);
      await allows(d.agent.id);
      await allows(quiet.agent.id);
      const after = await d.ask(
        [runs("cat /work/sales.csv", "sales.csv"), propose],
        withSheet
      );
      // The file it attached is with the request, not lost.
      await expect(sentFiles(d.dm.id)).resolves.toStrictEqual([
        ["sales.csv", SHEET],
      ]);
      expect(after?.proposal).toMatchObject({
        call: "close_issue",
        ranCode: true,
        status: "pending",
      });
      const plain = await quiet.ask([propose]);
      expect(plain?.proposal).toMatchObject({ call: "close_issue" });
      expect(plain?.proposal).not.toHaveProperty("ranCode");
      // Nor when it asked for a computer and none was free.
      const { id } = await joins();
      const taken = await computers.open({
        agentId: d.agent.id,
        personId: id,
      });
      const nothingRan = await quiet.ask([
        runs("cat /work/sales.csv"),
        propose,
      ]);
      taken.close();
      expect(s.sent.at(-1)).toContain("Every environment is in use");
      expect(nothingRan?.proposal).toMatchObject({ call: "close_issue" });
      expect(nothingRan?.proposal).not.toHaveProperty("ranCode");
    }, 60_000);

    it("says so too when an earlier answer of the conversation ran it", async () => {
      await connected();
      // With room for one message, what ran comes only through others.
      const s = await server({ limits: { contextMessages: 1 } });
      const d = await desk(s);
      const { allows, propose } = await tracker(s);
      await allows(d.agent.id);
      await d.ask([runs("cat /work/sales.csv"), say("May I?")], withSheet);
      const yes = await d.ask([propose], { text: "Yes" });
      expect(yes?.proposal).toMatchObject({ ranCode: true });
      // Of the same agent, in a conversation with someone else, nothing did.
      const { id } = await joins();
      const dm = await s.agents.openDm(id, d.agent.id);
      s.steps.push(propose);
      await answerRpc(s.chat, { id }, "sendMessage", {
        conversationId: dm.id,
        text: "Close it",
      });
      await s.settle();
      const [other] = await s.replies.replies(id, dm.id);
      expect(other?.proposal).toMatchObject({ call: "close_issue" });
      expect(other?.proposal).not.toHaveProperty("ranCode");
    }, 60_000);

    // The message that called this answer.
    const calledBy = async (reply?: AgentReplyView): Promise<string> => {
      const { rows } = await sql.query<{ messageId: string }>(
        `SELECT request_id AS "messageId" FROM agent_replies WHERE id = $1`,
        [reply?.id]
      );
      return rows[0]?.messageId ?? "";
    };

    // Someone and an agent that may ask that service for changes, with a
    // computer only where it is asked for.
    const asking = async (s: Server, o: { computer?: boolean } = {}) => {
      const d = await desk(s, { agent: o.computer === true });
      const its = await tracker(s);
      await its.allows(d.agent.id);
      const edits = new PostgresMessageEdits(pool, s.chat, () => {});
      // The person deletes the message that called this answer, or changes its
      // words.
      const deletes = async (reply?: AgentReplyView) => {
        await edits.delete(
          d.person.id,
          { messageId: await calledBy(reply) },
          Date.now()
        );
      };
      const rewords = async (words: string, reply?: AgentReplyView) => {
        await edits.edit(
          d.person.id,
          { messageId: await calledBy(reply), text: words },
          Date.now()
        );
      };
      return { ...d, ...its, deletes, rewords };
    };

    // The addresses kept with an answer.
    const pagesOf = async (
      reply?: AgentReplyView
    ): Promise<string[] | null> => {
      const { rows } = await sql.query<{ pages: string[] | null }>(
        "SELECT m.web_pages AS pages FROM agent_replies r JOIN messages m ON m.id = r.answer_id WHERE r.id = $1",
        [reply?.id]
      );
      return rows[0]?.pages ?? null;
    };

    const roundsOf = async (reply?: AgentReplyView): Promise<number> => {
      const { rowCount } = await sql.query(
        "SELECT 1 FROM reply_receipts WHERE reply_id = $1",
        [reply?.id]
      );
      return rowCount ?? 0;
    };

    // While `work` runs, no round of an answer can be written down.
    const withoutReceipts = async (work: () => Promise<void>) => {
      await sql.query(
        "ALTER TABLE reply_receipts ADD CONSTRAINT refuse_receipt CHECK (false) NOT VALID"
      );
      try {
        await work();
      } finally {
        await sql.query(
          "ALTER TABLE reply_receipts DROP CONSTRAINT refuse_receipt"
        );
      }
    };

    it("says on what it asks of a service that it was sent a picture or a PDF", async () => {
      const s = await server();
      for (const sent of [{ images: [plan] }, { files: [bill] }]) {
        // oxlint-disable-next-line no-await-in-loop -- they share the AI's steps
        const d = await asking(s);
        // Neither with nothing, nor with what stays in the chat.
        // oxlint-disable-next-line no-await-in-loop -- one message after the other
        expect(cameBefore(await d.ask([d.propose]))).toStrictEqual(NOTHING);
        // oxlint-disable-next-line no-await-in-loop -- one message after the other
        expect(cameBefore(await d.ask([d.propose], sent))).toStrictEqual(
          NOTHING
        );
        // oxlint-disable-next-line no-await-in-loop -- one message after the other
        const reply = await d.ask([d.propose], { ...sent, shareFiles: true });
        expect(cameBefore(reply)).toStrictEqual(READ_ONE);
      }
    }, 60_000);

    it("says so too when an earlier answer of the conversation was sent one", async () => {
      // With room for one message, what it said comes only through others.
      const s = await server({ limits: { contextMessages: 1 } });
      const d = await asking(s);
      await d.ask([say("May I?")], { images: [plan], shareFiles: true });
      const yes = await d.ask([d.propose], { text: "Yes" });
      expect(s.sent.at(-1)).not.toContain(b64(PNG));
      expect(cameBefore(yes)).toStrictEqual(READ_ONE);

      // Of the same person with another agent, and of the same agent with
      // someone else, no answer was.
      const other = await agent(s, false);
      await d.allows(other.id);
      const { id } = await joins();
      for (const [personId, agentId] of [
        [d.person.id, other.id],
        [id, d.agent.id],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- they share the AI's steps
        const dm = await s.agents.openDm(personId, agentId);
        s.steps.push(d.propose);
        // oxlint-disable-next-line no-await-in-loop -- they share the AI's steps
        await answerRpc(s.chat, { id: personId }, "sendMessage", {
          conversationId: dm.id,
          text: "Close it",
        });
        // oxlint-disable-next-line no-await-in-loop -- they share the AI's steps
        await s.settle();
        // oxlint-disable-next-line no-await-in-loop -- they share the AI's steps
        const [reply] = await s.replies.replies(personId, dm.id);
        expect(cameBefore(reply)).toStrictEqual(NOTHING);
      }
    }, 60_000);

    it("says so in a channel, to whoever asks another agent there", async () => {
      const s = await server({ limits: { contextMessages: 1 } });
      const d = await asking(s);
      const reads = await agent(s, false);
      const { id } = await joins();
      const conversationId = await new PostgresChannels(
        pool,
        s.chat
      ).createChannel(
        { id: owner },
        { name: `read-${(serial += 1)}`, people: [d.person.id, id] }
      );
      const asks = async (step: Step, more: Record<string, unknown>) => {
        s.steps.push(step);
        await answerRpc(s.chat, { id }, "sendMessage", {
          conversationId,
          ...more,
        });
        await s.settle();
        const all = await s.replies.replies(id, conversationId);
        return all.find((r) => r.proposal !== undefined);
      };
      await d.send({
        conversationId,
        images: [plan],
        shareFiles: true,
        text: `@${reads.handle} look`,
      });
      await s.settle();
      expect(s.sent.at(-1)).toContain(b64(PNG));
      const reply = await asks(d.propose, {
        text: `@${d.agent.handle} close it`,
      });
      expect(s.sent.at(-1)).not.toContain(b64(PNG));
      expect(cameBefore(reply)).toStrictEqual(READ_ONE);
    }, 60_000);

    it("says so when an earlier answer opened a web page, also once its address is gone", async () => {
      const page = "https://example.com/plans";
      const s = await server({ limits: { contextMessages: 1 } });
      const d = await asking(s);
      await s.agents.update(owner, d.agent.id, { web: true });
      expect(cameBefore(await d.ask([d.propose]))).toStrictEqual(NOTHING);
      const read = await d.ask(
        [calling("web_read", { url: page }), say("May I?")],
        { text: `Read ${page}` }
      );
      expect(s.sent.at(-1)).toContain("Ten a month");
      const yes = await d.ask([d.propose], { text: "Yes" });
      expect(cameBefore(yes)).toStrictEqual(READ_ONE);
      await d.deletes(read);
      const again = await d.ask([d.propose], { text: "Yes, again" });
      expect(cameBefore(again)).toStrictEqual(READ_ONE);
    }, 60_000);

    it("goes on saying so once the words that asked for the page are others", async () => {
      const page = "https://example.com/plans";
      const s = await server({ limits: { contextMessages: 1 } });
      const d = await asking(s);
      await s.agents.update(owner, d.agent.id, { web: true });
      const read = await d.ask(
        [calling("web_read", { url: page }), say("May I?")],
        { text: `Read ${page}` }
      );
      await expect(pagesOf(read)).resolves.toStrictEqual([page]);
      await d.rewords("What do the plans cost?", read);
      await expect(pagesOf(read)).resolves.toBeNull();
      const yes = await d.ask([d.propose], { text: "Yes" });
      expect(cameBefore(yes)).toStrictEqual(READ_ONE);
    }, 60_000);

    it("says so when an earlier answer opened two web pages at once", async () => {
      const pages = ["https://example.com/plans", "https://example.com/terms"];
      const s = await server({ limits: { contextMessages: 1 } });
      const d = await asking(s);
      await s.agents.update(owner, d.agent.id, { web: true });
      const both: Step = async (sent) => {
        const asked = await Promise.all(
          pages.map(async (url) => await calling("web_read", { url })(sent))
        );
        return { calls: asked.flatMap((a) => a.calls ?? []) };
      };
      const read = await d.ask([both, say("May I?")], {
        text: `Read ${pages.join(" and ")}`,
      });
      await expect(pagesOf(read)).resolves.toStrictEqual(pages);
      const yes = await d.ask([d.propose], { text: "Yes" });
      expect(cameBefore(yes)).toStrictEqual(READ_ONE);
      // Nor does it depend on the addresses, which go with the message.
      await d.deletes(read);
      const again = await d.ask([d.propose], { text: "Yes, again" });
      expect(cameBefore(again)).toStrictEqual(READ_ONE);
    }, 60_000);

    it("says so when an earlier answer opened a web page and its rounds could not be written down", async () => {
      const page = "https://example.com/plans";
      const s = await server({ limits: { contextMessages: 1 } });
      const [d, other] = [await asking(s), await asking(s)];
      await s.agents.update(owner, d.agent.id, { web: true });
      await withoutReceipts(async () => {
        await other.ask([say("Hello")]);
        const read = await d.ask(
          [calling("web_read", { url: page }), say("May I?")],
          { text: `Read ${page}` }
        );
        expect(s.sent.at(-1)).toContain("Ten a month");
        await expect(roundsOf(read)).resolves.toBe(0);
      });
      const yes = await d.ask([d.propose], { text: "Yes" });
      expect(cameBefore(yes)).toStrictEqual(READ_ONE);
      // Where nothing was read, a round that was lost says nothing.
      const plain = await other.ask([other.propose], { text: "Yes" });
      expect(cameBefore(plain)).toStrictEqual(NOTHING);
    }, 60_000);

    // A server whose agents may search, and what answers its searches.
    const searching = async (fake: Awaited<ReturnType<typeof fakeSearch>>) => {
      const key = Buffer.from(alpha.secrets.serverKey, "base64");
      const search = new PostgresWebSearch(pool, {
        fetch: fake.fetch,
        sealer: sealer(key, alpha.identity.id, "web search v1"),
      });
      await search.connect(owner, "search-key-that-opens-nothing-1234");
      return await server({ limits: { contextMessages: 1 }, search });
    };

    it("says so when an earlier answer searched the web and its rounds could not be written down", async () => {
      const fake = await fakeSearch();
      try {
        const s = await searching(fake);
        const [d, failed] = [await asking(s), await asking(s)];
        const looks = calling("web_search", { query: "plans" });
        const asked = { searchWeb: true, text: "Find me plans" };
        await withoutReceipts(async () => {
          for (const [who, then] of [
            [d, say("May I?")],
            // One that ended with no words of its own.
            [failed, say("")],
          ] as const) {
            // oxlint-disable-next-line no-await-in-loop -- they share the AI's steps
            await s.agents.update(owner, who.agent.id, {
              web: true,
              webSearch: true,
            });
            // oxlint-disable-next-line no-await-in-loop -- they share the AI's steps
            const read = await who.ask([looks, then], asked);
            expect(s.sent.at(-1)).toContain("Ten a month");
            // oxlint-disable-next-line no-await-in-loop -- they share the AI's steps
            await expect(roundsOf(read)).resolves.toBe(0);
            // oxlint-disable-next-line no-await-in-loop -- they share the AI's steps
            await expect(pagesOf(read)).resolves.toBeNull();
          }
        });
        for (const who of [d, failed]) {
          // oxlint-disable-next-line no-await-in-loop -- they share the AI's steps
          const yes = await who.ask([who.propose], { text: "Yes" });
          expect(cameBefore(yes)).toStrictEqual(READ_ONE);
        }
      } finally {
        await fake.close();
      }
    }, 60_000);

    it("says so when an earlier answer searched the web", async () => {
      const fake = await fakeSearch();
      try {
        const s = await searching(fake);
        const d = await asking(s);
        await s.agents.update(owner, d.agent.id, {
          web: true,
          webSearch: true,
        });
        expect(cameBefore(await d.ask([d.propose]))).toStrictEqual(NOTHING);
        await d.ask([calling("web_search", { query: "plans" }), say("Yes?")], {
          searchWeb: true,
          text: "Find me plans",
        });
        const [first, second] = s.sent.slice(-2);
        expect(second).toContain("Ten a month");
        // What came of it goes to no connected service, nor asks for a change in one.
        for (const tool of Object.values(SERVICE_TOOLS)) {
          expect(offers(first, tool)).toBeTruthy();
          expect(offers(second, tool)).toBeFalsy();
        }
        const both = await d.ask(
          [calling("web_search", { query: "plans" }), d.propose],
          { searchWeb: true, text: "Find me plans" }
        );
        expect(both).not.toHaveProperty("proposal");
        const yes = await d.ask([d.propose], { text: "Yes" });
        expect(cameBefore(yes)).toStrictEqual(READ_ONE);
      } finally {
        await fake.close();
      }
    }, 60_000);

    // What the card says once this answer looked something up, and when only an earlier one did: with room for one
    // message, what it read comes only through others.
    const saysAfter = async (
      s: Server,
      looks: (d: Awaited<ReturnType<typeof asking>>) => Promise<Step> | Step
    ) => {
      const [own, other] = [await asking(s), await asking(s)];
      expect(cameBefore(await own.ask([own.propose]))).toStrictEqual(NOTHING);
      const now = await own.ask([await looks(own), own.propose]);
      const read = s.sent.at(-1);
      await other.ask([await looks(other), say("May I?")]);
      const yes = await other.ask([other.propose], { text: "Yes" });
      const next = s.sent.at(-1);
      return { later: cameBefore(yes), next, now: cameBefore(now), own, read };
    };

    it("says so when this answer or an earlier one read a document", async () => {
      const s = await server({ limits: { contextMessages: 1 } });
      const docs = new PostgresDocuments(pool, {
        extract: async (_, bytes) => await Promise.resolve(bytes.toString()),
      });
      const search = calling("docs_search", { folder: null, query: "amber" });
      const together: Step = async (sent) => {
        const [one, other] = await Promise.all([
          search(sent),
          calling("docs_list", { folder: null })(sent),
        ]);
        return { calls: [...(one.calls ?? []), ...(other.calls ?? [])] };
      };
      // A file this person and this agent alone may read.
      const given = async (d: Awaited<ReturnType<typeof asking>>) => {
        const { value: folder } = await docs.saveFolder(owner, {
          access: {
            agents: { [d.agent.id]: "read" },
            allAgents: null,
            everyone: null,
            people: { [d.person.id]: "edit" },
          },
          name: `Terms ${(serial += 1)}`,
          needsApproval: false,
          parentId: null,
          rule: "",
        });
        await docs.add(owner, {
          data: b64("The amber room"),
          folderId: folder.id,
          name: "Terms.txt",
        });
      };
      for (const look of [
        calling("docs_list", { folder: null }),
        search,
        calling("docs_read", { document: "Terms.txt" }),
        together,
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- they share the AI's steps
        const said = await saysAfter(s, async (d) => {
          await given(d);
          return look;
        });
        expect(said.read).toContain("amber room");
        expect(said.next).not.toContain("amber room");
        expect(said).toMatchObject({ later: READ_ONE, now: READ_ONE });
      }
    }, 90_000);

    it("says so when this answer or an earlier one read what a service said", async () => {
      const s = await server({ limits: { contextMessages: 1 } });
      const said = await saysAfter(s, (d) => d.finds);
      expect(said.read).toContain("Two issues");
      expect(said.next).not.toContain("Two issues");
      expect(said).toMatchObject({ later: READ_ONE, now: READ_ONE });

      // Of the same agent, in a conversation with someone else, nothing was read.
      const { id } = await joins();
      const dm = await s.agents.openDm(id, said.own.agent.id);
      s.steps.push(said.own.propose);
      await answerRpc(s.chat, { id }, "sendMessage", {
        conversationId: dm.id,
        text: "Close it",
      });
      await s.settle();
      const [other] = await s.replies.replies(id, dm.id);
      expect(cameBefore(other)).toStrictEqual(NOTHING);

      // Nor does a request from before the server kept it say so.
      await sql.query(
        "UPDATE tool_approvals SET args = args - 'readOutside' WHERE conversation_id = $1",
        [said.own.dm.id]
      );
      expect(cameBefore(await said.own.reply())).toStrictEqual(NOTHING);
    }, 60_000);

    it("says nothing of the team's wiki, nor of which tools a service has", async () => {
      const s = await server();
      const title = `Closing ${(serial += 1)}`;
      await new PostgresWiki(pool).save(owner, {
        body: "Close what is done",
        kind: "Project",
        title,
      });
      for (const [look, words] of [
        [calling("wiki_index", {}), title],
        [calling("wiki_search", { query: "done" }), "Close what is"],
        [calling("wiki_read", { page: title }), "Close what is"],
        [undefined, "Finds issues"],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- they share the AI's steps
        const said = await saysAfter(s, (d) => look ?? d.lists);
        expect(said.read).toContain(words);
        expect(said).toMatchObject({ later: NOTHING, now: NOTHING });
      }
    }, 90_000);

    it("says so when this answer or an earlier one had a document the server read", async () => {
      const s = await server({ limits: { contextMessages: 1 } });
      const d = await asking(s);
      expect(cameBefore(await d.ask([d.propose]))).toStrictEqual(NOTHING);
      const own = await d.ask([d.propose], withSheet);
      expect(s.sent.at(-1)).toContain("Fictional;1234");
      expect(cameBefore(own)).toStrictEqual(READ_ONE);
      const next = await d.ask([d.propose], { text: "Again" });
      expect(s.sent.at(-1)).not.toContain("Fictional;1234");
      expect(cameBefore(next)).toStrictEqual(READ_ONE);
    }, 60_000);

    it("reads a document here only for the agent that has no computer", async () => {
      await connected();
      const read: string[] = [];
      const s = await server({
        extract: async (_, bytes) => {
          read.push(bytes.toString());
          return await Promise.resolve(bytes.toString());
        },
      });
      const d = await desk(s);
      await d.ask([runs("cat /work/sales.csv")], withSheet);
      expect(s.sent[0]).not.toContain("Fictional;1234");
      expect(read).toStrictEqual([]);

      const none = await agent(s, false);
      const channels = new PostgresChannels(pool, s.chat);
      const conversationId = await channels.createChannel(
        { id: owner },
        { name: `mixed-${(serial += 1)}`, people: [d.person.id] }
      );
      s.sent.length = 0;
      await d.send({
        ...withSheet,
        conversationId,
        text: `@${d.agent.handle} @${none.handle} look`,
      });
      await s.settle();
      expect(read).toHaveLength(1);
      expect(s.sent).toHaveLength(2);
      const has = (words: string): number =>
        s.sent.filter((body) => body.includes(words)).length;
      expect([has("Fictional;1234"), has("/work/sales.csv")]).toStrictEqual([
        1, 1,
      ]);
    }, 60_000);

    // Sent before, without words for anybody.
    const sentBefore = async (
      d: Awaited<ReturnType<typeof desk>>,
      files: (typeof csv)[] = [csv]
    ) => {
      await d.send({ files, text: "" });
      const { rows } = await sql.query<{ id: string }>(
        `SELECT f.id FROM message_attachments f JOIN messages m ON m.id = f.message_id
          WHERE m.conversation_id = $1`,
        [d.dm.id]
      );
      return {
        chosenFiles: rows.map(({ id }) => id),
        shareFilesWith: [d.agent.id],
      };
    };

    it.each(["before", "after"])(
      "revokes a chosen computer %s the last provider check",
      async (when) => {
        await connected();
        let id = "";
        let called = false;
        const revoke = async (): Promise<void> => {
          await computers.setAccess(owner, { agentId: id, allowed: false });
        };
        const service: AgentService = {
          model: "fake",
          reply: async (request) => {
            if (when === "before") {
              await revoke();
            }
            if ((await request.still?.()) !== true) {
              return { ok: false, reason: "unavailable" };
            }
            called = true;
            if (when === "after") {
              await revoke();
            }
            return { ok: true, cut: false, text: "Must stay private" };
          },
        };
        const s = await server({ service });
        const d = await desk(s);
        ({ id } = d.agent);
        const chosen = await sentBefore(d);
        const reply = await d.ask([], {
          ...chosen,
          chosenComputer: true,
          pauseRevision: 0,
        });
        expect(called).toBe(when === "after");
        expect(reply).toMatchObject({ reason: "revoked", status: "refused" });
        const answer = await sql.query(
          "SELECT id FROM messages WHERE conversation_id = $1 AND author_kind = 'agent'",
          [d.dm.id]
        );
        expect(answer.rows).toHaveLength(0);
      },
      60_000
    );

    it("keeps matching pictures together after releasing the marked original", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      const room = new PostgresAttachmentRoom(pool, s.chat);
      const personId = d.person.id;
      const name = "map.png";
      const attachPicture = async (request: Record<string, unknown> = {}) => {
        box?.makes.set(`/work/${name}`, PNG);
        await d.ask([runs("make", name), say("Attached")], request);
        const { rows } = await sql.query<{ id: string }>(
          `SELECT f.id FROM message_attachments f JOIN messages m ON m.id = f.message_id
           WHERE m.conversation_id = $1 AND m.author_kind = 'agent' AND f.name = $2
           ORDER BY m.seq DESC LIMIT 1`,
          [d.dm.id, name]
        );
        return rows[0]?.id ?? "";
      };
      const original = await attachPicture();
      const { people, until } = await room.report(owner);
      const mark = people.find((p) => p.id === personId)?.part?.mark;
      const middle = await attachPicture();
      const latest = await attachPicture({
        chosenComputer: true,
        pauseRevision: 0,
        chosenFiles: [original],
        shareFiles: true,
        shareFilesWith: [d.agent.id],
        images: [{ ...plan, marks: original }],
        clientId: "revised-map",
      });
      const offer = async (id: string) =>
        await answerRpc(s.chat, { id: personId }, "fileChange", {
          id,
          open: true,
        });
      const ids = [original, middle, latest];
      expect(new Set(ids).size).toBe(3);
      const versions = ids.map((id) => ({ id, name }));
      await expect(offer(original)).resolves.toMatchObject({ versions });
      await expect(
        room.release(owner, { mark, personId, until })
      ).resolves.toMatchObject({ files: 1 });
      await expect(offer(original)).resolves.toBeNull();
      const remaining = { versions: versions.slice(1) };
      await expect(offer(middle)).resolves.toMatchObject(remaining);
      await expect(offer(latest)).resolves.toMatchObject(remaining);
    }, 60_000);

    it("links a renamed picture only to an explicit marked request", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      const attachPicture = async (
        name: string,
        request: Record<string, unknown> = {}
      ) => {
        box?.makes.set(`/work/${name}`, PNG);
        await d.ask([runs("make", name), say("Attached")], request);
        const { rows } = await sql.query<{ id: string }>(
          `SELECT f.id FROM message_attachments f JOIN messages m ON m.id = f.message_id
           WHERE m.conversation_id = $1 AND m.author_kind = 'agent' AND f.name = $2`,
          [d.dm.id, name]
        );
        expect(rows).toHaveLength(1);
        return rows[0]?.id ?? "";
      };
      const original = await attachPicture("map.png");
      const share = {
        chosenFiles: [original],
        shareFiles: true,
        shareFilesWith: [d.agent.id],
      };
      const chart = await attachPicture("revenue.png", {
        ...share,
        files: [bill],
      });
      await attachPicture("other.png", { ...share, images: [plan] });
      await attachPicture("wrong.png", {
        ...share,
        images: [{ ...plan, marks: chart }],
      });
      const request = {
        ...share,
        chosenComputer: true,
        pauseRevision: 0,
        clientId: "marked-map",
        images: [{ ...plan, marks: original }],
      };
      const revision = await attachPicture("map-v2.png", request);
      const offer = async (id: string) =>
        await answerRpc(s.chat, { id: d.person.id }, "fileChange", {
          id,
          open: true,
        });
      const versions = [
        { id: original, name: "map.png" },
        { id: revision, name: "map-v2.png" },
      ];
      await expect(offer(original)).resolves.toMatchObject({ versions });
      await expect(offer(revision)).resolves.toMatchObject({ versions });
      await expect(offer(chart)).resolves.toMatchObject({
        versions: [{ id: chart, name: "revenue.png" }],
      });
      await d.send(request);
      await expect(d.send({ ...request, images: [plan] })).rejects.toThrow(
        L("core.postgresChat.sendConflict")
      );
    }, 60_000);

    it("binds the selected source to the computer permission at send time", async () => {
      const [box] = await connected();
      box?.makes.set(
        "/work/calc.py.txt",
        Buffer.from("def count(): return 37")
      );
      const s = await server();
      const d = await desk(s);
      await d.ask([runs("make", "calc.py.txt"), say("Attached")]);
      const { rows } = await sql.query<{ id: string }>(
        `SELECT f.id FROM message_attachments f JOIN messages m ON m.id = f.message_id
        WHERE m.conversation_id = $1 AND f.name = 'calc.py.txt'`,
        [d.dm.id]
      );
      const id = rows[0]?.id ?? "";
      const access = async (allowed: boolean): Promise<void> => {
        await computers.setAccess(owner, { agentId: d.agent.id, allowed });
      };
      await access(false);
      await expect(
        answerRpc(s.chat, { id: d.person.id }, "fileChange", { id })
      ).resolves.toMatchObject({ computer: false, supported: true });
      const request = {
        text: "calc.py.txt line 1: change the result",
        chosenFiles: [id],
        shareFilesWith: [d.agent.id],
        chosenComputer: false,
        pauseRevision: 0,
        clientId: "one-source-request",
      };
      await s.replies.stop();
      await d.send(request);
      await access(true);
      s.sent.length = 0;
      await s.replies.start();
      await s.settle();
      expect(s.sent[0]).toContain("def count(): return 37");
      expect(s.sent[0]).not.toContain("/work/calc.py.txt");
      expect(offers(s.sent[0], RUN_SPEC)).toBeFalsy();
      await d.send(request);
      await expect(
        d.send({ ...request, chosenComputer: true })
      ).rejects.toThrow(L("core.postgresChat.sendConflict"));
      await expect(
        d.send({ ...request, clientId: "changed-before-write" })
      ).rejects.toMatchObject({ code: FILES_CHOSEN });
      s.sent.length = 0;
      await d.ask([runs("cat /work/calc.py.txt"), say("Done")], {
        ...request,
        chosenComputer: true,
        clientId: "with-computer",
      });
      expect(s.sent[0]).toContain("/work/calc.py.txt");
      expect(s.sent[1]).toContain("def count(): return 37");

      await s.replies.stop();
      await d.send({ ...request, chosenComputer: true, clientId: "revoked" });
      await access(false);
      s.sent.length = 0;
      await s.replies.start();
      await s.settle();
      expect(s.sent).toHaveLength(0);
      await expect(d.reply()).resolves.toMatchObject({
        reason: "revoked",
        status: "refused",
      });
    }, 60_000);

    it("puts a file of an earlier message on it once the person chose it", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      const chosen = await sentBefore(d);
      const read = runs("cat /work/sales (2).csv");
      await d.ask([read, say("Added up")], { ...chosen, ...withSheet });
      expect(s.sent[0]).toContain(
        String.raw`[Its files are on your computer: \"/work/sales.csv\"]\n[Files of earlier messages here, which came along with this one and are on your computer: \"/work/sales (2).csv\"]`
      );
      expect(s.sent[1]).toContain("Fictional;1234");
      await ended(box);

      // The next message has none of them.
      s.sent.length = 0;
      await d.ask([read, say("Gone")]);
      expect(s.sent[0]).toContain("can't open: 1 CSV file]");
      expect(s.sent[1]).not.toContain("Fictional;1234");
    }, 60_000);

    it("ends what runs once the message with a file the person chose is deleted", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      const chosen = await sentBefore(d);
      s.steps.push(runs("wait"), say("I could not"));
      await d.send(chosen);
      await started(box);
      const { rows } = await sql.query<{ messageId: string }>(
        `SELECT message_id AS "messageId" FROM message_attachments WHERE id = ANY($1)`,
        [chosen.chosenFiles]
      );
      await new PostgresMessageEdits(pool, s.chat, () => {}).delete(
        d.person.id,
        { messageId: rows[0]?.messageId ?? "" },
        Date.now()
      );
      await ended(box);
      await s.settle();
      expect(s.sent).toHaveLength(1);
      await expect(d.reply()).resolves.toMatchObject({
        reason: "revoked",
        status: "refused",
      });
    }, 60_000);

    it("tells of a chosen file that only its computer opens, when that went away before the answer", async () => {
      await connected();
      const queue = await server({ limits: { running: 0 } });
      const d = await desk(queue);
      const chosen = await sentBefore(d, [csv, bundle]);
      await d.send(chosen);
      await queue.replies.stop();
      const s = await server({
        with: new PostgresComputers(pool, {
          runners: new Runners(),
          server: "https://popos.example",
        }),
      });
      await s.settle();
      expect(s.sent).toHaveLength(1);
      expect(s.sent[0]).toContain("Fictional;1234");
      expect(s.sent[0]).toContain(
        "which came along with this one and you have now: CSV file]"
      );
      expect(s.sent[0]).toContain(
        "which came along with this one and you can't open: file]"
      );
      const [view] = await s.replies.replies(d.person.id, d.dm.id);
      expect(view).toMatchObject({ status: "done" });
    }, 60_000);

    it("counts chosen files with the attached ones in what goes to it", async () => {
      await connected();
      const s = await server();
      const d = await desk(s);
      const chosen = await sentBefore(d, [csv, csv, csv]);
      const asks = async (more: Record<string, unknown>) =>
        await d.ask([say("Added up")], { ...chosen, ...more });
      await expect(
        asks({ ...agreed, files: [csv, csv, csv, csv] })
      ).rejects.toMatchObject(tooMany(MESSAGE_ATTACHMENTS.count));
      // Let go only as pictures and PDFs, those go to the model alone.
      await expect(
        asks({ images: [plan], shareFiles: true })
      ).rejects.toMatchObject(tooMany(AGENT_FILES.count));
      s.steps.length = 0;
      await asks({ ...agreed, files: [csv, csv, csv] });
      expect(s.sent).toHaveLength(1);
      expect(s.sent[0]).toContain("/work/sales (6).csv");
    }, 60_000);

    it("says that something from outside was read once a file was chosen, now or before", async () => {
      await connected();
      const s = await server();
      const d = await asking(s, { computer: true });
      const chosen = await sentBefore(d);
      const own = await d.ask([d.propose], chosen);
      expect(cameBefore(own)).toStrictEqual(READ_ONE);
      expect(offers(s.sent[0], TOOL_SPECS.remember)).toBeFalsy();
      const next = await d.ask([d.propose], { text: "Again" });
      expect(cameBefore(next)).toStrictEqual(READ_ONE);
    }, 60_000);

    it("tells what only its computer got from what went to the model", async () => {
      await connected();
      const s = await server();
      const four = Array.from({ length: 4 }, () => plan);
      const script = runs("cat /work/sales.csv");
      const kept: unknown[] = [];
      const after = async (steps: Step[], more: Record<string, unknown>) => {
        const d = await asking(s, { computer: true });
        const own = await d.ask([...steps, d.propose], { ...agreed, ...more });
        // Decided, the request still says it, and so does the team's history.
        await s.tools.decide(d.person.id, own?.proposal?.id ?? "", "refused");
        const decided = await d.reply();
        expect(decided?.proposal?.status).toBe("refused");
        expect(cameBefore(decided)).toStrictEqual(cameBefore(own));
        const told = await new PostgresTeamHistory(pool).activity(owner, {
          kind: "connector.action",
          personId: d.person.id,
        });
        kept.push(...told.map((e) => e.detail?.before));
        const next = await d.ask([d.propose], { text: "Again" });
        expect(cameBefore(next)).toStrictEqual(cameBefore(own));
        // With the message gone, nobody can tell what was among its files.
        await d.deletes(own);
        const late = await d.ask([d.propose], { text: "And now" });
        expect(cameBefore(late).readOutside).toBeTruthy();
        return cameBefore(own);
      };
      // A spreadsheet, and more pictures than the model takes, that no script read.
      await expect(after([], { files: [csv] })).resolves.toStrictEqual(NOTHING);
      await expect(after([], { images: four })).resolves.toStrictEqual(NOTHING);
      await expect(
        after([], { files: [csv], images: [plan] })
      ).resolves.toStrictEqual(READ_ONE);
      await expect(after([script], { files: [csv] })).resolves.toStrictEqual({
        ranCode: true,
        readOutside: undefined,
      });
      await expect(
        after([script], { files: [csv], images: [plan] })
      ).resolves.toStrictEqual({ ranCode: true, readOutside: true });
      expect(kept).toStrictEqual([
        undefined,
        undefined,
        "reading",
        "code",
        "both",
      ]);
    }, 90_000);

    it("tells the model when every one is in use, and still answers", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      const { id } = await joins();
      const other = await computers.open({
        agentId: d.agent.id,
        personId: id,
      });
      const reply = await d.ask([runs("ls"), say("Try again later")]);
      expect(s.sent[1]).toContain("Every environment is in use");
      expect(reply).toMatchObject({ status: "done" });
      expect(box?.ran).toStrictEqual([]);
      other.close();
    }, 60_000);

    it("reads the documents itself when the computer went away before the answer, and tells of the rest", async () => {
      await connected();
      const queue = await server({ limits: { running: 0 } });
      const d = await desk(queue);
      await d.send({ ...agreed, files: [csv, bundle] });
      await queue.replies.stop();
      const away = new PostgresComputers(pool, {
        runners: new Runners(),
        server: "https://popos.example",
      });
      const s = await server({ with: away });
      await s.settle();
      expect(s.sent).toHaveLength(1);
      expect(s.sent[0]).toContain("Fictional;1234");
      expect(s.sent[0]).toContain("can't open: 1 file]");
      expect(offers(s.sent[0], RUN_SPEC)).toBeFalsy();
      const [view] = await s.replies.replies(d.person.id, d.dm.id);
      expect(view).toMatchObject({ status: "done" });
    }, 60_000);

    it.each([
      ["the message says who has one", { filesOnComputer: [] }],
      ["a client of before doesn't say", {}],
      ["it says null", { filesOnComputer: null }],
    ])(
      "keeps to the text when a computer connects before the answer: %s",
      async (_, said) => {
        const s = await server();
        const d = await desk(s);
        await s.replies.stop();
        await d.send({ ...agreed, ...said, files: [csv, bundle] });
        await connected();
        await s.replies.start();
        await s.settle();
        expect(s.sent).toHaveLength(1);
        expectText(s.sent[0]);
        expect(s.sent[0]).toContain("can't open: 1 file]");
        await expect(d.reply()).resolves.toMatchObject({ status: "done" });
        // For that answer alone: the next one has it.
        await d.ask([say("Done")], { ...withSheet, text: "And now?" });
        expect(s.sent[1]).toContain("/work/sales.csv");
        expect(offers(s.sent[1], RUN_SPEC)).toBeTruthy();
      },
      60_000
    );

    it("keeps the chosen document version as text when a computer connects before the answer", async () => {
      const s = await server();
      const d = await asking(s, { computer: true });
      const docs = new PostgresDocuments(pool);
      const { value: folder } = await docs.saveFolder(owner, {
        access: {
          agents: { [d.agent.id]: "read" },
          allAgents: null,
          everyone: null,
          people: { [d.person.id]: "view" },
        },
        name: "Prices",
        needsApproval: false,
        parentId: null,
        rule: "",
      });
      const original = await docs.add(owner, {
        data: b64("Previous agreed price is seven."),
        folderId: folder.id,
        name: "prices.txt",
      });
      const current = await docs.addVersion(owner, {
        data: b64("Latest proposed price is eleven."),
        expectedVersion: original.version,
        folderId: folder.id,
        id: original.id,
        name: original.name,
      });
      await d.ask([say("Ready")]);
      expect(offers(s.sent[0], SERVICE_TOOLS.service_read)).toBeTruthy();
      s.sent.length = 0;

      await s.replies.stop();
      await d.send({
        chosenDocuments: [
          {
            current: current.version,
            id: original.id,
            version: original.version,
          },
        ],
        filesOnComputer: [],
        shareFilesWith: [d.agent.id],
      });
      const [box] = await connected();
      const opened = box?.opened.length ?? 0;
      await s.replies.start();
      await s.settle();

      expect(s.sent).toHaveLength(1);
      expect(s.sent[0]).toContain("Previous agreed price is seven.");
      expect(s.sent[0]).not.toContain("Latest proposed price is eleven.");
      expect(s.sent[0]).not.toContain("/work/");
      expect(offers(s.sent[0], RUN_SPEC)).toBeFalsy();
      for (const tool of Object.values(SERVICE_TOOLS)) {
        expect(offers(s.sent[0], tool)).toBeFalsy();
      }
      expect(box?.opened).toHaveLength(opened);
      await expect(d.reply()).resolves.toMatchObject({ status: "done" });
    }, 60_000);

    it("keeps to the text of a file chosen in the conversation too", async () => {
      const s = await server();
      const d = await desk(s);
      const chosen = await sentBefore(d);
      await s.replies.stop();
      await d.send(chosen);
      await d.send({ ...chosen, filesOnComputer: [], text: "And this?" });
      await connected();
      await s.replies.start();
      await s.settle();
      expect(s.sent).toHaveLength(2);
      for (const body of s.sent) {
        expectText(body);
      }
    }, 60_000);

    it("keeps to the text of the first send when it is asked again once there is a computer", async () => {
      const s = await server();
      const d = await desk(s);
      await s.replies.stop();
      const send = { ...withSheet, clientId: "told-once" };
      await d.send({ ...send, filesOnComputer: [] });
      await connected();
      await d.send({ ...send, filesOnComputer: [d.agent.id] });
      await s.replies.start();
      await s.settle();
      expect(s.sent).toHaveLength(1);
      expectText(s.sent[0]);
    }, 60_000);

    it("keeps to the text beside a ZIP too", async () => {
      const s = await server({ extract: extractAttachment });
      const d = await desk(s);
      await s.replies.stop();
      await d.send({
        ...agreed,
        files: [{ data: b64(await agentZip()), name: "notes.zip" }, csv],
        filesOnComputer: [],
        shareFilesWith: [d.agent.id],
        shareZip: true,
      });
      await connected();
      await s.replies.start();
      await s.settle();
      expect(s.sent[0]).toContain("cherry");
      expect(s.sent[0]).toContain("| Fictional | 1234 |");
      expect(s.sent[0]).not.toContain("/work/");
      expect(offers(s.sent[0], RUN_SPEC)).toBeFalsy();
    }, 60_000);

    it("refuses a change meant for a computer the person wasn't told of", async () => {
      await connected();
      const s = await server();
      const d = await desk(s);
      const change = {
        ...(await sentBefore(d)),
        chosenComputer: true,
        pauseRevision: 0,
      };
      await expect(
        d.send({ ...change, filesOnComputer: [] })
      ).rejects.toMatchObject({ code: FILES_CHOSEN });
      expect(s.sent).toHaveLength(0);
      await d.ask([say("Done")], { ...change, filesOnComputer: [d.agent.id] });
      expect(s.sent[0]).toContain("/work/sales.csv");
    }, 60_000);

    it("gives each agent of a channel what the person was told it gets", async () => {
      await connected(2);
      const s = await server();
      const person = await joins();
      const one = await agent(s);
      const two = await agent(s, false);
      const channels = new PostgresChannels(pool, s.chat);
      const conversationId = await channels.createChannel(
        { id: owner },
        { name: `told-${(serial += 1)}`, people: [person.id] }
      );
      await s.replies.stop();
      await answerRpc(s.chat, { id: person.id }, "sendMessage", {
        ...withSheet,
        conversationId,
        filesOnComputer: [one.id],
        text: `@${one.handle} @${two.handle} look`,
      });
      await computers.setAccess(owner, { agentId: two.id, allowed: true });
      await s.replies.start();
      await s.settle();
      expect(s.sent).toHaveLength(2);
      const inline = s.sent.filter((body) => body.includes("Fictional;1234"));
      expect(inline).toHaveLength(1);
      expectText(inline[0]);
      const there = s.sent.filter((body) => body.includes("/work/sales.csv"));
      expect(there).toHaveLength(1);
      expect(offers(there[0], RUN_SPEC)).toBeTruthy();
    }, 60_000);

    it("keeps to the text when the computer connects before the message arrives", async () => {
      await connected();
      const s = await server();
      const d = await desk(s);
      const told = { ...agreed, filesOnComputer: [] };
      // What the person was told stays in the chat is all there is.
      await expect(refusal(d.send({ ...told, files: [bundle] }))).resolves.toBe(
        L("core.postgresAgentFiles.nothing")
      );
      // And the limits are those of the text.
      await expect(
        refusal(d.send({ ...told, files: [csv, csv, csv, csv] }))
      ).resolves.toBe(L("core.postgresAgentFiles.tooMany", { max: 3 }));
      await d.ask([say("Done")], { ...told, files: [csv, bundle] });
      expect(s.sent).toHaveLength(1);
      expectText(s.sent[0]);
      // Nor does naming another one open it.
      await d.ask([say("Done")], {
        ...withSheet,
        filesOnComputer: ["another"],
      });
      expectText(s.sent[1]);
    }, 60_000);

    it("still sends them to the computer the person was told of, back before the answer", async () => {
      const s = await server();
      const d = await desk(s);
      await s.replies.stop();
      const told = { ...agreed, filesOnComputer: [d.agent.id] };
      // Away when the message arrives, only what goes without it is sent.
      await expect(refusal(d.send({ ...told, files: [bundle] }))).resolves.toBe(
        L("core.postgresAgentFiles.nothing")
      );
      await d.send({ ...told, files: [csv] });
      await connected();
      await s.replies.start();
      await s.settle();
      expect(s.sent[0]).toContain("/work/sales.csv");
      expect(offers(s.sent[0], RUN_SPEC)).toBeTruthy();
    }, 60_000);

    it("still opens one that connects late when only pictures go, which never go there", async () => {
      const s = await server();
      const d = await desk(s);
      await s.replies.stop();
      await d.send({ images: [plan], shareFiles: true });
      await connected();
      await s.replies.start();
      await s.settle();
      expect(offers(s.sent[0], RUN_SPEC)).toBeTruthy();
      expect(s.sent[0]).not.toContain("/work/plan.png");
    }, 60_000);

    it("never runs code and reads a connected service in one answer", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      const service = await s.connectors.connect(owner, {
        auth: "none",
        name: `Tracker ${(serial += 1)}`,
        url: remote.url,
      });
      if (!("id" in service)) {
        throw new Error("Not connected");
      }
      await s.connectors.setAccess(owner, {
        agentId: d.agent.id,
        id: service.id,
        level: "read",
      });
      const read = calling("service_read", {
        arguments: "{}",
        service: `Tracker ${serial}`,
        tool: "find_issues",
      });
      await d.ask([runs("cat /work/sales.csv"), say("Added up")], withSheet);
      const [before, after] = s.sent;
      expect(offers(before, SERVICE_TOOLS.service_read)).toBeTruthy();
      expect(offers(before, RUN_SPEC)).toBeTruthy();
      expect(before).toContain("no service once you used your computer");
      expect(offers(after, SERVICE_TOOLS.service_read)).toBeFalsy();
      expect(offers(after, RUN_SPEC)).toBeTruthy();
      await ended(box);

      s.sent.length = 0;
      await d.ask([read, runs("ls")], withSheet);
      expect(remote.calls.map((c) => c.name)).toStrictEqual(["find_issues"]);
      expect(s.sent[1]).toContain("Two issues");
      expect(offers(s.sent[1], RUN_SPEC)).toBeFalsy();
      expect(box?.ran).toStrictEqual(["cat /work/sales.csv"]);
      await expect(d.reply()).resolves.toMatchObject({ status: "failed" });

      // In the same round, the one asked for first.
      s.sent.length = 0;
      const both: Step = async (sent) => {
        const [one, other] = await Promise.all([runs("ls")(sent), read(sent)]);
        return { calls: [...(one.calls ?? []), ...(other.calls ?? [])] };
      };
      await d.ask([both]);
      expect(remote.calls).toHaveLength(1);
      expect(s.sent[1]).toContain("one_source_per_answer");
      expect(box?.ran).toStrictEqual(["cat /work/sales.csv", "ls"]);
    }, 90_000);

    it("never runs code and opens a web page in one answer", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      await s.agents.update(owner, d.agent.id, { web: true });
      const url = "https://example.com/plans";
      const asks = { ...withSheet, text: `Compare the sales with ${url}` };
      const read = calling("web_read", { url });
      await d.ask([runs("cat /work/sales.csv"), say("Added up")], asks);
      const [before, after] = s.sent;
      expect(offers(before, WEB_SPEC)).toBeTruthy();
      expect(offers(before, RUN_SPEC)).toBeTruthy();
      expect(offers(after, WEB_SPEC)).toBeFalsy();
      expect(offers(after, RUN_SPEC)).toBeTruthy();
      await ended(box);

      // What a page says never chooses what runs.
      s.sent.length = 0;
      await d.ask([read, runs("ls")], asks);
      expect(s.sent[1]).toContain("Ten a month");
      expect(offers(s.sent[1], WEB_SPEC)).toBeTruthy();
      expect(offers(s.sent[1], RUN_SPEC)).toBeFalsy();
      expect(box?.ran).toStrictEqual(["cat /work/sales.csv"]);
    }, 90_000);

    it("runs nothing for a message that called no one", async () => {
      const [box] = await connected();
      const queue = await server({ limits: { running: 0 } });
      const d = await desk(queue);
      await d.send();
      await queue.replies.stop();
      // As when it leads the channel (channel-routing.ts).
      await sql.query(
        "UPDATE agent_replies SET picked = 'lead' WHERE requested_by = $1",
        [d.person.id]
      );
      const s = await server();
      await s.settle();
      expect(s.sent).toHaveLength(1);
      expect(offers(s.sent[0], RUN_SPEC)).toBeFalsy();
      expect(box?.ran).toStrictEqual([]);
    }, 60_000);

    it("runs nothing for a routine or another attempt", async () => {
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      const routine = await new PostgresRoutines(pool).save(d.person.id, {
        agentId: d.agent.id,
        conversationId: d.dm.id,
        enabled: false,
        name: "Sales",
        prompt: "Add up the sales",
        schedule: { days: [1], time: "09:00" },
      });
      s.steps.push(runs("ls"));
      await s.chat.runRoutine({ id: d.person.id }, routine.id);
      await s.settle();
      const failed = await d.ask([calling("unknown_tool", {})], withSheet);
      expect(failed).toMatchObject({ status: "failed" });
      s.steps.push(runs("ls"));
      await s.replies.retry(d.person.id, failed?.id ?? "");
      await s.settle();
      expect(s.sent.map((body) => offers(body, RUN_SPEC))).toStrictEqual([
        false,
        true,
        false,
      ]);
      expect(s.sent[2]).toContain("can't open: 1 CSV file");
      expect(box?.ran).toStrictEqual([]);
    }, 60_000);

    // The operator's switch, which is off in every test above.
    const withNetwork = async (): Promise<void> => {
      await door.close();
      runners = new Runners();
      const now = new PostgresComputers(pool, {
        network: true,
        runners,
        server: "https://popos.example",
        settleMs: 150,
      });
      runners.changed = () => {
        now.look();
      };
      computers = now;
      door = await runnerDoor(computers, runners);
    };
    const WHY = "Install the package that reads the old format";
    const asksNetwork = calling("use_network", { reason: WHY });
    const network = TOOL_SPECS.use_network;

    it("keeps the marked original when the person approves a network retry", async () => {
      await withNetwork();
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      box?.makes.set("/work/first.png", PNG);
      await d.ask([runs("make", "first.png"), say("Ready")]);
      const { rows } = await sql.query<{ id: string }>(
        `SELECT f.id FROM message_attachments f JOIN messages m ON m.id = f.message_id
         WHERE m.conversation_id = $1 AND f.name = 'first.png'`,
        [d.dm.id]
      );
      const original = rows[0]?.id ?? "";
      const asked = await d.ask([asksNetwork], {
        chosenComputer: true,
        pauseRevision: 0,
        chosenFiles: [original],
        images: [{ ...plan, marks: original }],
        shareFiles: true,
        shareFilesWith: [d.agent.id],
      });
      await ended(box);
      box?.makes.set("/work/revised.png", PNG);
      s.steps.push(runs("make", "revised.png"), say("Done"));
      await s.tools.decide(d.person.id, cardOf(asked).id, "approved");
      await s.settle();
      const offer = await answerRpc(s.chat, { id: d.person.id }, "fileChange", {
        id: original,
        open: true,
      });
      expect(offer).toMatchObject({
        versions: [
          { id: original, name: "first.png" },
          { name: "revised.png" },
        ],
      });
    }, 60_000);

    it("reopens a thread when internet approval waits behind its archive", async () => {
      await withNetwork();
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      const first = await d.ask([say("Ready")]);
      const rootId = first?.requestId ?? "";
      const asked = await d.ask([asksNetwork], { threadId: rootId });
      const proposal = cardOf(asked);
      expect(proposal.status).toBe("pending");
      await ended(box);
      s.steps.push(say("Back now"));
      const queued = async (count: number) => {
        await vi.waitFor(
          async () => {
            const { rows } = await sql.query<{ n: number }>(
              "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
            );
            expect(rows[0]?.n).toBe(count);
          },
          { timeout: 5000 }
        );
      };
      const hold = await sql.connect();
      try {
        await hold.query("BEGIN");
        await hold.query(
          "SELECT 1 FROM conversations WHERE id = $1 FOR UPDATE",
          [d.dm.id]
        );
        const archived = s.chat.archiveThread(d.person, {
          rootId,
          archived: true,
        });
        await queued(1);
        const approved = s.tools.decide(d.person.id, proposal.id, "approved");
        await queued(2);
        const now = Date.now();
        const clock = vi.spyOn(Date, "now").mockReturnValue(now);
        try {
          await hold.query("COMMIT");
          await Promise.all([archived, approved]);
          const { rows } = await sql.query<{
            created_at: string;
            thread_archive_order: string;
          }>(
            "SELECT created_at, thread_archive_order FROM agent_replies WHERE parent_reply_id = $1 AND uses_network",
            [asked?.id]
          );
          expect(rows).toStrictEqual([
            { created_at: String(now), thread_archive_order: String(now + 1) },
          ]);
        } finally {
          clock.mockRestore();
        }
      } finally {
        hold.release(true);
      }
      await s.settle();
      const messages = await s.chat.threadMessages(d.person, { rootId });
      expect(messages.at(-1)?.text).toBe("Back now");
      expect(messages[0]?.threadArchivedAt).toBeUndefined();
    }, 60_000);

    it("accepts only a fresh result from an approved network run", async () => {
      await withNetwork();
      const [box] = await connected();
      box?.makes.set("/work/plot.png", PNG);
      const s = await server();
      const d = await desk(s);
      const online = async (stale: boolean) => {
        s.sent.length = 0;
        const asked = await d.ask([runs("offline"), asksNetwork], withSheet);
        const previous = observed(s.sent[1] ?? "").check;
        s.steps.push(runs("online", "plot.png"), (sent) => {
          const seen = observed(sent);
          return deliver({
            ran: stale ? previous : seen.check,
            image: seen.images[0]?.id,
          })();
        });
        await s.tools.decide(d.person.id, cardOf(asked).id, "approved");
        await s.settle();
        return await d.reply();
      };
      await expect(online(true)).resolves.toMatchObject({ status: "failed" });
      const approved = await online(false);
      expect(approved?.status).toBe("done");
      const page = await openingFor(pool, d.person);
      const answer = page.messages.find((m) => m.id === approved?.answerId);
      expect(answer?.result).toMatchObject({
        status: "checked",
        run: 1,
        passed: true,
        image: answer?.attachments?.[0]?.id,
      });
    }, 60_000);

    it("answers again with the internet once the person approves it, for that answer alone", async () => {
      await withNetwork();
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      await new PersonalMemories(pool, () => {}).save(
        d.person.id,
        { op: "add", scope: "me", text: "Private: allergic to pears" },
        Date.now() - 100
      );
      const asked = await d.ask(
        [runs("cat /work/sales.csv"), asksNetwork],
        withSheet
      );
      expect(offers(s.sent[0], network)).toBeTruthy();
      expect(offers(s.sent[0], RUN_SPEC)).toBeTruthy();
      expect(s.sent[0]).toContain("allergic to pears");
      expect(cardOf(asked)).toMatchObject({
        ranCode: true,
        reason: WHY,
        status: "pending",
      });
      await ended(box);
      expect(box?.network).toBeFalsy();

      s.sent.length = 0;
      s.steps.push(runs("cat /work/sales.csv"), say("Added up"));
      await s.tools.decide(d.person.id, cardOf(asked).id, "approved");
      await s.settle();
      const again = await d.reply();
      expect(again?.id).not.toBe(asked?.id);
      expect(again).toMatchObject({ status: "done" });
      // The card went on to the answer that has it.
      expect(cardOf(again)).toMatchObject({
        id: cardOf(asked).id,
        status: "done",
      });
      expect(box?.network).toBeTruthy();
      expect(s.sent).toHaveLength(2);
      expect(offers(s.sent[0], RUN_ONLINE_SPEC)).toBeTruthy();
      expect(offers(s.sent[0], RUN_SPEC)).toBeFalsy();
      expect(offers(s.sent[0], network)).toBeFalsy();
      expect(s.sent[0]).toContain(WHY);
      expect(s.sent[0]).not.toContain("allergic to pears");
      // Its file is there again.
      expect(s.sent[1]).toContain("Fictional;1234");
      // It writes no file of its own, but a script may still attach one.
      expect(s.sent.map((body) => offers(body, FILE_SPEC))).toStrictEqual([
        false,
        false,
      ]);
      expect(s.sent.map(noFile)).toStrictEqual([false, false]);
      await ended(box);

      // The next message has none.
      s.sent.length = 0;
      await d.ask([runs("ls"), say("Done")]);
      expect(offers(s.sent[0], RUN_SPEC)).toBeTruthy();
      expect(box?.network).toBeFalsy();
      const told = await new PostgresTeamHistory(pool).activity(owner);
      expect(JSON.stringify(told)).toContain("use_network");
      expect(JSON.stringify(told)).not.toContain(WHY);
      // Of the three it used, newest first, only the one in the middle had it.
      const used = told.filter(
        (e) => e.kind === "computer.used" && e.personId === d.person.id
      );
      expect(used.map((e) => e.detail?.network)).toStrictEqual([
        undefined,
        "yes",
        undefined,
      ]);
    }, 90_000);

    it("has the files the person chose there again", async () => {
      await withNetwork();
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      const chosen = await sentBefore(d);
      const asked = await d.ask([asksNetwork], chosen);
      await ended(box);
      s.sent.length = 0;
      s.steps.push(runs("cat /work/sales.csv"), say("Added up"));
      await s.tools.decide(d.person.id, cardOf(asked).id, "approved");
      await s.settle();
      expect(box?.network).toBeTruthy();
      expect(s.sent[1]).toContain("Fictional;1234");
      await ended(box);

      // Another attempt at it, once it failed, has none.
      await sql.query(
        `UPDATE agent_replies SET status = 'failed', reason = 'unavailable' WHERE uses_network AND requested_by = $1`,
        [d.person.id]
      );
      s.sent.length = 0;
      s.steps.push(say("Send it again"));
      const again = await d.reply();
      await s.replies.retry(d.person.id, again?.id ?? "");
      await s.settle();
      expect(s.sent[0]).toContain("can't open: 1 CSV file]");
      expect(s.sent[0]).not.toContain("came along with");
    }, 60_000);

    it("gives the files again only to the agent the person allowed, though another took its name before the approval", async () => {
      await withNetwork();
      const [box] = await connected();
      const s = await server();
      const [d, other] = [await desk(s), await agent(s)];
      const conversationId = await new PostgresChannels(
        pool,
        s.chat
      ).createChannel(
        { id: owner },
        { name: `named-${(serial += 1)}`, people: [d.person.id] }
      );
      const sheet = {
        ...withSheet,
        conversationId,
        images: [plan],
        text: `@${d.agent.handle} add them up`,
      };
      const attempts = async () => {
        const { rows } = await sql.query<{ agent: string }>(
          `SELECT agent_id AS agent, shares_files AS files, shares_any_file AS any, uses_network AS online
             FROM agent_replies WHERE requested_by = $1 ORDER BY uses_network`,
          [d.person.id]
        );
        return rows;
      };
      // Refused whole: no answer that could ask for the internet with them.
      await expect(
        d.send({ ...sheet, shareFilesWith: [other.id] })
      ).rejects.toMatchObject({ code: FILES_OTHER_AGENTS });
      await expect(attempts()).resolves.toStrictEqual([]);

      s.steps.push(asksNetwork);
      await d.send({ ...sheet, shareFilesWith: [d.agent.id] });
      await s.settle();
      const [asked] = await s.replies.replies(d.person.id, conversationId);
      await s.agents.update(owner, d.agent.id, {
        handle: `${d.agent.handle}was`,
      });
      await s.agents.update(owner, other.id, { handle: d.agent.handle });

      s.sent.length = 0;
      s.steps.push(runs("cat /work/sales.csv"), say("Added up"));
      await s.tools.decide(d.person.id, cardOf(asked).id, "approved");
      await s.settle();
      const allowed = { agent: d.agent.id, any: true, files: true };
      await expect(attempts()).resolves.toStrictEqual([
        { ...allowed, online: false },
        { ...allowed, online: true },
      ]);
      expect(box?.network).toBeTruthy();
      expect(s.sent).toHaveLength(2);
      expect(s.sent[0]).toContain(b64(PNG));
      expect(s.sent[1]).toContain("Fictional;1234");
    }, 60_000);

    it("offers no internet while no computer has a way out, and still runs code", async () => {
      await withNetwork();
      const [box] = await connected(1, false);
      const s = await server();
      const d = await desk(s);
      await d.ask([runs("cat /work/sales.csv"), say("Added up")], withSheet);
      expect(offers(s.sent[0], RUN_SPEC)).toBeTruthy();
      expect(
        s.sent.filter((one) => offers(one, network) === true)
      ).toHaveLength(0);
      expect(box?.ran).toHaveLength(1);
      await ended(box);
      // The model that asks all the same gets no card.
      const asked = await d.ask([asksNetwork, say("I can't")]);
      expect(asked?.proposal ?? null).toBeNull();
      expect(box?.network).toBeFalsy();
    }, 60_000);

    it("gives the answer with the internet nothing to use but the computer, whatever the agent may", async () => {
      await withNetwork();
      await connected();
      const fake = await fakeSearch();
      try {
        const key = Buffer.from(alpha.secrets.serverKey, "base64");
        const search = new PostgresWebSearch(pool, {
          fetch: fake.fetch,
          sealer: sealer(key, alpha.identity.id, "web search v1"),
        });
        await search.connect(owner, "search-key-that-opens-nothing-1234");
        const s = await server({ search });
        const d = await desk(s);
        await s.agents.update(owner, d.agent.id, {
          web: true,
          webSearch: true,
        });
        const { allows } = await tracker(s);
        await allows(d.agent.id);
        await new PostgresWiki(pool).save(owner, {
          body: "Close what is done",
          kind: "Project",
          title: `Closing ${(serial += 1)}`,
        });
        const { value: folder } = await new PostgresDocuments(pool, {
          extract: async (_, bytes) => await Promise.resolve(bytes.toString()),
        }).saveFolder(owner, {
          access: {
            agents: { [d.agent.id]: "read" },
            allAgents: null,
            everyone: null,
            people: { [d.person.id]: "edit" },
          },
          name: `Terms ${(serial += 1)}`,
          needsApproval: false,
          parentId: null,
          rule: "",
        });
        expect(folder.id).toBeTruthy();
        const asked = await d.ask([asksNetwork], {
          searchWeb: true,
          text: "Compare https://example.com/plans with ours",
        });
        // All of it is there for the answer that asked.
        expect(toolsOf(s.sent[0])).toStrictEqual(
          expect.arrayContaining([
            "create_task",
            "docs_read",
            "run_code",
            "service_propose",
            "service_read",
            "use_network",
            "web_read",
            "web_search",
            "wiki_read",
          ])
        );
        s.sent.length = 0;
        s.steps.push(runs("ls"), say("Done"));
        await s.tools.decide(d.person.id, cardOf(asked).id, "approved");
        await s.settle();
        expect(s.sent.map(toolsOf)).toStrictEqual([
          ["run_code", "deliver_result"],
          ["run_code", "deliver_result"],
        ]);
      } finally {
        await fake.close();
      }
    }, 60_000);

    it("says on its card what was read or run before, the wiki too", async () => {
      await withNetwork();
      await connected();
      const s = await server({ limits: { contextMessages: 1 } });
      const title = `Closing ${(serial += 1)}`;
      await new PostgresWiki(pool).save(owner, {
        body: "Close what is done",
        kind: "Project",
        title,
      });
      const [d, sent, ran] = [await desk(s), await desk(s), await desk(s)];
      expect(beforeNetwork(await d.ask([asksNetwork]))).toStrictEqual(NOTHING);
      await d.ask([calling("wiki_read", { page: title }), say("Close it")]);
      expect(beforeNetwork(await d.ask([asksNetwork]))).toStrictEqual(READ_ONE);

      const picture = { images: [plan], shareFiles: true };
      expect(
        beforeNetwork(await sent.ask([asksNetwork], picture))
      ).toStrictEqual(READ_ONE);
      expect(beforeNetwork(await sent.ask([asksNetwork]))).toStrictEqual(
        READ_ONE
      );

      await ran.ask([runs("ls"), say("Listed")]);
      expect(beforeNetwork(await ran.ask([asksNetwork]))).toStrictEqual({
        ranCode: true,
        readOutside: undefined,
      });
    }, 90_000);

    it("asks for no internet after it looked at a connected service", async () => {
      await withNetwork();
      await connected();
      const s = await server();
      const d = await desk(s);
      const { allows, finds, lists } = await tracker(s);
      await allows(d.agent.id);
      for (const look of [finds, lists]) {
        s.sent.length = 0;
        // oxlint-disable-next-line no-await-in-loop -- they share the AI's steps
        const reply = await d.ask([look, asksNetwork]);
        expect(offers(s.sent[0], network)).toBeTruthy();
        expect(offers(s.sent[1], network)).toBeFalsy();
        expect(reply?.proposal).toBeUndefined();
      }
    }, 60_000);

    it("opens nothing for an approval of more than a day ago, and says so", async () => {
      await withNetwork();
      const [box] = await connected();
      const checked = box?.opened.length;
      const s = await server();
      const [late, still] = [await desk(s), await desk(s)];
      const DAY = 24 * 60 * 60 * 1000;
      const left = async (d: typeof late, ago: number) => {
        const { id } = cardOf(await d.ask([asksNetwork]));
        // The server stops before it starts.
        await s.replies.stop();
        await s.tools.decide(d.person.id, id, "approved");
        await sql.query(
          "UPDATE agent_replies SET created_at = $2 WHERE requested_by = $1 AND uses_network",
          [d.person.id, Date.now() - ago]
        );
        await s.replies.start();
        await s.settle();
        const all = await s.replies.replies(d.person.id, d.dm.id);
        return all.find((r) => r.proposal !== undefined);
      };
      s.sent.length = 0;
      const ended24 = await left(late, DAY + 1000);
      expect(ended24).toMatchObject({
        reason: "approval-late",
        status: "failed",
      });
      expect(s.sent).toHaveLength(1);
      expect(box?.opened).toHaveLength(checked ?? -1);
      const { rows } = await sql.query(
        "SELECT text FROM messages WHERE id = $1",
        [ended24?.answerId]
      );
      expect(rows).toStrictEqual([{ text: failureNote("approval-late") }]);

      s.steps.push(asksNetwork, runs("ls"), say("Done"));
      const kept = await left(
        {
          ...still,
          ask: async () => {
            await still.send();
            await s.settle();
            return await still.reply();
          },
        },
        DAY - 60_000
      );
      expect(kept).toMatchObject({ status: "done" });
      expect(box?.network).toBeTruthy();
    }, 60_000);

    it("forgets why with the person who was asked", async () => {
      await withNetwork();
      await connected();
      const s = await server();
      const d = await desk(s);
      const conversationId = await new PostgresChannels(
        pool,
        s.chat
      ).createChannel(
        { id: owner },
        { name: `asked-${(serial += 1)}`, people: [d.person.id] }
      );
      s.steps.push(asksNetwork);
      await d.send({
        conversationId,
        text: `@${d.agent.handle} add them up`,
      });
      await s.settle();
      const reasons = async () => {
        const { rows } = await sql.query<{ reason: string }>(
          "SELECT args ->> 'reason' AS reason FROM tool_approvals WHERE requested_by = $1",
          [d.person.id]
        );
        return rows;
      };
      await expect(reasons()).resolves.toStrictEqual([{ reason: WHY }]);
      await admin.removePerson(owner, d.person.id);
      await admin.purgePerson(owner, d.person.id);
      await expect(reasons()).resolves.toStrictEqual([]);
    }, 60_000);

    it("offers no internet while the operator keeps it off, nor opens one approved before", async () => {
      await withNetwork();
      const [box] = await connected();
      const checked = box?.opened.length;
      const d = await desk(await server());
      const asked = await d.ask([asksNetwork]);
      const off = new PostgresComputers(pool, {
        runners,
        server: "https://popos.example",
      });
      const s = await server({ with: off });
      const [shown] = await s.replies.replies(d.person.id, d.dm.id);
      expect([asked, shown].map(approvable)).toStrictEqual([true, false]);
      await s.tools.decide(d.person.id, cardOf(asked).id, "approved");
      await s.settle();
      expect(cardOf(await d.reply())).toMatchObject({ status: "revoked" });
      s.steps.push(asksNetwork);
      await answerRpc(s.chat, { id: d.person.id }, "sendMessage", {
        conversationId: d.dm.id,
        text: "And now?",
      });
      await s.settle();
      expect(offers(s.sent[0], RUN_SPEC)).toBeTruthy();
      expect(offers(s.sent[0], network)).toBeFalsy();
      expect(box?.opened).toHaveLength(checked ?? -1);
      await expect(
        refusal(
          off.open(
            { agentId: d.agent.id, personId: d.person.id },
            { network: true }
          )
        )
      ).resolves.toBe("You may not do that.");
    }, 60_000);

    it("opens nothing when they refuse, and leaves nothing to approve", async () => {
      await withNetwork();
      const [box] = await connected();
      const checked = box?.opened.length;
      const s = await server();
      const d = await desk(s);
      const { id } = cardOf(await d.ask([asksNetwork]));
      s.sent.length = 0;
      await s.tools.decide(d.person.id, id, "refused");
      await refusal(s.tools.decide(d.person.id, id, "approved"));
      await s.settle();
      expect(cardOf(await d.reply())).toMatchObject({ status: "refused" });
      expect(s.sent).toStrictEqual([]);
      expect(box?.opened).toHaveLength(checked ?? -1);
    }, 60_000);

    it("makes one answer of two approvals, and takes nobody else's", async () => {
      await withNetwork();
      await connected();
      const s = await server();
      const d = await desk(s);
      const { id } = cardOf(await d.ask([asksNetwork]));
      const other = await joins();
      await expect(
        refusal(s.tools.decide(other.id, id, "approved"))
      ).resolves.not.toBe("ok");
      await Promise.all(
        [0, 1].map(
          async () => await refusal(s.tools.decide(d.person.id, id, "approved"))
        )
      );
      await s.settle();
      const { rows } = await sql.query(
        "SELECT 1 FROM agent_replies WHERE requested_by = $1 AND uses_network",
        [d.person.id]
      );
      expect(rows).toHaveLength(1);
    }, 60_000);

    it("ends as revoked when they may no longer use a computer", async () => {
      await withNetwork();
      const [box] = await connected();
      const checked = box?.opened.length;
      const s = await server();
      const d = await desk(s);
      const { id } = cardOf(await d.ask([asksNetwork]));
      s.sent.length = 0;
      expect(approvable(await d.reply())).toBeTruthy();
      await d.person.loses();
      expect(approvable(await d.reply())).toBeFalsy();
      await s.tools.decide(d.person.id, id, "approved");
      await s.settle();
      expect(cardOf(await d.reply())).toMatchObject({ status: "revoked" });
      expect(s.sent).toStrictEqual([]);
      expect(box?.opened).toHaveLength(checked ?? -1);
    }, 60_000);

    it("gives the answer with the internet nothing the agent remembers or proposed there", async () => {
      await withNetwork();
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      await d.ask([
        calling("create_task", {
          agent_does_it: true,
          due: null,
          notes: "",
          title: "Call the orchard",
        }),
      ]);
      await sql.query(
        `INSERT INTO agent_memories (id, agent_id, conversation_id, message_id, body, read_at, read_seq, kept_by, kept_at)
         SELECT gen_random_uuid()::text, $1, q.conversation_id, q.id, 'The orchard pays in pears', q.at, q.seq, $2, q.at
           FROM messages q WHERE q.conversation_id = $3 AND q.author_kind = 'person'`,
        [d.agent.id, d.person.id, d.dm.id]
      );
      s.sent.length = 0;
      const { id } = cardOf(await d.ask([asksNetwork]));
      expect(s.sent[0]).toContain("The orchard pays in pears");
      expect(s.sent[0]).toContain("What you proposed");
      s.sent.length = 0;
      s.steps.push(runs("ls"), say("Done"));
      await s.tools.decide(d.person.id, id, "approved");
      await s.settle();
      expect(box?.network).toBeTruthy();
      expect(s.sent).toHaveLength(2);
      // The agent's own message may name what it proposed: that was said there.
      expect(s.sent.join("\n")).not.toMatch(/pays in pears|What you proposed/u);
    }, 60_000);

    it("sends nothing it made with the request, which starts over", async () => {
      await withNetwork();
      const [box] = await connected();
      box?.makes.set("/work/sums.csv", Buffer.from("city,total\n"));
      const s = await server();
      const d = await desk(s);
      const make = runs("make", "sums.csv");
      const { id } = cardOf(await d.ask([make, asksNetwork], withSheet));
      expect(s.sent[1]).toContain(String.raw`\"attached\":[\"sums.csv\"]`);
      await expect(sentFiles(d.dm.id)).resolves.toStrictEqual([]);
      s.steps.push(make, say("Attached"));
      await s.tools.decide(d.person.id, id, "approved");
      await s.settle();
      await expect(sentFiles(d.dm.id)).resolves.toHaveLength(1);
    }, 60_000);

    it("keeps the request waiting while the computer is in use", async () => {
      await withNetwork();
      const [box] = await connected();
      const s = await server();
      const [d, other] = [await desk(s), await desk(s)];
      const { id } = cardOf(await d.ask([asksNetwork]));
      s.steps.push(runs("wait"));
      await other.send();
      await started(box);
      const approve = async (one: string) =>
        await refusal(s.tools.decide(d.person.id, one, "approved"));
      await expect(approve(id)).resolves.toBe(L("core.computers.busy"));
      expect(cardOf(await d.reply())).toMatchObject({ status: "pending" });
      const holding = await other.reply();
      await s.replies.cancel(other.person.id, holding?.id ?? "");
      await s.settle();
      await ended(box);
      await expect(approve(id)).resolves.toBe("ok");
      await s.settle();
      expect(cardOf(await d.reply())).toMatchObject({ status: "done" });
    }, 60_000);

    it("takes one approval at a time from each person, even before the first opens its computer", async () => {
      await withNetwork();
      const boxes = await connected(2);
      const s = await server();
      const [d, other] = [await desk(s), await desk(s)];
      const second = await s.agents.openDm(d.person.id, other.agent.id);
      const first = cardOf(await d.ask([asksNetwork]));
      s.steps.push(asksNetwork);
      await d.send({ conversationId: second.id });
      await s.settle();
      const [asked] = await s.replies.replies(d.person.id, second.id);
      const next = cardOf(asked);
      const waits = new AbortController();
      s.steps.push(async () => {
        await once(waits.signal, "abort");
        return { text: "Done" };
      });
      await s.tools.decide(d.person.id, first.id, "approved");
      await expect(
        refusal(s.tools.decide(d.person.id, next.id, "approved"))
      ).resolves.toBe(L("core.computers.busy"));
      waits.abort();
      await s.settle();
      await expect(
        refusal(s.tools.decide(d.person.id, next.id, "approved"))
      ).resolves.toBe("ok");
      await s.settle();
      expect(boxes.every((b) => b.env === undefined)).toBeTruthy();
    }, 60_000);

    it.each([
      ["no computer is connected", 0],
      ["the one connected has no way out", 1],
    ])(
      "goes on waiting while %s",
      async (_what, many) => {
        await withNetwork();
        await connected();
        const s = await server();
        const d = await desk(s);
        const { id } = cardOf(await d.ask([asksNetwork]));
        await door.close();
        runners = new Runners();
        const away = new PostgresComputers(pool, {
          network: true,
          runners,
          server: "https://popos.example",
        });
        door = await runnerDoor(away, runners);
        await (many === 0 ? null : connected(many, false));
        const t = await server({ with: away });
        await expect(
          refusal(t.tools.decide(d.person.id, id, "approved"))
        ).resolves.toBe(L("core.computers.away"));
        expect(cardOf(await d.reply())).toMatchObject({ status: "pending" });
        // No page hears when one comes back, nor when agents work again: trying says what it waits for.
        const [shown] = await t.replies.replies(d.person.id, d.dm.id);
        expect(approvable(shown)).toBeTruthy();
        await s.replies.pause(owner, true);
        expect(approvable(await d.reply())).toBeTruthy();
        await s.replies.pause(owner, false);
      },
      60_000
    );

    // Their computer, with shorter waits than usual. Its link gives up on an opening
    // after openMs, and on an internet that went away too, and reads it each time.
    const fast = async (box: FakeBox) => {
      const { id, key } = await computers.add(owner, `Main ${(serial += 1)}`);
      const times: { lookMs: number; openMs?: number } = {
        lookMs: 40,
        openMs: 1500,
      };
      const link = door.link(key, [box], true, times);
      await vi.waitFor(() => {
        expect(runners.line(id).free("code", true)).toBe(1);
      }, SOON);
      return { id, link, times };
    };

    it("tells the model that the internet went away while it waited, and not that it is busy", async () => {
      await withNetwork();
      const box = new FakeBox("1");
      const { link } = await fast(box);
      const s = await server();
      const d = await desk(s);
      const { id } = cardOf(await d.ask([asksNetwork]));
      s.sent.length = 0;
      s.steps.push(async (sent) => {
        link.isOut = true;
        return await runs("ls")(sent);
      }, say("I can't"));
      await s.tools.decide(d.person.id, id, "approved");
      await s.settle();
      expect(s.sent[1]).toContain("computer_offline");
      expect(s.sent[1]).not.toContain("computer_busy");
      expect(box.ran).toStrictEqual([]);
      await expect(d.reply()).resolves.toMatchObject({ status: "done" });
    }, 60_000);

    it("says that the internet is out to who approves it and to the model, which can't ask for it", async () => {
      await withNetwork();
      const box = new FakeBox("1");
      const { id: main, link, times } = await fast(box);
      const s = await server();
      const d = await desk(s);
      const { id } = cardOf(await d.ask([asksNetwork]));
      // What a check waits for.
      box.writes = "42\n";
      link.isOut = true;
      await vi.waitFor(async () => {
        // The link says it with its next question.
        await computers.check(owner, main);
        const view = await computers.list(owner);
        expect(view.runners).toMatchObject([{ offline: true }]);
      }, 15_000);
      await expect(
        refusal(s.tools.decide(d.person.id, id, "approved"))
      ).resolves.toBe(L("core.computers.offline"));
      expect(cardOf(await d.reply())).toMatchObject({ status: "pending" });
      s.sent.length = 0;
      box.ran.length = 0;
      // The internet is lost already. A busy machine can take all of a short wait
      // before the link tries a box.
      delete times.openMs;
      await d.ask([runs("ls"), say("Listed")]);
      expect(offers(s.sent[0], RUN_SPEC)).toBeTruthy();
      expect(offers(s.sent[0], network)).toBeFalsy();
      expect(s.sent[0]).toContain(
        "The internet of your computer isn't working"
      );
      expect(box.ran).toStrictEqual(["ls"]);
    }, 60_000);

    it("ends what runs with the internet once they may no longer", async () => {
      await withNetwork();
      const [box] = await connected();
      const s = await server();
      const d = await desk(s);
      const { id } = cardOf(await d.ask([asksNetwork]));
      s.steps.push(runs("wait"));
      await s.tools.decide(d.person.id, id, "approved");
      await started(box);
      expect(box?.network).toBeTruthy();
      await d.person.loses();
      await ended(box);
      await s.settle();
      await expect(d.reply()).resolves.toMatchObject({ status: "refused" });
    }, 60_000);

    it.each([
      { attach: [], what: "none was attached" },
      { attach: ["sums.csv"], what: "unless one was attached" },
    ])(
      "tells the answer with the internet, once it runs nothing more, that no file goes: $what",
      async ({ attach }) => {
        await withNetwork();
        const [box] = await connected();
        box?.makes.set("/work/sums.csv", Buffer.from("city,total\n"));
        const s = await server({ limits: { steps: 1 } });
        const d = await desk(s);
        const asked = await d.ask([asksNetwork], withSheet);
        s.sent.length = 0;
        s.steps.push(runs("make", ...attach), say("Added up"));
        await s.tools.decide(d.person.id, cardOf(asked).id, "approved");
        await s.settle();
        await expect(d.reply()).resolves.toMatchObject({ status: "done" });
        expect(s.sent.map((b) => offers(b, RUN_ONLINE_SPEC))).toStrictEqual([
          true,
          false,
        ]);
        expect(s.sent.map(noFile)).toStrictEqual([false, attach.length === 0]);
        await expect(sentFiles(d.dm.id)).resolves.toHaveLength(attach.length);
        await ended(box);
      },
      60_000
    );

    it("has no internet and runs nothing in another attempt at that answer", async () => {
      await withNetwork();
      const [box] = await connected();
      const checked = box?.opened.length;
      const s = await server();
      const d = await desk(s);
      const { id } = cardOf(await d.ask([asksNetwork], withSheet));
      s.steps.push(calling("unknown_tool", {}));
      await s.tools.decide(d.person.id, id, "approved");
      await s.settle();
      const failed = await d.reply();
      expect(failed).toMatchObject({ status: "failed" });
      s.sent.length = 0;
      await s.replies.retry(d.person.id, failed?.id ?? "");
      await s.settle();
      expect(s.sent).toHaveLength(1);
      expect(offers(s.sent[0], RUN_SPEC)).toBeFalsy();
      expect(offers(s.sent[0], RUN_ONLINE_SPEC)).toBeFalsy();
      expect(noFile(s.sent[0])).toBeTruthy();
      expect(box?.opened).toHaveLength(checked ?? -1);
    }, 60_000);

    it("asks for no internet after it read the wiki, nor with a reason that makes no sense", async () => {
      await withNetwork();
      await connected();
      const s = await server();
      const d = await desk(s);
      await d.ask([calling("wiki_index", {}), say("Done")]);
      expect(offers(s.sent[0], network)).toBeTruthy();
      expect(offers(s.sent[1], RUN_SPEC)).toBeTruthy();
      expect(offers(s.sent[1], network)).toBeFalsy();
      const reply = await d.ask([
        calling("use_network", { reason: " " }),
        say("Without it, then"),
      ]);
      expect(reply?.proposal).toBeUndefined();
    }, 60_000);

    it("says on what it asks of a service that an earlier answer had the internet", async () => {
      await withNetwork();
      await connected();
      const s = await server();
      const d = await desk(s);
      const { allows, propose } = await tracker(s);
      await allows(d.agent.id);
      const { id } = cardOf(await d.ask([asksNetwork]));
      s.steps.push(say("Done"));
      await s.tools.decide(d.person.id, id, "approved");
      await s.settle();
      expect(cameBefore(await d.ask([propose]))).toStrictEqual(READ_ONE);
    }, 60_000);
  }
);
