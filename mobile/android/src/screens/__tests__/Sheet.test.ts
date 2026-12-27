import { createElement } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { Sheet } from '../../ui/Scaffolds'
import { clearScreen, onScreen } from './onScreen'

const phone = vi.hoisted(() => ({ faded: [] as (() => void)[] }))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({
  ...Object.fromEntries(['Modal', 'Pressable', 'ScrollView', 'Text', 'View'].map((name) => [name, name])),
  Animated: {
    Value: class { setValue(): void {} },
    View: 'Animated.View',
    // An animation ends when the test says so.
    parallel: () => ({ start: (done?: () => void) => { if (done) phone.faded.push(done) } }),
    spring: () => ({ start: () => {} }),
    timing: () => ({ start: () => {} }),
  },
  Easing: { cubic: 0, in: () => 0 },
  Keyboard: { addListener: () => ({ remove: () => {} }) },
  PanResponder: { create: (panHandlers: object) => ({ panHandlers }) },
  Platform: { OS: 'android' },
  StyleSheet: { create: (x: unknown) => x },
  useWindowDimensions: () => ({ height: 800, width: 400 }),
}))
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }))
vi.mock('../../ui/Design', () => ({ Icon: 'Icon', Icons: {} }))
vi.mock('../../ui/L10n', () => ({ L10n: {}, t: (x: string) => x }))
vi.mock('../../ui/Theme', () => ({ alpha: () => '', body: () => ({}), display: () => ({}), useTheme: () => ({}) }))

type Given = { onRequestClose?: () => void; onPress?: () => void; onPanResponderRelease?: (e: null, g: { dy: number; vy: number }) => void }
let said: string[]
const pieces = (): { type: string; props: Given }[] =>
  onScreen(createElement(Sheet, { onClosing: () => said.push('closing'), onDismiss: () => said.push('closed') })) as { type: string; props: Given }[]

beforeEach(() => {
  clearScreen()
  phone.faded = []
  said = []
})

// What waits for an answer lets go of it at the press: the sheet is still there while it fades.
test.each<[string, () => void]>([
  ["the phone's Back", () => pieces().find((p) => p.type === 'Modal')!.props.onRequestClose!()],
  ['a tap outside', () => pieces().find((p) => p.type === 'Pressable')!.props.onPress!()],
  ['a pull down', () => pieces().find((p) => p.props.onPanResponderRelease)!.props.onPanResponderRelease!(null, { dy: 700, vy: 0 })],
])('a sheet says that it begins to close at %s, once, and that it closed after it fades', (_, press) => {
  press()
  press()
  expect(said).toEqual(['closing'])
  phone.faded.forEach((done) => done())
  expect(said).toEqual(['closing', 'closed'])
})
