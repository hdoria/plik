import { runInNewContext } from 'node:vm'
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { File, disk } from '../../app/__tests__/phone'
import type { Server } from '../../app/Servers'
import { MOST, PIECE } from '../../core/PageMade'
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
type Asked = { url: string; headers?: Record<string, string>; credentials?: string; redirect?: string }
type Said = { name: unknown; size: unknown; data: unknown }
/** What a page has for the app that asks: its address, and the files it made by itself. */
type Made = { location: { origin: string }; tucanoFile?: (address: string, from: number, most: number) => Said | null | undefined }
const phone = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  shown: true,
  /** Each page there is, by what it was given to hand its downloads to: the one in front is the last. */
  pages: [] as Take[],
  asked: [] as (Asked & { brings: (a: Answer) => void; fails: (e: unknown) => void })[],
  /** The page in front, for what the app asks of it, and each thing that was asked. Null: the phone finds none there. */
  page: null as Made | null,
  questions: [] as string[],
  /** What comes before each answer of the page's. */
  before: async (): Promise<void> => {},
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
vi.mock('expo-clipboard', () => ({}))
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
  // As the phone's WebView: what the expression is worth in the page there is then, as JSON, and null when it throws.
  askPage: async (_: unknown, expression: string) => {
    phone.questions.push(expression)
    await phone.before()
    if (phone.page === null) return null
    try {
      return JSON.stringify(runInNewContext(expression, { ...phone.page })) ?? 'null'
    } catch {
      return 'null'
    }
  },
}))
vi.mock('../../core/Http', () => ({
  Http: { default: { request: (req: Asked) => new Promise((brings, fails) => phone.asked.push({ ...req, brings, fails })) } },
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
const TOO_BIG = 'Este arquivo é grande demais para baixar pelo app. Baixe pelo navegador.'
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

/** How whoever asked for a file stops being there for it. */
const leaves: [string, () => void][] = [
  ['the screen is gone', () => { screen = null }],
  ['another tab covers it', () => { phone.shown = false }],
  ['the person signed out', () => { phone.store.phase = 'signedOut' }],
  ['the session changed', () => { phone.store.sessionVisit = 1 }],
]

beforeEach(() => {
  clearScreen()
  disk.clear()
  offered = []
  Object.assign(phone, { shown: true, pages: [], asked: [], page: null, questions: [], before: async () => {} })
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

/** The page of the server's with files it made: each name, or answer, by its address. */
const madeIn = (files: Record<string, { name: unknown; bytes: Uint8Array }>, origin = SERVER.origin): void => {
  phone.page = {
    location: { origin },
    tucanoFile: (address, from, most) => {
      const file = files[address]
      return file ? { name: file.name, size: file.bytes.length, data: Buffer.from(file.bytes.subarray(from, from + most)).toString('base64') } : null
    },
  }
}
const MADE = `blob:${SERVER.origin}/5b0f`
const SKILL = { name: 'SKILL.md', bytes: new TextEncoder().encode('# Olá\n') }
/** One that comes in three pieces, the last one short. */
const LONG = { name: 'Relatório de março.pdf', bytes: Uint8Array.from({ length: 2 * PIECE + 100 }, (_, i) => i % 251) }

describe.each(Object.keys(PLACES))('a file the page itself made, from %s', (place) => {
  beforeEach(() => PLACES[place]!())

  test.each([SKILL, LONG, { name: 'vazio.txt', bytes: new Uint8Array() }])('is offered whole, with its name ($name), without asking the network', async (file) => {
    madeIn({ [MADE]: file })
    tap(MADE)
    await settled()
    expect([read(), names(), phone.asked]).toStrictEqual([null, [file.name], []])
    expect(Buffer.compare(offered[0]!.bytes as Uint8Array, file.bytes)).toBe(0)
  })

  test.each(leaves)('nothing opens and nothing is said once %s while the page answers', async (_, leave) => {
    for (const files of [{ [MADE]: LONG }, {}]) {
      await PLACES[place]!()
      madeIn(files)
      let answers = (): void => {}
      phone.before = () => new Promise((done) => { answers = done })
      tap(MADE)
      leave()
      await settled()
      phone.before = async () => {}
      answers()
      await settled()
      await settled()
      expect([phone.store.problem, names(), kept()]).toStrictEqual([null, [], []])
      screen = null
      await settled()
      Object.assign(phone, { shown: true })
      Object.assign(phone.store, { phase: 'live', sessionVisit: 0 })
    }
  })

  test('tapped twice it is one, though the page made it twice; another one is another', async () => {
    const other = { name: 'SKILL.md', bytes: new TextEncoder().encode('# Oi') }
    madeIn({ [MADE]: SKILL, [`${MADE}2`]: SKILL, [`${MADE}3`]: other })
    tap(MADE)
    tap(`${MADE}2`)
    await settled()
    tap(`${MADE}2`)
    tap(`${MADE}3`)
    await settled()
    offered[0]!.close()
    await settled()
    expect(offered.map(({ bytes }) => new TextDecoder().decode(bytes as Uint8Array))).toStrictEqual(['# Olá\n', '# Oi'])
    offered[1]!.close()
    await settled()
    tap(MADE)
    await settled()
    expect(names()).toHaveLength(3)
  })
})

describe('what a page says it made', () => {
  beforeEach(() => PLACES['the full page']!())

  // No page but the server's own hands a file over, whatever it answers.
  test.each([
    ['an agent’s page', 'https://5173-ana.example.com'],
    ['a site', 'https://files.example.net'],
    ['a name that starts as the server’s', `${SERVER.origin}.example.net`],
    ['another port', `${SERVER.origin}:8443`],
    ['no encryption', 'http://ana.example.com'],
    ['a page shut in a box', 'null'],
  ])('is not taken from %s, and the page is not even asked', async (_, origin) => {
    madeIn({ [`blob:${origin}/5b0f`]: SKILL }, origin)
    tap(`blob:${origin}/5b0f`)
    await settled()
    expect([read(), names(), phone.questions, phone.asked]).toStrictEqual([FAILED, [], [], []])
  })

  test.each(['https://5173-ana.example.com', 'https://files.example.net'])('is not taken from the page that took the place of the one that made it (%s)', async (origin) => {
    madeIn({ [MADE]: SKILL }, origin)
    tap(MADE)
    await settled()
    expect([read(), names(), kept()]).toStrictEqual([FAILED, [], []])
  })

  test('nor the rest of it, when that one comes in the middle', async () => {
    madeIn({ [MADE]: LONG })
    phone.before = async () => {
      if (phone.questions.length === 2) madeIn({ [MADE]: LONG }, 'https://files.example.net')
    }
    tap(MADE)
    await settled()
    await settled()
    expect([phone.questions.length, read(), names(), kept()]).toStrictEqual([2, FAILED, [], []])
  })

  test.each<[string, Partial<Said>]>([
    ['less than there should be', { data: 'YWJj' }],
    ['more than there should be', { data: 'A'.repeat((PIECE / 3) * 4 + 4) }],
    ['of a file of another size', { size: 2 * PIECE }],
  ])('a second piece with %s leaves it without the file', async (_, wrong) => {
    const piece = { name: 'a.bin', size: 2 * PIECE + 3, data: 'A'.repeat((PIECE / 3) * 4) }
    phone.page = { location: { origin: SERVER.origin }, tucanoFile: (_address, from) => ({ ...piece, ...(from === 2 * PIECE && { data: 'YWJj' }), ...(from === PIECE && wrong) }) }
    tap(MADE)
    await settled()
    await settled()
    expect([phone.questions.length, read(), names(), kept()]).toStrictEqual([2, FAILED, [], []])
  })

  test('one too big says so, and no more of it is asked for', async () => {
    const big = (size: number): void => {
      phone.page = { location: { origin: SERVER.origin }, tucanoFile: () => ({ name: 'a.pdf', size, data: 'A'.repeat((PIECE / 3) * 4) }) }
    }
    big(MOST + 1)
    tap(MADE)
    await settled()
    expect([read(), names(), phone.questions.length, kept()]).toStrictEqual([TOO_BIG, [], 1, []])
  })

  const answers = (one: Partial<Said> | null): void => {
    phone.page = { location: { origin: SERVER.origin }, tucanoFile: () => one && { name: 'a.txt', size: 3, data: 'YWJj', ...one } }
  }
  test('an answer as it should be is the file', async () => {
    answers({})
    tap(MADE)
    await settled()
    expect(offered).toMatchObject([{ name: 'a.txt', bytes: Uint8Array.of(97, 98, 99) }])
  })
  test.each<[string, Partial<Said> | null]>([
    ['it has no such file', null],
    ['a name that is none', { name: 7 }],
    ['a size that is none', { size: '3' }],
    ['less than nothing', { size: -3, data: '' }],
    ['half a byte', { size: 2.5 }],
    ['less than it says there is', { size: 4 }],
    ['more than it says there is', { size: 2 }],
    ['no text', { data: null }],
    ['what no base64 has', { data: 'YW*j' }],
    ['an end in the middle', { data: 'YQ==' }],
  ])('with %s, it did not come', async (_, one) => {
    answers(one)
    tap(MADE)
    await settled()
    expect([read(), names(), kept()]).toStrictEqual([FAILED, [], []])
  })
  test.each<[string, Made | null]>([
    ['a server from before this', { location: { origin: SERVER.origin } }],
    ['a page that fails', { location: { origin: SERVER.origin }, tucanoFile: () => { throw new Error('no') } }],
    ['no page there any more', null],
  ])('with %s, it did not come', async (_, page) => {
    phone.page = page
    tap(MADE)
    await settled()
    expect([read(), names(), phone.asked]).toStrictEqual([FAILED, [], []])
  })

  test('a page that never answers is not waited for forever', async () => {
    vi.useFakeTimers()
    try {
      phone.before = () => new Promise(() => {})
      tap(MADE)
      await vi.advanceTimersByTimeAsync(29_000)
      expect(phone.store.problem).toBeNull()
      await vi.advanceTimersByTimeAsync(2_000)
      expect(phone.store.problem).toBe(FAILED)
    } finally {
      vi.useRealTimers()
    }
  })

  test('one this phone could not write whole leaves nothing behind', async () => {
    madeIn({ [MADE]: LONG })
    const write = File.prototype.writeSync
    let pieces = 0
    vi.spyOn(File.prototype, 'writeSync').mockImplementation(function (this: File, ...piece) {
      if (++pieces === 2) throw new Error('no room')
      write.apply(this, piece)
    })
    tap(MADE)
    await settled()
    await settled()
    expect([pieces, read(), names(), kept()]).toStrictEqual([2, FAILED, [], []])
  })

  test.each([
    ['../../../shared/a.md', '.._.._.._shared_a.md'],
    ['/etc/hosts', '_etc_hosts'],
    ['..', 'file'],
    ['.', 'file'],
    ['', 'file'],
    [`${'é'.repeat(200)}.pdf`, `${'é'.repeat(125)}.pdf`],
  ])('its name stays inside its folder: %s', async (name, as) => {
    madeIn({ [MADE]: { ...SKILL, name } })
    tap(MADE)
    await settled()
    expect(names()).toStrictEqual([as])
    expect([...disk.keys()]).toStrictEqual([expect.stringMatching(/^cache\/agent-export\/[\w-]{36}\/[^/]+$/)])
  })
})

describe('the sign-in that goes with a file the phone fetches', () => {
  beforeEach(() => PLACES['a page']!())
  const KEY = 'secret-token'

  test('of an agent’s page is that address’s own, never the person’s key, and stays there', async () => {
    tap('https://5173-ana.example.com/report.pdf')
    const { url, headers, credentials, redirect } = phone.asked[0]!
    expect({ url, headers, credentials, redirect }).toStrictEqual({ url: 'https://5173-ana.example.com/report.pdf', headers: undefined, credentials: undefined, redirect: 'manual' })
    await comes(WHOLE)
    expect([read(), names()]).toStrictEqual([null, ['report.pdf']])
  })

  test('at the server is the key, and no cookie of the phone’s', () => {
    tap()
    expect(phone.asked[0]).toMatchObject({ headers: { Cookie: `tucano=${KEY}` }, credentials: 'omit', redirect: 'manual' })
  })

  test.each([
    ['any other site', 'https://files.example.net/report.pdf'],
    ['what answers at another port of an agent’s page', 'https://5173-ana.example.com:8443/report.pdf'],
    ['an agent’s page with no encryption', 'http://5173-ana.example.com/report.pdf'],
    ['a name that ends as an agent’s page does', 'https://5173-ana.example.com.example.net/report.pdf'],
    ['another server’s', 'https://5173-bia.example.com/report.pdf'],
  ])('is none for %s', (_, url) => {
    tap(url)
    expect(phone.asked[0]).toMatchObject({ credentials: 'omit' })
    expect(phone.asked[0]!.headers).toBeUndefined()
  })
})

test('a file written in its own address is offered without asking anyone', async () => {
  await PLACES['a page']!()
  tap('data:text/plain,ol%C3%A1')
  await settled()
  expect(phone.asked).toStrictEqual([])
  expect(offered).toMatchObject([{ bytes: 'olá' }])
})
