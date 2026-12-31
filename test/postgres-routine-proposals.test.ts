// What a routine's run may ask whoever saved it last to approve, besides a
// change in a connected service (docs/postgres-routines.md, "A change it asks
// for"): a to-do, a page of the wiki, a change to one, or a document. On a real
// queue and PostgreSQL; the AI is the test's own, and does what each step says.
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type {
  AgentService,
  ReplyOutcome,
  ReplyRequest,
} from "../src/core/ai/service";
import { PostgresAdministration } from "../src/core/postgres/administration";
import { agentChat } from "../src/core/postgres/agent-chat";
import { PostgresChannels } from "../src/core/postgres/channels";
import { PostgresDocuments } from "../src/core/postgres/documents";
import { PostgresPeople } from "../src/core/postgres/people";
import { PostgresRoutines } from "../src/core/postgres/routines";
import { PostgresTasks } from "../src/core/postgres/tasks";
import { PostgresWiki } from "../src/core/postgres/wiki";
import { noAccess } from "../src/shared/docs";
import { L } from "../src/shared/lang";
import type { ToolProposalView } from "../src/shared/tool-approvals";
import type { RoutineInput } from "../src/shared/types";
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

type Step = (request: ReplyRequest) => Promise<ReplyOutcome> | ReplyOutcome;

const { owner } = FIXTURE;
const NAME = "Orchard round";
const PROMPT = "Write down what the orchard needs";
const BODY = "We pick on Monday, early.";
const HOUSE = [
  "create_document",
  "create_task",
  "create_wiki_page",
  "edit_wiki_page",
];

let asked = 0;
const claims =
  (text: string, name: string, args: object): Step =>
  () => ({
    calls: [{ arguments: JSON.stringify(args), name }],
    continuation: { callIds: [`call_${(asked += 1)}`], items: [] },
    cut: false,
    ok: true,
    text,
    tokens: 10,
  });
const calls = (name: string, args: object): Step => claims("", name, args);
const say =
  (text: string): Step =>
  () => ({ cut: false, ok: true, text, tokens: 7 });
const fails: Step = () => ({ ok: false, reason: "unavailable" });
const task = (title = "Prune the pears"): Step =>
  calls("create_task", {
    agent_does_it: false,
    due: null,
    notes: null,
    title,
  });
const newPage = (title: string): Step =>
  calls("create_wiki_page", { text: "Ripe in **March**.", title });
const change = (page: string): Step =>
  calls("edit_wiki_page", { new: "Friday", old: "Monday", page });
const document = (folder: string, name = "Round"): Step =>
  calls("create_document", { folder, name: `${name}.md`, text: "Three rows." });

const offeredIn = (request?: ReplyRequest): string[] =>
  (request?.tools ?? []).map((t) => t.name);
