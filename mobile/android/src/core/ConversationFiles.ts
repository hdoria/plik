import type { Artifact, Message } from './Models'

// The files of the conversations here, for what lists them and for the search. PostgreSQL sends each on its message, and
// an older server all of them in a list: the page reads both (src/renderer/src/store.ts withAttached). The iPhone has the
// same (ConversationFiles.swift).

const NONE: readonly Artifact[] = []

/** Each file once: the ones of the list as they come, then the ones only a message brings. One in both is as its message says. */
export function everyFile(listed: readonly Artifact[], attached: readonly Artifact[]): readonly Artifact[] {
  if (attached.length === 0) return listed
  const all = new Map(listed.map((file) => [file.id, file]))
  for (const file of attached) all.set(file.id, file)
  return [...all.values()]
}

/** Every file there is now, put together again only when the list or the files of the messages are others. */
export class FileShelf {
  private listed = NONE
  private attached = NONE
  files = NONE

  /** True when they are not the ones that were here. */
  put(listed: readonly Artifact[], attached: readonly Artifact[]): boolean {
    if (listed === this.listed && attached === this.attached) return false
    this.listed = listed
    this.attached = attached
    this.files = everyFile(listed, attached)
    return true
  }
}

/** The ones of a conversation, the last first. An older server may say only the message of one. */
export function filesIn(files: readonly Artifact[], conversationId: string, messageById: (id: string) => Message | null): Artifact[] {
  return files
    .filter((file) => (file.conversationId ?? (file.messageId === null ? null : messageById(file.messageId)?.conversationId)) === conversationId)
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
}

/** A message where only a line of it fits: its words, or what its first file goes by. Empty: it has neither. */
export const inALine = (message: Message, files: readonly Artifact[]): string =>
  message.text.replace(/[*_`#>]/g, '').replace(/\n/g, ' ').trim() || (files[0]?.called ?? '')
