import { type ReactElement, createElement as h } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { UsageReport } from '../../core/Models'
import { UsageScreen } from '../MemoryUsage'
import { clearScreen, onScreen, type Piece } from './onScreen'

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown>, Refused: class extends Error { why = 'not now' } }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({ ...named('ActivityIndicator', 'Pressable', 'RefreshControl', 'ScrollView', 'Text', 'View'), Animated: { View: 'View' }, PanResponder: { create: () => ({ panHandlers: {} }) }, PixelRatio: { get: () => 1 }, Platform: { OS: 'android' }, StyleSheet: {} }))
vi.mock('react-native-svg', () => ({ default: 'Svg', ...named('Line', 'Rect') }))
vi.mock('../../app/Nav', () => ({ useNav: () => ({}) }))
vi.mock('../../app/Store', () => ({ Refusal: phone.Refused, useStore: () => phone.store }))
vi.mock('../../ui/Components', () => named('AgentFace'))
vi.mock('../../ui/Design', () => ({ ...named('Icon'), Icons: {}, card: () => ({}) }))
vi.mock('../../ui/L10n', () => ({ L10n: { locale: 'pt-BR' }, t: (x: string) => x, tp: (x: string) => x }))
vi.mock('../../ui/Scaffolds', () => named('Confirm', 'Empty', 'Screen'))
vi.mock('../../ui/Theme', () => ({ Theme: { agent: () => 'red' }, body: () => ({}), display: () => ({}), useTheme: () => ({}) }))
vi.mock('../../ui/When', () => ({ When: {} }))
vi.mock('../AgentMemories', () => ({ ...named('AgentMemories'), useMemoryShelf: () => ({}) }))
vi.mock('../FileRoom', () => named('FileRoomCard'))
vi.mock('../TeamKit', () => named('FormColumn', 'FormError', 'FormField', 'FormSection', 'FormSheet', 'Refreshable'))

let month: () => Promise<UsageReport>
let reads: string[]
const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
const screen = (): Piece[] => onScreen(h('View', {}, h(UsageScreen)))
const marks = ['Calculando o uso do mês…', 'Não consegui abrir', 'Este mês', 'FileRoomCard', 'Por dia']
/** What of the screen is there, from the top. */
const order = (all: Piece[]): string[] =>
  all.map((p) => (p.type === 'Text' ? String(p.props.children) : p.type === 'Empty' ? String(p.props.title) : p.type)).filter((x) => marks.includes(x))

beforeEach(() => {
  clearScreen()
  reads = []
  month = async () => new UsageReport({ total: 10, days: [{ lia: 10 }] })
  phone.store = {
    phase: 'live',
    settings: { raw: {} },
    agent: () => null,
    request: (method: string) => {
      reads.push(method)
      return month()
    },
    fileRoom: { all: { read: async () => void reads.push('room') } },
  }
})

test('the room for files is there while the month is added up, and then between it and its details', async () => {
  expect(order(screen())).toEqual(['Calculando o uso do mês…', 'FileRoomCard'])
  await settled()
  expect(order(screen())).toEqual(['Este mês', 'FileRoomCard', 'Por dia'])
})

test('it is there also when the month didn’t come', async () => {
  month = () => Promise.reject(new phone.Refused())
  screen()
  await settled()
  expect(order(screen())).toEqual(['Não consegui abrir', 'FileRoomCard'])
})

test('pulled down, it reads both again', async () => {
  screen()
  await settled()
  reads = []
  const { refreshControl } = screen().find((p) => p.type === 'ScrollView')!.props as unknown as { refreshControl: ReactElement<{ onRefresh: () => void }> }
  refreshControl.props.onRefresh()
  await settled()
  expect(reads).toEqual(['usage', 'room'])
})
