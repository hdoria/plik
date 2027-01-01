// What a message can carry besides its text: images and files, picked, pasted or dropped. The
// conversation's composer and the Team page's ask box share it, so both take the same things.
import { L } from '../../../shared/lang'
import { withMessage } from '../../../shared/attach'
import { decodedLength, MESSAGE_ATTACHMENTS } from '../../../shared/message-attachments'
import type { ChosenLeave } from '../conversation-files'
import type { FilesLeave } from '../files-choice'
import { choiceNames, choicesOf, NO_CHOICES, stillLost } from '../message-choices'
import type { MessageChoice } from '../message-choices'
import { onPostgres } from '../served'
import { askingNow, isStillKnown } from '../server-clock'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type SetStateAction, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IMAGE_MIMES, MAX_FILE_BYTES, MAX_FILES_PER_MESSAGE, MAX_IMAGES_PER_MESSAGE, type FileUpload, type ImageUpload } from '../../../shared/types'
import { Icon } from './ui'

// Images go to the models as they are when small; big ones are scaled down
// (longest side MAX_SIDE) and re-encoded, so any screenshot or photo fits.
export const MAX_SIDE = 2000
export const MAX_RAW = 3_700_000 // base64 under the models' 5 MB

// An image (with what shows it) or, in the app, any other file: `url` empty, its text goes to the agents.
export type Attached = ImageUpload & { url: string; size?: number }
export const isFile = (a: Attached): boolean => !a.url

export const dataUrlOf = (blob: Blob): Promise<string> =>
  new Promise((ok, fail) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result))
    r.onerror = () => fail(r.error)
    r.readAsDataURL(blob)
  })

export async function prepareFile(file: File): Promise<Attached | string> {
  if (file.size === 0) return L('ui.attachments.nameIsEmpty', { name: file.name })
  if (file.size > MAX_FILE_BYTES) return L('ui.attachments.nameIsOverMaxfilebytesMb', { name: file.name, maxFileBytes: MAX_FILE_BYTES / 1024 / 1024 })
  try {
    const url = await dataUrlOf(file)
    return { name: file.name || L('ui.attachments.file'), mime: file.type || 'application/octet-stream', data: url.slice(url.indexOf(',') + 1), url: '', size: file.size }
  } catch {
    return L('ui.attachments.nameCouldntBeOpened', { name: file.name })
  }
}

export async function prepareImage(file: File): Promise<Attached | string> {
  if (!file.type.startsWith('image/')) return L('ui.attachments.nameIsntAnImage', { name: file.name })
  try {
    const src = await dataUrlOf(file) // the page's CSP takes data: images, not blob:
    const img = new Image()
    img.src = src
    await img.decode()
    const side = Math.max(img.naturalWidth, img.naturalHeight)
    let blob: Blob = file
    if (!IMAGE_MIMES.includes(file.type) || side > MAX_SIDE || file.size > MAX_RAW) {
      const k = Math.min(1, MAX_SIDE / side)
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(img.naturalWidth * k)
      canvas.height = Math.round(img.naturalHeight * k)
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
      const encode = (type: string, q?: number): Promise<Blob | null> => new Promise((ok) => canvas.toBlob(ok, type, q))
      blob = (file.type === 'image/png' && (await encode('image/png'))) || file
      if (blob === file || blob.size > MAX_RAW) blob = (await encode('image/jpeg', 0.88)) ?? file
    }
    if (blob.size > MAX_RAW) return L('ui.attachments.nameIsTooBig', { name: file.name })
    const url = blob === file ? src : await dataUrlOf(blob)
    return { name: file.name || L('ui.attachments.image'), mime: blob.type, data: url.slice(url.indexOf(',') + 1), url, size: blob.size }
  } catch {
    return L('ui.attachments.nameCouldntBeOpenedTrySaving', { name: file.name })
  }
}

export { touchScreen } from '../touch-screen'

