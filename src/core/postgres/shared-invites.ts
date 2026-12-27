// The link that lets several people in (docs/adr/0020-link-de-convite-geral.md):
// making one, turning it off and what the screen shows of it. Only the owner and
// admins may, and one works at a time. Letting someone in by it is
// email-sign-in.ts, and what it takes to still work is invite-rows.ts.
import type { Pool, PoolClient } from "pg";

import { SHARED_INVITE_MOST } from "../../shared/shared-invite";
import type {
  NewSharedInvite,
  SharedInvite,
  SharedInviteEnd,
  SharedInviteState,
} from "../../shared/shared-invite";
import { hashSecret, INVITE_DAYS, newInviteCode } from "../people-rules";
import { isAdmin } from "../policy-people";
import {
  actorOf,
  audit,
  closeSharedInvite,
  inviteAccess,
  lockAdministration,
  refuse,
} from "./administration";
import type { Effects } from "./administration";
import { sharedInviteStands } from "./invite-rows";
import type { SharedRow } from "./invite-rows";
import { keepSharedTeams, teamsAsked } from "./invite-teams";
import { transaction } from "./transaction";

const LASTS = INVITE_DAYS * 86_400_000;
const READ = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY";
// What the screen explains: the others were asked for on it.
const BY_ITSELF = new Set<SharedInviteEnd>([
  "maker",
  "person-gone",
  "restored",
]);

export interface MadeSharedInvite extends Effects {
  code: string;
  expiresAt: number;
  id: string;
}

async function adminOf(
  c: PoolClient,
  id: string
): Promise<Awaited<ReturnType<typeof actorOf>>> {
  const actor = await actorOf(c, id);
  return isAdmin(actor) ? actor : refuse("not-allowed");
}

async function viewOf(
  c: PoolClient,
  row: SharedRow,
  now: number
): Promise<SharedInvite> {
  const { rows } = await c.query<{ name: string }>(
    `SELECT t.name FROM shared_invite_teams s JOIN teams t ON t.id = s.team_id
      WHERE s.invite = $1 ORDER BY lower(t.name)`,
    [row.hash]
  );
  const statusOf = async (): Promise<SharedInvite["status"]> => {
    if (Number(row.expires_at) <= now) {
      return "expired";
    }
    if (row.joined >= SHARED_INVITE_MOST) {
      return "full";
    }
    return (await sharedInviteStands(c, row)) ? "open" : "stale";
  };
  return {
    createdAt: Number(row.created_at),
    createdBy: row.created_by,
    expiresAt: Number(row.expires_at),
    id: row.hash,
    joined: row.joined,
    picked: row.scoped,
    status: await statusOf(),
    teams: rows.map((team) => team.name),
  };
}

export class PostgresSharedInvites {
  // Whether this server sends email: without it nobody could prove who they are.
  private readonly available: boolean;
  private readonly pool: Pool;

  constructor(pool: Pool, { available }: { available: boolean }) {
    this.available = available;
    this.pool = pool;
  }

  async state(actorId: string, now = Date.now()): Promise<SharedInviteState> {
    const { available } = this;
    return await transaction(
      this.pool,
      async (c) => {
        await adminOf(c, actorId);
        const { rows } = await c.query<
          SharedRow & { closed_at: string | null; closed_why: SharedInviteEnd }
        >(
          `SELECT hash, access, access IS NOT NULL AS scoped, created_by, created_at, expires_at, joined, closed_at, closed_why
             FROM shared_invites ORDER BY closed_at DESC NULLS FIRST, created_at DESC LIMIT 1`
        );
        const [last] = rows;
        if (last?.closed_at === null) {
          return { available, link: await viewOf(c, last, now) };
        }
        return last && BY_ITSELF.has(last.closed_why)
          ? {
              available,
              ended: { at: Number(last.closed_at), why: last.closed_why },
            }
          : { available };
      },
      READ
    );
  }

  // The code is shown once: only its hash is kept, and is its id. The link that
  // worked until now stops in the same transaction, and only when whoever asks
  // had it on their screen: of two asking at once, the second is told.
  async create(
    actorId: string,
    asked: NewSharedInvite,
    now = Date.now()
  ): Promise<MadeSharedInvite> {
    if (!this.available) {
      refuse("needs-email");
    }
    return await transaction(this.pool, async (c) => {
      await lockAdministration(c);
      const actor = await adminOf(c, actorId);
      const access = await inviteAccess(c, actor, "member", asked.access);
      const teams = await teamsAsked(c, actor, "member", asked.teams);
      if (typeof teams === "string") {
        return refuse(teams);
      }
      const { rows } = await c.query<{ hash: string }>(
        "SELECT hash FROM shared_invites WHERE closed_at IS NULL"
      );
      if (rows[0]?.hash !== asked.replaces) {
        refuse("changed");
      }
      const invitesRevoked = await closeSharedInvite(c, {
        actor: actor.id,
        now,
        reason: "replaced",
      });
      const code = newInviteCode();
      const id = hashSecret(code);
      const expiresAt = now + LASTS;
      const made = await c.query<{ first: boolean }>(
        `INSERT INTO shared_invites (hash, access, created_by, created_at, expires_at) VALUES ($1, $2, $3, $4, $5)
         RETURNING NOT EXISTS (SELECT 1 FROM invites) AND NOT EXISTS (SELECT 1 FROM shared_invites WHERE hash <> $1) AS first`,
        [id, access, actor.id, now, expiresAt]
      );
      await keepSharedTeams(c, id, teams);
      await audit(c, {
        actor: actor.id,
        at: now,
        kind: "shared_invite.created",
        target: id,
        ...(teams.length > 0 ? { detail: { teams } } : {}),
      });
      return {
        code,
        expiresAt,
        id,
        invitesRevoked,
        notices: [],
        ...(made.rows[0]?.first === true ? { summaryFloor: now } : {}),
      };
    });
  }

  // One that already stopped is refused, or whoever asked would believe they
  // turned off the one that works now.
  async close(actorId: string, id: string, now = Date.now()): Promise<Effects> {
    return await transaction(this.pool, async (c) => {
      await lockAdministration(c);
      const actor = await adminOf(c, actorId);
      const invitesRevoked = await closeSharedInvite(c, {
        actor: actor.id,
        id,
        now,
        reason: "off",
      });
      return invitesRevoked.length === 0
        ? refuse("not-found")
        : { invitesRevoked, notices: [] };
    });
  }
}
