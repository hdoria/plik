import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { File, disk } from '../../app/__tests__/phone'
import type { Server } from '../../app/Servers'
import { ServerPage } from '../Artifacts'
import { FullTucano } from '../More'
import { clearScreen, onScreen, type Piece } from './onScreen'

// What a page of the server's downloads, from what the phone's WebView hands over to the share options it opens. Only the
// phone and the server are invented.
// The picture is required, not imported: only the phone's own bundler reads it.
vi.hoisted(() => {
  const { _extensions } = process.getBuiltinModule('node:module') as unknown as { _extensions: Record<string, () => void> }
  _extensions['.png'] = () => {}
})
type Take = (url: string, disposition: string | null, mime: string | null) => void
type Answer = { status: number; bytes: Uint8Array }
const phone = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  shown: true,
  /** Each page there is, by what it was given to hand its downloads to: the one in front is the last. */
  pages: [] as Take[],
  asked: [] as { url: string; brings: (a: Answer) => void; fails: (e: unknown) => void }[],
  share: async (_: string): Promise<void> => {},
  /** What the button over the page asked for. */
  brings: (_: Uint8Array): void => {},
}))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
vi.stubGlobal('__DEV__', false)
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({
  ...named('ActivityIndicator', 'Pressable', 'ScrollView', 'Text', 'View'),
  Animated: { View: 'View', Value: class {} },
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  BackHandler: {}, Keyboard: {}, Linking: {}, PanResponder: {},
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
vi.mock('expo-sharing', () => ({ isAvailableAsync: async () => true, shareAsync: (uri: string) => phone.share(uri) }))
vi.mock('../../../modules/tucano-pin', () => ({
  default: {},
  takeDownloads: async (_: unknown, take: Take) => {
    phone.pages.push(take)
    return () => void phone.pages.splice(phone.pages.indexOf(take), 1)
  },
}))
vi.mock('../../core/Http', () => ({
  Http: { default: { request: ({ url }: { url: string }) => new Promise((brings, fails) => phone.asked.push({ url, brings, fails })) } },
}))
vi.mock('../../app/Brand', () => ({}))
vi.mock('../../app/Help', () => ({}))
vi.mock('../../app/Links', () => ({}))
vi.mock('../../app/Nav', () => ({ useTabShown: () => phone.shown }))
vi.mock('../../app/Notifications', () => ({}))
vi.mock('../../app/Secrets', () => ({ Secrets: { get: () => 'secret-token' } }))
vi.mock('../../app/Servers', () => ({ Servers: {} }))
vi.mock('../../app/Store', () => ({ useStore: () => phone.store, useStoreRef: () => phone.store }))
vi.mock('../../ui/Components', () => named('PersonFace'))
vi.mock('../../ui/Design', () => ({ ...named('GroupLabel', 'Icon', 'IconTile'), Icons: { AutoMirrored: { Rounded: {} } } }))
vi.mock('../../ui/L10n', () => ({ L10n: {}, t: (x: string) => x }))
vi.mock('../../ui/Over', () => named('Over'))
// As the phone's: each sheet is a window of its own, and draws what didn't go through on top of itself.
vi.mock('../../ui/Scaffolds', async () => {
  const { createElement: h } = await import('react')
  const Banner = (): ReactNode => (phone.store.problem === null ? null : h('Text', { action: 'banner' }, phone.store.problem as string))
  return {
    ...named('BarAction'),
    Sheet: (p: { children?: ReactNode }) => h('Over', { ...p, action: 'sheet' } as object, p.children, h(Banner)),
    SheetOverlay: { _currentValue: Banner },
    useKeyboardHeight: () => 0,
  }
})
vi.mock('../../ui/Theme', () => ({ ...named('ThemeProvider'), alpha: () => '', body: () => ({}), display: () => ({}), useTheme: () => ({}) }))
vi.mock('../Join', () => ({}))
vi.mock('../YouForms', () => ({}))

const OFFLINE = 'Sem conexão com o seu servidor.'
const SIGN_IN = 'Entre de novo para baixar este arquivo.'
const GONE = 'Este arquivo não está mais disponível para você.'
const FAILED = 'Não consegui baixar o arquivo. Tente de novo.'
const DID_NOT_OPEN = 'Não consegui abrir as opções de compartilhar. Tente de novo. Se continuar assim, feche o app na lista de apps recentes e abra de novo.'
const SERVER = { id: 's', name: 'Ana', origin: 'https://ana.example.com', pin: null }
const PAGE = `${SERVER.origin}/doc/d1`
const PLAN = `${SERVER.origin}/artifact/a1/plan.pdf?download=1`
const NOTES = `${SERVER.origin}/artifact/b2/notes.txt?download=1`
const WHOLE: Answer = { status: 200, bytes: Uint8Array.of(0x25, 0, 0xff) }

/** The screen in front, drawn again at each look. */
let screen: ReactNode
/** Each file the phone was asked to offer, with what it had then, and what puts its options away. */
let offered: { name: string; bytes: unknown; close: () => void; fails: () => void }[]
const names = (): string[] => offered.map(({ name }) => name)
/** What is left on the phone. */
const kept = (): string[] => [...disk.keys()].map((path) => path.split('/').at(-1)!)
const all = (): Piece[] => onScreen(screen)
const settled = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) {
    all()
    await new Promise((done) => setTimeout(done))
  }
}
/** A tap in the page in front that asks for a file. */
const tap = (url = PLAN): void => phone.pages.at(-1)!(url, null, null)
const comes = async (answer: Answer | 'no network', which = phone.asked.length - 1): Promise<void> => {
  const { brings, fails } = phone.asked[which]!
  if (answer === 'no network') fails(new Error('network'))
  else brings(answer)
  await settled()
}
/** What the person reads over the window in front. */
const read = (): unknown => {
  const drawn = all()
  const front = drawn.filter((p) => p.type === 'Over').at(-1)
  return drawn.find((p) => p.props.action === 'banner' && p.within.at(-1) === front)?.props.children ?? null
}
const sheet = () => all().find((p) => p.props.action === 'sheet')!.props as Piece['props'] & { onClosing?: () => void }

