// What coming in by an invite takes of it, whether it was for one person or is
// the link for several (docs/adr/0020-link-de-convite-geral.md).
import type { PoolClient } from "pg";

import { SHARED_INVITE_MOST } from "../../shared/shared-invite";
import { dropInviteEmails } from "./invite-email";
import type { InviteRow } from "./invite-rows";
import { teamsOfInvite, teamsOfShared } from "./invite-teams";

// Whoever came in spent it: an invite for one person is over, and the link for
// several counts one more. The caller holds it and just saw it open. Were it
// not, nothing of the person may stay.
export async function spendInvite(
  c: PoolClient,
  invite: InviteRow,
  p: { now: number; personId: string }
): Promise<void> {
  const spent = invite.shared
    ? await c.query(
        "UPDATE shared_invites SET joined = joined + 1 WHERE hash = $1 AND closed_at IS NULL AND joined < $2",
        [invite.hash, SHARED_INVITE_MOST]
      )
    : await c.query(
        "UPDATE invites SET used_at = $2, used_by = $3, email = NULL WHERE hash = $1 AND used_at IS NULL",
        [invite.hash, p.now, p.personId]
      );
  if (spent.rowCount !== 1) {
    throw new Error("An invite stopped while it was held");
  }
  if (!invite.shared) {
    await dropInviteEmails(c, [invite.hash]);
  }
}

export const teamsGiven = async (
  c: PoolClient,
  invite: InviteRow
): Promise<string[]> =>
  await (invite.shared ? teamsOfShared : teamsOfInvite)(c, invite.hash);

// The address whose other invites end with this one: whom it was for or, by the
// link for several, the one just proved.
export const addressSpent = (
  invite: InviteRow,
  proved: string | undefined
): string | null => (invite.shared ? (proved ?? null) : invite.email);

// What the team's history keeps of someone who joined.
export const joinedBy = (invite: InviteRow): Record<string, unknown> => ({
  invitedBy: invite.created_by,
  role: invite.role,
  ...(invite.shared ? { shared: true } : {}),
});
