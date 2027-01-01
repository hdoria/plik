// A version of a file of Documents, given to the agents a message calls by
// whoever writes it (src/core/postgres/chosen-documents.ts,
// docs/postgres-agents.md, "A file of Documents"). The version is the one they
// chose, byte by byte, or nothing goes. It takes the agent, whoever asks and
// everyone who reads the conversation, when the message is written, before each
// call, while a computer works on it and before the answer is published. The
// door and the link are the real ones, and the boxes and the AI the test's own.
// Files and people are made up. Real PostgreSQL: only with POSTGRES_PROOF=1.
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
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
import { z } from "zod";

import { serviceFor } from "../src/core/ai/providers";
import type { Transport } from "../src/core/ai/service";
import { PostgresAdministration } from "../src/core/postgres/administration";
import { agentChat } from "../src/core/postgres/agent-chat";
import { PostgresChannels } from "../src/core/postgres/channels";
import { PostgresComputers } from "../src/core/postgres/computers";
import { documentsForAgents } from "../src/core/postgres/document-offers";
import { PostgresDocuments } from "../src/core/postgres/documents";
import { GIVEN_RULE, GONE_NOTE } from "../src/core/postgres/files-note";
import { PostgresPeople } from "../src/core/postgres/people";
import { answerRpc } from "../src/core/postgres/server-messages";
import { Runners } from "../src/core/runners/runners.ts";
import { extractFile } from "../src/core/wiki-extract";
import { FILES_CHOSEN, FILES_OTHER_AGENTS } from "../src/shared/agent-files";
import { QUESTION_TOOL } from "../src/shared/agent-questions";
import { WEB_TOOL } from "../src/shared/agent-web-tools";
import type { AgentLimits, AgentReplyView } from "../src/shared/agents";
import { AI_CATALOG } from "../src/shared/ai-providers";
import { noAccess } from "../src/shared/docs";
import type { Doc, FolderAccess } from "../src/shared/docs";
import { L } from "../src/shared/lang";
import { FakeBox } from "./helpers/fake-box";
import { Gate } from "./helpers/gate";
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
const b64 = (data: Buffer | string): string =>
  Buffer.from(data).toString("base64");
const MB = 1024 * 1024;
const SOON = { timeout: 15_000 };
const PNG = (n: number): Buffer =>
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n]);

type Step = (sent: string) => Said | Promise<Said>;
let calls = 0;
const calling =
  (name: string, args: Record<string, unknown>): Step =>
  () => ({ calls: [{ args, id: `call_${(calls += 1)}`, name }] });
const runs = (script: string): Step =>
  calling("run_code", { attach: [], script });
const say =
  (words: string): Step =>
  () => ({ text: words });

// The names of the tools a call offered.
const Round = z.object({ tools: z.array(z.object({ name: z.string() })) });
const toolsOf = (sent: string | undefined): string[] =>
  Round.parse(JSON.parse(sent ?? "{}")).tools.map((tool) => tool.name);
// What an answer without Documents may do next, and one with them never does.
const NEXT = [
  QUESTION_TOOL,
  WEB_TOOL,
  "create_task",
  "remember",
  "use_network",
];
// As a page has it once the person chose: this version of the file as it is.
const choice = (doc: Doc, version = doc.version) => ({
  current: doc.version,
  id: doc.id,
  version,
});
const migration = (name: string): string =>
  readFileSync(
    path.join(import.meta.dirname, "..", "db", "migrations", name),
    "utf-8"
  );