/** Each place with a page of the server's in it. */
const PLACES: Record<string, () => Promise<void>> = {
  'a page': async () => {
    screen = createElement(ServerPage, { url: PAGE, onDismiss: () => { screen = null } })
    await settled()
  },
  'the full page': async () => {
    screen = createElement(FullTucano, { server: SERVER as unknown as Server, onClose: () => { screen = null } })
    await settled()
  },
  'a preview over the full page': async () => {
    await PLACES['the full page']!()
    const { onOpenWindow } = all().find((p) => p.type === 'WebView')!.props as unknown as { onOpenWindow: (e: unknown) => void }
    onOpenWindow({ nativeEvent: { targetUrl: PAGE } })
    await settled()
    expect(phone.pages).toHaveLength(2)
  },
}

beforeEach(() => {
  clearScreen()
  disk.clear()
  offered = []
  Object.assign(phone, { shown: true, pages: [], asked: [] })
  // expo-sharing's Android side: one request at a time, and one whose options didn't open is never let go of.
  let pending = false
  phone.share = (uri) => {
    if (pending) return Promise.reject(new Error('Another share request is being processed now.'))
    pending = true
    return new Promise((done, fails) => {
      const path = uri.replace('file:///', '')
      offered.push({
        name: path.split('/').at(-1)!,
        bytes: disk.get(path),
        close: () => { pending = false; done() },
        fails: () => fails(new Error('No Activity found to handle Intent')),
      })
    })
  }
  phone.store = {
    server: SERVER,
    problem: null,
    phase: 'live',
    sessionVisit: 0,
    launch: (block: () => Promise<unknown>) => void block(),
    bring: () => new Promise((brings) => { phone.brings = brings }),
  }
})
afterEach(async () => {
  vi.restoreAllMocks()
  // The options are of the whole app: none stays up for the next test.
  for (let i = 0; i < offered.length; i++) {
    offered[i]!.close()
    await settled()
  }
  screen = null
  await settled()
})

