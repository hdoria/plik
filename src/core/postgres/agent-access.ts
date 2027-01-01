import type { PoolClient } from 'pg'
import { seesAgent } from '../../shared/access'
import { type AgentRecord, mentionedHandles, missingFor } from '../../shared/agents'
import type { Permission } from '../../shared/administration'
import type { Conversation, Person } from '../../shared/types'
import { isAdmin } from '../policy-people'
import { permissionsIn } from './administration'
import { activeAgent, ownerIdIn, presentPerson } from './agents'
import { conversationAt } from './chat'
import { historyLimit, sees } from './opening'

// Archived agents stay pinned for restoration. Only active pins participate in
// implicit routing, including agents outside the caller's visibility.
export async function soleActivePin(c: PoolClient, members: string[]): Promise<string | undefined> {
  if (members.length < 2) return members[0] // callers check the selected agent is active
  const { rows } = await c.query<{ id: string }>(
    'SELECT id FROM agents WHERE id = ANY($1::text[]) AND archived_at IS NULL LIMIT 2', [members])
  return rows.length === 1 ? rows[0]?.id : undefined
}

// Whoever called, where, and the agent, as they are now: while the call may still be answered.
export interface Asked {
  person: Person
  conversation: Conversation
  agent: AgentRecord
  seq: string
  // `model`: its own, when it has one (routine-model.ts). Left out where no call is made.
  routine?: { id: string; name: string; scope: string; owner: string; model?: string | null; webhook?: boolean }
  requestThreadId: string | null
  joinedAfter: string | null
}

export async function canInvoke(c: PoolClient, conversation: Conversation, personId: string): Promise<boolean> {
  return !missingFor(conversation.kind === 'dm' ? 'dm' : 'channel', await permissionsIn(c, personId)).length
}

interface AgentRequest {
  requested_by: string
  conversation_id: string
  agent_id: string
  request_id: string
  parent_reply_id?: string | null
  // Why this agent, when no one had mentioned it (channel-routing.ts).
  picked?: string | null
}

// A message that called, as whoever asked may still read it.
export interface AskedMessage {
  id: string
  conversation_id: string
  seq: string
  at: string
  text: string
  author_kind: string
  author_id: string
  thread_id: string | null
  // Its thread, if it is in one, is still in the conversation, by the rule of threadIn (message-routing.ts).
  placed: boolean
  sent_with_handles: boolean | null
  routine_revision: number | null
  routine_webhook?: boolean
  joined_after_seq: string | null
}

// Those of these messages that are still there, not deleted, and from after the person each is read for last came in.
export async function askedMessages(c: PoolClient, asked: readonly { id: string; personId: string }[]): Promise<(AskedMessage & { asked_by: string })[]> {
  const { rows } = await c.query<AskedMessage & { asked_by: string }>(
    `SELECT a.person_id AS asked_by, m.id, m.conversation_id, m.seq, m.at, m.text, m.author_kind, m.author_id, m.thread_id, m.sent_with_handles, m.routine_revision, m.routine_webhook, p.joined_after_seq,
            m.thread_id IS NULL OR EXISTS (SELECT 1 FROM messages t WHERE t.id = m.thread_id AND t.conversation_id = m.conversation_id AND t.saved_answer IS NULL) AS placed
     FROM unnest($1::text[], $2::text[]) AS a(id, person_id) JOIN messages m ON m.id = a.id
     LEFT JOIN conversation_people p ON p.conversation_id = m.conversation_id AND p.person_id = a.person_id
     WHERE m.deleted_at IS NULL AND (p.kept_access OR p.joined_after_seq IS NULL OR m.seq > p.joined_after_seq)`,
    [asked.map((one) => one.id), asked.map((one) => one.personId)]
  )
  return rows
}

// What stillAsked looks at. The rule is one, wherever it reads: in the database, one after the other, or in what was
// read at once for many requests (proposal-standing.ts).
export interface AskedReads {
  agent: (id: string) => Promise<AgentRecord | undefined>
  conversation: (id: string) => Promise<Conversation | undefined>
  historyLimit: () => Promise<number>
  message: (personId: string, id: string) => Promise<AskedMessage | undefined>
  // Whether anyone but them is here.
  others: (personId: string) => Promise<boolean>
  ownerId: () => Promise<string>
  permissions: (personId: string) => Promise<Permission[]>
  person: (id: string) => Promise<Person | undefined>
  routine: (message: AskedMessage, agentId: string) => Promise<Asked['routine']>
  soleAgent: (members: string[]) => Promise<string | undefined>
}

