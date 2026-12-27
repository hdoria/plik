// Approval in the team's folders on PostgreSQL (docs/postgres-documents.md, "Approval"): where a file stands after a
// save, a move or a decision, read from the world of whoever acts (document-access.ts) inside the store's write. The
// SQLite core keeps the same states (src/core/docs-core.ts statusOnSave and statusOnMove, src/core/docs-status.ts); the
// difference is who decides. There, what waits comes from agents and the scan, and anyone who may change the folder
// decides. Here only people save, so a folder that asks for approval is decided by the owner and the admins, the people
// who switch it on, and what an editor saves there waits for one of them.
import { and, inArray } from 'drizzle-orm'
import { approvalNeeded, personMay } from '../../shared/doc-access'
import type { Who } from '../../shared/doc-access'
import type { DocFolder, DocStatus } from '../../shared/docs'
import { cut } from '../clip'
import { isAdmin, subtree, type World } from './document-access'
import { documents } from './documents-schema'
import type { Tx } from './drizzle'

// A file's approval as its row keeps it. `statusBy` is a person's id.
export interface StatusFields {
  status: DocStatus | null
  officialVersion: number | null
  statusBy: string | null
  statusAt: number | null
  statusNote: string
}

export const NO_STATUS: StatusFields = { status: null, officialVersion: null, statusBy: null, statusAt: null, statusNote: '' }

// At most this much of what to change is kept; the page lets 1,000 characters through and the history 300.
export const NOTE_MAX = 2000
export const EVENT_NOTE_MAX = 300

const keep = (d: StatusFields): StatusFields => ({ status: d.status, officialVersion: d.officialVersion, statusBy: d.statusBy, statusAt: d.statusAt, statusNote: d.statusNote })

// Whether what is saved in this folder waits for approval: a team folder that asks, or one under it that does.
export const asksApproval = (w: World, folderId: string): boolean => approvalNeeded(w.folders, folderId)

// Whether this person decides what waits in this folder: an owner or an admin, in a team folder they see.
const decidedBy = (w: World, folderId: string, person: Who): boolean => isAdmin(person) && w.rows.get(folderId)?.team === true && personMay(person, w.folders, folderId, 'view')
export const decides = (w: World, folderId: string): boolean => decidedBy(w, folderId, w.actor)

// A file that began to wait for a yes, and whose: of the people with access now, the ones who decide in its folder but
// for whoever sent it. Which version and where, so that what was told of it ends once either is another.
export interface Waiting {
  id: string
  folderId: string
  version: number
  to: string[]
}

// What `me` left waiting with a write, or nothing: a file of no folder that asks, one already decided or in the trash,
// or one that was already waiting there as it is (a new name changes nothing for whoever decides).
type Standing = Pick<StatusFields, 'status' | 'statusBy'> & { id: string; folderId: string; version: number; trashedAt: number | null }
export function beganToWait(w: World, me: string, now: Standing | undefined, before?: Standing): Waiting | undefined {
  const waits = (d: Standing): boolean => d.status === 'review' && d.trashedAt === null
  if (now === undefined || !waits(now) || !asksApproval(w, now.folderId)) {
    return undefined
  }
  if (before !== undefined && waits(before) && before.version === now.version && before.folderId === now.folderId) {
    return undefined
  }
  const to = [...w.people.values()].filter((p) => w.active.has(p.id) && p.id !== me && p.id !== now.statusBy && decidedBy(w, now.folderId, p)).map((p) => p.id)
  return { id: now.id, folderId: now.folderId, version: now.version, to }
}

// After a save of `version` in `folderId` (a new file, a new version or a restored one). Where approval is asked, the
// decider's own save is official and anyone else's waits, keeping the version approved before; a file that had no
// status there (saved before the folder asked) counts its previous version as approved. Elsewhere, no status.
export function statusOnSave(w: World, folderId: string, me: string, version: number, now: number, prev?: StatusFields & { version: number }): StatusFields {
  if (!asksApproval(w, folderId)) return NO_STATUS
  if (decides(w, folderId)) return { status: 'official', officialVersion: version, statusBy: me, statusAt: now, statusNote: '' }
  const official = prev ? (prev.officialVersion ?? (prev.status === null ? prev.version : null)) : null
  return { status: 'review', officialVersion: official, statusBy: me, statusAt: now, statusNote: '' }
}

// After a move from where it is to `folderId`. Into a folder that asks: a file that already has a status keeps it, one
// without waits (or is official when the decider moves it). Out of one: nothing waits or counts any more, and a draft
// stays a draft.
export function statusOnMove(w: World, d: StatusFields & { version: number; folderId: string }, folderId: string, me: string, now: number): StatusFields {
  if (folderId === d.folderId) return keep(d)
  if (asksApproval(w, folderId)) {
    if (d.status) return keep(d)
    const ok = decides(w, folderId)
    return { status: ok ? 'official' : 'review', officialVersion: ok ? d.version : d.officialVersion, statusBy: me, statusAt: now, statusNote: '' }
  }
  return d.status === 'review' || d.status === 'official' ? NO_STATUS : keep(d)
}

// After a folder stopped asking, or moved: under it, what waited or was approved in a folder that no longer asks is a
// normal file again (a draft stays a draft). `folders`: the world's folders as they are after the change.
export async function settleUnder(db: Tx, folders: DocFolder[], folderId: string): Promise<void> {
  const loose = [...subtree(folders, folderId)].filter((id) => !approvalNeeded(folders, id))
  if (!loose.length) return
  await db
    .update(documents)
    .set(NO_STATUS)
    .where(and(inArray(documents.folderId, loose), inArray(documents.status, ['review', 'official'])))
}

// Of the folders the actor sees, the ones where they decide what waits.
export const waitingWhere = (w: World, seen: Set<string>): string[] => [...seen].filter((id) => asksApproval(w, id) && decides(w, id))

// What a request for changes keeps: its words cleaned, or nothing (refused by the caller).
export const changeNote = (note: unknown): string => (typeof note === 'string' ? cut(note.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim(), NOTE_MAX).text : '')