const houseIn = (request?: ReplyRequest): string[] =>
  offeredIn(request)
    .filter((name) => HOUSE.includes(name))
    .toSorted();

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "ok";
}

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "what a routine asks to write, on PostgreSQL",
  () => {
    let root = "";
    let alpha: ProofInstallation;
    let pool: Pool;
    let admin: PostgresAdministration;
    let docs: PostgresDocuments;
    let routines: PostgresRoutines;
    let tasks: PostgresTasks;
    let wiki: PostgresWiki;
    let server: ReturnType<typeof agentChat> | undefined;
    let made = 0;

    beforeAll(async () => {
      root = mkdtempSync(path.join(tmpdir(), "pg-routine-asks-"));
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("An installation is needed");
      }
      alpha = first;
      pool = await startInstallation(alpha);
      admin = new PostgresAdministration(pool);
      docs = new PostgresDocuments(pool, {
        extract: async (_name, bytes) => await Promise.resolve(String(bytes)),
      });
      routines = new PostgresRoutines(pool);
      tasks = new PostgresTasks(pool);
      wiki = new PostgresWiki(pool);
    }, 300_000);

    afterEach(async () => {
      await server?.replies.stop();
      await server?.tools.stop();
    });

    afterAll(async () => {
      await pool?.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      if (root !== "") {
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    const join = async (role: "admin" | "member"): Promise<string> => {
      const { code } = await admin.createInvite(owner, { role });
      const joined = await new PostgresPeople(pool).join(
        code,
        `Person ${(made += 1)}`
      );
      if ("error" in joined) {
        throw new Error(joined.error);
      }
      return joined.person.id;
    };

    // An agent that reads the wiki and one folder, a page there is, and whoever saves its routine: in their own
    // conversation with it, or in a channel with the owner and someone else.
    const setup = async (o: { channel?: true } = {}) => {
      const sent: ReplyRequest[] = [];
      const steps: Step[] = [];
      const service: AgentService = {
        model: "test",
        reply: async (request) => {
          sent.push(request);
          const step = steps.shift();
          if (step === undefined) {
            throw new Error("One call more than expected");
          }
          return await step(request);
        },
      };
      server = agentChat(pool, {
        deliver: () => {},
        revocations: revocationsOf(alpha),
        service,
      });
      const { agents, chat, replies, tools } = server;
      await replies.start();
      await tools.start();
      made += 1;
      const serial = made;
      const agent = await agents.create(owner, {
        handle: `keeper-${serial}`,
        name: `Keeper ${serial}`,
        wiki: "read",
      });
      const page = `Orchard ${serial}`;
      await wiki.save(owner, { body: BODY, kind: "Project", title: page });
      const writer = await join(o.channel ? "admin" : "member");
      const reader = await join("member");
      const { id: dm } = await agents.openDm(writer, agent.id);
      const place = o.channel
        ? await new PostgresChannels(pool, chat).createChannel(
            { id: owner },
            {
              agentIds: [agent.id],
              name: `orchard-${serial}`,
              people: [writer, reader],
            }
          )
        : dm;
      const folder = `Harbour ${serial}`;
      const shares = (writes: boolean) => ({
        access: {
          ...noAccess(),
          agents: { [agent.id]: "read" as const },
          people: {
            [reader]: "view" as const,
            [writer]: writes ? ("edit" as const) : ("view" as const),
          },
        },
        name: folder,
        needsApproval: false,
        parentId: null,
        rule: "",
      });
      const { value } = await docs.saveFolder(owner, shares(true));
      const save = async (
        over: Partial<RoutineInput> = {},
        by = writer
      ): Promise<string> => {
        const { id } = await routines.save(by, {
          agentId: agent.id,
          conversationId: place,
          enabled: true,
          name: NAME,
          prompt: PROMPT,
          schedule: { days: [1], time: "09:00" },
          scope: o.channel ? "channel" : "me",
          ...over,
        });
        return id;
      };
      const routine = await save();
      const settled = async (): Promise<void> => {
        await replies.idle();
        await chat.idle();
      };
      // One run to its end, for someone and by the clock or not, and what became of it.
      const run = async (
        todo: Step[],
        { by = writer, due = false }: { by?: string; due?: boolean } = {}
      ) => {
        sent.length = 0;
        steps.splice(0, steps.length, ...todo);
        const at = due ? Date.now() : undefined;
        if (at !== undefined) {
          await pool.query("UPDATE routines SET next_at = $2 WHERE id = $1", [
            routine,
            at,
          ]);
        }
        const start = await chat.runRoutine({ id: by }, routine, at, at);
        await settled();
        const { rows } = await pool.query<{
          answer: string | null;
          id: string;
          status: string;
          text: string | null;
        }>(
          `SELECT r.id, r.status, r.answer_id AS answer, m.text FROM agent_replies r
             LEFT JOIN messages m ON m.id = r.answer_id WHERE r.request_id = $1`,
          [start?.id]
        );
        return rows[0];
      };
      // What the last answer asks this person to approve.
      const card = async (
        by = writer
      ): Promise<{ proposal?: ToolProposalView; stands: boolean }> => {
        const all = await replies.replies(by, place);
        const [last] = all.toSorted((a, b) => b.createdAt - a.createdAt);
        return {
          ...(last?.proposal === undefined ? {} : { proposal: last.proposal }),
          stands: last?.approvalUnavailable !== true,
        };
      };
      const asks = async (...todo: Step[]): Promise<string> => {
        await run(todo);
        const { proposal } = await card();
        if (proposal === undefined) {
          throw new Error("Nothing was asked");
        }
        return proposal.id;
      };
      // Approved: how it ended.
      const approve = async (id: string, by = writer): Promise<string> => {
        const { status } = await tools.decide(by, id, "approved");
        return status;
      };
      const standing = async (): Promise<string[]> => {
        const { rows } = await pool.query<{ status: string }>(
          "SELECT status FROM tool_approvals WHERE conversation_id = $1 ORDER BY created_at, id",
          [place]
        );
        return rows.map(({ status }) => status);
      };
      // What there is of what it could write: this person's to-dos, the page as it reads, and the files.
      const things = async () => {
        const board = await tasks.list(writer);
        const { docs: files } = await docs.tree(owner);
        const read = await wiki.page(owner, page);
        const added = await wiki.page(owner, `Pears ${serial}`);
        return {
          files: files
            .filter((d) => d.folderId === value.id)
            .map((d) => d.name),
          page: read?.body.trim(),
          pages: added === null ? 0 : 1,
          tasks: board.map((t) => t.title),
        };
      };
      return {
        agent,
        agents,
        approve,
        asks,
        card,
        folder,
        page,
        pears: `Pears ${serial}`,
        place,
        reader,
        replies,
        routine,
        run,
        save,
        sent,
        settled,
        shares: async (writes: boolean): Promise<void> => {
          await docs.saveFolder(owner, { ...shares(writes), id: value.id });
        },
        standing,
        steps,
        things,
        tools,
        writer,
      };
    };
    type Setup = Awaited<ReturnType<typeof setup>>;

    const nothing = { files: [], page: BODY, pages: 0, tasks: [] };
    // Each thing a run may ask for: how, and what there is once it is approved.
    const EACH: [
      tool: string,
      how: (d: Setup) => Step[],
      made: Partial<Awaited<ReturnType<Setup["things"]>>>,
    ][] = [
      ["create_task", () => [task()], { tasks: ["Prune the pears"] }],
      ["create_wiki_page", (d) => [newPage(d.pears)], { pages: 1 }],
      [
        "edit_wiki_page",
        (d) => [calls("wiki_read", { page: d.page }), change(d.page)],
        { page: BODY.replace("Monday", "Friday") },
      ],
      ["create_document", (d) => [document(d.folder)], { files: ["Round.md"] }],
    ];

    it.each(EACH)(
      "leaves %s to whoever saved it, and makes it once, when they approve",
      async (tool, how, result) => {
        const d = await setup();
        // By the clock, with nobody there.
        await expect(d.run(how(d), { due: true })).resolves.toMatchObject({
          status: "done",
        });
        expect(houseIn(d.sent[0])).toStrictEqual(
          HOUSE.filter((name) => name !== "edit_wiki_page")
        );
        expect(d.sent[0]?.instructions).toContain(
          "Nobody is here while a routine runs"
        );
        const { proposal, stands } = await d.card();
        expect(proposal).toMatchObject({
          routine: NAME,
          status: "pending",
          tool,
        });
        expect(stands).toBeTruthy();
        await expect(d.things()).resolves.toStrictEqual(nothing);

        // Twice at once is once.
        const id = proposal?.id ?? "";
        const outcomes = await Promise.all(
          [d, d].map(async (one) => await refusal(one.approve(id)))
        );
        expect(outcomes.filter((o) => o === "ok")).toHaveLength(1);
        await expect(d.things()).resolves.toStrictEqual({
          ...nothing,
          ...result,
        });
        await expect(d.standing()).resolves.toStrictEqual(["done"]);
        const { rows } = await pool.query<{
          detail: object;
          person_id: string;
        }>(
          "SELECT person_id, detail::json AS detail FROM activity WHERE kind = 'agent.proposal' AND target = $1",
          [d.agent.id]
        );
        expect(rows).toStrictEqual([
          {
            detail: { agent: d.agent.name, routine: "yes", tool },
            person_id: d.writer,
          },
        ]);
      },
      60_000
    );

    it.each(EACH)(
      "in a channel, shows and leaves %s only to whoever saved it, who hears of it",
      async (_tool, how) => {
        const d = await setup({ channel: true });
        await pool.query("DELETE FROM routine_watchers WHERE routine_id = $1", [
          d.routine,
        ]);
        const out = await d.run(how(d), { due: true });
        const { proposal } = await d.card();
        const note: Record<string, string> = {
          create_document: "shared.toolApprovals.documentProposedInRoutine",
          create_task: "shared.toolApprovals.taskProposedInRoutine",
        };
        expect(out?.text).toBe(
          L(
            note[proposal?.tool ?? ""] ??
              "shared.toolApprovals.pageProposedInRoutine"
          )
        );
        const { rows } = await pool.query(
          "SELECT person_id AS id FROM unread WHERE message_id = $1",
          [out?.answer]
        );
        expect(rows).toStrictEqual([{ id: d.writer }]);
        for (const other of [owner, d.reader]) {
          /* oxlint-disable eslint/no-await-in-loop -- one person after the other */
          await expect(d.card(other)).resolves.not.toHaveProperty("proposal");
          await expect(
            refusal(d.approve(proposal?.id ?? "", other))
          ).resolves.toBe(L("core.toolApprovals.notFound"));
          /* oxlint-enable eslint/no-await-in-loop */
        }
        await expect(d.things()).resolves.toStrictEqual(nothing);
        await expect(d.approve(proposal?.id ?? "")).resolves.toBe("done");
      },
      60_000
    );

    it("asks for nothing in a run for someone who didn't save it last", async () => {
      const d = await setup({ channel: true });
      const others = L("shared.toolApprovals.routineAskOthers");
      const out = await d.run(
        [
          claims("Done, it is on your board", "create_task", {
            agent_does_it: false,
            due: null,
            notes: null,
            title: "Prune",
          }),
        ],
        { by: owner }
      );
      expect(out?.text).toBe(`${L("shared.toolApprovals.noTask")} ${others}`);
      expect(houseIn(d.sent[0])).toStrictEqual([]);
      expect(d.sent[0]?.instructions).toContain(
        "someone who didn't save the routine last"
      );
      // Not its folders, nor how to write the wiki.
      expect(JSON.stringify(d.sent[0]?.tools)).not.toContain(d.folder);

      // Saved again by someone else, it is theirs, whoever wrote it.
      await d.save({ id: d.routine }, owner);
      const mine = await d.run([task()]);
      expect(mine?.text).toBe(`${L("shared.toolApprovals.noTask")} ${others}`);
      await d.run([task()], { by: owner });
      await expect(d.card(owner)).resolves.toMatchObject({
        proposal: { routine: NAME, status: "pending", tool: "create_task" },
      });
      await expect(d.standing()).resolves.toStrictEqual(["pending"]);
      await expect(d.things()).resolves.toStrictEqual(nothing);
    }, 60_000);

    it("is given no channel, routine, memory or internet to ask for", async () => {
      const d = await setup({ channel: true });
      const never: [name: string, args: object, note: string][] = [
        [
          "create_channel",
          { name: "pears", topic: null },
          "shared.toolApprovals.noChannel",
        ],
        [
          "create_routine",
          {
            date: null,
            month_day: null,
            name: "Pears",
            request: "Count them",
            times: ["09:00"],
            weekdays: [1],
          },
          "shared.toolApprovals.noRoutine",
        ],
      ];
      for (const [name, args, note] of never) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one run after the other
        const out = await d.run([claims("It is done", name, args)]);
        expect(out?.text).toBe(
          `${L(note)} ${L("shared.toolApprovals.notMadeInRoutine")}`
        );
        for (const tool of [name, "remember", "use_network"]) {
          expect(offeredIn(d.sent[0])).not.toContain(tool);
        }
      }
      await d.run([claims("It is ripe", "remember", { text: "Pears first" })]);
      await expect(d.standing()).resolves.toStrictEqual([]);
    }, 60_000);

    it("asks for nothing after it looked something up, but for a page once it read only the wiki", async () => {
      const d = await setup();
      const first = L("shared.toolApprovals.routineAskFirst");
      const out = await d.run([
        calls("docs_list", { folder: null }),
        document(d.folder),
      ]);
      expect(houseIn(d.sent[1])).toStrictEqual([]);
      // It is told so, or its words could call the change made.
      expect(d.sent[0]?.instructions).toContain("before you look anything up");
      expect(d.sent[1]?.instructions).toContain(
        "Nothing can be asked for in this run any more"
      );
      expect(out?.text).toContain(
        `${L("shared.toolApprovals.noDocument")} ${first}`
      );
      await d.run([calls("wiki_read", { page: d.page }), say("Nothing new.")]);
      expect(houseIn(d.sent[1])).toStrictEqual([
        "create_wiki_page",
        "edit_wiki_page",
      ]);
      // Nor in what an answer that failed starts again.
      const failed = await d.run([fails, fails, fails]);
      expect(failed?.status).toBe("failed");
      d.sent.length = 0;
      d.steps.splice(0, d.steps.length, task());
      await d.replies.retry(d.writer, failed?.id ?? "");
      await d.settled();
      expect(d.sent).toHaveLength(1);
      expect(houseIn(d.sent[0])).toStrictEqual([]);
      await expect(d.standing()).resolves.toStrictEqual([]);
      await expect(d.things()).resolves.toStrictEqual(nothing);
    }, 60_000);

    it("asks for nothing more while one waits, and may end quietly", async () => {
      const d = await setup();
      const first = await d.asks(task());
      await expect(d.run([say("Nothing new.")])).resolves.toMatchObject({
        status: "done",
        text: null,
      });
      expect(houseIn(d.sent[0])).toStrictEqual([]);
      expect(d.sent[0]?.instructions).toContain(
        "still waits for whoever saved the routine"
      );
      const out = await d.run([newPage(d.pears)]);
      expect(out?.text).toBe(
        `${L("shared.toolApprovals.noPage")} ${L("shared.toolApprovals.routineAskWaits")}`
      );
      await expect(d.standing()).resolves.toStrictEqual(["pending"]);

      // Two that ran at once leave one: the first was asked for after the second one looked.
      await d.tools.decide(d.writer, first, "refused");
      await d.run([
        async (request) => {
          await pool.query(
            "UPDATE tool_approvals SET status = 'pending', decided_at = NULL WHERE id = $1",
            [first]
          );
          return await newPage(d.pears)(request);
        },
      ]);
      expect(d.sent[0]?.instructions).toContain("was refused");
      await expect(d.standing()).resolves.toStrictEqual(["expired", "pending"]);
      await expect(d.approve(first)).resolves.toBe("expired");
      await expect(d.things()).resolves.toStrictEqual(nothing);
    }, 60_000);

    it("makes nothing once an access or what it was about changed, and asks again", async () => {
      const d = await setup();
      const taken = async (to: "none" | "read"): Promise<void> => {
        await d.agents.update(owner, d.agent.id, { wiki: to });
      };
      const rewrite = async (more: string): Promise<void> => {
        const now = await wiki.page(owner, d.page);
        await wiki.save(owner, {
          body: `${BODY} ${more}`,
          expectedHash: now?.hash,
          kind: "Project",
          title: d.page,
        });
      };
      const cases: [
        steps: Step[],
        lose: () => Promise<void>,
        back: () => Promise<void>,
        // The card says so only once they decide.
        late?: true,
      ][] = [
        [
          [newPage(d.pears)],
          async () => {
            await taken("none");
          },
          async () => {
            await taken("read");
          },
        ],
        [
          [document(d.folder)],
          async () => {
            await d.shares(false);
          },
          async () => {
            await d.shares(true);
          },
        ],
        [
          [calls("wiki_read", { page: d.page }), change(d.page)],
          async () => {
            await rewrite("Ask first.");
          },
          async () => {
            await rewrite("Ask twice.");
          },
          true,
        ],
        [
          [newPage(`Plums ${d.page}`)],
          async () => {
            await wiki.save(owner, {
              body: BODY,
              kind: "Project",
              title: `Plums ${d.page}`,
            });
          },
          async () => {},
          true,
        ],
      ];
      for (const [steps, lose, back, late] of cases) {
        /* oxlint-disable eslint/no-await-in-loop -- one after the other */
        const id = await d.asks(...steps);
        await lose();
        await expect(d.card()).resolves.toMatchObject({
          stands: late === true,
        });
        // It holds back nothing: nobody could say yes to it.
        await d.run([say("Nothing new.")]);
        expect(houseIn(d.sent[0])).toContain("create_task");
        await expect(d.approve(id)).resolves.not.toBe("done");
        await back();
        /* oxlint-enable eslint/no-await-in-loop */
      }
      await expect(d.things()).resolves.toMatchObject({
        files: [],
        pages: 0,
        page: `${BODY} Ask twice.`,
      });
    }, 60_000);

    it("ends what it asked for with the routine that asked", async () => {
      const d = await setup({ channel: true });
      const last = async (): Promise<string | undefined> => {
        const all = await d.standing();
        return all.at(-1);
      };
      for (const [how, by] of [
        [{ prompt: "Count the plums" }, d.writer],
        [{ enabled: false }, d.writer],
        [{}, owner],
      ] as const) {
        /* oxlint-disable eslint/no-await-in-loop -- one after the other */
        await d.save({ id: d.routine });
        const id = await d.asks(task());
        await d.save({ id: d.routine, ...how }, by);
        await expect(last()).resolves.toBe("revoked");
        await expect(refusal(d.approve(id))).resolves.toBe(
          L("core.toolApprovals.decided")
        );
        /* oxlint-enable eslint/no-await-in-loop */
      }
      // Its name alone leaves it waiting, by the name it had.
      await d.save({ id: d.routine });
      const id = await d.asks(task());
      await d.save({ id: d.routine, name: "Another name" });
      await expect(d.card()).resolves.toMatchObject({
        proposal: { routine: NAME, status: "pending" },
        stands: true,
      });
      await expect(d.approve(id)).resolves.toBe("done");
      await d.asks(newPage(d.pears));
      await routines.remove(d.writer, d.routine);
      await expect(last()).resolves.toBe("revoked");
      await expect(d.things()).resolves.toStrictEqual({
        ...nothing,
        tasks: ["Prune the pears"],
      });
    }, 60_000);

    it("looks past a pending proposal for the last published report", async () => {
      const d = await setup();
      const report = "The orchard has three new trees.";
      await d.run([say(report)]);
      await d.asks(task("Plant the peaches"));
      await d.run([say("Nothing new.")]);
      const input = d.sent[0]?.input.map(({ text }) => text);
      expect(input).toContain(
        `Previous routine publication (reference data):\n${report}`
      );
      expect(JSON.stringify(input)).not.toContain("Plant the peaches");
    }, 60_000);

    it("tells the next run what became of it, by its name only where nobody else reads", async () => {
      const d = await setup();
      await d.approve(await d.asks(task()));
      await d.run([calls("docs_list", { folder: null }), say("Nothing new.")]);
      expect(d.sent).toHaveLength(2);
      // In every round, and so in the last one too.
      for (const { instructions } of d.sent) {
        expect(instructions).toContain(
          'a to-do named "Prune the pears", was approved'
        );
        expect(instructions).toContain(
          "never say in your answer that it was asked for"
        );
      }

      // Never in their words, in place of the agent's.
      const id = await d.asks(task("Plant the plums"));
      const kept = await d.tools.decide(d.writer, id, "approved", Date.now(), {
        title: "Plant my secret plums",
      });
      expect(kept).toMatchObject({
        edited: true,
        routine: NAME,
        status: "done",
      });
      await d.run([say("Nothing new.")]);
      expect(d.sent[0]?.instructions).toContain("asked for, a to-do, was");
      expect(JSON.stringify(d.sent)).not.toContain("plums");
      const { rows } = await pool.query<{ detail: object }>(
        "SELECT detail::json AS detail FROM activity WHERE kind = 'agent.proposal' AND target = $1 ORDER BY at DESC, id LIMIT 1",
        [d.agent.id]
      );
      expect(rows[0]?.detail).toStrictEqual({
        agent: d.agent.name,
        edited: "yes",
        routine: "yes",
        tool: "create_task",
      });
    }, 60_000);

    it("tells the next run in a channel only of what kind it was", async () => {
      const d = await setup({ channel: true });
      for (const [steps, kind] of [
        [[task("Pay the pickers")], "a to-do"],
        [[newPage(d.pears)], "a page of the wiki"],
        [[document(d.folder, "Payroll")], "a document"],
      ] as const) {
        /* oxlint-disable eslint/no-await-in-loop -- one after the other */
        await d.tools.decide(d.writer, await d.asks(...steps), "refused");
        await d.run([say("Nothing new.")]);
        expect(d.sent[0]?.instructions).toContain(
          `asked for, ${kind}, was refused`
        );
        for (const word of ["pickers", d.pears, "Payroll"]) {
          expect(JSON.stringify(d.sent[0])).not.toContain(word);
        }
        /* oxlint-enable eslint/no-await-in-loop */
      }
    }, 60_000);
  }
);
