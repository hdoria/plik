import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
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

describe('the whole title', () => {
  // In what scrolls, where a form says it itself (`titleScrolls`), and under the bar in any other sheet.
  const scrolls = { form: true, sheet: false }
  let kind: keyof typeof scrolls = 'sheet'
  const sheet = () => onScreen(createElement(Sheet, { onDismiss: () => {}, title: 'Convidar alguém', titleScrolls: scrolls[kind] }, createElement('ScrollView', null, scrolls[kind] ? createElement(WholeTitle) : null)))
  /** The same words in the same room as the bar's title, which the phone lays out: how many lines they take. */
  const measured = () => sheet().find((p) => 'onTextLayout' in p.props)
  const lay = (lines: number) => (measured()!.props as { onTextLayout: (e: object) => void }).onTextLayout({ nativeEvent: { lines: Array.from({ length: lines }) } })
  const hidden = (p: ReturnType<typeof sheet>[number]) => [p, ...p.within].some((x) => (x.props as { importantForAccessibility?: string }).importantForAccessibility === 'no-hide-descendants')
  const titles = () => sheet().filter((p) => p.type === 'Text' && p.props.children === 'Convidar alguém' && !('onTextLayout' in p.props))

  test('measures the same width that the visible title has beside the actions', () => {
    phone.fontScale = 2
    const pieces = sheet()
    const probe = pieces.find((p) => 'onTextLayout' in p.props)
    const shown = pieces.find((p) => p.props.children === 'Convidar alguém' && p.props.numberOfLines === 1)
    const room = shown?.within.at(-1)
    // The box goes around the words and no further: what decides how wide it is, is the visible title.
    expect(room?.props.style).not.toHaveProperty('flexGrow')
    expect(room?.props.style).not.toHaveProperty('width')
    expect(probe?.within.at(-1)).toBe(room)
  })

  describe.each(Object.keys(scrolls) as (keyof typeof scrolls)[])('of a %s', (which) => {
    beforeEach(() => { kind = which })

    test('shows once when larger letters cut the one in the bar, and TalkBack reads only that one', () => {
      phone.fontScale = 2
      sheet()
      lay(2)
      expect(titles().map((p) => [p.props.numberOfLines, hidden(p), p.within.some((x) => x.type === 'ScrollView')])).toEqual([[1, false, false], [undefined, true, true]])
      expect(hidden(measured()!)).toBe(true)
    })

    test("doesn't repeat a title that fits, and goes when it fits again", () => {
      phone.fontScale = 2
      sheet()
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

  test('limits the space for a long title when the sheet body scrolls on its own', () => {
    phone.fontScale = 2
    const title = 'Long file title '.repeat(12) + 'final report title.pdf'
    const preview = () => onScreen(createElement(Sheet, { onDismiss: () => {}, title }, createElement('WebView')))
    const probe = preview().find((p) => 'onTextLayout' in p.props)!
    ;(probe.props as { onTextLayout: (e: object) => void }).onTextLayout({ nativeEvent: { lines: Array.from({ length: 12 }) } })
    const pieces = preview()
    const titleScroll = pieces.find((p) => p.type === 'ScrollView')
    expect(titleScroll?.props.style).toMatchObject({ maxHeight: expect.any(Number), flexGrow: 0 })
    expect((titleScroll?.props.style as { maxHeight: number }).maxHeight).toBeLessThanOrEqual(800 / 3)
    expect(pieces.find((p) => p.type === 'WebView')?.within).not.toContain(titleScroll)
  })

  // A sheet told that its form says it, whose form doesn't, says it nowhere.
  test('is in the form of each sheet that leaves it there', () => {
    const screens = path.join(import.meta.dirname, '..')
    const count = (words: RegExp) => Object.fromEntries(readdirSync(screens).toSorted().filter((file) => file.endsWith('.tsx') && file !== 'TeamKit.tsx').flatMap((file) => {
      const found = readFileSync(path.join(screens, file), 'utf8').match(words)?.length ?? 0
      return found > 0 ? [[file, found]] : []
    }))
    expect(count(/\btitleScrolls\b/g)).toEqual({ 'AgentEditor.tsx': 1, 'AgentTransfer.tsx': 1, 'AiAccounts.tsx': 1, 'Connectors.tsx': 1, 'RoutineSources.tsx': 1, 'Wiki.tsx': 2 })
    expect(count(/<WholeTitle\b/g)).toEqual(count(/\btitleScrolls\b/g))
  })
})
