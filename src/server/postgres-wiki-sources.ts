// The wiki's sources and writing instructions. Only a committed change tells other pages to reload. What changes the
// proposals that wait also tells whoever decides them, whose "For you" lists them.
import type { Pool } from 'pg'
import type { AiSource } from '../core/postgres/ai-services'
import { PostgresWikiCuration } from '../core/postgres/wiki-curation'
import type { WikiCurationOptions } from '../core/postgres/wiki-curation'
import { Refusal } from '../core/postgres/refusal'
import { PostgresWikiSources, type WikiSourcesOptions } from '../core/postgres/wiki-sources'
import type { Method, Params } from '../shared/rpc'
import { limitError, paramsError } from '../shared/rpc-shapes'
import { documentReader, linkReader } from './document-reader'
import type { PostgresChatPages } from './postgres-chat'

export const WIKI_SOURCE_METHODS = ['wikiSources', 'wikiSource', 'wikiRemoveSource', 'wikiAddNote', 'wikiAddFile', 'wikiAddLink', 'wikiOpenOriginal', 'wikiSchema', 'wikiSaveSchema', 'wikiIngestAgain', 'wikiRedoChange'] as const satisfies readonly Method[]

export function serveWikiSources(pages: Pick<PostgresChatPages, 'onAccess' | 'register' | 'tell' | 'tellAdministrators'>, pool: Pool, options: WikiSourcesOptions & Required<WikiCurationOptions> & { service?: AiSource }): PostgresWikiSources {
  const changed = (): void => pages.tell({ type: 'wiki' })
  const proposalsChanged = async (): Promise<void> => {
    changed()
    await pages.tellAdministrators()
  }
  const store = new PostgresWikiSources(pool, { added: changed, extract: options.extract ?? documentReader(), readLink: options.readLink ?? linkReader() })
  pages.onAccess(() => {
    store.accessMoved()
  })
  pages.register('wikiSources', async ({ person, params }) => {
    checked('wikiSources', params)
    return store.list(person.id)
  })
  pages.register('wikiSource', async ({ person, params }) => store.source(person.id, checked('wikiSource', params).id))
  pages.register('wikiOpenOriginal', async ({ person, params }) => store.original(person.id, checked('wikiOpenOriginal', params).id))
  pages.register('wikiRemoveSource', async ({ person, params, now }) => {
    if (await store.removeSource(person.id, checked('wikiRemoveSource', params).id, now)) await proposalsChanged()
  })
  pages.register('wikiAddNote', async ({ person, params, now }) => await store.addNote(person.id, checked('wikiAddNote', params), now))
  pages.register('wikiAddFile', async ({ person, params, now, stopped }) => await store.addFile(person.id, checked('wikiAddFile', params), now, stopped))
  pages.register('wikiAddLink', async ({ person, params, now, stopped }) => await store.addLink(person.id, checked('wikiAddLink', params), now, stopped))
  pages.register('wikiSchema', async ({ person, params }) => {
    checked('wikiSchema', params)
    return store.schema(person.id)
  })
  pages.register('wikiSaveSchema', async ({ person, params, now }) => {
    if (await store.saveSchema(person.id, checked('wikiSaveSchema', params).text, now)) changed()
  })
  const curator = new PostgresWikiCuration(pool, options.service, { proposed: options.proposed })
  pages.register('wikiIngestAgain', async ({ person, params, stopped }) => {
    await curator.generate(person.id, checked('wikiIngestAgain', params).id, stopped)
    await proposalsChanged()
  })
  pages.register('wikiRedoChange', async ({ person, params, stopped }) => {
    const count = await curator.redo(person.id, checked('wikiRedoChange', params).id, stopped)
    await proposalsChanged()
    return count
  })
  return store
}

function checked<M extends (typeof WIKI_SOURCE_METHODS)[number]>(method: M, params: unknown): Params<M> {
  const wrong = paramsError(method, params) ?? limitError(method, params)
  if (wrong) throw new Refusal(wrong)
  return (params ?? {}) as Params<M>
}
