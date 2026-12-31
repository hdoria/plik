// The rules of what a person attaches to a message on PostgreSQL, with no database: which uploads a message takes,
// what each one is, the name it is kept and saved under, and how the server hands it back. PostgresChat writes what
// these rules accept (chat.ts, attachment-store.ts); the server's /artifact route serves it (src/server/
// postgres-attachments.ts).
//
// A message takes at most MESSAGE_ATTACHMENTS.count uploads, each at most MESSAGE_ATTACHMENTS.bytes and all of them
// at most MESSAGE_ATTACHMENTS.total, counted on the base64 text before anything is decoded. What a file is comes
// from its bytes, never from the name or type a page gave: a PNG, JPEG, GIF or WebP picture is an image, a file that
// starts as a PDF is a PDF, a text file (.txt, .md, .log, .json, .csv, .tsv, .yml, .yaml) of UTF-8 without NUL, or in
// the letters of Windows (src/core/windows-text.ts), is text, and anything else is a file that only downloads. Nothing
// is ever served as HTML, SVG or script.
import { randomUUID } from 'node:crypto'
import { L } from '../../shared/lang'
import { base64Length, decodedLength, MESSAGE_ATTACHMENTS } from '../../shared/message-attachments'
import type { Artifact } from '../../shared/types'
import { isWindowsText, WINDOWS_LETTERS } from '../windows-text'
import { Refusal } from './refusal'

export type AttachmentKind = 'image' | 'pdf' | 'text' | 'csv' | 'file'

// After decoding a single picture upload, only its explicit mark can link
// a renamed answer to the selected original. Never keep a client-supplied id.
export function marksChosen(attachments: readonly NewAttachment[], request: { images?: readonly unknown[] | null; chosenFiles?: readonly string[] | null; shareFiles?: boolean | null }): boolean {
  if (request.shareFiles !== true || request.chosenFiles?.length !== 1 || attachments.length !== 1 || attachments[0]?.kind !== 'image') {
    return false
  }
  const image = request.images?.[0]
  return typeof image === 'object' && image !== null && 'marks' in image && typeof image.marks === 'string' && image.marks === request.chosenFiles[0]
}

// An upload a message keeps, decoded and named.
export interface NewAttachment {
  id: string
  kind: AttachmentKind
  name: string
  mime: string
  data: Buffer
}

