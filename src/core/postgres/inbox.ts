// One snapshot of the caller's open decisions. Fetch the memberships for all
// those requests together and apply the same audience rules as the chat.
import { and, between, desc, eq, gt, inArray, isNull, not, or } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { seesAgent } from '../../shared/access'
import { missingFor, refuseAgent } from '../../shared/agents'
import type { Inbox, Person } from '../../shared/types'
import { NOTICE_MS, nextDeadline } from '../../shared/inbox-expiry'
import { permissionsIn, shareAdministration } from './administration'
import { ownerIdIn, presentPerson } from './agents'
import { limitsForYou } from './ai-limit-warnings'
import { roomForYou } from './attachment-room-near'
import type { PostgresDocuments } from './documents'
import { drizzleOn } from './drizzle'
import { noticesFor } from './notices-to-read'
import { sees } from './opening'
import { agentQuestions, agentReplies, agents, conversationPeople, conversations, invites, messages, people, toolApprovals } from './schema'
import type { Carriers } from './proposal-approval'
import { foldersOf, fromScreen, heldBack, proposalOfRow } from './tool-approvals'
import { transaction } from './transaction'
import { wikiForYou } from './wiki-waiting'

const recentJoin = (issuer: string, now: number) => and(
  eq(invites.createdBy, issuer), between(invites.usedAt, now - NOTICE_MS, now), not(invites.joinedNoticeSeen)
)

// A stale tab, an unknown joiner and someone else's invitation all have the same reply.
export async function dismissJoinedNotice(pool: Pool, issuer: string, joiner: string, now: number): Promise<boolean> {
  if (typeof joiner !== 'string' || !joiner.trim() || joiner.length > 128 || joiner.includes('\0')) refuseAgent('invalid')
  return transaction(pool, async (c) => {
    await shareAdministration(c)
    if (!await presentPerson(c, issuer)) refuseAgent('not-allowed')
    const changed = await drizzleOn(c).update(invites).set({ joinedNoticeSeen: true })
      .where(and(recentJoin(issuer, now), eq(invites.usedBy, joiner))).returning({ at: invites.usedAt })
    return changed.length > 0
  })
}

type InboxDocuments = Pick<PostgresDocuments, 'waitingFor' | 'datesFor'>
interface InboxRead { inbox: Inbox; admin: boolean; id: string; now: number }

