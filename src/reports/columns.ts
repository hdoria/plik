// Whether a report's view has the columns it names, and each filter is of its
// column's own kind (docs/report-database.md). PostgreSQL alone would take
// more than that, and the answer would be wrong without a word: it calls a
// function when there is no column of that name, and it compares a day with a
// moment as if the day were its midnight.
import type { PoolClient } from "pg";

import type { FilterType, Report } from "./catalog";

const ASKS = `
SELECT a.attname AS name, pg_catalog.format_type(
  CASE t.typtype WHEN 'd' THEN t.typbasetype ELSE t.oid END, NULL
) AS type
FROM pg_catalog.pg_attribute a
JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped`;

// PostgreSQL itself refuses to compare the others with what they aren't.
const ONLY: Partial<Record<FilterType, string>> = {
  date: "date",
  time: "timestamp with time zone",
};

export async function fits(c: PoolClient, report: Report): Promise<boolean> {
  const { columns, filters, totals, view } = report;
  const { rows } = await c.query<{ name: string; type: string }>(ASKS, [
    view.schema,
    view.name,
  ]);
  const types = new Map(rows.map(({ name, type }) => [name, type]));
  const named = [
    ...columns,
    ...totals.flatMap((t) => t.column ?? []),
    ...filters.map((f) => f.column),
  ];
  return (
    named.every((name) => types.has(name)) &&
    filters.every((f) => {
      const only = ONLY[f.type];
      return only === undefined || types.get(f.column) === only;
    })
  );
}
