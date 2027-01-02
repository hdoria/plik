// Reading back what a conversation holds on PostgreSQL: a page further back (olderMessages), a thread whole
// (threadMessages) and the message search (searchMessages), with the rules and answers of the SQLite core
// (those methods in src/core/index.ts, Db.messagesBefore and Db.recentMessages in src/core/db.ts, People.pageFor
// in src/core/people.ts and src/core/message-search.ts), made asynchronous.
//
// Each call reads one read-only REPEATABLE READ snapshot, as an opening does: who the person is now and who
// is in the conversation come from the database, never from the caller, whose id alone is taken. Someone
// taken out of a closed channel is refused its pages and threads with the SQLite error, and searching finds
// nothing of it, from the moment the change that took them out committed. Each call runs a fixed number of
// queries, however many conversations there are.
//
// A page and a thread carry each message's attachments' details (attachment-store.ts). One attachment's file, and a
// text attachment's text, are read the same way, for whoever reads its message now (attachmentFile, attachmentText).
//
// A page and a thread know how large they are before they read any text (weigh): one over what whoever asks lets
// through lets go of its connection, waits (LargePage) and is then read from the start, access included.
//
// Searches don't take the local core's 'busy' pause.
import { createHash } from 'node:crypto'
import { inArray } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { seesAgent } from '../../shared/access'
import { foldText } from '../../shared/fold-text'
import { L } from '../../shared/lang'
import { REOPEN_MOST } from '../../shared/reading-places'
import type { Params } from '../../shared/rpc'
import type { Conversation, Message, MessageHit, Person, PersonAccess, Role } from '../../shared/types'
import { snippetOf } from '../message-snippet'
import { attachmentAt, attachmentData, withAttachments } from './attachment-store'
import { withReactions } from './reaction-store'
import { messageReceipt } from './message-store'
import { attachedText } from './attachments'
import type { AttachmentKind } from './attachments'
import { mayContain } from './message-match'
import { visibleAt } from '../message-routing'
import { historyLimit, KIND_COLUMNS, threadSummaryBytes, threadSummaryColumn, sees, toConversation, toMessage, type ConversationRow, type MessageRow } from './opening'
import { drizzleOn } from './drizzle'
import { agents } from './schema'
import { transaction } from './transaction'
import { Refusal } from './refusal'

// As on SQLite: messages outside threads per page further back (PAGE in src/core/index.ts), the search's
// limits (src/core/message-search.ts) and the newest rows it reads (SEARCH_SCAN_ROWS in src/core/db.ts).
const PAGE = 100
const THREAD = 100_000
// Budget text as UTF-8 before loading it. Leave room for JSON, the JS strings, the line and concurrent calls.
const PART_BYTES = 4 * 1024 * 1024
const LEGACY_BYTES = 16 * 1024 * 1024
// What a message counts for besides its text: its ids, times and names, as the answer writes them out.
const MESSAGE_BYTES = 512
const SEARCH_MIN = 2
const SEARCH_MAX_QUERY = 200
const SEARCH_SCAN = 300
const SEARCH_SHOW = 8
const SEARCH_WINDOW_DAYS = 180
const SEARCH_SCAN_ROWS = 20_000
// How many candidates a search asks for: the next number only when the one before wasn't enough.
const SEARCH_READS = [64, 1024, SEARCH_SCAN_ROWS]

export const MESSAGE = 'id, conversation_id, author_kind, author_id, text, at, thread_id, thread_archived_at, routine_run, version_n, cardinality(version_texts) AS version_count, edited_at, deleted_at, picked, picked_why, answer_model, web_pages, web_searches, reply_result, files_removed'

// Who reads, as the database has them now.
export interface Reader {
  person: Person
  ownerId: string
  limit: number
}

// What a page or thread over `above` bytes waits on before it is read. `wait` is told its size once nothing is held
// for it, and rejects when it must not be read any more. `count` gets the new size once the turn starts, before the
// messages are loaded. Not given: every one is read at once.
export interface LargePage {
  above: number
  wait: (bytes: number) => Promise<void>
  count: (bytes: number) => void
}

// A page or thread over the size it may have: nothing of it was read.
class TooLargeError extends Error {
  readonly bytes: number

