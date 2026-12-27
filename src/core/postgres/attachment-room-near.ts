// The team's room for files when most of it is taken, for whoever runs the
// installation (docs/server.md, "When it is nearly full"): read "For you" and
// before a notice leaves, and dismissed by each of them apart. The message whose
// files take it there marks it (attachment-room.ts).
import type { Pool, PoolClient } from "pg";

import type { Inbox, InboxFileRoom } from "../../shared/types";
import { refuse, shareAdministration } from "./administration";
import { administrator } from "./ai-administration";
import { isNear } from "./attachment-room";
import { transaction } from "./transaction";

// What this administrator hasn't dismissed. Whoever asks for it checked that
// they are one, in the same transaction. The files are added up only while there
// is something to tell them, so what was freed since then takes it away.
export async function roomNear(
  c: PoolClient,
  adminId: string
): Promise<InboxFileRoom | undefined> {
  const { rows } = await c.query<InboxFileRoom>(
    `SELECT since::float8 AS since, room::float8 AS "limit",
            (SELECT COALESCE(sum(size), 0) FROM message_attachments)::float8 AS used
       FROM attachment_room_near WHERE NOT $1 = ANY (seen_by)`,
    [adminId]
  );
  return rows.find(({ limit, used }) => isNear(used, limit));
}

// What `inbox` answers of it: nothing at all to anyone else.
export async function roomForYou(
  c: PoolClient,
  { admin, id }: { admin: boolean; id: string }
): Promise<Pick<Inbox, "fileRoom">> {
  const fileRoom = admin ? await roomNear(c, id) : undefined;
  return fileRoom === undefined ? {} : { fileRoom };
}

// Dismissed by this administrator, on every device of theirs, and by nobody
// else. A page left open can't dismiss what it doesn't show: another rise is
// another warning.
export async function dismissRoom(
  pool: Pool,
  actorId: string,
  { since }: { since: unknown }
): Promise<boolean> {
  if (!Number.isSafeInteger(since)) {
    refuse("invalid");
  }
  return await transaction(pool, async (c) => {
    await shareAdministration(c);
    await administrator(c, actorId);
    const { rowCount } = await c.query(
      `UPDATE attachment_room_near SET seen_by = array_append(seen_by, $1)
        WHERE since = $2 AND NOT $1 = ANY (seen_by)`,
      [actorId, since]
    );
    return rowCount === 1;
  });
}
