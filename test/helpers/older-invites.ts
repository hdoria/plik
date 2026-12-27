// More than one open invite for an address, as an installation has from before
// the server kept it to one (docs/adr/0013). They stay until they are used,
// cancelled or late, and the rules for them still hold.
import { randomUUID } from "node:crypto";

import type { Pool } from "pg";

import type { PostgresAdministration } from "../../src/core/postgres/administration";

type Asked = Parameters<PostgresAdministration["createInvite"]>[1];

export async function inviteBeside(
  { admin, pool }: { admin: PostgresAdministration; pool: Pool },
  maker: string,
  asked: Asked & { email: string },
  now?: number
) {
  const elsewhere = `antes-${randomUUID()}@example.com`;
  const made = await admin.createInvite(
    maker,
    { ...asked, email: elsewhere },
    now
  );
  for (const table of ["invites", "email_outbox"]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after the other
    await pool.query(`UPDATE ${table} SET email = $1 WHERE email = $2`, [
      asked.email,
      elsewhere,
    ]);
  }
  return made;
}
