// One library per installation. Administration protects roles and agent archival.
// Writers then serialize name checks, versions and edits under SKILLS_LOCK.
// A reply shares the latter lock while checking the recipes it can use.
import { randomUUID } from 'node:crypto'
import { and, arrayOverlaps, asc, desc, eq, exists, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { seesAgent } from '../../shared/access'
import { L } from '../../shared/lang'
import { batchContent, inspectSkill, isUpload, skillName, SKILL_BATCH_BYTES, SKILL_BATCH_COUNT, uploadSize } from '../../shared/skill-import'
import type { SkillBatch, SkillOutcome } from '../../shared/skill-import'
import { MAX_SKILL_BODY_LENGTH, tooLongSkill } from '../../shared/skills'
import type { Person, Skill, SkillInput, SkillVersion } from '../../shared/types'
import { isAdmin } from '../policy-people'
import { shareAdministration } from './administration'
import { presentPerson } from './agents'
import { drizzleOn, type Tx } from './drizzle'
import { alreadyMade, madeBefore, madeBy, recordMade } from './made-once'
import { Refusal } from './refusal'
import { agents } from './schema'
import { skills, skillVersions } from './skills-schema'
import { transaction } from './transaction'

export const SKILLS_LOCK = 731_804_341
export async function shareSkillsLock(c: PoolClient): Promise<void> {
  await c.query('SELECT pg_advisory_xact_lock_shared($1)', [SKILLS_LOCK])
}

const READ = 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
type Row = typeof skills.$inferSelect
const active = eq(skills.state, 'active')
const allAgents = sql`cardinality(${skills.agents}) = 0`

function invalid(): never {
  throw new Refusal(L('core.postgresTasks.invalid'))
}

const text = (v: unknown): v is string => typeof v === 'string' && !v.includes('\0')
const validId = (v: unknown): v is string => text(v) && !!v.trim() && v.length <= 128

export { skillName } from '../../shared/skill-import'

// A skill as it may be kept, or a refusal.
export function skillRecipe(input: SkillInput) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || input.source !== undefined) invalid()
  if (('state' in input && input.state !== 'active' && input.state !== 'archived') ||
      'proposedBy' in input || 'replaces' in input || 'reason' in input) invalid()
  if (!text(input.name) || !text(input.description) || !text(input.body) || !Array.isArray(input.agents)) invalid()
  const name = skillName(input.name)
  const description = input.description.trim()
  const body = input.body.trim()
  if (!name) throw new Refusal(L('core.skills.giveTheSkillAName'))
  if (!description) throw new Refusal(L('core.skills.sayWhenToUseIt'))
  if (!body) throw new Refusal(L('core.skills.writeTheRecipe'))
  if (body.length > MAX_SKILL_BODY_LENGTH) throw new Refusal(tooLongSkill())
  const ids = [...new Set(input.agents)]
  if (!ids.every(validId)) invalid()
  return { name, description, body, agents: ids }
}

async function actorIn(c: PoolClient, id: string, adminOnly = false): Promise<Person> {
  const actor = validId(id) && await presentPerson(c, id)
  if (!actor || (adminOnly && !isAdmin(actor))) throw new Refusal(L('core.postgresTasks.notAllowed'))
  return actor
}

// An existing assignment survives archival and an unrelated edit. Reject the
// entire selection if a new ID cannot be assigned: [] means every agent.
async function checkAssignments(db: Tx, ids: string[], old?: Row): Promise<void> {
  if (!ids.length) return
  const existing = new Set(old?.agents)
  const rows = await db.select({ id: agents.id, archived: agents.archivedAt }).from(agents)
  const allowed = new Set(rows.filter(a => a.archived === null || existing.has(a.id)).map(a => a.id))
  if (!ids.every(id => allowed.has(id))) invalid()
}

async function current(db: Tx, id: string, expectedAt?: number): Promise<Row> {
  if (!validId(id) || !Number.isSafeInteger(expectedAt)) invalid()
  const [row] = await db.select().from(skills).where(eq(skills.id, id))
  if (!row || row.updatedAt !== expectedAt) throw new Refusal(L('core.wiki.thisPageChangedSinceItWas'))
  return row
}

async function taken(db: Tx, name: string, except?: string): Promise<boolean> {
  const [row] = await db.select({ id: skills.id }).from(skills)
    .where(and(active, eq(skills.name, name), except ? ne(skills.id, except) : undefined))
  return !!row
}

async function checkName(db: Tx, name: string, except?: string): Promise<void> {
  if (await taken(db, name, except)) throw new Refusal(L('core.skills.theresAlreadyASkillCalled', { name }))
}

async function keep(db: Tx, old: Row, by: string, at: number): Promise<void> {
  const { id: skillId, name, description, body } = old
  await db.insert(skillVersions).values({ skillId, name, description, body, by, at })
}

