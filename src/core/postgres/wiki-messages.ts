// One explicit copy of the selected message. No neighboring messages, thread context, author
// details, attachments or run data are loaded into the wiki.
import { and, eq, exists, or } from 'drizzle-orm'
import type { Pool } from 'pg'
import { L } from '../../shared/lang'
import { permissionsIn, shareAdministration } from './administration'
import { presentPerson } from './agents'
import { drizzleOn } from './drizzle'
import { askedBy } from './made-once'
import { storedMessage } from './message-store'
import { agentReplies, conversations, messages } from './schema'
import { transaction } from './transaction'
import { everyoneReads } from './wiki-audience'
import { textOf } from './wiki-changes-rules'
import { notAllowed, refuse } from './wiki-rules'
import { addWikiNote } from './wiki-sources'

export { sharedMessage } from './wiki-audience'

export class PostgresWikiMessages {
  constructor(private readonly pool: Pool) {}

  // True: a new note. False: the one the same request (`clientId`, made-once.ts) saved before, with the text it had then.
  async keepMessage(actorId: string, messageId: string, now = Date.now(), clientId?: string): Promise<boolean> {
    const id = textOf(messageId, 200)
    return transaction(this.pool, async (c) => {
      await shareAdministration(c)
      if (!(await permissionsIn(c, actorId)).includes('post')) return notAllowed()
      const actor = (await presentPerson(c, actorId)) ?? notAllowed()
      const db = drizzleOn(c)
      const ref = (await storedMessage(c, id)) ?? notAllowed()
      // Lock in the same order as agent reads. Closing a channel takes FOR NO KEY UPDATE.
      // Invitations are accepted under NAME_LOCK and can change the audience too.
      const [channel] = await db.select({
        id: conversations.id, kind: conversations.kind, name: conversations.name, closed: conversations.closed,
        pair: conversations.pair, archived: conversations.archived
      }).from(conversations).where(eq(conversations.id, ref.conversationId)).for('share')
      if (!channel) return notAllowed()
      if (!(await everyoneReads(c, channel, ref.at, now))) return notAllowed()

      // A failed run also writes a message under the agent's name. Only an answer recorded as
      // completed for this agent and channel may be published.
      const completed = db.select({ id: agentReplies.id }).from(agentReplies).where(and(
        eq(agentReplies.answerId, id), eq(agentReplies.conversationId, channel.id),
        eq(agentReplies.agentId, messages.authorId), eq(agentReplies.status, 'done')
      ))
      const [message] = await db.select({ text: messages.text }).from(messages).where(and(
        eq(messages.id, id), eq(messages.conversationId, channel.id), eq(messages.at, ref.at),
        or(eq(messages.authorKind, 'person'), and(eq(messages.authorKind, 'agent'), exists(completed)))
      )).for('share')
      if (!message) return notAllowed()
      if (!message.text.trim()) return refuse(L('core.postgresWiki.emptyMessage'))
      // All that is above holds for one asked again too: whoever may not keep this message now hears nothing of the note.
      return await addWikiNote(c, actor, { title: `#${channel.name}`, text: message.text }, now, askedBy(actorId, 'wikiKeepMessage', clientId, id))
    })
  }
}