// What a paste attaches. Copying text from a spreadsheet, a page or a document often brings a
// picture of it too: that pastes as the text, not as an image the person never meant to send.
// A file copied in Finder or Explorer comes with its name as the text, and still attaches.
export function pastedFiles(files: File[], text: string, server: boolean): File[] {
  const usable = files.filter((f) => server || f.type.startsWith('image/'))
  const typed = text.trim()
  if (!usable.length || !typed) return usable
  const names = new Set(files.map((f) => f.name))
  return typed.split(/\r?\n/).every((line) => names.has(line.trim().split('/').pop() ?? '')) ? usable : []
}

// What goes to sendMessage: pictures as they are, files by name and content.
export function uploadsOf(items: Attached[]): { images: ImageUpload[]; files: FileUpload[] } {
  return {
    images: items.filter((a) => !isFile(a)).map(({ name, mime, data }) => ({ name, mime, data })),
    files: items.filter(isFile).map(({ name, data }) => ({ name, data }))
  }
}

const itemBytes = (item: Attached): number => item.size ?? decodedLength(item.data)
const totalBytes = (items: Attached[]): number => items.reduce((sum, item) => sum + itemBytes(item), 0)

// Picker, paste, drop and "send to prompt" all reserve space in the same draft.
function appendAttachment(items: Attached[], item: Attached, limits?: typeof MESSAGE_ATTACHMENTS): string | undefined {
  if (limits) {
    if (items.length >= limits.count) return L('ui.attachments.upToMaxfilespermessageFiles', { maxFilesPerMessage: limits.count })
    const size = itemBytes(item)
    if (size > limits.bytes || totalBytes(items) + size > limits.total) return L('ui.attachments.nameIsTooBig', { name: item.name })
  } else {
    const count = items.filter((a) => isFile(a) === isFile(item)).length
    if (isFile(item) && count >= MAX_FILES_PER_MESSAGE) return L('ui.attachments.upToMaxfilespermessageFiles', { maxFilesPerMessage: MAX_FILES_PER_MESSAGE })
    if (!isFile(item) && count >= MAX_IMAGES_PER_MESSAGE) return L('ui.attachments.upToMaximagespermessageImages', { maxImagesPerMessage: MAX_IMAGES_PER_MESSAGE })
  }
  items.push(item)
}

// A draft owns outstanding reads, uploads and the send acknowledgement. Keeping these together
// lets a completion update its original conversation even after the field has been unmounted.
// `refusal`: why the server refused the choice of who gets these files, until the person chooses again or changes them.
// `lost`: how many attachments the page's last reload took from it, until the person attaches something, sends it,
// erases what was written or closes the notice. `lostChoices`: which choices for this message alone it took, the same way,
// until each one is ticked again. Attaching something makes none of them.
// `unsure`: the words of a send that got no answer, too long ago for the server to still know it. Whether it got there
// is anyone's guess, so while the field has those words nothing goes, until the person closes the notice that says so.
type DraftState = { text: string; items: Attached[]; pending: number; note: string; refusal: string; lost: number; lostChoices: readonly MessageChoice[]; unsure?: string | undefined; sending: boolean }
const NOTHING_LOST = { lost: 0, lostChoices: NO_CHOICES }
const empty = (): DraftState => ({ text: '', items: [], pending: 0, note: '', refusal: '', ...NOTHING_LOST, sending: false })
// Remember a send across a reconnect without persisting the names or bytes of the files.
// Reselecting the same files may produce new objects and blob URLs.
// `personalDocs`: the attempt carried the person's leave to read their personal Documents, so the same request asked
// again is the same only with the same choice. `searchWeb`: the same, of having the agents search the web. `chosen`: of
// letting them open files of the conversation, which files and which agents, by their ids. `askedAt`: the
// soonest it may have been first asked, by the server's clock (server-clock.ts), where the server says its time.
type Asked = { text: string; clientId?: string; askedAt?: number; uploadHash?: string; personalDocs?: true; searchWeb?: true; chosen?: string }
type Attempt = Asked & { clientId: string }
// `lost` and `lostChoices`: how many attachments and which choices go with the page, for the field to say so when it comes
// back. Never part of the request.
export type KeptDraft = Asked & { lost?: number; lostChoices?: readonly MessageChoice[] }
// What was chosen counts each file of Documents by its version too: another version is another message.
interface Choices { chosen: ChosenLeave | undefined; personalDocs: boolean; searchWeb: boolean }
const requestOf = (text: string, hash: string | undefined, { chosen, personalDocs, searchWeb }: Choices): Asked =>
  ({ text, ...(hash ? { uploadHash: hash } : {}), ...(personalDocs ? { personalDocs } : {}), ...(searchWeb ? { searchWeb } : {}), ...(chosen ? { chosen: JSON.stringify([chosen.files, chosen.to, ...(chosen.zip === true ? [true] : []), ...(chosen.documents ? [{ documents: chosen.documents.map(({ id, version }) => [id, version]) }] : [])]) } : {}) })
