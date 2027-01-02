// Who the report service answers, and what it says and logs when something goes
// wrong (docs/report-database.md). The database is a stand-in: the real one is
// in postgres-reports-service.test.ts.
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { remoteFetch } from "../src/core/remote-mcp/reach";
import { withRemote } from "../src/core/remote-mcp/session";
import { addressOf } from "../src/reports/address";
import { catalogOf } from "../src/reports/catalog";
import { AT_ONCE, ReportDatabase } from "../src/reports/database";
import type { Found } from "../src/reports/database";
import { reportsDoor } from "../src/reports/door";
import type { DoorOptions, Logged } from "../src/reports/door";
import { ReadError } from "../src/reports/read-error";
import type { ReadProblem } from "../src/reports/read-error";
import { forgetOthers, placeOf, startReports } from "../src/reports/start";
import { fakePostgres } from "./helpers/fake-postgres";
import { originOf } from "./helpers/fake-remote-mcp";
import { besidesTheClock } from "./helpers/report-log";
import { testDir } from "./helpers/temp";

const TOKEN = "fixture-report-token-that-opens-nothing-1";
const FILE = {
  reports: [
    {
      columns: ["region"],
      description: "Regions with sales.",
      filters: [
        {
          column: "sold_on",
          compare: "at_least",
          description: "First day.",
          name: "from",
          type: "date",
        },
      ],
      name: "list_regions",
      view: "reporting.sales",
    },
  ],
  seconds: 1,
  source: "Fruit shop",
};
const catalog = catalogOf(FILE);
const list = { id: 1, jsonrpc: "2.0", method: "tools/list" };
const ending: (() => Promise<void>)[] = [];

const open = async (read: DoorOptions["database"]["read"]) => {
  const lines: Logged[] = [];
  const asked: unknown[] = [];
  const door = reportsDoor({
    catalog,
    database: {
      read: async (report, given) => {
        asked.push(Object.fromEntries(given));
        return await read(report, given);
      },
    },
    log: (line) => {
      lines.push(line);
    },
    token: TOKEN,
  });
  door.listen(0, "127.0.0.1");
  await once(door, "listening");
  ending.push(async () => {
    door.closeAllConnections();
    door.close();
    await once(door, "close");
  });
  const origin = originOf(door);
  const post = async (
    body: unknown,
    {
      authorization = `Bearer ${TOKEN}`,
      method = "POST",
      to = "/mcp",
    }: { authorization?: string; method?: string; to?: string } = {}
  ) => {
    const res = await fetch(`${origin}${to}`, {
      ...(["GET", "HEAD"].includes(method)
        ? {}
        : { body: typeof body === "string" ? body : JSON.stringify(body) }),
      headers: { authorization, "content-type": "application/json" },
      method,
      signal: AbortSignal.timeout(5000),
    });
    return { said: await res.text(), status: res.status };
  };
  // As the chat server asks.
  const call = async (args: Record<string, unknown>, name = "list_regions") =>
    await withRemote(
      { token: TOKEN, url: `${origin}/mcp` },
      {
        fetch: remoteFetch({ internal: [origin] }),
        name: "Plik",
        signal: AbortSignal.timeout(5000),
      },
      async (session) => ({
        answer: await session.call(name, args),
        tools: await session.tools(),
      })
    );
  return { asked, call, lines, post };
};
const nothing = async (): Promise<Found> => ({ more: false, rows: [] });

afterEach(async () => {
  vi.useRealTimers();
  for (const end of ending.splice(0)) {
    // oxlint-disable-next-line no-await-in-loop -- each has its own port
    await end();
  }
});

