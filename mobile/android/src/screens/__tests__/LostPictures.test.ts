import { createElement } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { Link } from '../../core/Link'
import { LostPictures } from '../../core/LostPictures'
import { Artifact } from '../../core/Models'
import { ArtifactStrip } from '../Artifacts'
import { clearScreen, onScreen, type Piece, spoken } from './onScreen'

// The place of a picture that didn't come: what it says, its button, and that asking again moves nothing around it.
const phone = vi.hoisted(() => ({ heard: [] as string[], shown: true, store: {} as Record<string, unknown> }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({ ...named('ActivityIndicator', 'Pressable', 'Text', 'View'), AccessibilityInfo: { announceForAccessibility: (words: string) => phone.heard.push(words) }, Animated: {}, PanResponder: {}, PixelRatio: { get: () => 1 }, StyleSheet: { absoluteFill: {} } }))
vi.mock('react-native-safe-area-context', () => ({}))
vi.mock('expo-image', () => named('Image'))
vi.mock('expo-file-system', () => ({}))
vi.mock('../../app/ExportFile', () => ({}))
vi.mock('../../app/Nav', () => ({ useTabShown: () => phone.shown }))
vi.mock('../../app/Secrets', () => ({}))
vi.mock('../../app/Store', () => ({ useStoreRef: () => phone.store }))
vi.mock('../../ui/Design', () => ({ ...named('Icon', 'IconTile'), Icons: { AutoMirrored: { Rounded: {} } } }))
vi.mock('../../ui/L10n', () => ({ L10n: {}, t: (x: string) => x }))
vi.mock('../../ui/Over', () => ({}))
vi.mock('../../ui/Scaffolds', () => named('Sheet'))
vi.mock('../../ui/Theme', () => ({ ...named('ThemeProvider'), alpha: () => '', body: () => ({}), useTheme: () => ({}) }))
vi.mock('../WebView', () => ({}))

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 40, 0, 0, 0, 30])
const SAYS = 'Não consegui abrir este arquivo.'
const AGAIN = 'Tentar de novo'

/** Each time the picture was asked for, to be answered when the test says. */
let asked: { path: string; brings: (bytes: Uint8Array) => void; fails: (e: unknown) => void }[]
let spoiled: string[]
let kept: Map<string, unknown>
let artifacts: Artifact[]

const all = (): Piece[] => onScreen(createElement(ArtifactStrip, { artifacts }))
const image = (): Piece | undefined => all().find((p) => p.type === 'Image')
const isButton = (p: Piece): boolean => (p.props as { accessibilityRole?: string }).accessibilityRole === 'button'
const button = (): Piece => all().find(isButton)!
const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
/** The words there, shown or not: they are what gives the place its height. */
const words = (): unknown[] => all().filter((p) => p.type === 'Text').map((p) => p.props.children)
async function ends(n: number, e: unknown): Promise<void> {
  asked[n]!.fails(e)
  await settled()
}

beforeEach(() => {
  clearScreen()
  ;[asked, spoiled, kept, phone.heard, phone.shown] = [[], [], new Map(), [], true]
  artifacts = [new Artifact({ id: 'a', kind: 'image', name: 'chart.png' })]
  phone.store = {
    server: { id: 's' },
    pictures: { get: (path: string) => kept.get(path) ?? null, put: (path: string, p: unknown) => kept.set(path, p) },
    fetch: (path: string) => new Promise((brings, fails) => asked.push({ path, brings, fails })),
    spoiled: (path: string) => { spoiled.push(path); kept.delete(path) },
    lostPictures: new LostPictures(),
  }
})

test('that a refusal left empty says so, and its button brings it', async () => {
  expect(spoken(all())).toEqual(['Carregando…'])
  await ends(0, new Link.Failure.Refused('HTTP 404'))
  expect(spoken(all())).toEqual([SAYS, AGAIN])
  // The finger that moves a little is still on the button: in the viewer it would move the picture.
  expect(button().props).toMatchObject({ cancelable: false })
  button().props.onPress!()
  await settled()
  expect(asked).toHaveLength(2)
  // Still there for whoever pressed it, waiting.
  expect(spoken(all())).toEqual(['Carregando…', AGAIN])
  expect(button().props).toMatchObject({ disabled: true, accessibilityState: { busy: true, disabled: true } })
  asked[1]!.brings(PNG)
  await settled()
  expect(image()?.props).toMatchObject({ style: [{ width: 40, height: 30 }, undefined] })
  // Only the Store keeps it, and lets it go with its message: the library would write it to the phone's disk.
  expect(image()?.props).toMatchObject({ cachePolicy: 'none' })
  expect(spoken(all())).toEqual(['chart.png'])
})

