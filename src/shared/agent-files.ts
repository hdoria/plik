// A person's pictures and PDFs sent to an agent on PostgreSQL (docs/postgres-agents.md), with no database: what a
// message may send, and why one that asks to is refused. Nothing goes unless the person asks for it on that message
// (sendMessage's `shareFiles`), off by default. Only to the agents that message calls, in a DM or a channel, and only
// while they are all among those the person saw when they chose (`shareFilesWith`), only the files of that message, only pictures and PDFs, within AGENT_FILES. Its other files stay in the chat.
// The person may agree to more, `shareAnyFile`: an agent with a computer (docs/agent-computers.md) then gets all of them
// there, of any kind and size a message takes. Any other gets the text of its documents, which the server reads
// (src/core/postgres/reply-documents.ts), within the same limits. A client that says only `shareFiles` told its person
// that pictures and PDFs go: nothing else does.
// `filesOnComputer` says which of them the person was told have a computer. One that got a computer since has none for
// that answer: what the person agreed to give it as text, or not at all, never goes there whole.
// A ZIP listing and the readable text inside it require `shareZip` and named recipients, even on a computer.
// Apart from all that, `chosenFiles` names files already in the conversation, one by one, whoever sent them, for those
// same agents to read with that message alone (src/core/postgres/chosen-files.ts). They count in the same limits.
// The store (src/core/postgres/agent-replies.ts) checks this when the message is written and again before anything
// leaves; a page may use it to hide the choice, never to decide.

export const AGENT_FILES = {
  count: 3, // pictures, PDFs and documents one message sends
  bytes: 5 * 1024 * 1024, // each
  total: 8 * 1024 * 1024, // all of them
  // Characters of the text of its documents, all together.
  text: 80_000
} as const

// What may go: the kinds attachments.ts reads from a file's bytes.
export type AgentFileKind = 'image' | 'pdf'
export const isAgentFileKind = (kind: string): kind is AgentFileKind => kind === 'image' || kind === 'pdf'

// The documents whose text the server reads for an agent, by the end of their names.
export type AgentDocumentKind = 'word' | 'sheet' | 'csv' | 'text'
const DOCUMENTS = new Map<string, AgentDocumentKind>([
  ['docx', 'word'],
  ['xlsx', 'sheet'],
  ['csv', 'csv'],
  ...['txt', 'md', 'log', 'json', 'tsv', 'yml', 'yaml'].map((end) => [end, 'text'] as const)
])
// ZIP contents need their own consent, even alongside other documents.
export const isZip = (name: string): boolean => /\.zip$/iu.test(name)
export const DOCUMENT_ENDS: readonly string[] = [...DOCUMENTS.keys()]
export const documentKind = (name: string): AgentDocumentKind | undefined => DOCUMENTS.get(/\.(?<end>[a-z0-9]+)$/iu.exec(name)?.groups?.end?.toLowerCase() ?? '')

// The code of a refusal for calling an agent outside those the person allowed (sendMessage's `shareFilesWith`). A page
// and the apps know it apart from the others: nothing was written, and the person chooses again.
export const FILES_OTHER_AGENTS = 'files-other-agents'

// The code of a refusal for the files chosen from the conversation (sendMessage's `chosenFiles`): a page says it by
// that choice.
export const FILES_CHOSEN = 'files-chosen'

export type AgentFilesRefusal =
  | 'not-called' // the message calls no agent
  | typeof FILES_OTHER_AGENTS
  | 'needs-text' // nothing written to ask the agent
  | 'nothing' // none among the attachments that may go
  | 'too-many' // more than AGENT_FILES.count
  | 'too-big' // one over AGENT_FILES.bytes
  | 'too-much' // all over AGENT_FILES.total
  | ChosenFilesRefusal

// Why the files chosen from the conversation don't go: one isn't there for this person, never said why; someone who will
// read the answer can't open one; an agent without a computer doesn't open one; or, with those attached, they are more
// than go with a message, or too much.
export type ChosenFilesRefusal = 'chosen-gone' | 'chosen-unread' | 'chosen-kind' | 'chosen-zip' | 'chosen-too-many' | 'chosen-too-much'

// Of a message's attachments, the ones that go, in order, or why none may. `documents`: those whose text the server
// reads too.
export function agentFiles<T extends { kind: string; name?: string; size: number }>(list: readonly T[], documents = false, zip = false): { ok: true; files: T[] } | { ok: false; reason: Exclude<AgentFilesRefusal, ChosenFilesRefusal> } {
  const files = list.filter((a) => isAgentFileKind(a.kind) || (documents && documentKind(a.name ?? '') !== undefined) || (zip && isZip(a.name ?? '')))
  if (!files.length) return { ok: false, reason: 'nothing' }
  if (files.length > AGENT_FILES.count) return { ok: false, reason: 'too-many' }
  if (files.some((a) => a.size > AGENT_FILES.bytes)) return { ok: false, reason: 'too-big' }
  if (files.reduce((n, a) => n + a.size, 0) > AGENT_FILES.total) return { ok: false, reason: 'too-much' }
  return { ok: true, files }
}

// Whether an agent without a computer opens it: a picture, a PDF or a document whose text the server reads.
export const opensWithout = (file: { kind: string; name: string }): boolean => isAgentFileKind(file.kind) || documentKind(file.name) !== undefined

// Files chosen from the conversation (`chosen`) with those of the message that go too, against what goes with a message
// at once: AGENT_FILES or, when every agent has a computer, what a message takes.
export function chosenRefusal(all: readonly { size: number }[], most: { count: number; total: number }): 'chosen-too-many' | 'chosen-too-much' | undefined {
  if (all.length > most.count) {
    return 'chosen-too-many'
  }
  return all.reduce((n, a) => n + a.size, 0) > most.total ? 'chosen-too-much' : undefined
}
