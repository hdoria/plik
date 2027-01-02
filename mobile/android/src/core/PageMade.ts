import { delay } from './L'
import { Navigation } from './Navigation'
import { folderName, NotSaved } from './OpenFile'

/**
 * A file the server's page made by itself (the agents taken out, a wiki source's original), at an address that opens
 * nothing outside of that page (blob:). The app, which is who downloads on Android, asks that page for it, one piece at a
 * time, and only when the page asked for a download: the page gets nothing of the app's to call (screens/WebView).
 *
 * What answers is the page's own `tucanoFile` (src/renderer/src/save-file.ts). It is not taken at its word.
 */

/** The biggest one that comes this way, in bytes: the wiki takes files of up to 20 MB, and the page has all of it in memory. */
export const MOST = 25 * 1024 * 1024

/** How much comes at a time, in bytes: a multiple of three, so the base64 of each piece ends with it. */
export const PIECE = 3 * 256 * 1024

/** How long the page has for each answer. */
const QUIET = 30_000

/** Asks the page there is now what an expression is worth, as JSON. Null: none is there. */
export type Ask = (expression: string) => Promise<string | null>

export interface PageFile {
  /** As a folder takes it. */
  readonly name: string
  /** The same of two that are one file: a double tap makes it twice, at two addresses. */
  readonly same: string
  /** Hands over each piece, in base64, in its order. False when the rest didn't come. */
  bring(put: (piece: string) => void): Promise<boolean>
}

interface Piece {
  readonly name: string
  readonly size: number
  readonly data: string
}

/** The file at `address`, when it is the page of `server` that made it and it still has it, or why it doesn't come. */
export async function pageFile(address: string, server: string, ask: Ask): Promise<PageFile | NotSaved> {
  // The browser writes in the address who made it: an agent's page, a site or a frame of theirs is no one to take a file from.
  const made = address.slice('blob:'.length)
  if (!Navigation.sameOrigin(made, server)) return new NotSaved('failed')
  const origin = made.split('/', 3).join('/')
  // Another page may have taken its place, also between two pieces: the question is only worth something in that one.
  const piece = async (from: number): Promise<Piece | null> =>
    read(await answer(ask, `location.origin === ${literal(origin)} ? tucanoFile(${literal(address)}, ${from}, ${PIECE}) : null`))

  const first = await piece(0)
  if (first === null) return new NotSaved('failed')
  const { name, size } = first
  if (size > MOST) return new NotSaved('tooBig')
  if (!fits(first, size)) return new NotSaved('failed')
  return {
    name: folderName(name) ?? 'file',
    same: JSON.stringify([name, size, first.data]),
    async bring(put) {
      put(first.data)
      for (let from = PIECE; from < size; from += PIECE) {
        // oxlint-disable-next-line no-await-in-loop -- one at a time is what keeps it out of the phone's memory
        const next = await piece(from)
        if (next?.size !== size || !fits(next, size - from)) return false
        put(next.data)
      }
      return true
    },
  }
}

/** What the page says, or null when it says nothing in time. */
async function answer(ask: Ask, expression: string): Promise<string | null> {
  const answered = new AbortController()
  try {
    return await Promise.race([ask(expression), delay(QUIET, answered.signal).then(() => null)])
  } finally {
    answered.abort()
  }
}

function read(said: string | null): Piece | null {
  let it: unknown
  try {
    it = JSON.parse(said ?? 'null')
  } catch {
    return null
  }
  const { name, size, data } = (it ?? {}) as Record<string, unknown>
  if (typeof name !== 'string' || typeof data !== 'string') return null
  return typeof size === 'number' && Number.isSafeInteger(size) && size >= 0 ? { name, size, data } : null
}

/** Whether a piece is as long as it should be, with `left` still to come: what is written is then never more than `size`. */
function fits({ data }: Piece, left: number): boolean {
  const bytes = Math.min(left, PIECE)
  const end = /^[A-Za-z0-9+/]*(={0,2})$/.exec(data)?.[1]
  return end !== undefined && data.length === Math.ceil(bytes / 3) * 4 && end.length === (3 - (bytes % 3)) % 3
}

/** A string as a JavaScript literal. */
const literal = (s: string): string => JSON.stringify(s).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
