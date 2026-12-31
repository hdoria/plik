import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { File, disk } from '../../app/__tests__/phone'
import { Link } from '../../core/Link'
import { LostPictures } from '../../core/LostPictures'
import { Artifact } from '../../core/Models'
import { ArtifactStrip } from '../Artifacts'
import { clearScreen, onScreen, type Piece, spoken } from './onScreen'

// A picture of a conversation, and the same one in full: what a screen reader says of it, and its share button.
const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown>, shared: [] as { path: string }[], chooser: Promise.resolve() }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({
  ...named('ActivityIndicator', 'Pressable', 'Text', 'View'),
  AccessibilityInfo: { announceForAccessibility: () => {} },
  Animated: { View: 'View', Value: class {} },
  PanResponder: { create: () => ({}) },
  PixelRatio: { get: () => 1 },
  StyleSheet: { absoluteFill: {} },
}))
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({}) }))
vi.mock('expo-image', () => named('Image'))
vi.mock('expo-crypto', () => import('../../app/__tests__/phone'))
vi.mock('expo-file-system', () => import('../../app/__tests__/phone'))
vi.mock('../../app/Nav', () => ({ useTabShown: () => true }))
vi.mock('../../app/Secrets', () => ({}))
vi.mock('../../app/Store', () => ({ useStoreRef: () => phone.store }))
vi.mock('../../ui/Design', () => ({ ...named('Icon', 'IconTile'), Icons: { AutoMirrored: { Rounded: {} } } }))
vi.mock('../../ui/L10n', () => ({ L10n: {}, t: (x: string) => x }))
vi.mock('../../ui/Over', () => named('Over'))
vi.mock('../../ui/Scaffolds', async () => {
  const { createElement: h } = await import('react')
  return { ...named('Sheet'), SheetOverlay: { _currentValue: () => h('Text', { action: 'banner' }, phone.store.problem as string) } }
})
vi.mock('../../ui/Theme', () => ({ ...named('ThemeProvider'), alpha: () => '', body: () => ({}), useTheme: () => ({ actionText: 'orange', text3: 'gray' }) }))
vi.mock('../WebView', () => ({ shareFiles: (files: { path: string }[]) => { phone.shared.push(...files); return phone.chooser } }))

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 40, 0, 0, 0, 30, 0xff, 0])
const refused = (status: number) => new Link.Failure.Refused(`HTTP ${status}`, String(status))
const OFFLINE = 'Sem conexão com o seu servidor.'
const FAILED = 'Não consegui baixar o arquivo. Tente de novo.'

/** Each time the picture was asked for, to be answered when the test says. */
let asked: { brings: (bytes: Uint8Array) => void; fails: (e: unknown) => void }[]
let kept: Map<string, unknown>
let artifact: Artifact

const all = (): Piece[] => onScreen(createElement(ArtifactStrip, { artifacts: [artifact] }))
const inFull = (): Piece[] => all().filter((p) => p.within.some((outer) => outer.type === 'Over'))
type Said = { props: Piece['props'] & { accessibilityHint?: string; accessibilityState?: { disabled: boolean } } }
const pressable = (pieces: Piece[], label: string): Said => pieces.find((p) => p.type === 'Pressable' && p.props.accessibilityLabel === label)! as Said
const share = (): Said['props'] => pressable(inFull(), 'Compartilhar').props
const color = (): unknown => (inFull().find((p) => p.type === 'Icon')!.props as { color?: unknown }).color
const banner = (): unknown => inFull().find((p) => p.props.action === 'banner')?.props.children
/** The button with these words. */
const press = (words: string): void => inFull().find((p) => p.type === 'Text' && p.props.children === words)!.within.at(-1)!.props.onPress!()
const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
/** The picture of the conversation comes, and a tap opens it in full. */
async function open(): Promise<void> {
  all()
  asked[0]!.brings(PNG)
  await settled()
  pressable(all(), artifact.called).props.onPress!()
  all()
}
/** The same, with nothing of it kept: in full, it is asked for again. */
async function openLost(): Promise<void> {
  await open()
  press('Fechar')
  const tap = pressable(all(), artifact.called)
  kept.clear()
  tap.props.onPress!()
  all()
}