describe.each(Object.keys(PLACES))('from %s', (place) => {
  beforeEach(() => PLACES[place]!())

  test('a file is offered as it came, and nothing is said', async () => {
    tap()
    await comes(WHOLE)
    expect(offered).toMatchObject([{ name: 'plan.pdf', bytes: WHOLE.bytes }])
    expect(read()).toBeNull()
  })

  test.each<[Answer['status'] | 'no network', string]>([
    ['no network', OFFLINE],
    [401, SIGN_IN],
    [403, GONE],
    [404, GONE],
    [410, GONE],
    [302, FAILED],
    [500, FAILED],
  ])('one that did not come (%s) says why over the screen, and what the server said is not offered as if it were the file', async (no, said) => {
    tap()
    await comes(no === 'no network' ? no : { status: no, bytes: Uint8Array.of(0x6e, 0x6f) })
    expect([read(), names(), [...disk]]).toStrictEqual([said, [], []])
    // Asked for again, it comes.
    phone.store.problem = null
    tap()
    await comes(WHOLE)
    expect([read(), names()]).toStrictEqual([null, ['plan.pdf']])
  })

  test.each([401, 404, 'no network'] as const)('one of another address (%s) says only that it did not come: that is not the server’s word', async (no) => {
    tap('https://files.example.net/plan.pdf')
    await comes(no === 'no network' ? no : { status: no, bytes: new Uint8Array() })
    expect([read(), names()]).toStrictEqual([FAILED, []])
  })

  test('one this phone could not write says so, and leaves nothing behind', async () => {
    vi.spyOn(File.prototype, 'writeSync').mockImplementation(function (this: File) {
      disk.set(this.path, 'half')
      throw new Error('no room')
    })
    tap()
    await comes(WHOLE)
    expect([read(), names(), [...disk]]).toStrictEqual([FAILED, [], []])
  })

  test('two asked for together are offered one after the other', async () => {
    tap(PLAN)
    tap(NOTES)
    await comes(WHOLE, 1)
    await comes(WHOLE, 0)
    expect(names()).toStrictEqual(['notes.txt'])
    offered[0]!.close()
    await settled()
    expect([names(), read()]).toStrictEqual([['notes.txt', 'plan.pdf'], null])
  })

  test('tapped twice it is one file, on its way or with its options up, and another once they close', async () => {
    tap()
    tap()
    expect(phone.asked).toHaveLength(1)
    await comes(WHOLE)
    tap()
    await settled()
    offered[0]!.close()
    await settled()
    expect([phone.asked.length, names(), read()]).toStrictEqual([1, ['plan.pdf'], null])
    tap()
    await comes(WHOLE)
    expect(names()).toStrictEqual(['plan.pdf', 'plan.pdf'])
  })

  test('one that did not come while the options of another are up says so once they close', async () => {
    tap(PLAN)
    tap(NOTES)
    await comes(WHOLE, 0)
    await comes({ status: 404, bytes: new Uint8Array() }, 1)
    expect(read()).toBeNull()
    offered[0]!.close()
    await settled()
    expect([read(), names()]).toStrictEqual([GONE, ['plan.pdf']])
  })

  test('options that do not open say so once, whatever was waiting for them', async () => {
    const said: unknown[] = []
    Object.defineProperty(phone.store, 'problem', { get: () => said.at(-1) ?? null, set: (no) => said.push(no) })
    for (const url of [PLAN, NOTES, `${SERVER.origin}/artifact/c3/sales.csv`]) tap(url)
    for (const which of [0, 1, 2]) await comes(WHOLE, which)
    offered[0]!.fails()
    await settled()
    expect([said, names(), kept()]).toStrictEqual([[DID_NOT_OPEN], ['plan.pdf'], ['plan.pdf']])
  })

  const leaves: [string, () => void][] = [
    ['the screen is gone', () => { screen = null }],
    ['another tab covers it', () => { phone.shown = false }],
    ['the person signed out', () => { phone.store.phase = 'signedOut' }],
    ['the session changed', () => { phone.store.sessionVisit = 1 }],
  ]
  test.each(leaves)('nothing opens and nothing is said once %s', async (_, leave) => {
    for (const end of [WHOLE, 'no network', { status: 404, bytes: new Uint8Array() }] as const) {
      await PLACES[place]!()
      tap()
      leave()
      await settled()
      await comes(end)
      expect([phone.store.problem, names(), kept()]).toStrictEqual([null, [], []])
      screen = null
      await settled()
      Object.assign(phone, { shown: true })
      Object.assign(phone.store, { phase: 'live', sessionVisit: 0 })
    }
  })

  test.each(leaves)('what waited for its turn does not open once %s', async (_, leave) => {
    tap(PLAN)
    tap(NOTES)
    await comes(WHOLE, 0)
    await comes(WHOLE, 1)
    leave()
    await settled()
    offered[0]!.close()
    await settled()
    expect([names(), phone.store.problem, kept()]).toStrictEqual([['plan.pdf'], null, ['plan.pdf']])
  })

  test('asked for again by whoever came back to the page, it is for them', async () => {
    tap()
    phone.shown = false
    await settled()
    phone.shown = true
    await settled()
    tap()
    await comes(WHOLE, 0)
    expect([phone.asked.length, names()]).toStrictEqual([1, ['plan.pdf']])
  })
})

test('a preview put away in the middle opens nothing and says nothing over the full page', async () => {
  for (const end of [WHOLE, 'no network'] as const) {
    await PLACES['a preview over the full page']!()
    tap()
    sheet().onClosing?.()
    await comes(end)
    sheet().onDismiss!()
    await settled()
    expect([phone.pages.length, phone.store.problem, names(), kept()]).toStrictEqual([1, null, [], []])
    screen = null
    await settled()
  }
})

test('what the button over the page brought waits for its turn too', async () => {
  await PLACES['a page']!()
  const { onLoadStart } = all().find((p) => p.type === 'WebView')!.props as unknown as { onLoadStart: (e: unknown) => void }
  onLoadStart({ nativeEvent: { url: `${SERVER.origin}/artifact/a1/plan.pdf` } })
  await settled()
  sheet().onConfirm!()
  tap(NOTES)
  await comes(WHOLE)
  phone.brings(WHOLE.bytes)
  await settled()
  expect(names()).toStrictEqual(['notes.txt'])
  offered[0]!.close()
  await settled()
  expect([names(), read()]).toStrictEqual([['notes.txt', 'plan.pdf'], null])
})

test('a file the page itself made, which the phone cannot fetch, is not said to be the connection', async () => {
  await PLACES['the full page']!()
  tap(`blob:${SERVER.origin}/5b0f`)
  await comes('no network')
  expect([read(), names()]).toStrictEqual([FAILED, []])
})

test('a file written in its own address is offered without asking anyone', async () => {
  await PLACES['a page']!()
  tap('data:text/plain,ol%C3%A1')
  await settled()
  expect(phone.asked).toStrictEqual([])
  expect(offered).toMatchObject([{ bytes: 'olá' }])
})
