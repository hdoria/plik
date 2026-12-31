import type { Pool } from 'pg'
import { Refusal } from '../core/postgres/refusal'
import { PostgresSkills } from '../core/postgres/skills'
import { frontmatter } from '../core/skill-markdown'
import { L } from '../shared/lang'
import type { Params } from '../shared/rpc'
import { limitError, paramsError } from '../shared/rpc-shapes'
import { decodeSkill } from '../shared/skill-import'
import type { SkillInput } from '../shared/types'
import type { PostgresChatPages } from './postgres-chat'

type Method = 'listSkills' | 'skillMade' | 'saveSkill' | 'importSkill' | 'importSkills' | 'archiveSkill' | 'removeSkill' | 'skillVersions' | 'restoreSkill'

function checked<M extends Method>(method: M, params: unknown): Params<M> {
  const wrong = paramsError(method, params) ?? limitError(method, params)
  if (wrong) throw new Refusal(wrong)
  return params as Params<M>
}

function revision(at?: number): number {
  if (at === undefined) throw new Refusal(L('core.postgresTasks.invalid'))
  return at
}

// Parse a single uploaded text file in memory. A client cannot name a file
// on the server or unpack an archive in the installation's directory.
export function uploadedSkill({ name, data }: Params<'importSkill'>): SkillInput {
  const text = decodeSkill({ name, data })
  if (text === undefined) {
    throw new Refusal(L('shared.skills.markdownOnly'))
  }
  const recipe = frontmatter(text)
  return { name: recipe.name ?? '', description: recipe.description ?? '', body: recipe.body, agents: [] }
}

export function serveSkills(pages: Pick<PostgresChatPages, 'register' | 'tell'>, pool: Pool): PostgresSkills {
  // Each reader has a different library. Never broadcast recipe text or assignments.
  const store = new PostgresSkills(pool, () => pages.tell({ type: 'skills_changed' }))
  pages.register('listSkills', ({ person, params }) => {
    checked('listSkills', params)
    return store.list(person.id)
  })
  pages.register('saveSkill', ({ person, params }) => {
    const { skill, expectedAt, clientId } = checked('saveSkill', params)
    return store.save(person.id, skill, expectedAt, clientId)
  })
  pages.register('skillMade', async ({ person, params }) => await store.madeBy(person.id, checked('skillMade', params).clientId))
  pages.register('importSkills', async ({ person, params }) => await store.importBatch(person.id, checked('importSkills', params)))
  pages.register('importSkill', ({ person, params }) => store.save(person.id, uploadedSkill(checked('importSkill', params))))
  pages.register('skillVersions', ({ person, params }) => store.versions(person.id, checked('skillVersions', params).skillId))
  pages.register('restoreSkill', async ({ person, params }) => {
    const { skillId, versionId, expectedAt } = checked('restoreSkill', params)
    await store.restore(person.id, skillId, versionId, revision(expectedAt))
  })
  pages.register('archiveSkill', async ({ person, params }) => {
    const { id, archived, expectedAt } = checked('archiveSkill', params)
    await store.archive(person.id, id, archived, revision(expectedAt))
  })
  pages.register('removeSkill', ({ person, params }) => {
    const { id, expectedAt } = checked('removeSkill', params)
    return store.remove(person.id, id, revision(expectedAt))
  })
  return store
}
