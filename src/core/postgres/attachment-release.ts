// The room the files of messages take, for whoever runs the installation and for each person (docs/server.md, "The room
// for files"): how much there is and whose, in the same sums that refuse a message (attachment-room.ts), and how files
// nobody else would delete are taken away to make room, without opening a conversation.
//
// Nothing here names a file or a conversation to someone who doesn't read it. What one person has in conversations that
// whoever asks doesn't read is told apart, since it may be in a private chat with an agent, which everybody has. What
// only the team has is not: a sum apart, of channels they don't read, would say that a closed one exists.
//
// What goes is what was confirmed, or nothing: the confirmation brings back the mark of those files, which is worked
// out again with their conversations held. Taken away, there is no way back. The messages keep their words, and say how
// many files went; a copy in Documents has bytes of its own, and stays.
import type { Pool, PoolClient } from "pg";

import { targetRefusal } from "../../shared/administration";
import type { Holder, RefusalCode } from "../../shared/administration";
import { LARGEST_FILES } from "../../shared/attachment-room";
import type {
  AttachmentRoomReport,
  LargestFiles,
  MyAttachmentRoom,
  PersonRoom,
  ReleasedRoom,
  RoomPart,
} from "../../shared/attachment-room";
import { L } from "../../shared/lang";
import type { Person, PersonAccess, Role } from "../../shared/types";
import {
  audit,
  everyHolder,
  refuse,
  shareAdministration,
} from "./administration";
import { administrator } from "./ai-administration";
import {
  ATTACHMENT_ROOM,
  bytesOf,
  deletedBy,
  keptFiles,
} from "./attachment-room";
import type { AttachmentRoom, KeptFiles } from "./attachment-room";
import { conversationsAt, place, readers } from "./chat";
import type { PostgresChat } from "./chat";
import { drizzleOn } from "./drizzle";
import { reader } from "./history";
import { asRead } from "./message-changes";
import { historyLimit, sees } from "./opening";
import { Refusal } from "./refusal";
import { transaction } from "./transaction";

const READ = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY";
// How many changed messages pages are told of at once.
const TOLD_AT_ONCE = 200;

// Someone with an account here. A suspended one may come back to their files.
interface Standing {
  // What they may do, or could once they come back.
  holder: Holder;
  person: Person;
  suspended: boolean;
}

interface Shares {
  // Whether someone reads a conversation, or would once they come back.
  reads: (personId: string, conversationId: string) => boolean;
  standing: ReadonlyMap<string, Standing>;
  team: KeptFiles[];
  theirs: ReadonlyMap<string, KeptFiles[]>;
}

interface Asked {
  mark: string;
  personId: string | undefined;
  until: number;
}

interface Counted {
  bytes: number;
  files: number;
  mark: bigint;
}

const changed = (): never => {
  throw new Refusal(L("core.postgresAttachments.changed"));
};

function askedOf({
  mark,
  personId,
  until,
}: {
  mark: unknown;
  personId?: unknown;
  until: unknown;
}): Asked {
  const whose = personId === undefined || typeof personId === "string";
  return whose && typeof mark === "string" && Number.isSafeInteger(until)
    ? { mark, personId, until: Number(until) }
    : refuse("invalid");
}

async function standingIn(c: PoolClient): Promise<Map<string, Standing>> {
  const { rows } = await c.query<{
    about: string;
    access: PersonAccess | null;
    id: string;
    name: string;
    role: Role;
    suspended: boolean;
  }>(
    `SELECT id, name, role, about, effective_access(id, access) AS access, suspended_at IS NOT NULL AS suspended
       FROM people WHERE removed_at IS NULL`
  );
  const held = await everyHolder(c);
  return new Map(
    rows.flatMap(({ access, suspended, ...person }) => {
      const holder = held.get(person.id);
      const one = { ...person, ...(access ? { access } : {}) };
      return holder === undefined
        ? []
        : [[person.id, { holder, person: one, suspended }] as const];
    })
  );
}

