import { createElement as h } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import App from '../../../App'
import { followsFinger } from '../../ui/Standing'
import { clearScreen, onScreen } from '../../screens/__tests__/onScreen'

const core = vi.hoisted(() => ({ http: null as unknown }))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('../../screens/__tests__/onScreen')).hooks }))
vi.mock('react-native', () => ({ View: 'View' }))
vi.mock('react-native-safe-area-context', () => ({ SafeAreaProvider: 'SafeAreaProvider' }))
vi.mock('expo/fetch', () => ({ fetch: "expo's fetch" }))
vi.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }))
vi.mock('../../core/Http', () => ({ Http: { setDefault: (http: unknown) => void (core.http = http) }, phoneHttp: (fetch: unknown) => ({ phoneHttp: fetch }) }))
vi.mock('../Links', () => ({ Links: { start: async () => () => {} }, useAppearance: () => 'system' }))
vi.mock('../Notifications', () => ({ Notifications: { start: () => () => {} } }))
vi.mock('../Platform', () => ({ installPlatform: () => {} }))
vi.mock('../Servers', () => ({ Servers: { load: async () => ({}) } }))
vi.mock('../Store', () => ({ useStoreRef: () => ({}) }))
vi.mock('../../screens/Home', () => ({ Home: 'Home' }))
vi.mock('../../ui/Avatars', () => ({ AvatarArtHost: 'AvatarArtHost' }))
vi.mock('../../ui/L10n', () => ({ installCoreTranslation: () => {}, t: (x: string) => x }))
vi.mock('../../ui/Theme', () => ({ ThemeProvider: 'ThemeProvider', useTheme: () => ({}), useTucanoFonts: () => true }))

beforeEach(() => clearScreen())

// The only one here that can stay at an address: React Native's own follows a redirect whatever it is told.
test("the core's requests go by expo's fetch where they must not follow a redirect", () => {
  expect(core.http).toEqual({ phoneHttp: "expo's fetch" })
})

test('every touch of the app says when the finger went down', async () => {
  onScreen(h(App))
  await Promise.resolve()
  const home = onScreen(h(App)).find((p) => p.type === 'Home')
  expect(home?.within.some((p) => Object.entries(followsFinger).every(([on, does]) => (p.props as Record<string, unknown>)[on] === does))).toBe(true)
})
