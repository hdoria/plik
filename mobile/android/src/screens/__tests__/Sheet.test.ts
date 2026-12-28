import { createElement } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Sheet, WholeTitle } from '../../ui/Scaffolds'
import { clearScreen, onScreen } from './onScreen'

const phone = vi.hoisted(() => ({ faded: [] as (() => void)[], fontScale: 1 }))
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
  useWindowDimensions: () => ({ height: 800, width: 400, fontScale: phone.fontScale }),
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
  phone.fontScale = 1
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

describe('the whole title, in the form', () => {
  const form = () => onScreen(createElement(Sheet, { onDismiss: () => {}, title: 'Conectar Linear' }, createElement(WholeTitle)))
  /** The same words in the same room as the bar's title, which the phone lays out: how many lines they take. */
  const measured = () => form().find((p) => 'onTextLayout' in p.props)
  const lay = (lines: number) => (measured()!.props as { onTextLayout: (e: object) => void }).onTextLayout({ nativeEvent: { lines: Array.from({ length: lines }) } })
  const hidden = (p: ReturnType<typeof form>[number]) => [p, ...p.within].some((x) => (x.props as { importantForAccessibility?: string }).importantForAccessibility === 'no-hide-descendants')
  const titles = () => form().filter((p) => p.type === 'Text' && p.props.children === 'Conectar Linear' && !('onTextLayout' in p.props))

  test('shows when larger letters cut the one in the bar, and TalkBack reads only that one', () => {
    phone.fontScale = 2
    form()
    lay(2)
    expect(titles().map((p) => [p.props.numberOfLines, hidden(p)])).toEqual([[1, false], [undefined, true]])
    expect(hidden(measured()!)).toBe(true)
  })

  test("doesn't repeat a title that fits, and goes when it fits again", () => {
    phone.fontScale = 2
    form()
    lay(1)
    expect(titles()).toHaveLength(1)
    lay(2)
    expect(titles()).toHaveLength(2)
    lay(1)
    expect(titles()).toHaveLength(1)
  })

  test('leaves the sheet as it was with the normal size of text', () => {
    expect(titles()).toHaveLength(1)
    expect(measured()).toBeUndefined()
  })
})
