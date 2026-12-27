// The invites that let someone in now, by the email they were made for or by
// their own id, and the link for several people, in the caller's transaction.
import type { PoolClient } from "pg";

import { SHARED_INVITE_MOST } from "../../shared/shared-invite";
import type { PersonAccess, Role } from "../../shared/types";
import { isAdmin } from "../policy-people";
import { holder, validInvite } from "./administration";
import { emailTaken } from "./person-emails";

export interface InviteRow {
  hash: string;
  // Whom it was made for, when whoever made it said so.
  email: string | null;
  // Whether it was made asking for the code sent there (invite-birth.ts).
  needs_code: boolean | null;
  role: Exclude<Role, "owner">;
  name: string | null;
  about: string;
  access: PersonAccess | null;
  scoped: boolean;
  created_by: string;
  created_at: string;
  expires_at: string;
  // It is the link for several people, which goes on working after this one.
  shared?: true;
}

// The link for several people. Whoever comes in by it is always a member, which
// nobody asks for and nothing here says otherwise.
export type SharedRow = Pick<
  InviteRow,
  "access" | "created_at" | "created_by" | "expires_at" | "hash" | "scoped"
> & { joined: number };

// Someone who may come in: the address they proved, or say is theirs, and what
// they came by, by its hash: one person's invite, or the link for several people.
export interface Newcomer {
  email: string;
  invite?: string | undefined;
  shared: string | null;
}

const INVITE_COLUMNS =
  "hash, email, needs_code, role, name, about, access, access IS NOT NULL AS scoped, created_by, created_at, expires_at";

async function firstValid(
  c: PoolClient,
  [invite, ...older]: readonly InviteRow[]
): Promise<InviteRow | undefined> {
  if (!invite || (await validInvite(c, invite))) {
    return invite;
  }
  return await firstValid(c, older);
}

// One by its id, the hash of its code. `spend` holds it until the end.
export async function openInviteById(
  c: PoolClient,
  id: string,
  now: number,
  spend = false
): Promise<InviteRow | undefined> {
  const { rows } = await c.query<InviteRow>(
    `SELECT ${INVITE_COLUMNS} FROM invites
      WHERE hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $2${spend ? " FOR UPDATE" : ""}`,
    [id, now]
  );
  return await firstValid(c, rows);
}

// The newest one made for this email: of two from the same millisecond, the one
// the list shows first (pending-invites.ts).
export async function openInviteFor(
  c: PoolClient,
  email: string,
  now: number,
  spend = false
): Promise<InviteRow | undefined> {
  const { rows } = await c.query<InviteRow>(
    `SELECT ${INVITE_COLUMNS} FROM invites
      WHERE email = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $2
      ORDER BY created_at DESC, hash COLLATE "C"${spend ? " FOR UPDATE" : ""}`,
    [email, now]
  );
  return await firstValid(c, rows);
}

// Whether whoever made the link may still let people in with it, to what it gives.
export async function sharedInviteStands(
  c: PoolClient,
  row: SharedRow
): Promise<boolean> {
  const maker = await holder(c, row.created_by);
  return (
    maker !== undefined &&
    isAdmin(maker) &&
    (await validInvite(c, { ...row, role: "member" }))
  );
}

// The link for several people, while it still lets someone in.
export async function openSharedInvite(
  c: PoolClient,
  hash: string,
  now: number,
  spend = false
): Promise<InviteRow | undefined> {
  const { rows } = await c.query<SharedRow>(
    `SELECT hash, access, access IS NOT NULL AS scoped, created_by, created_at, expires_at, joined FROM shared_invites
      WHERE hash = $1 AND closed_at IS NULL AND expires_at > $2 AND joined < $3${spend ? " FOR UPDATE" : ""}`,
    [hash, now, SHARED_INVITE_MOST]
  );
  const [row] = rows;
  if (!row || !(await sharedInviteStands(c, row))) {
    return undefined;
  }
  const { joined: _count, ...link } = row;
  return {
    ...link,
    about: "",
    email: null,
    name: null,
    needs_code: null,
    role: "member",
    shared: true,
  };
}

// What lets this person in. By an invite's own link, that invite and no other.
// Otherwise the one made for their address, which says who they are and may give
// another role, before the link anyone may hold.
export async function invitationFor(
  c: PoolClient,
  { email, invite, shared }: Newcomer,
  now: number,
  spend = false
): Promise<InviteRow | undefined> {
  if (invite !== undefined) {
    const opened = await openInviteById(c, invite, now, spend);
    return opened?.email === email ? opened : undefined;
  }
  const own = await openInviteFor(c, email, now, spend);
  return (
    own ??
    (shared === null
      ? undefined
      : await openSharedInvite(c, shared, now, spend))
  );
}

// Whether this very invite still lets someone in and its message hasn't left:
// read when the message's turn comes, which may be long after it was made.
export async function awaitsEmail(
  c: PoolClient,
  invite: { email: string; id: string | null },
  now: number
): Promise<boolean> {
  const { rows } = await c.query<InviteRow>(
    `SELECT ${INVITE_COLUMNS} FROM invites
      WHERE hash = $1 AND email = $2 AND NOT emailed AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $3`,
    [invite.id, invite.email, now]
  );
  const [row] = rows;
  return (
    row !== undefined &&
    !(await emailTaken(c, invite.email)) &&
    (await validInvite(c, row))
  );
}

// Whether something lets this address in. Never one that is already someone's: no
// invite or link brings a suspended person back in under another name.
export async function mayJoin(
  c: PoolClient,
  who: Newcomer,
  now: number
): Promise<boolean> {
  return (
    !(await emailTaken(c, who.email)) &&
    (await invitationFor(c, who, now)) !== undefined
  );
}
