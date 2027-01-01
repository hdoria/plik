// The rule of a person's message sent again, with no database: a page names each send with an id of its own
// (clientId) and, having lost the answer, asks again with the same id. The second ask finds the receipt the first one
// left in its transaction (message-store.ts) and writes nothing. What the page sent is compared as a digest of its
// normalized content: text, thread, mode, validated attachments, whether they go to the agent and the files of the conversation that do. The same id with other content is a mistake of
// the page, refused rather than taken for the first message or written as a new one. The agents a person allowed to have
// the files (`shareFilesWith`), and those they were told have a computer (`filesOnComputer`), aren't part of it: they only
// say whether the message may be written, and how far its files go, and once it is, an app
// or a server from before that list, asking or answering the same send again, finds the same message. A send without an id is written
// each time, as before.
import { createHash } from 'node:crypto'
import { AGENT_LIMITS } from '../../shared/agents'
import type { DocumentChoice } from '../../shared/chosen-documents'
import { L } from '../../shared/lang'
import { Refusal } from './refusal'
import { OCTETS, WINDOWS_PLAIN } from './attachments'
import type { NewAttachment } from './attachments'

// The same validated fields reach storage and the receipt. Ignore generated attachment ids.
export interface SentContent {
  text: string
  threadId?: string
  mode?: string
  steerTo?: string
  attachments?: NewAttachment[]
  // Send the pictures and PDFs to the agent (src/shared/agent-files.ts).
  shareFiles?: boolean
  // And every other file, to its computer (docs/agent-computers.md) or as text the server read (reply-documents.ts).
  shareAnyFile?: boolean
  shareZip?: boolean
  // Files already in the conversation that they read too, by their ids (chosen-files.ts).
  chosenFiles?: readonly string[]
  // Versions of files of Documents, each with the one the file was at when it was chosen (chosen-documents.ts).
  chosenDocuments?: readonly DocumentChoice[]
  chosenComputer?: boolean
  markedPicture?: boolean
  sharePersonalDocs?: boolean
  // Let the agent search the web for this answer (src/core/postgres/web-search.ts).
  searchWeb?: boolean
}

export function directionTarget(params: SentContent & { shareFilesWith?: readonly string[] | undefined }, text: string): string {
  if (
    params.mode !== "steer" ||
    params.steerTo === undefined ||
    params.steerTo === "" ||
    text === "" ||
    text.length > AGENT_LIMITS.retryNote ||
    text.includes("\0") ||
    (params.attachments?.length ?? 0) !== 0 ||
    params.shareFiles === true ||
    params.shareFilesWith !== undefined ||
    params.shareAnyFile === true ||
    params.shareZip === true ||
    params.chosenFiles !== undefined ||
    params.chosenDocuments !== undefined ||
    params.sharePersonalDocs === true ||
    params.searchWeb === true
  ) {
    throw new Refusal(
      L("shared.rpcShapes.invalidRequestField", { field: "steerTo" })
    );
  }
  return params.steerTo;
}

// A receipt as stored: the message it wrote (none once that message's row is gone) and the digest of what was sent (none
// once its author edited or deleted it: a digest of a short text gives it away to whoever tries them all).
export interface Receipt {
  messageId: string | null
  contentHash: string | null
}

// An id of a page's own: 1 to 100 visible ASCII characters, no spaces. Anything else is refused, never cut or trimmed
// into another page's id.
export const CLIENT_ID = /^[\x21-\x7e]{1,100}$/
export const isClientId = (id: unknown): id is string => typeof id === 'string' && CLIENT_ID.test(id)

// What an attachment is, as every receipt has it. A text in the letters of Windows was a mere file to the servers from
// before they were read, and still is one here: a send asked again after an update finds the message it wrote before.
const whatItIs = ({ kind, mime }: NewAttachment): readonly [kind: string, mime: string] => (mime === WINDOWS_PLAIN ? ['file', OCTETS] : [kind, mime])

// Which version of which file, and not where the file was by then: asked again after another was saved, it is the same send.
const documentFields = (chosen: readonly DocumentChoice[] = []): unknown[] =>
  chosen.length > 0 ? [['chosen-documents', ...chosen.map(({ id, version }) => [id, version])]] : []

// Fixed positions keep the encoding independent of JSON key order. Hash each bounded binary
// payload directly without serializing the upload or walking arbitrary fields in a client object.
export function contentHash(p: SentContent): string {
  const text = p.text.replace(/\r\n?/g, '\n').normalize('NFC').trim()
  const files = p.attachments?.map((a) => [a.name, ...whatItIs(a), createHash('sha256').update(a.data).digest('hex')]) ?? []
  // Appended only when asked, so the digest of every send without it stays what earlier receipts hold.
  const fields = [text, p.threadId ?? '', p.mode ?? '', p.steerTo ?? '', files, ...(p.shareFiles ? ['share-files'] : []), ...(p.shareAnyFile === true ? ['share-any-file'] : []), ...(p.shareZip === true ? ['share-zip'] : []), ...(p.sharePersonalDocs ? ['share-personal-docs'] : []), ...(p.searchWeb === true ? ['search-web'] : []), ...(p.chosenFiles !== undefined && p.chosenFiles.length > 0 ? [['chosen-files', ...p.chosenFiles]] : []), ...(p.chosenComputer === undefined ? [] : [['chosen-computer', p.chosenComputer]]), ...(p.markedPicture === true ? ['marked-picture'] : []), ...documentFields(p.chosenDocuments)]
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

// How long a send is recognized when it is asked again. The page keeps the id of an unanswered send with its text, also
// once it is closed (src/renderer/src/kept-drafts.ts), so asking again may come days later. Past this the receipt goes
// (pruneReceipts, message-store.ts), and the same id would write the message again: the page doesn't ask with it any more,
// and says that nobody can tell whether the first one got here (src/renderer/src/server-clock.ts).
export { RECEIPT_RETENTION_MS } from '../../shared/receipt-time'

// What a send with an id does: write it (no receipt yet), answer with what the first one wrote, or refuse.
export type Resend = { kind: 'write' } | { kind: 'sent'; messageId: string | null } | { kind: 'conflict' }

export function resend(receipt: Receipt | undefined, hash: string): Resend {
  if (!receipt) return { kind: 'write' }
  return receipt.contentHash === null || receipt.contentHash === hash ? { kind: 'sent', messageId: receipt.messageId } : { kind: 'conflict' }
}
