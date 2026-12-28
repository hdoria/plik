import type { Pool } from 'pg'
import { Refusal } from '../core/postgres/refusal'
import { PostgresWikiMessages } from '../core/postgres/wiki-messages'
import type { Method, Params } from '../shared/rpc'
import { limitError, paramsError } from '../shared/rpc-shapes'
import type { PostgresChatPages } from './postgres-chat'

export const WIKI_MESSAGE_METHODS = ['wikiKeepMessage'] as const satisfies readonly Method[]

export function serveWikiMessages(pages: Pick<PostgresChatPages, 'register' | 'tell'>, pool: Pool): PostgresWikiMessages {
  const store = new PostgresWikiMessages(pool)
  pages.register('wikiKeepMessage', async ({ person, params, now }) => {
    const wrong = paramsError('wikiKeepMessage', params) ?? limitError('wikiKeepMessage', params)
    if (wrong) throw new Refusal(wrong)
    const { clientId, messageId } = params as Params<'wikiKeepMessage'>
    if (await store.keepMessage(person.id, messageId, now, clientId)) {
      pages.tell({ type: 'wiki' })
    }
    // The answer counts change packages. Saving a source alone produces none.
    return 0
  })
  return store
}
