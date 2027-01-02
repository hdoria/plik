import { L } from './L'
import type { Agent, Conversation, JSON } from './Models'

// A message's files sent to the agents it calls, only when the person says so on that message, as on the web page
// (Conversation.tsx, src/shared/agent-files.ts, docs/postgres-agents.md). The server decides again. In doubt, nothing
// is offered and nothing goes. (AgentFiles.swift)

/** A file attached: its bytes in base64, and how many they are. */
export interface AttachedFile {
  readonly name?: string
  readonly data: string
  readonly size: number
}

/**
 * How far the files go (src/renderer/src/files-choice.ts): pictures and PDFs alone; the text of the documents too, which
 * the server reads; that for some of the agents, and any file to the computer of the others; or any file, to the
 * computer of each of them.
 */
export type FilesReach = 'seen' | 'read' | 'mixed' | 'computers'

/** What the person allowed: which agents get the files, and whether any file they can open goes or only pictures and PDFs. */
export interface FileLeave {
  readonly zip?: boolean
  readonly any: boolean
  readonly to: readonly string[]
  /** With `any`, which of them get the files on a computer. Absent: every one, also in a message kept by the app of before. */
  readonly there?: readonly string[]
}

/** The pictures, PDFs and documents of one message that may go outside a computer. */
export const FILE_LIMITS = { count: 3, sizeMB: 5, totalMB: 8 } as const
export type FileLimit = 'count' | 'size' | 'total'

/** The option above the field. Over a limit there is no leave to give: the server would refuse the message. */
export interface FileOffer {
  readonly zip: boolean
  readonly agents: readonly Agent[]
  readonly reach: FilesReach
  /** How many of them have a computer that opens any file. */
  readonly computers: number
  readonly over: FileLimit | null
  readonly leave: FileLeave | null
}

