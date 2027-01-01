// The steps of a routine's run on its card in the conversation (docs/postgres-reply-work.md, "The steps of a routine's
// run"): what each person who reads it gets, on a real queue and PostgreSQL. The AI is the test's own, and does what
// each step says.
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
import { PostgresPeople } from "../src/core/postgres/people";
import { routineSources } from "../src/core/postgres/routine-sources";
import { routineSteps } from "../src/core/postgres/routine-steps";
import { PostgresRoutines } from "../src/core/postgres/routines";
import { PostgresWiki } from "../src/core/postgres/wiki";
import type { PostgresMethod } from "../src/server/postgres-chat";
import { serveRoutines } from "../src/server/postgres-routines";
import { FILE_TOOL } from "../src/shared/agent-made-files";
import { L } from "../src/shared/lang";
import type { RoutineStep, RoutineSteps } from "../src/shared/routine-steps";
import type { Method } from "../src/shared/rpc";
import type { PersonAccess } from "../src/shared/types";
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

type Step = (
  request: ReplyRequest,
  signal: AbortSignal
) => Promise<ReplyOutcome> | ReplyOutcome;

const { owner } = FIXTURE;
const TITLE = "Amethyst harvest";
const PROMPT = "Tell what the amethyst harvest needs";

let asked = 0;
const calls =
  (...made: (readonly [name: string, args: object])[]): Step =>
  () => ({
    calls: made.map(([name, args]) => ({
      arguments: JSON.stringify(args),
      name,
    })),
    continuation: {
      callIds: made.map(() => `call_${(asked += 1)}`),
      items: [],
    },
    cut: false,
    ok: true,
    text: "",
    tokens: 10,
  });
const reads = (page: string): Step => calls(["wiki_read", { page }]);
const say =
  (text: string): Step =>
  () => ({ cut: false, ok: true, text, tokens: 7 });
const fails: Step = () => ({ ok: false, reason: "unavailable" });
const task: Step = calls([
  "create_task",
  { agent_does_it: false, due: null, notes: null, title: "Prune the pears" },
]);

// Each step by what it is, its kinds and how it went, without the times.
const told = ({ steps }: RoutineSteps): string[] =>
  steps.map((step: RoutineStep) =>
    [
      step.what,
      ...("kinds" in step ? [step.kinds.join("+")] : []),
      ...(step.state === undefined ? [] : [step.state]),
    ].join(" ")
  );

const later = (): { come: () => void; promise: Promise<void> } => {
  const made: { come?: () => void } = {};
  const promise = new Promise<void>((resolve) => {
    made.come = resolve;
  });
  return { come: () => made.come?.(), promise };
};
const nothing = async (): Promise<void> => {
  await Promise.resolve();
};