// Each file counts for the one who could delete it, while they read where it is, and otherwise for the team alone, as
// when a message is refused.
async function sharesIn(c: PoolClient): Promise<Shares> {
  const kept = await keptFiles(drizzleOn(c));
  const standing = await standingIn(c);
  const ids = [...new Set(kept.map((one) => one.conversationId))];
  const found = await conversationsAt(c, ids);
  const conversations = new Map(found.map((one) => [one.id, one]));
  const ownerId =
    [...standing.values()].find(({ person }) => person.role === "owner")?.person
      .id ?? "";
  const reads = (personId: string, conversationId: string): boolean => {
    const person = standing.get(personId)?.person;
    const conversation = conversations.get(conversationId);
    return (
      person !== undefined &&
      conversation !== undefined &&
      sees(person, conversation, ownerId)
    );
  };
  const team: KeptFiles[] = [];
  const theirs = new Map<string, KeptFiles[]>();
  for (const one of kept) {
    const id = deletedBy(one, ownerId);
    if (id === undefined || !reads(id, one.conversationId)) {
      team.push(one);
    } else {
      theirs.set(id, [...(theirs.get(id) ?? []), one]);
    }
  }
  return { reads, standing, team, theirs };
}

// Their files in conversations this other person doesn't read.
const unseenBy = (
  { reads, theirs }: Shares,
  readerId: string,
  personId: string
): KeptFiles[] =>
  (theirs.get(personId) ?? []).filter(
    (one) => !reads(readerId, one.conversationId)
  );

// As for everything else done to an account: only the owner acts on whoever may manage others.
const whyNot = (
  { standing }: Shares,
  actorId: string,
  { holder }: Standing
): RefusalCode | undefined => {
  const by = standing.get(actorId)?.holder;
  return by === undefined
    ? "not-allowed"
    : targetRefusal(by, holder, "manage_members");
};

const keyOf = ({
  authorId,
  authorKind,
  conversationId,
}: Pick<KeptFiles, "authorId" | "authorKind" | "conversationId">): string =>
  `${conversationId} ${authorKind} ${authorId ?? ""}`;

// These files, less what came after `until`.
async function countedIn(
  c: PoolClient,
  kept: readonly KeptFiles[],
  until: number
): Promise<Map<string, Counted>> {
  const { rows } = await c.query<
    Pick<KeptFiles, "authorId" | "authorKind" | "conversationId"> & {
      bytes: number;
      files: number;
      mark: string;
    }
  >(
    `SELECT m.conversation_id AS "conversationId", m.author_kind AS "authorKind", m.author_id AS "authorId",
            count(*)::int AS files, sum(f.size)::float8 AS bytes, sum(hashtextextended(f.id, 0))::text AS mark
       FROM message_attachments f JOIN messages m ON m.id = f.message_id
      WHERE m.conversation_id = ANY($1) AND m.at <= $2
      GROUP BY m.conversation_id, m.author_kind, m.author_id`,
    [[...new Set(kept.map((one) => one.conversationId))], until]
  );
  return new Map(
    rows.map(({ bytes, files, mark, ...one }) => [
      keyOf(one),
      { bytes, files, mark: BigInt(mark) },
    ])
  );
}

function partOf(
  kept: readonly KeptFiles[],
  counted: ReadonlyMap<string, Counted>
): RoomPart {
  let [bytes, files, mark] = [0, 0, 0n];
  for (const one of kept) {
    const its = counted.get(keyOf(one));
    bytes += its?.bytes ?? 0;
    files += its?.files ?? 0;
    mark += its?.mark ?? 0n;
  }
  return { bytes, files, mark: mark.toString() };
}

// Takes them away, one conversation after the other, and answers which messages had them.
async function takeAway(
  c: PoolClient,
  kept: readonly KeptFiles[],
  until: number
): Promise<{ files: number; from: Map<string, string[]> }> {
  let files = 0;
  const from = new Map<string, string[]>();
  for (const id of new Set(kept.map((one) => one.conversationId))) {
    const authors = kept.filter((one) => one.conversationId === id);
    // oxlint-disable-next-line no-await-in-loop -- one after the other, on the transaction's connection
    const { rows } = await c.query<{ files: number; id: string }>(
      `WITH gone AS (
         DELETE FROM message_attachments f USING messages m
          WHERE m.id = f.message_id AND m.conversation_id = $1 AND m.at <= $2
            AND EXISTS (SELECT 1 FROM unnest($3::text[], $4::text[]) AS a(kind, id)
                         WHERE a.kind = m.author_kind AND a.id IS NOT DISTINCT FROM m.author_id)
         RETURNING f.message_id
       ), each AS (SELECT message_id, count(*)::int AS files FROM gone GROUP BY message_id)
       UPDATE messages m SET files_removed = each.files,
         reply_result = CASE
           WHEN jsonb_typeof(m.reply_result) IS DISTINCT FROM 'object' THEN NULL
           WHEN m.reply_result->>'status' = 'checked' AND m.reply_result->'passed' IS DISTINCT FROM 'true'::jsonb
             THEN jsonb_set(m.reply_result - ARRAY['image', 'imageBefore'], '{status}', '"unchecked"')
           ELSE m.reply_result - ARRAY['image', 'imageBefore']
         END
       FROM each WHERE m.id = each.message_id
       RETURNING m.id, m.files_removed AS files`,
      [
        id,
        until,
        authors.map((one) => one.authorKind),
        authors.map((one) => one.authorId),
      ]
    );
    from.set(
      id,
      rows.map((row) => row.id)
    );
    files += rows.reduce((all, row) => all + row.files, 0);
  }
  return { files, from };
}

