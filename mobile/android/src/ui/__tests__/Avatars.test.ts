import { createHash } from 'node:crypto'
// Here from the start, so that the disk is the same one each time the app opens.
import 'expo-file-system'
import { createElement } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { File, disk } from '../../app/__tests__/phone'
import type { Agent } from '../../core/Models'
import { type Piece, clearScreen, onScreen } from '../../screens/__tests__/onScreen'

/** An agent's drawing, from the page that makes it to the phone's disk and the screen. Only the phone is invented. */
const phone = vi.hoisted(() => ({ follow: (_: () => void): unknown => null }))
vi.mock('react', async (original) => ({
  ...(await original<object>()),
  ...(await import('../../screens/__tests__/onScreen')).hooks,
  useSyncExternalStore: (follow: typeof phone.follow, now: () => unknown) => {
    phone.follow = follow
    return now()
  },
}))
vi.mock('react-native', () => ({ View: 'View' }))
vi.mock('react-native-webview', () => ({ WebView: 'WebView' }))
vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'sha256' },
  digestStringAsync: async (how: string, text: string) => createHash(how).update(text).digest('hex'),
}))
vi.mock('expo-file-system', () => import('../../app/__tests__/phone'))
vi.mock('expo-image', () => ({ Image: 'Image' }))
vi.mock('../Components', () => ({ agentHex: () => '#2f6fde' }))

const DRAWING = 'iVBORw0KGgoAAAANSUhEUg'
const HALF = 'iVBORw0'
const agent = { avatar: { face: 'round' } } as unknown as Agent

/** The drawings the page was asked for, by the name each is kept under. */
let drawn: string[]
/** What the picture had each time the screen was told to draw again. */
let seen: (string | undefined)[]
/** Where the picture on the screen comes from. */
let from: string | undefined

/** Opens the app on what the phone has, with the agent on the screen, until its drawing shows. */
async function opens(): Promise<void> {
  vi.resetModules()
  clearScreen()
  drawn = []
  seen = []
  const { AvatarArtHost, DrawnAgent } = await import('../Avatars')
  const look = (): Piece[] => onScreen([createElement(AvatarArtHost, { key: 'page' }), createElement(DrawnAgent, { key: 'agent', agent })])
  const page = look().find((p) => p.type === 'WebView')!.props as unknown as {
    ref: { current: unknown }
    onLoadEnd: () => void
    onMessage: (e: { nativeEvent: { data: string } }) => void
  }
  page.ref.current = {
    injectJavaScript: (script: string) => {
      const key = /__done\("(\w+)"/.exec(script)![1]!
      drawn.push(key)
      queueMicrotask(() => page.onMessage({ nativeEvent: { data: JSON.stringify({ k: key, u: `data:image/png;base64,${DRAWING}` }) } }))
    },
  }
  phone.follow(() => {
    from = (look().find((p) => p.type === 'Image')?.props as { source?: { uri: string } } | undefined)?.source?.uri
    seen.push(from?.startsWith('data:') ? from.split(',')[1] : disk.get(from?.replace('file:///', '') ?? ''))
  })
  page.onLoadEnd()
  await vi.waitFor(() => expect(seen).not.toStrictEqual([]))
}

beforeEach(() => {
  vi.restoreAllMocks()
  disk.clear()
})

test('is used from its file once the file is whole, and is there the next time the app opens', async () => {
  const write = vi.spyOn(File.prototype, 'writeSync')
  await opens()
  // The disk here keeps what it's given: that it goes as a picture, and not as text, only shows in how it's asked.
  expect(write.mock.calls).toStrictEqual([[DRAWING, { encoding: 'base64' }]])
  expect(seen).toStrictEqual([DRAWING])
  expect(from).toMatch(/^file:/)
  expect([...disk.values()]).toStrictEqual([DRAWING])
  await opens()
  expect(drawn).toStrictEqual([])
  expect(seen).toStrictEqual([DRAWING])
})

test.each(['writeSync', 'moveSync'] as const)('shows from memory when %s fails, and leaves nothing on the phone', async (step) => {
  vi.spyOn(File.prototype, step).mockImplementation(function (this: File, what: string | File) {
    disk.set(what instanceof File ? what.path : this.path, HALF)
    throw new Error('no room')
  })
  await opens()
  expect(seen).toStrictEqual([DRAWING])
  expect(from).toMatch(/^data:/)
  expect([...disk]).toStrictEqual([])
  // With room again, it's kept.
  vi.restoreAllMocks()
  await opens()
  expect(drawn).toHaveLength(1)
  expect([...disk.values()]).toStrictEqual([DRAWING])
})

test('one the app closed in the middle of writing is drawn again', async () => {
  let cut = new Map<string, string>()
  vi.spyOn(File.prototype, 'writeSync').mockImplementation(function (this: File, value: string) {
    disk.set(this.path, HALF)
    cut = new Map(disk)
    disk.set(this.path, value)
  })
  await opens()
  await vi.waitFor(() => expect([...cut.values()]).toStrictEqual([HALF]))
  disk.clear()
  for (const [path, had] of cut) disk.set(path, had)
  await opens()
  expect(drawn).toHaveLength(1)
  expect(seen).toStrictEqual([DRAWING])
  expect([...disk.values()]).toStrictEqual([DRAWING])
})

test('one that a version before left cut short is drawn again, and goes', async () => {
  await opens()
  disk.clear()
  disk.set(`cache/avatars/${drawn[0]}.png`, HALF)
  disk.set('cache/avatars/another.png', HALF)
  await opens()
  expect(drawn).toHaveLength(1)
  expect(seen).toStrictEqual([DRAWING])
  expect([...disk.values()]).toStrictEqual([DRAWING])
})
