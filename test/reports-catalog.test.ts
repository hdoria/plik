// The report service's own rules, with no database (docs/report-database.md):
// what its owner may write down, what a question may fill in, the statement
// that comes out and how the answer says that something is missing.
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, test } from "vitest";

import { readsOnly } from "../src/core/remote-mcp/reads";
import { TOOL_LIMITS } from "../src/core/remote-mcp/session";
import { addressOf } from "../src/reports/address";
import { ANSWER, answerOf } from "../src/reports/answer";
import {
  CALCULATIONS,
  CATALOG_LIMITS,
  catalogOf,
  COMPARISONS,
  toolOf,
  TYPES,
} from "../src/reports/catalog";
import type { Report } from "../src/reports/catalog";
import { CELL, givenOf, statementOf } from "../src/reports/statement";
import { objectOf } from "../src/server/cloud-config";
import { SERVICE_LIMITS } from "../src/shared/agent-service-tools";

const SALES = {
  columns: ["region"],
  description: "Orders and revenue by region.",
  filters: [
    {
      column: "sold_on",
      compare: "at_least",
      description: "First day.",
      name: "from",
      required: true,
      type: "date",
    },
    {
      column: "region",
      compare: "equals",
      description: "One region.",
      name: "region",
      type: "text",
      values: ["North", "South"],
    },
  ],
  name: "get_sales_by_region",
  order: [{ by: "revenue", descending: true }],
  totals: [
    { as: "orders", calculate: "count" },
    { as: "revenue", calculate: "sum", column: "amount" },
  ],
  view: "reporting.sales",
};
const [FROM, REGION] = SALES.filters;
const ONE = { reports: [SALES], source: "Fruit shop" };

const reportOf = (o: Record<string, unknown> = {}): Report => {
  const [report] = catalogOf({
    reports: [{ ...SALES, ...o }],
    source: "Fruit shop",
  }).reports;
  if (report === undefined) {
    throw new Error("No report");
  }
  return report;
};

// One filter of this type, called "it".
const typed = (type: string): Report =>
  reportOf({
    filters: [
      {
        column: "c",
        compare: "equals",
        description: "It.",
        name: "it",
        type,
      },
    ],
  });

const filled = (report: Report, sent: Record<string, unknown>) => {
  const asked = givenOf(report, sent);
  if ("problems" in asked) {
    throw new Error(JSON.stringify(asked.problems));
  }
  return asked.given;
};

