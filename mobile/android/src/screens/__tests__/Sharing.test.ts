import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { File, disk } from '../../app/__tests__/phone'
import type { Server } from '../../app/Servers'
import { LostPictures } from '../../core/LostPictures'
import type { Agent } from '../../core/Models'
import { AgentExport } from '../AgentTransfer'
import { ImageViewer, ServerPage } from '../Artifacts'
import { FullTucano } from '../More'
import { clearScreen, onScreen, type Piece } from './onScreen'

// Every place that offers a file to the phone's share options, down to what the phone answers (expo-sharing).
// The picture is required, not imported: only the phone's own bundler reads it.
vi.hoisted(() => {
  const { _extensions } = process.getBuiltinModule('node:module') as unknown as { _extensions: Record<string, () => void> }
  _extensions['.png'] = () => {}
})
const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown>, shown: true, available: async () => true, share: async (_: string): Promise<void> => {} }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({
  ...named('ActivityIndicator', 'FlatList', 'Pressable', 'ScrollView', 'Text', 'View'),
  AccessibilityInfo: { announceForAccessibility: () => {} },
  Animated: { View: 'View', Value: class {} },
  AppState: {}, BackHandler: {}, Keyboard: {}, Linking: {},
  PanResponder: { create: () => ({}) },
  PixelRatio: { get: () => 1 },
  Platform: { OS: 'android' },
  StyleSheet: { absoluteFill: {} },
  TurboModuleRegistry: {},
}))
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({}) }))
vi.mock('react-native-webview', () => ({ default: 'WebView' }))
vi.mock('expo-image', () => named('Image'))
vi.mock('expo-crypto', () => import('../../app/__tests__/phone'))
vi.mock('expo-file-system', () => import('../../app/__tests__/phone'))
vi.mock('expo-sharing', () => ({ isAvailableAsync: () => phone.available(), shareAsync: (uri: string) => phone.share(uri) }))
vi.mock('../../../modules/tucano-pin', () => ({ default: {} }))
vi.mock('../../app/Brand', () => ({}))
vi.mock('../../app/Help', () => ({}))
vi.mock('../../app/Links', () => ({}))
vi.mock('../../app/Nav', () => ({ useTabShown: () => phone.shown }))
vi.mock('../../app/Notifications', () => ({}))
vi.mock('../../app/PickedFile', () => ({}))
vi.mock('../../app/Secrets', () => ({ Secrets: { get: () => 'secret-token' } }))
vi.mock('../../app/Servers', () => ({ Servers: {} }))
vi.mock('../../app/Store', () => ({ Refusal: class {}, useStore: () => phone.store, useStoreRef: () => phone.store }))
vi.mock('../../ui/Components', () => named('AgentFace', 'PersonFace'))
vi.mock('../../ui/Design', () => ({ ...named('BigButton', 'GroupLabel', 'Icon', 'IconTile', 'SoftButton'), Icons: { AutoMirrored: { Rounded: {} } } }))
vi.mock('../../ui/L10n', () => ({ L10n: {}, t: (x: string) => x, tp: (x: string) => x }))
vi.mock('../../ui/Over', () => named('Over'))
// As the phone's: each sheet is a window of its own, and draws what didn't go through on top of itself.
vi.mock('../../ui/Scaffolds', async () => {
  const { createElement: h } = await import('react')
  const Banner = (): ReactNode => (phone.store.problem === null ? null : h('Text', { action: 'banner' }, phone.store.problem as string))
  return {
    ...named('BarAction', 'WholeTitle'),
    Sheet: (p: { children?: ReactNode }) => h('Over', p as object, p.children, h(Banner)),
    SheetOverlay: { _currentValue: Banner },
    useKeyboardHeight: () => 0,
  }
})
vi.mock('../../ui/Theme', () => ({ ...named('ThemeProvider'), alpha: () => '', body: () => ({}), display: () => ({}), useTheme: () => ({}) }))
vi.mock('../AgentEditor', () => ({}))
vi.mock('../Join', () => ({}))
vi.mock('../TeamKit', () => ({ ...named('FormColumn', 'FormError', 'FormSection', 'FormSheet', 'FormToggle', 'SmallButton') }))
vi.mock('../WebView', async (original) => ({ ...(await original<object>()), ...named('ServerWebView') }))
vi.mock('../YouForms', () => ({}))