const sameRequest = (a: Asked, b: Asked): boolean =>
  a.text === b.text && a.uploadHash === b.uploadHash && a.personalDocs === b.personalDocs && a.searchWeb === b.searchWeb && a.chosen === b.chosen
// The send that a request is: the one before asked again, when it is the same, or another. None when that one got no
// answer and, with the page open all this time, the server may not know it any more: asked again, it could be written
// twice. Without a time it is from this page, or from one that reloaded just now. `unwritten`: the id of one that the
// server refused. It was never written, so its time starts over.
const askedAs = (request: Asked, previous: Attempt | undefined, unwritten: string | undefined): Attempt | undefined => {
  if (!previous || !sameRequest(previous, request)) {
    return { ...request, ...askingNow(), clientId: crypto.randomUUID() }
  }
  if (previous.clientId === unwritten) {
    return { ...previous, ...askingNow() }
  }
  return previous.askedAt === undefined || isStillKnown(previous.askedAt) ? previous : undefined
}

async function uploadHash(uploads: ReturnType<typeof uploadsOf>, leave: FilesLeave | undefined): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(leave === undefined ? uploads : { ...uploads, shareFiles: { any: leave.any, to: leave.to, ...(leave.zip === true ? { zip: true } : {}) } }))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
}

export class MessageDraft {
  private state = empty()
  private listeners = new Set<() => void>()
  // Pressing send again on what didn't go (the same text, attachments and choices) is the same send asked again,
  // with the same id: if the first one was written and only its answer was lost, the server writes it once. Anything
  // else, or anything after a send that went, is a new send with a new id, even with the same words. Nothing here
  // sends again by itself.
  private attempt: Attempt | undefined
  // The id of that one when the server refused it, until it is asked again: it isn't waiting for an answer.
  private unwritten: string | undefined
  // The send on its way out, and whether it carries the person's leave to read their personal Documents: its files are
  // read before it is the attempt. Gone when it was forgotten meanwhile.
  private going: { personalDocs: boolean } | undefined
  // Files being read, or on their way to the server's disk: in no list yet, and a reload takes them too.
  private readonly arriving = new Set<File>()
  // The choices for this message alone that are ticked in the field now (message-choices.ts): a reload takes them.
  private ticked = NO_CHOICES
  // When the person last pressed send here, by this device's clock.
  pressedAt = 0
  // Who keeps this draft for when the page is closed (composer-drafts.ts) hears of each change as it is made: letters
  // typed, something else that the person did, or what a send made, on its way out or once it went.
  onChange: ((by: 'choice' | 'send' | 'typing') => void) | undefined
  read = (): DraftState => this.state
  // Whether this is the last send from here that got no answer.
  knows = (clientId: string): boolean => this.attempt?.clientId === clientId
  // Whatever follows is a new request, with an id of its own.
  forgetAttempt = (): void => {
    this.attempt = undefined
    this.going = undefined
    this.update({ unsure: undefined })
  }
  // The person took back the leave to read their personal Documents: a send that carried it is forgotten, so that the
  // same request with the leave given again is a new one. A send without it had nothing to take back, and asked again it
  // is still the same, unless one with the leave was already on its way out in its place. Kept then, its id would outlive
  // that one, and the same words sent later would pass for a message already written. Giving the leave needs none of
  // this: `send` compares choices.
  takeBackPersonalDocs = (): void => {
    if (this.going?.personalDocs === true) {
      this.forgetAttempt()
    }
    if (this.attempt?.personalDocs === true) {
      this.attempt = undefined
      this.onChange?.('choice')
    }
  }
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private update(patch: Partial<DraftState>, by: 'choice' | 'send' | 'typing' = 'choice'): void {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach((fn) => fn())
    this.onChange?.(by)
  }
  setText = (to: SetStateAction<string>): void => {
    const was = this.state.text
    const text = typeof to === 'function' ? to(was) : to
    this.update({ text, ...(was.trim() && !text.trim() ? NOTHING_LOST : {}) }, 'typing')
  }
  setItems = (to: SetStateAction<Attached[]>): void => {
    const was = this.state.items
    const items = typeof to === 'function' ? to(was) : to
    this.update({ items, refusal: '', ...(items.length > was.length ? { lost: 0 } : {}) })
  }
  setLost = (lost: number): void => this.update({ lost })
  forgetLost = (): void => { this.update(NOTHING_LOST) }
  setTicked = (ticked: readonly MessageChoice[]): void => {
    const was = this.ticked
    this.ticked = ticked
    const lostChoices = stillLost(this.state.lostChoices, ticked)
    if (lostChoices.length < this.state.lostChoices.length) {
      this.update({ lostChoices })
    } else if (was.join(' ') !== ticked.join(' ')) {
      this.onChange?.('choice')
    }
  }
  setNote = (note: string): void => this.update({ note })
  // Whether a field shows this draft now, to say it there.
  setRefusal = (refusal: string): boolean => {
    this.update({ refusal })
    return this.listeners.size > 0
  }

