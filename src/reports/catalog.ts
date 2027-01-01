// What the report service can answer (docs/report-database.md): the reports
// written down by whoever runs the database, each over one view. There is no
// SQL in the file. It names columns and says which values a question may fill
// in, so a question has no place to write a statement, a table or a column.
import { readsOnly } from "../core/remote-mcp/reads";

export const CATALOG_LIMITS = {
  // Characters of a report's description, and of a filter's.
  about: 600,
  columns: 20,
  filters: 10,
  hint: 200,
  reports: 100,
  rows: 200,
  rowsUnsaid: 50,
  // The server that asks waits 20 seconds for everything, the connection included.
  seconds: 15,
  secondsUnsaid: 10,
  // What a tool's arguments may take, so that an agent is shown all of them.
  schema: 6000,
  value: 100,
  values: 50,
} as const;

export const TYPES = [
  "boolean",
  "date",
  "integer",
  "number",
  "text",
  "time",
] as const;
export type FilterType = (typeof TYPES)[number];
export const COMPARISONS = [
  "above",
  "at_least",
  "at_most",
  "below",
  "contains",
  "equals",
] as const;
export type Comparison = (typeof COMPARISONS)[number];
export const CALCULATIONS = ["average", "count", "max", "min", "sum"] as const;
export type Calculation = (typeof CALCULATIONS)[number];

export interface Filter {
  column: string;
  compare: Comparison;
  description: string;
  name: string;
  required: boolean;
  type: FilterType;
  // The only texts it takes, when it says them.
  values?: string[];
}
export interface Total {
  as: string;
  calculate: Calculation;
  // Unset: the rows themselves are counted.
  column?: string;
}
export interface Order {
  by: string;
  descending: boolean;
}
export interface Report {
  columns: string[];
  description: string;
  filters: Filter[];
  name: string;
  order: Order[];
  rows: number;
  totals: Total[];
  view: { name: string; schema: string };
}
export interface Catalog {
  reports: Report[];
  // For each report, the database's work included.
  seconds: number;
  // What every answer says it comes from.
  source: string;
}

// Says where the file is wrong. It repeats nothing but a field's name.
export class CatalogError extends Error {
  override name = "CatalogError";
}

const wrong = (at: string, why: string): never => {
  throw new CatalogError(`${at} ${why}`);
};

type Fields = Record<string, unknown>;

function fieldsOf(v: unknown, at: string, known: readonly string[]): Fields {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    return wrong(at, "must be an object");
  }
  // A misspelled "required" would otherwise be a filter nobody has to fill in.
  const extra = Object.keys(v).find((key) => !known.includes(key));
  if (extra !== undefined) {
    wrong(at, `has an unknown field: ${JSON.stringify(extra.slice(0, 40))}`);
  }
  return { ...v };
}

const HIDDEN = /[\p{Cc}\p{Cf}\p{Surrogate}]/u;

function textOf(v: unknown, at: string, most: number): string {
  const text = typeof v === "string" ? v.trim() : "";
  return text === "" || text.length > most || HIDDEN.test(text)
    ? wrong(at, `must be a text of 1 to ${most} characters, in one line`)
    : text;
}