describe("the catalog of reports", () => {
  it("takes a report, and offers it as a tool that only reads", () => {
    const catalog = catalogOf(ONE);
    expect(catalog).toMatchObject({
      reports: [{ name: SALES.name, rows: CATALOG_LIMITS.rowsUnsaid }],
      seconds: CATALOG_LIMITS.secondsUnsaid,
      source: "Fruit shop",
    });
    const tool = toolOf(reportOf());
    expect(readsOnly(tool)).toBeTruthy();
    expect(tool.description).toContain("region, orders, revenue");
    expect(tool.inputSchema).toMatchObject({
      additionalProperties: false,
      properties: {
        from: { description: "First day.", format: "date", type: "string" },
        region: { enum: ["North", "South"], type: "string" },
      },
      required: ["from"],
    });
  });

  it("says nothing of the view, its columns' filters or the account in a tool", () => {
    const said = JSON.stringify(toolOf(reportOf()));
    expect(said).not.toMatch(/reporting|sold_on|amount/u);
  });

  it.each([
    ["nothing", undefined, "The catalog must be an object"],
    ["no report", { ...ONE, reports: [] }, "reports must be a list of 1"],
    ["a field it doesn't know", { ...ONE, sql: "x" }, 'unknown field: "sql"'],
    ["the same report twice", { ...ONE, reports: [SALES, SALES] }, "twice"],
    ["more time than who asks waits", { ...ONE, seconds: 16 }, "seconds"],
    ["no time", { ...ONE, seconds: 0 }, "seconds"],
    ["a source of two lines", { ...ONE, source: "a\nb" }, "source"],
  ])("refuses a file with %s", (_, file, why) => {
    expect(() => catalogOf(file)).toThrow(why);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["a statement", { sql: "DELETE FROM sales" }, 'unknown field: "sql"'],
    ["a name that runs", { name: "run_query" }, "name"],
    ["a name that asks for SQL", { name: "get_sql" }, "name"],
    ["a name that changes", { name: "delete_sales" }, "name"],
    ["a name for a person", { name: "Get sales" }, "small letters"],
    ["a view without its schema", { view: "sales" }, "with its schema"],
    ["a statement as its view", { view: 'a.b" r; DROP TABLE x' }, "schema"],
    ["a view of PostgreSQL's", { view: "pg_catalog.pg_roles" }, "own"],
    ["one of its standard ones", { view: "information_schema.tables" }, "own"],
    ["a column that ends its quotes", { columns: ['a" FROM b'] }, "column"],
    ["a column with a line", { columns: ["a\nb"] }, "column"],
    ["nothing to show", { columns: [], totals: [] }, "columns"],
    ["the same column twice", { columns: ["a", "a"] }, "twice"],
    ["a total named as a column", { columns: ["orders"] }, "twice"],
    ["too many rows", { rows: 201 }, "rows"],
    ["half a row", { rows: 1.5 }, "rows"],
    ["an order nobody sees", { order: [{ by: "amount" }] }, "order"],
    ["a sum of nothing", { totals: [{ as: "a", calculate: "sum" }] }, "count"],
    [
      "a calculation it doesn't know",
      { totals: [{ as: "a", calculate: "pg_sleep", column: "b" }] },
      "calculate",
    ],
    ["no description", { description: " " }, "description"],
    ["a filter twice", { filters: [FROM, FROM] }, "twice"],
    [
      "a comparison it doesn't know",
      { filters: [{ ...FROM, compare: "= 1 OR" }] },
      "compare",
    ],
    ["a type it doesn't know", { filters: [{ ...FROM, type: "sql" }] }, "type"],
    [
      "a misspelled field of a filter",
      { filters: [{ ...FROM, require: true }] },
      'unknown field: "require"',
    ],
    [
      "required as a word",
      { filters: [{ ...FROM, required: "yes" }] },
      "true or false",
    ],
    [
      "a filter the server uses for pages",
      { filters: [{ ...FROM, name: "cursor" }] },
      "cursor",
    ],
    [
      "a date that contains",
      { filters: [{ ...FROM, compare: "contains" }] },
      "type must be text",
    ],
    [
      "a yes or no above another",
      { filters: [{ ...FROM, compare: "above", type: "boolean" }] },
      "equals",
    ],
    [
      "a list of dates",
      { filters: [{ ...FROM, values: ["2026-01-01"] }] },
      "text",
    ],
    [
      "more than an agent can be shown",
      {
        filters: Array.from({ length: 10 }, (_, i) => ({
          ...REGION,
          name: `f${i}`,
          values: Array.from({ length: 50 }, (_v, j) => `value number ${j}`),
        })),
      },
      "too much",
    ],
  ])("refuses a report with %s, and says where", (_, change, why) => {
    expect(() => reportOf(change)).toThrow(why);
    expect(() => reportOf(change)).toThrow(/^reports(?:\[0\])?/u);
  });

  it("keeps its largest report within what the chat server takes of a tool", () => {
    const tool = toolOf(
      reportOf({ description: "x".repeat(CATALOG_LIMITS.about) })
    );
    expect(tool.description.length).toBeLessThan(TOOL_LIMITS.description);
    expect(CATALOG_LIMITS.schema).toBeLessThan(TOOL_LIMITS.schemaBytes);
    expect(
      CATALOG_LIMITS.schema + TOOL_LIMITS.description + 500
    ).toBeLessThanOrEqual(SERVICE_LIMITS.said);
  });
});

