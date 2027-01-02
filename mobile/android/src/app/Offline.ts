import { Directory, File, Paths } from 'expo-file-system'
import { randomUUID } from 'expo-crypto'
import type { FileLeave } from '../core/AgentFiles'
import { Snapshot, type JSON, type Message } from '../core/Models'
import { type QueueState, reopened } from '../core/Outgoing'
import { erasePlaces, type KeptPlaces } from '../core/ReadingPlaces'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { brand } from './Brand'
import { eraseExports } from './ExportFile'
import { Links } from './Links'

export type Attachment = { name: string; mime: string; data: string; size: number; thumbnail: string | null }
export type MediaDraft = { images: Attachment[]; docs: Attachment[] }
export type PendingSend = MediaDraft & {
  /** Goes up as the send's own: asked again, the server writes the message once. */
  id: string
  conversation: string
  thread: string | null
  text: string
  /** The person let the agents it calls have its files. */
  leave?: FileLeave
  created: number
  state: QueueState['state']
  /** It may be in the conversation already (QueueState). */
  doubt?: boolean
  /** The person said to send it even so (mayRepeat). */
  sure?: boolean
}
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const strings = (value: unknown) => Array.isArray(value) && value.every(id => typeof id === 'string')
const attachments = (value: unknown) => Array.isArray(value) && value.every((file: unknown) =>
  record(file) && typeof file.name === 'string' && typeof file.mime === 'string' && typeof file.data === 'string' &&
  typeof file.size === 'number' && (file.thumbnail === null || typeof file.thumbnail === 'string'))

function savedSend(value: unknown): value is PendingSend {
  if (!record(value)) return false
  const { leave, state } = value
  return typeof value.id === 'string' && typeof value.conversation === 'string' && typeof value.text === 'string' &&
    (value.thread === null || typeof value.thread === 'string') && typeof value.created === 'number' &&
    (state === 'queued' || state === 'sending' || state === 'failed') &&
    (value.doubt === undefined || typeof value.doubt === 'boolean') &&
    (value.sure === undefined || typeof value.sure === 'boolean') &&
    attachments(value.images) && attachments(value.docs) &&
    (leave === undefined || (record(leave) && typeof leave.any === 'boolean' && strings(leave.to) &&
      (leave.zip === undefined || typeof leave.zip === 'boolean') && (leave.there === undefined || strings(leave.there))))
}

/** What is here now, for the next time the app opens without a line. */
export type Kept = Pick<Snapshot, 'you' | 'people' | 'agents' | 'conversations' | 'served'> & { readonly messages: Iterable<Message> }
const directory = (id: string) => new Directory(Paths.document, 'tucano-offline', id)
// Never reopen a revoked queue after a failed deletion. The marker is
// outside the folder being erased and contains no account or message data.
const blocked = new Set<string>()
// When even a review marker cannot be written, keep it for this process.
const unwrittenReviews = new Map<string, Set<string>>()
const marker = (id: string) => new File(new Directory(Paths.document), 'offline-removal-' + id)
function removeCopy(id: string): void {
  try {
    const folder = directory(id)
    // The exists property can also be false when the phone denies a read.
    if (folder.info().exists) folder.delete()
    const file = marker(id)
    if (file.info().exists) file.delete()
    blocked.delete(id)
    unwrittenReviews.delete(id)
  } catch {
    blocked.add(id)
    try { marker(id).writeSync('1') } catch { /* Keep refusing this copy in memory too. */ }
  }
}

export function eraseOffline(id: string, active = true) {
  erasePlaces(id)
  // The look on this phone was that person's. One still signed in elsewhere brings theirs when it opens.
  if (active) Links.setAppearance('system')
  removeCopy(id)
  if (active) eraseExports()
  brand.erase(id)
  void AsyncStorage.multiRemove(['store-' + id + ':drafts', 'backup-' + id, 'app:language-' + id]).catch(() => {})
}

