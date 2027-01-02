import { createElement } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Server } from '../../app/Servers'
import { ServerWebView } from '../WebView'
import { clearScreen, onScreen, type Piece } from './onScreen'

/** The system ends the page of the server's that is open. Only the phone is invented. */
type Take = (url: string, disposition: string | null, mime: string | null) => void
const phone = vi.hoisted(() => ({
  /** What was done to get a page there, in order. */
  did: [] as string[],
  now: 0,
  app: 'active',
  back: new Set<(state: string) => void>(),
  presses: [] as (() => boolean)[],
  key: 'first-key' as string | null,
  cookies: true,
  take: null as Take | null,
  fetched: [] as unknown[],
}))
vi.stubGlobal('__DEV__', false)
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({
  AppState: {
    get currentState() { return phone.app },
    addEventListener: (_: string, back: (state: string) => void) => {
      phone.back.add(back)
      return { remove: () => phone.back.delete(back) }
    },
  },
  BackHandler: {
    addEventListener: (_: string, press: () => boolean) => {
      phone.presses.push(press)
      return { remove: () => phone.presses.splice(phone.presses.indexOf(press), 1) }
    },
  },
  Linking: {},
  Platform: { OS: 'android' },
  TurboModuleRegistry: {},
  View: 'View',
}))
vi.mock('react-native-webview', () => ({ default: 'WebView' }))
vi.mock('expo-crypto', () => import('../../app/__tests__/phone'))
vi.mock('expo-file-system', () => import('../../app/__tests__/phone'))
vi.mock('expo-sharing', () => ({}))
vi.mock('../../app/Secrets', () => ({ Secrets: { get: () => phone.key } }))
vi.mock('../../app/Servers', () => ({ Servers: {} }))
vi.mock('../../core/Http', () => ({ Http: { default: { request: async ({ credentials, headers, redirect }: { credentials?: unknown; headers?: unknown; redirect?: unknown }) => { phone.fetched.push({ credentials, headers, redirect }); return { status: 200, bytes: new Uint8Array() } } } } }))
vi.mock('../../ui/Design', () => ({ Icons: {} }))
vi.mock('../../ui/L10n', () => ({ t: (x: string) => x }))
vi.mock('../YouForms', () => ({ YouUnavailable: 'YouUnavailable' }))
vi.mock('../../../modules/tucano-pin', () => ({
  default: {
    get hasNativeCookies() { return phone.cookies },
    setCookie: async (url: string, cookie: string) => { phone.did.push(`${cookie.split(';')[0]} for ${url}`); return true },
  },
  pinWebView: async () => { phone.did.push('certificate'); return true },
  takeDownloads: async (_: unknown, take: Take) => {
    phone.did.push('downloads')
    phone.take = take
    return () => { phone.take = null }
  },
}))

const SERVER = 'https://ana.example.com'
const DOC = `${SERVER}/doc/d1`
const CLOSED = 'Esta página fechou e não voltou sozinha.'
const event = (url: string) => ({ nativeEvent: { url } })
interface Web {
  source?: { uri?: string; html?: string }
  onLoadStart: (e: ReturnType<typeof event>) => void
  onNavigationStateChange: (n: { canGoBack: boolean }) => void
  onRenderProcessGone: () => void
}

let start: string | null
let pin: string | null
let shown: (string | null)[]
let offered: string[]

const all = (): Piece[] =>
  onScreen(
    createElement(ServerWebView, {
      server: { id: 's', origin: SERVER, pin } as unknown as Server,
      token: 'first-key',
      start,
      onShown: (url) => shown.push(url),
      onDownloaded: (came) => { if ('file' in came) offered.push(came.file.name) },
    }),
  )
const web = (): Web | undefined => all().find((p) => p.type === 'WebView')?.props as unknown as Web | undefined
const notice = () => all().find((p) => p.type === 'YouUnavailable')?.props as unknown as { title: string; action: string; onAction: () => void } | undefined
const settled = async (): Promise<void> => {
  all()
  for (let i = 0; i < 3; i++) await new Promise((done) => setTimeout(done))
}
/** The address the page there was opened at. */
const at = async (): Promise<string | undefined> => {
  await settled()
  return web()?.source?.uri
}
const shows = (url: string): void => web()!.onLoadStart(event(url))
const after = (seconds: number): void => { phone.now += seconds * 1000 }
const ends = (): void => web()!.onRenderProcessGone()
const goes = (state: 'active' | 'background'): void => {
  phone.app = state
  for (const back of [...phone.back]) back(state)
}