describe("the report service's door", () => {
  it("speaks with the chat server, whose rules take every report as reading", async () => {
    const { call, lines } = await open(async () => ({
      more: false,
      rows: [["North"]],
    }));
    const { answer, tools } = await call({ from: "2026-01-01" });
    expect(tools).toMatchObject({
      leftOut: 0,
      tools: [{ name: "list_regions", reads: true }],
    });
    expect(JSON.stringify(answer)).toContain("North");
    const [line] = lines;
    expect(lines).toStrictEqual([
      {
        at: line?.at,
        ms: line?.ms,
        outcome: "complete",
        report: "list_regions",
        source: "Fruit shop",
      },
    ]);
  });

  it.each([
    "",
    TOKEN,
    "Bearer ",
    `Bearer ${TOKEN.slice(0, -1)}`,
    `Bearer ${TOKEN}x`,
    `bearer ${TOKEN}`,
    `Basic ${TOKEN}`,
  ])(
    "says nothing to %j, not even which reports there are",
    async (authorization) => {
      const { asked, lines, post } = await open(nothing);
      for (const to of ["/mcp", "/readyz/", "/other"]) {
        // oxlint-disable-next-line no-await-in-loop -- one door, in order
        await expect(post(list, { authorization, to })).resolves.toStrictEqual({
          said: "",
          status: 401,
        });
      }
      expect(asked).toStrictEqual([]);
      expect(lines).toStrictEqual([]);
    }
  );

  it("answers only what it is, and survives what it can't read", async () => {
    const { asked, post } = await open(nothing);
    const status = async (...all: Parameters<typeof post>) => {
      const res = await post(...all);
      return res.status;
    };
    await expect(status(list)).resolves.toBe(200);
    await expect(status(list, { to: "/" })).resolves.toBe(404);
    await expect(status(list, { method: "GET" })).resolves.toBe(405);
    await expect(status(list, { method: "DELETE" })).resolves.toBe(405);
    await expect(status("{")).resolves.toBe(400);
    await expect(status([list, list])).resolves.toBe(400);
    await expect(
      status({ jsonrpc: "2.0", method: "notifications/initialized" })
    ).resolves.toBe(202);
    await expect(status("x".repeat(70_000))).resolves.toBe(413);
    // Asked from inside the container, with nobody signed in.
    await expect(
      status(list, { authorization: "", method: "HEAD", to: "/readyz" })
    ).resolves.toBe(204);
    expect(asked).toStrictEqual([]);
  });

  it.each([
    "delete_regions",
    "LIST_REGIONS",
    "constructor",
    "",
    "reporting.sales",
  ])(
    "asks the database nothing for %j, which isn't in the catalog",
    async (name) => {
      const { asked, lines, post } = await open(nothing);
      const { said } = await post({
        ...list,
        method: "tools/call",
        params: { arguments: {}, name },
      });
      expect(JSON.parse(said)).toMatchObject({ error: { code: -32_602 } });
      expect(asked).toStrictEqual([]);
      expect(lines).toStrictEqual([]);
    }
  );

  it("refuses a resource, a prompt or any other method", async () => {
    const { post } = await open(nothing);
    for (const method of ["resources/list", "prompts/list", "sql", "tools"]) {
      // oxlint-disable-next-line no-await-in-loop -- one door, in order
      const { said } = await post({ ...list, method });
      expect(JSON.parse(said)).toMatchObject({ error: { code: -32_601 } });
    }
  });

  it("says which filter is wrong, and asks the database nothing", async () => {
    const { asked, call, lines } = await open(nothing);
    const { answer } = await call({ from: "secret-day", table: "people" });
    expect(answer.isError).toBeTruthy();
    const said = JSON.stringify(answer);
    expect(said).toContain("invalid_arguments");
    expect(said).toContain("2026-12-31");
    expect(said).not.toMatch(/secret-day|people/u);
    expect(asked).toStrictEqual([]);
    expect(lines).toMatchObject([{ outcome: "invalid" }]);
    expect(JSON.stringify(lines)).not.toMatch(/secret-day|people/u);
  });

  it.each<[ReadProblem, string]>([
    ["account", "unavailable"],
    ["busy", "busy"],
    ["too_slow", "too_slow"],
    ["unavailable", "unavailable"],
  ])("says %s by its kind, and logs which it was", async (problem, error) => {
    const { call, lines } = await open(async () => {
      throw new ReadError(problem, "42501");
    });
    const { answer } = await call({});
    expect(answer.isError).toBeTruthy();
    const said = JSON.stringify(answer);
    expect(said).toContain(String.raw`\"error\":\"${error}\"`);
    expect(said).not.toContain("42501");
    expect(lines).toMatchObject([{ code: "42501", outcome: problem }]);
  });

  it("logs nothing of what was read, also when the clock has the same digits", async () => {
    const at = "2027-01-02T02:40:32.340Z";
    vi.useFakeTimers({ now: new Date(at), toFake: ["Date"] });
    const { call, lines } = await open(async () => ({
      more: false,
      rows: [["340.25"]],
    }));
    const { answer } = await call({});
    expect(JSON.stringify(answer)).toContain("340.25");
    expect(lines).toMatchObject([{ at, outcome: "complete" }]);
    expect(besidesTheClock(lines)).not.toContain("340");
  });

  it("keeps an error it didn't expect out of the answer and the log", async () => {
    const { call, lines } = await open(async () => {
      throw new Error("SELECT secret FROM db.internal");
    });
    const { answer } = await call({});
    expect(answer.isError).toBeTruthy();
    expect(lines).toMatchObject([{ outcome: "unavailable" }]);
    expect(JSON.stringify([answer, lines])).not.toMatch(/secret|internal/u);
  });
});

describe("the search of the log for what was read", () => {
  const line: Logged = {
    at: "2027-01-02T02:40:32.340Z",
    ms: 340,
    outcome: "complete",
    report: "list_regions",
    source: "Fruit shop",
  };

  it.each([
    ["a field it has", { report: "340.25" }],
    ["a field that may be left out", { code: "340" }],
    ["a field that came later", { read: [["340.25"]] }],
  ])("finds it in %s", (_, more) => {
    expect(besidesTheClock([line])).not.toContain("340");
    expect(besidesTheClock([line, { ...line, ...more }])).toContain("340");
  });

  it.each([
    ["the time", { at: "340.25" }],
    ["the time, before one", { at: `340.25 ${line.at}` }],
    ["the time, after one", { at: `${line.at} 340.25` }],
    ["the duration", { ms: 340.25 }],
    ["the duration, below zero", { ms: -340 }],
  ])("takes nothing else for %s", (_, more) => {
    expect(() => besidesTheClock([line, { ...line, ...more }])).toThrow(
      "Not a"
    );
  });
});

