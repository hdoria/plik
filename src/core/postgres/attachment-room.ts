// The room the files of messages have on an installation (docs/server.md, "Sending files and retrying a message"): what
// one person keeps there, and what the whole team does, each up to ATTACHMENT_ROOM. The chat asks here before it writes a
// message that carries files (chat.ts), a person's or an agent's. Whoever is over the room already, as on the day of an
// update, still opens and saves all they have, and only adds nothing more.
//
// What counts for someone is what they can delete themselves, so whoever is full can always make room: the files they
// sent, in the conversations they still read, and the ones agents made in their own conversations with them, which go
// with the conversation. The others count for the team alone: an agent's in a channel, and what someone sent to a
// channel they no longer read.
//
// The files are added up each time, never kept as a running total, so what a deleted message, channel or conversation
// held is free with nothing else to do. Only a message with files waits for it: about 25 ms with 20,000 files kept, and
// 65 ms with 100,000.
import { eq, sql } from "drizzle-orm";
import type { PoolClient } from "pg";

import { L } from "../../shared/lang";
import type { NewAttachment } from "./attachments";
import { drizzleOn } from "./drizzle";
import { Refusal } from "./refusal";
import { conversations, messageAttachments, messages, people } from "./schema";

export interface AttachmentRoom {
  // Bytes of the files that count for one person.
  person: number;
  // Of all there are.
  team: number;
}

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

// Apart from what Documents may take (DOC_LIMITS, documents-rules.ts), and as large.
export const ATTACHMENT_ROOM: AttachmentRoom = {
  person: 512 * MIB,
  team: 4 * GIB,
};

const ROOM_LOCK = 731_804_347;

export interface AskedFor {
  // The owner of the installation, whose own conversations with agents may name nobody.
  ownerId: string;
  // Whose room it is asked for, besides the team's.
  personId?: string | undefined;
  // Which of these conversations they read now.
  reads: (conversationIds: string[]) => Promise<string[]>;
}

// Whose room these files don't fit in, if any. From here to the end of the transaction no other message with files is
// written, so two at once never go over it together. The caller has locked its conversation already.
async function fullFor(
  c: PoolClient,
  { ownerId, personId, reads }: AskedFor,
  files: readonly NewAttachment[],
  room: AttachmentRoom
): Promise<keyof AttachmentRoom | undefined> {
  const db = drizzleOn(c);
  await db.execute(sql`SELECT pg_advisory_xact_lock(${ROOM_LOCK})`);
  const { authorId, authorKind, conversationId } = messages;
  const { kind, owner } = conversations;
  const { size } = messageAttachments;
  const id = personId ?? null;
  const kept = await db
    .select({
      conversationId,
      theirs:
        sql`coalesce(sum(${size}) FILTER (WHERE (${authorKind} = 'person' AND ${authorId} = ${id}) OR (${authorKind} = 'agent' AND ${kind} = 'dm' AND coalesce(${owner}, ${ownerId}) = ${id})), 0)`.mapWith(
          Number
        ),
      total: sql`sum(${size})`.mapWith(Number),
    })
    .from(messageAttachments)
    .innerJoin(messages, eq(messages.id, messageAttachments.messageId))
    .innerJoin(conversations, eq(conversations.id, conversationId))
    .groupBy(conversationId);
  let more = 0;
  for (const { data } of files) {
    more += data.length;
  }
  let [theirs, team] = [more, more];
  for (const one of kept) {
    theirs += one.theirs;
    team += one.total;
  }
  if (personId !== undefined && theirs > room.person) {
    const holding = kept.filter((one) => one.theirs > 0);
    const read = new Set(await reads(holding.map((one) => one.conversationId)));
    for (const one of holding) {
      theirs -= read.has(one.conversationId) ? 0 : one.theirs;
    }
    if (theirs > room.person) {
      return "person";
    }
  }
  return team > room.team ? "team" : undefined;
}

// Refuses a person's message whose files don't fit, in words the page shows over the field.
export async function refuseWithoutRoom(
  c: PoolClient,
  asked: AskedFor & { personId: string },
  files: readonly NewAttachment[],
  room: AttachmentRoom
): Promise<void> {
  if (files.length === 0) {
    return;
  }
  // Theirs before everybody's, the order in which a message that calls an agent would take the two otherwise
  // (`hasRoom`, agent-replies.ts): never the other way around, waiting for the person with the team's turn in hand.
  await drizzleOn(c)
    .select({ id: people.id })
    .from(people)
    .where(eq(people.id, asked.personId))
    .for("no key update");
  const full = await fullFor(c, asked, files, room);
  if (full === "person") {
    throw new Refusal(
      L("core.postgresAttachments.yoursFull", {
        mb: Math.round(room.person / MIB),
      })
    );
  }
  if (full === "team") {
    throw new Refusal(
      L("core.postgresAttachments.teamFull", {
        gb: Math.round(room.team / GIB),
      })
    );
  }
}

// Whether what an agent's answer carries fits. It goes out either way, without the files when they don't.
export const fitsIn = async (
  c: PoolClient,
  asked: AskedFor,
  files: readonly NewAttachment[],
  room: AttachmentRoom
): Promise<boolean> =>
  files.length === 0 || (await fullFor(c, asked, files, room)) === undefined;