const DID_NOT_OPEN = 'Não consegui abrir as opções de compartilhar. Tente de novo. Se continuar assim, feche o app na lista de apps recentes e abra de novo.'
const SERVER = { id: 's', name: 'Ana', origin: 'https://ana.example.com' }
const CSV = `${SERVER.origin}/artifact/a1/plan.csv`
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 40, 0, 0, 0, 30, 0xff, 0])

/** The name of each file the phone was asked to offer. */
let offered: string[]
/** The screen in front, drawn again at each look. */
let screen: ReactNode
const all = (): Piece[] => onScreen(screen)
const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
type Web = { onShown: (url: string) => void; onDownloaded: (file: unknown) => void }
const web = (): Web => all().find((p) => p.type === 'ServerWebView')!.props as unknown as Web
const button = (title: string): Piece['props'] => all().find((p) => p.type === 'BigButton' && p.props.title === title)!.props
/** What the person reads over the window they are in. */
const read = (): unknown[] => all().filter((p) => p.props.action === 'banner' && p.within.some((outer) => outer.type === 'Over')).map((p) => p.props.children)
const downloaded = (): File => new File({ path: 'cache/shared/1' } as File['folder'], 'plan.pdf')

/** Each place: opens it, and gives what the person's tap does there. */
const PLACES: Record<string, () => Promise<() => void>> = {
  'a picture in full': async () => {
    screen = createElement(ImageViewer, { path: 'artifact/a/sales.png', title: 'sales.png', onDismiss: () => {} })
    all()
    await settled()
    return () => all().find((p) => p.props.accessibilityLabel === 'Compartilhar')!.props.onPress!()
  },
  'a file of a conversation': async () => {
    screen = createElement(ServerPage, { url: CSV, onDismiss: () => {} })
    web().onShown(CSV)
    return () => all().find((p) => p.type === 'Over')!.props.onConfirm!()
  },
  'what a page downloaded': async () => {
    screen = createElement(ServerPage, { url: CSV, onDismiss: () => {} })
    return () => web().onDownloaded(downloaded())
  },
  'the file of agents': async () => {
    screen = createElement(AgentExport, { agent: { id: 'lia' } as Agent, onDismiss: () => {} })
    button('Preparar o arquivo').onClick!()
    await settled()
    return () => button('Compartilhar').onClick!()
  },
  'what the full page downloaded': async () => {
    screen = createElement(FullTucano, { server: SERVER as unknown as Server, onClose: () => {} })
    return () => web().onDownloaded(downloaded())
  },
}

/** expo-sharing's Android side: one request at a time, and one whose options didn't open is never let go of. */
function native(opens: () => Promise<void>): (uri: string) => Promise<void> {
  let pending = false
  return async (uri) => {
    if (pending) throw new Error('Another share request is being processed now.')
    pending = true
    offered.push(uri.split('/').at(-1)!)
    await opens()
    pending = false
  }
}
const no = async (): Promise<never> => { throw new Error('No Activity found to handle Intent') }

