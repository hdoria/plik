// The month's limit on AI use (src/core/postgres/ai-limit.ts,
// docs/postgres-reports.md#monthly-limit): what a call takes and gives back,
// what stops at the limit, who may set it and what the pages read of it. That
// every way of asking meets it is in postgres-ai-audience. The AI services are
// the test's own: nothing reaches the network. Real PostgreSQL in Docker: only
// with POSTGRES_PROOF=1.

/* oxlint-disable no-await-in-loop -- one installation is shared: its steps go in order */
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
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
  test,
  vi,
} from "vitest";

import { planService } from "../src/core/ai/plan-service";
import { replayedTools } from "../src/core/ai/service";
import type {
  AgentService,
  ReplyOutcome,
  ReplyRequest,
  Transport,
} from "../src/core/ai/service";
import {
  lockAdministration,
  PostgresAdministration,
} from "../src/core/postgres/administration";
import { PostgresAiConnections } from "../src/core/postgres/ai-connections";
import { aiKeys } from "../src/core/postgres/ai-keys";
import {
  limited,
  monthOf,
  nothingGoing,
  roomFor,
} from "../src/core/postgres/ai-limit";
import { limitsNear } from "../src/core/postgres/ai-limit-warnings";
import { measured } from "../src/core/postgres/ai-usage";
import type { AiUse } from "../src/core/postgres/ai-usage";
import { drizzleOn } from "../src/core/postgres/drizzle";
import { loadMigrations, migrate } from "../src/core/postgres/migrations";
import { PostgresRoutines } from "../src/core/postgres/routines";
import { transaction } from "../src/core/postgres/transaction";
import { serveAi } from "../src/server/postgres-ai";
import { serveChannels } from "../src/server/postgres-channels";
import { PostgresChatPages } from "../src/server/postgres-chat";
import { serveMessageEdits } from "../src/server/postgres-message-edits";
import { serveTeamHistory } from "../src/server/postgres-team-history";
import { AGENT_LIMITS } from "../src/shared/agents";
import type { AgentReplyView } from "../src/shared/agents";
import {
  isAiLimit,
  LEAST_ROOM,
  LIMITS_OF,
  MAX_AI_LIMIT,
} from "../src/shared/ai-limit";
import type {
  LimitOf,
  LimitWarning,
  MonthlyLimit,
} from "../src/shared/ai-limit";
import { AI_CATALOG } from "../src/shared/ai-providers";
import type { AiChoice } from "../src/shared/ai-providers";
import { L } from "../src/shared/lang";
import type {
  ActivityEntry,
  Agent,
  Inbox,
  InboxLimit,
  Person,
  UsageReport,
} from "../src/shared/types";
import { noPrograms } from "./helpers/fake-claude";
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
  scratchDatabase,
  startInstallation,
} from "./helpers/postgres-proof";
import type { ProofInstallation } from "./helpers/postgres-proof";
import { WholeAnswers } from "./helpers/whole-answers";

const MIGRATION = 70;
const OWN_MIGRATION = 108;
const KEY = "fixture-ai-key-that-opens-nothing-1234";
const { general } = FIXTURE;
const person = (id: string, name: string, role: Person["role"]): Person => ({
  about: "",
  id,
  name,
  role,
});
const owner = person(FIXTURE.owner, "Ana", "owner");
const admin = person("person-admin", "Caio", "admin");
const bia = person("person-bia", "Bia", "member");
const PEOPLE = new Map([owner, admin, bia].map((p) => [p.id, p]));

type Plan = Parameters<typeof planService>[1];

const request: ReplyRequest = {
  input: [{ role: "user", text: "Hello?" }],
  instructions: "Be brief.",
  maxOutputTokens: 100,
  still: async () => await Promise.resolve(true),
};
// The 30 bytes of ["Be brief.",["Hello?"],[],[]] at three a token, the answer's
// 100 and the room above it for thinking.
const ROOM = 10 + 100 + 4096;

const answered = (tokens?: number): ReplyOutcome => ({
  cut: false,
  ok: true,
  text: "Hi",
  ...(tokens === undefined ? {} : { tokens }),
});

const file = (kind: "image" | "pdf", bytes: number) => ({
  data: Buffer.alloc(bytes),
  kind,
  mime: "",
  name: "",
});

const giving = (outcome: ReplyOutcome) =>
  vi.fn<AgentService["reply"]>(async () => await Promise.resolve(outcome));
// A service that holds its answers until told.
const holding = (outcome: ReplyOutcome) => {
  const gate = new EventTarget();
  const reply = vi.fn<AgentService["reply"]>(async () => {
    await once(gate, "go");
    return outcome;
  });
  return {
    go: () => {
      gate.dispatchEvent(new Event("go"));
    },
    reply,
  };
};
const limitOf = async (page: Page): Promise<MonthlyLimit | undefined> => {
  const { limit } = await page.call<UsageReport>("usage");
  return limit;
};
const limitsOf = async (page: Page): Promise<InboxLimit[] | undefined> => {
  const { limits } = await page.call<Inbox>("inbox");
  return limits;
};
const news = (page: Page): number =>
  page.events().filter((e) => e.type === "inbox").length;

// The month as a sum, without a database: each statement adds or takes away
// what it was given. `taking` runs while a call waits for its room.
const sumOf = (taking = (): void => {}) => {
  const month = { held: 0, tokens: 0 };
  const query = async (
    sql: string,
    [, tokens = 0, held = 0]: [string?, number?, number?] = []
  ) => {
    await Promise.resolve();
    if (sql.startsWith("INSERT")) {
      taking();
      month.tokens += tokens;
      month.held += tokens;
    } else if (sql.startsWith("UPDATE")) {
      month.tokens -= tokens;
      month.held -= held;
    }
    return { rowCount: 1, rows: [] };
  };
  const pool = {
    connect: async () => await Promise.resolve({ query, release: () => {} }),
  };
  // oxlint-disable-next-line no-unsafe-type-assertion -- all that `limited` asks of it
  return { month, pool: pool as unknown as Pool };
};

// How many calls whoever counts them hears of.
const told = async (outcome: ReplyOutcome, account?: string) => {
  const spent = vi.fn<(use: AiUse) => Promise<void>>();
  await measured(
    { account, model: "small", reply: giving(outcome) },
    { personId: "p", purpose: "wiki" },
    spent
  ).reply(request, AbortSignal.timeout(20_000));
  return spent.mock.calls.length;
};

describe("a call whose room took a while", () => {
  it("isn't sent once what allowed it is over, and gives its room back", async () => {
    let stands = true;
    const still = vi.fn<() => Promise<boolean>>(
      async () => await Promise.resolve(stands)
    );
    const { month, pool } = sumOf(() => {
      stands = false;
    });
    const reply = giving(answered(7));
    const service = limited({ model: "small", reply }, pool);
    const ask = async (more: Partial<ReplyRequest>) =>
      await service.reply({ ...request, ...more }, AbortSignal.timeout(20_000));
    const unsent = { ok: false, reason: "unavailable", unsent: true };
    await expect(ask({ still })).resolves.toStrictEqual(unsent);
    expect(still).toHaveBeenCalledOnce();
    // Nor is one that can't say whether it stands.
    await expect(ask({ still: undefined })).resolves.toStrictEqual(unsent);
    expect(reply).not.toHaveBeenCalled();
    expect(month).toStrictEqual({ held: 0, tokens: 0 });
  });

  it("isn't sent once another service would answer, and gives its room back", async () => {
    let same = true;
    const { month, pool } = sumOf(() => {
      same = false;
    });
    const reply = giving(answered(7));
    const chosen = async () => await Promise.resolve(same);
    await expect(
      limited({ model: "small", reply }, pool, undefined, chosen).reply(
        request,
        AbortSignal.timeout(20_000)
      )
    ).resolves.toStrictEqual({
      ok: false,
      reason: "unavailable",
      unsent: true,
    });
    expect(reply).not.toHaveBeenCalled();
    expect(month).toStrictEqual({ held: 0, tokens: 0 });
  });

  it("is told of as a call only when there was one, or a subscription had no room", async () => {
    const no = { ok: false, unsent: true } as const;
    await expect(
      Promise.all([
        told({ ...no, reason: "unavailable" }),
        told({ ...no, reason: "timeout" }),
        told({ ...no, reason: "spending-limit" }),
        told({ ...no, reason: "spending-limit" }, "a"),
        told({ ...no, reason: "network" }),
        told({ ok: false, reason: "timeout" }),
        told({ ...no, reason: "unavailable" }, "a"),
      ])
    ).resolves.toStrictEqual([0, 0, 0, 0, 1, 1, 1]);
  });

  it("isn't sent once it was stopped, and gives its room back", async () => {
    // By a key and by a subscription.
    for (const more of [{}, { account: "a" }]) {
      const stop = new AbortController();
      const { month, pool } = sumOf(() => {
        stop.abort();
      });
      const reply = giving(answered(7));
      await expect(
        limited({ ...more, model: "small", reply }, pool).reply(
          request,
          stop.signal
        )
      ).resolves.toStrictEqual({ ok: false, reason: "timeout", unsent: true });
      expect(reply).not.toHaveBeenCalled();
      expect(month).toStrictEqual({ held: 0, tokens: 0 });
    }
  });

  it("leaves a subscription to ask by itself, right before it sends", async () => {
    const still = vi.fn<() => Promise<boolean>>(
      async () => await Promise.resolve(false)
    );
    const reply = giving(answered(7));
    const { month, pool } = sumOf();
    await limited({ account: "a", model: "small", reply }, pool).reply(
      { ...request, still },
      AbortSignal.timeout(20_000)
    );
    expect(still).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledOnce();
    expect(month).toStrictEqual({ held: 0, tokens: 7 });
  });
});