const MB = 1024 * 1024
const CODE = /(`{3,}|~{3,})[\s\S]*?(?:\1|$)|`[^`\n]*`/g
const MENTION = /(^|[^\w@])@([a-z0-9][a-z0-9_-]{1,59})\b/gi
const CHANNEL_MENTIONS = ['everyone', 'all']

export const isChannelMention = (handle: string): boolean => CHANNEL_MENTIONS.includes(handle.toLowerCase())

export function channelMention(query: string, c: Conversation | null): string | undefined {
  if (!c?.isChannel || c.pair || c.archived) return undefined
  return CHANNEL_MENTIONS.find((handle) => handle.startsWith(query.toLowerCase()))
}

/** The @handles of a message, once each, outside code (src/shared/agents.ts mentionedHandles). */
export const mentionedHandles = (text: string): string[] =>
  [...new Set([...text.replace(CODE, ' ').matchAll(MENTION)].map((m) => m[2].toLowerCase()))]

/**
 * The agents a message calls, as the server finds them (agent-replies.ts `called`): whoever isn't set aside and, in a
 * channel, isn't in test. No other is left out here, or its files would go to one nobody named. `shared`: other people
 * are here.
 */
export function calledBy(text: string, c: Conversation | null, agents: readonly Agent[], shared: boolean): Agent[] {
  if (c === null || c.archived || c.pair) return []
  if (!c.isChannel) return agents.filter((a) => a.id === c.name && !a.archived)
  const callable = agents.filter((a) => !a.archived && a.raw.testing !== true)
  const handles = mentionedHandles(text)
  if (handles.length > 0) return handles.filter((h) => !isChannelMention(h)).flatMap((h) => callable.find((a) => a.handle.toLowerCase() === h) ?? [])
  if (shared || c.answers !== null || text.trim() === '') return []
  // One that isn't among the agents here counts: this person may not see it, and the server does.
  const pinned = c.members.filter((id) => agents.find((a) => a.id === id)?.archived !== true)
  return pinned.length === 1 ? callable.filter((a) => a.id === pinned[0]) : []
}

/** By its first bytes, as the server tells (attachments.ts `kept`). */
function pictureOrPdf(file: AttachedFile): boolean {
  const head = atob(file.data.slice(0, 16))
  return ['\x89PNG\r\n\x1a\n', '\xff\xd8\xff', 'GIF8', '%PDF-'].some((start) => head.startsWith(start)) || (head.startsWith('RIFF') && head.slice(8) === 'WEBP')
}

/** The documents whose text the server reads, by the end of their names (src/shared/agent-files.ts DOCUMENT_ENDS). */
const DOCUMENT_ENDS: readonly string[] = ['docx', 'xlsx', 'csv', 'txt', 'md', 'log', 'json', 'tsv', 'yml', 'yaml']
const isDocument = (file: AttachedFile): boolean =>
  !pictureOrPdf(file) && DOCUMENT_ENDS.includes(/\.([a-z0-9]+)$/i.exec(file.name ?? '')?.[1]?.toLowerCase() ?? '')

/**
 * `computes`: this agent has a computer that opens any file. `reads`: the server reads documents for the ones without,
 * and said which those are. Without that word only pictures and PDFs go to them, as an older server takes.
 */
export function fileOffer(text: string, files: readonly AttachedFile[], called: readonly Agent[], computes: (a: Agent) => boolean, reads = false): FileOffer | null {
  if (called.length === 0 || files.length === 0 || text.trim() === '') return null
  const there = called.filter(computes).map((a) => a.id)
  const every = there.length === called.length
  const archive = (f: AttachedFile): boolean => /\.zip$/i.test(f.name ?? '')
  const zip = files.some(archive)
  const document = (f: AttachedFile): boolean => reads && !every && isDocument(f)
  const read = files.some(document)
  const going = files.filter((f) => archive(f) || pictureOrPdf(f) || document(f))
  if (!every && going.length === 0) return null
  const over = every && !zip ? null : overLimit(going.map((f) => f.size))
  const seen: FilesReach = !read ? 'seen' : there.length > 0 ? 'mixed' : 'read'
  return {
    agents: called,
    reach: every ? 'computers' : seen,
    computers: there.length,
    zip,
    over,
    leave: over === null ? { any: every || read, ...(zip && { zip }), to: called.map((a) => a.id), ...(read && { there }) } : null,
  }
}

function overLimit(sizes: readonly number[]): FileLimit | null {
  if (sizes.length > FILE_LIMITS.count) return 'count'
  if (sizes.some((size) => size > FILE_LIMITS.sizeMB * MB)) return 'size'
  return sizes.reduce((sum, size) => sum + size, 0) > FILE_LIMITS.totalMB * MB ? 'total' : null
}

/** A computer takes one agent at a time (src/core/postgres/computers.ts): of several, one runs code. */
export const takesTurns = (offer: FileOffer): boolean => offer.reach !== 'seen' && offer.computers > 1

/** The person's choice about these files, for what the option said then. `on` false: it went by itself, and that is said. */
export interface FilesChoice {
  readonly on: boolean
  readonly now: FileLeave | null
  readonly text: string
  readonly files: readonly unknown[]
}

/**
 * The choice, by what would go now (src/renderer/src/files-choice.ts): other files, agents or reach take it back for
 * good. The person who picked other files or wrote for other agents knows why. With the same words someone else made
 * the change, and they are told. The same one when nothing changed. null: nothing chosen, nothing to say.
 */
export function follow(last: FilesChoice | null, text: string, now: FileLeave | null, files: readonly unknown[]): FilesChoice | null {
  if (last === null || !same(last.files, files)) return null
  if (sameLeave(last.now, now)) return last.text === text ? last : { ...last, text }
  const called = last.now !== null && now !== null && same(last.now.to, now.to)
  return !called && last.text !== text ? null : { on: false, now, text, files }
}

const sameLeave = (a: FileLeave | null, b: FileLeave | null): boolean =>
  a === null || b === null
    ? a === b
    : a.any === b.any && a.zip === b.zip && same(a.to, b.to) && (a.there === undefined) === (b.there === undefined) && same(a.there ?? [], b.there ?? [])

const same = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((x, i) => x === b[i])

/** A message that waited calls the agents the person allowed, and no other. */
export const sameAgents = (leave: FileLeave, called: readonly Agent[]): boolean =>
  same([...leave.to].sort(), called.map((a) => a.id).sort())

/**
 * One of them has a computer since the person chose, and could get there, whole, what they were told goes as text. The
 * server keeps to the text. Here the person hears of it before it goes, and chooses again, as on the page.
 */
export const goesFurther = (leave: FileLeave, called: readonly Agent[], computes: (a: Agent) => boolean): boolean =>
  leave.there !== undefined && called.some((a) => !leave.there?.includes(a.id) && computes(a))

/**
 * What sendMessage takes: nothing at all without a leave. The server writes no message that calls anyone else, and opens
 * no computer for an agent that the person wasn't told has one.
 */
export const leaveParams = (leave: FileLeave | null): Record<string, JSON> =>
  leave === null ? {} : { shareFiles: true, shareFilesWith: [...leave.to], ...(leave.any && { shareAnyFile: true, filesOnComputer: [...(leave.there ?? leave.to)] }), ...(leave.zip === true && { shareZip: true }) }

/** The server's code for a message that calls an agent the person didn't allow (src/shared/agent-files.ts). */
export const FILES_OTHER_AGENTS = 'files-other-agents'

/** That refusal says that this phone is behind on who answers: it reads the state again. */
export const behind = (code: string | null): boolean => code === FILES_OTHER_AGENTS

/** What the person hears when the server refuses a message. Back in the field, one with files asks again who gets them. */
export const notSent = (why: string, code: string | null): string =>
  behind(code)
    ? L.t('A mensagem agora chama outros agentes e não foi enviada. Edite-a para escolher de novo se eles recebem os arquivos.')
    : L.t('Não consegui enviar a mensagem.') + ' ' + why
