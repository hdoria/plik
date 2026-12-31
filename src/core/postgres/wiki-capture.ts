// The grant is a channel setting. Like a membership edit it takes its turn in the chat,
// reads the actor again, and announces the committed conversation only to its readers.
import { eq } from "drizzle-orm";

import { L } from "../../shared/lang";
import { isAdmin } from "../policy-people";
import { shareAdministration } from "./administration";
import { conversationEvents, place, reach, readers } from "./chat";
import type { PostgresChat } from "./chat";
import { drizzleOn } from "./drizzle";
import { wikiCaptures } from "./schema";
import { channelOf, everyoneReads } from "./wiki-audience";
import { textOf } from "./wiki-changes-rules";
import { notAllowed, refuse } from "./wiki-rules";

export async function setWikiCapture(
  chat: PostgresChat,
  actor: string,
  id: string,
  on: boolean
): Promise<void> {
  const channel = textOf(id, 200);
  await chat.changeChannel(channel, async (c) => {
    await shareAdministration(c);
    const at = await place(c, actor, channel, "FOR NO KEY UPDATE");
    const [person, conv] = reach(at);
    const target = channelOf(conv);
    if (
      !isAdmin(person) ||
      target.kind !== "channel" ||
      target.closed ||
      target.pair ||
      target.archived
    ) {
      return notAllowed();
    }
    const db = drizzleOn(c);
    const now = Date.now();
    if (on && !(await everyoneReads(c, target, now, now))) {
      return refuse(L("core.postgresWiki.everyone"));
    }
    if (on === (conv.wikiCapture === true)) {
      return [];
    }
    await (on
      ? db
          .insert(wikiCaptures)
          .values({ authorizedBy: actor, conversationId: channel })
      : db
          .delete(wikiCaptures)
          .where(eq(wikiCaptures.conversationId, channel)));
    const updated = { ...conv, wikiCapture: on };
    return await conversationEvents(c, updated, readers(at, updated));
  });
}
