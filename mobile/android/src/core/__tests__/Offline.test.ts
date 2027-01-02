import { beforeEach, expect, test, vi } from 'vitest'
import { Offline, eraseOffline } from '../../app/Offline'
import { Snapshot } from '../Models'

const disk = vi.hoisted(() => new Map<string, string>())
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { multiRemove: async () => {} } }))
vi.mock('expo-crypto', () => ({ randomUUID: () => crypto.randomUUID() }))
vi.mock('expo-file-system', () => {
  class Directory {
    path: string
    constructor(...path: string[]) {
      this.path = path.join('/')
    }
    get exists() {
      return this.list().length > 0
    }
    create() {}
    list() {
      return [...disk.keys()]
        .filter((p) => p.startsWith(this.path + '/'))
        .map((p) => new File(this, p.slice(this.path.length + 1)))
    }
    delete() {
      for (const f of this.list()) f.delete()
    }
  }
  class File {
    constructor(
      public folder: Directory,
      public name: string,
    ) {}
    get path() {
      return this.folder.path + '/' + this.name
    }
    get exists() {
      return disk.has(this.path)
    }
    writeSync(value: string) {
      disk.set(this.path, value)
    }
    textSync() {
      return disk.get(this.path)
    }
    moveSync(other: File) {
      other.writeSync(this.textSync()!)
      this.delete()
      this.name = other.name
    }
    delete() {
      disk.delete(this.path)
    }
  }
  return { File, Directory, Paths: { document: 'doc' } }
})

const media = { images: [], docs: [{ size: 3, mime: 'text/plain', name: 'nota.txt', data: 'YWJj', thumbnail: null }] }
beforeEach(() => disk.clear())

test('restarting keeps a queued thread reply, but never automatically retries an interrupted request', () => {
  const box = new Offline('server')
  box.enqueue('chat', null, 'Alpha', media)
  box.setState(box.pending[0], 'sending')
  box.enqueue('chat', 'root', 'Beta', media)
  const reopened = new Offline('server')
  expect(reopened.pending.map((p) => [p.text, p.state, p.thread])).toEqual([
    ['Alpha', 'failed', null],
    ['Beta', 'queued', 'root'],
  ])
  expect(reopened.pending[0].docs).toEqual(media.docs)
  reopened.discard(reopened.pending[0])
  expect(new Offline('server').pending.map((p) => p.text)).toEqual(['Beta'])
})

test('attachment drafts belong to one server and thread, and forgetting the server removes them', () => {
  const box = new Offline('one')
  box.saveDraft('chat', 'root', media)
  box.saveMuted(['chat'])
  expect(new Offline('one').draft('chat', 'root')).toEqual(media)
  expect(new Offline('one').draft('chat', null).docs).toEqual([])
  expect(new Offline('two').draft('chat', 'root').docs).toEqual([])
  eraseOffline('one')
  expect(new Offline('one').draft('chat', 'root').docs).toEqual([])
  expect(new Offline('one').muted()).toEqual([])
})

test('only the latest 300 messages are cached, without settings, run data or unrelated fields', () => {
  const box = new Offline('one')
  box.cache(
    Snapshot.decode({
      settings: { sensitive: 'settings-secret' },
      messages: Array.from({ length: 305 }, (_, i) => ({
        id: 'm' + i,
        text: 'note',
        at: i,
        conversationId: 'c',
        author: { kind: 'me' },
        run: { status: 'done', steps: [{ label: 'tool-secret' }] },
      })),
    }),
  )
  expect(box.recent()?.messages).toHaveLength(300)
  expect(box.recent()?.messages.find((m) => m.at === 1)).toBeUndefined()
  expect([...disk.values()].join('')).not.toContain('secret')
})

test('a damaged queue file does not hide the next valid message', () => {
  const first = new Offline('one')
  first.enqueue('chat', null, 'damaged', media)
  first.enqueue('chat', null, 'ready', media)
  const path = 'doc/tucano-offline/one/send-' + first.pending[0].id + '.json'
  expect(disk.has(path)).toBe(true)
  disk.set(path, JSON.stringify({ ...first.pending[0], docs: null }))
  const restored = new Offline('one')
  expect(restored.pending.map(item => item.text)).toEqual(['ready'])
})

test('a send under a different file name cannot replace the original', () => {
  const box = new Offline('one')
  box.enqueue('chat', 'root', 'ready', media)
  disk.set('doc/tucano-offline/one/send-other.json', JSON.stringify({ ...box.pending[0], text: 'copy' }))
  const restored = new Offline('one')
  expect(restored.pending.map(item => item.text)).toEqual(['ready'])
  restored.discard(restored.pending[0])
  expect(new Offline('one').pending).toEqual([])
})