// The caller read me with effective access in this read-only transaction.
export async function inboxIn(c: PoolClient, me: Person, now: number, by: Carriers): Promise<InboxRead> {
  const { id } = me
  const admin = me.role === 'owner' || me.role === 'admin'
  const db = drizzleOn(c)
  const questions = await db.select().from(agentQuestions)
    .where(and(eq(agentQuestions.requestedBy, id), eq(agentQuestions.status, 'open'), gt(agentQuestions.expiresAt, now)))
    .orderBy(agentQuestions.createdAt, agentQuestions.id)
  const proposals = await db.select().from(toolApprovals)
    .where(and(eq(toolApprovals.requestedBy, id), eq(toolApprovals.status, 'pending'), gt(toolApprovals.expiresAt, now)))
    .orderBy(toolApprovals.createdAt, toolApprovals.id)
  const inbox: Inbox = { approvals: [], questions: [] }
  const joined = await db.select({ personId: people.id, at: invites.usedAt }).from(invites)
    .innerJoin(people, eq(people.id, invites.usedBy))
    .where(and(recentJoin(id, now), people.active))
    .orderBy(desc(invites.usedAt), people.id).limit(200)
  if (joined.length) {
    inbox.joined = joined.map(({ personId, at }) => ({ personId, at: at! }))
  }
  Object.assign(inbox, await noticesFor(c, me))
  Object.assign(inbox, await limitsForYou(c, { admin, id }, now))
  Object.assign(inbox, await roomForYou(c, { admin, id }))
  Object.assign(inbox, await wikiForYou(c, { admin }))
  const ids = [...questions, ...proposals].map((q) => q.replyId)
  if (!ids.length) return { inbox, admin, id, now }

  const owner = await ownerIdIn(c)
  const permissions = await permissionsIn(c, id)
  const cp = conversationPeople
  const r = agentReplies
  const rows = await db.select({
    replyId: r.id, agentId: r.agentId, threadId: r.threadId, answerId: r.answerId, conversationId: r.conversationId,
    kind: conversations.kind, name: conversations.name, owner: conversations.owner,
    closed: conversations.closed, joined: cp.joinedAt
  }).from(r)
    .innerJoin(conversations, eq(conversations.id, r.conversationId))
    .innerJoin(agents, eq(agents.id, r.agentId))
    .innerJoin(messages, and(eq(messages.id, r.requestId), eq(messages.conversationId, r.conversationId)))
    .leftJoin(cp, and(eq(cp.conversationId, r.conversationId), eq(cp.personId, id)))
    .where(and(inArray(r.id, ids), eq(r.requestedBy, id), isNull(agents.archivedAt), eq(conversations.archived, false),
      or(isNull(cp.joinedAfterSeq), eq(cp.keptAccess, true), gt(messages.seq, cp.joinedAfterSeq))))
  const visible = new Map(rows.filter((row) => seesAgent(me, [], row.agentId) && !missingFor(row.kind, permissions).length && sees(me, {
    id: row.conversationId, name: row.name, kind: row.kind, members: [],
    ...(row.owner ? { owner: row.owner } : {}),
    ...(row.closed ? { people: row.joined === null ? [] : [{ id, since: row.joined }] } : {})
  }, owner)).map((row) => [row.replyId, row]))
  for (const q of questions) {
    const row = visible.get(q.replyId)
    if (!row || row.kind !== 'dm' || row.conversationId !== q.conversationId || row.name !== q.agentId || row.agentId !== q.agentId) continue
    inbox.questions.push({
      id: q.messageId, conversationId: q.conversationId, agentId: q.agentId, text: q.question,
      askedTo: id, requestedBy: id, state: 'open', createdAt: q.createdAt, deadlineAt: q.expiresAt,
      ...(row.threadId ? { threadId: row.threadId } : {}),
      ...(q.decisions ? { decisions: q.decisions, answers: q.answers ?? [] } : {})
    })
  }
  const shown = proposals.filter((p) => visible.get(p.replyId)?.conversationId === p.conversationId && visible.get(p.replyId)?.agentId === p.agentId)
  const folders = await foldersOf(c, id, shown)
  const held = await heldBack(c, id, shown, now, by)
  for (const p of shown) {
    const answerId = visible.get(p.replyId)?.answerId ?? null
    ;(inbox.toolProposals ??= []).push({ agentId: p.agentId, conversationId: p.conversationId, ...(answerId === null ? {} : { messageId: answerId }), proposal: proposalOfRow(p, now, folders), ...(held.has(p.id) ? { approvalUnavailable: true } : {}), ...fromScreen(p) })
  }
  return { inbox, admin, id, now }
}

// Called after commit. The document store independently rechecks current role and folder access.
export async function withDocuments(result: InboxRead, docs: InboxDocuments): Promise<Inbox> {
  const { id, now } = result
  if (result.admin) {
    const documents = await docs.waitingFor(id)
    if (documents.length) result.inbox.documents = documents
  }
  const dates = await docs.datesFor(id, now)
  if (dates?.length) result.inbox.docDates = dates
  const deadline = nextDeadline(result.inbox)
  if (Number.isFinite(deadline)) result.inbox.refreshInMs = deadline - now
  return result.inbox
}

// `by`: what an approval may need to run (ToolApprovals.carriers).
export async function inboxFor(pool: Pool, docs: InboxDocuments, id: string, now = Date.now(), by: Carriers = {}): Promise<Inbox> {
  const result = await transaction(pool, async (c) => {
    const me = await presentPerson(c, id) ?? refuseAgent('not-allowed')
    return await inboxIn(c, me, now, by)
  }, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  return await withDocuments(result, docs)
}