const nextTime = (old: Row) => Math.max(Date.now(), old.updatedAt + 1)

async function edit(db: Tx, actor: string, old: Row, values: ReturnType<typeof skillRecipe>): Promise<Skill> {
  await checkAssignments(db, values.agents, old)
  await checkName(db, values.name, old.id)
  const updatedAt = nextTime(old)
  if (old.name !== values.name || old.description !== values.description || old.body !== values.body) {
    await keep(db, old, actor, updatedAt)
  }
  const [row] = await db.update(skills).set({ ...values, state: 'active', updatedAt }).where(eq(skills.id, old.id)).returning()
  return row!
}

// The caller holds the shared administration and skills locks. Even an
// all-agent recipe is unavailable to an archived or nonexistent agent, and to
// one in test, which may have come from a file: it reads only what names it.
export function skillScope(db: Tx, agentId: string, allowAssigned: boolean) {
  const present = and(eq(agents.id, agentId), isNull(agents.archivedAt))
  const available = db.select({ id: agents.id }).from(agents).where(present)
  const released = db.select({ id: agents.id }).from(agents).where(and(present, eq(agents.testing, false)))
  return and(active, exists(available),
    or(and(allAgents, exists(released)), allowAssigned ? sql`${agentId} = ANY(${skills.agents})` : undefined))
}

async function visibleSkills(c: PoolClient, person: Person): Promise<Skill[]> {
  const db = drizzleOn(c)
  if (isAdmin(person)) return db.select().from(skills).orderBy(asc(skills.name), asc(skills.id))
  const current = await db.select({ id: agents.id }).from(agents).where(isNull(agents.archivedAt))
  const visible = new Set(current.map(a => a.id).filter(id => seesAgent(person, [], id)))
  // Exclude inaccessible recipes before fetching their bodies. Filtering
  // the IDs of the remaining rows can never turn a selection into [].
  const assigned = visible.size ? arrayOverlaps(skills.agents, [...visible]) : undefined
  const rows = await db.select().from(skills).where(and(active, or(allAgents, assigned))).orderBy(asc(skills.name))
  return rows.map(row => ({ ...row, agents: row.agents.filter(id => visible.has(id)) }))
}

// Read the actor here so the rest of an opening can use the same effective
// access on this connection, never a role or selection from the session.
export async function skillLibrary(c: PoolClient, actor: string) {
  const person = await actorIn(c, actor)
  return { person, skills: await visibleSkills(c, person) }
}

export class PostgresSkills {
  constructor(private readonly pool: Pool, private readonly changed?: () => void) {}

  list(actor: string): Promise<Skill[]> {
    return transaction(this.pool, async c => {
      const library = await skillLibrary(c, actor)
      return library.skills
    }, READ)
  }

  versions(actor: string, skillId: string): Promise<SkillVersion[]> {
    return transaction(this.pool, async c => {
      await actorIn(c, actor, true)
      if (!validId(skillId)) invalid()
      return drizzleOn(c).select().from(skillVersions).where(eq(skillVersions.skillId, skillId))
        .orderBy(desc(skillVersions.at), desc(skillVersions.id))
    }, READ)
  }

  // A new one with a `clientId`, asked again, answers with the skill the first made, as it is now (made-once.ts), and
  // tells no one. One deleted since isn't made again. A change has its revision (`expectedAt`), and takes no id.
  async save(actor: string, input: SkillInput, expectedAt?: number, clientId?: string): Promise<Skill> {
    const { skill, before } = await this.locked(actor, async (db, c) => {
      const values = skillRecipe(input)
      if (input.id !== undefined) {
        if (clientId !== undefined) {
          throw new Refusal(L('shared.rpcShapes.invalidRequestField', { field: 'clientId' }))
        }
        return { before: false, skill: await edit(db, actor, await current(db, input.id, expectedAt), values) }
      }
      const at = Date.now()
      const request = clientId === undefined ? undefined : { clientId, method: 'saveSkill' as const, personId: actor }
      const made = request && await madeBefore(c, request, JSON.stringify([values.name, values.description, values.body, values.agents]), at)
      if (made !== undefined) {
        const [row] = await db.select().from(skills).where(inArray(skills.id, made))
        if (row === undefined) {
          throw new Refusal(L('core.index.thatSkillNoLongerExists'), 'not-found')
        }
        return { before: true, skill: row }
      }
      await checkAssignments(db, values.agents)
      await checkName(db, values.name)
      const id = randomUUID()
      const [row] = await db.insert(skills).values({ ...values, id, state: 'active', createdAt: at, updatedAt: at }).returning()
      if (request !== undefined) {
        await recordMade(c, request, [id])
      }
      return { before: false, skill: row! }
    })
    if (!before) {
      this.changed?.()
    }
    return skill
  }