beforeEach(() => {
  clearScreen()
  disk.clear()
  vi.restoreAllMocks()
  ;[asked, kept, phone.shared, phone.chooser] = [[], new Map(), [], Promise.resolve()]
  artifact = new Artifact({ id: 'a', kind: 'image', name: 'sales of may.png' })
  phone.store = {
    server: { id: 's' },
    problem: null,
    launch: (block: () => Promise<unknown>) => void block(),
    pictures: { get: (path: string) => kept.get(path) ?? null, put: (path: string, p: unknown) => kept.set(path, p) },
    fetch: () => new Promise((brings, fails) => asked.push({ brings, fails })),
    spoiled: (path: string) => kept.delete(path),
    lostPictures: new LostPictures(),
  }
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the share button of a picture in full', () => {
  test('shares the picture on screen, as it was sent, and asks the server for nothing', async () => {
    const written = vi.spyOn(File.prototype, 'writeSync')
    await open()
    expect(share()).toMatchObject({ disabled: false, accessibilityState: { disabled: false }, accessibilityHint: undefined })
    expect(color()).toBe('orange')
    share().onPress!()
    await settled()
    expect(phone.shared.map(({ path }) => path.split('/').at(-1))).toEqual(['sales of may.png'])
    // The phone reads it back from the text the picture is drawn from.
    expect(written.mock.calls).toEqual([[Buffer.from(PNG).toString('base64'), { encoding: 'base64' }]])
    expect([...disk.keys()]).toEqual([phone.shared[0]!.path])
    expect([asked.length, phone.store.problem]).toEqual([1, null])
  })

  test('is off while the picture is on its way, and on once it comes', async () => {
    await openLost()
    expect(share()).toMatchObject({ disabled: true, accessibilityState: { disabled: true } })
    expect(color()).toBe('gray')
    asked[1]!.brings(PNG)
    await settled()
    expect(share()).toMatchObject({ disabled: false, accessibilityState: { disabled: false } })
    expect(color()).toBe('orange')
    share().onPress!()
    await settled()
    expect(phone.shared).toHaveLength(1)
  })

  test.each<[string, unknown, string]>([
    ['the network lost', new Link.Failure.Offline(), OFFLINE],
    ['refused with 403', refused(403), 'Este arquivo não está mais disponível para você.'],
    ['refused with 404', refused(404), 'Este arquivo não está mais disponível para você.'],
    ['refused with 410', refused(410), 'Este arquivo não está mais disponível para você.'],
    ['refused with 400', refused(400), FAILED],
    ['of who has to sign in', new Link.Failure.SignedOut(), 'Entre de novo para baixar este arquivo.'],
  ])('says why there is nothing to share of a picture %s, over the picture’s own window', async (_, no, said) => {
    await openLost()
    asked[1]!.fails(no)
    await settled()
    // It looks off, and it still answers who taps it.
    expect(share()).toMatchObject({ disabled: false, accessibilityHint: said })
    expect(color()).toBe('gray')
    share().onPress!()
    expect(phone.store.problem).toBe(said)
    expect(banner()).toBe(said)
    await settled()
    expect([phone.shared, asked.length]).toEqual([[], 2])
  })

  test.each<[string, () => Promise<void>]>([
    ['is no picture', async () => { asked[1]!.brings(Uint8Array.of(1, 2, 3)); await settled() }],
    ['can’t be drawn', async () => {
      asked[1]!.brings(PNG)
      await settled()
      ;(inFull().find((p) => p.type === 'Image')!.props as { onError: () => void }).onError()
    }],
  ])('says so of one that came whole and %s', async (_, comes) => {
    await openLost()
    await comes()
    share().onPress!()
    expect(phone.store.problem).toBe(FAILED)
    await settled()
    expect(phone.shared).toEqual([])
  })

  test('is off again while the person asks for the picture again, and shares it once it comes', async () => {
    await openLost()
    asked[1]!.fails(refused(404))
    await settled()
    press('Tentar de novo')
    await settled()
    expect(share()).toMatchObject({ disabled: true, accessibilityHint: undefined })
    asked[2]!.brings(PNG)
    await settled()
    share().onPress!()
    await settled()
    expect([phone.shared.length, phone.store.problem]).toEqual([1, null])
  })

  test('is on, with nothing more to explain, once a lost picture comes by itself', async () => {
    await openLost()
    vi.useFakeTimers()
    asked[1]!.fails(new Link.Failure.Offline())
    await vi.advanceTimersByTimeAsync(1000)
    expect(share()).toMatchObject({ accessibilityHint: OFFLINE })
    asked[2]!.brings(PNG)
    await vi.advanceTimersByTimeAsync(0)
    expect(share()).toMatchObject({ disabled: false, accessibilityHint: undefined })
    expect(color()).toBe('orange')
    share().onPress!()
    await vi.advanceTimersByTimeAsync(0)
    expect([phone.shared.length, phone.store.problem]).toEqual([1, null])
  })

  test('says why from the first loss on, and nothing of a request that was cut for the one the person asked for', async () => {
    await openLost()
    vi.useFakeTimers()
    const lost = async (after: number): Promise<void> => {
      asked.at(-1)!.fails(new Link.Failure.Offline())
      await vi.advanceTimersByTimeAsync(after)
    }
    await lost(0)
    // The place still waits: it is asked for a few times before it says anything.
    expect(spoken(inFull())).toContain('Carregando…')
    expect(share()).toMatchObject({ disabled: false, accessibilityHint: OFFLINE })
    await vi.advanceTimersByTimeAsync(1000)
    for (const next of [2000, 4000, 8000]) await lost(next)
    expect(asked).toHaveLength(6)
    press('Tentar de novo')
    await lost(0)
    expect(asked).toHaveLength(7)
    expect(share()).toMatchObject({ disabled: true, accessibilityHint: undefined })
    asked.at(-1)!.brings(PNG)
    await vi.advanceTimersByTimeAsync(0)
    expect(share()).toMatchObject({ disabled: false, accessibilityHint: undefined })
  })

  test('tapped twice opens one sheet, also while that one is up', async () => {
    let done = (): void => {}
    phone.chooser = new Promise((end) => { done = end })
    await open()
    const { onPress } = share()
    onPress!()
    onPress!()
    await settled()
    share().onPress!()
    await settled()
    expect(phone.shared).toHaveLength(1)
    done()
    await settled()
    share().onPress!()
    await settled()
    expect(phone.shared).toHaveLength(2)
  })

  test('says so when the phone has no room for the file', async () => {
    await open()
    vi.spyOn(File.prototype, 'writeSync').mockImplementation(() => { throw new Error('no room') })
    share().onPress!()
    await settled()
    expect([phone.store.problem, phone.shared]).toEqual([FAILED, []])
    vi.restoreAllMocks()
    share().onPress!()
    await settled()
    expect(phone.shared).toHaveLength(1)
  })

  test('closed with the picture on its way, nothing opens and nothing is said after', async () => {
    await openLost()
    press('Fechar')
    expect(inFull()).toEqual([])
    asked[1]!.fails(new Link.Failure.Offline())
    await settled()
    expect([inFull(), phone.shared, phone.store.problem]).toEqual([[], [], null])
  })
})

describe('a screen reader', () => {
  test.each([
    ['Sales of May', 'Sales of May'],
    [null, 'sales of may.png'],
    ['', 'sales of may.png'],
  ])('says the picture’s name, with the title %j, and that it is a button that opens it', async (title, name) => {
    artifact = artifact.copy({ title })
    await open()
    const strip = all().filter((p) => !p.within.some((outer) => outer.type === 'Over'))
    expect(pressable(strip, name).props).toMatchObject({ accessibilityRole: 'button' })
    // Once: the picture inside of the button says nothing of its own.
    expect(spoken(strip)).toEqual([name])
    // In full, there is nothing more to open: a picture, by the same name.
    const picture = inFull().find((p) => p.type === 'Image')!.props
    expect(picture).toMatchObject({ accessible: true, accessibilityRole: 'image', accessibilityLabel: name })
    expect(spoken(inFull())).toEqual([name, 'Fechar', name, 'Compartilhar'])
  })

  test('has no name to say where the picture isn’t: what it hears is the place, and its button', async () => {
    all()
    asked[0]!.fails(refused(404))
    await settled()
    expect(spoken(all())).toEqual(['Não consegui abrir este arquivo.', 'Tentar de novo'])
  })
})