describe("what a question fills in", () => {
  it.each<[string, unknown, unknown]>([
    ["boolean", false, false],
    ["date", "2028-02-29", "2028-02-29"],
    ["integer", -7, "-7"],
    ["integer", "9007199254740993", "9007199254740993"],
    ["number", 1.5, "1.5"],
    ["number", "12345678901234567890.25", "12345678901234567890.25"],
    ["text", "'; DROP TABLE sales; --", "'; DROP TABLE sales; --"],
    ["text", "", ""],
    ["time", "2026-12-31T23:59:59.5-03:00", "2026-12-31T23:59:59.5-03:00"],
  ])("takes a %s: %j", (type, sent, kept) => {
    expect(filled(typed(type), { it: sent }).get("it")).toBe(kept);
  });

  it.each<[string, unknown]>([
    ["boolean", "true"],
    ["date", "2027-02-29"],
    ["date", "31/12/2026"],
    ["date", "0000-01-01"],
    ["date", "infinity"],
    ["integer", 1.5],
    ["integer", "1e3"],
    ["integer", 2 ** 60],
    ["number", "NaN"],
    ["number", Number.NaN],
    ["text", 7],
    ["text", "x".repeat(201)],
    ["text", "a\0b"],
    ["text", "half \uD83C"],
    ["text", ["a"]],
    ["time", "2026-02-30T10:00:00Z"],
    ["time", "2026-12-31T10:00:00"],
    ["time", "now"],
  ])("refuses as a %s: %j", (type, sent) => {
    const asked = givenOf(typed(type), { it: sent });
    expect(asked).toMatchObject({ problems: [{ filter: "it" }] });
  });

  it("repeats nothing of what it refuses", () => {
    const sent = "secret-".repeat(40);
    for (const type of TYPES) {
      const said = JSON.stringify(
        givenOf(typed(type), { it: sent, [sent]: sent })
      );
      expect(said).toContain("problems");
      expect(said).not.toContain("secret");
    }
  });

  it("says each filter that is missing, unknown or outside its list", () => {
    const report = reportOf();
    expect(givenOf(report, { constructor: 1, region: "West" })).toStrictEqual({
      problems: [
        { expected: "only these: from, region", filter: "(unknown)" },
        { expected: "a date written as 2026-12-31", filter: "from" },
        { expected: "one of: North, South", filter: "region" },
      ],
    });
    // A filter somebody may leave out, left out in either way.
    for (const more of [{}, { region: null }]) {
      expect([
        ...filled(report, { from: "2026-01-01", ...more }).keys(),
      ]).toStrictEqual(["from"]);
    }
  });
});

describe("the statement", () => {
  it("has the catalog's words, with what was sent beside it", () => {
    const report = reportOf();
    const given = filled(report, { from: "2026-01-01", region: "North" });
    const { text, values } = statementOf(report, given, 51);
    expect(values).toStrictEqual(["2026-01-01", "North", 51]);
    expect(text).toBe(
      [
        `SELECT pg_catalog.left((r."region")::pg_catalog.text, ${CELL + 1}), pg_catalog.left((pg_catalog.count(*))::pg_catalog.text, ${CELL + 1}), pg_catalog.left((pg_catalog.sum(r."amount"))::pg_catalog.text, ${CELL + 1})`,
        'FROM "reporting"."sales" AS r',
        'WHERE r."sold_on" >= $1::pg_catalog.date AND r."region" = $2::pg_catalog.text',
        'GROUP BY r."region"',
        'ORDER BY pg_catalog.sum(r."amount") DESC NULLS LAST',
        "LIMIT $3::pg_catalog.int8",
      ].join("\n")
    );
  });

  // No sending of anything, however it is written, changes one letter of it.
  it("is the same whatever is sent", () => {
    const report = reportOf({
      filters: TYPES.flatMap((type) =>
        COMPARISONS.filter(
          (compare) =>
            (type === "text" || compare !== "contains") &&
            (type !== "boolean" || compare === "equals")
        ).map((compare, i) => ({
          column: "c",
          compare,
          description: "It.",
          name: `${type}_${i}`,
          type,
        }))
      ).slice(0, 10),
      totals: CALCULATIONS.map((calculate) => ({
        as: calculate,
        calculate,
        column: "amount",
      })),
      order: [],
    });
    const names = report.filters.map((f) => f.name);
    const hostile = ["'; DROP TABLE x; --", "$1", '" OR 1=1 --', "\\"];
    const texts = hostile.map(
      (value) =>
        statementOf(report, new Map(names.map((n) => [n, value])), 2).text
    );
    expect(new Set(texts).size).toBe(1);
    expect(texts[0]).not.toMatch(/;|--|DROP|OR 1/u);
  });
});