  constructor(bytes: number) {
    super('Larger than what is read at once')
    this.name = 'TooLargeError'
    this.bytes = bytes
  }
}

// From when this person reads the conversation, as visibleAt decides it: a channel's messages from before the history
// limit are the owner's.
export function floorFor(r: Reader, conv: Conversation): number {
  return visibleAt(r.person, conv, Number.MIN_SAFE_INTEGER, r.limit) ? Number.MIN_SAFE_INTEGER : r.limit
}

// The line in place of what is from before the history limit.
function earlierLine(r: Reader, conv: Conversation): Message {
  return { id: `heritage:${conv.id}`, conversationId: conv.id, author: { kind: 'system' }, text: L('core.people.earlierHistoryVisibleToThe'), at: r.limit }
}

// These selected messages, as this person reads them: how many come from before `floor`, where they start.
// PostgreSQL knows how long message and summary text is without reading it.
async function weigh(c: PoolClient, selected: string, args: unknown[], floor: number, count: (bytes: number) => void): Promise<number> {
  const from = `$${args.length + 1}`
  const { rows } = await c.query<{ bytes: string; hidden: string }>(
    `SELECT coalesce(sum(octet_length(m.text) + coalesce(octet_length(m.reply_result::text), 0) + ${threadSummaryBytes('$3', '$4')} + ${MESSAGE_BYTES}) FILTER (WHERE m.at >= ${from}), 0) AS bytes,
       count(*) FILTER (WHERE m.at < ${from}) AS hidden FROM (${selected}) m`,
    [...args, floor]
  )
  // Old apps expect the entire result. Never give them a prefix that looks complete.
  const bytes = Number(rows[0]?.bytes ?? 0)
  if (bytes > LEGACY_BYTES) { throw new Error('History requires pagination') }
  count(bytes)
  return Number(rows[0]?.hidden ?? 0)
}

// Read at once when it is no larger than it may be. A larger one waits with no connection nor snapshot held, and is read
// anew after it: what its person lost while waiting is not in it.
async function readWeighed<T>(pool: Pool, large: LargePage | undefined, fn: (c: PoolClient, count: (bytes: number) => void) => Promise<T>): Promise<T> {
  const upTo = large?.above ?? Infinity
  try {
    return await read(pool, async (c) => await fn(c, (bytes) => {
      if (bytes > upTo) {
        throw new TooLargeError(bytes)
      }
    }))
  } catch (error) {
    if (!(error instanceof TooLargeError) || large === undefined) {
      throw error
    }
    await large.wait(error.bytes)
    return await read(pool, async (c) => await fn(c, large.count))
  }
}

// How many replies these messages have, counted up to `most`.
async function repliesTo(c: PoolClient, ids: string[], most: number): Promise<number> {
  const { rows } = await c.query<{ replies: number }>('SELECT count(*)::int AS replies FROM (SELECT 1 FROM messages WHERE saved_answer IS NULL AND thread_id = ANY($1) LIMIT $2) r', [ids, most])
  return rows[0]?.replies ?? 0
}

// Read only sizes and keys until the page has a turn. The cursor is the last visible message,
// never an offset into a list that can change between calls. Recheck its conversation and
// history limit in this transaction, even if it came from a different tab.
interface HistoryPart {
  messages: Message[]
  next?: string
}

function checkEnd(cursor: string | undefined): void {
  if (cursor !== undefined && cursor.length > 0) {
    throw new Error('History changed during pagination')
  }
}

interface PageRange {
  oldest: number
  before: number
}

type Slice = { root: string } | PageRange

// The whole range stays in SQL, including replies to roots tied at either edge. The legacy
// reader weighs the same range before reading any text, even on a jump across years.
const inPage = (before: '$5' | '$7'): string =>
  `coalesce(m.thread_id, m.id) IN (SELECT id FROM messages WHERE saved_answer IS NULL AND conversation_id = $1
    AND thread_id IS NULL AND at >= $2 AND at < ${before})`