// One file per outgoing message. A crash after the network request is ambiguous:
// restore "sending" as failed and let the user check before retrying.
export class Offline {
  private folder: Directory
  private unreadable = true
  get unavailable(): boolean { return this.unreadable || blocked.has(this.id) }
  private media = new Map<string, MediaDraft>()
  pending: PendingSend[] = []
  constructor(private readonly id: string) {
    this.folder = directory(id)
    this.recover()
  }
  /** Retry only at opening or before a fresh snapshot filters what is still accessible. */
  recover(allowed: (chat: string) => boolean = () => true): boolean {
    if (!this.unavailable) return false
    try {
      if (blocked.has(this.id) || marker(this.id).info().exists) removeCopy(this.id)
      if (blocked.has(this.id)) return false
      const files = this.folder.info().exists ? this.folder.list() : []
      this.pending = this.readQueue(files, allowed)
      this.unreadable = false
      return true
    } catch {
      this.unreadable = true
      return false
    }
  }
  private readQueue(files: (File | Directory)[], allowed: (chat: string) => boolean): PendingSend[] {
    const pending: PendingSend[] = []
    const names = new Set(files.map(file => file.name))
    for (const file of files) {
      if (!(file instanceof File)) continue
      if (file.name.startsWith('tmp-')) {
        try { file.delete() } catch {}
        continue
      }
      const chat = this.owner(file.name)
      if (chat !== null && !allowed(chat)) file.delete()
      if (!file.name.startsWith('send-')) continue
      const review = new File(this.folder, 'review-' + file.name)
      let item: unknown
      try {
        item = JSON.parse(file.textSync())
      } catch {
        // Access might change while the conversation of this send is unknown.
        try { review.writeSync('1') } catch {
          const held = unwrittenReviews.get(this.id) ?? new Set<string>()
          held.add(review.name)
          unwrittenReviews.set(this.id, held)
        }
        continue
      }
      if (!savedSend(item) || file.name !== 'send-' + item.id + '.json') continue
      if (!allowed(item.conversation)) {
        file.delete()
        this.clearReview(review)
        continue
      }
      Object.assign(item, reopened(item.state))
      if (names.has(review.name) || unwrittenReviews.get(this.id)?.has(review.name)) item.state = 'failed'
      pending.push(item)
    }
    return pending.sort((a, b) => a.created - b.created)
  }
  private clearReview(review: File) {
    unwrittenReviews.get(this.id)?.delete(review.name)
    try { if (review.exists) review.delete() } catch { /* No send remains to retry. */ }
  }
  private file(name: string) {
    if (this.unavailable) throw new Error('Offline copy unavailable')
    return new File(this.folder, name + '.json')
  }
  private write(name: string, value: unknown) {
    if (this.unavailable) throw new Error('Offline copy unavailable')
    if (!this.folder.exists) this.folder.create({ intermediates: true, idempotent: true })
    const temp = this.file('tmp-' + randomUUID())
    try {
      temp.writeSync(JSON.stringify(value))
      temp.moveSync(this.file(name), { overwrite: true })
    } finally {
      if (temp.exists && temp.name.startsWith('tmp-')) temp.delete()
    }
  }
  private remove(name: string) {
    if (this.unavailable) return
    const file = this.file(name)
    if (file.exists) file.delete()
  }
  private key(chat: string, thread: string | null) {
    return 'media-' + encodeURIComponent(JSON.stringify([chat, thread])).replaceAll('_', '%5F').replaceAll('%', '_')
  }
  /** Whose draft a key, or the file of one, is. */
  private owner(name: string): string | null {
    if (!name.startsWith('media-')) return null
    try {
      const key: unknown = JSON.parse(decodeURIComponent(name.slice('media-'.length).replace(/\.json$/, '').replaceAll('_', '%')))
      return Array.isArray(key) && typeof key[0] === 'string' ? key[0] : null
    } catch {
      return null
    }
  }
  private files(): File[] {
    return !this.unavailable && this.folder.exists ? this.folder.list().filter((f) => f instanceof File) : []
  }
  draft(chat: string, thread: string | null): MediaDraft {
    const key = this.key(chat, thread)
    const existing = this.media.get(key)
    if (existing) return existing
    try {
      const file = this.file(key)
      if (file.exists) {
        const saved: MediaDraft = JSON.parse(file.textSync())
        for (const img of saved.images) img.thumbnail = 'data:' + img.mime + ';base64,' + img.data
        this.media.set(key, saved)
        return saved
      }
    } catch {
      /* A missing local draft is not a send. */
    }
    return { images: [], docs: [] }
  }
  saveDraft(chat: string, thread: string | null, media: MediaDraft) {
    const key = this.key(chat, thread)
    this.media.set(key, media)
    if (!media.docs.length && !media.images.length) this.remove(key)
    else this.write(key, media)
  }
  enqueue(conversation: string, thread: string | null, text: string, media: MediaDraft, leave: FileLeave | null = null) {
    const item: PendingSend = { id: randomUUID(), conversation, thread, text, ...media, ...(leave !== null && { leave }), created: Date.now(), state: 'queued' }
    this.write('send-' + item.id, item)
    this.pending.push(item)
  }
  requiresReview(item: PendingSend): boolean {
    try {
      const review = this.file('review-send-' + item.id)
      return review.info().exists || unwrittenReviews.get(this.id)?.has(review.name) === true
    } catch {
      return true
    }
  }
  setState(item: PendingSend, now: QueueState) {
    const retry = item.state === 'failed' && now.state === 'queued'
    const review = retry ? this.file('review-send-' + item.id) : null
    const marked = review?.info().exists
    this.write('send-' + item.id, { ...item, ...now })
    // A failed write must leave the old send held. A failed deletion must
    // leave the retry on screen for the person to try again.
    if (review) {
      if (marked) review.delete()
      unwrittenReviews.get(this.id)?.delete(review.name)
    }
    Object.assign(item, now)
  }
  discard(item: PendingSend) {
    this.remove('send-' + item.id)
    this.clearReview(new File(this.folder, 'review-send-' + item.id + '.json'))
    this.pending = this.pending.filter((p) => p.id !== item.id)
  }
  /** The conversations with something kept here: files of a draft, or what waits to go. */
  conversations(): Set<string> {
    const owners = [...this.media.keys(), ...this.files().map((f) => f.name)].map((name) => this.owner(name))
    return new Set([...owners.filter((id) => id !== null), ...this.pending.map((p) => p.conversation)])
  }
  /** This person lost a conversation: nothing kept for it stays. One being sent ends where it is (Store.flushQueue). */
  leave(chat: string) {
    for (const key of [...this.media.keys()]) if (this.owner(key) === chat) this.media.delete(key)
    for (const file of this.files()) if (this.owner(file.name) === chat) file.delete()
    for (const item of this.pending) if (item.conversation === chat && item.state !== 'sending') this.discard(item)
  }
  reset() {
    this.pending = []
    this.media.clear()
  }
  chatPins(): Set<string> {
    try {
      const ids: unknown = JSON.parse(this.file('chat-pins').textSync())
      if (Array.isArray(ids) && ids.every(id => typeof id === 'string')) return new Set(ids)
    } catch { /* No pins yet, or an unreadable file. */ }
    return new Set()
  }
  saveChatPins(ids: Set<string>) {
    this.write('chat-pins', [...ids])
  }
  favorites(): [string, string][] {
    try {
      const rows: unknown = JSON.parse(this.file('favorites').textSync())
      if (Array.isArray(rows)) return rows.filter(row => Array.isArray(row) && row.length === 2 && row.every(v => typeof v === 'string'))
    } catch { /* No favorites yet. */ }
    return []
  }
  saveFavorites(rows: [string, string][]) { this.write('favorites', rows) }
  muted(): string[] {
    try {
      return JSON.parse(this.file('muted').textSync())
    } catch {
      return []
    }
  }
  saveMuted(ids: string[]) {
    this.write('muted', ids)
  }
  /** Where the person stopped reading, as it was written: ReadingPlaces reads it. */
  places(): unknown {
    try {
      return JSON.parse(this.file('places').textSync())
    } catch {
      return null
    }
  }
  /** When they can't be written, the ones from before go: what the person lost since would still be in them. */
  savePlaces(kept: KeptPlaces | null) {
    try {
      if (kept !== null) return this.write('places', kept)
    } catch { /* The conversation opens at its end. */ }
    try { this.remove('places') } catch { /* Nothing more to do with this disk. */ }
  }
  get hasCopy(): boolean { return !this.unavailable && this.file('recent').exists }
  recent(): Snapshot | null {
    try {
      const file = this.file('recent')
      return file.exists ? Snapshot.decode(JSON.parse(file.textSync())) : null
    } catch {
      return null
    }
  }
  /** When it can't be written, the one from before goes: what left since would still be in it. */
  cache(s: Kept) {
    if (this.unavailable) return
    try {
      this.keep(s)
    } catch {
      this.remove('recent')
    }
  }
  private keep(s: Kept) {
    // Only enough to read recent conversations. No account settings, credentials or tool arguments.
    const messages = Array.from(s.messages)
      .sort((a, b) => b.at - a.at)
      .slice(0, 300)
      .map(({ id, at, conversationId, text, author, threadId, threadArchivedAt, failed, asked, noNews, filesRemoved, ranWith, deleted, attachments }: Message) => ({
        id, at, conversationId, text, author, threadId, threadArchivedAt, failed, asked, noNews, filesRemoved,
        // What each file is, never what is in it: a message that is only a photo still says so.
        ...(attachments.length > 0 && { attachments: attachments.map((file) => ({ ...file })) }),
        ...(ranWith && { ranWith: { models: [...ranWith.models], unknown: ranWith.unknown } }),
        deletedAt: deleted ? at : null, // when doesn't matter: that it was
      }))
    const data: JSON = {
      you: s.you,
      people: s.people.map(({ id, name, role }) => ({ id, name, role })),
      agents: s.agents.map(({ id, name, handle, color, kind, archived, deleted }) => ({ id, name, handle, color, kind, archived, deleted })),
      conversations: s.conversations.map(({ id, name, kind, members }) => ({ id, name, kind, members })),
      messages,
      // What it answers: offline, the app offers what it did.
      ...(s.served.methods && { postgres: { methods: [...s.served.methods] } }),
    }
    this.write('recent', data)
  }
}