// What goes, in the transaction that decides whether it may.
async function taken(
  c: PoolClient,
  actorId: string,
  { mark, personId, until }: Asked,
  now: number
): Promise<ReleasedRoom & { from: Map<string, string[]> }> {
  // Who may do what, and who reads what, stay as they are until this ends.
  await shareAdministration(c);
  await administrator(c, actorId);
  const partNow = async (): Promise<KeptFiles[]> => {
    const shares = await sharesIn(c);
    if (personId === undefined) {
      return shares.team;
    }
    const who = shares.standing.get(personId);
    if (who === undefined) {
      return changed();
    }
    const refused = whyNot(shares, actorId, who);
    if (refused !== undefined) {
      return refuse(refused);
    }
    return unseenBy(shares, actorId, personId);
  };
  const before = await partNow();
  const { rows } = await c.query<{ id: string }>(
    "SELECT id FROM conversations WHERE id = ANY($1) ORDER BY id FOR NO KEY UPDATE",
    [before.map((one) => one.conversationId)]
  );
  const held = new Set(rows.map(({ id }) => id));
  // Read again: a message written, or deleted, while it waited for them counts too.
  const kept = await partNow();
  if (kept.length === 0) {
    return { bytes: 0, files: 0, from: new Map() };
  }
  const part = partOf(kept, await countedIn(c, kept, until));
  // None from before `until` is a change as well: told apart, any `until` would find out when the first one came.
  if (
    part.files === 0 ||
    part.mark !== mark ||
    kept.some((one) => !held.has(one.conversationId))
  ) {
    return changed();
  }
  const { files, from } = await takeAway(c, kept, until);
  if (files !== part.files) {
    return changed();
  }
  await audit(c, {
    actor: actorId,
    at: now,
    detail: { bytes: part.bytes, files },
    kind: personId === undefined ? "files.removed" : "person.files_removed",
    target: personId ?? "team",
  });
  return { bytes: part.bytes, files, from };
}

export class PostgresAttachmentRoom {
  private readonly pool: Pool;
  private readonly chat: Pick<PostgresChat, "changeChannel">;
  private readonly room: AttachmentRoom;

  constructor(
    pool: Pool,
    chat: Pick<PostgresChat, "changeChannel">,
    room = ATTACHMENT_ROOM
  ) {
    this.pool = pool;
    this.chat = chat;
    this.room = room;
  }

  // For whoever runs the installation. It holds no message up: only one with files waits for another.
  async report(
    actorId: string,
    now = Date.now()
  ): Promise<AttachmentRoomReport> {
    return await transaction(
      this.pool,
      async (c) => {
        await administrator(c, actorId);
        const shares = await sharesIn(c);
        const { standing, team, theirs } = shares;
        const unseen = new Map(
          [...theirs.keys()].map((id) => [id, unseenBy(shares, actorId, id)])
        );
        const counted = await countedIn(
          c,
          [...team, ...[...unseen.values()].flat()],
          now
        );
        const people = [...theirs].flatMap(([id, kept]): PersonRoom[] => {
          const who = standing.get(id);
          const apart = unseen.get(id) ?? [];
          const part = partOf(apart, counted);
          return who === undefined
            ? []
            : [
                {
                  id,
                  name: who.person.name,
                  used: bytesOf(kept),
                  ...(who.suspended ? { suspended: true as const } : {}),
                  ...(apart.length > 0 ? { unseen: bytesOf(apart) } : {}),
                  ...(part.files > 0 &&
                  whyNot(shares, actorId, who) === undefined
                    ? { part }
                    : {}),
                },
              ];
        });
        const part = partOf(team, counted);
        return {
          limit: this.room.team,
          people: people.toSorted((a, b) => b.used - a.used),
          personLimit: this.room.person,
          team: {
            used: bytesOf(team),
            ...(part.files > 0 ? { part } : {}),
          },
          until: now,
          used: bytesOf([...team, ...[...theirs.values()].flat()]),
        };
      },
      READ
    );
  }