async function partOf(c: PoolClient, r: Reader, conv: Conversation, range: Slice, cursor: string, count: (bytes: number) => void): Promise<HistoryPart & { hidden: number }> {
  const floor = floorFor(r, conv)
  const thread = 'root' in range
  const within = thread
    ? '(m.id = $2 OR m.thread_id = $2)'
    : inPage('$7')
  const args = [conv.id, thread ? range.root : range.oldest, r.person.id, r.limit, floor, cursor, ...(thread ? [] : [range.before])]
  // A version switch can hide the cursor after it was sent. Use only its position,
  // with the same conversation, history floor and page or thread boundaries.
  const cursorWithin = thread ? within : `(${within} OR (m.thread_id IS NULL AND m.at >= $2 AND m.at < $7))`
  // Keep the root first, including when a reply shares its timestamp. The extra row tells us
  // whether to offer another page. A hidden root gets the same single notice as a hidden page.
  const { rows } = await c.query<{ id: string | null; bytes: number; hidden: number; anchored: boolean }>(
    `WITH candidates AS NOT MATERIALIZED (
       SELECT m.id, m.at, m.seq, ${thread ? 'm.id <> $2' : 'false'} AS reply,
         octet_length(m.text) + ${threadSummaryBytes('$3', '$4')} + ${MESSAGE_BYTES} AS bytes
       FROM messages m WHERE m.saved_answer IS NULL AND m.conversation_id = $1 AND ${within}
     ), visible AS NOT MATERIALIZED (SELECT * FROM candidates WHERE at >= $5),
     anchor AS (
       SELECT m.at, m.seq, ${thread ? 'm.id <> $2' : 'false'} AS reply
       FROM messages m WHERE m.id = $6 AND m.conversation_id = $1 AND m.at >= $5 AND ${cursorWithin}
     ), part AS (
       SELECT * FROM visible WHERE $6 = '' OR (reply, at, seq) > (SELECT reply, at, seq FROM anchor)
       ORDER BY reply, at, seq LIMIT ${PAGE + 1}
     )
     SELECT part.id, part.bytes, earlier.hidden, EXISTS (SELECT 1 FROM anchor) AS anchored FROM
       (SELECT count(*)::int AS hidden FROM (SELECT 1 FROM candidates WHERE at < $5 LIMIT 2) h) earlier
       LEFT JOIN part ON true ORDER BY part.reply, part.at, part.seq`,
    args
  )
  const { hidden = 0 } = rows[0] ?? {}
  const notice = !cursor && hidden > 0
  const ids: string[] = []
  let bytes = 0
  let next: string | undefined
  for (const row of rows) {
    if (row.id === null) {
      // The rest may have been hidden since this valid cursor was sent.
      if (!row.anchored) {
        checkEnd(cursor)
      }
      break
    }
    if (ids.length >= PAGE - Number(notice) || (ids.length > 0 && bytes + row.bytes > PART_BYTES)) {
      next = ids.at(-1)
      break
    }
    ids.push(row.id)
    bytes += row.bytes
  }
  count(bytes)
  const found = await c.query<MessageRow>(
    `SELECT ${MESSAGE}, ${KIND_COLUMNS}, ${threadSummaryColumn('$3', '$4')} FROM messages m
     WHERE m.saved_answer IS NULL AND m.conversation_id = $1 AND m.id = ANY($2) ORDER BY array_position($2::text[], m.id)`,
    [conv.id, ids, r.person.id, r.limit]
  )
  const shown = found.rows.map(toMessage)
  if (notice) { shown.unshift(earlierLine(r, conv)) }
  const messages = await withReactions(c, await withAttachments(c, shown))
  return { messages, hidden, ...(next === undefined ? {} : { next }) }
}

// A deletion can move the hundredth root or remove the target of a jump while leaving the
// cursor in place. Reject the continuation before it can advance since over unread messages.
// Keep the boundary (which may predate the reader's access) out of the clear. Access and the
// range are always determined afresh from the database, never taken from the cursor.
async function pagePart(c: PoolClient, r: Reader, conv: Conversation, range: PageRange, cursor: string, count: (bytes: number) => void): Promise<HistoryPart & { hidden: number }> {
  const bounds = [conv.id, range.oldest, range.before, floorFor(r, conv)]
  const prefix = `${createHash('sha256').update(JSON.stringify(bounds)).digest('base64url')}.`
  if (cursor && (!cursor.startsWith(prefix) || cursor.length === prefix.length)) {
    throw new Error('History changed during pagination')
  }
  const { next, ...part } = await partOf(c, r, conv, range, cursor.slice(prefix.length), count)
  return next === undefined ? part : { ...part, next: prefix + next }
}

