// A routine with a model of its own (docs/postgres-routines.md): which model the
// provider is asked for, with whose key or account, who may choose it, and what
// each run says it used. The providers are stand-ins that keep every request, so
// a model, an account or a key no one chose would be seen there. Real PostgreSQL
// in Docker: only with POSTGRES_PROOF=1.

/* oxlint-disable no-await-in-loop -- one installation is shared: its steps go in order */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { isRecord } from "../src/core/ai/service";
import type { HttpAnswer, Transport } from "../src/core/ai/service";
import type { SignInEnds } from "../src/core/engines/plan-accounts";
import { UNASKED } from "../src/core/engines/plan-round";
import type { PlanAnswer, PlanRound } from "../src/core/engines/plan-round";
import { PostgresAdministration } from "../src/core/postgres/administration";
import { agentChat } from "../src/core/postgres/agent-chat";
import type { PlanPrograms } from "../src/core/postgres/ai-accounts";
import { PostgresAiConnections } from "../src/core/postgres/ai-connections";
import { aiKeys } from "../src/core/postgres/ai-keys";
import type { ChatDelivery } from "../src/core/postgres/chat";
import { loadMigrations, migrate } from "../src/core/postgres/migrations";
import { openingFor } from "../src/core/postgres/opening";
import { PostgresPeople } from "../src/core/postgres/people";
import { PostgresRoutines } from "../src/core/postgres/routines";
import type { AiSignIn } from "../src/shared/ai-accounts";
import { AI_CATALOG } from "../src/shared/ai-providers";
import type { AiChoice, AiProvider } from "../src/shared/ai-providers";
import { L } from "../src/shared/lang";
import { noNewsPhrase } from "../src/shared/routine-news";
import type { Message, Routine, RoutineInput } from "../src/shared/types";
import { noPrograms } from "./helpers/fake-claude";
import {
  cleanProof,
  connection,
  defaultRevocations,
  discardRevocations,
  FIXTURE,
  loadProof,
  prepareProof,
  revocationsOf,
  scratchDatabase,
  startInstallation,
} from "./helpers/postgres-proof";
import type { ProofInstallation } from "./helpers/postgres-proof";

const MIGRATION = 126;
const KEY = "fixture-anthropic-key-that-opens-nothing-AbC1";
const GEMINI_KEY = "fixture-gemini-key-that-opens-nothing-QrS3";
const SERVER_KEY = "fixture-server-key-that-opens-nothing-TuV4";
const { general, owner } = FIXTURE;
const idOf = (provider: AiProvider, name: string): string => {
  const found = AI_CATALOG[provider].models.find((m) => m.name.includes(name));
  if (found === undefined) {
    throw new Error(`${name} left the list these tests pick from`);
  }
  return found.id;
};
// What an installation with that provider starts with, and two others of it.
const SONNET = AI_CATALOG.anthropic.models[0].id;
const OPUS = idOf("anthropic", "Opus");
const HAIKU = idOf("anthropic", "Haiku");
const LUNA = idOf("openai", "Luna");
const GEMINI = AI_CATALOG.gemini.models[0].id;
const NONE = { models: [] };
const UNKNOWN = { models: [], unknown: true };

interface Sent {
  headers: string;
  model: string;
}

const claudeSays = (content: unknown[], stop = "end_turn"): unknown => ({
  content,
  stop_reason: stop,
  usage: { input_tokens: 11, output_tokens: 4 },
});
const words = (text: string): unknown => claudeSays([{ text, type: "text" }]);
const lookup = claudeSays(
  [{ id: "call_1", input: {}, name: "wiki_index", type: "tool_use" }],
  "tool_use"
);
const geminiSays = (text: string): unknown => ({
  status: "completed",
  steps: [{ content: [{ text, type: "text" }], type: "model_output" }],
  usage: { total_tokens: 9 },
});
const openaiSays = (text: string): unknown => ({
  output: [
    {
      content: [{ text, type: "output_text" }],
      role: "assistant",
      type: "message",
    },
  ],
  status: "completed",
});

const modelIn = (url: string, body: string): string => {
  const asked: unknown = JSON.parse(body);
  return isRecord(asked) && typeof asked.model === "string" ? asked.model : url;
};

const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "ok";
};

// In the place of the subscriptions' programs: the model each call asked for,
// and of which account. `during` is done while one is being answered.
class Programs {
  asked: { account: string; model: string }[] = [];
  during: (() => Promise<void>) | undefined;
  signedIn: Promise<void> = Promise.resolve();