beforeEach(() => {
  clearScreen()
  disk.clear()
  offered = []
  phone.shown = true
  phone.available = async () => true
  phone.share = native(async () => {})
  phone.store = {
    server: SERVER,
    problem: null,
    phase: 'live',
    sessionVisit: 0,
    launch: (block: () => Promise<unknown>) => void block(),
    pictures: { get: () => null, put: () => {} },
    lostPictures: new LostPictures(),
    fetch: async () => PNG,
    bring: async () => PNG,
    exportsAgents: true,
    agents: [{ id: 'lia', handle: 'lia', name: 'Lia' }],
    request: async () => ({ text: '{}', agents: ['Lia'], skills: [], findings: [] }),
  }
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe.each(Object.keys(PLACES))('the share options for %s', (place) => {
  test.each<[string, () => void]>([
    ['this phone has none', () => { phone.available = async () => false }],
    ['the phone can’t say if it has any', () => { phone.available = no }],
    ['they fail to open', () => { phone.share = native(no) }],
  ])('say so over the screen, and not that the file failed, when %s', async (_, breaks) => {
    const share = await PLACES[place]!()
    breaks()
    share()
    await settled()
    expect(read()).toStrictEqual([DID_NOT_OPEN])
  })

  test('closed with nothing chosen, say nothing', async () => {
    const share = await PLACES[place]!()
    share()
    await settled()
    expect(offered).toHaveLength(1)
    expect([read(), phone.store.problem]).toStrictEqual([[], null])
  })

  test('say so at every try, also when the phone refuses the next ones for the first', async () => {
    const share = await PLACES[place]!()
    phone.share = native(no)
    for (const _ of [1, 2]) {
      phone.store.problem = null
      share()
      await settled()
      expect(read()).toStrictEqual([DID_NOT_OPEN])
    }
    expect(offered).toHaveLength(1)
  })

  test('open at the next tap, once the phone can', async () => {
    const share = await PLACES[place]!()
    phone.available = async () => false
    share()
    await settled()
    ;[phone.available, phone.store.problem] = [async () => true, null]
    share()
    await settled()
    expect([offered.length, phone.store.problem]).toStrictEqual([1, null])
  })
})

test.each<[string, string]>([
  ['a picture in full', 'Não consegui baixar o arquivo. Tente de novo.'],
  ['a file of a conversation', 'Não consegui baixar o arquivo. Tente de novo.'],
  ['the file of agents', 'Não consegui gerar o arquivo neste aparelho.'],
])('%s that this phone could not write says so, and no options open', async (place, said) => {
  const share = await PLACES[place]!()
  vi.spyOn(File.prototype, 'writeSync').mockImplementation(() => { throw new Error('no room') })
  share()
  await settled()
  expect([read(), offered]).toStrictEqual([[said], []])
})

describe.each(['what a page downloaded', 'what the full page downloaded'])('of %s', (place) => {
  test('twice, by a double tap in it, the options open once, and nothing is said', async () => {
    let close = (): void => {}
    phone.share = native(() => new Promise((done) => { close = done }))
    const share = await PLACES[place]!()
    share()
    share()
    await settled()
    close()
    await settled()
    expect([offered.length, phone.store.problem]).toStrictEqual([1, null])
    // Closed, the next one is offered.
    share()
    await settled()
    expect(offered).toHaveLength(2)
    close()
    await settled()
  })
})

describe.each(Object.keys(PLACES))('while sharing %s', (place) => {
  const leaves: [string, () => void][] = [
    ['the screen closed', () => { screen = null }],
    ['another tab covers it', () => { phone.shown = false }],
    ['another tab covers it and the person comes back', () => { phone.shown = false; all(); phone.shown = true }],
    ['the session changed', () => { phone.store.sessionVisit = 1 }],
  ]

  test.each(leaves)('a late failure says nothing after %s', async (_, leave) => {
    const pending = Promise.withResolvers<void>()
    phone.share = native(() => pending.promise)
    const share = await PLACES[place]!()
    share()
    await settled()
    leave()
    all()
    pending.reject(new Error('No Activity found to handle Intent'))
    await settled()
    expect([offered.length, phone.store.problem]).toStrictEqual([1, null])
  })

  test.each(leaves)('availability opens nothing after %s', async (_, leave) => {
    const pending = Promise.withResolvers<boolean>()
    phone.available = () => pending.promise
    const share = await PLACES[place]!()
    share()
    await settled()
    leave()
    all()
    pending.resolve(true)
    await settled()
    expect([offered, phone.store.problem]).toStrictEqual([[], null])
  })
})

test('a file that comes to the full page after it was closed opens nothing, and nothing is said', async () => {
  await PLACES['what the full page downloaded']!()
  const { onDownloaded } = web()
  screen = null
  all()
  onDownloaded(downloaded())
  await settled()
  expect([offered, phone.store.problem]).toStrictEqual([[], null])
})
