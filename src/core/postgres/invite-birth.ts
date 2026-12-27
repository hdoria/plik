// How an invite for one person was born (docs/adr/0013): asking for the code sent
// to its address, or not. One that asked goes on asking, whatever becomes of the
// server's email. With none, its code can't go out and the invite waits.
import type { Pool } from "pg";

// Traces only a server that sends email leaves: an invite it was asked to email,
// a link for several people, a code, a browser or an address a code opened.
const EVER_SENT = `(EXISTS (SELECT 1 FROM invites WHERE emailed IS NOT NULL)
  OR EXISTS (SELECT 1 FROM shared_invites)
  OR EXISTS (SELECT 1 FROM email_codes)
  OR EXISTS (SELECT 1 FROM known_browsers)
  OR EXISTS (SELECT 1 FROM activity WHERE kind = 'person.email'))`;

// The open invites from before needs_code don't say how they were born. Where the
// server sends email, or ever did, one with an address is taken for one that
// asked. Run before anyone can use an invite.
export async function settleOlderInvites(
  pool: Pool,
  sendsEmail: boolean
): Promise<void> {
  await pool.query(
    `UPDATE invites SET needs_code = email IS NOT NULL AND ($1::boolean OR ${EVER_SENT})
      WHERE needs_code IS NULL AND used_at IS NULL AND revoked_at IS NULL`,
    [sendsEmail]
  );
}

// Whether it goes on asking with no email sent. Unsaid counts as yes.
export const bornAsking = (invite: {
  email: string | null;
  needs_code: boolean | null;
}): boolean => invite.email !== null && invite.needs_code !== false;
