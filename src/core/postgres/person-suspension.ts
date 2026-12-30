// What ends when an account is suspended (PostgresAdministration.suspendPerson, docs/postgres-suspension.md). The
// caller holds the administration lock and has checked who may suspend. Nothing of the person's is deleted but their
// keys: reactivating never brings back anything stopped here. What they had under way (`stopWorkOf`) ends the same
// when they are removed or leave.
import { and, eq, inArray } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { freeHolds } from './browser-holds'
import { deviceIdFromHash } from './devices'
import { drizzleOn } from './drizzle'
import { forgetBrowsers } from './known-browsers'
import { agentQuestions, agentReplies, emailCodes, routines, toolApprovals } from './schema'

// SQL on `people`: the account was not reactivated since there were `reopenings`, when something was asked for or a code
// was made. What began before a suspension, or during it, stays refused once the account is open again. Reactivations
// are counted across the installation, since a code can be asked for before anyone knows whose account it opens, and
// never by the time, which comes back when the server's clock is set back.
export const openSince = (reopenings: string): string => `reopening <= ${reopenings}`

// SQL: how many there have been. One under way counts only once it commits, so nothing asked for while it waits opens
// the account.
export const REOPENINGS = '(SELECT coalesce(max(reopening), 0) FROM people)'

// The same, for a request to keep: read before anything else of it.
export async function reopeningsNow(c: Pool | PoolClient): Promise<number> {
  const { rows } = await c.query<{ n: string }>(`SELECT ${REOPENINGS} AS n`)
  return Number(rows[0]?.n)
}

// The account opens again, as the next one. The caller holds the administration lock alone, so no two get the same.
export async function reopen(c: PoolClient, id: string, now: number): Promise<number> {
  const { rows } = await c.query<{ reopening: string }>(
    'UPDATE people SET suspended_at = NULL, reactivated_at = $2, reopening = (SELECT max(reopening) + 1 FROM people) WHERE id = $1 RETURNING reopening', [id, now])
  const [row] = rows
  if (!row) {
    throw new Error('Nobody to reactivate')
  }
  return Number(row.reopening)
}

// A restored copy counts from where it was made. A link from after it, in a data folder that was kept, would read as
// newer than the next reactivations. Everyone reads as reactivated now, past any number the original server gave: this
// one jumps to the time.
export async function reopenAllRestored(c: PoolClient, now: number): Promise<void> {
  await c.query('UPDATE people SET reopening = (SELECT greatest(max(reopening) + 1, $1) FROM people)', [now])
}

// What the server ends after the commit: requests of these devices still on their way, and calls to the AI service.
// Nobody who was removed comes back, so everything of theirs is refused by who they are, whatever the device.
export interface Stopped {
  devices?: string[]
  wikiChannels?: string[]
  replies: { id: string; requestedBy: string; conversationId: string }[]
  routines: boolean
}

// Their hashes stay known, so an old browser reads "signed out" (PostgresPeople.removedKey), not a wrong key.
export async function revokeKeysOf(c: PoolClient, id: string, now: number): Promise<string[]> {
  const { rows } = await c.query<{ hash: string }>(
    `WITH keys AS (DELETE FROM person_keys WHERE person_id = $1 RETURNING hash, person_id),
      kept AS (INSERT INTO revoked_keys (hash, person_id, revoked_at) SELECT hash, person_id, $2 FROM keys ON CONFLICT (hash) DO NOTHING)
     SELECT hash FROM keys`,
    [id, now]
  )
  return rows.map((r) => r.hash)
}

// Withdraw the grants permanently. A later reactivation or promotion starts with none.
export async function stopWikiOf(c: PoolClient, id: string): Promise<string[]> {
  const { rows } = await c.query<{ conversation_id: string }>('DELETE FROM wiki_captures WHERE authorized_by = $1 RETURNING conversation_id', [id])
  return rows.map((row) => row.conversation_id)
}

// Their routines go off, and the replies, approvals and questions of theirs still open end. Only theirs: a run of their
// routine that someone else started and another person's reply in the same conversation go on. The caller holds the
// administration lock alone. One that also takes conversations takes them first, as whoever saves a routine or
// publishes an answer does.
export async function stopWorkOf(c: PoolClient, id: string, now: number): Promise<Omit<Stopped, 'devices'>> {
  const db = drizzleOn(c)
  const wikiChannels = await stopWikiOf(c, id)
  const paused = await db.update(routines).set({ enabled: false, nextAt: null })
    .where(and(eq(routines.owner, id), eq(routines.enabled, true))).returning({ id: routines.id })
  const replies = await db.update(agentReplies).set({ status: 'cancelled', reason: null, finishedAt: now })
    .where(and(eq(agentReplies.requestedBy, id), inArray(agentReplies.status, ['pending', 'running'])))
    .returning({ id: agentReplies.id, requestedBy: agentReplies.requestedBy, conversationId: agentReplies.conversationId })
  await db.update(toolApprovals).set({ status: 'expired', decidedAt: now })
    .where(and(eq(toolApprovals.requestedBy, id), eq(toolApprovals.status, 'pending')))
  await db.update(agentQuestions).set({ status: 'expired', answers: null, closedAt: now })
    .where(and(eq(agentQuestions.requestedBy, id), eq(agentQuestions.status, 'open')))
  return { replies, routines: paused.length > 0, ...(wikiChannels.length ? { wikiChannels } : {}) }
}

export async function stopEverythingOf(c: PoolClient, id: string, now: number): Promise<Stopped> {
  const keys = await revokeKeysOf(c, id, now)
  const work = await stopWorkOf(c, id, now)
  await drizzleOn(c).delete(emailCodes).where(eq(emailCodes.personId, id))
  await forgetBrowsers(c, id)
  await freeHolds(c, { personId: id })
  return { devices: keys.map(deviceIdFromHash), ...work }
}