  async send(deliver: (text: string, uploads: ReturnType<typeof uploadsOf>, clientId: string, refused: () => void) => Promise<boolean>, leave?: FilesLeave, personalDocs = false, searchWeb = false, chosen?: ChosenLeave): Promise<boolean> {
    const { text, items, pending, sending } = this.state
    if (pending || sending || this.state.unsure === text || (!text.trim() && !items.length)) return false
    this.pressedAt = Date.now()
    this.update({ sending: true }, 'send')
    const { attempt: previous, ticked } = this
    const going = { personalDocs }
    this.going = going
    try {
      const uploads = uploadsOf(items)
      const hash = items.length ? await uploadHash(uploads, leave) : undefined
      const request = requestOf(text, hash, { chosen, personalDocs, searchWeb })
      const attempt = askedAs(request, previous, this.unwritten)
      if (attempt === undefined) {
        this.update({ unsure: text }, 'send')
        return false
      }
      this.unwritten = undefined
      // The server said no, so nobody has to wonder. One asked before, with no answer, may have been written.
      const refused = (): void => {
        if (attempt !== previous) {
          this.unwritten = attempt.clientId
        }
      }
      // Its leave taken back as the files were read for the hash: it goes as it was asked, and the next one is another.
      if (this.going === going) {
        this.attempt = attempt
      }
      // Kept before it goes: closed from here on, the page comes back knowing what it asked for.
      this.onChange?.('send')
      if (!(await deliver(text, uploads, attempt.clientId, refused))) return false
      if (this.attempt === attempt) this.attempt = undefined
      // They went with it, a moment before the field shows them gone. One made meanwhile is for the next message.
      if (this.ticked === ticked) {
        this.ticked = NO_CHOICES
      }
      // Preserve edits made while the acknowledgement was in flight.
      this.update({
        text: this.state.text === text ? '' : this.state.text,
        items: this.state.items.filter((a) => !items.includes(a)),
        refusal: '',
        unsure: undefined,
        ...NOTHING_LOST,
        ...(this.state.pending ? {} : { note: '' })
      }, 'send')
      return true
    } finally {
      this.going = undefined
      this.update({ sending: false }, 'send')
    }
  }

