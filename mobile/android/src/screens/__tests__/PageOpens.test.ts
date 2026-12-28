import { createElement } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import type { Server } from '../../app/Servers'
import { ServerWebView } from '../WebView'
import { clearScreen, onScreen, type Piece } from './onScreen'

/** What the native side is asked before the server's page opens, by the app's own module. Only the phone is invented. */
const phone = vi.hoisted(() => ({ did: [] as string[] }))
vi.stubGlobal('__DEV__', false)
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  BackHandler: {},
  Linking: {},
  Platform: { OS: 'android' },
  TurboModuleRegistry: {},
  View: 'View',
  // As React Native's: it knows the ref of a piece of its own, and throws at anything else.
  findNodeHandle: (ref: { __nativeTag?: number } | null) => {
    if (ref == null || ref.__nativeTag) return ref?.__nativeTag ?? null
    throw new Error(`Argument appears to not be a ReactComponent. Keys: ${Object.keys(ref).join(',')}`)
  },
}))
vi.mock('expo', () => ({
  requireOptionalNativeModule: () => ({
    addListener: () => ({ remove: () => {} }),
    takeDownloads: async (tag: number) => { phone.did.push(`downloads of ${tag}`); return true },
    pinWebView: async (tag: number) => { phone.did.push(`certificate of ${tag}`); return true },
    setCookie: async () => { phone.did.push('sign-in'); return true },
  }),
}))
vi.mock('react-native-webview', () => ({ default: 'WebView' }))
vi.mock('expo-crypto', () => import('../../app/__tests__/phone'))
vi.mock('expo-file-system', () => import('../../app/__tests__/phone'))
vi.mock('expo-sharing', () => ({}))
vi.mock('../../app/Secrets', () => ({ Secrets: {} }))
vi.mock('../../app/Servers', () => ({ Servers: {} }))
vi.mock('../../core/Http', () => ({ Http: {} }))
vi.mock('../../ui/Design', () => ({ Icons: {} }))
vi.mock('../../ui/L10n', () => ({ t: (x: string) => x }))
vi.mock('../YouForms', () => ({}))

afterEach(() => {
  onScreen(null)
  clearScreen()
})

test('the page is found on the phone, gets its downloads and its certificate, and only then opens', async () => {
  const server = { id: 's', origin: 'https://ana.example.com', pin: 'fingerprint' } as unknown as Server
  const all = (): Piece[] => onScreen(createElement(ServerWebView, { server, token: 'a-key' }))
  // The refs, as the phone fills them: a View's has its number there, a WebView's has only its commands (react-native-webview 14).
  for (const { type, props } of all()) {
    const { ref } = props as { ref?: { current: unknown } }
    if (ref) ref.current = type === 'View' ? { __nativeTag: 7 } : { goBack: () => {}, reload: () => {} }
  }
  await vi.waitFor(() => expect((all().find((p) => p.type === 'WebView')?.props as { source?: unknown }).source).toStrictEqual({ uri: 'https://ana.example.com/' }))
  expect(phone.did).toStrictEqual(['downloads of 7', 'certificate of 7', 'sign-in'])
  // Android drops a View that draws nothing, and its number with it.
  expect((all().find((p) => p.type === 'View')?.props as { collapsable?: boolean }).collapsable).toBe(false)
})
