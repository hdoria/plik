// The changes proposed to the wiki that wait, for whoever decides them
// (docs/postgres-wiki-changes.md, "Who is told"): read "For you", with what tells
// one from another and nothing of what it writes, which may be a million
// characters.
import type { PoolClient } from "pg";

import type { Inbox, InboxWikiChange } from "../../shared/types";
import { pageKey } from "./wiki-rules";

// The newest ones that are listed, and the titles of each. The others are in the
// wiki, so twenty sources read at once don't push the approvals off the screen.
const LISTED = 5;
const TITLES = 3;

interface Row {
  at: number;
  conflict: boolean;
  id: string;
  source: string | null;
  titles: string[];
}

function shown({ at, conflict, id, source, titles }: Row): InboxWikiChange {
  // A page may be changed in several places, each with its own spelling of it.
  const pages = titles.filter(
    (title, i) =>
      titles.findIndex((other) => pageKey(other) === pageKey(title)) === i
  );
  const more = pages.length - TITLES;
  return {
    at,
    id,
    pages: pages.slice(0, TITLES),
    ...(more > 0 ? { more } : {}),
    ...(source === null ? {} : { source }),
    ...(conflict ? { conflict } : {}),
  };
}

// What `inbox` answers of them: nothing at all to whoever doesn't decide.
export async function wikiForYou(
  c: PoolClient,
  { admin }: { admin: boolean }
): Promise<Pick<Inbox, "wiki">> {
  if (!admin) {
    return {};
  }
  const { rows: counted } = await c.query<{ total: number }>(
    "SELECT count(*)::int AS total FROM wiki_changes WHERE state IN ('pending', 'conflict')"
  );
  const total = counted[0]?.total ?? 0;
  if (total === 0) {
    return {};
  }
  const { rows } = await c.query<Row>(
    `SELECT w.id, w.at::float8 AS at, w.state = 'conflict' AS conflict, s.title AS source,
            ARRAY(SELECT o.op ->> 'page' FROM jsonb_array_elements(w.ops) WITH ORDINALITY AS o (op, n) ORDER BY o.n) AS titles
       FROM wiki_changes w LEFT JOIN wiki_sources s ON s.id = w.source_id
      WHERE w.state IN ('pending', 'conflict')
      ORDER BY w.at DESC, w.seq DESC LIMIT $1`,
    [LISTED]
  );
  return { wiki: { newest: rows.map(shown), total } };
}
