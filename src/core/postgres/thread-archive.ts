import { and, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { PoolClient } from "pg";

import type { Conversation, Person } from "../../shared/types";
import { drizzleOn } from "./drizzle";
import { asRead } from "./message-changes";
import { agentReplies, messages } from "./schema";

// A new attempt follows an existing archive even in the same millisecond.
// Record that ordering separately from the time used to expire internet access.
export async function threadAttemptTimes(
  c: PoolClient,
  threadId: string | null
) {
  const [root] =
    threadId === null
      ? []
      : await drizzleOn(c)
          .select({ archivedAt: messages.threadArchivedAt })
          .from(messages)
          .where(eq(messages.id, threadId));
  const createdAt = Date.now();
  const archivedAt = root?.archivedAt;
  const archiveOrder =
    archivedAt !== undefined && archivedAt !== null && archivedAt >= createdAt
      ? archivedAt + 1
      : null;
  return { archiveOrder, createdAt };
}

// Under the conversation lock. When an agent finishes, the time that matters
// is when the attempt was created. Questions and proposals always need attention.
export async function markThread(
  c: PoolClient,
  conversation: Conversation,
  audience: Person[],
  limit: number,
  rootId: string,
  archivedAt: number | null,
  onlyBefore?: number
) {
  const changed = await drizzleOn(c)
    .update(messages)
    .set({
      // Archiving again must count an attempt already in progress as existing work.
      threadArchivedAt:
        archivedAt === null
          ? null
          : sql`greatest(${archivedAt}::bigint, (
              select max(coalesce(${agentReplies.threadArchiveOrder}, ${agentReplies.createdAt}))
              from ${agentReplies}
              where ${agentReplies.conversationId} = ${conversation.id}
                and ${agentReplies.threadId} = ${rootId}
                and ${agentReplies.status} in ('pending', 'running')
            ))`,
    })
    .where(
      and(
        eq(messages.id, rootId),
        eq(messages.conversationId, conversation.id),
        isNull(messages.threadId),
        archivedAt === null
          ? isNotNull(messages.threadArchivedAt)
          : isNull(messages.threadArchivedAt),
        onlyBefore === undefined
          ? undefined
          : lt(messages.threadArchivedAt, onlyBefore)
      )
    )
    .returning({ id: messages.id });
  return changed.length === 0
    ? []
    : await asRead(c, conversation, audience, limit, [rootId]);
}