test('takes the same room while it comes, once it didn’t, and while it is asked for again', async () => {
  expect(words()).toEqual([SAYS, AGAIN])
  await ends(0, new Link.Failure.Refused('HTTP 404'))
  expect(words()).toEqual([SAYS, AGAIN])
  button().props.onPress!()
  await settled()
  expect(words()).toEqual([SAYS, AGAIN])
})

test('that didn’t come is said aloud only to who asked for it again', async () => {
  all()
  await ends(0, new Link.Failure.Refused('HTTP 404'))
  all()
  expect(phone.heard).toEqual([])
  button().props.onPress!()
  await settled()
  all()
  await ends(1, new Link.Failure.Refused('HTTP 404'))
  all()
  expect(phone.heard).toEqual([SAYS])
})

test('that didn’t come with its screen behind another isn’t said there, nor on the way back', async () => {
  all()
  await ends(0, new Link.Failure.Refused('HTTP 404'))
  all()
  button().props.onPress!()
  await settled()
  phone.shown = false
  all()
  await ends(1, new Link.Failure.Refused('HTTP 404'))
  all()
  phone.shown = true
  expect(spoken(all())).toEqual([SAYS, AGAIN])
  expect(phone.heard).toEqual([])
})

test('opens in full only once it is there', async () => {
  const opens = (): Piece[] => all().filter((p) => p.type === 'Pressable' && p.props.accessibilityLabel === 'chart.png')
  expect(opens()).toEqual([])
  asked[0]!.brings(PNG)
  await settled()
  expect(opens()).toHaveLength(1)
})

test.each([
  ['is no picture', async (n: number) => { asked[n]!.brings(Uint8Array.of(1, 2, 3)); await settled() }],
  ['can’t be drawn', async (n: number) => { asked[n]!.brings(PNG); await settled(); (image()!.props as { onError: () => void }).onError() }],
])('that came whole and %s waits for the person, and nothing of it is kept', async (_, comes) => {
  all()
  await comes(0)
  expect(spoken(all())).toEqual([SAYS, AGAIN])
  expect([spoiled, kept.size, asked.length, phone.heard]).toEqual([['artifact/a/chart.png'], 0, 1, []])
  button().props.onPress!()
  await settled()
  expect(asked).toHaveLength(2)
  await comes(1)
  all()
  expect(phone.heard).toEqual([SAYS])
})

test('of another server is another picture, though it has the same path', async () => {
  all()
  await ends(0, new Link.Failure.Refused('HTTP 404'))
  expect(spoken(all())).toEqual([SAYS, AGAIN])
  phone.store = { ...phone.store, server: { id: 'other' }, lostPictures: new LostPictures() }
  expect(spoken(all())).toEqual(['Carregando…'])
  expect(asked).toHaveLength(2)
})

test('that came fits the room there is for it, whole', async () => {
  kept.set(artifacts[0]!.path, { uri: 'data:', width: 2048, height: 1024 })
  const size = (room?: number): unknown => {
    clearScreen()
    const pieces = onScreen(createElement(ArtifactStrip, { artifacts, room }))
    const [style] = (pieces.find((p) => p.type === 'Image')!.props as unknown as { style: object[] }).style
    return style
  }
  expect([size(), size(222), size(900)]).toEqual([{ width: 280, height: 140 }, { width: 222, height: 111 }, { width: 280, height: 140 }])
})

test.each([[undefined, 'flex-start'], [true, 'flex-end']])('stands at the side of whoever sent it: at the end %s', (atEnd, side) => {
  kept.set(artifacts[0]!.path, { uri: 'data:', width: 40, height: 30 })
  const sides = onScreen(createElement(ArtifactStrip, { artifacts, atEnd })).flatMap((p) => (p.props as { style?: { alignSelf?: string } }).style?.alignSelf ?? [])
  expect(sides).toEqual([side])
})