async function pageEdge(c: PoolClient, conv: Conversation, p: { before: number; through?: string }): Promise<{ from?: number; edge?: number }> {
  const target = p.through ? await messageAt(c, p.through) : undefined
  const start = target?.threadId ? await messageAt(c, target.threadId) : target
  const from = start?.conversationId === conv.id ? start.at : undefined
  // Without `through`, back to the PAGE-th message, and every other one of its millisecond: the next page
  // starts before it, so a page never splits the messages of one millisecond. SQLite cuts there, and its next
  // page skips the rest of them.
  const edge = from ?? (await c.query<{ at: string }>('SELECT at FROM messages WHERE saved_answer IS NULL AND conversation_id = $1 AND thread_id IS NULL AND at < $2 ORDER BY at DESC, seq DESC OFFSET $3 LIMIT 1', [conv.id, p.before, PAGE - 1])).rows[0]?.at
  return { edge: edge === undefined ? undefined : Number(edge), from }
}

// A page further back in a conversation the person reads: the PAGE messages outside threads before `before`,
// with any others of the oldest one's millisecond (all of them back to `through`'s, when it is a message of
// this conversation, from its thread's first one), with their replies. `since`: from when it's whole now, 0
// once all of it is or past the history limit. `reopening`: only while `through` is near enough to open there
// (REOPEN_MOST), and otherwise nothing but `far`. It is asked for: whoever comes for a message, from a search or a link,
// gets it however far it is, and the phone apps ask for both the same way.
export function olderMessages(pool: Pool, who: Pick<Person, 'id'>, p: { conversationId: string; before: number; through?: string; reopening?: boolean; cursor?: string }, large?: LargePage): Promise<HistoryPart & { since: number; far?: true }> {
  return readWeighed(pool, large, async (c, count) => {
    const r = await reader(c, who.id)
    const conv = reach(r, await conversationAt(c, p.conversationId))
    const { edge, from } = await pageEdge(c, conv, p)
    // One more than the reopening limit suffices to decide if the target is too far.
    const most = p.reopening === true && from !== undefined ? REOPEN_MOST + 1 : null
    // The lower bound is known for a jump or a full page. Avoid loading a long list of root ids into the server.
    const limit = most ?? PAGE
    const { rows: ids } = await c.query<{ id: string; at: string }>('SELECT id, at FROM messages WHERE saved_answer IS NULL AND conversation_id = $1 AND thread_id IS NULL AND at < $2 AND at >= $3 ORDER BY at DESC, seq DESC LIMIT $4', [conv.id, p.before, edge ?? 0, limit])
    if (most !== null && ids.length > PAGE) {
      const replies = await repliesTo(c, ids.map((m) => m.id), most)
      if (ids.length + replies >= most) {
        checkEnd(p.cursor)
        count(0)
        return { messages: [], since: p.before, far: true }
      }
    }
    const oldest = ids.length ? Number(edge ?? ids.at(-1)!.at) : Math.min(p.before, from ?? p.before)
    const more = (await c.query('SELECT 1 FROM messages WHERE saved_answer IS NULL AND conversation_id = $1 AND thread_id IS NULL AND at < $2 LIMIT 1', [conv.id, oldest])).rows.length > 0
    const since = more ? oldest : 0
    if (!ids.length) {
      checkEnd(p.cursor)
      count(0)
      return { messages: [], since }
    }
    if (p.cursor !== undefined) {
      const { hidden, ...part } = await pagePart(c, r, conv, { oldest, before: p.before }, p.cursor, count)
      return { ...part, since: hidden > 1 ? 0 : since }
    }
    const floor = floorFor(r, conv)
    const selection = `FROM messages m WHERE m.saved_answer IS NULL AND m.conversation_id = $1 AND ${inPage('$5')}`
    const args = [conv.id, oldest, r.person.id, r.limit, p.before]
    const hidden = await weigh(c, `SELECT * ${selection}`, args, floor, count)
    const shown = (await c.query<MessageRow>(`SELECT ${MESSAGE}, ${KIND_COLUMNS}, ${threadSummaryColumn('$3', '$4')} ${selection} AND at >= $6 ORDER BY at, seq`, [...args, floor])).rows.map(toMessage)
    // The history notice replaces the hidden messages. The cursor changes when the page got shorter.
    return { messages: await withReactions(c, await withAttachments(c, hidden ? [earlierLine(r, conv), ...shown] : shown)), since: hidden > 1 ? 0 : since }
  })
}

