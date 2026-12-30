// Sending files into a folder: checks each one before it leaves (type and size, in plain words),
// reads it, and says where it is while it goes. The core checks again; this only spares the wait.
import { useRef, useState } from 'react'
import { L } from '../../../../shared/lang'
import { acceptsDoc, DOC_EXTENSIONS, MAX_DOC_BYTES, MAX_SERVER_DOC_BYTES, type Doc } from '../../../../shared/docs'
import { addArrivalOnce, addDocOnce } from '../../made-once'
import { onPostgres, serves } from '../../served'
import { toast } from '../../store'
import { message } from '../Invite'
import { sendToWiki } from './DocActions'
import { newTurn, treeNow } from './useDocs'

export const ACCEPT = DOC_EXTENSIONS.join(',') // for the file picker
const MEDIA = /\.(mp4|mov|avi|mkv|webm|m4v|mp3|wav|m4a|aac|flac|ogg)$/i

export interface Sending {
  key: number
  name: string
  folderId: string
}
export interface Refusal {
  key: number
  text: string
}

// Why a file doesn't go in, or null when it does.
export function refusalFor(f: Pick<File, 'name' | 'size'>): string | null {
  if (MEDIA.test(f.name)) return L('ui.docs.upload.nameVideoAndAudioAreNotKept', { name: f.name })
  if (!acceptsDoc(f.name)) return L('ui.docs.upload.nameThisKindOfFileDoesnt', { name: f.name })
  const limit = onPostgres() ? MAX_SERVER_DOC_BYTES : MAX_DOC_BYTES
  if (f.size > limit) return L('ui.docs.upload.nameTheFileIsLargerThanMaxmb', { name: f.name, maxMb: limit / 1024 / 1024 })
  if (f.size === 0) return L('ui.docs.upload.nameTheFileIsEmpty', { name: f.name })
  return null
}

export const base64 = (f: File): Promise<string> =>
  new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(String(r.result).split(',')[1] ?? '')
    r.onerror = () => rej(r.error ?? new Error('read'))
    r.readAsDataURL(f)
  })

const keptIn = (kept: number, folderName: string): string =>
  kept === 1 ? L('ui.docs.upload.keptInFoldername', { folderName }) : L('ui.docs.upload.keptFilesKeptInFoldername', { kept, folderName })

// One sent again after its answer was lost may have been moved meanwhile: the notice doesn't name a folder it isn't in.
const isPersonal = async (docs: Doc[]): Promise<boolean> => {
  const { folders } = await treeNow()
  const mine = new Set(folders.filter((f) => f.privateTo !== null).map((f) => f.id))
  return docs.every((d) => mine.has(d.folderId))
}

// `forAll`: the folder is one everyone sees, so what was just kept may go on to the wiki: the notice offers it.
export function useDocUpload(): { sending: Sending[]; refused: Refusal[]; dismiss: (key: number) => void; send: (folderId: string, folderName: string, files: File[], forAll?: boolean) => Promise<void> } {
  const [sending, setSending] = useState<Sending[]>([])
  const [refused, setRefused] = useState<Refusal[]>([])
  const seq = useRef(0)
  const send = async (folderId: string, folderName: string, files: File[], forAll = false): Promise<void> => {
    const ok: { f: File; key: number }[] = []
    const no: Refusal[] = []
    for (const f of files) {
      const why = refusalFor(f)
      if (why) no.push({ key: ++seq.current, text: why })
      else ok.push({ f, key: ++seq.current })
    }
    if (no.length) setRefused((r) => [...r, ...no])
    setSending((s) => [...s, ...ok.map(({ f, key }) => ({ key, name: f.name, folderId }))])
    const docs: Doc[] = []
    for (const { f, key } of ok) {
      try {
        docs.push(await addDocOnce(folderId, f.name, base64(f)))
      } catch (e) {
        setRefused((r) => [...r, { key: ++seq.current, text: `${f.name}: ${message(e)}` }])
      }
      setSending((s) => s.filter((x) => x.key !== key))
    }
    // Kept, and one step from the wiki when the folder is everyone's: nobody sends the same file twice.
    const here = docs.filter((d) => d.folderId === folderId)
    const toWiki = forAll && serves('docToWiki') && here.length ? { label: here.length === 1 ? L('ui.docs.upload.sendToTheWiki') : L('ui.docs.upload.sendThemAllToTheWiki'), run: () => void sendToWiki(here, true) } : undefined
    if (docs.length) toast(keptIn(docs.length, here.length === docs.length ? folderName : L('ui.docs.docFolder.documents')), toWiki)
  }
  return { sending, refused, dismiss: (key) => setRefused((r) => r.filter((x) => x.key !== key)), send }
}

// Each file in Chegada gets its own choice before reading it. Other callers never opt into AI.
type Arrival = { f: File; key: number }
export function useInboxUpload({ review = false } = {}) {
  const [sending, setSending] = useState<Sending[]>([])
  const [refused, setRefused] = useState<Refusal[]>([])
  const [queue, setQueue] = useState<Arrival[]>([])
  const seq = useRef(0)
  const send = async (files: File[]): Promise<void> => {
    const ok: Arrival[] = []
    const no: Refusal[] = []
    for (const f of files) {
      const why = refusalFor(f)
      if (why) no.push({ key: ++seq.current, text: why })
      else ok.push({ f, key: ++seq.current })
    }
    if (no.length) setRefused((r) => [...r, ...no])
    if (review && onPostgres()) {
      newTurn()
      setQueue((q) => [...q, ...ok])
      return
    }
    await upload(ok)
  }
  const upload = async (ok: Arrival[], consent = false): Promise<void> => {
    setSending((s) => [...s, ...ok.map(({ f, key }) => ({ key, name: f.name, folderId: '' }))])
    const docs: Doc[] = []
    for (const { f, key } of ok) {
      try {
        docs.push(await addArrivalOnce(f.name, consent, base64(f)))
      } catch (e) {
        setRefused((r) => [...r, { key: ++seq.current, text: `${f.name}: ${message(e)}` }])
      }
      setSending((s) => s.filter((x) => x.key !== key))
    }
    const sent = docs.length
    if (!sent) return
    if (onPostgres()) {
      const personal = await isPersonal(docs).catch(() => false)
      toast(personal ? L('ui.docs.arrivalServer.kept', { sent }) : keptIn(sent, L('ui.docs.docFolder.documents')))
      return
    }
    toast(sent === 1 ? L('ui.docs.upload.receivedTucaIsAlreadyReading') : L('ui.docs.upload.sentFilesReceivedTucaIsAlready', { sent }))
  }
  // The catalogue accepts one request per person at a time. Wait for the reply before the next choice.
  const next = sending.length ? undefined : queue[0]
  const decide = (choice: 'cancel' | 'private' | 'suggest'): void => {
    if (!next) return
    setQueue((q) => q.filter((item) => item.key !== next.key))
    if (choice !== 'cancel') void upload([next], choice === 'suggest')
  }
  return { sending, refused, dismiss: (key: number) => setRefused((r) => r.filter((x) => x.key !== key)), send, next, decide }
}