  of(): PlanPrograms {
    return Object.assign(noPrograms(), {
      answer: async (
        account: { id: string },
        round: PlanRound,
        signal: AbortSignal
      ): Promise<PlanAnswer> => {
        this.asked.push({ account: account.id, model: round.model });
        await this.during?.();
        return signal.aborted || !(await round.still())
          ? UNASKED
          : { calls: [], end: "completed", ok: true, text: "Noted." };
      },
      signIn: (_account: unknown, ends: SignInEnds): AiSignIn => {
        this.signedIn = (async () => {
          await Promise.resolve();
          await ends.keep({ plan: "max" }, async () => {});
          ends.ended?.();
        })();
        return { attempt: "attempt", state: "preparing" };
      },
    });
  }
}

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "a routine's own model on PostgreSQL",
  () => {
    let root = "";
    let alpha: ProofInstallation;
    let sql: Pool;
    let made = 0;
    const ends: (() => Promise<unknown>)[] = [];

    const server = async (
      o: {
        env?: Record<string, string>;
        // How many replies go on at once: with none, a run only waits.
        running?: number;
        statuses?: number[];
      } = {}
    ) => {
      const pool = await startInstallation(alpha);
      const sent: Sent[] = [];
      const answering: { with: (one: Sent) => unknown } = {
        with: ({ model }) => {
          if (model === LUNA) {
            return openaiSays("Hello");
          }
          return model === GEMINI ? geminiSays("Hello") : words("Hello");
        },
      };
      const transport: Transport = async (url, init): Promise<HttpAnswer> => {
        const one = {
          headers: JSON.stringify(init.headers),
          model: modelIn(url, init.body),
        };
        sent.push(one);
        const body = await answering.with(one);
        return { json: async () => body, status: o.statuses?.shift() ?? 200 };
      };
      const programs = new Programs();
      const ai = new PostgresAiConnections(pool, {
        env: o.env ?? {},
        keys: aiKeys(
          Buffer.from(alpha.secrets.serverKey, "base64"),
          alpha.identity.id
        ),
        probe: async () =>
          await Promise.resolve({ json: async () => ({}), status: 200 }),
        programs: programs.of(),
        transport,
      });
      await ai.load();
      const heard: ChatDelivery[] = [];
      const wired = agentChat(pool, {
        deliver: (out) => {
          heard.push(...out);
        },
        limits: {
          timeoutMs: 5000,
          ...(o.running === undefined ? {} : { running: o.running }),
        },
        revocations: revocationsOf(alpha),
        service: ai,
      });
      ends.push(async () => {
        await wired.replies.stop();
        await pool.end();
      });
      await wired.replies.start();
      const routines = new PostgresRoutines(
        pool,
        (ended) => {
          wired.replies.archived(ended);
        },
        ai
      );
      const agent = async (choice: AiChoice | null = null) => {
        made += 1;
        return await wired.agents.create(owner, {
          ai: choice,
          handle: `runs-${made}`,
          name: `Runs${made}`,
          wiki: "read",
        });
      };
      const save = async (
        agentId: string,
        changes: Partial<RoutineInput> = {},
        by: string = owner
      ): Promise<Routine> => {
        const dm = await wired.agents.openDm(by, agentId);
        return await routines.save(by, {
          agentId,
          conversationId: dm.id,
          enabled: true,
          name: "Morning",
          prompt: "Say good morning",
          schedule: { days: [1, 2, 3, 4, 5], time: "09:00" },
          ...changes,
        });
      };
      // The request of a routine's last run, as this person's page opens now.
      const opened = async (
        routine: Routine,
        by: string = owner
      ): Promise<Message | undefined> => {
        const { messages } = await openingFor(pool, { id: by });
        return messages.findLast(
          ({ author }) => author.kind === "routine" && author.id === routine.id
        );
      };
      // What this person's open page heard of a request, of all that was told.
      const told = (
        request: Message | undefined,
        by: string = owner,
        from = 0
      ): Message[] =>
        heard
          .slice(from)
          .flatMap(({ event, to }) =>
            event.type === "message_changed" &&
            to === by &&
            event.message.id === request?.id
              ? [event.message]
              : []
          );
      // One run to its end, and how its reply ended. What an open page heard of
      // the run is what another one opens with.
      const run = async (routine: Routine, by: string = owner) => {
        const from = heard.length;
        await wired.chat.runRoutine({ id: by }, routine.id);
        await wired.replies.idle();
        await wired.chat.idle();
        const [reply] = await wired.replies.replies(by, routine.conversationId);
        const request = await opened(routine, by);
        const last = told(request, by, from).at(-1);
        expect(last?.ranWith).toStrictEqual(request?.ranWith);
        return { ranWith: request?.ranWith, reply, request };
      };
      const connectKeys = async (): Promise<void> => {
        await ai.connect(owner, { key: KEY, provider: "anthropic" });
        await ai.connect(owner, { key: GEMINI_KEY, provider: "gemini" });
      };
      return {
        agent,
        ai,
        answering,
        connectKeys,
        opened,
        pool,
        programs,
        routines,
        run,
        save,
        sent,
        told,
        ...wired,
      };
    };
    type Server = Awaited<ReturnType<typeof server>>;

    // The ways its person ends a run that isn't over.
    const endsRun = async (
      s: Server,
      how: string,
      { agentId, conversationId, id }: Routine
    ): Promise<void> => {
      if (how === "stops the run") {
        const [going] = await s.replies.replies(owner, conversationId);
        await s.replies.cancel(owner, going?.id ?? "");
      } else if (how === "deletes the routine") {
        await s.routines.remove(owner, id);
      } else if (how === "pauses every agent") {
        await s.replies.pause(owner, true);
        await s.replies.pause(owner, false);
      } else {
        await s.save(agentId, { enabled: false, id });
      }
    };

    // Someone who joined, and the way to give them the agents to manage and to
    // take that away.
    const keeper = async (pool: Pool) => {
      const admin = new PostgresAdministration(pool);
      const { code } = await admin.createInvite(owner, { role: "member" });
      const joined = await new PostgresPeople(pool).join(
        code,
        `Keeper ${(made += 1)}`
      );
      if ("error" in joined) {
        throw new Error(joined.error);
      }
      const { role } = await admin.createRole(owner, {
        name: `Agent keeper ${made}`,
        permissions: ["manage_agents"],
      });
      const { id } = joined.person;
      const manages = async (on: boolean): Promise<void> => {
        await admin.changePersonRoles(owner, id, {
          add: on ? [role.id] : [],
          remove: on ? [] : [role.id],
        });
      };
      return { id, manages };
    };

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
    }, 300_000);

    afterEach(async () => {
      for (const end of ends.splice(0)) {
        await end();
      }
      await sql.query(
        "DELETE FROM routines; DELETE FROM ai_fallbacks; DELETE FROM ai_connections; DELETE FROM ai_accounts; DELETE FROM ai_default; DELETE FROM agent_replies; UPDATE conversations SET agent_ids = '{}' WHERE kind = 'channel'; UPDATE agents SET ai_provider = NULL, ai_model = NULL, ai_account = NULL"
      );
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

    it("starts with its agent's model, runs with another on the same key, goes back, and each run keeps what it used", async () => {
      const s = await server();
      await s.connectKeys();
      const { id: agentId } = await s.agent();
      const routine = await s.save(agentId);
      expect(routine).not.toHaveProperty("model");
      const first = await s.run(routine);
      const { id } = routine;
      const own = await s.save(agentId, { id, model: HAIKU });
      expect(own.model).toBe(HAIKU);
      await expect(s.routines.list(owner)).resolves.toMatchObject([
        { id, model: HAIKU },
      ]);
      const second = await s.run(routine);
      const back = await s.save(agentId, { id, model: null });
      expect(back).not.toHaveProperty("model");
      const third = await s.run(routine);
      expect(s.sent.map((x) => x.model)).toStrictEqual([SONNET, HAIKU, SONNET]);
      expect(s.sent.every((x) => x.headers.includes(KEY))).toBeTruthy();

      // Whatever the agent and the routine are set to since.
      await s.agents.update(owner, agentId, {
        ai: { model: GEMINI, provider: "gemini" },
      });
      await s.save(agentId, { id, model: GEMINI });
      const { messages } = await openingFor(s.pool, { id: owner });
      const kept = [first, second, third].map(
        ({ request }) => messages.find((m) => m.id === request?.id)?.ranWith
      );
      expect(kept).toStrictEqual([
        { models: [SONNET] },
        { models: [HAIKU] },
        { models: [SONNET] },
      ]);
    }, 60_000);

    it("says what a run with nothing new used", async () => {
      const s = await server();
      await s.connectKeys();
      const { id: agentId } = await s.agent();
      const routine = await s.save(agentId, { model: HAIKU });
      s.answering.with = () => words(noNewsPhrase());
      const { ranWith, reply, request } = await s.run(routine);
      expect(reply).toMatchObject({ status: "done" });
      expect(request?.noNews).toBeTruthy();
      expect(ranWith).toStrictEqual({ models: [HAIKU] });
    }, 60_000);

    it("runs with another model on the server's own key", async () => {
      const s = await server({ env: { TUCANO_OPENAI_API_KEY: SERVER_KEY } });
      const { id: agentId } = await s.agent();
      const routine = await s.save(agentId, { model: LUNA });
      await s.run(routine);
      expect(s.sent.map((x) => x.model)).toStrictEqual([LUNA]);
      await expect(
        refusal(s.save(agentId, { id: routine.id, model: HAIKU }))
      ).resolves.toBe(L("core.routines.modelUnavailable"));
    }, 60_000);

    it("refuses, as it is saved, a model the agent's key doesn't have and what names none", async () => {
      const s = await server();
      await s.connectKeys();
      const { id: agentId } = await s.agent();
      const { id } = await s.save(agentId, { model: HAIKU });
      for (const model of [GEMINI, "claude-of-tomorrow"]) {
        await expect(refusal(s.save(agentId, { id, model }))).resolves.toBe(
          L("core.routines.modelUnavailable")
        );
      }
      for (const model of ["", "a b", "'; --", "x".repeat(200)]) {
        await expect(refusal(s.save(agentId, { id, model }))).resolves.toBe(
          L("core.postgresTasks.invalid")
        );
      }
      await expect(s.routines.list(owner)).resolves.toMatchObject([
        { model: HAIKU },
      ]);
    }, 60_000);

    it("lets only whoever manages agents choose one, and anyone go back", async () => {
      const s = await server();
      await s.connectKeys();
      const { id: agentId } = await s.agent();
      const someone = await keeper(s.pool);
      await expect(
        refusal(s.save(agentId, { model: HAIKU }, someone.id))
      ).resolves.toBe(L("core.routines.modelNotYours"));
      await someone.manages(true);
      const routine = await s.save(agentId, { model: HAIKU }, someone.id);
      await someone.manages(false);

      // It was theirs to choose, and no longer is: it costs nothing more.
      const stopped = await s.run(routine, someone.id);
      expect(stopped.reply).toMatchObject({
        reason: "model-unavailable",
        status: "failed",
      });
      expect(stopped.ranWith).toStrictEqual(NONE);
      expect(s.sent).toStrictEqual([]);
      // They can still rename it, which keeps the choice, and go back.
      const { id } = routine;
      const renamed = await s.save(agentId, { id, name: "Dawn" }, someone.id);
      expect(renamed).toMatchObject({ model: HAIKU, name: "Dawn" });
      await expect(
        refusal(s.save(agentId, { id, model: OPUS }, someone.id))
      ).resolves.toBe(L("core.routines.modelNotYours"));
      await s.save(agentId, { id, model: null }, someone.id);
      await s.run(routine, someone.id);
      expect(s.sent.map((x) => x.model)).toStrictEqual([SONNET]);
    }, 60_000);

    it("tells the model of a channel's routine only to whoever manages agents", async () => {
      const s = await server();
      await s.connectKeys();
      const { id: agentId } = await s.agent();
      await sql.query(
        "UPDATE conversations SET agent_ids = ARRAY[$1] WHERE id = $2",
        [agentId, general]
      );
      const { id } = await s.save(agentId, {
        conversationId: general,
        model: HAIKU,
        scope: "channel",
      });
      const someone = await keeper(s.pool);
      const seen = async () => {
        const list = await s.routines.list(someone.id);
        return list.find((r) => r.id === id);
      };
      const hidden = await seen();
      expect(hidden).toMatchObject({ id });
      expect(hidden).not.toHaveProperty("model");
      await someone.manages(true);
      await expect(seen()).resolves.toMatchObject({ model: HAIKU });
    }, 60_000);

    it("stops before its next call when whoever chose the model no longer may", async () => {
      const s = await server();
      await s.connectKeys();
      const { id: agentId } = await s.agent();
      const someone = await keeper(s.pool);
      await someone.manages(true);
      const routine = await s.save(agentId, { model: HAIKU }, someone.id);
      s.answering.with = async () => {
        await someone.manages(false);
        return lookup;
      };
      const { ranWith, reply } = await s.run(routine, someone.id);
      expect(reply).toMatchObject({
        reason: "model-unavailable",
        status: "failed",
      });
      expect(ranWith).toStrictEqual({ models: [HAIKU] });
      expect(s.sent.map((x) => x.model)).toStrictEqual([HAIKU]);
    }, 60_000);

    it("keeps the choice when an app that knows nothing of it saves the routine, and makes one when asked twice", async () => {
      const s = await server();
      await s.connectKeys();
      const { id: agentId } = await s.agent();
      const dm = await s.agents.openDm(owner, agentId);
      const older: RoutineInput = {
        agentId,
        conversationId: dm.id,
        enabled: true,
        name: "Morning",
        prompt: "Say good morning",
        schedule: { days: [1], time: "09:00" },
      };
      const input = { ...older, model: HAIKU };
      const clientId = randomUUID();
      const first = await s.routines.make(owner, clientId, input);
      const again = await s.routines.make(owner, clientId, input);
      expect([first.before, again.before]).toStrictEqual([false, true]);
      const { id } = first.routine;
      expect(again.routine).toMatchObject({ id, model: HAIKU });
      for (const change of [
        { enabled: false },
        { enabled: true, name: "New" },
      ]) {
        await expect(
          s.routines.save(owner, { ...older, id, ...change })
        ).resolves.toMatchObject({ ...change, model: HAIKU });
      }
      await expect(s.routines.list(owner)).resolves.toHaveLength(1);
    }, 60_000);

    it("stops, calling no one, when its agent moves to a provider without that model", async () => {
      const s = await server();
      await s.connectKeys();
      const { id: agentId } = await s.agent();
      const routine = await s.save(agentId, { model: HAIKU });
      await s.agents.update(owner, agentId, {
        ai: { model: GEMINI, provider: "gemini" },
      });
      const { ranWith, reply } = await s.run(routine);
      expect(reply).toMatchObject({
        reason: "model-unavailable",
        status: "failed",
      });
      expect(ranWith).toStrictEqual(NONE);
      expect(s.sent).toStrictEqual([]);
      const { messages } = await openingFor(s.pool, { id: owner });
      expect(messages.find((m) => m.id === reply?.answerId)?.text).toBe(
        L("core.agentNotes.routineModelUnavailable")
      );
      // The rest of it is saved all the same. For another agent, it is checked.
      const { id } = routine;
      await expect(
        s.save(agentId, { id, name: "Later" })
      ).resolves.toMatchObject({ model: HAIKU, name: "Later" });
      const other = await s.agent({ model: GEMINI, provider: "gemini" });
      await expect(refusal(s.save(other.id, { id }))).resolves.toBe(
        L("core.routines.modelUnavailable")
      );
    }, 60_000);

    it("never goes on to the installation's alternatives with a model of its own, and does as before without one", async () => {
      const statuses = [503];
      const s = await server({ statuses });
      await s.connectKeys();
      const { connections } = await s.ai.settings(owner);
      await s.ai.setFallbacks(owner, [
        {
          connection: connections.find((c) => c.provider === "gemini")?.id,
          model: GEMINI,
          provider: "gemini",
        },
      ]);
      const { id: agentId } = await s.agent();
      const routine = await s.save(agentId, { model: HAIKU });
      const alone = await s.run(routine);
      expect(alone.reply).toMatchObject({
        reason: "unavailable",
        status: "failed",
      });
      expect(alone.ranWith).toStrictEqual({ models: [HAIKU] });
      expect(s.sent.map((x) => x.model)).toStrictEqual([HAIKU]);

      statuses.push(503);
      await s.save(agentId, { id: routine.id, model: null });
      const passed = await s.run(routine);
      expect(passed.reply).toMatchObject({ status: "done" });
      expect(passed.ranWith).toStrictEqual({ models: [SONNET, GEMINI] });
    }, 60_000);

    it("says a limit as a limit, and no model takes its place", async () => {
      const s = await server();
      await s.connectKeys();
      const { id: agentId } = await s.agent();
      const routine = await s.save(agentId, { model: HAIKU });
      await s.ai.limits.set(owner, { id: agentId, of: "agent", tokens: 0 });
      const { ranWith, reply } = await s.run(routine);
      expect(reply).toMatchObject({
        reason: "spending-limit",
        status: "failed",
      });
      expect(ranWith).toStrictEqual(NONE);
      expect(s.sent).toStrictEqual([]);
    }, 60_000);

    it.each([
      { before: HAIKU, now: OPUS },
      { before: null, now: HAIKU },
      { before: HAIKU, now: null },
    ])(
      "ends a run with the model it began with: $before, then $now",
      async ({ before, now }) => {
        const s = await server();
        await s.connectKeys();
        const { id: agentId } = await s.agent();
        const routine = await s.save(agentId, { model: before });
        s.answering.with = async () => {
          if (s.sent.length !== 1) {
            return words("Done");
          }
          await s.save(agentId, { id: routine.id, model: now });
          return lookup;
        };
        const { ranWith, reply } = await s.run(routine);
        const began = before ?? SONNET;
        expect(reply).toMatchObject({ status: "done" });
        expect(s.sent.map((x) => x.model)).toStrictEqual([began, began]);
        expect(ranWith).toStrictEqual({ models: [began] });
        await s.run(routine);
        expect(s.sent.at(-1)?.model).toBe(now ?? SONNET);
      },
      60_000
    );

    it("asks the agent's own subscription for the model chosen, and no other once it is taken away mid-call", async () => {
      const s = await server();
      await s.connectKeys();
      const connected = async (name: string): Promise<string> => {
        const { id } = await s.ai.accounts.connect(owner, {
          name,
          provider: "anthropic",
        });
        await s.programs.signedIn;
        await s.ai.accounts.setAudience(owner, { audience: "everyone", id });
        return id;
      };
      const account = await connected("Claude Pomar");
      await connected("Claude Reserve");
      const { id: agentId } = await s.agent({
        account,
        model: SONNET,
        provider: "anthropic",
      });
      const routine = await s.save(agentId, { model: HAIKU });
      const first = await s.run(routine);
      expect(first.ranWith).toStrictEqual({ models: [HAIKU] });
      const call = { account, model: HAIKU };
      expect(s.programs.asked).toStrictEqual([call]);

      s.programs.during = async () => {
        await sql.query(
          "UPDATE ai_accounts SET status = 'signed-out' WHERE id = $1",
          [account]
        );
      };
      const second = await s.run(routine);
      expect(second.reply).toMatchObject({
        reason: "signed-out",
        status: "failed",
      });
      // A call that began counts as one, as in the reports.
      expect(second.ranWith).toStrictEqual({ models: [HAIKU] });
      s.programs.during = undefined;
      const third = await s.run(routine);
      expect(third.reply).toMatchObject({ reason: "signed-out" });
      expect(third.ranWith).toStrictEqual(NONE);
      // Two calls in all, both of that account for that model.
      expect(s.programs.asked).toStrictEqual([call, call]);
      expect(s.sent).toStrictEqual([]);
      await expect(
        refusal(s.save(agentId, { id: routine.id, model: OPUS }))
      ).resolves.toBe(L("core.ai.accountSignedOut"));
    }, 60_000);

    it.each([
      { how: "stops the run", status: "cancelled" },
      { how: "turns the routine off", status: "refused" },
      { how: "deletes the routine", status: "refused" },
    ])(
      "says it to an open page too when its person $how in the middle of a call",
      async ({ how, status }) => {
        const s = await server();
        await s.connectKeys();
        const { id: agentId } = await s.agent();
        const routine = await s.save(agentId, { model: HAIKU });
        s.answering.with = async () => {
          await endsRun(s, how, routine);
          return words("Late");
        };
        const { ranWith, reply } = await s.run(routine);
        expect(reply).toMatchObject({ status });
        expect(ranWith).toStrictEqual(UNKNOWN);
      },
      60_000
    );

    it.each([
      { how: "stops the run", status: "cancelled" },
      { how: "turns the routine off", status: "refused" },
      { how: "deletes the routine", status: "refused" },
      { how: "pauses every agent", status: "cancelled" },
    ])(
      "says it to an open page too when its person $how while it waits for its turn",
      async ({ how, status }) => {
        const s = await server({ running: 0 });
        await s.connectKeys();
        const { id: agentId } = await s.agent();
        const routine = await s.save(agentId, { model: HAIKU });
        await s.chat.runRoutine({ id: owner }, routine.id);
        await s.chat.idle();
        // The page is open with the run in it, and waits for its end.
        const waiting = await s.opened(routine);
        expect(waiting).toBeDefined();
        expect(waiting).not.toHaveProperty("ranWith");
        expect(s.told(waiting)).toStrictEqual([]);

        await endsRun(s, how, routine);
        await s.replies.idle();
        await s.chat.idle();
        const [reply] = await s.replies.replies(owner, routine.conversationId);
        expect(reply).toMatchObject({ status });
        // Once, and as a page opened now has it: it called no model.
        const ended = await s.opened(routine);
        expect(ended?.ranWith).toStrictEqual(NONE);
        expect(s.told(waiting)).toStrictEqual([ended]);
        expect(s.sent).toStrictEqual([]);
      },
      60_000
    );

    it("says that it doesn't know for a run nothing was kept of, and never the model set now", async () => {
      const s = await server();
      await s.connectKeys();
      const { id: agentId } = await s.agent();
      const routine = await s.save(agentId, { model: HAIKU });
      const { request } = await s.run(routine);
      const ranWith = async (): Promise<unknown> => {
        const now = await s.opened(routine);
        return now?.ranWith;
      };
      await sql.query("DELETE FROM reply_receipts");
      // The answer still says it.
      await expect(ranWith()).resolves.toStrictEqual({ models: [HAIKU] });
      await sql.query("UPDATE messages SET answer_model = NULL");
      await expect(ranWith()).resolves.toStrictEqual(UNKNOWN);
      for (const { ended, says } of [
        { ended: "status = 'failed', reason = 'timeout'", says: UNKNOWN },
        { ended: "status = 'failed', reason = 'account-private'", says: NONE },
        {
          ended: "status = 'cancelled', reason = NULL, started_at = NULL",
          says: NONE,
        },
        { ended: "status = 'pending', finished_at = NULL", says: undefined },
      ]) {
        await sql.query(
          `UPDATE agent_replies SET ${ended} WHERE request_id = $1`,
          [request?.id]
        );
        await expect(ranWith()).resolves.toStrictEqual(says);
      }
    }, 60_000);

    it("adds the model to the routines there are without touching them, and the version before still writes its own", async () => {
      const { drop, pool } = await scratchDatabase(alpha, sql);
      try {
        const all = loadMigrations();
        await migrate(
          pool,
          all.filter((m) => m.version < MIGRATION)
        );
        await pool.query(`
          INSERT INTO people (id, name, role, created_at) VALUES ('ana', 'Ana', 'owner', 1);
          INSERT INTO conversations (id, kind, name, created_at) VALUES ('c', 'channel', 'general', 1)`);
        const insert = async (id: string): Promise<void> => {
          await pool.query(
            `INSERT INTO routines (id, name, agent_id, conversation_id, owner, prompt, days, time, schedule, enabled, next_at, created_at)
             VALUES ($1, 'Morning', 'a', 'c', 'ana', 'Say it', '[1]', '09:00', '{"days":[1],"time":"09:00"}', true, 5, 1)`,
            [id]
          );
        };
        const routines = async (): Promise<Record<string, unknown>[]> => {
          const { rows } = await pool.query<Record<string, unknown>>(
            "SELECT * FROM routines ORDER BY created_at, id"
          );
          return rows;
        };
        await insert("before");
        const [before] = await routines();
        await migrate(pool, all);
        await expect(routines()).resolves.toStrictEqual([
          { ...before, ai_model: null },
        ]);
        // What a routine has stays when that version saves it.
        await pool.query(
          `UPDATE routines SET ai_model = '${HAIKU}' WHERE id = 'before'`
        );
        await pool.query(
          `UPDATE routines SET name = 'Dawn', agent_id = 'a', conversation_id = 'c', prompt = 'Say it', days = '[1]', time = '09:00', schedule = '{"days":[1],"time":"09:00"}', enabled = true, next_at = 5 WHERE id = 'before'`
        );
        await insert("rolled-back");
        await expect(routines()).resolves.toMatchObject([
          { ai_model: HAIKU, id: "before", name: "Dawn" },
          { ai_model: null, id: "rolled-back" },
        ]);
        await expect(
          pool.query("UPDATE routines SET ai_model = 'a b'")
        ).rejects.toThrow(/routines_ai_model_check/u);
      } finally {
        await drop();
      }
    }, 60_000);
  }
);