describe("the answer", () => {
  const from = {
    at: new Date("2026-12-31T12:00:00Z"),
    report: reportOf(),
    source: "Fruit shop",
  };
  const told = (found: Parameters<typeof answerOf>[1]) => {
    const { outcome, text } = answerOf(from, found);
    expect(text.length).toBeLessThanOrEqual(ANSWER);
    const said: unknown = JSON.parse(text);
    return { outcome, said: objectOf(said) };
  };

  it("says where and when it was read, and that it is all there", () => {
    expect(
      told({ more: false, rows: [["North", "3", "12.50"]] })
    ).toStrictEqual({
      outcome: "complete",
      said: {
        columns: ["region", "orders", "revenue"],
        data: [["North", "3", "12.50"]],
        readAt: "2026-12-31T12:00:00.000Z",
        report: SALES.name,
        result: "complete",
        rows: 1,
        source: "Fruit shop",
      },
    });
  });

  it("says that nothing matched, which is no failure", () => {
    const { outcome, said } = told({ more: false, rows: [] });
    expect(outcome).toBe("empty");
    expect(said).toMatchObject({ result: "empty" });
    expect(said).not.toHaveProperty("data");
  });

  it("says that there is more, for the rows left in the database and for the ones that don't fit", () => {
    const row = ["North", "3", "12.50"];
    const one = told({ more: true, rows: [row] });
    expect(one).toMatchObject({
      outcome: "cut",
      said: { data: [row], result: "cut", rows: 1 },
    });
    expect(one.said.missing).toContain("More rows matched than are here");
    const long = Array.from({ length: 200 }, () => ["x".repeat(90), "1", "2"]);
    const { outcome, said } = told({ more: false, rows: long });
    expect(outcome).toBe("cut");
    expect(said.rows).toBeGreaterThan(50);
    expect(said.data).toHaveLength(Number(said.rows));
  });

  it("shortens a long text and says so, and never half a character", () => {
    const { outcome, said } = told({
      more: false,
      rows: [["x".repeat(CELL + 1), null, "🍐".repeat(CELL)]],
    });
    expect(outcome).toBe("complete");
    expect(said.shortened).toContain("was longer");
    expect(said.data).toStrictEqual([
      [`${"x".repeat(CELL)}…`, null, `${"🍐".repeat(CELL / 2)}…`],
    ]);
  });

  it("says so when not even one row fits", () => {
    const wide = Array.from({ length: 20 }, () => "\u0001".repeat(CELL));
    const { outcome, said } = told({ more: false, rows: [wide] });
    expect(outcome).toBe("cut");
    expect(said).toMatchObject({ data: [], rows: 0 });
    expect(said.missing).toContain("not even one row");
  });

  it("fits what the chat server gives to the model, which then cuts nothing", () => {
    expect(ANSWER).toBeLessThan(SERVICE_LIMITS.said);
  });
});

describe("the database's address", () => {
  it("is read whole, with a certificate that is checked unless it says otherwise", () => {
    expect(addressOf("postgres://a%40b:p%2Fw@[::1]/shop\n")).toStrictEqual({
      database: "shop",
      host: "::1",
      password: "p/w",
      port: 5432,
      ssl: { rejectUnauthorized: true },
      user: "a@b",
    });
    expect(
      addressOf("postgresql://a:b@db.example:6432/shop?sslmode=disable", "CA")
    ).toMatchObject({ port: 6432, ssl: false });
    expect(addressOf("postgres://a:b@db.example/shop", "CA").ssl).toStrictEqual(
      { ca: "CA", rejectUnauthorized: true }
    );
  });

  // What is missing would be filled in from PGHOST, PGUSER and the like.
  it.each([
    "",
    "db.example",
    "https://a:hunter2@db.example/shop",
    "postgres://a:hunter2@db.example",
    "postgres://a:hunter2@db.example/",
    "postgres://a@db.example/shop",
    "postgres://:hunter2@db.example/shop",
    "postgres:///shop",
    "postgres://a:hunter2@db.example/shop?sslmode=no-verify",
    "postgres://a:hunter2@db.example/shop?sslmode=require",
    "postgres://a:hunter2@db.example/shop?options=-c%20x",
    "postgres://a:%E0%A4@db.example/shop",
  ])("refuses %j and repeats none of it", (text) => {
    expect(() => addressOf(text)).toThrow(/^(?:must be written|takes only)/u);
    expect(() => addressOf(text)).not.toThrow(/hunter2|db\.example/u);
  });
});

test("takes the example of its documentation", () => {
  const guide = readFileSync(
    path.join(import.meta.dirname, "..", "docs", "report-database.md"),
    "utf-8"
  );
  const example = /```json\n(?<json>.*?)```/su.exec(guide)?.groups?.json ?? "";
  const { reports, source } = catalogOf(JSON.parse(example));
  expect(source).toBe("Fruit shop");
  expect(reports.map(toolOf)).toMatchObject([
    { inputSchema: { required: ["from"] }, name: "get_sales_by_region" },
  ]);
});