// In the database. `locks`: what must not change before the commit is held. A read-only snapshot takes none.
export const askedReads = (c: PoolClient, locks: boolean): AskedReads => ({
  agent: async (id) => await activeAgent(c, id),
  conversation: async (id) => await conversationAt(c, id, locks ? 'FOR SHARE' : undefined),
  historyLimit: async () => await historyLimit(c),
  message: async (personId, id) => {
    const [message] = await askedMessages(c, [{ id, personId }])
    return message
  },
  others: async (personId) => {
    const { rows } = await c.query('SELECT 1 FROM people WHERE active AND id <> $1 LIMIT 1', [personId])
    return rows.length > 0
  },
  ownerId: async () => await ownerIdIn(c),
  permissions: async (personId) => await permissionsIn(c, personId),
  person: async (id) => await presentPerson(c, id),
  // A run from before they kept the routine's revision (0099) is of the one every routine had then, 0.
  routine: async (message, agentId) => {
    const { rows } = await c.query<NonNullable<Asked['routine']> & { enabled: boolean }>(
      `SELECT r.id, r.name, r.scope, r.owner, r.ai_model AS model, r.enabled
         FROM routines r WHERE r.id = $1 AND r.agent_id = $2 AND r.conversation_id = $3 AND r.revision = coalesce($4, 0)
         ${locks ? ' FOR SHARE OF r' : ''}`,
      [message.author_id, agentId, message.conversation_id, message.routine_revision]
    )
    const [found] = rows
    if (!found || message.routine_webhook !== true) { return found }
    // Read the hook after obtaining the routine's lock. Rotation of a secret
    // changes the hook without changing the routine row itself.
    const active = found.enabled ? await c.query(
      `SELECT 1 FROM routine_github_deliveries d
       JOIN routine_github_hooks h ON h.routine_id = d.routine_id AND h.id = d.generation
       WHERE d.request_id = $1 AND d.event IS NOT NULL`,
      [message.id]
    ) : null
    return (active?.rowCount ?? 0) > 0 ? { ...found, webhook: true } : undefined
  },
  soleAgent: async (members) => await soleActivePin(c, members)
})

// Whoever called, the conversation and the agent, while the call may still be answered: they are here, read the
// conversation, hold what calling it takes there and see the agent, which is not set aside (and is the DM's
// own, in a DM); the calling message is still there, not deleted by its author, and from after they last came in.
// A proposal's decision (proposal-approval.ts) checks the same. An offer is read in a read-only snapshot, which takes
// no lock.
export async function stillAsked(c: PoolClient, row: AgentRequest, purpose?: 'offer' | 'attempt', at: AskedReads = askedReads(c, purpose !== 'offer')): Promise<Asked | undefined> {
  const person = await at.person(row.requested_by)
  const conversation = await at.conversation(row.conversation_id)
  if (!person || !conversation || conversation.archived || !sees(person, conversation, await at.ownerId())) return undefined
  if (missingFor(conversation.kind === 'dm' ? 'dm' : 'channel', await at.permissions(person.id)).length) return undefined
  const agent = await at.agent(row.agent_id)
  if (!agent || !seesAgent(person, [], agent.id) || (conversation.kind === 'dm' && conversation.name !== agent.id)) return undefined
  const message = await at.message(person.id, row.request_id)
  if (!message || message.conversation_id !== conversation.id) return undefined
  // Only its files are left, and those alone call no one (AgentReplies.sent): there is nothing to ask again. Nor is
  // there where to answer once its thread is gone (PostgresChat.agentMessage): another attempt would end the same way.
  if (purpose && (!message.text || !message.placed)) {
    return undefined
  }
  // A later attempt must never resurface the private part of a channel from before its first invite.
  if (conversation.kind === 'channel' && (purpose || row.parent_reply_id) && Number(message.at) < (await at.historyLimit())) return undefined
  // A call without an @ was for the channel's lead, for one of its agents the AI chose or is choosing among
  // (channel-routing.ts), or for the sole agent fixed in a solo channel.
  // Recheck before dispatch and publication. An edit since then chose no other agent: what counts is how the message was sent.
  let routine: Asked['routine']
  if (message.author_kind === 'routine') {
    // The prompt never chooses an agent. A save that outdates the run (outdatesRuns), removing or moving the routine,
    // unpinning the agent or revoking the caller's role stops both dispatch and publication, and a new attempt.
    routine = await at.routine(message, agent.id)
    if (!routine || (routine.webhook === true && (!isAdmin(person) || routine.owner !== person.id)) || (routine.scope === 'channel' ? !isAdmin(person) : routine.owner !== person.id)) return undefined
    if (conversation.kind === 'channel' && (conversation.pair || !conversation.members.includes(agent.id))) return undefined
  } else if (conversation.kind === 'channel' && !(message.sent_with_handles ?? mentionedHandles(message.text).length > 0)) {
    if (conversation.answers) {
      const its = conversation.answers === 'auto' ? conversation.members.includes(agent.id) : conversation.lead === agent.id
      // One taken up under the other choice ends with it.
      const under = row.picked === 'choosing' ? 'auto' : (row.picked ?? conversation.answers)
      if (!its || under !== conversation.answers) {
        return undefined
      }
    } else {
      if (conversation.pair || await at.soleAgent(conversation.members) !== agent.id) return undefined
      if (await at.others(person.id)) return undefined
    }
  }
  return { person, conversation, agent, ...(routine ? { routine } : {}), seq: message.seq, requestThreadId: message.thread_id, joinedAfter: message.joined_after_seq }
}