beforeEach(async () => {
  Object.assign(phone, { now: 0, app: 'active', key: 'first-key', cookies: true, take: null, fetched: [] })
  start = DOC
  pin = null
  shown = []
  offered = []
  vi.spyOn(performance, 'now').mockImplementation(() => phone.now)
  await settled()
  phone.did = []
})
afterEach(() => {
  onScreen(null)
  clearScreen()
  expect([phone.back.size, phone.presses]).toStrictEqual([0, []])
})

test('a page the system ended comes back by itself, where it was', async () => {
  shows(DOC)
  // The page moves on without loading another: the phone says it all the same.
  shows(`${SERVER}/#/channel/c1`)
  after(3600)
  ends()
  expect(shown).toStrictEqual([DOC, `${SERVER}/#/channel/c1`, null])
  expect(await at()).toBe(`${SERVER}/#/channel/c1`)
  shows(`${SERVER}/#/channel/c1`)
  expect(shown.at(-1)).toBe(`${SERVER}/#/channel/c1`)
  expect(notice()).toBeUndefined()
})

test('one that ended before it showed anything opens where it was going', async () => {
  ends()
  expect(await at()).toBe(DOC)
})

test('the whole Tucano opens at its first page again', async () => {
  onScreen(null)
  start = null
  await settled()
  ends()
  expect(await at()).toBe(`${SERVER}/`)
})

test('the one that takes its place has its downloads, the certificate of a computer at home and the sign-in before it opens', async () => {
  onScreen(null)
  pin = 'fingerprint'
  await settled()
  phone.did = []
  shows(DOC)
  ends()
  all()
  expect(web()!.source).toBeUndefined()
  expect(await at()).toBe(DOC)
  expect(phone.did).toStrictEqual(['downloads', 'certificate', `tucano=first-key for ${SERVER}/`])
  phone.take!(`${SERVER}/artifact/a1/plan.pdf`, null, null)
  await settled()
  expect(offered).toStrictEqual(['plan.pdf'])
})

test('one that ends each time stops at the third, says so, and opens again when asked', async () => {
  for (const turn of [1, 2]) {
    for (const n of [1, 2, 3]) {
      expect([turn, n, await at()]).toStrictEqual([turn, n, DOC])
      shows(DOC)
      after(29)
      ends()
    }
    await settled()
    expect(web()).toBeUndefined()
    expect(shown.at(-1)).toBeNull()
    expect(notice()).toMatchObject({ title: CLOSED, action: 'Tentar de novo' })
    expect(all()[0]!.props.accessibilityLiveRegion).toBe('polite')
    notice()!.onAction()
  }
  expect(await at()).toBe(DOC)
})

test('one that ends before it shows anything stops too, however long it takes', async () => {
  for (let n = 0; n < 3; n++) {
    expect(await at()).toBe(DOC)
    after(120)
    ends()
  }
  expect(notice()).toBeDefined()
})

test('a slow page counts from when it shows', async () => {
  for (let n = 0; n < 3; n++) {
    await settled()
    after(120)
    shows(DOC)
    after(5)
    shows(DOC)
    ends()
  }
  expect(notice()).toBeDefined()
})

test('one that goes to other pages all the time has still been there for long', async () => {
  for (let n = 0; n < 4; n++) {
    await settled()
    for (let s = 0; s < 30; s++) {
      shows(`${SERVER}/#/channel/c${s}`)
      after(1)
    }
    ends()
  }
  expect(await at()).toBe(`${SERVER}/#/channel/c29`)
})

test('a screen open for days can lose its page many times', async () => {
  for (let n = 0; n < 8; n++) {
    expect(await at()).toBe(DOC)
    shows(DOC)
    // Two that ended soon, and one that didn't.
    after(n % 3 === 2 ? 30 : 5)
    ends()
  }
  expect(await at()).toBe(DOC)
})

test('in the background it waits for the person to come back, and none of those counts', async () => {
  for (let n = 0; n < 5; n++) {
    await settled()
    shows(DOC)
    goes('background')
    phone.did = []
    ends()
    await settled()
    expect([web(), notice(), phone.did]).toStrictEqual([undefined, undefined, []])
    expect(shown.at(-1)).toBeNull()
    goes('active')
    expect(await at()).toBe(DOC)
  }
  for (let n = 0; n < 2; n++) {
    shows(DOC)
    ends()
    expect(await at()).toBe(DOC)
  }
  // Back and forth with the page there changes nothing.
  phone.did = []
  goes('background')
  goes('active')
  await settled()
  expect(phone.did).toStrictEqual([])
})

