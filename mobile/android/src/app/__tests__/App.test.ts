import { createElement as h } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import App from '../../../App'
import { followsFinger } from '../../ui/Standing'
import { clearScreen, onScreen } from '../../screens/__tests__/onScreen'

const core = vi.hoisted(() => ({ http: null as unknown, watching: 0 }))
const phone = vi.hoisted(() => ({
  state: 'active',
  hears: new Set<{ what: string; hear: (state: string) => void }>(),
  /** Whether a tap now decides a request that is on screen. */
  decides: () => false as boolean,
}))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('../../screens/__tests__/onScreen')).hooks }))
vi.mock('react-native', () => ({
  View: 'View',
  AppState: {
    get currentState() { return phone.state },
    addEventListener: (what: string, hear: (state: string) => void) => {
      const one = { what, hear }
      phone.hears.add(one)
      return { remove: () => phone.hears.delete(one) }
    },
  },
}))
vi.mock('react-native-safe-area-context', () => ({ SafeAreaProvider: 'SafeAreaProvider' }))
vi.mock('expo/fetch', () => ({ fetch: "expo's fetch" }))
vi.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }))
vi.mock('../../core/Http', () => ({ Http: { setDefault: (http: unknown) => void (core.http = http) }, phoneHttp: (fetch: unknown) => ({ phoneHttp: fetch }) }))
vi.mock('../CopiedLinks', () => ({
  watchCopiedLinks: () => {
    core.watching += 1
    return () => {}
  },
}))
vi.mock('../Links', () => ({ Links: { start: async () => () => {} }, useAppearance: () => 'system' }))
vi.mock('../Notifications', () => ({ Notifications: { start: () => () => {} } }))
vi.mock('../Platform', () => ({ installPlatform: () => {} }))
vi.mock('../Servers', () => ({ Servers: { load: async () => ({}) } }))
vi.mock('../Store', () => ({ useStoreRef: () => ({}) }))
vi.mock('../../screens/Home', async () => {
  const { useSettled } = await import('../../ui/Over')
  return {
    Home: () => {
      phone.decides = useSettled('a request')
      return h('Home')
    },
  }
})
vi.mock('../../ui/Avatars', () => ({ AvatarArtHost: 'AvatarArtHost' }))
vi.mock('../../ui/L10n', () => ({ installCoreTranslation: () => {}, t: (x: string) => x }))
vi.mock('../../ui/Theme', () => ({ ThemeProvider: 'ThemeProvider', useTheme: () => ({}), useTucanoFonts: () => true }))

beforeEach(() => clearScreen())

// The only one here that can stay at an address: React Native's own follows a redirect whatever it is told.
test("the core's requests go by expo's fetch where they must not follow a redirect", () => {
  expect(core.http).toEqual({ phoneHttp: "expo's fetch" })
})

test('a copied link whose time is over is looked for from the start', () => {
  const before = core.watching
  onScreen(h(App))
  onScreen(h(App))
  expect(core.watching).toBe(before + 1)
})

test('every touch of the app says when the finger went down', async () => {
  onScreen(h(App))
  await Promise.resolve()
  const home = onScreen(h(App)).find((p) => p.type === 'Home')
  expect(home?.within.some((p) => Object.entries(followsFinger).every(([on, does]) => (p.props as Record<string, unknown>)[on] === does))).toBe(true)
})

// The gallery, the files and a page in the browser go at the first tap on them, and the second one of a double tap falls on
// what was under them. The app hears only that it is away and back.
describe('a request with a screen of the phone over the app', () => {
  let now = 0
  const says = (what: string, state = phone.state): void => {
    phone.state = state
    for (const one of [...phone.hears]) if (one.what === what) one.hear(state)
  }
  const opens = async (): Promise<void> => {
    onScreen(h(App))
    await Promise.resolve()
    onScreen(h(App))
  }
  beforeEach(() => {
    now += 10_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    phone.state = 'active'
    phone.hears.clear()
  })
  afterEach(() => {
    followsFinger.onTouchEnd()
    onScreen(null)
    vi.restoreAllMocks()
  })

  test('is decided only by a tap that comes well after the app is back', async () => {
    await opens()
    now += 5000
    expect(phone.decides()).toBe(true)
    says('change', 'background')
    now += 5000
    says('change', 'active')
    now += 150
    expect(phone.decides()).toBe(false)
    now += 449
    expect(phone.decides()).toBe(false)
    now += 1
    expect(phone.decides()).toBe(true)
  })

  test('is not decided by a tap that is heard before the app is told that it is back', async () => {
    await opens()
    now += 5000
    says('change', 'background')
    now += 5000
    expect(phone.decides()).toBe(false)
    followsFinger.onTouchStartCapture({ nativeEvent: { timestamp: now } })
    now += 20
    says('change', 'active')
    now += 900
    expect(phone.decides()).toBe(false)
  })

  test('is decided as ever in an app that was closed and is opened again, with nobody to hear that it is back', async () => {
    await opens()
    now += 5000
    says('change', 'background')
    onScreen(null)
    expect(phone.hears.size).toBe(0)
    now += 5000
    says('change', 'active')
    await opens()
    now += 599
    expect(phone.decides()).toBe(false)
    now += 1
    expect(phone.decides()).toBe(true)
  })

  test('waits for the app to be in front, in one that starts behind another', async () => {
    phone.state = 'background'
    await opens()
    now += 5000
    expect(phone.decides()).toBe(false)
    says('change', 'active')
    now += 600
    expect(phone.decides()).toBe(true)
  })

  test('takes a tap right after the notifications were pulled over the app and are gone', async () => {
    await opens()
    now += 5000
    says('blur')
    says('focus')
    now += 100
    expect(phone.decides()).toBe(true)
  })
})
