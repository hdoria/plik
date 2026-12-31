// A new message and its unread rows written with Drizzle in the caller's transaction (drizzle.ts): the one place a
// message of a person or an agent is inserted. What to write is decided by message-routing.ts; whether a send was already
// written, by message-receipts.ts.
import { and, eq, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import type { Message } from '../../shared/types'
import { drizzleOn } from './drizzle'
import type { Receipt } from './message-receipts'
import { RECEIPT_RETENTION_MS } from './message-receipts'
import type { NewMessage, StoredMessage } from '../message-routing'
import { toMessage } from './opening'
import { messageReceipts, messages, unread } from './schema'

// The message `id`, where a reply to it would go.
export async function storedMessage(c: PoolClient, id: string, onHidden?: (root: StoredMessage) => void): Promise<StoredMessage | undefined> {
  const [row] = await drizzleOn(c).select({ conversationId: messages.conversationId, threadId: messages.threadId, at: messages.at, hidden: sql<boolean>`${messages.savedAnswer} IS NOT NULL` }).from(messages).where(eq(messages.id, id)).limit(1)
  if (row?.hidden === true) {
    onHidden?.(row)
    return undefined
  }
  return row
}

// The message, and one unread row for each of `unreadBy`: two statements, however many people read it. The readers
// go as one array parameter, so an installation of any size stays within the protocol's limit on parameters.
// `routineRevision`: of the routine it is a run of. It stays out of the message, which goes to the page as it is.
export async function insertMessage(c: PoolClient, message: NewMessage, unreadBy: string[], routineRevision?: number, steerReplyId?: string): Promise<void> {
  const db = drizzleOn(c)
  await db.insert(messages).values({
    id: message.id,
    conversationId: message.conversationId,
    authorKind: message.author.kind,
    routineRun: message.routine ?? null,
    routineRevision: routineRevision ?? null,
    authorId: message.author.id,
    text: message.text,
    at: message.at,
    threadId: message.threadId ?? null,
    answerModel: message.answerModel ?? null,
    steerReplyId: steerReplyId ?? null,
    picked: message.picked ?? null,
    pickedWhy: message.pickedWhy ?? null,
    replyResult: message.result ?? null,
    webPages: message.webPages ?? null,
    webSearches: message.webSearches ?? null
  })
  if (unreadBy.length) await db.insert(unread).select(sql`SELECT unnest(${sql.param(unreadBy)}::text[]), ${message.id}`)
}

// Where a person's send names it: who sent it, where, and the page's id for it.
export interface ReceiptKey {
  personId: string
  conversationId: string
  clientId: string
}

// The receipt a send with this id left, if any. Read after the conversation's row was locked, so a send of the same
// id in progress has committed or failed by then.
export async function messageReceipt(c: PoolClient, key: ReceiptKey): Promise<Receipt | undefined> {
  const [row] = await drizzleOn(c)
    .select({ messageId: messageReceipts.messageId, contentHash: messageReceipts.contentHash })
    .from(messageReceipts)
    .where(and(eq(messageReceipts.personId, key.personId), eq(messageReceipts.conversationId, key.conversationId), eq(messageReceipts.clientId, key.clientId)))
    .limit(1)
  return row
}

// The receipt of a message just inserted, in its transaction: both commit or neither.
export async function insertReceipt(c: PoolClient, key: ReceiptKey, messageId: string, contentHash: string, at: number): Promise<void> {
  await drizzleOn(c).insert(messageReceipts).values({ ...key, messageId, contentHash, at })
}

// The receipts no send will ask for again go. A to-do's receipt (`task <id>`, tasks.ts) stays: it says
// where the to-do went when it is started again, and tells the agent the message came from the board.
export async function pruneReceipts(pool: Pool, now: number): Promise<void> {
  await pool.query("DELETE FROM message_receipts WHERE at < $1 AND client_id NOT LIKE 'task %'", [now - RECEIPT_RETENTION_MS])
}

// A message as a page reads it.
export async function messageById(c: PoolClient, id: string): Promise<Message | undefined> {
  const [row] = await drizzleOn(c)
    .select({ id: messages.id, conversationId: messages.conversationId, authorKind: messages.authorKind, authorId: messages.authorId, text: messages.text, at: messages.at, threadId: messages.threadId, threadArchivedAt: messages.threadArchivedAt, versionN: messages.versionN, versionCount: sql<number | null>`cardinality(${messages.versionTexts})`, editedAt: messages.editedAt, deletedAt: messages.deletedAt, answerModel: messages.answerModel, picked: messages.picked, pickedWhy: messages.pickedWhy, webPages: messages.webPages, webSearches: messages.webSearches, filesRemoved: messages.filesRemoved })
    .from(messages)
    .where(eq(messages.id, id))
    .limit(1)
  return row && toMessage({ id: row.id, conversation_id: row.conversationId, author_kind: row.authorKind as Message['author']['kind'], author_id: row.authorId, text: row.text, at: String(row.at), thread_id: row.threadId, thread_archived_at: row.threadArchivedAt === null ? null : String(row.threadArchivedAt), version_n: row.versionN, version_count: row.versionCount, edited_at: row.editedAt === null ? null : String(row.editedAt), deleted_at: row.deletedAt === null ? null : String(row.deletedAt), answer_model: row.answerModel, picked: row.picked, picked_why: row.pickedWhy, web_pages: row.webPages, web_searches: row.webSearches, files_removed: row.filesRemoved })
}
