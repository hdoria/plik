import { createElement } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { disk } from '../../app/__tests__/phone'
import type { Server } from '../../app/Servers'
import { ServerWebView } from '../WebView'
import { clearScreen, onScreen } from './onScreen'

type Take = (url: string, disposition: string | null, mime: string | null) => void
const phone = vi.hoisted(() => ({ take: null as Take | null, answer: { status: 200, bytes: new Uint8Array() } }))
vi.stubGlobal('__DEV__', false)
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({ AppState: { addEventListener: () => ({ remove: () => {} }) }, BackHandler: {}, Linking: {}, Platform: { OS: 'android' }, TurboModuleRegistry: {}, View: 'View' }))
vi.mock('react-native-webview', () => ({ default: 'WebView' }))
vi.mock('expo-crypto', () => import('../../app/__tests__/phone'))
vi.mock('expo-file-system', () => import('../../app/__tests__/phone'))
vi.mock('expo-sharing', () => ({}))
vi.mock('../../app/Secrets', () => ({ Secrets: {} }))
vi.mock('../../app/Servers', () => ({ Servers: {} }))
vi.mock('../../core/Http', () => ({ Http: { default: { request: async () => phone.answer } } }))
vi.mock('../../ui/Design', () => ({ Icons: {} }))
vi.mock('../../ui/L10n', () => ({ t: (x: string) => x }))
vi.mock('../YouForms', () => ({}))
vi.mock('../../../modules/tucano-pin', () => ({
  default: {},
  takeDownloads: async (_: unknown, take: Take) => {
    phone.take = take
    return () => {}
  },
}))

const FILE = 'https://ana.example.com/artifact/a1/plan.pdf'
let shown: (string | null)[]
/** Each file offered, with what it had at that moment. */
let offered: [name: string, bytes: unknown][]

const view = () =>
  onScreen(
    createElement(ServerWebView, {
      server: { origin: 'https://ana.example.com', pin: null } as Server,
      token: 'secret-token',
      start: FILE,
      onShown: (url) => shown.push(url),
      onDownloaded: (file) => offered.push([file.name, disk.get((file as unknown as { path: string }).path)]),
    }),
  ).find((p) => p.type === 'WebView')!.props as unknown as { onLoadStart: (e: { nativeEvent: { url: string } }) => void }
const goes = (url: string): void => view().onLoadStart({ nativeEvent: { url } })
const downloads = async (): Promise<void> => {
  phone.take!(FILE, null, 'application/pdf')
  await new Promise((done) => setTimeout(done))
}

beforeEach(() => {
  clearScreen()
  disk.clear()
  shown = []
  offered = []
  phone.answer = { status: 200, bytes: Uint8Array.of(0x25, 0, 0xff) }
  view()
})

test('says the page it went to, and not the empty one it starts on', () => {
  goes('about:blank')
  expect(shown).toStrictEqual([])
  goes(FILE)
  expect(shown).toStrictEqual([FILE])
})

test('a file in place of the first page is offered whole, once, and is then what it shows', async () => {
  await downloads()
  expect(offered).toStrictEqual([['plan.pdf', phone.answer.bytes]])
  expect(shown).toStrictEqual([FILE])
})

test('a file that did not come is not offered, and can still be asked for', async () => {
  phone.answer = { status: 404, bytes: new Uint8Array() }
  await downloads()
  expect(offered).toStrictEqual([])
  expect(shown).toStrictEqual([FILE])
})

test('a file downloaded from a page leaves that page as what it shows', async () => {
  goes('https://ana.example.com/doc/d1')
  await downloads()
  expect(offered).toHaveLength(1)
  expect(shown).toStrictEqual(['https://ana.example.com/doc/d1'])
})