// A thread whole, in a conversation the person reads: the message that started it and its replies. One
// that isn't there: nothing.
export function threadMessages(pool: Pool, who: Pick<Person, 'id'>, p: { rootId: string; cursor?: undefined }, large?: LargePage): Promise<Message[]>
export function threadMessages(pool: Pool, who: Pick<Person, 'id'>, p: { rootId: string; cursor?: string }, large?: LargePage): Promise<Message[] | HistoryPart>
export function threadMessages(pool: Pool, who: Pick<Person, 'id'>, p: { rootId: string; cursor?: string }, large?: LargePage): Promise<Message[] | HistoryPart> {
  return readWeighed(pool, large, async (c, count) => {
    const r = await reader(c, who.id)
    const root = await messageAt(c, p.rootId)
    if (!root) {
      checkEnd(p.cursor)
      count(0)
      return p.cursor === undefined ? [] : { messages: [] }
    }
    const conv = reach(r, await conversationAt(c, root.conversationId))
    if (p.cursor !== undefined) {
      const { messages, next } = await partOf(c, r, conv, { root: root.id }, p.cursor, count)
      return { messages, ...(next === undefined ? {} : { next }) }
    }
    const floor = floorFor(r, conv)
    const selection = 'SELECT * FROM messages WHERE saved_answer IS NULL AND conversation_id = $1 AND (id = $2 OR thread_id = $2) ORDER BY (id = $2) DESC, at DESC, seq DESC LIMIT $5'
    const args = [conv.id, root.id, r.person.id, r.limit, THREAD + 1]
    const hidden = await weigh(c, selection, args, floor, count)
    const result = await c.query<MessageRow>(
      `SELECT ${MESSAGE}, ${KIND_COLUMNS}, ${threadSummaryColumn('$3', '$4')} FROM (${selection}) m
       WHERE at >= $6 ORDER BY (id = $2) DESC, at DESC, seq DESC`,
      [...args, floor]
    )
    // The message that started it is first, unless it is from before the history limit.
    const found = result.rows.map(toMessage)
    const start = found[0]?.id === root.id ? found.splice(0, 1) : []
    return withReactions(c, await withAttachments(c, [...(hidden ? [earlierLine(r, conv)] : []), ...start, ...found.reverse()]))
  })
}

// A search reads one snapshot, and no statement of it holds the database for longer than this: it fails then, as any
// other, and never answers that there is nothing. jit: as in SNAPSHOT (opening.ts).
const SEARCH = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL jit = off; SET LOCAL statement_timeout = '10s'"

// Of the newest messages of these conversations, those that may have the words, newest first. Their places are put in
// order before any text is read, and then PostgreSQL goes through the texts only until it has as many as asked for:
// OFFSET 0 keeps it from going through the whole table instead. A place (ctid) holds still within one statement.
const CANDIDATES = `WITH newest AS MATERIALIZED (
    SELECT ctid AS place, at, seq FROM messages WHERE saved_answer IS NULL AND conversation_id = ANY($1) AND at > $2 ORDER BY at DESC, seq DESC LIMIT $3
  )
  SELECT m.* FROM newest CROSS JOIN LATERAL (
    SELECT id, conversation_id, author_kind, author_id, text, at, thread_id, routine_run FROM messages WHERE ctid = newest.place AND text ~ $4 OFFSET 0
  ) m ORDER BY newest.at DESC, newest.seq DESC LIMIT $5`

