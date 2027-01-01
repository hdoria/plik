// How a routine's run that found nothing new ends (docs/postgres-routines.md,
// "A run with nothing new"): in the conversation's turn and through the same
// gate as an answer, without a message. And how whoever reads the request of
// any other one hears what it ran with.
import type { PoolClient } from "pg";

import { shareAdministration } from "./administration";
import { place, readers } from "./chat";
import type { AgentGate, PostgresChat } from "./chat";
import { asRead } from "./message-changes";
import { historyLimit } from "./opening";

// `ended` records it. Whoever reads the request hears there that it ran. False:
// not even that may be said, and nothing was recorded.
export async function endQuietly(
  chat: PostgresChat,
  p: { conversationId: string; requestId: string },
  gate: Pick<AgentGate, "allowed">,
  ended: (c: PoolClient) => Promise<void>
): Promise<boolean> {
  let done = false;
  await chat.changeChannel(p.conversationId, async (c) => {
    await shareAdministration(c);
    const at = await place(c, "", p.conversationId, "FOR NO KEY UPDATE");
    const { conversation } = at;
    if (
      !conversation ||
      conversation.archived === true ||
      !(await gate.allowed(c, conversation, at.ownerId))
    ) {
      return [];
    }
    await ended(c);
    done = true;
    const audience = readers(at, conversation);
    return await asRead(c, conversation, audience, await historyLimit(c), [
      p.requestId,
    ]);
  });
  return done;
}

// After a run ended with an answer or a note: its request, with the models it
// called (run-models.ts). Nothing but those changed.
export async function tellRun(
  chat: Pick<PostgresChat, "changeChannel">,
  p: { conversationId: string; requestId: string }
): Promise<void> {
  await chat.changeChannel(p.conversationId, async (c) => {
    await shareAdministration(c);
    const at = await place(c, "", p.conversationId, "FOR SHARE");
    const { conversation } = at;
    return conversation
      ? await asRead(
          c,
          conversation,
          readers(at, conversation),
          await historyLimit(c),
          [p.requestId]
        )
      : [];
  });
}
