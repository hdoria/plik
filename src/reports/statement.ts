// One reading of a report, as the database gets it. Its words come from the
// catalog and from the lists below; what a question sent goes beside them as
// values, each with its type. The answer's size is part of it: so many rows,
// and so much of each cell, before anything leaves the database.
import type {
  Calculation,
  Comparison,
  Filter,
  FilterType,
  Report,
} from "./catalog";

export const CELL = 500;

export type Value = boolean | string;
export type Given = ReadonlyMap<string, Value>;
// What is wrong with one filter, in words of this service's own.
export interface Problem {
  expected: string;
  filter: string;
}

const DAY = /^[1-9]\d{3}-\d{2}-\d{2}$/u;
const realDay = (day: string): boolean => {
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(day);
};
const TIME =
  /^(?<day>[1-9]\d{3}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/u;
const INTEGER = /^-?\d{1,18}$/u;
const NUMBER = /^-?\d{1,30}(?:\.\d{1,15})?$/u;
const LONGEST = 200;

const TAKES: Record<
  FilterType,
  { as: string; expected: string; read: (v: unknown) => Value | undefined }
> = {
  boolean: {
    as: "bool",
    expected: "true or false",
    read: (v) => (typeof v === "boolean" ? v : undefined),
  },
  date: {
    as: "date",
    expected: "a date written as 2026-12-31",
    read: (v) =>
      typeof v === "string" && DAY.test(v) && realDay(v) ? v : undefined,
  },
  integer: {
    as: "int8",
    expected: "a whole number",
    read: (v) => {
      const said = Number.isSafeInteger(v) ? String(v) : v;
      return typeof said === "string" && INTEGER.test(said) ? said : undefined;
    },
  },
  number: {
    as: "numeric",
    expected: "a number, with a point for decimals",
    read: (v) => {
      if (typeof v === "number") {
        return Number.isFinite(v) ? String(v) : undefined;
      }
      return typeof v === "string" && NUMBER.test(v) ? v : undefined;
    },
  },
  text: {
    as: "text",
    expected: `a text of up to ${LONGEST} characters`,
    read: (v) =>
      typeof v === "string" &&
      v.length <= LONGEST &&
      !/[\0\p{Surrogate}]/u.test(v)
        ? v
        : undefined,
  },
  time: {
    as: "timestamptz",
    expected: "a time written as 2026-12-31T18:00:00Z",
    read: (v) =>
      typeof v === "string" && realDay(TIME.exec(v)?.groups?.day ?? "")
        ? v
        : undefined,
  },
};

// The values of a question, or what is wrong with them. It never repeats one.
export function givenOf(
  { filters }: Report,
  sent: Record<string, unknown>
): { given: Given } | { problems: Problem[] } {
  const given = new Map<string, Value>();
  const problems: Problem[] = [];
  if (Object.keys(sent).some((key) => !filters.some((f) => f.name === key))) {
    const names = filters.map((f) => f.name).join(", ");
    problems.push({
      expected: names === "" ? "no filters" : `only these: ${names}`,
      filter: "(unknown)",
    });
  }
  for (const f of filters) {
    const v = Object.hasOwn(sent, f.name) ? sent[f.name] : undefined;
    // Nothing said of a filter that may be left out, as some models put it.
    if (v === undefined || v === null) {
      if (f.required) {
        problems.push({ expected: TAKES[f.type].expected, filter: f.name });
      }
      continue;
    }
    const value = TAKES[f.type].read(v);
    if (value === undefined) {
      problems.push({ expected: TAKES[f.type].expected, filter: f.name });
    } else if (f.values?.includes(String(value)) === false) {
      problems.push({
        expected: `one of: ${f.values.join(", ")}`,
        filter: f.name,
      });
    } else {
      given.set(f.name, value);
    }
  }
  return problems.length === 0 ? { given } : { problems };
}

const column = (name: string): string => `r."${name}"`;

const COMPARES: Record<Comparison, (at: string, value: string) => string> = {
  above: (at, value) => `${at} > ${value}`,
  at_least: (at, value) => `${at} >= ${value}`,
  at_most: (at, value) => `${at} <= ${value}`,
  below: (at, value) => `${at} < ${value}`,
  contains: (at, value) =>
    `pg_catalog.strpos(pg_catalog.lower(${at}::pg_catalog.text), pg_catalog.lower(${value})) > 0`,
  equals: (at, value) => `${at} = ${value}`,
};
const CALCULATES: Record<Calculation, string> = {
  average: "avg",
  count: "count",
  max: "max",
  min: "min",
  sum: "sum",
};

export interface Statement {
  text: string;
  values: (Value | number | null)[];
}

// `given` has the filters to use, with null where only the statement itself is
// being tried. `rows`: how many to ask for.
export function statementOf(
  report: Report,
  given: ReadonlyMap<string, Value | null>,
  rows: number
): Statement {
  const { columns, filters, order, totals, view } = report;
  const values: Statement["values"] = [];
  const bound = (value: Value | number | null, as: string): string => {
    values.push(value);
    return `$${values.length}::pg_catalog.${as}`;
  };
  const shown = new Map<string, string>([
    ...columns.map((name) => [name, column(name)] as const),
    ...totals.map(
      (t) =>
        [
          t.as,
          `pg_catalog.${CALCULATES[t.calculate]}(${t.column === undefined ? "*" : column(t.column)})`,
        ] as const
    ),
  ]);
  const cells = [...shown.values()].map(
    (from) => `pg_catalog.left((${from})::pg_catalog.text, ${CELL + 1})`
  );
  // A total of everything is one row even over nothing: how many it is made of
  // tells them apart.
  if (columns.length === 0) {
    cells.push("pg_catalog.count(*)::pg_catalog.text");
  }
  const where = filters.flatMap((f: Filter) => {
    const value = given.get(f.name);
    return value === undefined
      ? []
      : [COMPARES[f.compare](column(f.column), bound(value, TAKES[f.type].as))];
  });
  const sorted = order.map(
    ({ by, descending }) =>
      `${shown.get(by) ?? column(by)} ${descending ? "DESC" : "ASC"} NULLS LAST`
  );
  return {
    text: [
      `SELECT ${cells.join(", ")}`,
      `FROM "${view.schema}"."${view.name}" AS r`,
      ...(where.length === 0 ? [] : [`WHERE ${where.join(" AND ")}`]),
      ...(totals.length === 0 || columns.length === 0
        ? []
        : [`GROUP BY ${columns.map(column).join(", ")}`]),
      ...(sorted.length === 0 ? [] : [`ORDER BY ${sorted.join(", ")}`]),
      `LIMIT ${bound(rows, "int8")}`,
    ].join("\n"),
    values,
  };
}
