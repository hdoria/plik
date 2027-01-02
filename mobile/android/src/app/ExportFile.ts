import { useCallback, useLayoutEffect, useRef } from 'react'
import { randomUUID } from 'expo-crypto'
import { Directory, File, Paths } from 'expo-file-system'
import { useTabShown } from './Nav'
import type { Store } from './Store'

const root = (...inside: string[]) => new Directory(Paths.cache, 'agent-export', ...inside)
/** A photo of a conversation, on its way to another app. */
const shared = (...inside: string[]) => new Directory(Paths.cache, 'shared', ...inside)

/** How long the file stays after the chooser gives control back: the app that took it may still be reading. */
const GRACE = 60_000

/** Whether an unfinished share still belongs to its screen and server session. */
export function useShareVisit(store: Store): { here: () => boolean; leave: () => void } {
  const visit = store.sessionVisit
  const shown = useTabShown()
  const visible = useRef<(() => boolean) | null>(null)
  const left = useRef(false)
  const current = useCallback(
    () => shown && !left.current && visit === store.sessionVisit && store.phase !== 'signedOut',
    [shown, store, visit],
  )
  useLayoutEffect(() => {
    visible.current = current
    return () => { visible.current = null }
  }, [current])
  return {
    here: () => visible.current === current && current(),
    leave: () => { left.current = true },
  }
}

/**
 * Every file written to be shared, of agents or of a conversation: none stays after the person signs out, for the next one, or
 * for when the app opens again (GRACE doesn't run while the app is in the background).
 */
export function eraseExports(): void {
  for (const folder of [root(), shared()]) if (folder.exists) folder.delete()
}

/** A folder of its own for a file another app takes: one of the same name, shared before, may still be read. */
export function sharedFolder(): Directory {
  const folder = shared(randomUUID())
  folder.create({ intermediates: true, idempotent: true })
  return folder
}

/** A file of ours on disk, and what takes it out. */
export interface Written {
  readonly file: File
  erase(): void
}

/**
 * A file on disk, only for the system to share it, in a folder of its own. `erase` takes it out, and no other: one shared
 * before may still be read. One that couldn't be written whole leaves nothing.
 */
export function writeExport(name: string, content: string | Uint8Array, how?: { encoding: 'base64' }): Written {
  const out = emptyExport(name)
  try {
    // Not `write`, which gives control back with the file still empty.
    out.file.writeSync(content, how)
    return out
  } catch (e) {
    out.erase()
    throw e
  }
}

/** The same, of a file that comes in pieces, in base64: null when `bring` says that the rest of it didn't come. */
export async function writePieces(name: string, bring: (put: (piece: string) => void) => Promise<boolean>): Promise<Written | null> {
  const out = emptyExport(name)
  let whole = false
  try {
    whole = await bring((piece) => out.file.writeSync(piece, { encoding: 'base64', append: true }))
  } finally {
    if (!whole) out.erase()
  }
  return whole ? out : null
}

function emptyExport(name: string): Written {
  const folder = root(randomUUID())
  const erase = (): void => {
    if (folder.exists) folder.delete()
  }
  try {
    folder.create({ intermediates: true, idempotent: true })
    const file = new File(folder, name)
    file.create({ overwrite: true })
    return { file, erase }
  } catch (e) {
    erase()
    throw e
  }
}

/** Writes the file, has the system share it, and takes it out a while later. */
export async function shareExport(name: string, text: string, share: (file: File) => Promise<void>): Promise<void> {
  const out = writeExport(name, text)
  try {
    await share(out.file)
  } finally {
    setTimeout(out.erase, GRACE)
  }
}