  // The server has this one, whose answer never came. What was written over it meanwhile is another message. With files
  // chosen again by then, only sending says whether it is the same one: they stay, and so does its id.
  wasSent = (clientId: string): void => {
    const { attempt } = this
    if (attempt?.clientId !== clientId || this.state.items.length > 0 || this.state.pending > 0) {
      return
    }
    this.attempt = undefined
    this.update({ unsure: undefined, ...(this.state.text === attempt.text ? { text: '', ...NOTHING_LOST } : {}) }, 'send')
  }

  kept(): KeptDraft {
    const { text, items } = this.state
    // What an earlier reload took still counts while the field says so.
    const lost = Math.max(this.state.lost, items.length + this.arriving.size)
    const lostChoices = choicesOf([...this.state.lostChoices, ...this.ticked])
    const { attempt, unwritten } = this
    return { ...(attempt?.text === text && attempt.clientId !== unwritten ? attempt : { text }), ...(lost > 0 ? { lost } : {}), ...(lostChoices.length > 0 ? { lostChoices } : {}) }
  }

  // `reopened`: it waited for the person to come back, and not for a page that reloads in a moment. A send of no known
  // time is then one that nobody can tell about.
  restore({ lost = 0, lostChoices = NO_CHOICES, ...request }: KeptDraft, reopened = false): void {
    this.attempt = request.clientId ? { ...request, clientId: request.clientId } : undefined
    const isLate = request.askedAt === undefined ? reopened : !isStillKnown(request.askedAt)
    this.update({ text: request.text, lost, lostChoices, unsure: this.attempt && isLate ? request.text : undefined })
  }

  // What another window of this browser wrote here, or a send of this same text that it saw go (`undefined`). What this
  // one attached stays, and so does what it says about what was lost.
  follow(kept: KeptDraft | undefined): void {
    const { lost, lostChoices } = this.state
    this.restore({ ...(kept ?? { text: '' }), ...(kept ? { lost, lostChoices } : {}) })
  }

  private arrived(files: File[], except: File[] = []): void {
    for (const file of files) {
      if (!except.includes(file)) {
        this.arriving.delete(file)
      }
    }
  }

  // The picker, paste and a drop on a channel use the same limits and destination.
  attach(files: File[]): Promise<void> {
    return onPostgres() ? this.add(files, undefined, MESSAGE_ATTACHMENTS) : this.add(files, window.tucano?.upload)
  }

  // Pictures copied from a reply have already been read.
  addImages(images: Attached[]): number {
    const items = [...this.state.items]
    const before = items.length
    const limits = onPostgres() ? MESSAGE_ATTACHMENTS : undefined
    const errors = images.map((image) => appendAttachment(items, image, limits)).filter(Boolean)
    this.setItems(items)
    this.setNote([...new Set(errors)].join(' '))
    return items.length - before
  }

