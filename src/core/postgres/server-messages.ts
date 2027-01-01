// The web server's questions about people (src/server/index.ts), answered from PostgreSQL with the replies
// the server already reads from the SQLite core (src/core/index.ts): the person a key opens, what an
// invite's page shows, a join, and a key for a device a pairing code signs in. The requests and replies are
// the server's as they are: on PostgreSQL the server asks here instead of the core. A question this module
// doesn't answer gets no reply. A failure of the database rejects: a server hearing nothing says so on the page.
//
// answerRpc answers a page's calls (src/shared/rpc.ts) about talking in a conversation the same way, with the
// same params, checks at the door and replies. It answers only the methods PostgreSQL has so far.
import { L } from '../../shared/lang'
import { limitError, paramsError } from '../../shared/rpc-shapes'
import type { Method, Params } from '../../shared/rpc'
import type { InviteInfo, Person } from '../../shared/types'
import type { PostgresChat, SendParams } from './chat'
import type { LargePage } from './history'
import type { PostgresPeople } from './people'
import { marksChosen, readAttachments } from './attachments'
import { documentsWith } from './chosen-documents'
import { Refusal } from './refusal'

export type CoreReply =
  | { type: 'auth-result'; id: string; person?: Person; removed?: true }
  | { type: 'invite-info-result'; id: string; data: InviteInfo }
  | { type: 'join-result'; id: string; data: { key?: string; person?: Person; error?: string } }
  | { type: 'device-key-result'; id: string; data: { key?: string; person?: Person } }

export async function answerServer(people: PostgresPeople, r: Record<string, unknown>, now = Date.now()): Promise<CoreReply | undefined> {
  const id = typeof r['id'] === 'string' ? r['id'] : ''
  switch (r['type']) {
    case 'auth': {
      const person = await people.authenticate(r['key'], now)
      return { type: 'auth-result', id, ...(person ? { person } : (await people.removedKey(r['key'])) ? { removed: true as const } : {}) }
    }
    case 'invite-info':
      return { type: 'invite-info-result', id, data: await people.inviteInfo(r['code'], now) }
    case 'join': {
      const out = await people.join(r['code'], r['name'], now, { about: r['about'], lang: r['lang'] })
      return { type: 'join-result', id, data: 'person' in out ? { person: out.person, key: out.key } : out }
    }
    case 'device-key':
      return { type: 'device-key-result', id, data: (await people.deviceKey(r['person'], r['label'], now, r['reopenings'], r['by'])) ?? {} }
    default:
      return undefined
  }
}

// The page's methods PostgreSQL answers. Any other is refused, so nothing reaches what this store doesn't
// guard yet.
export const CHAT_METHODS = ['snapshot', 'olderMessages', 'threadMessages', 'archiveThread', 'searchMessages', 'setChannelPeople', 'sendMessage', 'markRead', 'fileChange', 'artifactText'] as const satisfies readonly Method[]
type ChatMethod = (typeof CHAT_METHODS)[number]
const isChatMethod = (method: string): method is ChatMethod => (CHAT_METHODS as readonly string[]).includes(method)

// Whom the person let have a send's files. None said (a client from before the list) isn't an empty list, which is no one.
const allowedAgents = (said: string[] | null | undefined): string[] | undefined => said ?? undefined

// A time the database has no number for would be its error, not a refusal.
const exactTime = (at: number): number => {
  if (!Number.isSafeInteger(at)) {
    throw new Refusal(L('core.postgresTasks.invalid'))
  }
  return at
}

// Files already in the conversation, for the agents the person chose them for. A client that says none says no agent.
const chosenHere = (chosenFiles: string[] | null | undefined, to: string[] | null | undefined, computer?: boolean): Pick<SendParams, 'chosenFiles' | 'shareFilesWith' | 'chosenComputer'> =>
  chosenFiles && chosenFiles.length > 0 ? { chosenFiles, shareFilesWith: to ?? [], ...(typeof computer === 'boolean' ? { chosenComputer: computer } : {}) } : {}

// Who the person was told has a computer. A client that doesn't say is another thing than one that says none has.
const toldOf = (p: Params<'sendMessage'>): Pick<SendParams, 'filesOnComputer'> =>
  p.filesOnComputer ? { filesOnComputer: p.filesOnComputer } : {}

const zipChoice = (zip: boolean | null | undefined, attached: boolean | null | undefined, chosen: string[] | null | undefined, to: string[] | null | undefined): Pick<SendParams, 'shareZip' | 'shareFilesWith'> =>
  zip === true && (attached === true || (chosen?.length ?? 0) > 0) ? { shareZip: true, shareFilesWith: to ?? [] } : {}