describe("the room a call takes", () => {
  it("is all it may use: its words, its files and the longest answer", () => {
    expect(roomFor(request)).toBe(ROOM);
    // As many letters, two of them with accents: two more bytes, one more token.
    expect(roomFor({ ...request, instructions: "Bê brãf.." })).toBe(ROOM + 1);
    expect(roomFor({ ...request, effort: "high" })).toBe(ROOM - 4096 + 24_576);
    const withFiles = (...files: ReturnType<typeof file>[]): number =>
      roomFor({ ...request, input: [{ files, role: "user", text: "Hello?" }] });
    expect(withFiles(file("image", 1), file("image", 5_000_000))).toBe(
      ROOM + 10_000
    );
    expect(withFiles(file("pdf", 1))).toBe(ROOM + 5000);
    expect(withFiles(file("pdf", 100_001))).toBe(ROOM + 5001);
  });

  it("counts what a later round replays and the tools it offers", () => {
    const reads = [
      { items: [], results: [{ callId: "c", output: "x".repeat(300) }] },
    ];
    const tools = replayedTools(["wiki_read", "wiki_write"]);
    // Each stands where a [] of two bytes was.
    const more = (list: unknown[]): number =>
      Math.ceil((30 - 2 + JSON.stringify(list).length) / 3) + ROOM - 10;
    expect(roomFor({ ...request, reads })).toBe(more(reads));
    expect(roomFor({ ...request, tools })).toBe(more(tools));
    expect(more(tools)).toBeGreaterThan(ROOM + 50);
    // A program that may ask the model again to use a tool takes it each time.
    expect(roomFor({ ...request, tools }, 3)).toBe(3 * more(tools));
    expect(roomFor(request, 3)).toBe(ROOM);
  });

  it("is never less than what the page says is too little for a call", () => {
    expect(
      roomFor({ ...request, maxOutputTokens: AGENT_LIMITS.outputTokens })
    ).toBe(LEAST_ROOM + 10);
  });

  it("is for as many times as each subscription may ask its model", () => {
    const asks = (["anthropic", "openai", "xai"] as const).map(
      (provider) =>
        planService(
          { account: "a", model: AI_CATALOG[provider].models[0].id, provider },
          {
            answer: vi.fn<Plan["answer"]>(),
            answered: vi.fn<Plan["answered"]>(),
          }
        )?.asks
    );
    expect(asks).toStrictEqual([undefined, undefined, 3]);
  });
});

test("a limit is a whole number of tokens, zero included, up to a trillion", () => {
  const right = [0, 1, MAX_AI_LIMIT];
  const wrong = [-1, 1.5, MAX_AI_LIMIT + 1, Number.NaN, "5", null, undefined];
  expect([...right, ...wrong].filter(isAiLimit)).toStrictEqual(right);
});

type Output = Record<string, unknown>;

const words = (text: string): Output => ({
  content: [{ text, type: "output_text" }],
  type: "message",
});

async function refused(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "ok";
}