describe("a database that doesn't answer", () => {
  it("is given up in the report's time, with no more readings than it takes at once", async () => {
    const fake = await fakePostgres();
    const { port = 0 } = fake.connection;
    const database = new ReportDatabase(
      addressOf(`postgres://a:b@127.0.0.1:${port}/shop?sslmode=disable`),
      catalog
    );
    const [report] = catalog.reports;
    const began = performance.now();
    const all = await Promise.allSettled(
      Array.from(
        { length: AT_ONCE + 1 },
        async () => await database.read(report!, new Map())
      )
    );
    expect(performance.now() - began).toBeLessThan(4000);
    const why = all.map((one) =>
      one.status === "rejected" && one.reason instanceof ReadError
        ? one.reason.problem
        : "read"
    );
    expect(why.slice(0, AT_ONCE)).toStrictEqual(
      Array.from({ length: AT_ONCE }, () => "too_slow")
    );
    expect(why.at(-1)).toBe("busy");
    await expect.poll(() => fake.open.length).toBe(0);
    await database.close();
    await fake.close();
  });
});

const refusal = async (env: NodeJS.ProcessEnv): Promise<string> => {
  try {
    const running = await startReports(env, () => {});
    await running.close();
    return "started";
  } catch (error) {
    return String(error);
  }
};

describe("starting the report service", () => {
  const folder = (o: Record<string, string> = {}): string => {
    const at = path.join(testDir("reports-"), "private");
    mkdirSync(at);
    const files = {
      "database-url":
        "postgres://reader:hunter2@127.0.0.1:9/shop?sslmode=disable",
      "reports.json": JSON.stringify(FILE),
      token: `${TOKEN}\n`,
      ...o,
    };
    for (const [name, words] of Object.entries(files)) {
      if (words !== "") {
        writeFileSync(path.join(at, name), words);
      }
    }
    return at;
  };

  it.each<[string, Record<string, string>, string]>([
    ["no catalog", { "reports.json": "" }, "reports.json can't be read"],
    ["a broken catalog", { "reports.json": "{" }, "reports.json is not JSON"],
    [
      "a catalog with a statement",
      { "reports.json": '{"sql":"x"}' },
      'reports.json: The catalog has an unknown field: "sql"',
    ],
    ["no token", { token: "" }, "token can't be read"],
    ["a short token", { token: "hunter2-hunter2" }, "token must have 32"],
    ["a token of two words", { token: `${TOKEN} x` }, "token must have 32"],
    ["no address", { "database-url": "" }, "database-url can't be read"],
    [
      "half an address",
      { "database-url": "postgres://reader:hunter2@db.internal" },
      "database-url must be written as",
    ],
    ["a database that isn't there", {}, "doesn't answer"],
  ])("refuses %s, and repeats no secret", async (_, files, why) => {
    const said = await refusal({
      PLIK_REPORTS_DIR: folder(files),
      PLIK_REPORTS_PORT: "0",
    });
    expect(said).toContain(why);
    expect(said).not.toMatch(/hunter2|db\.internal|127\.0\.0\.1|fixture/u);
  });

  it("refuses the environment of a chat server, and a folder it can't be sure of", async () => {
    const PLIK_REPORTS_DIR = folder();
    for (const name of ["TUCANO_DATABASE_URL", "TUCANO_INSTALLATION_ID"]) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      const said = await refusal({ PLIK_REPORTS_DIR, [name]: "hunter2" });
      expect(said).toContain(`${name} set`);
      expect(said).not.toContain("hunter2");
    }
    await expect(refusal({})).resolves.toContain("whole path");
    await expect(refusal({ PLIK_REPORTS_DIR: "." })).resolves.toContain(
      "whole path"
    );
    await expect(
      refusal({ PLIK_REPORTS_DIR, PLIK_REPORTS_PORT: "all" })
    ).resolves.toContain("must be a port");
  });

  it("listens to this computer alone unless told otherwise, empty settings included", () => {
    const usual = { host: "127.0.0.1", port: 7337 };
    expect(placeOf({})).toStrictEqual(usual);
    expect(
      placeOf({ PLIK_REPORTS_HOST: "", PLIK_REPORTS_PORT: "" })
    ).toStrictEqual(usual);
    expect(
      placeOf({ PLIK_REPORTS_HOST: "0.0.0.0", PLIK_REPORTS_PORT: "8080" })
    ).toStrictEqual({ host: "0.0.0.0", port: 8080 });
  });

  it("forgets what pg would read by itself, and nothing else", () => {
    const env = { PATH: "/bin", PGHOST: "db.internal", PGOPTIONS: "-c x=y" };
    forgetOthers(env);
    expect(env).toStrictEqual({ PATH: "/bin" });
  });
});