function checkChatRequest(method: string, params: unknown): asserts method is ChatMethod {
  if (!isChatMethod(method)) {
    throw new Refusal(`${method} is not available on PostgreSQL yet`)
  }
  const wrong = paramsError(method, params) ?? limitError(method, params)
  if (wrong !== undefined) {
    throw new Refusal(wrong)
  }
}

function archiveParams(params: unknown): Params<'archiveThread'> {
  if (params === null || typeof params !== 'object' || !('rootId' in params) || typeof params.rootId !== 'string' || !('archived' in params) || typeof params.archived !== 'boolean') {
    throw new Refusal(L('core.postgresTasks.invalid'))
  }
  return { rootId: params.rootId, archived: params.archived }
}

function changeQuery(params: unknown): Params<'fileChange'> {
  if (typeof params !== 'object' || !params || !('id' in params) || typeof params.id !== 'string') {
    throw new Refusal(L('core.postgresTasks.invalid'))
  }
  const clientId = 'clientId' in params && typeof params.clientId === 'string' ? params.clientId : undefined
  return { id: params.id, clientId, open: 'open' in params && params.open === true }
}

const shared = (p: Params<'sendMessage'>): Pick<SendParams, 'shareFiles' | 'shareFilesWith' | 'shareAnyFile'> =>
  p.shareFiles === true ? { shareFiles: true, shareFilesWith: allowedAgents(p.shareFilesWith), shareAnyFile: p.shareAnyFile === true } : {}

// A page's call by this person (only their id is taken), answered as the SQLite core answers it: the opening,
// a page further back, a thread, the search's hits, or nothing once the change committed. A refusal rejects with
// a Refusal (src/core/postgres/refusal.ts), whose words a page may show; a failure of the database rejects with
// its own error, for the server's log only.
export async function answerRpc(chat: PostgresChat, person: Pick<Person, 'id'>, method: string, params: unknown, now = Date.now(), large?: LargePage): Promise<unknown> {
  checkChatRequest(method, params)
  switch (method) {
    case 'snapshot':
      return chat.snapshot(person)
    case 'olderMessages': {
      const { conversationId, before, through, reopening, cursor } = params as Params<'olderMessages'>
      return chat.olderMessages(person, { conversationId, before: exactTime(before), ...(through !== undefined ? { through } : {}), reopening: reopening === true, ...(typeof cursor === 'string' ? { cursor } : {}) }, large)
    }
    case 'archiveThread': {
      await chat.archiveThread(person, archiveParams(params))
      return
    }
    case 'threadMessages': {
      const { rootId, cursor } = params as Params<'threadMessages'>
      return chat.threadMessages(person, { rootId, ...(typeof cursor === 'string' ? { cursor } : {}) }, large)
    }
    case 'searchMessages': {
      const { q, conversationId } = params as Params<'searchMessages'>
      return chat.searchMessages(person, { q, ...(conversationId !== undefined ? { conversationId } : {}) }, now)
    }
    case 'setChannelPeople':
      return void (await chat.setChannelPeople(person, params as Params<'setChannelPeople'>, now))
    case 'markRead':
      return void (await chat.markRead(person, params as Params<'markRead'>, now))
    case 'sendMessage': {
      // Validate uploads before hashing the send or taking the conversation lock.
      const request = params as Params<'sendMessage'>
      const { conversationId, text, threadId, images, files, mode, steerTo, clientId, shareFiles, shareFilesWith, shareZip, chosenFiles, chosenComputer, sharePersonalDocs, searchWeb } = request
      const attachments = readAttachments(images ?? [], files ?? [])
      const markedPicture = marksChosen(attachments, request)
      return void (await chat.sendMessage(person, { conversationId, text, threadId, attachments, markedPicture, pauseRevision: request.pauseRevision, mode, steerTo, clientId: clientId ?? undefined, ...shared(request), ...toldOf(request), ...chosenHere(chosenFiles, shareFilesWith, chosenComputer), ...documentsWith(request.chosenDocuments, shareFilesWith), ...zipChoice(shareZip, shareFiles, chosenFiles, shareFilesWith), ...(sharePersonalDocs ? { sharePersonalDocs: true } : {}), searchWeb: searchWeb === true }, now))
    }
    case 'fileChange': {
      return await chat.fileChange(person, changeQuery(params))
    }
    case 'artifactText':
      // Only a text attachment of a message the person reads; anything else (an agent's file): nothing.
      return chat.attachmentText(person, (params as Params<'artifactText'>).id)
  }
}