const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "ok";
};
const GONE = L("core.routineSteps.gone");

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "the steps of a routine's run, on PostgreSQL",
  () => {
    let root = "";
    let alpha: ProofInstallation;
    let pool: Pool;
    let admin: PostgresAdministration;
    let server: ReturnType<typeof agentChat> | undefined;
    let made = 0;

    beforeAll(async () => {
      root = mkdtempSync(path.join(tmpdir(), "pg-routine-steps-"));
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("An installation is needed");
      }
      alpha = first;
      pool = await startInstallation(alpha);
      admin = new PostgresAdministration(pool);
      await new PostgresWiki(pool).save(owner, {
        body: "We pick on Monday.",
        kind: "Project",
        title: TITLE,
      });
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

    // A routine of an agent that reads the wiki: in the channel of whoever saves it, the owner and someone else, or in
    // the saver's own conversation with the agent.
    const setup = async ({ dm = false }: { dm?: boolean } = {}) => {
      const steps: Step[] = [];
      const service: AgentService = {
        model: "test",
        reply: async (request, signal) => {
          const step = steps.shift();
          if (step === undefined) {
            throw new Error("One call more than expected");
          }
          return await step(request, signal);
        },
      };
      const open = () =>
        agentChat(pool, {
          deliver: () => {},
          revocations: revocationsOf(alpha),
          service,
        });
      server = open();
      await server.replies.start();
      await server.tools.start();
      made += 1;
      const serial = made;
      const agent = await server.agents.create(owner, {
        handle: `harvester-${serial}`,
        name: `Harvester ${serial}`,
        wiki: "read",
      });
      const writer = await join(dm ? "member" : "admin");
      const reader = await join("member");
      const direct = dm
        ? await server.agents.openDm(writer, agent.id)
        : undefined;
      const place =
        direct?.id ??
        (await new PostgresChannels(pool, server.chat).createChannel(
          { id: owner },
          {
            agentIds: [agent.id],
            name: `harvest-${serial}`,
            people: [writer, reader],
          }
        ));
      const { id: routine } = await new PostgresRoutines(pool).save(writer, {
        agentId: agent.id,
        conversationId: place,
        enabled: true,
        name: "Harvest round",
        prompt: PROMPT,
        schedule: { days: [1], time: "09:00" },
        scope: dm ? "me" : "channel",
      });
      // Starts one run, and gives its request.
      const start = async (...todo: Step[]): Promise<string> => {
        steps.push(...todo);
        const request = await server?.chat.runRoutine({ id: writer }, routine);
        if (!request) {
          throw new Error("It did not run");
        }
        return request.id;
      };
      const settle = async (): Promise<void> => {
        await server?.replies.idle();
        await server?.chat.idle();
      };
      const run = async (...todo: Step[]): Promise<string> => {
        const id = await start(...todo);
        await settle();
        return id;
      };
      const seen = async (
        by: string,
        id: string,
        now?: number
      ): Promise<RoutineSteps> => await routineSteps(pool, by, id, now);
      const replyOf = async (request: string): Promise<string> => {
        const { rows } = await pool.query<{ id: string }>(
          "SELECT id FROM agent_replies WHERE request_id = $1 ORDER BY created_at DESC LIMIT 1",
          [request]
        );
        return rows[0]?.id ?? "";
      };
      return {
        agent,
        chat: server.chat,
        open,
        place,
        reader,
        replyOf,
        routine,
        run,
        seen,
        settle,
        start,
        writer,
      };
    };

    it("tells everyone in the channel what a run looked up, when, and how each round went", async () => {
      const d = await setup();
      const id = await d.run(
        reads(TITLE),
        reads("No such page"),
        calls(["wiki_read", { page: TITLE }], ["wiki_read", { page: "Nope" }]),
        say("It needs rain")
      );
      const all = await d.seen(d.reader, id);
      expect(told(all)).toStrictEqual([
        "start",
        "work wiki done",
        "work wiki failed",
        "work wiki partly",
        "end answered",
      ]);
      expect(all).toMatchObject({ going: false, recorded: true });
      const times = all.steps.map(({ at }) => at);
      expect(times).toStrictEqual(times.toSorted((a, b) => a - b));
      await expect(d.seen(d.writer, id)).resolves.toStrictEqual(all);
      await expect(d.seen(owner, id)).resolves.toStrictEqual(all);
      // Nothing of what it was asked, looked for or said.
      expect(JSON.stringify(all)).not.toMatch(/amethyst|such|rain|harvest/iu);
      expect(
        new Set(all.steps.flatMap((step) => Object.keys(step)))
      ).toStrictEqual(new Set(["at", "what", "kinds", "state"]));
    });

    it("says that a run found nothing new, and that it looked nothing up", async () => {
      const d = await setup();
      const quiet = await d.run(reads(TITLE), say("Nothing new."));
      expect(told(await d.seen(d.reader, quiet))).toStrictEqual([
        "start",
        "work wiki done",
        "end quiet",
      ]);
      const plain = await d.run(say("It needs rain"));
      const none = await d.seen(d.reader, plain);
      expect(told(none)).toStrictEqual(["start", "end answered"]);
      expect(none.recorded).toBeTruthy();
    });

    it("tells a run from before the steps were kept from one that looked nothing up", async () => {
      const d = await setup();
      const old = await d.run(reads(TITLE), say("It needs rain"));
      const reply = await d.replyOf(old);
      await pool.query(
        "UPDATE agent_replies SET work_stages = NULL WHERE id = $1",
        [reply]
      );
      const none = await d.seen(d.reader, old);
      expect(none.recorded).toBeFalsy();
      expect(told(none)).toStrictEqual(["start", "end answered"]);
      // One kept before it was known how a round went: listed, without a word on it, whatever became of the run.
      await pool.query(
        `UPDATE agent_replies SET work_stages = '[{"at": 5, "kinds": ["wiki"], "name": "Secret desk"}]' WHERE id = $1`,
        [reply]
      );
      const some = await d.seen(d.reader, old);
      expect(told(some)).toStrictEqual(["start", "work wiki", "end answered"]);
      expect(some.recorded).toBeTruthy();
      expect(JSON.stringify(some)).not.toContain("Secret");
    });

    it("says only that the AI service failed the run, and never calls its rounds failed for it", async () => {
      const d = await setup();
      const id = await d.run(reads(TITLE), fails);
      const all = await d.seen(d.reader, id);
      expect(told(all)).toStrictEqual([
        "start",
        "work wiki done",
        "end failed",
      ]);
      expect(JSON.stringify(all)).not.toContain("unavailable");
      // Whoever it ran for lost the access: the others read that it failed, and no more.
      await pool.query(
        "UPDATE agent_replies SET status = 'refused', reason = 'revoked' WHERE id = $1",
        [await d.replyOf(id)]
      );
      expect(told(await d.seen(d.reader, id)).at(-1)).toBe("end failed");
    });

    it("follows a run under way, and says that it was stopped", async () => {
      const d = await setup();
      const during: RoutineSteps[] = [];
      let request = "";
      let stop = nothing;
      const gate = later();
      const look =
        (next: Step): Step =>
        async (asking, signal) => {
          await gate.promise;
          during.push(await d.seen(d.reader, request));
          return await next(asking, signal);
        };
      request = await d.start(look(reads(TITLE)), async () => {
        during.push(await d.seen(d.reader, request));
        await stop();
        return { cut: false, ok: true, text: "Too late", tokens: 1 };
      });
      stop = async () => {
        await server?.replies.cancel(d.writer, await d.replyOf(request));
      };
      gate.come();
      await d.settle();
      expect(during.map(told)).toStrictEqual([
        ["start"],
        ["start", "work wiki done"],
      ]);
      expect(during.every(({ going }) => going)).toBeTruthy();
      const over = await d.seen(d.reader, request);
      expect(told(over)).toStrictEqual([
        "start",
        "work wiki done",
        "end stopped",
      ]);
      expect(over.going).toBeFalsy();
    });

    it("says what was under way when the run was stopped or the server was", async () => {
      const d = await setup();
      const id = await d.run(reads(TITLE), say("It needs rain"));
      const reply = await d.replyOf(id);
      const as = async (
        status: string,
        reason: string | null,
        finished = true
      ): Promise<string[]> => {
        await pool.query(
          `UPDATE agent_replies SET status = $2, reason = $3, answer_id = NULL,
             finished_at = CASE WHEN $4 THEN created_at + 5 END,
             work_stages = jsonb_set(work_stages, '{-1,went}', '"open"') WHERE id = $1`,
          [reply, status, reason, finished]
        );
        return told(await d.seen(d.reader, id));
      };
      await expect(as("running", null, false)).resolves.toStrictEqual([
        "start",
        "work wiki working",
      ]);
      await expect(as("cancelled", null)).resolves.toStrictEqual([
        "start",
        "work wiki stopped",
        "end stopped",
      ]);
      await expect(as("failed", "interrupted")).resolves.toStrictEqual([
        "start",
        "work wiki stopped",
        "end interrupted",
      ]);
      // The server doesn't know what came of the round: it says nothing of it.
      await expect(as("failed", "timeout")).resolves.toStrictEqual([
        "start",
        "work wiki",
        "end failed",
      ]);
      await expect(as("done", null)).resolves.toStrictEqual([
        "start",
        "work wiki",
        "end quiet",
      ]);
    });

    it("interrupts on a restart the run that was under way, with the rounds it had", async () => {
      const d = await setup();
      const reached = later();
      const id = await d.start(reads(TITLE), async (_request, signal) => {
        reached.come();
        await new Promise((resolve) => {
          signal.addEventListener("abort", resolve, { once: true });
        });
        return { ok: false, reason: "timeout" };
      });
      await reached.promise;
      await server?.replies.stop();
      await server?.tools.stop();
      server = d.open();
      await server.replies.start();
      await d.settle();
      const all = await d.seen(d.reader, id);
      expect(told(all)).toStrictEqual([
        "start",
        "work wiki done",
        "end interrupted",
      ]);
      expect(all.going).toBeFalsy();
    });

    it("keeps each run to its own steps, two of them at once, and a new attempt to its own", async () => {
      const d = await setup();
      const both = later();
      let waiting = 0;
      const together =
        (next: Step): Step =>
        async (request, signal) => {
          waiting += 1;
          if (waiting === 2) {
            both.come();
          }
          await both.promise;
          return await next(request, signal);
        };
      // Whichever asks first takes the first answer, so each says by its rounds which one it was.
      const first = await d.start(together(reads(TITLE)));
      const second = await d.start(
        together(say("Nothing new.")),
        reads("No such page"),
        say("It needs rain")
      );
      await d.settle();
      const lists = [
        told(await d.seen(d.reader, first)),
        told(await d.seen(d.reader, second)),
      ].toSorted((a, b) => a.length - b.length);
      expect(lists).toStrictEqual([
        ["start", "end quiet"],
        ["start", "work wiki done", "work wiki failed", "end answered"],
      ]);

      const failed = await d.run(reads(TITLE), fails);
      await server?.replies.retry(d.writer, await d.replyOf(failed));
      await d.settle();
      const again = await d.seen(d.reader, failed);
      expect(
        told(again).filter((step) => step.startsWith("work"))
      ).toStrictEqual([]);
      expect(again.recorded).toBeTruthy();
    });

    it("tells only whoever decides what became of an approval", async () => {
      const d = await setup();
      const id = await d.run(task);
      const end = ["start", "end answered"];
      const mine = await d.seen(d.writer, id);
      expect(told(mine)).toStrictEqual([...end, "approval waiting"]);
      await expect(d.seen(d.reader, id).then(told)).resolves.toStrictEqual([
        ...end,
        "approval",
      ]);
      await expect(d.seen(owner, id).then(told)).resolves.toStrictEqual([
        ...end,
        "approval",
      ]);
      expect(JSON.stringify(mine)).not.toMatch(/prune|pears|task/iu);
      const late = Date.now() + 48 * 3_600_000;
      expect(told(await d.seen(d.writer, id, late)).at(-1)).toBe(
        "approval closed"
      );
      const { rows } = await pool.query<{ id: string }>(
        "SELECT id FROM tool_approvals WHERE reply_id = $1",
        [await d.replyOf(id)]
      );
      await server?.tools.decide(d.writer, rows[0]?.id ?? "", "refused");
      expect(told(await d.seen(d.writer, id)).at(-1)).toBe("approval refused");
      expect(told(await d.seen(d.reader, id)).at(-1)).toBe("approval");
    });

    it("gives nothing to whoever doesn't read the channel, nor after they lose it", async () => {
      const d = await setup();
      const id = await d.run(reads(TITLE), say("It needs rain"));
      const outsider = await join("member");
      await expect(refusal(d.seen(outsider, id))).resolves.toBe(GONE);
      await expect(refusal(d.seen(d.reader, id))).resolves.toBe("ok");
      await pool.query(
        "DELETE FROM conversation_people WHERE conversation_id = $1 AND person_id = $2",
        [d.place, d.reader]
      );
      await expect(refusal(d.seen(d.reader, id))).resolves.toBe(GONE);
      await expect(refusal(d.seen(d.writer, id))).resolves.toBe("ok");
    });

    it("gives nothing of a run in a channel the person doesn't read, though the routine is in one they do now", async () => {
      const d = await setup();
      const id = await d.run(reads(TITLE), say("It needs rain"));
      const late = await join("member");
      const other = await new PostgresChannels(pool, d.chat).createChannel(
        { id: owner },
        {
          agentIds: [d.agent.id],
          name: `orchard-${made}`,
          people: [d.writer, late],
        }
      );
      await pool.query(
        "UPDATE routines SET conversation_id = $2 WHERE id = $1",
        [d.routine, other]
      );
      await expect(refusal(d.seen(late, id))).resolves.toBe(GONE);
      await expect(refusal(d.seen(d.writer, id))).resolves.toBe("ok");
    });

    it("tells whoever it didn't run for only the kinds that the routine's page tells them by now", async () => {
      const d = await setup();
      const old = await d.run(reads(TITLE), reads("No page"), say("It rains"));
      const whole = [
        "start",
        "work wiki done",
        "work wiki failed",
        "end answered",
      ];
      const page = async (by: string): Promise<string[]> => {
        const { kinds } = await routineSources(pool, by, d.routine);
        return kinds;
      };
      await expect(page(d.reader)).resolves.toStrictEqual(["wiki"]);
      expect(told(await d.seen(d.reader, old))).toStrictEqual(whole);
      // It went from the routine, and in the channel nobody is told, whoever came in and however they did.
      await server?.agents.update(owner, d.agent.id, { wiki: "none" });
      const late = await join("member");
      await pool.query(
        "INSERT INTO conversation_people (conversation_id, person_id, joined_at) VALUES ($1, $2, $3)",
        [d.place, late, Date.now()]
      );
      for (const by of [d.reader, late, owner]) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await expect(page(by)).resolves.toStrictEqual([]);
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        const some = await d.seen(by, old);
        expect(told(some)).toStrictEqual([
          "start",
          "work  done",
          "work  failed",
          "end answered",
        ]);
        expect(JSON.stringify(some)).not.toContain("wiki");
      }
      // Whoever the run was for had them from the start.
      expect(told(await d.seen(d.writer, old))).toStrictEqual(whole);
      // It has the wiki again, and then its agent is put away, and the routine with it.
      await server?.agents.update(owner, d.agent.id, { wiki: "read" });
      expect(told(await d.seen(late, old))).toStrictEqual(whole);
      await server?.agents.archive(owner, d.agent.id, true);
      await expect(refusal(d.seen(d.reader, old))).resolves.toBe(GONE);
      await expect(refusal(d.seen(d.writer, old))).resolves.toBe(GONE);
    });

    it("says that the file a run made came with its answer", async () => {
      const d = await setup();
      const id = await d.run(
        calls([
          FILE_TOOL,
          { format: "docx", message: "Here is the plan.", name: "Plan" },
        ]),
        say("# Plan\n\nPrune the pears.")
      );
      expect(told(await d.seen(d.reader, id))).toStrictEqual([
        "start",
        "work file done",
        "end answered",
      ]);
      // The model stopped at its limit: the file says that it was cut, and so does its step.
      const short = await d.run(
        calls([
          FILE_TOOL,
          { format: "docx", message: "Here is the plan.", name: "Plan" },
        ]),
        () => ({ cut: true, ok: true, text: "# Plan", tokens: 7 })
      );
      expect(told(await d.seen(d.reader, short))[1]).toBe("work file partly");
    });

    it("gives nothing of a run from before the history limit, but to the owner", async () => {
      const d = await setup();
      const id = await d.run(reads(TITLE), say("It needs rain"));
      await pool.query("UPDATE messages SET at = 1000 WHERE id = $1", [id]);
      await expect(refusal(d.seen(d.reader, id))).resolves.toBe(GONE);
      await expect(refusal(d.seen(d.writer, id))).resolves.toBe(GONE);
      await expect(refusal(d.seen(owner, id))).resolves.toBe("ok");
    });

    it("gives those of a personal routine only to its owner", async () => {
      const d = await setup({ dm: true });
      const id = await d.run(reads(TITLE), say("It needs rain"));
      await expect(d.seen(d.writer, id).then(told)).resolves.toStrictEqual([
        "start",
        "work wiki done",
        "end answered",
      ]);
      await expect(refusal(d.seen(owner, id))).resolves.toBe(GONE);
      await expect(refusal(d.seen(d.reader, id))).resolves.toBe(GONE);
      // In a channel that both read, its request is there for everyone and its steps aren't.
      const c = await setup();
      const open = await c.run(reads(TITLE), say("It needs rain"));
      await pool.query("UPDATE routines SET scope = 'me' WHERE id = $1", [
        c.routine,
      ]);
      await expect(refusal(c.seen(c.reader, open))).resolves.toBe(GONE);
      await expect(refusal(c.seen(c.writer, open))).resolves.toBe("ok");
    });

    it("gives nothing of a run by an agent the person doesn't see, the routine's own or an earlier one", async () => {
      const d = await setup();
      const id = await d.run(reads(TITLE), say("It needs rain"));
      const access = async (to: PersonAccess | null): Promise<void> => {
        await pool.query("UPDATE people SET access = $2 WHERE id = $1", [
          d.reader,
          to === null ? null : JSON.stringify(to),
        ]);
      };
      const without = (agents: string[]): PersonAccess => ({
        agents,
        channels: [d.place],
        mode: "picked",
        sectors: [],
      });
      await access(without([]));
      await expect(refusal(d.seen(d.reader, id))).resolves.toBe(GONE);
      // The routine has another agent now, which they see. The run was the first one's.
      const other = await server?.agents.create(owner, {
        handle: `other-${made}`,
        name: `Other ${made}`,
      });
      await pool.query("UPDATE routines SET agent_id = $2 WHERE id = $1", [
        d.routine,
        other?.id,
      ]);
      await pool.query(
        "UPDATE conversations SET agent_ids = agent_ids || $2::text WHERE id = $1",
        [d.place, other?.id]
      );
      await access(without([other?.id ?? ""]));
      await expect(refusal(d.seen(d.reader, id))).resolves.toBe(GONE);
      await access(without([other?.id ?? "", d.agent.id]));
      await expect(refusal(d.seen(d.reader, id))).resolves.toBe("ok");
    });

    it("gives nothing once the request or the routine is gone, nor of a message that isn't a run", async () => {
      const d = await setup();
      const id = await d.run(reads(TITLE), say("It needs rain"));
      const other = await d.run(say("It needs rain"));
      const { rows } = await pool.query<{ id: string }>(
        "SELECT answer_id AS id FROM agent_replies WHERE request_id = $1",
        [id]
      );
      for (const wrong of [rows[0]?.id ?? "", "no-such-message"]) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await expect(refusal(d.seen(d.writer, wrong))).resolves.toBe(GONE);
      }
      await pool.query(
        "UPDATE messages SET deleted_at = $2, text = '' WHERE id = $1",
        [id, Date.now()]
      );
      await expect(refusal(d.seen(d.writer, id))).resolves.toBe(GONE);
      await expect(refusal(d.seen(d.writer, other))).resolves.toBe("ok");
      await new PostgresRoutines(pool).remove(d.writer, d.routine);
      await expect(refusal(d.seen(d.writer, other))).resolves.toBe(GONE);
    });

    it("answers the page's call for who is signed in, and refuses one that isn't in shape", async () => {
      const d = await setup();
      const id = await d.run(reads(TITLE), say("It needs rain"));
      const methods = new Map<Method, PostgresMethod>();
      serveRoutines(
        {
          chat: {
            runRoutine: async () => {
              await Promise.resolve();
              throw new Error("Not here");
            },
          },
          register: (name, method) => {
            methods.set(name, method);
          },
          tell: () => {},
        },
        pool
      );
      const answer = methods.get("routineSteps");
      const ask = async (by: string, params: unknown): Promise<unknown> =>
        await answer?.({
          now: Date.now(),
          params,
          person: { about: "", id: by, name: "", role: "member" },
        });
      await expect(ask(d.reader, { requestId: id })).resolves.toStrictEqual(
        await d.seen(d.reader, id)
      );
      const outsider = await join("member");
      await expect(refusal(ask(outsider, { requestId: id }))).resolves.toBe(
        GONE
      );
      await expect(refusal(ask(d.reader, {}))).resolves.not.toBe("ok");
      await expect(refusal(ask(d.reader, { requestId: 1 }))).resolves.not.toBe(
        "ok"
      );
    });
  }
);