// The messages with these words, newest first, in the conversations the person reads (one of them, when
// named) and of those only what they see: the same rule as the history. Without accents or case, in the
// newest messages of the last days, as on SQLite.
export function searchMessages(pool: Pool, who: Pick<Person, 'id'>, p: { q: string; conversationId?: string }, now = Date.now()): Promise<MessageHit[]> {
  return transaction(pool, async (c) => {
    const r = await reader(c, who.id)
    const query = p.q.trim().slice(0, SEARCH_MAX_QUERY)
    if (query.length < SEARCH_MIN) return []
    const convs = (await conversations(c, p.conversationId)).filter((conv) => sees(r.person, conv, r.ownerId))
    if (!convs.length) return []
    const byId = new Map(convs.map((conv) => [conv.id, conv]))
    const newest = await newestWith(c, r, byId, query, now)
    const hits = newest.slice(0, SEARCH_SHOW)
    const names = await namesOf(c, r.person, byId, hits)
    return hits.map((m): MessageHit => ({
      conversationId: m.conversationId, messageId: m.id, ...(m.threadId ? { threadId: m.threadId } : {}),
      at: m.at, author: authorOf(m, names), where: whereOf(r, byId.get(m.conversationId)!, names), snippet: snippetOf(m.text, query)
    }))
  }, SEARCH)
}

// At least the hits to show, when there are as many. A few candidates nearly always have them. When they don't, for
// what the person doesn't see or foldText refuses, it asks for more, from the newest again, and last for all of them.
async function newestWith(c: PoolClient, r: Reader, byId: Map<string, Conversation>, query: string, now: number): Promise<Message[]> {
  const words = foldText(query)
  const args = [[...byId.keys()], now - SEARCH_WINDOW_DAYS * 86_400_000, SEARCH_SCAN_ROWS, mayContain(query)]
  let visible: Message[] = []
  for (const most of SEARCH_READS) {
    // oxlint-disable-next-line no-await-in-loop -- It asks again only when the answer before wasn't enough.
    const { rows } = await c.query<MessageRow>(CANDIDATES, [...args, most])
    const found = rows.filter((m) => foldText(m.text).includes(words)).slice(0, SEARCH_SCAN).map(toMessage)
    // Each conversation goes through the history's rule; the "earlier history" line it adds isn't a hit.
    const groups = new Map<string, Message[]>()
    for (const m of found) groups.set(m.conversationId, [...(groups.get(m.conversationId) ?? []), m])
    visible = [...groups.values()].flatMap((list) => pageFor(r, byId.get(list[0]!.conversationId)!, list).filter((m) => !m.id.startsWith('heritage:'))).sort((x, y) => y.at - x.at)
    const last = visible[SEARCH_SHOW - 1]
    const end = rows.at(-1)
    // Messages of one millisecond come by conversation: one not read yet could go before a last hit of the same one.
    if (!end || rows.length < most || found.length === SEARCH_SCAN || (last && last.at > Number(end.at))) {
      break
    }
  }
  return visible
}

// One attachment and its bytes, when the person reads its message now: they are here, they read its conversation,
// and its message is not from before the history limit for them. Otherwise nothing, the same for an attachment that
// isn't there: asked again on every download, so a revocation counts from its commit.
export interface AttachmentDetails {
  name: string
  kind: AttachmentKind
  mime: string
  size: number
}
export interface AttachmentFile extends AttachmentDetails {
  data: Buffer
}

export function attachmentFile(pool: Pool, who: Pick<Person, 'id'>, id: string): Promise<AttachmentFile | undefined> {
  return read(pool, async (c) => {
    const found = await attachmentAt(c, id)
    if (!found || !(await readableAttachments(c, who.id, [found])).length) return undefined
    const data = await attachmentData(c, id)
    return data && { name: found.name, kind: found.kind, mime: found.mime, size: found.size, data }
  })
}

// Downloads, copies and links in Documents check all referenced conversations in the caller's transaction.
export async function readableAttachments<T extends { conversationId: string; at: number }>(c: PoolClient, personId: string, files: T[]): Promise<T[]> {
  if (!files.length) return []
  const r = await reader(c, personId).catch((error: unknown) => {
    if (error instanceof Refusal) return undefined
    throw error
  })
  if (!r) return []
  const ids = [...new Set(files.map((file) => file.conversationId))]
  const { rows } = await c.query<ConversationRow>(`${CONVERSATION} WHERE c.id = ANY($1) GROUP BY c.id`, [ids])
  const readable = new Map(rows.map(toConversation).filter((conv) => sees(r.person, conv, r.ownerId)).map((conv) => [conv.id, conv]))
  return files.filter((file) => {
    const conv = readable.get(file.conversationId)
    return conv && visibleAt(r.person, conv, file.at, r.limit)
  })
}

