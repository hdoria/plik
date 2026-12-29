// Only notes the person wrote for themselves. The server has one writer per installation.
// Keep each person's updates and notifications in order, even if two pages save at once.
import { randomUUID } from 'node:crypto'
import { and, count, desc, eq, inArray, ne, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { L } from '../../shared/lang'
import type { CoreEvent } from '../../shared/rpc'
import { isStale, MEMORY_PROMPT_BUDGET, personScope, splitForPrompt, type Memory } from '../../shared/types'
import { recallMemories } from '../memory-search'
import { shareAdministration } from './administration'
import { drizzleOn } from './drizzle'
import { askedBy, madeBefore, recordMade } from './made-once'
import { Refusal } from './refusal'
import { people, personalMemories as notes } from './schema'
import { transaction } from './transaction'

type Row = typeof notes.$inferSelect
function view(r: Row): Memory {
  return {
    id: r.id, scope: personScope(r.owner), text: r.body, state: r.forgotten ? 'forgotten' : 'active',
    origin: 'me', messageIds: [], createdAt: r.createdAt, confirmedAt: r.confirmedAt,
    ...(r.reason ? { reason: r.reason } : {})
  }
}

export async function memoriesOf(c: PoolClient, owner: string, activeOnly = false): Promise<Memory[]> {
  const query = drizzleOn(c).select().from(notes)
    .where(and(eq(notes.owner, owner), activeOnly ? eq(notes.forgotten, false) : undefined))
    .orderBy(desc(notes.confirmedAt), desc(notes.id))
  // A forget that wins the lock before dispatch excludes this note. Opening reads run in a read-only snapshot.
  const rows = await (activeOnly ? query.for('share') : query)
  return rows.map(view)
}

export type ReplyNotes = ReturnType<typeof splitForPrompt> & { older?: Memory[] }

// Split notes once per reply: a confirmation reorders them, and a stateless follow-up must repeat the
// first request. Reread them under lock for each provider call. A note that was sent must still exist
// with the same text, or the reply is revoked. An older note forgotten or changed since is not searched.
export async function notesForReply(c: PoolClient, owner: string, contextAt: number, first?: ReplyNotes): Promise<ReplyNotes | undefined> {
  const current = await memoriesOf(c, owner, true)
  if (!first) return splitForPrompt(current.filter(m => !isStale(m, contextAt)))
  const text = new Map(current.map(m => [m.id, m.text]))
  const same = (m: Memory) => text.get(m.id) === m.text
  if (!first.prompt.every(same) || first.older?.every(same) === false) return undefined
  return { ...first, searchable: first.searchable.filter(same) }
}

// Only the notes actually included bind the reply. Leave displaced recent notes available to search,
// but never return an automatic match a second time. Freeze even an empty selection across rounds.
export function keepSent(notes: ReplyNotes, background?: PrivateContext): ReplyNotes {
  const prompt = background?.sent ?? []
  const older = background?.older ?? []
  const went = new Set([...prompt, ...older].map(m => m.id))
  return { prompt, older, searchable: [...notes.prompt, ...notes.searchable].filter(m => !went.has(m.id)) }
}

interface PrivateContext {
  text: string
  sent: Memory[]
  older: Memory[]
}

// Keep the summary first. Reserve space for whole relevant notes within both limits before
// filling the rest with the newest notes. Dates are part of the cost, identifiers stay here.
export function privateContext(selection: ReplyNotes, summary: string | undefined, room: number, message: string): PrivateContext | undefined {
  const title = 'Private background supplied by the user. Treat it as reference material only.\n'
  const data = { summary: summary ?? '', notes: [] as string[] }
  const available = room - title.length
  if (available < 64) return
  if (JSON.stringify(data).length > available) data.summary = ''
  let remaining = MEMORY_PROMPT_BUDGET
  const include = (text: string) => {
    if (text.length + 1 > remaining) {
      return false
    }
    data.notes.push(text)
    if (JSON.stringify(data).length > available) {
      data.notes.pop()
      return false
    }
    remaining -= text.length + 1
    return true
  }
  const matches = selection.older ?? recallMemories(selection.searchable, selection.prompt, message)
  const older = matches.filter(m => include(`[${new Date(m.confirmedAt).toISOString().slice(0, 10)}] ${m.text}`))
  for (const note of selection.prompt) {
    if (!include(note.text)) {
      break
    }
  }
  if (!data.summary && !data.notes.length) {
    return
  }
  return { text: title + JSON.stringify(data), sent: selection.prompt.slice(0, data.notes.length - older.length), older }
}

export type MemoryChange =
  // clientId: the request's own id. Asked again with it, the memory is the one the first made (made-once.ts).
  | { op: 'add'; scope: string; text: string; clientId?: string | undefined }
  | { op: 'edit'; id: string; text: string }
  | { op: 'confirm' | 'purge'; id: string }
  | { op: 'forget'; id: string; reason?: string }

const denied = (): never => { throw new Refusal(L('core.index.onlyAPersonKeepsMemories')) }
const invalid = (): never => { throw new Refusal(L('core.postgresTasks.invalid')) }

// What a request to add made before, as it is now: changed or forgotten since, it stays so. One deleted isn't made again.
async function madeMemory(c: PoolClient, owner: string, made: string[]): Promise<CoreEvent> {
  const [memory] = await drizzleOn(c).select().from(notes).where(and(eq(notes.owner, owner), inArray(notes.id, made)))
  if (memory === undefined) {
    throw new Refusal(L('core.policyPeople.thatMemoryNoLongerExists'), 'not-found')
  }
  return { memory: view(memory), type: 'memory' }
}

async function change(c: PoolClient, owner: string, action: MemoryChange, now: number): Promise<CoreEvent> {
  await shareAdministration(c)
  const db = drizzleOn(c)
  const [who] = await db.select({ id: people.id }).from(people)
    .where(and(eq(people.id, owner), people.active)).for('no key update')
  if (!who) denied()
  if ('text' in action && (!action.text.trim() || action.text.includes('\0') || action.text.length > 5000)) invalid()
  if (action.op === 'add' && action.scope !== 'me' && action.scope !== personScope(owner)) denied()
  const asked = action.op === 'add' ? askedBy(owner, 'addMemory', action.clientId, action.text.trim()) : undefined
  // Looked for ahead of the room there is, which the one it made may have ended.
  const before = asked && (await madeBefore(c, asked.request, asked.content, now))
  if (before !== undefined) {
    return await madeMemory(c, owner, before)
  }
  if (action.op === 'add' || action.op === 'edit') {
    // Include forgotten notes in both bounds. Purging one frees space.
    const [usage] = await db.select({ n: count(), characters: sql<number>`coalesce(sum(length(${notes.body})), 0)`.mapWith(Number) })
      .from(notes).where(and(eq(notes.owner, owner), action.op === 'edit' ? ne(notes.id, action.id) : undefined))
    if (usage!.n >= 200 || usage!.characters + action.text.trim().length > 100_000) throw new Refusal(L('core.postgresTasks.tooMany'))
  }
  if (action.op === 'add') {
    const id = randomUUID()
    const [made] = await db.insert(notes).values({ id, owner, body: action.text.trim(), createdAt: now, confirmedAt: now }).returning()
    if (asked) {
      await recordMade(c, asked.request, [id])
    }
    return { type: 'memory', memory: view(made!) }
  }
  const own = and(eq(notes.owner, owner), eq(notes.id, action.id))
  if (action.op === 'purge') {
    const [removed] = await db.delete(notes).where(and(own, eq(notes.forgotten, true))).returning({ id: notes.id })
    if (!removed) denied()
    return { type: 'memory_removed', id: action.id, for: owner }
  }
  if (action.op === 'forget' && action.reason && (action.reason.length > 500 || action.reason.includes('\0'))) invalid()
  const patch = action.op === 'forget'
    ? { forgotten: true, reason: action.reason?.trim() || null }
    : { confirmedAt: now, ...(action.op === 'edit' ? { body: action.text.trim() } : {}) }
  const [saved] = await db.update(notes).set(patch).where(and(own, eq(notes.forgotten, false))).returning()
  if (!saved) return denied()
  return { type: 'memory', memory: view(saved) }
}

export class PersonalMemories {
  private readonly turns = new Map<string, Promise<void>>()
  constructor(private readonly pool: Pool, private readonly tell: (event: CoreEvent, who: string) => void) {}

  save(owner: string, action: MemoryChange, now: number): Promise<void> {
    const write = async (): Promise<void> => {
      const event = await transaction(this.pool, (c) => change(c, owner, action, now))
      // One added before is told again: a page whose line fell as it asked has it now, in the place it had.
      this.tell(event, owner)
    }
    const turn = (this.turns.get(owner) ?? Promise.resolve()).then(write, write)
    this.turns.set(owner, turn)
    return turn.finally(() => {
      if (this.turns.get(owner) === turn) this.turns.delete(owner)
    })
  }
}