describe.skipIf(process.env.POSTGRES_PROOF !== "1")(
  "the month's limit on PostgreSQL",
  () => {
    let alpha: ProofInstallation;
    let root = "";
    let pool: Pool;
    let sql: Pool;
    let serial = 0;
    const ends: (() => Promise<void>)[] = [];

    const held = async (): Promise<number> => {
      const { rows } = await sql.query<{ held: number }>(
        "SELECT coalesce(sum(held), 0)::int AS held FROM ai_months"
      );
      return rows[0]?.held ?? 0;
    };
    const used = async (month = monthOf(Date.now())): Promise<number> => {
      const { rows } = await sql.query<{ tokens: string }>(
        "SELECT tokens FROM ai_months WHERE month = $1",
        [month]
      );
      return Number(rows[0]?.tokens ?? 0);
    };
    const limitTo = async (tokens: number): Promise<void> => {
      await sql.query(
        "INSERT INTO ai_limit (tokens) VALUES ($1) ON CONFLICT (singleton) DO UPDATE SET tokens = excluded.tokens",
        [tokens]
      );
    };
    // What one agent and one person used this month, and how much of it is held.
    const WHO = { agent: "agent-counted", person: bia.id };
    const ownUse = async (of: LimitOf, id = WHO[of]) => {
      const { rows } = await sql.query<{ held: number; used: number }>(
        `SELECT tokens::int AS used, held::int AS held FROM ai_${of}_months WHERE ${of}_id = $1 AND month = $2`,
        [id, monthOf(Date.now())]
      );
      return rows[0] ?? { held: 0, used: 0 };
    };
    const ownLimit = async (
      of: LimitOf,
      tokens: number,
      id = WHO[of]
    ): Promise<void> => {
      await sql.query(
        `INSERT INTO ai_${of}_limits (${of}_id, tokens) VALUES ($1, $2) ON CONFLICT (${of}_id) DO UPDATE SET tokens = excluded.tokens`,
        [id, tokens]
      );
    };
    // The same in all three: the installation's, the agent's and the person's.
    const everywhere = async () => [
      { held: await held(), used: await used() },
      await ownUse("agent"),
      await ownUse("person"),
    ];
    const LIMITS = ["installation", ...LIMITS_OF] as const;
    const setLimit = async (
      of: (typeof LIMITS)[number],
      tokens: number
    ): Promise<void> => {
      await (of === "installation" ? limitTo(tokens) : ownLimit(of, tokens));
    };
    const failed = vi.fn<(error: unknown) => void>();
    const near = vi.fn<(warnings: LimitWarning[]) => void>();
    const callingFor = async (
      counts: Partial<typeof WHO>,
      reply: AgentService["reply"],
      more: Partial<ReplyRequest> = {}
    ): Promise<ReplyOutcome> =>
      await limited(
        { model: "small", reply },
        pool,
        failed,
        undefined,
        counts,
        near
      ).reply({ ...request, ...more }, AbortSignal.timeout(20_000));
    // One call of a service that answers `reply`.
    const calling = async (
      reply: AgentService["reply"],
      signal = AbortSignal.timeout(20_000)
    ): Promise<ReplyOutcome> =>
      await limited({ model: "small", reply }, pool, failed).reply(
        request,
        signal
      );

    beforeAll(async () => {
      process.env.TUCANO_LOCALE = "en";
      root = path.join(mkdtempSync(path.join(tmpdir(), "pg-limit-")), "proof");
      mkdirSync(root);
      await prepareProof(root);
      const [first] = loadProof(root);
      if (first === undefined) {
        throw new Error("An installation is needed");
      }
      alpha = first;
      pool = await startInstallation(alpha);
      sql = new Pool(connection(alpha, "admin"));
      sql.on("error", () => {});
    }, 300_000);

    beforeEach(async () => {
      failed.mockReset();
      near.mockReset();
      await sql.query(
        "DELETE FROM ai_limit; DELETE FROM ai_months; DELETE FROM ai_agent_limits; DELETE FROM ai_agent_months; DELETE FROM ai_person_limits; DELETE FROM ai_person_months; DELETE FROM ai_usage; DELETE FROM activity WHERE kind IN ('ai.limit', 'ai.agent_limit', 'person.ai_limit')"
      );
      for (const id of [WHO.agent, "agent-other"]) {
        await sql.query(
          "INSERT INTO agents (id, name, handle, created_at, updated_at) VALUES ($1, $1, $1, 1, 1) ON CONFLICT (id) DO NOTHING",
          [id]
        );
      }
      for (const { id, name, role } of [admin, bia]) {
        await sql.query(
          "INSERT INTO people (id, name, role, created_at) VALUES ($1, $2, $3, 1) ON CONFLICT (id) DO UPDATE SET role = excluded.role, removed_at = NULL, purged_at = NULL",
          [id, name, role]
        );
      }
    });

    afterEach(async () => {
      vi.useRealTimers();
      for (const end of ends.splice(0)) {
        await end();
      }
    }, 60_000);

    afterAll(async () => {
      await sql?.end();
      await pool?.end();
      if (existsSync(path.join(root, "proof.json"))) {
        await cleanProof(root);
      }
      if (root !== "") {
        discardRevocations(defaultRevocations(root));
      }
    }, 120_000);

    // What stays counted, and how much of it no count vouches for.
    it.each<[string, ReplyOutcome, number, number?]>([
      ["answered with a count", answered(7), 7],
      ["answered for nothing", answered(0), 0],
      ["used more than its room", answered(ROOM + 9), ROOM + 9],
      ["answered without a count", answered(), ROOM, ROOM],
      ["failed with a count", { ok: false, reason: "refusal", tokens: 3 }, 3],
      ["ran out of time", { ok: false, reason: "timeout" }, ROOM, ROOM],
      // The count of what went in, before the answer was over.
      ["was cut", { ok: false, reason: "timeout", tokens: 3 }, ROOM, ROOM - 3],
      [
        "lost its account halfway",
        { ok: false, reason: "account-private", tokens: 3 },
        ROOM,
        ROOM - 3,
      ],
      [
        "was cut past its room",
        { ok: false, reason: "network", tokens: ROOM + 9 },
        ROOM + 9,
      ],
      ["never left", { ok: false, reason: "timeout", unsent: true }, 0],
      ["never arrived", { ok: false, reason: "network", unsent: true }, 0],
      ["was lost on the way", { ok: false, reason: "network" }, ROOM, ROOM],
      [
        "lost its service halfway",
        { ok: false, reason: "unavailable" },
        ROOM,
        ROOM,
      ],
      [
        "met a failing service",
        { ok: false, reason: "unavailable", unbilled: true },
        0,
      ],
      ["met a busy service", { ok: false, reason: "rate-limited" }, 0],
      ["was turned away", { ok: false, reason: "rejected" }, 0],
      ["met a full plan", { ok: false, reason: "plan-limit" }, 0],
      ["met a signed-out account", { ok: false, reason: "signed-out" }, 0],
      ["met a managed account", { ok: false, reason: "account-managed" }, 0],
      ["met no program", { ok: false, reason: "program-missing" }, 0],
    ])("counts a call that %s", async (_name, outcome, counted, unsure = 0) => {
      await expect(calling(giving(outcome))).resolves.toBe(outcome);
      await expect(used()).resolves.toBe(counted);
      await expect(held()).resolves.toBe(unsure);
      expect(failed).not.toHaveBeenCalled();
    });

    it("sends nothing, and counts nothing, for a call already over", async () => {
      const reply = giving(answered(7));
      await expect(calling(reply, AbortSignal.abort())).resolves.toStrictEqual({
        ok: false,
        reason: "timeout",
        unsent: true,
      });
      expect(reply).not.toHaveBeenCalled();
      await expect(used()).resolves.toBe(0);
    });

    it("sends what fits exactly, and nothing for one token less", async () => {
      const reply = giving(answered());
      const over = { ok: false, reason: "spending-limit", unsent: true };
      await limitTo(ROOM - 1);
      await expect(calling(reply)).resolves.toStrictEqual(over);
      expect(reply).not.toHaveBeenCalled();
      await expect(used()).resolves.toBe(0);

      await limitTo(ROOM);
      await expect(calling(reply)).resolves.toMatchObject({ ok: true });
      await expect(calling(reply)).resolves.toStrictEqual(over);
      await limitTo(2 * ROOM - 1);
      await expect(calling(reply)).resolves.toStrictEqual(over);
      await limitTo(2 * ROOM);
      await expect(calling(reply)).resolves.toMatchObject({ ok: true });
      // Lowered below what was used, then taken away.
      await limitTo(5);
      await expect(calling(reply)).resolves.toStrictEqual(over);
      await limitTo(0);
      await expect(calling(reply)).resolves.toStrictEqual(over);
      await sql.query("DELETE FROM ai_limit");
      await expect(calling(reply)).resolves.toMatchObject({ ok: true });
      expect(reply).toHaveBeenCalledTimes(3);
      await expect(used()).resolves.toBe(3 * ROOM);
    });

    it("keeps room for as many times as the service may ask its model", async () => {
      const reply = giving(answered());
      const withTool = { ...request, tools: replayedTools(["wiki_read"]) };
      const service = { asks: 3, model: "small", reply };
      const ask = async () =>
        await limited(service, pool, failed).reply(
          withTool,
          AbortSignal.timeout(20_000)
        );
      const room = 3 * roomFor(withTool);
      await limitTo(room - 1);
      await expect(ask()).resolves.toMatchObject({ reason: "spending-limit" });
      expect(reply).not.toHaveBeenCalled();
      await limitTo(room);
      await expect(ask()).resolves.toMatchObject({ ok: true });
      await expect(used()).resolves.toBe(room);
    });

    it("never lets calls that arrive together pass the limit", async () => {
      await limitTo(3 * ROOM + ROOM - 1);
      const { go, reply } = holding(answered(1));
      const outcomes: ReplyOutcome[] = [];
      const calls = Array.from({ length: 10 }, async () => {
        outcomes.push(await calling(reply));
      });
      await waitFor("the seven refusals", () => outcomes.length === 7);
      expect(outcomes.some((o) => o.ok)).toBeFalsy();
      expect(reply).toHaveBeenCalledTimes(3);
      await expect(used()).resolves.toBe(3 * ROOM);
      go();
      await Promise.all(calls);
      expect(outcomes.filter((o) => o.ok)).toHaveLength(3);
      // What they didn't use is free again.
      await expect(used()).resolves.toBe(3);
      await expect(calling(giving(answered(1)))).resolves.toMatchObject({
        ok: true,
      });
    });

    it("counts a call in the month it left, and starts each month from nothing", async () => {
      vi.useFakeTimers({
        now: new Date(2026, 11, 31, 23, 59, 59),
        toFake: ["Date"],
      });
      await limitTo(ROOM);
      const { go, reply } = holding(answered(9));
      const late = calling(reply);
      await waitFor("the call", () => reply.mock.calls.length === 1);
      await expect(calling(reply)).resolves.toMatchObject({
        reason: "spending-limit",
      });
      vi.setSystemTime(new Date(2027, 0, 1));
      await expect(calling(giving(answered(4)))).resolves.toMatchObject({
        ok: true,
      });
      go();
      await late;
      await expect(used("2026-12")).resolves.toBe(9);
      await expect(used("2027-01")).resolves.toBe(4);
    });

    it("sends nothing it can't count, and keeps the room of what it can't settle", async () => {
      const { go, reply } = holding(answered(1));
      const out = calling(reply);
      await waitFor("the call", () => reply.mock.calls.length === 1);
      await sql.query("ALTER TABLE ai_months RENAME TO ai_months_away");
      try {
        const unsent = giving(answered(1));
        await expect(calling(unsent)).resolves.toStrictEqual({
          ok: false,
          reason: "unavailable",
          unsent: true,
        });
        expect(unsent).not.toHaveBeenCalled();
        expect(failed).toHaveBeenCalledOnce();
        go();
        await expect(out).resolves.toMatchObject({ ok: true, text: "Hi" });
        expect(failed).toHaveBeenCalledTimes(2);
      } finally {
        await sql.query("ALTER TABLE ai_months_away RENAME TO ai_months");
      }
      await expect(used()).resolves.toBe(ROOM);
    });

    it.each<[string, ReplyOutcome, number, number]>([
      ["answered with a count", answered(7), 7, 0],
      ["used more than its room", answered(ROOM + 9), ROOM + 9, 0],
      ["answered without a count", answered(), ROOM, ROOM],
      ["was cut", { ok: false, reason: "timeout", tokens: 3 }, ROOM, ROOM - 3],
      ["never left", { ok: false, reason: "network", unsent: true }, 0, 0],
    ])(
      "counts a call that %s for the agent and the person too",
      async (_name, outcome, counted, unsure) => {
        await expect(callingFor(WHO, giving(outcome))).resolves.toBe(outcome);
        const same = { held: unsure, used: counted };
        await expect(everywhere()).resolves.toStrictEqual([same, same, same]);
        // Without an agent, or without anyone, only the others count.
        await callingFor({ person: WHO.person }, giving(answered(5)));
        await callingFor({}, giving(answered(2)));
        await expect(everywhere()).resolves.toStrictEqual([
          { held: unsure, used: counted + 7 },
          same,
          { held: unsure, used: counted + 5 },
        ]);
        expect(failed).not.toHaveBeenCalled();
      }
    );

    it.each(LIMITS)(
      "takes room in all three months or in none, when the limit without it is of the %s",
      async (of) => {
        const reply = giving(answered());
        const over = {
          ok: false,
          reason: "spending-limit",
          unsent: true,
          ...(of === "installation" ? {} : { limitOf: of }),
        };
        const none = { held: 0, used: 0 };
        for (const tokens of [ROOM - 1, 0]) {
          await setLimit(of, tokens);
          await expect(callingFor(WHO, reply)).resolves.toStrictEqual(over);
        }
        expect(reply).not.toHaveBeenCalled();
        await expect(everywhere()).resolves.toStrictEqual([none, none, none]);

        await setLimit(of, ROOM);
        await expect(callingFor(WHO, reply)).resolves.toMatchObject({
          ok: true,
        });
        await expect(callingFor(WHO, reply)).resolves.toStrictEqual(over);
        expect(reply).toHaveBeenCalledOnce();
        const one = { held: ROOM, used: ROOM };
        await expect(everywhere()).resolves.toStrictEqual([one, one, one]);
      }
    );

    it("holds nobody to the limit of another agent or another person", async () => {
      await ownLimit("agent", 0);
      await ownLimit("person", 0);
      await expect(
        callingFor(
          { agent: "agent-other", person: admin.id },
          giving(answered(7))
        )
      ).resolves.toMatchObject({ ok: true });
      await expect(ownUse("person", admin.id)).resolves.toStrictEqual({
        held: 0,
        used: 7,
      });
    });

    // Both wait at the same row, so neither can have read the month before the
    // other took its room.
    it.each(LIMITS)(
      "sends one of two calls at once when the limit of the %s has room for one",
      async (of) => {
        await setLimit(of, ROOM + ROOM - 1);
        const { go, reply } = holding(answered(1));
        const lock = await sql.connect();
        const outcomes: ReplyOutcome[] = [];
        const both: Promise<void>[] = [];
        try {
          await lock.query("BEGIN; LOCK TABLE ai_person_months");
          both.push(
            ...[1, 2].map(async () => {
              outcomes.push(await callingFor(WHO, reply));
            })
          );
          await waitFor("the two of them", async () => {
            const { rows } = await sql.query(
              "SELECT 1 FROM pg_locks WHERE relation = 'ai_person_months'::regclass AND NOT granted"
            );
            return rows.length === 2;
          });
          await lock.query("COMMIT");
        } finally {
          lock.release(true);
        }
        await waitFor("the refusal", () => outcomes.length === 1);
        expect(outcomes).toMatchObject([{ reason: "spending-limit" }]);
        expect(reply).toHaveBeenCalledOnce();
        const one = { held: ROOM, used: ROOM };
        await expect(everywhere()).resolves.toStrictEqual([one, one, one]);
        go();
        await Promise.all(both);
        const after = { held: 0, used: 1 };
        await expect(everywhere()).resolves.toStrictEqual([
          after,
          after,
          after,
        ]);
      },
      // Past the wait above, which says what never came.
      30_000
    );

    it("never has calls of several people to several agents wait for each other", async () => {
      const people = [owner.id, admin.id, bia.id];
      const agents = [WHO.agent, "agent-other"];
      const pairs = people.flatMap((who) =>
        agents.map((agent) => ({ agent, person: who }))
      );
      const outcomes = await Promise.all(
        [...pairs, ...pairs.toReversed(), ...pairs].map(
          async (counts) => await callingFor(counts, giving(answered(1)))
        )
      );
      expect(outcomes.every((o) => o.ok)).toBeTruthy();
      expect(failed).not.toHaveBeenCalled();
      await expect(used()).resolves.toBe(18);
      await expect(ownUse("agent")).resolves.toStrictEqual({
        held: 0,
        used: 9,
      });
      await expect(ownUse("person")).resolves.toStrictEqual({
        held: 0,
        used: 6,
      });
    });

    it("leaves nothing of a person purged while their call was out, and settles the installation's month", async () => {
      await ownLimit("person", ROOM);
      const { go, reply } = holding(answered(9));
      const out = callingFor(WHO, reply);
      await waitFor("the call", () => reply.mock.calls.length === 1);
      await sql.query("UPDATE people SET removed_at = 1 WHERE id = $1", [
        bia.id,
      ]);
      // They were an administrator once, and dismissed what everyone was told.
      for (const months of ["ai_agent_months", "ai_months"]) {
        await sql.query(`UPDATE ${months} SET seen_by = $1`, [
          [owner.id, bia.id],
        ]);
      }
      await new PostgresAdministration(pool).purgePerson(owner.id, bia.id);
      go();
      await expect(out).resolves.toMatchObject({ ok: true });
      // Nor does one of theirs still on its way write it again.
      const late = giving(answered(3));
      await expect(callingFor(WHO, late)).resolves.toStrictEqual({
        ok: false,
        reason: "unavailable",
        unsent: true,
      });
      expect(late).not.toHaveBeenCalled();
      const left = await sql.query(
        "SELECT person_id FROM ai_person_months WHERE person_id = $1 UNION ALL SELECT person_id FROM ai_person_limits WHERE person_id = $1",
        [bia.id]
      );
      expect(left.rows).toStrictEqual([]);
      const seen = await sql.query(
        "SELECT seen_by FROM ai_agent_months UNION ALL SELECT seen_by FROM ai_months"
      );
      expect(seen.rows).toStrictEqual([
        { seen_by: [owner.id] },
        { seen_by: [owner.id] },
      ]);
      const same = { held: 0, used: 9 };
      await expect(everywhere()).resolves.toStrictEqual([
        same,
        same,
        { held: 0, used: 0 },
      ]);
    });

    // Whose limit it is, as a warning says it.
    const warningOf = (
      of: (typeof LIMITS)[number],
      limit: number
    ): LimitWarning => ({
      limit,
      of,
      ...(of === "installation" ? {} : { id: WHO[of] }),
    });
    const toldOf = (): LimitWarning[] =>
      near.mock.calls.flatMap(([warnings]) => warnings);
    const nearNow = async (now = Date.now()): Promise<InboxLimit[]> =>
      await transaction(pool, async (c) => await limitsNear(c, owner.id, now));
    const names = async (): Promise<string[]> => {
      const all = await nearNow();
      return all.map((l) => l.name ?? "").toSorted();
    };

    describe("a limit that is near", () => {
      it.each(LIMITS)(
        "is told of once, at four fifths of the one of the %s",
        async (of) => {
          await setLimit(of, 100_000);
          await callingFor(WHO, giving(answered(79_999)));
          expect(near).not.toHaveBeenCalled();
          await expect(nearNow()).resolves.toStrictEqual([]);
          await callingFor(WHO, giving(answered(1)));
          expect(near.mock.calls).toStrictEqual([[[warningOf(of, 100_000)]]]);
          await callingFor(WHO, giving(answered(9000)));
          // Nor is it once nothing fits any more.
          await expect(
            callingFor(WHO, giving(answered(1)), { maxOutputTokens: 20_000 })
          ).resolves.toMatchObject({ reason: "spending-limit" });
          expect(near).toHaveBeenCalledOnce();
          // Nor does the room of one in progress show as used.
          const { go, reply } = holding(answered(0));
          const out = callingFor(WHO, reply);
          await waitFor("the call", () => reply.mock.calls.length === 1);
          await expect(nearNow()).resolves.toMatchObject([
            { limit: 100_000, of, used: 89_000 },
          ]);
          go();
          await out;
          expect(near).toHaveBeenCalledOnce();
          expect(failed).not.toHaveBeenCalled();
        }
      );

      it("is told of with the others the same call left near", async () => {
        for (const of of LIMITS) {
          await setLimit(of, 10_000);
        }
        await callingFor(WHO, giving(answered(8000)));
        expect(near).toHaveBeenCalledOnce();
        expect(toldOf()).toStrictEqual([
          warningOf("person", 10_000),
          warningOf("agent", 10_000),
          warningOf("installation", 10_000),
        ]);
      });

      it.each(LIMITS)(
        "is told of once by two calls that end together, for the %s",
        async (of) => {
          await setLimit(of, 100_000);
          const table = of === "installation" ? "ai_months" : `ai_${of}_months`;
          const { go, reply } = holding(answered(80_000));
          const both = [callingFor(WHO, reply), callingFor(WHO, reply)];
          await waitFor("the calls", () => reply.mock.calls.length === 2);
          const lock = await sql.connect();
          try {
            await lock.query(`BEGIN; LOCK TABLE ${table}`);
            go();
            await waitFor("both at the same row", async () => {
              const { rows } = await sql.query(
                "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'UPDATE ai_%'"
              );
              return rows.length === 2;
            });
            await lock.query("COMMIT");
          } finally {
            lock.release(true);
          }
          await Promise.all(both);
          expect(toldOf()).toStrictEqual([warningOf(of, 100_000)]);
        },
        30_000
      );

      it.each(LIMITS)(
        "isn't told of for the room of a call in progress, for the %s",
        async (of) => {
          await setLimit(of, 100_000);
          const { go, reply } = holding(answered(3));
          const long = callingFor(WHO, reply, { maxOutputTokens: 85_000 });
          await waitFor("the call", () => reply.mock.calls.length === 1);
          await callingFor(WHO, giving(answered(1)));
          // No room beside that one, which will give it back.
          await expect(
            callingFor(WHO, giving(answered(1)), { maxOutputTokens: 9000 })
          ).resolves.toMatchObject({ reason: "spending-limit" });
          go();
          await long;
          expect(near).not.toHaveBeenCalled();
          await expect(nearNow()).resolves.toStrictEqual([]);
        }
      );

      it("counts what may have been billed for a call that was cut, and for those of a server that went down", async () => {
        const cut = giving({ ok: false, reason: "timeout" });
        await limitTo(5 * ROOM);
        for (let i = 0; i < 3; i += 1) {
          await callingFor(WHO, cut);
        }
        expect(near).not.toHaveBeenCalled();
        await callingFor(WHO, cut);
        expect(toldOf()).toStrictEqual([warningOf("installation", 5 * ROOM)]);

        near.mockReset();
        await limitTo(10 * ROOM);
        const { go, reply } = holding(answered(0));
        const lost = [1, 2, 3].map(async () => await callingFor(WHO, reply));
        await waitFor("the calls", () => reply.mock.calls.length === 3);
        await callingFor(WHO, giving(answered(0)));
        expect(near).not.toHaveBeenCalled();
        await nothingGoing(pool);
        await callingFor(WHO, giving(answered(ROOM)));
        expect(toldOf()).toStrictEqual([warningOf("installation", 10 * ROOM)]);
        // One of them that still ended, on a server that hadn't gone yet.
        go();
        await Promise.all(lost);
        expect(failed).not.toHaveBeenCalled();
        await expect(everywhere()).resolves.toStrictEqual(
          LIMITS.map(() => ({ held: 4 * ROOM, used: 5 * ROOM }))
        );
      });

      it.each(LIMITS)(
        "is told of once a call doesn't fit in the one of the %s, and again at four fifths",
        async (of) => {
          const big = { maxOutputTokens: 60_000 };
          const reply = giving(answered(1));
          // Smaller than any call, before anything was used.
          await setLimit(of, 9);
          for (let i = 0; i < 2; i += 1) {
            await expect(callingFor(WHO, reply)).resolves.toMatchObject({
              reason: "spending-limit",
            });
          }
          expect(toldOf()).toStrictEqual([warningOf(of, 9)]);
          await expect(nearNow()).resolves.toMatchObject([
            { limit: 9, short: true, used: 0 },
          ]);

          await setLimit(of, 100_000);
          await callingFor(WHO, giving(answered(50_000)));
          await callingFor(WHO, reply, big);
          await callingFor(WHO, reply, big);
          expect(reply).not.toHaveBeenCalled();
          expect(toldOf().slice(1)).toStrictEqual([warningOf(of, 100_000)]);
          await expect(nearNow()).resolves.toMatchObject([
            { limit: 100_000, short: true, used: 50_000 },
          ]);
          await callingFor(WHO, giving(answered(30_000)));
          expect(toldOf().slice(2)).toStrictEqual([warningOf(of, 100_000)]);
          const [now] = await nearNow();
          expect(now).toMatchObject({ limit: 100_000, used: 80_000 });
          expect(now).not.toHaveProperty("short");
        }
      );

      it.each(LIMITS)(
        "is told of once when a call doesn't fit past four fifths of a new one of the %s",
        async (of) => {
          await callingFor(WHO, giving(answered(85_000)));
          await setLimit(of, 100_000);
          await callingFor(WHO, giving(answered(1)), {
            maxOutputTokens: 50_000,
          });
          expect(toldOf()).toStrictEqual([warningOf(of, 100_000)]);
          const [now] = await nearNow();
          expect(now).not.toHaveProperty("short");
          await callingFor(WHO, giving(answered(1)));
          expect(near).toHaveBeenCalledOnce();
        }
      );

      it.each(LIMITS)(
        "is none when the %s has zero, or no limit",
        async (of) => {
          await callingFor(WHO, giving(answered(90_000)));
          await setLimit(of, 0);
          await expect(
            callingFor(WHO, giving(answered(1)))
          ).resolves.toMatchObject({ reason: "spending-limit" });
          expect(near).not.toHaveBeenCalled();
          await expect(nearNow()).resolves.toStrictEqual([]);
        }
      );

      it("is another one once the limit changes, and none in another month", async () => {
        await ownLimit("agent", 10_000);
        await callingFor(WHO, giving(answered(8000)));
        const nextMonth = new Date();
        nextMonth.setMonth(nextMonth.getMonth() + 1, 1);
        await expect(nearNow(nextMonth.getTime())).resolves.toStrictEqual([]);
        await expect(nearNow()).resolves.toHaveLength(1);

        await ownLimit("agent", 20_000);
        await expect(nearNow()).resolves.toStrictEqual([]);
        await callingFor(WHO, giving(answered(7999)));
        expect(near).toHaveBeenCalledOnce();
        await callingFor(WHO, giving(answered(1)));
        expect(toldOf().slice(1)).toStrictEqual([warningOf("agent", 20_000)]);
        // Lowered under what was used, it is told of at the next call.
        await ownLimit("agent", 15_000);
        await callingFor(WHO, giving(answered(1)));
        expect(toldOf().slice(2)).toStrictEqual([warningOf("agent", 15_000)]);
        await sql.query("DELETE FROM ai_agent_limits");
        await expect(nearNow()).resolves.toStrictEqual([]);
      });

      it("never costs anyone their answer", async () => {
        await limitTo(10_000);
        near.mockImplementation(() => {
          throw new Error("nobody hears");
        });
        await expect(
          callingFor(WHO, giving(answered(8000)))
        ).resolves.toMatchObject({ ok: true, text: "Hi" });
        await limitTo(9);
        await expect(
          callingFor(WHO, giving(answered(1)))
        ).resolves.toStrictEqual({
          ok: false,
          reason: "spending-limit",
          unsent: true,
        });
        expect(failed).toHaveBeenCalledTimes(2);
      });

      it("isn't of an agent set aside, nor of someone suspended or gone", async () => {
        await ownLimit("agent", 10_000);
        await ownLimit("person", 10_000);
        await callingFor(WHO, giving(answered(8000)));
        await expect(names()).resolves.toStrictEqual(
          [bia.name, WHO.agent].toSorted()
        );
        await sql.query("UPDATE people SET suspended_at = 1 WHERE id = $1", [
          bia.id,
        ]);
        await expect(names()).resolves.toStrictEqual([WHO.agent]);
        await sql.query(
          "UPDATE people SET suspended_at = NULL, removed_at = 1 WHERE id = $1",
          [bia.id]
        );
        await sql.query("UPDATE agents SET archived_at = 1 WHERE id = $1", [
          WHO.agent,
        ]);
        await expect(names()).resolves.toStrictEqual([]);
        await sql.query("UPDATE agents SET archived_at = NULL WHERE id = $1", [
          WHO.agent,
        ]);
      });
    });

    // A server with its pages, whose AI service answers from `outputs`, each
    // held until the test lets it go when `hold` says so.
    const server = async (outputs: Output[] = [], tokens = 30) => {
      const calls: { go: () => void; sent: string }[] = [];
      const o: { hold: boolean; near?: () => Promise<void> } = { hold: false };
      const transport: Transport = async (_url, { body, signal }) => {
        const gate = new EventTarget();
        const output = outputs.shift() ?? words("Noted.");
        calls.push({
          go: () => {
            gate.dispatchEvent(new Event("go"));
          },
          sent: body,
        });
        if (o.hold) {
          await once(gate, "go", { signal });
        }
        return {
          json: async () =>
            await Promise.resolve({
              output: [output],
              status: "completed",
              usage: { total_tokens: tokens },
            }),
          status: 200,
        };
      };
      const ai = new PostgresAiConnections(pool, {
        changed: () => {},
        env: { TUCANO_OPENAI_API_KEY: KEY },
        keys: aiKeys(
          Buffer.from(alpha.secrets.serverKey, "base64"),
          alpha.identity.id
        ),
        limitNear: () => {
          void o.near?.();
        },
        probe: async () =>
          await Promise.resolve({
            json: async () => await Promise.resolve({}),
            status: 200,
          }),
        programs: noPrograms(),
        transport,
      });
      const whole = new WholeAnswers();
      const resolve = ai.resolve.bind(ai);
      vi.spyOn(ai, "resolve").mockImplementation(async (...asked) => {
        const service = await resolve(...asked);
        return typeof service === "string" ? service : whole.of(service);
      });
      await ai.load();
      const pages = new PostgresChatPages(pool, revocationsOf(alpha), {
        agents: { service: ai },
        installation: { name: "Pomar" },
        log: () => {},
      });
      o.near = async () => {
        await pages.tellAdministrators();
      };
      serveAi(pages, ai);
      serveTeamHistory(pages, pool);
      serveChannels(pages, pool);
      serveMessageEdits(pages, pool);
      await pages.start();
      const http: Server = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const who = PEOPLE.get(String(req.headers["x-person"]));
        if (who === undefined || !pages.handles(url.pathname)) {
          res.writeHead(401).end();
          return;
        }
        pages.handle(req, res, url, who);
      });
      http.listen(0, "127.0.0.1");
      await once(http, "listening");
      // oxlint-disable-next-line no-unsafe-type-assertion -- it listens on a port, never on a pipe
      const { port } = http.address() as AddressInfo;
      const open: Page[] = [];
      ends.push(async () => {
        for (const page of open) {
          page.close();
        }
        await pages.stop();
        http.closeAllConnections();
        http.close();
        await whole.over();
      });
      return {
        ai,
        calls,
        o,
        page: async (who: Person): Promise<Page> => {
          const page = await openPage(`http://127.0.0.1:${port}`, {
            "x-person": who.id,
          });
          open.push(page);
          return page;
        },
        pages,
        settle: async (): Promise<void> => {
          await pages.replies.idle();
          await pages.chat.idle();
        },
      };
    };
    type Running = Awaited<ReturnType<typeof server>>;

    const agentOf = async (boss: Page, more = {}): Promise<Agent> =>
      await boss.call<Agent>("createAgent", {
        handle: `limit-${(serial += 1)}`,
        name: `Limit ${serial}`,
        ...more,
      });
    // What came of the last question there, and what the agent said.
    const last = async (s: Running, conversationId: string) => {
      await s.settle();
      const { rows } = await sql.query<{ id: string; reason: string | null }>(
        "SELECT id, status, reason FROM agent_replies WHERE conversation_id = $1 ORDER BY created_at DESC, id LIMIT 1",
        [conversationId]
      );
      const said = await sql.query<{ text: string }>(
        "SELECT text FROM messages WHERE conversation_id = $1 AND author_kind = 'agent' ORDER BY seq DESC",
        [conversationId]
      );
      const receipts = await sql.query(
        "SELECT round, tokens::int AS tokens FROM reply_receipts WHERE reply_id = $1 ORDER BY round",
        [rows[0]?.id]
      );
      return {
        ...rows[0],
        receipts: receipts.rows,
        said: said.rows.map((r) => r.text),
      };
    };
    const STOPPED = {
      reason: "spending-limit",
      receipts: [],
      said: [L("core.agentNotes.spendingLimit")],
      status: "failed",
    };

    it("is set, changed and taken away by the owner or an administrator, and every page hears it", async () => {
      const s = await server();
      const boss = await s.page(owner);
      const manager = await s.page(admin);
      const other = await s.page(bia);
      await expect(limitOf(boss)).resolves.toStrictEqual({
        held: 0,
        limit: null,
        used: 0,
      });
      const steps: [Page, number | null][] = [
        [boss, 5000],
        // The same again is no change.
        [manager, 5000],
        [manager, 0],
        [boss, null],
        [boss, null],
        [manager, MAX_AI_LIMIT],
      ];
      for (const [page, tokens] of steps) {
        await page.call("setAiLimit", { tokens });
        await expect(limitOf(manager)).resolves.toStrictEqual({
          held: 0,
          limit: tokens,
          used: 0,
        });
      }
      await waitFor(
        "the news",
        () => other.events().filter((e) => e.type === "ai").length === 6
      );

      const history = await boss.call<ActivityEntry[]>("activity", {
        kind: "ai.limit",
      });
      expect(
        history.map((e) => [e.personId, e.detail]).toReversed()
      ).toStrictEqual([
        [owner.id, { tokens: 5000 }],
        [admin.id, { tokens: 0, was: 5000 }],
        [owner.id, { was: 0 }],
        [admin.id, { tokens: MAX_AI_LIMIT }],
      ]);
    }, 60_000);

    it("refuses anyone else, whoever lost the role, and what is no limit", async () => {
      const s = await server();
      const boss = await s.page(owner);
      const manager = await s.page(admin);
      const other = await s.page(bia);
      await boss.call("setAiLimit", { tokens: 700 });
      const denied = L("server.postgresPeople.youDontHavePermission");
      await expect(
        refused(other.call("setAiLimit", { tokens: null }))
      ).resolves.toBe(denied);
      await expect(refused(other.call("usage"))).resolves.not.toBe("ok");
      for (const tokens of [-1, 1.5, "5", MAX_AI_LIMIT + 1, {}]) {
        await expect(
          refused(boss.call("setAiLimit", { tokens }))
        ).resolves.not.toBe("ok");
      }
      await expect(
        refused(boss.call("setAiLimit", { tokens: 1.5 }))
      ).resolves.toBe(L("server.postgresPeople.thatRequestIsNotValid"));

      await sql.query("UPDATE people SET role = 'member' WHERE id = $1", [
        admin.id,
      ]);
      await expect(
        refused(manager.call("setAiLimit", { tokens: null }))
      ).resolves.toBe(denied);
      await expect(limitOf(boss)).resolves.toStrictEqual({
        held: 0,
        limit: 700,
        used: 0,
      });
    }, 60_000);

    it("stops agents and routines with a note, until it goes up", async () => {
      const s = await server();
      const boss = await s.page(owner);
      const other = await s.page(bia);
      const agent = await agentOf(boss);
      const dm = await other.call<string>("openDm", { agentId: agent.id });
      const ask = async () => {
        await other.call("sendMessage", { conversationId: dm, text: "Hello?" });
        return await last(s, dm);
      };
      await boss.call("setAiLimit", { tokens: 0 });
      await expect(ask()).resolves.toMatchObject(STOPPED);

      await sql.query(
        "UPDATE conversations SET agent_ids = ARRAY[$1] WHERE id = $2",
        [agent.id, general]
      );
      const routine = await new PostgresRoutines(pool).save(owner.id, {
        agentId: agent.id,
        conversationId: general,
        enabled: true,
        name: "Morning",
        prompt: "Say good morning",
        schedule: { days: [1], time: "09:00" },
        scope: "channel",
      });
      await s.pages.chat.runRoutine({ id: owner.id }, routine.id);
      await expect(last(s, general)).resolves.toMatchObject(STOPPED);
      expect(s.calls).toStrictEqual([]);
      await expect(limitOf(boss)).resolves.toStrictEqual({
        held: 0,
        limit: 0,
        used: 0,
      });

      await boss.call("setAiLimit", { tokens: 1_000_000 });
      await expect(ask()).resolves.toMatchObject({
        reason: null,
        receipts: [{ round: 1, tokens: 30 }],
        said: ["Noted.", ...STOPPED.said],
        status: "done",
      });
      await expect(limitOf(boss)).resolves.toStrictEqual({
        held: 0,
        limit: 1_000_000,
        used: 30,
      });
    }, 60_000);

    const NOTES = {
      agent: "core.agentNotes.agentLimit",
      person: "core.agentNotes.personLimit",
    } as const satisfies Record<LimitOf, string>;

    it.each(LIMITS_OF)(
      "stops only what the limit of one %s covers, and says whose it was without a number",
      async (of) => {
        const s = await server();
        const boss = await s.page(owner);
        const other = await s.page(bia);
        const agent = await agentOf(boss);
        const free = await agentOf(boss);
        const ask = async (page: Page, agentId: string) => {
          const id = await page.call<string>("openDm", { agentId });
          await page.call("sendMessage", {
            conversationId: id,
            text: "Hello?",
          });
          const { said, ...reply } = await last(s, id);
          const [view] = await page.call<AgentReplyView[]>("agentReplies", {
            conversationId: id,
          });
          return { limitOf: view?.limitOf, said: said[0], ...reply };
        };
        await boss.call("setAiLimitOf", {
          id: of === "agent" ? agent.id : bia.id,
          of,
          tokens: 123,
        });
        const stopped = {
          limitOf: of,
          reason: "spending-limit",
          receipts: [],
          said: L(NOTES[of]),
          status: "failed",
        };
        const went = { limitOf: undefined, reason: null, status: "done" };
        await expect(ask(other, agent.id)).resolves.toMatchObject(stopped);
        await expect(ask(boss, agent.id)).resolves.toMatchObject(
          of === "agent" ? stopped : went
        );
        await expect(ask(other, free.id)).resolves.toMatchObject(
          of === "agent" ? went : stopped
        );
        await expect(ask(boss, free.id)).resolves.toMatchObject(went);
        expect(L(NOTES[of])).not.toMatch(/\d/u);

        // What each used is on the agent and on whoever asked.
        await expect(
          boss.call("aiLimitOf", { id: free.id, of: "agent" })
        ).resolves.toStrictEqual({
          held: 0,
          limit: null,
          used: of === "agent" ? 60 : 30,
        });
        await expect(
          boss.call("aiLimitOf", { id: owner.id, of: "person" })
        ).resolves.toStrictEqual({
          held: 0,
          limit: null,
          used: of === "agent" ? 30 : 60,
        });

        await boss.call("setAiLimitOf", {
          id: of === "agent" ? agent.id : bia.id,
          of,
          tokens: null,
        });
        await expect(ask(other, agent.id)).resolves.toMatchObject(went);
      },
      60_000
    );

    it("counts a routine for whoever set it going: its owner on time, and whoever ran it by hand", async () => {
      const s = await server();
      const boss = await s.page(owner);
      const agent = await agentOf(boss);
      await sql.query(
        "UPDATE conversations SET agent_ids = ARRAY[$1] WHERE id = $2",
        [agent.id, general]
      );
      const routine = await new PostgresRoutines(pool).save(owner.id, {
        agentId: agent.id,
        conversationId: general,
        enabled: true,
        name: "Morning",
        prompt: "Say good morning",
        schedule: { days: [1], time: "09:00" },
        scope: "channel",
      });
      const run = async (by: string) => {
        await s.pages.chat.runRoutine({ id: by }, routine.id);
        return await last(s, general);
      };
      const usedBy = async () => [
        await ownUse("person", owner.id),
        await ownUse("person", admin.id),
        await ownUse("agent", agent.id),
      ];
      const [none, one, two] = [0, 30, 60].map((n) => ({
        held: 0,
        used: n,
      }));
      await expect(run(owner.id)).resolves.toMatchObject({ status: "done" });
      await expect(usedBy()).resolves.toStrictEqual([one, none, one]);
      await expect(run(admin.id)).resolves.toMatchObject({ status: "done" });
      await expect(usedBy()).resolves.toStrictEqual([one, one, two]);

      // Neither spends the other's month, nor is stopped by their limit.
      await ownLimit("person", 0, owner.id);
      const before = s.calls.length;
      const stopped = await run(owner.id);
      expect(stopped).toMatchObject({
        reason: "spending-limit",
        status: "failed",
      });
      expect(stopped.said[0]).toBe(L("core.agentNotes.routinePersonLimit"));
      expect(s.calls).toHaveLength(before);
      await expect(run(admin.id)).resolves.toMatchObject({ status: "done" });
      await ownLimit("agent", 0, agent.id);
      await expect(run(admin.id)).resolves.toMatchObject({
        reason: "spending-limit",
      });
      expect(s.calls).toHaveLength(before + 1);
      await new PostgresRoutines(pool).remove(owner.id, routine.id);
    }, 60_000);

    it("lets the owner and administrators set the limit of any agent or person, and everyone read their own", async () => {
      const s = await server();
      const boss = await s.page(owner);
      const manager = await s.page(admin);
      const other = await s.page(bia);
      const agent = await agentOf(boss);
      const denied = L("server.postgresPeople.youDontHavePermission");
      const mine = { id: bia.id, of: "person" };
      const its = { id: agent.id, of: "agent" };
      const free = { held: 0, limit: null, used: 0 };
      for (const page of [boss, manager]) {
        for (const of of [mine, its, { id: owner.id, of: "person" }]) {
          await expect(page.call("aiLimitOf", of)).resolves.toStrictEqual(free);
          await page.call("setAiLimitOf", { ...of, tokens: 700 });
          await expect(boss.call("aiLimitOf", of)).resolves.toStrictEqual({
            ...free,
            limit: 700,
          });
          await page.call("setAiLimitOf", { ...of, tokens: null });
        }
      }
      await boss.call("setAiLimitOf", { ...mine, tokens: 700 });
      await expect(other.call("aiLimitOf", mine)).resolves.toStrictEqual({
        ...free,
        limit: 700,
      });
      // The same words whether or not there is any such agent or person.
      for (const of of [
        its,
        { id: owner.id, of: "person" },
        { id: "nobody", of: "person" },
        { id: "nobody", of: "agent" },
        // Their own id says nothing of an agent.
        { id: bia.id, of: "agent" },
      ]) {
        await expect(refused(other.call("aiLimitOf", of))).resolves.toBe(
          denied
        );
        await expect(
          refused(other.call("setAiLimitOf", { ...of, tokens: null }))
        ).resolves.toBe(denied);
      }
      await expect(
        refused(other.call("setAiLimitOf", { ...mine, tokens: null }))
      ).resolves.toBe(denied);
      await expect(boss.call("aiLimitOf", mine)).resolves.toMatchObject({
        limit: 700,
      });

      for (const [method, params] of [
        ["aiLimitOf", { id: "nobody", of: "person" }],
        ["aiLimitOf", { id: "nobody", of: "agent" }],
        ["aiLimitOf", { id: agent.id, of: "installation" }],
        ["setAiLimitOf", { id: agent.id, of: "installation", tokens: 5 }],
        ["setAiLimitOf", { id: "nobody", of: "person", tokens: 5 }],
        ["setAiLimitOf", { ...its, tokens: -1 }],
        ["setAiLimitOf", { ...its, tokens: 1.5 }],
        ["setAiLimitOf", { ...its, tokens: MAX_AI_LIMIT + 1 }],
      ] as const) {
        await expect(refused(boss.call(method, params))).resolves.not.toBe(
          "ok"
        );
      }
      await expect(boss.call("aiLimitOf", its)).resolves.toStrictEqual(free);
      // Nor is the installation's touched by any of it.
      await expect(limitOf(boss)).resolves.toMatchObject({ limit: null });
    }, 60_000);

    it("says For you that a limit is near, only to the owner and administrators, until each dismisses it", async () => {
      const s = await server();
      const boss = await s.page(owner);
      const manager = await s.page(admin);
      const other = await s.page(bia);
      const agent = await agentOf(boss);
      const dm = await other.call<string>("openDm", { agentId: agent.id });
      const denied = L("server.postgresPeople.youDontHavePermission");
      // The service counts 30 for each answer: the call takes far more room.
      await sql.query(
        "INSERT INTO ai_agent_months (month, agent_id, tokens) VALUES ($1, $2, 799970)",
        [monthOf(Date.now()), agent.id]
      );
      const its = { id: agent.id, limit: 1_000_000, of: "agent" };
      await boss.call("setAiLimitOf", {
        id: agent.id,
        of: "agent",
        tokens: its.limit,
      });
      await expect(limitsOf(boss)).resolves.toBeUndefined();
      await other.call("sendMessage", { conversationId: dm, text: "Hi" });
      await s.settle();
      const warning = { ...its, name: agent.name, used: 800_000 };
      for (const page of [boss, manager]) {
        await waitFor("the news", () => news(page) === 1);
        await expect(limitsOf(page)).resolves.toStrictEqual([warning]);
        const snapshot = await page.call<{ inbox: Inbox }>("snapshot", {});
        expect(snapshot.inbox.limits).toStrictEqual([warning]);
      }
      await expect(limitsOf(other)).resolves.toBeUndefined();
      expect(news(other)).toBe(0);

      // Theirs alone, and only the one on their page.
      await expect(refused(other.call("dismissAiLimit", its))).resolves.toBe(
        denied
      );
      for (const wrong of [
        { ...its, limit: 1 },
        { ...its, id: "nobody" },
        { limit: its.limit, of: "installation" },
        { ...its, of: "person" },
      ]) {
        await manager.call("dismissAiLimit", wrong);
      }
      for (const wrong of [
        { limit: its.limit, of: "agent" },
        { ...its, of: "installation" },
        { ...its, of: "team" },
        { ...its, limit: 1.5 },
      ]) {
        await expect(
          refused(manager.call("dismissAiLimit", wrong))
        ).resolves.not.toBe("ok");
      }
      await expect(limitsOf(manager)).resolves.toStrictEqual([warning]);
      await manager.call("dismissAiLimit", its);
      await manager.call("dismissAiLimit", its);
      await expect(limitsOf(manager)).resolves.toBeUndefined();
      await expect(limitsOf(boss)).resolves.toStrictEqual([warning]);
      expect([news(manager), news(boss)]).toStrictEqual([2, 1]);

      // Another limit is another warning, for whoever dismissed that one too.
      await boss.call("setAiLimitOf", {
        id: agent.id,
        of: "agent",
        tokens: 900_000,
      });
      await expect(limitsOf(boss)).resolves.toBeUndefined();
      await other.call("sendMessage", { conversationId: dm, text: "Hi" });
      await s.settle();
      await expect(limitsOf(manager)).resolves.toStrictEqual([
        { ...warning, limit: 900_000, used: 800_030 },
      ]);
      // Nor does an administrator who lost the role read it, or dismiss it.
      await sql.query("UPDATE people SET role = 'member' WHERE id = $1", [
        admin.id,
      ]);
      await expect(limitsOf(manager)).resolves.toBeUndefined();
      await expect(
        refused(manager.call("dismissAiLimit", { ...its, limit: 900_000 }))
      ).resolves.toBe(denied);
      await boss.call("setAiLimitOf", {
        id: agent.id,
        of: "agent",
        tokens: null,
      });
      await expect(limitsOf(boss)).resolves.toBeUndefined();
    }, 60_000);

    it("refuses an administrator who lost the role while the change waited, or before a read", async () => {
      const s = await server();
      const boss = await s.page(owner);
      const manager = await s.page(admin);
      const its = { id: bia.id, of: "person" };
      const denied = L("server.postgresPeople.youDontHavePermission");
      const lock = await pool.connect();
      try {
        await lock.query("BEGIN");
        await lockAdministration(lock);
        await lock.query("UPDATE people SET role = 'member' WHERE id = $1", [
          admin.id,
        ]);
        const change = refused(
          manager.call("setAiLimitOf", { ...its, tokens: 5 })
        );
        await waitFor("the change to wait", async () => {
          const { rows } = await sql.query(
            "SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted"
          );
          return rows.length > 0;
        });
        await lock.query("COMMIT");
        await expect(change).resolves.toBe(denied);
      } finally {
        lock.release(true);
      }
      await expect(refused(manager.call("aiLimitOf", its))).resolves.toBe(
        denied
      );
      await expect(boss.call("aiLimitOf", its)).resolves.toMatchObject({
        limit: null,
      });
    }, 60_000);

    it("writes each change in the team's history, with what it was, and tells the open pages", async () => {
      const s = await server();
      const boss = await s.page(owner);
      const manager = await s.page(admin);
      const other = await s.page(bia);
      const agent = await agentOf(boss);
      const its = { id: agent.id, of: "agent" };
      const mine = { id: bia.id, of: "person" };
      const steps: [Page, typeof its, number | null][] = [
        [boss, its, 5000],
        // The same again is no change.
        [manager, its, 5000],
        [manager, its, 0],
        [manager, mine, 700],
        [boss, mine, null],
      ];
      for (const [page, of, tokens] of steps) {
        await page.call("setAiLimitOf", { ...of, tokens });
      }
      await waitFor(
        "the news",
        () => other.events().filter((e) => e.type === "ai").length >= 5
      );
      const history = async (kind: string) => {
        const entries = await boss.call<ActivityEntry[]>("activity", { kind });
        return entries
          .map((e) => [e.personId, e.target, e.detail])
          .toReversed();
      };
      await expect(history("ai.agent_limit")).resolves.toStrictEqual([
        [owner.id, undefined, { agent: agent.name, tokens: 5000 }],
        [admin.id, undefined, { agent: agent.name, tokens: 0, was: 5000 }],
      ]);
      await expect(history("person.ai_limit")).resolves.toStrictEqual([
        [admin.id, bia.id, { tokens: 700 }],
        [owner.id, bia.id, { was: 700 }],
      ]);
      await expect(refused(other.call("activity", {}))).resolves.not.toBe("ok");
    }, 60_000);

    it("shows no limit to someone who only manages people", async () => {
      const s = await server();
      const boss = await s.page(owner);
      const other = await s.page(bia);
      const agent = await agentOf(boss);
      const people = new PostgresAdministration(pool);
      const { role } = await people.createRole(owner.id, {
        name: "Keeps the list",
        permissions: ["manage_members"],
      });
      await people.setPersonRoles(owner.id, bia.id, [role.id]);
      const of = [
        { id: agent.id, of: "agent" },
        { id: admin.id, of: "person" },
      ];
      for (const one of of) {
        await boss.call("setAiLimitOf", { ...one, tokens: 700 });
        await expect(refused(other.call("aiLimitOf", one))).resolves.toBe(
          L("server.postgresPeople.youDontHavePermission")
        );
        await boss.call("setAiLimitOf", { ...one, tokens: null });
      }
      const seen = await people.audit(bia.id);
      // It is theirs to read, and has no word of a limit.
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.filter((e) => /limit/u.test(e.kind))).toStrictEqual([]);
      await people.setPersonRoles(owner.id, bia.id, []);
      await people.deleteRole(owner.id, role.id);
    }, 60_000);

    it("stops an answer that has no room for its next round, once", async () => {
      const read: Output = {
        arguments: JSON.stringify({ page: "Harvest" }),
        call_id: "call_1",
        name: "wiki_read",
        type: "function_call",
      };
      const s = await server([read]);
      const boss = await s.page(owner);
      const agent = await agentOf(boss, { wiki: "read" });
      const dm = await boss.call<string>("openDm", { agentId: agent.id });
      s.o.hold = true;
      await boss.call("sendMessage", { conversationId: dm, text: "Harvest?" });
      await waitFor("the first round", () => s.calls.length === 1);
      await limitTo(1000);
      s.calls[0]?.go();
      await expect(last(s, dm)).resolves.toMatchObject({
        ...STOPPED,
        receipts: [{ round: 1, tokens: 30 }],
      });
      expect(s.calls).toHaveLength(1);
      await expect(used()).resolves.toBe(30);
    }, 60_000);

    it("keeps the room of an answer someone stopped", async () => {
      const s = await server();
      const boss = await s.page(owner);
      const agent = await agentOf(boss);
      const dm = await boss.call<string>("openDm", { agentId: agent.id });
      s.o.hold = true;
      await boss.call("sendMessage", { conversationId: dm, text: "Hello?" });
      await waitFor("the call", () => s.calls.length === 1);
      const taken = await used();
      expect(taken).toBeGreaterThan(4096);
      await expect(held()).resolves.toBe(taken);
      const { rows } = await sql.query<{ id: string }>(
        "SELECT id FROM agent_replies WHERE conversation_id = $1",
        [dm]
      );
      await boss.call("cancelAgentReply", { id: rows[0]?.id });
      await s.settle();
      // Told apart from what was used, for whoever wonders where it went.
      await expect(limitOf(boss)).resolves.toStrictEqual({
        held: taken,
        limit: null,
        used: taken,
      });
    }, 60_000);

    // What came of a question when `change` ran while its call waited for its room.
    const changedWaiting = async (
      s: Running,
      change: (o: {
        agent: Agent;
        boss: Page;
        question: string;
      }) => Promise<unknown>
    ) => {
      const boss = await s.page(owner);
      const agent = await agentOf(boss);
      const dm = await boss.call<string>("openDm", { agentId: agent.id });
      const lock = await sql.connect();
      try {
        await lock.query("BEGIN; LOCK TABLE ai_months");
        await boss.call("sendMessage", { conversationId: dm, text: "Hello?" });
        await waitFor("the wait for its room", async () => {
          const { rows } = await sql.query(
            "SELECT 1 FROM pg_locks WHERE relation = 'ai_months'::regclass AND NOT granted"
          );
          return rows.length > 0;
        });
        const { rows } = await sql.query<{ id: string }>(
          "SELECT id FROM messages WHERE conversation_id = $1",
          [dm]
        );
        await change({ agent, boss, question: rows[0]?.id ?? "" });
        await lock.query("COMMIT");
      } finally {
        lock.release(true);
      }
      return await last(s, dm);
    };

    it("sends nothing when its access ends while it waits for its room", async () => {
      const s = await server();
      await expect(
        changedWaiting(
          s,
          async ({ agent }) =>
            await sql.query("UPDATE agents SET archived_at = 1 WHERE id = $1", [
              agent.id,
            ])
        )
      ).resolves.toMatchObject({
        reason: "revoked",
        receipts: [],
        said: [],
        status: "refused",
      });
      expect(s.calls).toStrictEqual([]);
      await expect(used()).resolves.toBe(0);
      await expect(held()).resolves.toBe(0);
    }, 60_000);

    it("counts one call when an edit has it made up again while it waits for its room", async () => {
      const s = await server();
      await expect(
        changedWaiting(s, async ({ boss, question }) => {
          await boss.call("editMessage", {
            messageId: question,
            text: "Goodbye?",
          });
        })
      ).resolves.toMatchObject({
        receipts: [{ round: 1, tokens: 30 }],
        said: ["Noted."],
        status: "done",
      });
      expect(s.calls).toHaveLength(1);
      expect(s.calls[0]?.sent).toContain("Goodbye?");
      expect(s.calls[0]?.sent).not.toContain("Hello?");
      await expect(used()).resolves.toBe(30);
      await expect(held()).resolves.toBe(0);
    }, 60_000);

    it("holds the call an edit had made up again to the limit there is by then", async () => {
      const s = await server();
      await expect(
        changedWaiting(s, async ({ boss, question }) => {
          await boss.call("editMessage", {
            messageId: question,
            text: "Goodbye?",
          });
          await limitTo(1000);
        })
      ).resolves.toMatchObject(STOPPED);
      expect(s.calls).toStrictEqual([]);
      await expect(used()).resolves.toBe(0);
      await expect(held()).resolves.toBe(0);
    }, 60_000);

    it("sends nothing for a question deleted while it waits for its room", async () => {
      const s = await server();
      await expect(
        changedWaiting(s, async ({ boss, question }) => {
          await boss.call("deleteMessage", { messageId: question });
        })
      ).resolves.toMatchObject({
        receipts: [],
        said: [],
        status: "cancelled",
      });
      // The answer ends before its call has taken the room, and given it back.
      // Until then there is nothing to read: the month's first room makes its row.
      await waitFor("the room given back", async () => {
        const { rows } = await sql.query(
          "SELECT 1 FROM ai_months WHERE tokens = 0"
        );
        return rows.length > 0;
      });
      expect(s.calls).toStrictEqual([]);
      await expect(used()).resolves.toBe(0);
      await expect(held()).resolves.toBe(0);
    }, 60_000);

    it("sends nothing with a key that was removed or replaced, or to a model no longer chosen, since the call was prepared", async () => {
      const s = await server();
      const provider = "anthropic";
      const [first] = AI_CATALOG[provider].models;
      const second = AI_CATALOG[provider].models.at(-1) ?? first;
      const saved = { key: `${KEY}-saved`, provider };
      // Prepared as every way of asking does it, then changed before it goes.
      const after = async (
        choice: AiChoice | null,
        change = async (): Promise<void> => {
          await Promise.resolve();
        }
      ): Promise<ReplyOutcome> => {
        const service = await transaction(
          pool,
          async (c) =>
            await s.ai.resolve(drizzleOn(c), choice, [owner.id], undefined)
        );
        if (typeof service === "string") {
          throw new TypeError(service);
        }
        await change();
        return await service.reply(request, AbortSignal.timeout(20_000));
      };
      const unsent = { ok: false, reason: "unavailable", unsent: true };
      const chosen: AiChoice = { model: first.id, provider };
      try {
        await s.ai.connect(owner.id, saved);
        await after(chosen);
        await after(null);
        expect(s.calls).toHaveLength(2);
        const before = await used();
        await expect(
          after(chosen, async () => {
            await s.ai.connect(owner.id, saved);
          })
        ).resolves.toStrictEqual(unsent);
        await expect(
          after(null, async () => {
            await s.ai.setDefault(owner.id, chosen);
          })
        ).resolves.toStrictEqual(unsent);
        await expect(
          after(null, async () => {
            await s.ai.setDefault(owner.id, { model: second.id, provider });
          })
        ).resolves.toStrictEqual(unsent);
        await expect(
          after(chosen, async () => {
            await s.ai.remove(owner.id, provider);
          })
        ).resolves.toStrictEqual(unsent);
        expect(s.calls).toHaveLength(2);
        await expect(used()).resolves.toBe(before);
      } finally {
        await sql.query("DELETE FROM ai_default; DELETE FROM ai_connections");
      }
    }, 60_000);

    it("counts what was used by conversations and people no longer here", async () => {
      const s = await server();
      const boss = await s.page(owner);
      const other = await s.page(bia);
      const agent = await agentOf(boss);
      const dm = await other.call<string>("openDm", { agentId: agent.id });
      await other.call("sendMessage", { conversationId: dm, text: "Hello?" });
      await expect(last(s, dm)).resolves.toMatchObject({ status: "done" });
      await expect(used()).resolves.toBe(30);

      const each = { held: 0, used: 30 };
      await other.call("deleteConversation", { id: dm });
      await expect(ownUse("person")).resolves.toStrictEqual(each);
      await boss.call("archiveAgent", { archived: true, id: agent.id });
      await boss.call("deleteAgent", { id: agent.id });
      await expect(ownUse("agent", agent.id)).resolves.toStrictEqual(each);
      // Nobody sets the limit of an agent that is gone.
      await expect(
        refused(
          boss.call("setAiLimitOf", { id: agent.id, of: "agent", tokens: 5 })
        )
      ).resolves.not.toBe("ok");
      await boss.call("setAiLimitOf", {
        id: bia.id,
        of: "person",
        tokens: 700,
      });
      const { rows } = await sql.query(
        "SELECT 1 FROM reply_receipts r JOIN agent_replies a ON a.id = r.reply_id WHERE a.conversation_id = $1",
        [dm]
      );
      expect(rows).toStrictEqual([]);
      await sql.query("UPDATE people SET removed_at = 1 WHERE id = $1", [
        bia.id,
      ]);
      await new PostgresAdministration(pool).purgePerson(owner.id, bia.id);
      await expect(limitOf(boss)).resolves.toStrictEqual({
        held: 0,
        limit: null,
        used: 30,
      });
      // Of the person purged, neither the count nor the limit.
      const left = await sql.query(
        "SELECT person_id FROM ai_person_months UNION ALL SELECT person_id FROM ai_person_limits"
      );
      expect(left.rows).toStrictEqual([]);
    }, 60_000);

    it("starts each agent and each person from the counts there are, on an installation already in use", async () => {
      const { drop, pool: old } = await scratchDatabase(alpha, sql);
      try {
        const all = loadMigrations();
        await migrate(
          old,
          all.filter((m) => m.version < OWN_MIGRATION)
        );
        await old.query(`
          INSERT INTO people (id, name, role, created_at, removed_at, purged_at) VALUES ('ana', 'Ana', 'owner', 1, NULL, NULL), ('bia', 'Bia', 'member', 1, NULL, NULL), ('gone', '', 'member', 1, 1, 1);
          INSERT INTO agents (id, name, handle, created_at, updated_at) VALUES ('a', 'A', 'agent-a', 1, 1), ('b', 'B', 'agent-b', 1, 1);
          INSERT INTO conversations (id, name, kind, created_at) VALUES ('c', 'c', 'channel', 1);
          INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at) VALUES ('q', 'c', 'person', 'ana', '?', 1), ('p', 'c', 'person', 'bia', '?', 1);
          CREATE TEMP TABLE times AS SELECT (extract(epoch FROM date_trunc('month', now())) * 1000)::bigint AS start;
          INSERT INTO agent_replies (id, request_id, conversation_id, agent_id, requested_by, status, reason, created_at, finished_at)
            SELECT 'now', 'q', 'c', 'a', 'ana', 'failed', 'timeout', 1, start FROM times
            UNION ALL SELECT 'before', 'p', 'c', 'b', 'bia', 'cancelled', NULL, 1, start - 1 FROM times;
          INSERT INTO reply_receipts (reply_id, round, model, tokens, ms, status) VALUES ('now', 1, 'm', 10, 1, 'ok'), ('now', 2, 'm', NULL, 1, 'failed'), ('before', 1, 'm', 1000, 1, 'ok');
          INSERT INTO ai_usage (purpose, model, tokens, ms, status, at, person_id)
            SELECT 'wiki', 'm', 5, 1, 'ok', start, 'ana' FROM times
            UNION ALL SELECT 'wiki', 'm', 500, 1, 'ok', start - 1, 'bia' FROM times
            UNION ALL SELECT 'wiki', 'm', 7, 1, 'ok', start, 'gone' FROM times`);
        await migrate(old, all);
        const { rows } = await old.query(
          `SELECT whose, month = to_char(now(), 'YYYY-MM') AS now, tokens::int AS tokens, held::int AS held FROM (
             SELECT agent_id AS whose, month, tokens, held FROM ai_agent_months UNION ALL SELECT person_id, month, tokens, held FROM ai_person_months) m ORDER BY whose`
        );
        expect(rows).toStrictEqual([
          { held: 0, now: true, tokens: 10, whose: "a" },
          { held: 0, now: true, tokens: 15, whose: "ana" },
          { held: 0, now: false, tokens: 1000, whose: "b" },
          { held: 0, now: false, tokens: 1500, whose: "bia" },
        ]);
        const limits = await old.query(
          "SELECT 1 FROM ai_agent_limits UNION ALL SELECT 1 FROM ai_person_limits"
        );
        expect(limits.rows).toStrictEqual([]);
      } finally {
        await drop();
      }
    }, 60_000);

    it("starts from the counts there are, each in its month, on an installation already in use", async () => {
      const { drop, pool: old } = await scratchDatabase(alpha, sql);
      try {
        const all = loadMigrations();
        await migrate(
          old,
          all.filter((m) => m.version < MIGRATION)
        );
        await old.query(`
          INSERT INTO people (id, name, role, created_at) VALUES ('ana', 'Ana', 'owner', 1);
          INSERT INTO agents (id, name, handle, created_at, updated_at) VALUES ('a', 'A', 'agent-a', 1, 1);
          INSERT INTO conversations (id, name, kind, created_at) VALUES ('c', 'c', 'channel', 1);
          INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at) VALUES ('q', 'c', 'person', 'ana', '?', 1), ('p', 'c', 'person', 'ana', '?', 1);
          CREATE TEMP TABLE times AS SELECT (extract(epoch FROM date_trunc('month', now())) * 1000)::bigint AS start;
          INSERT INTO agent_replies (id, request_id, conversation_id, agent_id, requested_by, status, reason, created_at, finished_at)
            SELECT 'now', 'q', 'c', 'a', 'ana', 'failed', 'timeout', 1, start FROM times
            UNION ALL SELECT 'before', 'p', 'c', 'a', 'ana', 'cancelled', NULL, 1, start - 1 FROM times;
          INSERT INTO reply_receipts (reply_id, round, model, tokens, ms, status) VALUES ('now', 1, 'm', 10, 1, 'ok'), ('now', 2, 'm', NULL, 1, 'failed'), ('before', 1, 'm', 1000, 1, 'ok');
          INSERT INTO ai_usage (purpose, model, tokens, ms, status, at)
            SELECT 'wiki', 'm', 5, 1, 'ok', start FROM times UNION ALL SELECT 'wiki', 'm', 500, 1, 'ok', start - 1 FROM times`);
        await migrate(old, all);
        const { rows } = await old.query(
          `SELECT month = to_char(now(), 'YYYY-MM') AS this_month, month = to_char(now() - interval '1 month', 'YYYY-MM') AS last_month, tokens::int AS tokens
             FROM ai_months ORDER BY month DESC`
        );
        expect(rows).toStrictEqual([
          { last_month: false, this_month: true, tokens: 15 },
          { last_month: true, this_month: false, tokens: 1500 },
        ]);
        const limits = await old.query("SELECT 1 FROM ai_limit");
        expect(limits.rows).toStrictEqual([]);
      } finally {
        await drop();
      }
    }, 60_000);
  }
);