// A name as the database has it. It is always written between double quotes,
// which it can't hold, so it never ends early.
const NAME = /^[^"\p{Cc}\p{Surrogate}]{1,63}$/u;
function columnOf(v: unknown, at: string): string {
  return typeof v === "string" && NAME.test(v)
    ? v
    : wrong(at, "must be a column's name, as the database has it");
}

const VIEW = /^(?<schema>[^".\p{Cc}]{1,63})\.(?<name>[^".\p{Cc}]{1,63})$/u;
function viewOf(v: unknown, at: string): Report["view"] {
  const { name = "", schema = "" } =
    (typeof v === "string" ? VIEW.exec(v) : null)?.groups ?? {};
  if (name === "") {
    return wrong(at, "must be a view with its schema, like reporting.sales");
  }
  return schema.startsWith("pg_") || schema === "information_schema"
    ? wrong(at, "is in a schema of PostgreSQL's own")
    : { name, schema };
}

function wholeOf(
  v: unknown,
  at: string,
  { most, unsaid }: { most: number; unsaid: number }
): number {
  const n = v === undefined ? unsaid : v;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= most
    ? n
    : wrong(at, `must be a whole number from 1 to ${most}`);
}

function flagOf(v: unknown, at: string): boolean {
  return v === undefined || typeof v === "boolean"
    ? v === true
    : wrong(at, "must be true or false");
}

function oneOf<T extends string>(v: unknown, at: string, all: readonly T[]): T {
  return (
    all.find((one) => one === v) ??
    wrong(at, `must be one of ${all.join(", ")}`)
  );
}

function listOf<T>(
  v: unknown,
  at: string,
  {
    each,
    least = 0,
    most,
  }: {
    each: (item: unknown, at: string) => T;
    least?: number;
    most: number;
  }
): T[] {
  const list: unknown = v ?? [];
  return Array.isArray(list) && list.length >= least && list.length <= most
    ? list.map((item: unknown, i) => each(item, `${at}[${i}]`))
    : wrong(at, `must be a list of ${least} to ${most}`);
}

function apart(names: readonly string[], at: string): void {
  if (new Set(names).size !== names.length) {
    wrong(at, "has the same name twice");
  }
}

// What a question calls a filter, and an agent a report.
const SAID = /^[a-z][a-z0-9_]{0,63}$/u;
const saidOf = (v: unknown, at: string): string =>
  typeof v === "string" && SAID.test(v)
    ? v
    : wrong(at, "must be small letters, digits and _, starting with a letter");

function filterOf(v: unknown, at: string): Filter {
  const f = fieldsOf(v, at, [
    "column",
    "compare",
    "description",
    "name",
    "required",
    "type",
    "values",
  ]);
  const type = oneOf(f.type, `${at}.type`, TYPES);
  const compare = oneOf(f.compare, `${at}.compare`, COMPARISONS);
  if (compare === "contains" && type !== "text") {
    wrong(`${at}.compare`, "looks for a text, so its type must be text");
  }
  if (compare !== "equals" && type === "boolean") {
    wrong(`${at}.compare`, "must be equals for a true or false");
  }
  const name = saidOf(f.name, `${at}.name`);
  // The server that asks gives this one a meaning of its own: the next page.
  if (name === "cursor") {
    wrong(`${at}.name`, "can't be cursor");
  }
  if (f.values !== undefined && type !== "text") {
    wrong(`${at}.values`, "are for a filter of type text");
  }
  return {
    column: columnOf(f.column, `${at}.column`),
    compare,
    description: textOf(
      f.description,
      `${at}.description`,
      CATALOG_LIMITS.hint
    ),
    name,
    required: flagOf(f.required, `${at}.required`),
    type,
    ...(f.values === undefined
      ? {}
      : {
          values: listOf(f.values, `${at}.values`, {
            each: (item, where) => textOf(item, where, CATALOG_LIMITS.value),
            least: 1,
            most: CATALOG_LIMITS.values,
          }),
        }),
  };
}

function totalOf(v: unknown, at: string): Total {
  const t = fieldsOf(v, at, ["as", "calculate", "column"]);
  const calculate = oneOf(t.calculate, `${at}.calculate`, CALCULATIONS);
  if (t.column === undefined && calculate !== "count") {
    wrong(`${at}.column`, "is missing: only count works without one");
  }
  return {
    as: columnOf(t.as, `${at}.as`),
    calculate,
    ...(t.column === undefined
      ? {}
      : { column: columnOf(t.column, `${at}.column`) }),
  };
}

// The tool an agent sees: what the report is, and what it may fill in.
export interface ReportTool {
  annotations: {
    destructiveHint: false;
    openWorldHint: false;
    readOnlyHint: true;
  };
  description: string;
  inputSchema: {
    additionalProperties: false;
    properties: Record<string, object>;
    required: string[];
    type: "object";
  };
  name: string;
}

export const headsOf = ({ columns, totals }: Report): string[] => [
  ...columns,
  ...totals.map((t) => t.as),
];

const SCHEMA: Record<FilterType, object> = {
  boolean: { type: "boolean" },
  date: { format: "date", type: "string" },
  integer: { type: "integer" },
  number: { type: "number" },
  text: { maxLength: 200, type: "string" },
  time: { format: "date-time", type: "string" },
};

export function toolOf(report: Report): ReportTool {
  const { description, filters, name, rows } = report;
  return {
    annotations: {
      destructiveHint: false,
      openWorldHint: false,
      readOnlyHint: true,
    },
    description: `${description} Gives up to ${rows} rows, and says when nothing matched or there is more. Columns: ${headsOf(report).join(", ")}.`,
    inputSchema: {
      additionalProperties: false,
      properties: Object.fromEntries(
        filters.map((f) => [
          f.name,
          {
            ...SCHEMA[f.type],
            description: f.description,
            ...(f.values === undefined ? {} : { enum: f.values }),
          },
        ])
      ),
      required: filters.filter((f) => f.required).map((f) => f.name),
      type: "object",
    },
    name,
  };
}

function reportOf(v: unknown, at: string): Report {
  const r = fieldsOf(v, at, [
    "columns",
    "description",
    "filters",
    "name",
    "order",
    "rows",
    "totals",
    "view",
  ]);
  const totals = listOf(r.totals, `${at}.totals`, {
    each: totalOf,
    most: CATALOG_LIMITS.columns,
  });
  const report: Report = {
    columns: listOf(r.columns, `${at}.columns`, {
      each: columnOf,
      least: totals.length === 0 ? 1 : 0,
      most: CATALOG_LIMITS.columns - totals.length,
    }),
    description: textOf(
      r.description,
      `${at}.description`,
      CATALOG_LIMITS.about
    ),
    filters: listOf(r.filters, `${at}.filters`, {
      each: filterOf,
      most: CATALOG_LIMITS.filters,
    }),
    name: saidOf(r.name, `${at}.name`),
    order: listOf(r.order, `${at}.order`, {
      each: (item, where) => {
        const o = fieldsOf(item, where, ["by", "descending"]);
        return {
          by: columnOf(o.by, `${where}.by`),
          descending: flagOf(o.descending, `${where}.descending`),
        };
      },
      most: CATALOG_LIMITS.columns,
    }),
    rows: wholeOf(r.rows, `${at}.rows`, {
      most: CATALOG_LIMITS.rows,
      unsaid: CATALOG_LIMITS.rowsUnsaid,
    }),
    totals,
    view: viewOf(r.view, `${at}.view`),
  };
  const heads = headsOf(report);
  apart(heads, `${at}.columns`);
  apart(
    report.filters.map((f) => f.name),
    `${at}.filters`
  );
  if (report.order.some((o) => !heads.includes(o.by))) {
    wrong(`${at}.order`, "is by something the report doesn't show");
  }
  const tool = toolOf(report);
  // The server that asks decides by the name too: one that says it changes
  // something would wait for a person's approval, and never be read.
  if (!readsOnly(tool)) {
    wrong(
      `${at}.name`,
      "doesn't say that it only reads: start it with list_, get_, count_ or find_, and leave out words such as run, sql, send or delete"
    );
  }
  if (JSON.stringify(tool.inputSchema).length > CATALOG_LIMITS.schema) {
    wrong(`${at}.filters`, "take too much to say: shorten what describes them");
  }
  return report;
}

// The whole file, or a CatalogError with the first thing wrong in it.
export function catalogOf(input: unknown): Catalog {
  const c = fieldsOf(input, "The catalog", ["reports", "seconds", "source"]);
  const reports = listOf(c.reports, "reports", {
    each: reportOf,
    least: 1,
    most: CATALOG_LIMITS.reports,
  });
  apart(
    reports.map((r) => r.name),
    "reports"
  );
  return {
    reports,
    seconds: wholeOf(c.seconds, "seconds", {
      most: CATALOG_LIMITS.seconds,
      unsaid: CATALOG_LIMITS.secondsUnsaid,
    }),
    source: textOf(c.source, "source", 80),
  };
}