// A text attachment's text, for the side panel (artifactText), under the same rule. Null for anything else.
export async function attachmentText(pool: Pool, who: Pick<Person, 'id'>, id: string): Promise<string | null> {
  const file = await attachmentFile(pool, who, id)
  return file ? attachedText(file) : null
}

function read<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  return transaction(pool, fn, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
}

// The person, while they have access, the owner and the history limit.
export async function reader(c: PoolClient, personId: string): Promise<Reader> {
  const { rows } = await c.query<{ id: string; name: string; role: Role; about: string; access: PersonAccess | null }>(
    `SELECT id, name, role, about, effective_access(id, access) AS access FROM people WHERE active AND (id = $1 OR role = 'owner')`,
    [personId]
  )
  const row = rows.find((q) => q.id === personId)
  if (!row) throw new Refusal(L('core.people.thatPersonIsNoLongerHere'))
  const person: Person = { id: row.id, name: row.name, role: row.role, about: row.about, ...(row.access ? { access: row.access } : {}) }
  return { person, ownerId: rows.find((q) => q.role === 'owner')?.id ?? '', limit: await historyLimit(c) }
}

// The conversation, when the person reads it; otherwise why not, as People.conversationError says it.
function reach(r: Reader, conv: Conversation | undefined): Conversation {
  if (!conv) throw new Refusal(L('core.people.thatConversationNoLonger'))
  if (!sees(r.person, conv, r.ownerId)) throw new Refusal(L('core.people.thatConversationBelongsTo'))
  return conv
}

// As People.pageFor: before the history limit a channel's messages are the owner's, with one line in their place.
function pageFor(r: Reader, conv: Conversation, messages: Message[]): Message[] {
  const floor = floorFor(r, conv)
  const shown = messages.filter((m) => m.at >= floor)
  return shown.length === messages.length ? shown : [earlierLine(r, conv), ...shown]
}

const CONVERSATION = `SELECT c.id, c.kind, c.name, c.closed, c.label, c.pair, c.owner, c.created_by, c.created_at, c.topic, c.threads, c.archived, c.kept_at, c.agent_ids, c.answers, c.lead_agent_id,
         coalesce(json_agg(json_build_object('id', cp.person_id, 'since', cp.joined_at) ORDER BY cp.joined_at, cp.person_id)
           FILTER (WHERE cp.person_id IS NOT NULL), '[]') AS people
    FROM conversations c LEFT JOIN conversation_people cp ON cp.conversation_id = c.id`

async function conversationAt(c: PoolClient, id: string): Promise<Conversation | undefined> {
  const row = (await c.query<ConversationRow>(`${CONVERSATION} WHERE c.id = $1 GROUP BY c.id`, [id])).rows[0]
  return row && toConversation(row)
}

// Every conversation, or the one named.
export async function conversations(c: PoolClient, id?: string): Promise<Conversation[]> {
  const { rows } = id === undefined ? await c.query<ConversationRow>(`${CONVERSATION} GROUP BY c.id ORDER BY c.created_at, c.id`) : await c.query<ConversationRow>(`${CONVERSATION} WHERE c.id = $1 GROUP BY c.id`, [id])
  return rows.map(toConversation)
}

// The conversations with these ids, whoever reads them.
export async function conversationsNamed(c: PoolClient, ids: string[]): Promise<Conversation[]> {
  const { rows } = await c.query<ConversationRow>(`${CONVERSATION} WHERE c.id = ANY($1) GROUP BY c.id`, [ids])
  return rows.map(toConversation)
}

// The names now of those of these conversations that this person reads, by id. None set aside.
export async function namesRead(c: PoolClient, who: Pick<Reader, 'person' | 'ownerId'>, ids: string[]): Promise<Map<string, string>> {
  const { rows } = await c.query<ConversationRow>(`${CONVERSATION} WHERE c.id = ANY($1) AND NOT c.archived GROUP BY c.id`, [ids])
  return new Map(rows.map(toConversation).filter((conv) => sees(who.person, conv, who.ownerId)).map((conv) => [conv.id, conv.name]))
}