  // The one that this person's request with that `clientId` made, if it is still there.
  async madeBy(actor: string, clientId: string): Promise<string | null> {
    return await transaction(this.pool, async c => {
      await actorIn(c, actor, true)
      const made = await madeBy(c, { clientId, method: 'saveSkill', personId: actor })
      const [row] = await drizzleOn(c).select({ id: skills.id }).from(skills).where(inArray(skills.id, made))
      return row?.id ?? null
    }, READ)
  }

  // Keep one position per file in the receipt. Empty positions were refused.
  // A lookup waits for a concurrent import under the same lock, and never creates.
  async importBatch(actor: string, batch: SkillBatch): Promise<SkillOutcome[] | null> {
    const { results: outcomes, notify } = await this.locked(actor, async (db, c) => {
      const { files, agents: selection, clientId, check } = batch
      if (!Array.isArray(files) || !files.length || files.length > SKILL_BATCH_COUNT ||
          files.reduce((size, file) => size + (isUpload(file) ? uploadSize(file.data) : 0), 0) > SKILL_BATCH_BYTES) {
        throw new Refusal(L('shared.skills.batchLimit'))
      }
      if (!Array.isArray(selection) || !selection.every(validId) || typeof check !== 'boolean') {
        invalid()
      }
      const ids = [...new Set(selection)]
      const at = Date.now()
      const request = { clientId, method: 'importSkills' as const, personId: actor }
      const content = batchContent(files, ids)
      const made = check ? await alreadyMade(c, request, content) : await madeBefore(c, request, content, at)
      if (check && made === undefined) {
        return { results: null, notify: false }
      }
      const inspected = files.map(inspectSkill)
      if (made !== undefined) {
        const results = inspected.map((item, i): SkillOutcome => {
          if ('error' in item) {
            return item.error
          }
          return (made[i] ?? '') === '' ? 'duplicate' : 'imported'
        })
        return { results, notify: false }
      }
      await checkAssignments(db, ids)
      const names = inspected.flatMap(item => 'recipe' in item ? [item.recipe.name] : [])
      const existing = await db.select({ name: skills.name }).from(skills).where(and(active, inArray(skills.name, names)))
      const used = new Set(existing.map(row => row.name))
      const created: Row[] = []
      const receipt: string[] = []
      const results = inspected.map((item): SkillOutcome => {
        if ('error' in item || used.has(item.recipe.name)) {
          receipt.push('')
          return 'error' in item ? item.error : 'duplicate'
        }
        used.add(item.recipe.name)
        const id = randomUUID()
        created.push({ ...item.recipe, agents: ids, id, state: 'active', createdAt: at, updatedAt: at })
        receipt.push(id)
        return 'imported'
      })
      if (created.length > 0) {
        await db.insert(skills).values(created)
      }
      await recordMade(c, request, receipt)
      return { results, notify: created.length > 0 }
    })
    if (notify) {
      this.changed?.()
    }
    return outcomes
  }

  archive(actor: string, id: string, archived: boolean, expectedAt: number): Promise<Skill> {
    return this.write(actor, async db => {
      if (typeof archived !== 'boolean') invalid()
      const old = await current(db, id, expectedAt)
      if (!archived) await checkName(db, old.name, id)
      const [row] = await db.update(skills).set({ state: archived ? 'archived' : 'active', updatedAt: nextTime(old) })
        .where(eq(skills.id, id)).returning()
      return row!
    })
  }

  remove(actor: string, id: string, expectedAt: number): Promise<void> {
    return this.write(actor, async db => {
      await current(db, id, expectedAt)
      await db.delete(skills).where(eq(skills.id, id))
    })
  }

  restore(actor: string, skillId: string, versionId: number, expectedAt: number): Promise<Skill> {
    return this.write(actor, async db => {
      const old = await current(db, skillId, expectedAt)
      if (!Number.isSafeInteger(versionId) || versionId < 1) invalid()
      const [v] = await db.select().from(skillVersions).where(and(eq(skillVersions.skillId, skillId), eq(skillVersions.id, versionId)))
      if (!v) throw new Refusal(L('core.index.thatVersionNoLongerExists'))
      const updatedAt = nextTime(old)
      await keep(db, old, actor, updatedAt)
      const name = await taken(db, v.name, skillId) ? old.name : v.name
      const [row] = await db.update(skills).set({ name, description: v.description, body: v.body, updatedAt })
        .where(eq(skills.id, skillId)).returning()
      return row!
    })
  }

  private async write<T>(actor: string, run: (db: Tx) => Promise<T>): Promise<T> {
    const out = await this.locked(actor, run)
    this.changed?.()
    return out
  }

  private locked<T>(actor: string, run: (db: Tx, c: PoolClient) => Promise<T>): Promise<T> {
    return transaction(this.pool, async c => {
      await shareAdministration(c)
      await actorIn(c, actor, true)
      await c.query('SELECT pg_advisory_xact_lock($1)', [SKILLS_LOCK])
      return run(drizzleOn(c), c)
    })
  }
}