  // `upload`: where a file that doesn't fit goes instead (a server's disk). `limits`: what one message may carry at
  // all (PostgreSQL keeps them in the database: src/shared/message-attachments.ts); what is over them is said, not sent.
  async add(files: File[], upload?: Window['tucano']['upload'], limits?: typeof MESSAGE_ATTACHMENTS): Promise<void> {
    if (!files.length) return
    this.update({ pending: this.state.pending + 1, ...(this.state.pending ? {} : { note: '' }) })
    const errors: string[] = []
    try {
      // Avoid reading an entire multi-file drop into memory when only a few can fit.
      if (limits && files.length > limits.count) {
        errors.push(L('ui.attachments.upToMaxfilespermessageFiles', { maxFilesPerMessage: limits.count }))
        return
      }
      const fits = upload ? withMessage(files.map((f) => ({ size: f.type.startsWith('image/') ? 0 : f.size, type: f.type }))) : undefined
      const prepared = await Promise.all(files.map(async (file, i) => {
        const picture = file.type.startsWith('image/')
        if (limits && !picture && file.size > limits.bytes) return L('ui.attachments.nameIsOverMaxfilebytesMb', { name: file.name, maxFileBytes: limits.bytes / 1024 / 1024 })
        this.arriving.add(file)
        if (picture) return prepareImage(file)
        return fits && !fits[i] ? null : prepareFile(file)
      }))
      // Commit the reservation before awaiting any upload. Another batch sees the new total.
      const items = [...this.state.items]
      const remote: File[] = []
      for (const [i, item] of prepared.entries()) {
        if (typeof item === 'string') { errors.push(item); continue }
        if (!item || (upload && !withMessage([{ size: itemBytes(item), type: files[i]!.type }], totalBytes(items))[0])) {
          remote.push(files[i]!)
          continue
        }
        const error = appendAttachment(items, item, limits)
        if (error) errors.push(error)
      }
      this.arrived(files, remote)
      this.setItems(items)
      if (upload && remote.length) {
        const sent = await Promise.allSettled(remote.map(async (f) => upload(f, 'message')))
        const lines: string[] = []
        for (const r of sent) {
          if (r.status === 'fulfilled') lines.push(L('ui.attachments.fileSentP', { p: r.value }))
          else errors.push(r.reason instanceof Error ? r.reason.message : String(r.reason))
        }
        if (lines.length) {
          this.setText((text) => [...(text.trim() ? [text.trimEnd()] : []), ...lines].join('\n'))
          this.setLost(0)
        }
      }
    } finally {
      this.arrived(files)
      this.update({ pending: this.state.pending - 1, note: [this.state.note, ...new Set(errors)].filter(Boolean).join(' ') })
    }
  }
}

export function useAttachments(focus: () => void, draft: MessageDraft) {
  const state = useSyncExternalStore(draft.subscribe, draft.read, draft.read)
  const active = useRef(draft)
  active.current = draft
  const add = useCallback(async (files: File[]): Promise<void> => {
    // On PostgreSQL every file goes with the message, within its limits: there is no server disk to send one to.
    await draft.attach(files)
    if (active.current === draft) focus()
  }, [draft, focus])
  return {
    ...state, note: state.pending ? L('ui.attachments.preparing') : state.note,
    setText: draft.setText, setItems: draft.setItems, setNote: draft.setNote, forgetLost: draft.forgetLost, add,
    uploading: state.pending > 0 || state.sending
  }
}

// A file dragged over the window shows the overlay, and one dropped where `claim` says comes to
// `onFiles` (anywhere else it's only kept from opening in place of the app). True while dragging.
export function useFileDrop(claim: (e: DragEvent) => boolean, onFiles: (files: File[]) => void): boolean {
  const [dragging, setDragging] = useState(false)
  const latest = useRef({ claim, onFiles })
  latest.current = { claim, onFiles }
  useEffect(() => {
    let depth = 0
    const files = (e: DragEvent): boolean => !!e.dataTransfer?.types.includes('Files')
    const enter = (e: DragEvent): void => {
      if (!files(e)) return
      depth++
      setDragging(true)
    }
    const over = (e: DragEvent): void => {
      if (files(e)) e.preventDefault()
    }
    const leave = (e: DragEvent): void => {
      if (files(e) && --depth <= 0) (depth = 0), setDragging(false)
    }
    const drop = (e: DragEvent): void => {
      if (!files(e)) return
      e.preventDefault()
      depth = 0
      setDragging(false)
      if (latest.current.claim(e)) latest.current.onFiles([...(e.dataTransfer?.files ?? [])])
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [])
  return dragging
}

// What covers the window while a file is dragged over it: where it goes, and who sees it.
export function DropOverlay({ who }: { who: string }): ReactNode {
  return createPortal(
    <div className="drop-overlay">
      <div className="drop-overlay__card">
        <Icon name="image" size={28} />
        <strong>{L('ui.attachments.dropToAttach')}</strong>
        <span className="muted">{who}</span>
      </div>
    </div>,
    document.body
  )
}

// The clip, and the system's file picker it opens.
export function AttachButton({ add }: { add: (files: File[]) => void }): ReactNode {
  const picker = useRef<HTMLInputElement>(null)
  return (
    <>
      <button type="button" className="icon-btn" title={L('ui.attachments.attachAFileOrAnImageOrDrag')} onClick={() => picker.current?.click()}>
        <Icon name="clip" size={15} />
      </button>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          add([...(e.target.files ?? [])])
          e.target.value = ''
        }}
      />
    </>
  )
}