test('leaving the app does not start the count over', async () => {
  for (const state of ['active', 'active', 'background', 'active'] as const) {
    await settled()
    shows(DOC)
    goes(state)
    ends()
    goes('active')
  }
  await settled()
  expect(notice()).toBeDefined()
})

test('whoever signed out meanwhile does not see it come back', async () => {
  shows(DOC)
  phone.key = null
  ends()
  await settled()
  expect([web(), phone.did]).toStrictEqual([undefined, ['downloads']])
  notice()!.onAction()
  await settled()
  expect([web(), phone.did]).toStrictEqual([undefined, ['downloads', 'downloads']])
  // Signed in again, it opens where it was.
  phone.key = 'second-key'
  notice()!.onAction()
  expect(await at()).toBe(DOC)
})

test('nothing signs in once the screen is closed', async () => {
  shows(DOC)
  ends()
  all()
  onScreen(null)
  for (let i = 0; i < 3; i++) await new Promise((done) => setTimeout(done))
  expect(phone.did).toStrictEqual(['downloads'])
})

test('it comes back with the key there is now, and so do its files', async () => {
  shows(DOC)
  phone.key = 'second-key'
  ends()
  await settled()
  expect(phone.did.at(-1)).toBe(`tucano=second-key for ${SERVER}/`)
  phone.take!(`${SERVER}/artifact/a1/plan.pdf`, null, null)
  await settled()
  expect(phone.fetched).toStrictEqual([{ credentials: 'omit', headers: { Cookie: 'tucano=second-key' }, redirect: 'manual' }])
})

// Its sign-in is a cookie the phone has for that address alone, and the key is of another: the phone's cookies go, and nothing else.
test('a file of a page that an agent serves comes with that page’s own sign-in, and without the key', async () => {
  phone.take!('https://5173-ana.example.com/plan.pdf', null, null)
  await settled()
  expect(phone.fetched).toStrictEqual([{ credentials: undefined, headers: undefined, redirect: 'manual' }])
})

test.each(['https://elsewhere.example.com', 'https://ana.example.com:8443', 'http://ana.example.com', 'https://5173-ana.example.com:8443'])('a file at %s comes without the key', async (address) => {
  phone.take!(`${address}/plan.pdf`, null, null)
  await settled()
  expect(phone.fetched).toStrictEqual([{ credentials: 'omit', headers: undefined, redirect: undefined }])
})

test('a file that came in place of the page is not asked for again by itself', async () => {
  phone.take!(DOC, null, 'application/pdf')
  // It's still on its way when the page ends, and then it's there.
  for (const files of [[], ['d1.pdf']]) {
    phone.did = []
    ends()
    expect([offered, phone.did, notice()]).toStrictEqual([files, [], undefined])
    await settled()
  }
  expect(shown).toStrictEqual([DOC])
})

test('it goes back to no address that has no place in the app', async () => {
  shows(DOC)
  for (const url of ['about:blank', 'https://elsewhere.example.com/', 'data:text/html,x']) shows(url)
  ends()
  expect(await at()).toBe(DOC)
})

test('the page of the app that signs in is never where it was', async () => {
  onScreen(null)
  phone.cookies = false
  await settled()
  shows(`${SERVER}/`)
  ends()
  await settled()
  expect(web()!.source!.html).toContain(`location.replace(${JSON.stringify(DOC)})`)
  // Past it, the server's first page is a page as any other.
  for (const url of [`${SERVER}/`, DOC, `${SERVER}/`]) shows(url)
  ends()
  await settled()
  expect(web()!.source!.html).toContain(`location.replace("${SERVER}/")`)
})

test('what an old page still says does nothing to the new one', async () => {
  shows(DOC)
  const old = web()!
  ends()
  old.onRenderProcessGone()
  await settled()
  shows(DOC)
  phone.did = []
  shown = []
  old.onRenderProcessGone()
  await settled()
  expect([shown, phone.did, web()!.source]).toStrictEqual([[], [], { uri: DOC }])
})

test('the back button is of the page there is now', async () => {
  web()!.onNavigationStateChange({ canGoBack: true })
  all()
  expect(phone.presses).toHaveLength(1)
  ends()
  await settled()
  expect(phone.presses).toHaveLength(0)
})
