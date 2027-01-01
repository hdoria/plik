// Clock routines on PostgreSQL. A person's routine stays theirs even when its destination is a channel.
// A channel routine runs for the administrator who last saved it. Watching it gives no right to change it.
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { and, asc, count, eq, isNotNull, isNull, or, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { seesAgent } from '../../shared/access'
import type { RoutineActivity } from '../../shared/administration'
import { L } from '../../shared/lang'
import { MAX_AGENT_ROUTINES, type Conversation, type Person, type Routine, type RoutineInput } from '../../shared/types'
import { isAdmin } from '../policy-people'
import { recordActivity } from './activity'
import { shareAdministration } from './administration'
import { canInvoke } from './agent-access'
import type { AiServices } from './ai-services'
import { activeAgent, ownerIdIn, presentPerson } from './agents'
import { conversationAt } from './chat'
import { drizzleOn, type Tx } from './drizzle'
import { beginFormSave } from './form-save-window'
import { madeBefore, madeBy, recordMade } from './made-once'
import type { Ended } from './message-edits'
import { sees } from './opening'
import { Refusal } from './refusal'
import { mayChooseModel, modelToSave } from './routine-model'
import { cleanRoutine, datePassed, routineAsked, scheduleNext } from './routine-rules'
import { endRequests } from './routine-requests'
import { endRuns, outdatesRuns } from './routine-runs'
import { agents, conversationPeople, conversations, routineGithubHooks, routines, routineUsedSources, routineWatchers } from './schema'
import { transaction } from './transaction'

type Row = typeof routines.$inferSelect
type Target = Pick<Routine, 'scope' | 'agentId' | 'conversationId'> & { owner?: string | null }

function gone(): never {
  throw new Refusal(L('core.index.thatRoutineNoLongerExists'))
}

async function actor(c: PoolClient, id: string): Promise<Person> {
  const person = await presentPerson(c, id)
  if (!person) throw new Refusal(L('core.people.thatPersonIsNoLongerHere'))
  return person
}

// Without its model: only whoever may choose it, or whose routine it is, hears which one it has (withModelFromRow).
// Older PostgreSQL rows have either comma-separated weekdays or a JSON array in days.
export function routineFromRow(row: Row): Routine {
  const schedule = row.schedule ?? {
    days: row.days.trim().replace(/^\[|\]$/g, '').split(',').map((d) => d.trim()).filter((d) => /^[0-6]$/.test(d)).map(Number),
    time: row.time
  }
  return {
    id: row.id, name: row.name, agentId: row.agentId, conversationId: row.conversationId,
    prompt: row.prompt, schedule, enabled: !!row.schedule && row.enabled, scope: row.scope, createdAt: row.createdAt,
    ...(row.owner ? { owner: row.owner } : {}),
    ...(row.schedule && row.enabled && row.nextAt != null ? { nextAt: row.nextAt } : {}),
    ...(row.lastAt != null ? { lastAt: row.lastAt } : {})
  }
}

const withModelFromRow = (row: Row): Routine => ({ ...routineFromRow(row), ...(row.aiModel === null ? {} : { model: row.aiModel }) })

function visible(person: Person, ownerId: string, conv: Conversation, target: Target): boolean {
  if (target.scope !== 'channel' && target.owner !== person.id) return false
  if (conv.id !== target.conversationId || conv.archived || conv.pair || !sees(person, conv, ownerId)) return false
  if (!seesAgent(person, [], target.agentId)) return false
  if (conv.kind === 'dm') return target.scope !== 'channel' && conv.name === target.agentId
  return !!conv.name.trim() && conv.members.includes(target.agentId)
}

// For edits and starts, after shareAdministration and the conversation and routine row locks.
// At an automatic start the actor is the routine's recorded owner, checked again as they are now.
export async function canManageRoutine(c: PoolClient, person: Person, ownerId: string, conv: Conversation, target: Target): Promise<boolean> {
  if (target.scope === 'channel' && !isAdmin(person)) return false
  return visible(person, ownerId, conv, target) && !!(await activeAgent(c, target.agentId)) && await canInvoke(c, conv, person.id)
}

const forPerson = (id: string) => or(eq(routines.owner, id), eq(routines.scope, 'channel'))
const watching = (routineId: string, personId: string) => and(eq(routineWatchers.routineId, routineId), eq(routineWatchers.personId, personId))

// The caller read this person on c in the same transaction.
export async function visibleRoutines(c: PoolClient, person: Person): Promise<Routine[]> {
  const personId = person.id
  const ownerId = await ownerIdIn(c)
  const rows = await drizzleOn(c).select({
    row: routines, kind: conversations.kind, name: conversations.name, owner: conversations.owner,
    closed: conversations.closed, members: conversations.agentIds, joined: conversationPeople.joinedAt,
    watcher: routineWatchers.personId
  }).from(routines)
    .innerJoin(agents, and(eq(agents.id, routines.agentId), isNull(agents.archivedAt)))
    .innerJoin(conversations, eq(conversations.id, routines.conversationId))
    .leftJoin(conversationPeople, and(eq(conversationPeople.conversationId, conversations.id), eq(conversationPeople.personId, personId)))
    .leftJoin(routineWatchers, and(eq(routineWatchers.routineId, routines.id), eq(routineWatchers.personId, personId)))
    .where(and(forPerson(personId), eq(conversations.archived, false), eq(conversations.pair, false)))
    .orderBy(asc(routines.createdAt), asc(routines.id))

  const result: Routine[] = []
  const chooses = rows.some(({ row }) => row.aiModel !== null) && await mayChooseModel(c, personId)
  for (const { row, kind, name, owner, closed, members, joined, watcher } of rows) {
    const conv: Conversation = {
      id: row.conversationId, kind, name, owner: owner ?? undefined, members,
      people: closed ? (joined == null ? [] : [{ id: personId, since: joined }]) : undefined
    }
    if (!visible(person, ownerId, conv, row)) continue
    const routine = chooses || (row.scope === 'me' && row.owner === personId) ? withModelFromRow(row) : routineFromRow(row)
    if (watcher && row.scope === 'channel') routine.watchers = [watcher]
    result.push(routine)
  }
  return result
}

// An opening uses its own read snapshot. Fetch only this reader's membership and their own subscription.
export async function routinesFor(c: PoolClient, personId: string): Promise<Routine[]> {
  return await visibleRoutines(c, await actor(c, personId))
}

// A move holds both conversations in id order. Read the routine again after taking those locks so a
// concurrent move or removal cannot authorize a write against a different destination.
export async function lockRoutine(c: PoolClient, personId: string, id: string, moveTo?: string) {
  if (typeof id !== 'string' || !id || id.length > 200 || id.includes('\0')) return gone()
  const db = drizzleOn(c)
  const match = and(eq(routines.id, id), forPerson(personId))
  const [place] = await db.select({ id: routines.conversationId }).from(routines).where(match)
  if (!place) return gone()
  const places = new Map<string, Conversation>()
  for (const key of [...new Set([place.id, moveTo ?? place.id])].sort()) {
    places.set(key, (await conversationAt(c, key, 'FOR SHARE')) ?? gone())
  }
  const [row] = await db.select().from(routines).where(and(match, eq(routines.conversationId, place.id))).for('update')
  if (!row) return gone()
  return { row, conversation: places.get(place.id)!, destination: places.get(moveTo ?? place.id)! }
}

// Both the editor and a confirmed document reminder check the destination in
// the caller's transaction before inserting a schedule.
// Its model is as `modelToSave` left it.
function scheduleFields(owner: string, input: RoutineInput, nextAt: number | null) {
  const { agentId, conversationId, prompt, name, schedule, enabled, model: aiModel = null } = input
  return {
    owner, scope: input.scope ?? 'me', agentId, conversationId, name, prompt, schedule,
    days: JSON.stringify(schedule.days), time: schedule.time, enabled, nextAt, aiModel
  }
}

// When a routine saved as `schedule` runs next, from the row the save has locked. The clock may have taken a time while
// the save waited for that lock, which puts `last_at` past the `now` the save came with: that time doesn't come back.
// One that is due and that the clock didn't take yet stays due, also when it was run by hand meanwhile.
function nextTime(row: Row, wasOn: boolean, schedule: RoutineInput['schedule'], now: number): number {
  const { lastAt, nextAt } = row
  const from = Math.max(now, lastAt ?? 0)
  const due = wasOn && nextAt !== null && nextAt <= from && scheduleNext(schedule, nextAt - 1) === nextAt
  const next = due ? nextAt : scheduleNext(schedule, from)
  if (next === undefined) {
    throw datePassed(schedule)
  }
  return next
}

// With the agent's id, the turn of whoever turns one more of its routines on.
const ROUTINE_ROOM_LOCK = 731_804_345

// Refuses one more routine turned on for an agent that has them all, whoever the others belong to. Agents here keep no
// limit of their own (`maxRoutines`), so the default holds. The lock lasts until the caller's transaction ends, so two
// callers never count the same last place. Every caller takes it after its other locks (administration, conversations,
// the routine, the proposal being approved, or DOCS_LOCK and the date) and waits for no other afterwards, so it cannot
// close a deadlock.
export async function requireRoutineRoom(db: Tx, agentId: string): Promise<void> {
  await db.execute(sql`SELECT pg_advisory_xact_lock(${ROUTINE_ROOM_LOCK}::int, hashtext(${agentId}))`)
  const [on] = await db.select({ n: count() }).from(routines)
    .where(and(eq(routines.agentId, agentId), eq(routines.enabled, true), isNotNull(routines.schedule)))
  if (on!.n >= MAX_AGENT_ROUTINES) throw new Refusal(L('core.docsBrain.thatAgentAlreadyHasTooMany'))
}

// Only whose it is. Not every admin reads the channel or sees the agent, and an open channel may close later.
const record = (db: Tx, personId: string, now: number, kind: RoutineActivity['kind'], { id, scope }: Pick<Row, 'id' | 'scope'>) =>
  recordActivity(db, personId, now, { kind, target: id, detail: { scope } })

export async function insertRoutine(db: Tx, owner: string, input: RoutineInput, now: number): Promise<Routine> {
  const nextAt = input.enabled ? scheduleNext(input.schedule, now) ?? null : null
  const [row] = await db.insert(routines).values({ ...scheduleFields(owner, input, nextAt), id: randomUUID(), createdAt: now }).returning()
  await record(db, owner, now, 'routine.created', row!)
  return withModelFromRow(row!)
}

// Saves a routine by the rule of its editor, in the caller's transaction: the editor's own, or the decision on one an
// agent proposed (tool-approvals.ts), which already holds the conversation. A save that turns off one that exists, or
// changes what its runs answer (`outdatesRuns`), ends them and what they asked for that nobody decided
// (routine-requests.ts): `ended` has those replies, for the caller to drop their calls once it committed. Any other save,
// and a new routine, end none. Another model alone is one of those: a run under way ends with the one it began with.
// Without `services`, it can't be given a model.
export async function saveRoutine(c: PoolClient, personId: string, input: RoutineInput, now: number, services?: AiServices): Promise<{ routine: Routine; ended: Ended[] }> {
  await shareAdministration(c)
  const person = await actor(c, personId)
  const ownerId = await ownerIdIn(c)
  const { id, name, agentId, conversationId, prompt, enabled: asked, schedule, scope: requested, wasEnabled, wasSchedule, model: wanted } = cleanRoutine(input, now)
  const prev = id ? await lockRoutine(c, personId, id, conversationId) : undefined
  const scope = requested ?? prev?.row.scope ?? 'me'
  if (prev && prev.row.scope !== scope) return gone()
  const destination = prev?.destination ?? (await conversationAt(c, conversationId, 'FOR SHARE')) ?? gone()
  const target = { scope, owner: personId, conversationId, agentId }
  if (!(await canManageRoutine(c, person, ownerId, destination, target))) return gone()
  const moved = prev && prev.row.conversationId !== conversationId
  if (prev && (moved || prev.row.agentId !== agentId) && !(await canManageRoutine(c, person, ownerId, prev.conversation, prev.row))) return gone()

  const agent = (await activeAgent(c, agentId)) ?? gone()
  const model = await modelToSave(c, services, wanted, { agent, personId, was: prev?.row })

  // Older clients only send the first time. An explicit single-element list clears the others.
  const previous = prev?.row.schedule
  if (input.schedule.times === undefined && !schedule.once && previous?.time === schedule.time && previous.times) {
    schedule.times = previous.times
  }
  const db = drizzleOn(c)
  // Only a routine turned on takes a place: a new one, one that was off, or one that comes from another agent.
  // An agent already past the limit keeps its routines, which can still be edited, turned off and deleted.
  const wasOn = prev !== undefined && routineFromRow(prev.row).enabled
  const keepsPlace = wasOn && prev.row.agentId === agentId
  // A page opened before the clock turned off one that runs only once still shows it on. When the person didn't change
  // that, it stays on or off as it is by now. Only another time for one that runs once turns it on again: another than
  // the page showed, since someone else may have changed the one it has by now.
  const again = asked && previous?.once === true && !isDeepStrictEqual(wasSchedule ?? previous, schedule)
  const untouched = prev !== undefined && wasEnabled === asked && !again
  const enabled = untouched ? wasOn : asked
  const cleaned = { ...target, name, prompt, schedule, enabled, model }
  // Decided once for both: ending the runs under way, and the revision that refuses new attempts at the others.
  const outdated = prev !== undefined && outdatesRuns({ ...prev.row, enabled: wasOn }, cleaned)
  // Before the agent's turn, which waits for no other lock afterwards.
  const ended = outdated ? [...await endRuns(db, prev.row, now), ...await endRequests(c, prev.row, now)] : []
  if (enabled && !keepsPlace) await requireRoutineRoom(db, agentId)
  if (!prev) return { routine: await insertRoutine(db, personId, cleaned, now), ended }
  const nextAt = enabled ? nextTime(prev.row, wasOn, schedule, now) : null
  const fields = { ...scheduleFields(personId, cleaned, nextAt), revision: prev.row.revision + Number(outdated) }
  // What its runs looked up (routine-used-sources.ts) was for another request, agent or place, or told whoever saved it
  // before of a source this person may not know of. Turned off and on again, it is the same routine.
  if (outdatesRuns({ ...prev.row, enabled: false }, cleaned)) {
    await db.delete(routineUsedSources).where(eq(routineUsedSources.routineId, prev.row.id))
    await db.delete(routineGithubHooks).where(eq(routineGithubHooks.routineId, prev.row.id))
  } else if (outdated) {
    // Pausing preserves the configuration but revokes any deliveries claimed
    // under the previous revision. Re-enabling can use the same endpoint.
    await db.update(routineGithubHooks).set({ revision: fields.revision }).where(eq(routineGithubHooks.routineId, prev.row.id))
  }
  const [updated] = await db.update(routines).set(fields).where(eq(routines.id, prev.row.id)).returning()
  await record(db, personId, now, 'routine.updated', updated!)
  const routine = withModelFromRow(updated!)
  if (moved) await db.delete(routineWatchers).where(eq(routineWatchers.routineId, routine.id))
  else if (scope === 'channel') {
    const [mine] = await db.select().from(routineWatchers).where(watching(routine.id, personId))
    if (mine) routine.watchers = [personId]
  }
  return { routine, ended }
}

// A new routine whose request has an id of its own (made-once.ts). Asked again, it is the one made the first time, as this
// person's list has it by now: nothing is turned on or scheduled again. What the list no longer has isn't made again.
// The receipt is looked at once the person may ask for this, and before the agent's turn (requireRoutineRoom), the last
// one of all: whoever waits for the receipt holds nothing that the one writing it still needs.
async function makeRoutine(c: PoolClient, personId: string, clientId: string, input: RoutineInput, now: number, services?: AiServices): Promise<{ before: boolean; routine: Routine }> {
  const { id, name, agentId, conversationId, prompt, schedule, enabled, scope = 'me', model } = routineAsked(input)
  if (id !== undefined) {
    throw new Refusal(L('shared.rpcShapes.invalidRequestField', { field: 'clientId' }))
  }
  await shareAdministration(c)
  const person = await actor(c, personId)
  const ownerId = await ownerIdIn(c)
  const destination = (await conversationAt(c, conversationId, 'FOR SHARE')) ?? gone()
  if (!(await canManageRoutine(c, person, ownerId, destination, { scope, owner: personId, conversationId, agentId }))) {
    return gone()
  }
  const request = { clientId, method: 'saveRoutine' as const, personId }
  // One without a model of its own reads as it did before there was any.
  const words = [name, agentId, conversationId, prompt, schedule, enabled, scope, ...(typeof model === 'string' ? [model] : [])]
  const made = await madeBefore(c, request, JSON.stringify(words), now)
  if (made !== undefined) {
    const theirs = await routinesFor(c, personId)
    const routine = theirs.find((r) => made.includes(r.id))
    if (routine === undefined) {
      throw new Refusal(L('core.index.thatRoutineNoLongerExists'), 'not-found')
    }
    return { before: true, routine }
  }
  const { routine } = await saveRoutine(c, personId, input, now, services)
  await recordMade(c, request, [routine.id])
  return { before: false, routine }
}

const READ = 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'

export class PostgresRoutines {
  private readonly pool: Pool
  private readonly ended: ((replies: Ended[]) => void) | undefined
  private readonly services: AiServices | undefined

  // `ended`: once a save or a deletion committed, ends the calls of the answers that went with it, and tells whoever asked.
  // `services`: what a routine's own model is checked against.
  constructor(pool: Pool, ended?: (replies: Ended[]) => void, services?: AiServices) {
    this.pool = pool
    this.ended = ended
    this.services = services
  }

  async beginFormSave(personId: string): Promise<string> {
    return await transaction(this.pool, async (c) => {
      await actor(c, personId)
      return beginFormSave(Date.now())
    }, `${READ}; SET LOCAL statement_timeout = '5s'`)
  }

  list(personId: string): Promise<Routine[]> {
    return transaction(this.pool, (c) => routinesFor(c, personId), READ)
  }

  private write<T>(personId: string, fn: (c: PoolClient, person: Person, ownerId: string) => Promise<T>): Promise<T> {
    return transaction(this.pool, async (c) => {
      await shareAdministration(c)
      return fn(c, await actor(c, personId), await ownerIdIn(c))
    })
  }

  async save(personId: string, input: RoutineInput, now = Date.now()): Promise<Routine> {
    const { routine, ended } = await transaction(this.pool, async (c) => await saveRoutine(c, personId, input, now, this.services))
    if (ended.length > 0) {
      this.ended?.(ended)
    }
    return routine
  }

  // `before`: it was made by an earlier request with the same `clientId`, and everyone was told then.
  async make(personId: string, clientId: string, input: RoutineInput, now = Date.now()): Promise<{ before: boolean; routine: Routine }> {
    return await transaction(this.pool, async (c) => await makeRoutine(c, personId, clientId, input, now, this.services))
  }

  // The one that this person's request with that `clientId` made, if their list still has it.
  async madeBy(personId: string, clientId: string): Promise<string | null> {
    return await transaction(this.pool, async (c) => {
      const made = await madeBy(c, { clientId, method: 'saveRoutine', personId })
      const theirs = made.length > 0 ? await routinesFor(c, personId) : []
      return theirs.find((r) => made.includes(r.id))?.id ?? null
    }, READ)
  }

  // Its runs waiting or under way end with it, as in a save that outdates them.
  async remove(personId: string, id: string, now = Date.now()): Promise<boolean> {
    const { ended, shared } = await this.write(personId, async (c, person, ownerId) => {
      const { row, conversation } = await lockRoutine(c, personId, id)
      // A person can still delete their own routine by id after losing its destination. Return no details.
      if (row.scope === 'channel' && !(await canManageRoutine(c, person, ownerId, conversation, row))) return gone()
      const db = drizzleOn(c)
      const replies = [...await endRuns(db, row, now), ...await endRequests(c, row, now)]
      await db.delete(routines).where(eq(routines.id, id))
      await record(db, personId, now, 'routine.removed', row)
      return { ended: replies, shared: row.scope === 'channel' }
    })
    if (ended.length > 0) {
      this.ended?.(ended)
    }
    return shared
  }

  watch(personId: string, id: string, on: boolean): Promise<void> {
    return this.write(personId, async (c, person, ownerId) => {
      const { row, conversation } = await lockRoutine(c, personId, id)
      if (typeof on !== 'boolean' || row.scope !== 'channel' || !visible(person, ownerId, conversation, row) || !(await activeAgent(c, row.agentId))) return gone()
      const db = drizzleOn(c)
      if (on) await db.insert(routineWatchers).values({ routineId: id, personId }).onConflictDoNothing()
      else await db.delete(routineWatchers).where(watching(id, personId))
    })
  }
}