async function messageAt(c: PoolClient, id: string): Promise<{ id: string; conversationId: string; threadId: string | null; at: number } | undefined> {
  const { rows: [row] } = await c.query<Pick<MessageRow, 'id' | 'conversation_id' | 'thread_id' | 'at'>>('SELECT id, conversation_id, thread_id, at FROM messages WHERE id = $1 AND saved_answer IS NULL', [id])
  return row && { id: row.id, conversationId: row.conversation_id, threadId: row.thread_id, at: Number(row.at) }
}

interface SearchNames {
  people: Map<string, string>
  agents: Map<string, string>
  routines: Map<string, string>
}

// A shared channel can contain an answer by an agent the reader cannot see.
// Resolve only visible names, including a DM's agent when the person wrote the hit.
export async function namesOf(c: PoolClient, person: Person, byId: Map<string, Conversation>, hits: Message[]): Promise<SearchNames> {
  const ids = new Set<string>()
  const routineIds: string[] = []
  for (const m of hits) {
    const conv = byId.get(m.conversationId)!
    if (conv.kind === 'dm') ids.add(conv.name)
    if (m.author.kind === 'agent') ids.add(m.author.id)
    if (m.author.kind === 'routine') routineIds.push(m.author.id)
  }
  const visible = [...ids].filter(id => seesAgent(person, [], id))
  const authors = visible.length ? await drizzleOn(c).select({ id: agents.id, name: agents.name }).from(agents).where(inArray(agents.id, visible)) : []
  const everyone = (await c.query<{ id: string; name: string }>('SELECT id, name FROM people')).rows
  const routines = routineIds.length ? (await c.query<{ id: string; name: string }>('SELECT id, name FROM routines WHERE id = ANY($1)', [routineIds])).rows : []
  return {
    // Whoever wrote it, with access or not: the message is there to read, and its page names them too (former-names.ts).
    people: new Map(everyone.map((q) => [q.id, q.name])),
    agents: new Map(authors.map(a => [a.id, a.name])),
    routines: new Map(routines.map((q) => [q.id, q.name]))
  }
}

export function authorOf(m: Message, names: SearchNames): string {
  const author = m.author
  if (author.kind === 'agent') return names.agents.get(author.id) ?? ''
  if (author.kind === 'person') return names.people.get(author.id) ?? ''
  if (author.kind === 'routine') return m.routine?.name || names.routines.get(author.id) || L('core.messageSearch.routine')
  return author.kind === 'system' ? 'Tucano' : ''
}

export function whereOf(r: Reader, conv: Conversation, names: SearchNames): string {
  if (conv.pair) {
    const other = conv.people?.find((q) => q.id !== r.person.id)?.id
    return (other && names.people.get(other)) || ''
  }
  return conv.kind === 'channel' ? `#${conv.label || conv.name}` : names.agents.get(conv.name) ?? ''
}

// What attachmentFile finds, without its bytes, for whoever only asks what it is (HEAD): up to 5 MiB stay in the
// database.
export async function attachmentDetails(pool: Pool, who: Pick<Person, 'id'>, id: string): Promise<AttachmentDetails | undefined> {
  return await read(pool, async (c) => {
    const found = await attachmentAt(c, id)
    const [readable] = await readableAttachments(c, who.id, found ? [found] : [])
    return readable && { name: readable.name, kind: readable.kind, mime: readable.mime, size: readable.size }
  })
}

// Whether this person's send with that id was written there, for a page that lost its answer and only asks: nothing is
// written, and one still on its way isn't waited for. Only of their own, in a conversation that they still read.
export async function messageSent(pool: Pool, who: Pick<Person, 'id'>, { clientId, conversationId }: Params<'messageSent'>): Promise<boolean> {
  return await read(pool, async (c) => {
    const { id } = reach(await reader(c, who.id), await conversationAt(c, conversationId))
    return (await messageReceipt(c, { clientId, conversationId: id, personId: who.id })) !== undefined
  })
}