  // Someone's files in conversations whoever asks doesn't read or, with no `personId`, what only the team has. Asked
  // again, or by two at once, it goes once: the other hears that nothing was left.
  async release(
    actorId: string,
    params: { mark: unknown; personId?: unknown; until: unknown },
    now = Date.now()
  ): Promise<ReleasedRoom> {
    const asked = askedOf(params);
    const { bytes, files, from } = await transaction(
      this.pool,
      async (c) => await taken(c, actorId, asked, now)
    );
    for (const [id, messages] of from) {
      for (let first = 0; first < messages.length; first += TOLD_AT_ONCE) {
        // oxlint-disable-next-line no-await-in-loop -- in the conversation's turn, one after the other
        await this.tell(id, messages.slice(first, first + TOLD_AT_ONCE));
      }
    }
    return { bytes, files };
  }

  // For the person themselves.
  async mine(personId: string): Promise<MyAttachmentRoom> {
    return await transaction(
      this.pool,
      async (c) => {
        const { limit, ownerId, person } = await reader(c, personId);
        const all = await keptFiles(drizzleOn(c));
        const kept = all.filter((one) => deletedBy(one, ownerId) === personId);
        const found = await conversationsAt(c, [
          ...new Set(kept.map((one) => one.conversationId)),
        ]);
        const read = new Map(
          found
            .filter((one) => sees(person, one, ownerId))
            .map((one) => [one.id, one])
        );
        const { rows } = await c.query<{
          agent: string | null;
          at: string;
          bytes: number;
          conversationId: string;
          id: string;
          names: string[];
          threadId: string | null;
        }>(
          `SELECT m.id, m.conversation_id AS "conversationId", m.thread_id AS "threadId", m.at,
                  CASE WHEN m.author_kind = 'agent' THEN m.author_id END AS agent,
                  sum(f.size)::float8 AS bytes, array_agg(f.name ORDER BY f.ordinal) AS names
             FROM message_attachments f JOIN messages m ON m.id = f.message_id
            WHERE m.conversation_id = ANY($1) AND ((m.author_kind = 'person' AND m.author_id = $2)
               OR (m.author_kind = 'agent' AND m.conversation_id = ANY($3)))
              AND (m.at >= $4 OR m.conversation_id = ANY($3))
            GROUP BY m.id ORDER BY bytes DESC, m.at DESC, m.id LIMIT $5`,
          [
            [...read.keys()],
            personId,
            // From before the history limit, only a private conversation still shows them.
            [...read.values()]
              .filter((one) => one.kind === "dm")
              .map((one) => one.id),
            person.role === "owner" ? 0 : limit,
            LARGEST_FILES,
          ]
        );
        return {
          largest: rows.map(
            ({ agent, at, id, threadId, ...row }): LargestFiles => ({
              ...row,
              at: Number(at),
              messageId: id,
              ...(agent === null ? {} : { agentId: agent }),
              ...(threadId === null ? {} : { threadId }),
            })
          ),
          limit: this.room.person,
          used: bytesOf(kept.filter((one) => read.has(one.conversationId))),
        };
      },
      READ
    );
  }

  // The messages as they are now, for whoever reads them now.
  private async tell(id: string, messages: string[]): Promise<void> {
    try {
      await this.chat.changeChannel(id, async (c) => {
        await shareAdministration(c);
        const at = await place(c, "", id, "FOR SHARE");
        if (at.conversation === undefined) {
          return [];
        }
        const audience = readers(at, at.conversation);
        const limit = await historyLimit(c);
        return await asRead(c, at.conversation, audience, limit, messages);
      });
    } catch {
      // They are gone already. A page that wasn't told finds out when it reads the message again.
    }
  }
}
