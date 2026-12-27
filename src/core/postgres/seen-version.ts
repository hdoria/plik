// The last version whose news someone closed, kept with their preferences. It
// only goes forward, decided on their locked row: a device on an older page
// never brings back what a newer one already showed.
import { and, eq, sql } from "drizzle-orm";
import type { Pool } from "pg";

import { isVersion, shouldMarkSeen } from "../../shared/release-notes";
import { refuse } from "./administration";
import { drizzleOn } from "./drizzle";
import { people } from "./schema";
import { transaction } from "./transaction";

// What their pages hear, or null when they had seen this one already.
export const saveSeenVersion = async (
  pool: Pool,
  personId: string,
  version: string
): Promise<{ name: string; prefs: Record<string, unknown> } | null> =>
  await transaction(pool, async (c) => {
    const db = drizzleOn(c);
    const mine = and(eq(people.id, personId), eq(people.active, true));
    const [person] = await db
      .select({ prefs: people.prefs })
      .from(people)
      .where(mine)
      .for("update");
    if (person === undefined) {
      return refuse("not-allowed");
    }
    const { seenVersion } = person.prefs;
    const before = isVersion(seenVersion) ? seenVersion : undefined;
    if (!shouldMarkSeen(version, before)) {
      return null;
    }
    const [saved] = await db
      .update(people)
      .set({
        prefs: sql`${people.prefs} || jsonb_build_object('seenVersion', ${version}::text, 'themeRev',
          CASE WHEN jsonb_typeof(${people.prefs}->'themeRev') = 'number' THEN (${people.prefs}->>'themeRev')::bigint ELSE 0 END + 1)`,
      })
      .where(mine)
      .returning({ name: people.name, prefs: people.prefs });
    return saved ?? null;
  });
