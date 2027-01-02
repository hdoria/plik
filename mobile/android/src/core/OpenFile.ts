import { L } from './L'
import { utf8Bytes } from './Models'
import { Navigation } from './Navigation'
import { parseURI } from './URI'

/** A file of a conversation that is open on a page of its own (ServerPage), to be saved or sent on. */
export interface OpenFile {
  /** As it was sent: what the app that takes it shows. */
  readonly name: string
  /** On its server, with what has it answered as it was sent (src/server/postgres-attachments.ts). */
  readonly path: string
}

const ADDRESS = /^\/(artifact\/[\w-]+\/([^/]+))$/

/** The most a phone's folder takes in a name, in bytes. */
const LONGEST = 255

/**
 * The file at `page`, when that is one: only at the server's own /artifact/<id>/<name>. A preview, a document, the
 * server's other pages and any other site are none, and get no button.
 */
export function openFile(page: string, server: string): OpenFile | null {
  if (!Navigation.sameOrigin(page, server)) return null
  const at = ADDRESS.exec(parseURI(page)?.rawPath ?? '')
  if (at === null) return null
  const name = fileName(at[2])
  return name === null ? null : { name, path: `${at[1]}?download=1` }
}

/** Its name in the address, read back. */
function fileName(written: string): string | null {
  try {
    return folderName(decodeURIComponent(written))
  } catch {
    return null
  }
}

/** A name as a folder takes it, and never one of another folder: null when there is none. One too long keeps its end, with the extension. */
export function folderName(given: string): string | null {
  const name = given.replace(/\//g, '_')
  if (name === '' || name === '.' || name === '..') return null
  const letters = [...name]
  let size = letters.reduce((sum, letter) => sum + sizeOf(letter), 0)
  while (size > LONGEST) size -= sizeOf(letters.shift()!)
  return letters.join('')
}

const sizeOf = (letter: string): number => utf8Bytes(letter.codePointAt(0)!).length

/** Why the file didn't come. */
export type NoFile = 'offline' | 'signedOut' | 'unavailable' | 'tooBig' | 'failed'

export class NotSaved extends Error {
  constructor(readonly kind: NoFile) {
    super(kind)
    this.name = 'NotSaved'
  }

  /** The server's answer to who asked for the file: null when it is the file. */
  static of(status: number): NotSaved | null {
    if (status === 200) return null
    if (status === 401) return new NotSaved('signedOut')
    // The same for one that is gone and one this person may no longer read: the server doesn't tell them apart.
    return new NotSaved(status === 403 || status === 404 || status === 410 ? 'unavailable' : 'failed')
  }

  get why(): string {
    switch (this.kind) {
      case 'offline':
        return L.t('Sem conexão com o seu servidor.')
      case 'signedOut':
        return L.t('Entre de novo para baixar este arquivo.')
      case 'unavailable':
        return L.t('Este arquivo não está mais disponível para você.')
      case 'tooBig':
        return L.t('Este arquivo é grande demais para baixar pelo app. Baixe pelo navegador.')
      case 'failed':
        return L.t('Não consegui baixar o arquivo. Tente de novo.')
    }
  }
}