// As it is inside what was sent.
const quoted = (words: string): string => JSON.stringify(words).slice(1, -1);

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
const why = (key: string, params?: Record<string, number | string>) => ({
  code: FILES_CHOSEN,
  message: L(`core.chosenDocuments.${key}`, params),
});
const REVOKED = { reason: "revoked", status: "refused" };

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a file of Documents, chosen for an agent on PostgreSQL",
  () => {
    let root = "";
    let alpha: ProofInstallation;
    let sql: Pool;
    let pool: Pool;
    let admin: PostgresAdministration;
    let docs: PostgresDocuments;
    let computers: PostgresComputers;
    let runners: Runners;
    let door: RunnerDoor;
    let serial = 0;
    let analysts = "";
    const running: { stop: () => Promise<void> }[] = [];

    const server = async (
      limits: Partial<AgentLimits> = {},
      its: PostgresComputers = computers
    ) => {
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
        computers: its,
        extract: async (name, data) =>
          await extractFile(name, data).catch(() => ""),
        limits: { timeoutMs: 5000, ...limits },
        readPage: async () =>
          await Promise.resolve({ text: "A page", title: "Plans" }),
        revocations: revocationsOf(alpha),
        service,
      });
      running.push(wired.replies);
      await wired.replies.start();
      const settle = async (): Promise<void> => {
        await wired.replies.idle();
        await wired.chat.idle();
      };
      return {
        ...wired,
        channels: new PostgresChannels(pool, wired.chat),
        sent,
        settle,
        steps,
      };
    };
    type Server = Awaited<ReturnType<typeof server>>;
    // One that only keeps what is asked of it, for another to answer later.
    const holding = async (): Promise<Server> => await server({ running: 0 });
    const answers = async (...steps: Step[]): Promise<Server> => {
      const s = await server({ running: 0 });
      await s.replies.stop();
      const next = await server();
      next.steps.push(...steps);
      await next.settle();
      return next;
    };

    // A computer whose link came in.
    const connected = async (network = true): Promise<FakeBox> => {
      const box = new FakeBox("1");
      const { id, key } = await computers.add(owner, `Main ${(serial += 1)}`);
      door.link(key, [box], network);
      await vi.waitFor(() => {
        expect(runners.line(id).free("code")).toBe(1);
      }, SOON);
      return box;
    };
    const joins = async (): Promise<string> => {
      const { code } = await admin.createInvite(owner, { role: "member" });
      const out = await new PostgresPeople(pool).join(
        code,
        `Fictional ${(serial += 1)}`
      );
      if ("error" in out) {
        throw new Error(out.error);
      }
      // One for all of them: an installation has only so many.
      if (analysts === "") {
        const { role } = await admin.createRole(owner, {
          name: "Analysts",
          permissions: ["use_computers"],
        });
        analysts = role.id;
      }
      await admin.changePersonRoles(owner, out.person.id, {
        add: [analysts],
        remove: [],
      });
      return out.person.id;
    };
    const agent = async (s: Server) => {
      const handle = `given${(serial += 1)}`;
      const made = await s.agents.create(owner, {
        handle,
        name: handle,
        wiki: "read",
      });
      await computers.setAccess(owner, { agentId: made.id, allowed: true });
      return made;
    };

    const folder = async (
      access: Partial<FolderAccess>,
      more: Record<string, unknown> = {}
    ) => {
      const { value } = await docs.saveFolder(owner, {
        access: { ...noAccess(), ...access },
        name: `Shelf ${(serial += 1)}`,
        parentId: null,
        rule: "",
        ...more,
      });
      return value;
    };
    const add = async (
      folderId: string,
      name: string,
      data: Buffer | string,
      by: string = owner
    ): Promise<Doc> => await docs.add(by, { data: b64(data), folderId, name });
    const save = async (
      doc: Doc,
      data: Buffer | string,
      by: string = owner
    ): Promise<Doc> =>
      await docs.addVersion(by, {
        data: b64(data),
        expectedVersion: doc.version,
        folderId: doc.folderId,
        id: doc.id,
        name: doc.name,
      });

    // Someone in the DM of an agent, and a folder both of them read.
    const desk = async (s: Server) => {
      const [id, its] = [await joins(), await agent(s)];
      const { id: conversationId } = await s.agents.openDm(id, its.id);
      const access = {
        agents: { [its.id]: "read" as const },
        people: { [id]: "view" as const },
      };
      const shelf = await folder(access);
      const send = async (params: Record<string, unknown>): Promise<void> => {
        await answerRpc(s.chat, { id }, "sendMessage", {
          conversationId,
          shareFilesWith: [its.id],
          text: "What does it say?",
          ...params,
        });
      };
      const ask = async (params: Record<string, unknown>, ...steps: Step[]) => {
        s.steps.push(...steps);
        await send(params);
        await s.settle();
      };
      const change = async (to: Partial<FolderAccess>): Promise<void> => {
        await docs.saveFolder(owner, {
          access: { ...noAccess(), ...to },
          id: shelf.id,
          name: shelf.name,
          parentId: null,
          rule: "",
        });
      };
      return {
        access,
        agent: its,
        ask,
        change,
        conversationId,
        id,
        send,
        shelf,
      };
    };
    type Desk = Awaited<ReturnType<typeof desk>>;
    const replyOf = async (
      s: Server,
      d: Pick<Desk, "conversationId" | "id">
    ): Promise<AgentReplyView | undefined> => {
      const all = await s.replies.replies(d.id, d.conversationId);
      return all.toSorted((a, b) => b.createdAt - a.createdAt)[0];
    };
    const written = async (conversationId: string): Promise<number> => {
      const { rows } = await sql.query(
        "SELECT 1 FROM messages WHERE conversation_id = $1",
        [conversationId]
      );
      return rows.length;
    };
    // What Documents has of a file, whole.
    const kept = async (id: string) => {
      const { rows } = await sql.query<{
        data: Buffer;
        files: string;
        past: string;
        updated_at: string;
        version: number;
      }>(
        `SELECT d.version, d.data, d.updated_at, (SELECT count(*) FROM document_versions WHERE document_id = d.id) AS past,
                (SELECT count(*) FROM documents) AS files
           FROM documents d WHERE d.id = $1`,
        [id]
      );
      return rows[0];
    };
    // A channel with these people, the owner and an agent, and a folder that all
    // of them read.
    const team = async (s: Server, people: string[]) => {
      const its = await agent(s);
      const conversationId = await s.channels.createChannel(
        { id: owner },
        { agentIds: [its.id], name: `given-${(serial += 1)}`, people }
      );
      const access = {
        agents: { [its.id]: "read" as const },
        people: Object.fromEntries(people.map((id) => [id, "view" as const])),
      };
      const shelf = await folder(access);
      const send = async (id: string, params: Record<string, unknown>) => {
        await answerRpc(s.chat, { id }, "sendMessage", {
          conversationId,
          shareFilesWith: [its.id],
          text: `@${its.handle} what does it say?`,
          ...params,
        });
      };
      return { access, agent: its, conversationId, send, shelf };
    };

    beforeAll(async () => {
      process.env.TUCANO_LOCALE = "en";
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-given-")), "proof");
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

    beforeEach(async () => {
      pool = await startInstallation(alpha);
      runners = new Runners();
      computers = new PostgresComputers(pool, {
        network: true,
        runners,
        server: "https://popos.example",
      });
      admin = new PostgresAdministration(pool);
      docs = new PostgresDocuments(pool, {
        extract: async (_, bytes) => await Promise.resolve(bytes.toString()),
      });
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
      // An installation has only so many at work.
      await sql.query(
        "UPDATE agents SET archived_at = created_at WHERE archived_at IS NULL"
      );
      await pool.end();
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

    it("gives the version the person chose, for that answer alone", async () => {
      const s = await server();
      const d = await desk(s);
      const first = await add(d.shelf.id, "prices.csv", "city;total\nOld;11\n");
      const doc = await save(first, "city;total\nNew;22\n");
      const before = await kept(doc.id);
      await d.ask({ chosenDocuments: [choice(doc, 1)] });
      expect(s.sent).toHaveLength(1);
      expect(s.sent[0]).toContain("| Old | 11 |");
      expect(s.sent[0]).not.toContain("New");
      expect(s.sent[0]).toContain(
        String.raw`and you have now: \"prices.csv\", version 1]`
      );
      expect(s.sent[0]).toContain(quoted(GIVEN_RULE));
      await expect(replyOf(s, d)).resolves.toMatchObject({
        documents: [{ current: 2, id: doc.id, name: "prices.csv", version: 1 }],
        status: "done",
      });

      // Nobody else is told, the next message has none of it, and Documents is
      // as it was.
      await expect(
        s.replies.replies(owner, d.conversationId)
      ).rejects.toMatchObject({ code: "not-found" });
      await d.ask({ text: "And now?" });
      expect(s.sent[1]).not.toMatch(/Old \||prices\.csv|Copies of files/u);
      const last = await replyOf(s, d);
      expect(last?.documents).toBeUndefined();
      await expect(kept(doc.id)).resolves.toStrictEqual(before);
    }, 60_000);

    it("gives two versions of one file, each told apart, and the bytes of a picture and a PDF", async () => {
      const s = await server();
      const d = await desk(s);
      const both = await save(
        await add(d.shelf.id, "plan.md", "first words"),
        "second words"
      );
      await d.ask({ chosenDocuments: [choice(both, 1), choice(both)] });
      expect(s.sent[0]).toContain("first words");
      expect(s.sent[0]).toContain("second words");
      expect(s.sent[0]).toContain(
        String.raw`\"plan.md\", version 1; \"plan.md\", version 2]`
      );
      for (const [version, words] of [
        "first words",
        "second words",
      ].entries()) {
        expect(s.sent[0]).toContain(
          String.raw`\"name\":\"plan.md\",\"version\":${version + 1},\"text\":\"${words}\"`
        );
      }

      const photo = await save(
        await add(d.shelf.id, "site.png", PNG(1)),
        PNG(2)
      );
      const bill = await save(
        await add(d.shelf.id, "bill.pdf", "%PDF-1.4 one"),
        "%PDF-1.4 two"
      );
      await d.ask({ chosenDocuments: [choice(photo, 1), choice(bill, 1)] });
      for (const went of [PNG(1), "%PDF-1.4 one"]) {
        expect(s.sent[1]).toContain(b64(went));
      }
      for (const stayed of [PNG(2), "%PDF-1.4 two"]) {
        expect(s.sent[1]).not.toContain(b64(stayed));
      }
    }, 60_000);

    it("refuses with the same words whatever keeps a version from someone there, and writes nothing", async () => {
      const s = await server();
      const [asks, other] = [await joins(), await joins()];
      const t = await team(s, [asks, other]);
      const doc = await save(await add(t.shelf.id, "open.md", "one"), "two");
      const shelf = async (
        access: Partial<FolderAccess>,
        more?: Record<string, unknown>
      ) => {
        const closed = await folder(access, more);
        return await add(closed.id, "closed.md", "closed");
      };
      const { agents, people } = t.access;
      const signed = await folder(
        { agents, people: { [asks]: "edit", [other]: "view" } },
        { needsApproval: true }
      );
      const pending = await add(signed.id, "waits.md", "waits", asks);
      expect(pending.status).toBe("review");
      const trashed = await add(t.shelf.id, "gone.md", "gone");
      await docs.trash(owner, trashed.id);
      const none = [
        { current: 1, id: crypto.randomUUID(), version: 1 },
        { current: 9, id: doc.id, version: 7 },
        // The agent, whoever asks and someone else there, one at a time.
        choice(await shelf({ people })),
        choice(await shelf({ agents, people: { [other]: "view" } })),
        choice(await shelf({ agents, people: { [asks]: "view" } })),
        choice(pending),
        choice(trashed),
        // Nothing a page would send.
        { current: 2, id: doc.id, version: 3 },
        { current: 2, id: doc.id, version: 0 },
        { current: 2, id: "x' OR true", version: 1 },
        "open.md",
      ];
      const before = await written(t.conversationId);
      for (const one of none) {
        // oxlint-disable-next-line no-await-in-loop -- one refusal after the other
        const said = await refusal(
          t.send(asks, { chosenDocuments: [choice(doc, 1), one] })
        );
        expect({ one, said }).toStrictEqual({ one, said: why("gone") });
      }
      await expect(written(t.conversationId)).resolves.toBe(before);
      expect(s.sent).toHaveLength(0);

      // With those four it goes. To another agent than the person saw, it doesn't.
      await expect(
        refusal(
          t.send(asks, {
            chosenDocuments: [choice(doc, 1)],
            shareFilesWith: ["another"],
          })
        )
      ).resolves.toMatchObject({ code: FILES_OTHER_AGENTS });
      await t.send(asks, { chosenDocuments: [choice(doc, 1)] });
      await s.settle();
      expect(s.sent).toHaveLength(1);
      expect(s.sent[0]).toContain("one");
      // Only whoever asked sees what went.
      await expect(
        replyOf(s, { conversationId: t.conversationId, id: other })
      ).resolves.toBeUndefined();
    }, 90_000);

    it("asks again when another version was saved before the message, or before it went", async () => {
      const queue = await holding();
      const d = await desk(queue);
      const first = await add(d.shelf.id, "prices.md", "first price");
      const second = await save(first, "second price");
      const before = await written(d.conversationId);
      await expect(
        refusal(d.send({ chosenDocuments: [choice(first)] }))
      ).resolves.toStrictEqual(why("changed", { name: "prices.md" }));
      await expect(written(d.conversationId)).resolves.toBe(before);

      await d.send({ chosenDocuments: [choice(second, 1)] });
      await queue.replies.stop();
      await save(second, "third price");
      const s = await answers();
      expect(s.sent).toHaveLength(0);
      await expect(replyOf(s, d)).resolves.toMatchObject({
        ...REVOKED,
        documents: [{ current: 3, version: 1 }],
        documentsChanged: true,
      });
    }, 60_000);

    it("keeps to the version it got when another is saved, or the file renamed, after it went", async () => {
      const s = await server();
      const d = await desk(s);
      const doc = await add(d.shelf.id, "prices.md", "first price");
      await d.ask(
        { chosenDocuments: [choice(doc)] },
        async () => {
          await save(doc, "second price");
          await docs.rename(owner, doc.id, "costs.md");
          return await calling("wiki_index", {})("");
        },
        say("It says the first price")
      );
      expect(s.sent).toHaveLength(2);
      expect(s.sent[1]).toContain("first price");
      expect(s.sent[1]).not.toContain("second price");
      expect(s.sent[1]).toContain(String.raw`\"prices.md\", version 1]`);
      const reply = await replyOf(s, d);
      expect(reply).toMatchObject({
        documents: [{ current: 2, name: "costs.md", version: 1 }],
        status: "done",
      });
      expect(reply?.documentsChanged).toBeUndefined();
    }, 60_000);

    it("sends nothing once one of its readers lost the file while it waited", async () => {
      const queue = await holding();
      const lost: [Desk, (d: Desk, doc: Doc) => Promise<unknown>][] = [];
      const loses = async (by: (d: Desk, doc: Doc) => Promise<unknown>) => {
        const d = await desk(queue);
        const doc = await add(d.shelf.id, "plan.md", "the plan");
        await d.send({ chosenDocuments: [choice(doc)] });
        lost.push([d, by]);
        await by(d, doc);
      };
      await loses(async (d) => {
        await d.change({ agents: {}, people: d.access.people });
      });
      await loses(async (d) => {
        await d.change({ agents: d.access.agents, people: {} });
      });
      await loses(async (_, doc) => await docs.trash(owner, doc.id));
      await queue.replies.stop();
      const s = await answers();
      expect(s.sent).toHaveLength(0);
      for (const [d] of lost) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        const reply = await replyOf(s, d);
        expect(reply).toMatchObject(REVOKED);
        // Nor does it say that a version changed, or what the file is called.
        expect(reply?.documentsChanged).toBeUndefined();
        expect(reply?.documents === undefined).toBe(lost[0]?.[0] !== d);
      }
    }, 60_000);

    it("publishes nothing once someone who would read the answer can't open the file", async () => {
      const s = await server();
      const [asks, other] = [await joins(), await joins()];
      const t = await team(s, [asks, other]);
      const doc = await add(t.shelf.id, "plan.md", "the plan");
      s.steps.push(async () => {
        await docs.saveFolder(owner, {
          access: {
            ...noAccess(),
            agents: t.access.agents,
            people: { [asks]: "view" },
          },
          id: t.shelf.id,
          name: t.shelf.name,
          parentId: null,
          rule: "",
        });
        return { text: "It says the plan" };
      });
      await t.send(asks, { chosenDocuments: [choice(doc)] });
      const before = await written(t.conversationId);
      await s.settle();
      expect(s.sent).toHaveLength(1);
      await expect(written(t.conversationId)).resolves.toBe(before);
      await expect(
        replyOf(s, { conversationId: t.conversationId, id: asks })
      ).resolves.toMatchObject(REVOKED);
    }, 60_000);

    it("gives only what was approved, where the folder asks for approval", async () => {
      const s = await server();
      const d = await desk(s);
      const signed = await folder(
        { ...d.access, people: { [d.id]: "edit" } },
        { needsApproval: true }
      );
      const first = await add(signed.id, "contract.md", "signed words");
      expect(first).toMatchObject({ officialVersion: 1, status: "official" });
      const doc = await save(first, "draft words", d.id);
      expect(doc).toMatchObject({ officialVersion: 1, version: 2 });
      const offered = await documentsForAgents(pool, d.id, {
        agentIds: [d.agent.id],
        conversationId: d.conversationId,
      });
      expect(offered).toMatchObject([
        { current: 2, id: doc.id, official: 1, versions: [{ n: 1 }] },
      ]);
      expect(offered[0]?.versions).toHaveLength(1);
      await expect(
        refusal(d.send({ chosenDocuments: [choice(doc)] }))
      ).resolves.toStrictEqual(why("gone"));
      await d.ask({ chosenDocuments: [choice(doc, 1)] });
      expect(s.sent[0]).toContain("signed words");
      expect(s.sent[0]).not.toContain("draft words");
    }, 60_000);

    it("keeps to the approved version it got when another is approved after it went", async () => {
      const s = await server();
      const d = await desk(s);
      const signed = await folder(
        { ...d.access, people: { [d.id]: "edit" } },
        { needsApproval: true }
      );
      const first = await add(signed.id, "contract.md", "signed words");
      const doc = await save(first, "newer words", d.id);
      await d.ask(
        { chosenDocuments: [choice(doc, 1)] },
        async () => {
          await docs.decide(owner, { id: doc.id, ok: true, version: 2 });
          return await calling("wiki_index", {})("");
        },
        say("It says the signed words")
      );
      expect(s.sent).toHaveLength(2);
      expect(s.sent[1]).toContain("signed words");
      expect(s.sent[1]).not.toContain("newer words");
      const reply = await replyOf(s, d);
      expect(reply).toMatchObject({
        documents: [{ current: 2, version: 1 }],
        status: "done",
      });
      expect(reply?.documentsChanged).toBeUndefined();
    }, 60_000);

    it("asks again when another version is approved before the one chosen went", async () => {
      const queue = await holding();
      const d = await desk(queue);
      const signed = await folder(
        { ...d.access, people: { [d.id]: "edit" } },
        { needsApproval: true }
      );
      const first = await add(signed.id, "contract.md", "signed words");
      const second = await save(first, "never approved", d.id);
      const third = await save(second, "newer words", d.id);
      await d.send({ chosenDocuments: [choice(third, 1)] });
      await docs.decide(owner, { id: third.id, ok: true, version: 3 });
      // The one that was approved then, and the one that never was.
      for (const version of [1, 2]) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await expect(
          refusal(d.send({ chosenDocuments: [choice(third, version)] }))
        ).resolves.toStrictEqual(why("changed", { name: "contract.md" }));
      }
      await queue.replies.stop();
      const s = await answers();
      expect(s.sent).toHaveLength(0);
      await expect(replyOf(s, d)).resolves.toMatchObject({
        ...REVOKED,
        documentsChanged: true,
      });
    }, 60_000);

    it("gives a file of the person's own only in the agent's DM, with their leave", async () => {
      const s = await server();
      const d = await desk(s);
      const { folders } = await docs.tree(d.id);
      const own = folders.find((one) => one.privateTo === d.id);
      const mine = await add(own?.id ?? "", "notes.md", "my notes", d.id);
      const list = async (
        personal?: boolean,
        conversationId = d.conversationId
      ) =>
        await documentsForAgents(pool, d.id, {
          agentIds: [d.agent.id],
          conversationId,
          ...(personal === undefined ? {} : { personal }),
        });
      await expect(list()).resolves.toStrictEqual([]);
      await expect(list(true)).resolves.toMatchObject([
        { id: mine.id, personal: true },
      ]);
      await expect(
        refusal(d.send({ chosenDocuments: [choice(mine)] }))
      ).resolves.toStrictEqual(why("gone"));
      await d.ask({ chosenDocuments: [choice(mine)], sharePersonalDocs: true });
      expect(s.sent[0]).toContain("my notes");

      const t = await team(s, [d.id]);
      await expect(
        documentsForAgents(pool, d.id, {
          agentIds: [t.agent.id],
          conversationId: t.conversationId,
          personal: true,
        })
      ).resolves.toStrictEqual([]);
      await expect(
        refusal(t.send(d.id, { chosenDocuments: [choice(mine)] }))
      ).resolves.toStrictEqual(why("gone"));

      // Moved to the team, what it said before is still theirs alone.
      const edited = await save(mine, "for everyone", d.id);
      await d.change({ agents: d.access.agents, people: { [d.id]: "edit" } });
      const { value: moved } = await docs.move(d.id, edited.id, d.shelf.id);
      await expect(list(true)).resolves.toMatchObject([
        { current: moved.version, id: mine.id, versions: [{}] },
      ]);
      await expect(
        refusal(
          d.send({
            chosenDocuments: [choice(moved, 1)],
            sharePersonalDocs: true,
          })
        )
      ).resolves.toStrictEqual(why("gone"));
    }, 60_000);

    it("offers what every agent of the message may be given there, and nothing to anyone else", async () => {
      const s = await server();
      const d = await desk(s);
      const [second, other] = [await agent(s), await joins()];
      // Someone else sees the folder too, but not that conversation.
      const shared = await folder({
        agents: { [d.agent.id]: "read", [second.id]: "read" },
        people: { [d.id]: "view", [other]: "view" },
      });
      const one = await save(
        await add(d.shelf.id, "only-one.md", "a"),
        "a longer one"
      );
      const both = await add(shared.id, "for-both.md", "b");
      const hers = await folder({ people: { [d.id]: "view" } });
      await add(hers.id, "no.md", "c");
      const list = async (
        personId: string,
        p: { agentIds: string[]; conversationId?: string; q?: string }
      ) => {
        const found = await documentsForAgents(pool, personId, {
          conversationId: d.conversationId,
          ...p,
        });
        return found.map((file) => file.name).toSorted();
      };
      const its = d.agent.id;
      await expect(list(d.id, { agentIds: [its] })).resolves.toStrictEqual([
        "for-both.md",
        "only-one.md",
      ]);
      await expect(
        list(d.id, { agentIds: [its, second.id] })
      ).resolves.toStrictEqual(["for-both.md"]);
      await expect(
        list(d.id, { agentIds: [its], q: "only" })
      ).resolves.toStrictEqual(["only-one.md"]);
      const [file] = await documentsForAgents(pool, d.id, {
        agentIds: [its],
        conversationId: d.conversationId,
        q: "only",
      });
      expect(file).toMatchObject({
        current: 2,
        folder: d.shelf.name,
        id: one.id,
        versions: [
          { n: 2, size: 12 },
          { n: 1, size: 1 },
        ],
      });
      expect(file?.versions.map(({ at }) => typeof at)).toStrictEqual([
        "number",
        "number",
      ]);
      const nothing = [
        list(other, { agentIds: [its] }),
        list(d.id, { agentIds: [] }),
        list(d.id, { agentIds: [its, "another"] }),
        list(d.id, { agentIds: [its], conversationId: "another" }),
      ];
      await expect(Promise.all(nothing)).resolves.toStrictEqual([
        [],
        [],
        [],
        [],
      ]);
      expect(both.version).toBe(1);
    }, 60_000);

    it("says what an agent without a computer can't get, and how much goes at once", async () => {
      const s = await server();
      const d = await desk(s);
      const page = await add(d.shelf.id, "page.html", "<p>Made up</p>");
      const big = await add(
        d.shelf.id,
        "big.pdf",
        "%PDF-1.4".padEnd(6 * MB, "x")
      );
      const small = await add(d.shelf.id, "one.md", "one");
      const heavy = await Promise.all(
        [1, 2].map(
          async (n) =>
            await add(
              d.shelf.id,
              `heavy-${n}.pdf`,
              `%PDF-1.4 ${n}`.padEnd(4.5 * MB, "x")
            )
        )
      );
      const asks = async (...chosen: Doc[]) =>
        await refusal(
          d.send({ chosenDocuments: chosen.map((doc) => choice(doc)) })
        );
      await expect(asks(page)).resolves.toStrictEqual(
        why("computer", { name: "page.html" })
      );
      await expect(asks(big)).resolves.toStrictEqual(why("tooBig", { mb: 5 }));
      await expect(asks(...heavy)).resolves.toStrictEqual(
        why("tooMuch", { total: 8 })
      );
      // With one of the message that goes too.
      const two = await save(small, "two");
      const three = await save(two, "three");
      const all = [choice(three, 1), choice(three, 2), choice(three, 3)];
      await expect(
        refusal(
          d.send({
            chosenDocuments: all,
            images: [{ data: b64(PNG(1)), mime: "image/png", name: "a.png" }],
            shareFiles: true,
          })
        )
      ).resolves.toStrictEqual(why("tooMany", { max: 3 }));
      const many = Array.from({ length: 7 }, (_, n) => ({
        current: 9,
        id: three.id,
        version: n + 1,
      }));
      await expect(
        refusal(d.send({ chosenDocuments: many }))
      ).resolves.toStrictEqual(why("tooMany", { max: 6 }));
      expect(s.sent).toHaveLength(0);
      await d.ask({ chosenDocuments: [...all, ...all] });
      expect(s.sent[0]).toContain(String.raw`\"one.md\", version 3]`);
    }, 60_000);

    it("counts as the team's own: no change, question, site nor service follows, and a new attempt goes without it", async () => {
      await connected();
      const s = await server();
      const d = await desk(s);
      await sql.query("UPDATE agents SET web = true WHERE id = $1", [
        d.agent.id,
      ]);
      const doc = await add(d.shelf.id, "plan.md", "the plan");
      const text = "See https://example.com/plans and say";
      await d.ask({ text });
      expect(toolsOf(s.sent[0])).toStrictEqual(expect.arrayContaining(NEXT));
      s.sent.length = 0;
      await d.ask(
        { chosenDocuments: [choice(doc)], text },
        calling("use_network", { reason: "To send it" }),
        say("No")
      );
      const given = toolsOf(s.sent[0]);
      expect(given).toContain("run_code");
      expect(given).toContain("docs_read");
      expect(NEXT.filter((tool) => given.includes(tool))).toStrictEqual([]);
      const { rows } = await sql.query(
        "SELECT 1 FROM tool_approvals WHERE conversation_id = $1",
        [d.conversationId]
      );
      expect(rows).toHaveLength(0);
    }, 60_000);

    it("goes without it in a new attempt, which hears so", async () => {
      const s = await server();
      const d = await desk(s);
      const doc = await add(d.shelf.id, "plan.md", "the plan");
      await d.ask({ chosenDocuments: [choice(doc)] }, () => {
        throw new Error("Down");
      });
      const failed = await replyOf(s, d);
      expect(failed).toMatchObject({ status: "failed" });
      await s.replies.retry(d.id, failed?.id ?? "");
      await s.settle();
      const last = s.sent.at(-1);
      expect(last).not.toContain("the plan");
      expect(last).toContain(quoted(GONE_NOTE));
    }, 60_000);

    it("sends it once, however often the page asks, and never another version under the same send", async () => {
      const s = await server();
      const d = await desk(s);
      const doc = await save(await add(d.shelf.id, "plan.md", "one"), "two");
      const send = { chosenDocuments: [choice(doc, 1)], clientId: "one-send" };
      await d.ask(send);
      // The answer to the first try was lost, and another version came since.
      await save(doc, "three");
      await d.ask({
        ...send,
        chosenDocuments: [{ ...choice(doc, 1), current: 3 }],
      });
      await d.ask(send);
      expect(s.sent).toHaveLength(1);
      await expect(
        refusal(d.send({ ...send, chosenDocuments: [choice(doc)] }))
      ).resolves.toMatchObject({
        message: L("core.postgresChat.sendConflict"),
      });
      await expect(
        refusal(d.send({ clientId: "one-send" }))
      ).resolves.toMatchObject({
        message: L("core.postgresChat.sendConflict"),
      });
    }, 60_000);

    it("puts those bytes on the agent's computer, which the next answer never finds", async () => {
      const box = await connected();
      const s = await server();
      const d = await desk(s);
      const doc = await save(
        await add(d.shelf.id, "page.html", "<p>First</p>"),
        "<p>Second</p>"
      );
      const before = await kept(doc.id);
      const checked = box.opened.length;
      const read = runs("cat /work/page.html");
      await d.ask({ chosenDocuments: [choice(doc, 1)] }, read, say("Read"));
      expect(s.sent[0]).toContain(
        String.raw`on your computer: \"/work/page.html\", version 1]`
      );
      expect(s.sent[0]).not.toMatch(/First|Second/u);
      expect(s.sent[1]).toContain("<p>First</p>");
      await vi.waitFor(() => {
        expect(box.env).toBeUndefined();
      }, SOON);
      await expect(kept(doc.id)).resolves.toStrictEqual(before);

      s.sent.length = 0;
      await d.ask({}, read, say("Gone"));
      expect(s.sent[1]).toContain("No such file");
      expect(box.opened).toHaveLength(checked + 2);
      await expect(replyOf(s, d)).resolves.toMatchObject({ status: "done" });
    }, 60_000);

    it("starts no computer with it once another version was saved after the first call", async () => {
      const box = await connected();
      const s = await server();
      const d = await desk(s);
      const doc = await add(d.shelf.id, "page.html", "<p>First</p>");
      await d.ask(
        { chosenDocuments: [choice(doc)] },
        async () => {
          await save(doc, "<p>Second</p>");
          return await runs("cat /work/page.html")("");
        },
        say("Never")
      );
      expect(s.sent).toHaveLength(1);
      expect(box.ran).toStrictEqual([]);
      await expect(replyOf(s, d)).resolves.toMatchObject({
        ...REVOKED,
        documentsChanged: true,
      });
    }, 60_000);

    it.each([
      {
        data: "<p>First</p>",
        name: "page.html",
        others: [],
        revised: "<p>Second</p>",
      },
      {
        data: "%PDF-1.4 first",
        name: "bill.pdf",
        others: ["one.pdf", "two.pdf", "three.pdf"],
        revised: "%PDF-1.4 second",
      },
    ])(
      "uploads nothing if $name changes while the computer opens",
      async ({ data, name, others, revised }) => {
        const box = await connected();
        const s = await server();
        const d = await desk(s);
        const doc = await add(d.shelf.id, name, data);
        const more = await Promise.all(
          others.map(
            async (file) => await add(d.shelf.id, file, "%PDF-1.4 other")
          )
        );
        const release = new Gate();
        const open = box.open.bind(box);
        const opening = vi
          .spyOn(box, "open")
          .mockImplementation(async (...args) => {
            await release.passed();
            await open(...args);
          });
        const put = vi.spyOn(box, "put");
        s.steps.push(runs("ls"), say("Never"));

        try {
          await d.send({
            chosenDocuments: [doc, ...more].map((file) => choice(file)),
          });
          await vi.waitFor(() => {
            expect(opening).toHaveBeenCalledOnce();
          }, SOON);
          await save(doc, revised);
        } finally {
          release.open();
        }
        await s.settle();

        expect(put).not.toHaveBeenCalled();
        expect(box.ran).toStrictEqual([]);
        await expect(replyOf(s, d)).resolves.toMatchObject({
          ...REVOKED,
          documentsChanged: true,
        });
      },
      60_000
    );

    it("keeps working on the version it got when another is saved after its computer opened", async () => {
      const box = await connected();
      const s = await server();
      const d = await desk(s);
      const doc = await add(d.shelf.id, "page.html", "<p>First</p>");
      await d.ask(
        { chosenDocuments: [choice(doc)] },
        runs("echo 1"),
        async () => {
          await save(doc, "<p>Second</p>");
          return await runs("cat /work/page.html")("");
        },
        say("It says First")
      );
      expect(box.ran).toHaveLength(2);
      expect(s.sent[2]).toContain("<p>First</p>");
      await expect(replyOf(s, d)).resolves.toMatchObject({
        documents: [{ current: 2, version: 1 }],
        status: "done",
      });
    }, 60_000);

    it("ends what runs on it, and its copy, when a reader loses the file or the person stops", async () => {
      const box = await connected();
      const s = await server();
      const ends = async (by: (d: Desk) => Promise<unknown>) => {
        const d = await desk(s);
        const doc = await add(d.shelf.id, "page.html", "<p>First</p>");
        s.steps.length = 0;
        s.steps.push(runs("wait"), say("Never"));
        await d.send({ chosenDocuments: [choice(doc)] });
        await vi.waitFor(() => {
          expect(box.busy).toBeTruthy();
        }, SOON);
        await by(d);
        await vi.waitFor(() => {
          expect(box.env).toBeUndefined();
        }, SOON);
        await s.settle();
        return await replyOf(s, d);
      };
      const lost = await ends(async (d) => {
        await d.change({ agents: {}, people: d.access.people });
      });
      expect(lost).toMatchObject(REVOKED);
      const stopped = await ends(async (d) => {
        const reply = await replyOf(s, d);
        await s.replies.cancel(d.id, reply?.id ?? "");
      });
      expect(stopped).toMatchObject({ status: "cancelled" });
      expect(s.sent).toHaveLength(2);
    }, 60_000);

    it("tells of one that only its computer opens, when that went away before the answer", async () => {
      await connected();
      const queue = await holding();
      const d = await desk(queue);
      const page = await add(d.shelf.id, "page.html", "<p>First</p>");
      const notes = await add(d.shelf.id, "notes.md", "the notes");
      await d.send({ chosenDocuments: [choice(page), choice(notes)] });
      await queue.replies.stop();
      const s = await server(
        {},
        new PostgresComputers(pool, {
          runners: new Runners(),
          server: "https://popos.example",
        })
      );
      await s.settle();
      expect(s.sent).toHaveLength(1);
      expect(s.sent[0]).toContain("the notes");
      expect(s.sent[0]).toContain(
        String.raw`and you have now: \"notes.md\", version 1]`
      );
      expect(s.sent[0]).toContain(
        String.raw`and you can't open: \"page.html\", version 1]`
      );
      expect(s.sent[0]).not.toContain("<p>First</p>");
    }, 60_000);

    it("comes to a database with files already chosen, and goes back", async () => {
      const s = await server();
      const d = await desk(s);
      await d.ask({
        files: [{ data: b64("%PDF-1.4 made up"), name: "bill.pdf" }],
      });
      const { rows: files } = await sql.query<{ id: string }>(
        `SELECT f.id FROM message_attachments f JOIN messages m ON m.id = f.message_id WHERE m.conversation_id = $1`,
        [d.conversationId]
      );
      await d.ask({ chosenFiles: files.map(({ id }) => id) });
      const c = await sql.connect();
      const all = async () => {
        const { rows } = await c.query<{ r: unknown }>(
          "SELECT to_jsonb(r) - 'chosen_documents' - 'documents_changed' AS r FROM agent_replies r ORDER BY id"
        );
        return rows;
      };
      try {
        await c.query("BEGIN");
        const before = await all();
        await c.query(
          "ALTER TABLE agent_replies DROP COLUMN chosen_documents, DROP COLUMN documents_changed"
        );
        await expect(all()).resolves.toStrictEqual(before);
        await c.query(migration("0126_agent_opens_a_document_version.sql"));
        await expect(all()).resolves.toStrictEqual(before);
        const { rows } = await c.query(
          "SELECT count(*)::int AS n, count(chosen_files)::int AS chosen, count(chosen_documents)::int AS given, count(*) FILTER (WHERE documents_changed)::int AS changed FROM agent_replies WHERE conversation_id = $1",
          [d.conversationId]
        );
        expect(rows).toStrictEqual([{ changed: 0, chosen: 1, given: 0, n: 2 }]);
        // No answer with the internet carries one, whoever writes the row.
        await expect(
          c.query(
            `UPDATE agent_replies SET uses_network = true, chosen_documents = '[{"id": "a", "version": 1, "current": 1}]' WHERE conversation_id = $1`,
            [d.conversationId]
          )
        ).rejects.toMatchObject({ code: "23514" });
      } finally {
        await c.query("ROLLBACK");
        c.release();
      }
    }, 60_000);
  }
);