// An attachment as a reader's page knows it: never its bytes.
export interface AttachmentInfo {
  id: string
  messageId: string
  conversationId: string
  kind: AttachmentKind
  name: string
  size: number
  createdAt: number
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
const TEXT_PLAIN = 'text/plain; charset=utf-8'
// Kept with the file, so that who only asks what it is (HEAD) hears the same without its bytes.
export const WINDOWS_PLAIN = `text/plain; charset=${WINDOWS_LETTERS}`
export const OCTETS = 'application/octet-stream'
const TEXTS = new Set(['txt', 'md', 'log', 'json', 'csv', 'tsv', 'yml', 'yaml'])
const IMAGES: { mime: string; ext: string; head: number[]; at?: number }[] = [
  { mime: 'image/png', ext: 'png', head: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mime: 'image/jpeg', ext: 'jpg', head: [0xff, 0xd8, 0xff] },
  { mime: 'image/gif', ext: 'gif', head: [0x47, 0x49, 0x46, 0x38] },
  { mime: 'image/webp', ext: 'webp', head: [0x57, 0x45, 0x42, 0x50], at: 8 }
]

function isText(bytes: Buffer): boolean {
  if (bytes.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

// The type a text is kept with. None for what isn't one.
function textType(data: Buffer): string | undefined {
  if (isText(data)) {
    return TEXT_PLAIN
  }
  return isWindowsText(data) ? WINDOWS_PLAIN : undefined
}

// What a file is, from its bytes, and the name it is kept under.
export function kept(given: string, data: Buffer): NewAttachment {
  const id = randomUUID()
  const picture = IMAGES.find((i) => i.head.every((b, k) => data[(i.at ?? 0) + k] === b) && (i.ext !== 'webp' || data.subarray(0, 4).toString('latin1') === 'RIFF'))
  if (picture) return { id, kind: 'image', name: pictureName(given, picture.ext), mime: picture.mime, data }
  const name = fileName(given)
  if (data.subarray(0, 5).toString('latin1') === '%PDF-') return { id, kind: 'pdf', name, mime: 'application/pdf', data }
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? ''
  const mime = TEXTS.has(ext) ? textType(data) : undefined
  return mime === undefined ? { id, kind: 'file', name, mime: OCTETS, data } : { id, kind: ext === 'csv' ? 'csv' : 'text', name, mime, data }
}

// The uploads of one message, as sendMessage's `images` and `files` bring them (ImageUpload, FileUpload), in that
// order. Refuses the whole message, with words the page shows, when any of them is over a limit, isn't base64, is
// empty, or is in `images` without being a picture.
export function readAttachments(images: readonly unknown[] = [], files: readonly unknown[] = []): NewAttachment[] {
  if (images.length + files.length > MESSAGE_ATTACHMENTS.count) throw new Refusal(L('core.postgresAttachments.tooMany', { max: MESSAGE_ATTACHMENTS.count }))
  const all = [...images.map((u) => ({ u, image: true })), ...files.map((u) => ({ u, image: false }))]
  // Sizes first, on the text alone: nothing is decoded for a message that can't go.
  let total = 0
  const uploads = all.map(({ u, image }) => {
    const o = (u && typeof u === 'object' ? u : {}) as { name?: unknown; data?: unknown }
    const name = typeof o.name === 'string' ? o.name.slice(0, 1_000) : ''
    const data = typeof o.data === 'string' ? o.data : ''
    if (data.length > base64Length(MESSAGE_ATTACHMENTS.bytes)) throw new Refusal(L('core.postgresAttachments.tooBig', { name: shownName(name), mb: mb(MESSAGE_ATTACHMENTS.bytes) }))
    total += decodedLength(data)
    if (total > MESSAGE_ATTACHMENTS.total) throw new Refusal(L('core.postgresAttachments.tooMuch', { mb: mb(MESSAGE_ATTACHMENTS.total) }))
    return { name, data, image }
  })
  return uploads.map(({ name, data, image }) => {
    const unreadable = (): Refusal => new Refusal(L('core.postgresAttachments.unreadable', { name: shownName(name) }))
    if (!data || data.length % 4 !== 0 || !BASE64.test(data)) throw unreadable()
    const bytes = Buffer.from(data, 'base64')
    if (bytes.length === 0 || bytes.length > MESSAGE_ATTACHMENTS.bytes) throw unreadable()
    const file = kept(name, bytes)
    if (image && file.kind !== 'image') throw unreadable()
    return file
  })
}

// How the server hands an attachment back: shown in the page (a picture, a PDF, text, always as plain text), or
// only saved. A file that is none of those is only ever saved. The bytes go as they came, so a text's type says which
// letters they are, one of the two known here whatever is kept with it.
export function servedAs(a: { kind: AttachmentKind; mime: string }, download: boolean): { type: string; inline: boolean } {
  if (download || a.kind === 'file') return { type: OCTETS, inline: false }
  if (a.kind === 'text' || a.kind === 'csv') return { type: a.mime === WINDOWS_PLAIN ? WINDOWS_PLAIN : TEXT_PLAIN, inline: true }
  return { type: a.mime, inline: true }
}

// What a text or a CSV says, in the letters it was kept as. Null for anything else.
export function attachedText(a: { kind: AttachmentKind; mime: string; data: Buffer }): string | null {
  if (a.kind !== 'text' && a.kind !== 'csv') {
    return null
  }
  return a.mime === WINDOWS_PLAIN ? new TextDecoder(WINDOWS_LETTERS).decode(a.data) : a.data.toString('utf-8')
}

// An attachment as the page's artifacts know a person's (Runner.keepImage, keepFile in src/core/runs.ts): no agent
// made it, it came with the message.
export function toArtifact(a: AttachmentInfo): Artifact {
  return { id: a.id, agentId: '', conversationId: a.conversationId, messageId: a.messageId, kind: a.kind, name: a.name, title: a.name, source: 'anexo', size: a.size, createdAt: a.createdAt }
}

// Half of a letter, left by a cut in the middle of it: no address can be made with one.
const HALF = /\p{Surrogate}/u

// A file's name as it is kept and saved: no path, nothing but letters, digits and . _ ( ) - and spaces, no leading
// dot, at most 120 characters (its end, with the extension).
function fileName(name: string): string {
  return (
    name
      .replace(/[/\\]/g, '_')
      .replace(/[^\p{L}\p{N}._ ()-]+/gu, '')
      .replace(/^\.+/, '')
      .trim()
      .slice(-120)
      .replace(HALF, '')
      .trim() || L('core.runs.file')
  )
}

// A picture's name: its own, without its extension, then the extension of what it is.
function pictureName(name: string, ext: string): string {
  const base = name.replace(/\.[a-z0-9]+$/i, '').replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60).replace(HALF, '').trim() || 'imagem'
  return `${base}.${ext}`
}

// What a kept picture is, from the extension its name was given for its bytes.
export const mimeOfPicture = (name: string): string => IMAGES.find((i) => name.endsWith(`.${i.ext}`))?.mime ?? ''

// The name a refusal says: what the person picked, cut short and without what could make it look like something else.
const shownName = (name: string): string => fileName(name).slice(0, 60).replace(HALF, '')

const mb = (bytes: number): number => Math.round(bytes / 1024 / 1024)
