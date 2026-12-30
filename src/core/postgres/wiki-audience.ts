import { and, gt, isNull, sql } from "drizzle-orm";
import type { PoolClient } from "pg";

import { seesChannel } from "../../shared/access";
import type { Conversation, PersonAccess, Role } from "../../shared/types";
import { visibleAt } from "../message-routing";
import { drizzleOn } from "./drizzle";
import { accessNow } from "./member-access";
import { historyLimit } from "./opening";
import { NAME_LOCK } from "./person-names";
import type { conversations } from "./schema";
import { invites, people, sharedInvites, wikiReadings } from "./schema";

type Channel = Pick<
  typeof conversations.$inferSelect,
  "id" | "kind" | "closed" | "pair" | "archived"
>;
interface Reader {
  role: Role;
  access: PersonAccess | null;
}

// Use the member history boundary even when the requester owns the installation. An open
// channel can be unavailable to a member with picked access or to a pending invitee.
export function sharedMessage(
  channel: Channel,
  at: number,
  limit: number,
  readers: Reader[],
  invited: Reader[] = []
): boolean {
  if (
    channel.kind !== "channel" ||
    channel.pair ||
    channel.closed ||
    channel.archived ||
    !readers.length
  ) {
    return false;
  }
  if (!visibleAt({ role: "member" }, channel, at, limit)) {
    return false;
  }
  return [...readers, ...invited].every(({ role, access }) => {
    if (access?.mode === "picked" && !Array.isArray(access.channels)) {
      return false;
    }
    return seesChannel({ role, access: access ?? undefined }, channel.id);
  });
}

// The channel is locked. Keep the audience and the history boundary stable until commit.
export async function everyoneReads(
  c: PoolClient,
  channel: Channel,
  at: number,
  now: number
): Promise<boolean> {
  const db = drizzleOn(c);
  await c.query("SELECT pg_advisory_xact_lock_shared($1)", [NAME_LOCK]);
  const readers = await db
    .select({ role: people.role, access: accessNow })
    .from(people)
    .where(isNull(people.removedAt));
  const invited = await db
    .select({
      role: invites.role,
      access: sql<PersonAccess | null>`${invites.access}`,
    })
    .from(invites)
    .where(
      and(
        isNull(invites.usedAt),
        isNull(invites.revokedAt),
        gt(invites.expiresAt, now)
      )
    );
  const linked = await db
    .select({ access: sql<PersonAccess | null>`${sharedInvites.access}` })
    .from(sharedInvites)
    .where(
      and(isNull(sharedInvites.closedAt), gt(sharedInvites.expiresAt, now))
    );
  const coming = [
    ...invited,
    ...linked.map(({ access }) => ({ access, role: "member" as const })),
  ];
  return sharedMessage(channel, at, await historyLimit(c), readers, coming);
}

export function channelOf(conv: Conversation) {
  const { id, kind } = conv;
  return {
    archived: conv.archived === true,
    closed: conv.people !== undefined,
    id,
    kind,
    pair: conv.pair === true,
  };
}

// In the message transaction under the channel lock. Only messages written during
// the grant can ever be read, even when the server clock moves backwards.
export async function queueForWiki(
  c: PoolClient,
  conv: Conversation,
  messageId: string,
  at: number
): Promise<void> {
  const now = Date.now();
  if (await everyoneReads(c, channelOf(conv), at, now)) {
    await drizzleOn(c)
      .insert(wikiReadings)
      .values({ conversationId: conv.id, messageId, queuedAt: now });
  }
}
