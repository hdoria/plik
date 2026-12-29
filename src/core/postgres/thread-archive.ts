import { and, eq, isNotNull, isNull, lt } from "drizzle-orm";
import type { PoolClient } from "pg";

import type { Conversation, Person } from "../../shared/types";
import { drizzleOn } from "./drizzle";
import { asRead } from "./message-changes";
import { messages } from "./schema";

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
    .set({ threadArchivedAt: archivedAt })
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
