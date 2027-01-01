// Whether the account this service signs in with is one that only reads what
// the catalog names (docs/report-database.md). A transaction that only reads
// is the other barrier (database.ts): each holds if the other gives way.
//
// Asked before every reading, in its own transaction. What an account may do
// can change while the service runs, and the next answer would not say so.
import type { PoolClient } from "pg";

import type { Catalog } from "./catalog";

export const ACCOUNT_PROBLEMS = {
  creates: "may create things in this database",
  installation: "leads to the database of a Plik installation",
  powers: "is an administrator, or belongs to one of PostgreSQL's own roles",
  reads: "may read more than the reports use",
  writes: "may change a table, a view or a sequence, or owns one",
} as const;
export type AccountProblem = keyof typeof ACCOUNT_PROBLEMS;

// Every role it may act as counts, whether it inherits from it or has to ask.
// What came with an extension is left out of what it reads, since everyone may
// read those.
// `unnest` of two lists is PostgreSQL's own only without its schema.
const ASKS = `
WITH roles AS (
  SELECT r.* FROM pg_catalog.pg_roles r
  WHERE pg_catalog.pg_has_role(session_user, r.oid, 'MEMBER')
), relations AS (
  SELECT c.oid, c.relkind, c.relowner, c.relname, n.nspname
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
), writable AS (
  SELECT DISTINCT pg_catalog.format('%I.%I', c.nspname, c.relname) AS name
  FROM roles r, relations c
  WHERE c.relowner = r.oid OR CASE c.relkind
    WHEN 'S' THEN pg_catalog.has_sequence_privilege(r.oid, c.oid, 'USAGE, UPDATE')
    ELSE pg_catalog.has_table_privilege(r.oid, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
      OR pg_catalog.has_any_column_privilege(r.oid, c.oid, 'INSERT, UPDATE, REFERENCES')
  END
  LIMIT 5
), more AS (
  SELECT DISTINCT pg_catalog.format('%I.%I', c.nspname, c.relname) AS name
  FROM roles r, relations c
  WHERE c.relkind <> 'S'
    AND pg_catalog.has_any_column_privilege(r.oid, c.oid, 'SELECT')
    AND NOT EXISTS (
      SELECT FROM unnest($1::text[], $2::text[]) AS v(nspname, relname)
      WHERE v.nspname = c.nspname AND v.relname = c.relname
    )
    AND NOT EXISTS (
      SELECT FROM pg_catalog.pg_depend d
      WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass
        AND d.objid = c.oid AND d.deptype = 'e'
    )
  LIMIT 5
)
SELECT CASE
  WHEN EXISTS (
    SELECT FROM relations c WHERE c.nspname = 'meta' AND c.relname = 'installation'
  ) AND EXISTS (
    SELECT FROM relations c WHERE c.nspname = 'meta' AND c.relname = 'schema_migrations'
  ) THEN 'installation'
  WHEN EXISTS (
    SELECT FROM roles r
    WHERE r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication
      OR r.rolbypassrls OR r.rolname LIKE 'pg\\_%'
  ) THEN 'powers'
  WHEN EXISTS (SELECT FROM writable) THEN 'writes'
  WHEN EXISTS (
    SELECT FROM roles r, pg_catalog.pg_namespace n
    WHERE n.nspname NOT LIKE 'pg\\_%'
      AND (n.nspowner = r.oid OR pg_catalog.has_schema_privilege(r.oid, n.oid, 'CREATE'))
  ) OR EXISTS (
    SELECT FROM roles r
    WHERE pg_catalog.has_database_privilege(r.oid, pg_catalog.current_database(), 'CREATE')
  ) THEN 'creates'
  WHEN EXISTS (SELECT FROM more) THEN 'reads'
END AS problem,
  ARRAY(SELECT name FROM more) AS reads,
  ARRAY(SELECT name FROM writable) AS writes`;

export interface AccountSays {
  problem?: AccountProblem;
  // Up to five of the tables, views or sequences the problem is with.
  which: string[];
}

export async function accountSays(
  c: PoolClient,
  { reports }: Catalog
): Promise<AccountSays> {
  const { rows } = await c.query<{
    problem: AccountProblem | null;
    reads: string[];
    writes: string[];
  }>(ASKS, [
    reports.map((r) => r.view.schema),
    reports.map((r) => r.view.name),
  ]);
  const [said] = rows;
  // No answer is not a yes.
  if (said === undefined) {
    throw new Error("The account's rights could not be read");
  }
  const { problem, reads, writes } = said;
  return {
    ...(problem === null ? {} : { problem }),
    which: { reads, writes }[problem === "writes" ? "writes" : "reads"],
  };
}