// The chips above a field: a picture with its thumbnail, a file with its name, each with a way to take it off.
export function AttachedList({ items, onRemove }: { items: Attached[]; onRemove: (index: number) => void }): ReactNode {
  if (!items.length) return null
  return (
    <div className="composer__images">
      {items.map((img, i) =>
        isFile(img) ? (
          <div key={i} className="composer__file" title={img.name}>
            {img.mime.startsWith('video/') ? (
              <span className="composer__file-glyph" role="img" aria-label={L('ui.attachments.video')}><Icon name="play" size={13} /></span>
            ) : (
              <Icon name="clip" size={13} />
            )}
            <span className="composer__file-name">{img.name}</span>
            <button type="button" className="composer__file-x" title={L('ui.attachments.remove')} onClick={() => onRemove(i)}>
              <Icon name="x" size={11} />
            </button>
          </div>
        ) : (
          <div key={i} className="composer__image" title={img.name}>
            <img src={img.url} alt={img.name} />
            <button type="button" className="composer__image-x" title={L('ui.attachments.remove')} onClick={() => onRemove(i)}>
              <Icon name="x" size={11} />
            </button>
          </div>
        )
      )}
    </div>
  )
}

// Where the attachments were, that a reload took them, or a choice made for this message alone, or that nobody knows
// whether the message got there (`unsure`): said there until the person does something about it, and what is left of it
// once they do a part. All in one place, or a screen reader would talk over itself. The words come a moment after the place they are in, or a screen reader says nothing of what it finds
// already written, and only with the tab in front: a server often restarts while the person is in another one, where
// nobody would hear them.
export function LostOnReload({ attachments, choices, unsure = false, onClose }: { attachments: number; choices: readonly MessageChoice[]; unsure?: boolean; onClose: () => void }): ReactNode {
  const [said, setSaid] = useState(false)
  useEffect(() => {
    let soon: ReturnType<typeof setTimeout> | undefined
    const say = (): void => {
      clearTimeout(soon)
      soon = document.hidden ? undefined : setTimeout(() => { setSaid(true) }, 100)
    }
    say()
    document.addEventListener('visibilitychange', say)
    return () => {
      clearTimeout(soon)
      document.removeEventListener('visibilitychange', say)
    }
  }, [])
  const words: string[] = []
  if (unsure) {
    words.push(L('ui.attachments.maybeSent'))
  }
  if (attachments > 0) {
    words.push(L('ui.attachments.lostOnReload', { count: attachments }))
  }
  if (choices.length > 0) {
    words.push(L(attachments > 0 ? 'ui.attachments.choicesLostToo' : 'ui.attachments.choicesLostOnReload', { choices: choiceNames(choices) }))
  }
  return (
    <div className="composer__lost">
      <p role="status">{said && words.join(' ')}</p>
      <button type="button" className="icon-btn" title={L('ui.docs.docUi.closeNotice')} onClick={onClose}>
        <Icon name="x" size={12} />
      </button>
    </div>
  )
}
