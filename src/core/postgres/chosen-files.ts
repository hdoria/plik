// The files already in a conversation that a person lets the agents a message
// of theirs calls read (docs/postgres-agents.md, "A file already in the
// conversation"). One rule, asked when that message is written, each time the
// files are about to leave and again before the answer is published: each came
// with a message from before that one, where it was written, which the person
// reads now and so does everyone who will read the answer. Who sent it doesn't
// matter: whoever asks could save it and attach it again.
import type { PoolClient } from "pg";

import type { Conversation, Person } from "../../shared/types";
import type { AttachmentKind } from "./attachments";
import { everyReaderSees, READS_MESSAGE } from "./message-readers";
import { historyLimit } from "./opening";

// The message that asks, by whom and where.
export interface Asking {
  conversation: Conversation;
  person: Pick<Person, "id" | "role">;
  requestId: string;
}

export interface ChosenFile {
  // Who sent it, as they are called now.
  author: string;
  authorId: string | null;
  byAgent: boolean;
  id: string;
  kind: AttachmentKind;
  // The message it came with.
  messageId: string;
  mime: string;
  name: string;
  size: number;
}

export type WithData<T> = T & { data: Buffer };

// `q` is the message that asks, and never one of those (`m`) whose files it may
// bring along for this person.
const ASKS =
  "JOIN messages q ON q.id = $2 AND q.conversation_id = m.conversation_id";
const FROM_HERE = `m.conversation_id = $3 AND m.seq < q.seq AND m.deleted_at IS NULL AND m.author_kind IN ('person', 'agent')
    AND (m.thread_id IS NOT DISTINCT FROM q.thread_id OR m.id = q.thread_id)
    AND m.at >= $4
    AND NOT EXISTS (SELECT 1 FROM conversation_people cp
                     WHERE $5::boolean AND cp.conversation_id = m.conversation_id AND cp.person_id = $6
                       AND NOT (cp.kept_access OR ${READS_MESSAGE}))`;

const placeOf = async (
  c: PoolClient,
  { conversation, person, requestId }: Asking
): Promise<unknown[]> => {
  // The owner alone reads a channel from before the installation's first invite.
  const everything = conversation.kind !== "channel" || person.role === "owner";
  return [
    requestId,
    conversation.id,
    everything ? 0 : await historyLimit(c),
    conversation.people !== undefined,
    person.id,
  ];
};

// The ids a client asked for, each once. Undefined: one of them can't be a
// file's (attachments.ts).
const FILE_ID = /^[\da-f-]{36}$/u;
export const askedFiles = (ids: readonly string[]): string[] | undefined =>
  ids.every((id) => FILE_ID.test(id)) ? [...new Set(ids)] : undefined;

// These files, in this order. Undefined when one of them isn't there for this
// person, which says nothing of whether it is anywhere else.
export async function chosenFiles(
  c: PoolClient,
  asking: Asking,
  ids: readonly string[]
): Promise<ChosenFile[] | undefined> {
  const { rows } = await c.query<ChosenFile>(
    `SELECT f.id, f.message_id AS "messageId", f.kind, f.name, f.mime, f.size, m.author_id AS "authorId",
            m.author_kind = 'agent' AS "byAgent",
            coalesce(CASE m.author_kind WHEN 'agent' THEN (SELECT a.name FROM agents a WHERE a.id = m.author_id)
                                        ELSE (SELECT p.name FROM people p WHERE p.id = m.author_id) END, '') AS author
       FROM message_attachments f JOIN messages m ON m.id = f.message_id ${ASKS}
      WHERE f.id = ANY($1) AND ${FROM_HERE}`,
    [ids, ...(await placeOf(c, asking))]
  );
  const found = new Map(rows.map((file) => [file.id, file]));
  const files = ids.flatMap((id) => found.get(id) ?? []);
  return files.length === ids.length ? files : undefined;
}

// Whether everyone who reads the conversation reads each of these messages.
export async function readByAll(
  c: PoolClient,
  conversation: Conversation,
  messageIds: readonly string[]
): Promise<boolean> {
  for (const id of new Set(messageIds)) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, on the transaction's connection
    if (!(await everyReaderSees(c, conversation, id))) {
      return false;
    }
  }
  return true;
}

// The files with their bytes, while they may leave.
export async function chosenToSend(
  c: PoolClient,
  asking: Asking,
  ids: readonly string[]
): Promise<WithData<ChosenFile>[] | undefined> {
  const files = await chosenFiles(c, asking, ids);
  const open =
    files !== undefined &&
    (await readByAll(
      c,
      asking.conversation,
      files.map((file) => file.messageId)
    ));
  if (!open) {
    return undefined;
  }
  const { rows } = await c.query<{ data: Buffer; id: string }>(
    "SELECT id, data FROM message_attachments WHERE id = ANY($1)",
    [ids]
  );
  const bytes = new Map(rows.map(({ data, id }) => [id, data]));
  const sent = files.flatMap((file) => {
    const data = bytes.get(file.id);
    return data === undefined ? [] : [{ ...file, data }];
  });
  return sent.length === ids.length ? sent : undefined;
}

// Whether an answer that may quote files of these messages may be published:
// they are all still there, for whoever asked and for everyone else. Not whether
// the files are: they may have been taken away since to make room.
export async function sourcesStand(
  c: PoolClient,
  asking: Asking,
  messageIds: readonly string[]
): Promise<boolean> {
  const ids = [...new Set(messageIds)];
  const { rows } = await c.query<{ id: string }>(
    `SELECT m.id FROM messages m ${ASKS} WHERE m.id = ANY($1) AND ${FROM_HERE}`,
    [ids, ...(await placeOf(c, asking))]
  );
  return (
    rows.length === ids.length && (await readByAll(c, asking.conversation, ids))
  );
}
