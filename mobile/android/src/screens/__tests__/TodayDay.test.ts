import { createElement as h } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { type DayWork, decodeDay } from '../../core/DayWork'
import type { JSON as Json } from '../../core/Models'
import type { Metric } from '../ActivityFeed'
import { TodayFeed, TodaySummary } from '../TodayDay'
import { clearScreen, onScreen, type Piece } from './onScreen'

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown>, tab: 0, stack: [] as unknown[], letters: 1 }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({ ...named('Pressable', 'ScrollView', 'Text', 'View'), useWindowDimensions: () => ({ width: 320, fontScale: phone.letters }) }))
vi.mock('../../app/Nav', () => ({ Route: { Inbox: 'inbox' }, useNav: () => ({ tab: phone.tab, stacks: [phone.stack] }) }))
vi.mock('../../app/Store', () => ({ useStore: () => phone.store }))
vi.mock('../../ui/Components', () => named('AgentFace'))
vi.mock('../../ui/Design', () => ({ ...named('Icon', 'IconTile'), Icons: {} }))
vi.mock('../../ui/L10n', () => ({ t: (x: string, ...with_: unknown[]) => with_.reduce<string>((out, w) => out.replace('%@', String(w)), x) }))
vi.mock('../../ui/Scaffolds', () => named('Sheet'))
vi.mock('../../ui/Theme', () => ({ body: () => ({}), display: () => ({}), useTheme: () => ({}) }))
vi.mock('../../ui/When', () => ({ When: { ago: () => 'agora' } }))
vi.mock('../ActivityFeed', () => named('ActivityFeed', 'NextRoutine', 'SummaryStrip', 'WorkSummary'))
vi.mock('../TeamKit', () => named('SmallButton'))

const work = (id: string, more: Record<string, Json> = {}): Json => ({
  id, kind: 'request', title: id, state: 'done', agents: ['lia'], at: 1, conversationId: 'plans', messageId: `${id}-answer`, ...more,
})
const card = (id: string): Json => ({ id, kind: 'card', team: { id: 'events', name: 'Eventos' }, title: id })
const none: Json = { items: [] }
const dayWith = (more: Record<string, Json>): DayWork => decodeDay({ underway: none, cards: none, today: none, earlier: none, refreshInMs: 9, ...more })
const FULL = {
  underway: { items: [work('Compare', { state: 'working', agents: ['lia', 'rex'] }), work('', { id: 'files', state: 'queued', conversationId: 'dm' })] },
  cards: { items: [card('Guests')] },
  today: { items: [work('Write'), work('Digest', { kind: 'routine', state: 'failed' })], more: true },
  earlier: { items: [work('Notes', { state: 'stopped' })] },
}

let did: unknown[]
let gone: string[]
let shelf: { day: DayWork | null; lost: number; unsure: boolean } & Record<string, unknown>
beforeEach(() => {
  clearScreen()
  did = []
  gone = []
  phone.tab = 0
  phone.stack = []
  phone.letters = 1
  shelf = {
    day: dayWith(FULL), lost: 0, unsure: false, subscribe: () => () => {}, getVersion: () => 0,
    shown: () => { did.push('shown'); return () => void did.push('hidden') },
    waits: (on: string) => void did.push(['waits', on]),
    retry: () => void did.push('retry'),
  }
  const names: Record<string, string> = { lia: 'Lia', rex: 'Rex' }
  phone.store = {
    day: shelf, servesDay: true, waitingCount: 4, asked: [{ id: 'q' }], proposals: () => [{ id: 'p' }],
    agent: (id: string) => (names[id] && !gone.includes(id) ? { id, name: names[id] } : null),
    conversation: (id: string) => (gone.includes(id) ? null : { id, isChannel: id !== 'dm', archived: false }),
    title: () => '#plans',
    go: (route: unknown) => void did.push(['go', route]),
    openHit: async (...to: string[]) => void did.push(['message', ...to]),
    openBoard: (...to: string[]) => void did.push(['board', ...to]),
  }
})

const feed = (): Piece[] => onScreen(h(TodayFeed))
const strip = (): readonly Metric[] => (onScreen(h(TodaySummary)).find((p) => p.type === 'SummaryStrip')!.props as unknown as { metrics: Metric[] }).metrics
const counts = (): unknown[] => strip().map(({ label, value }) => [label, value])
const words = (all: Piece[]): unknown[] => all.filter((p) => p.type === 'Text').map((p) => p.props.children)
/** What a screen reader says of each line. */
const lines = (all: Piece[]): string[] => all.flatMap((p) => p.props.accessibilityLabel ?? [])
const press = (all: Piece[], label: string): void => all.find((p) => p.props.accessibilityLabel?.startsWith(`${label}.`))!.props.onPress!()
const seeAll = (): Piece[] => {
  const all = feed()
  all.find((p) => p.type === 'Text' && p.props.children === 'Ver tudo')!.within.at(-1)!.props.onPress!()
  return feed().filter((p) => p.within.some((w) => w.type === 'Sheet'))
}

describe('the day in Today', () => {
  test('says what is under way and what finished, who does it, where and how it is', () => {
    const all = feed()
    expect(words(all)).toEqual(expect.arrayContaining(['O seu dia', 'Em andamento · 3', 'Terminou hoje · 2+']))
    expect(lines(all)).toEqual([
      'Compare. Lia, Rex · #plans. trabalhando. agora',
      'Só arquivos, sem texto.. Lia. na fila. agora',
      'Guests. No quadro da equipe Eventos',
      'Write. Lia · #plans. terminou. agora',
      'Digest. Rotina · Lia · #plans. não terminou. agora',
    ])
    expect(all.some((p) => p.type === 'NextRoutine')).toBe(true)
  })

  test('with larger letters, how it goes is never cut for the time, which goes under it', () => {
    const inOneLine = (): unknown[] => feed().filter((p) => p.type === 'Text' && p.props.numberOfLines === 1).map((p) => p.props.children)
    const around = () => feed().find((p) => p.type === 'Text' && p.props.children === 'agora')!.within.at(-1)!.props.style as { flexDirection?: string }
    expect([inOneLine()[0], around().flexDirection]).toEqual(['trabalhando · Lia, Rex · #plans', 'row'])
    phone.letters = 1.5
    expect([inOneLine(), around().flexDirection]).toEqual([[], undefined])
  })

  test('opens the answer, or the card on its board', () => {
    press(feed(), 'Write')
    press(feed(), 'Guests')
    expect(did.slice(-2)).toEqual([['message', 'plans', 'Write-answer'], ['board', 'events', 'Guests']])
  })

  test('has three lines of each, and the rest with the days before a touch away, which goes as one opens', () => {
    shelf.day = dayWith({ ...FULL, today: { items: ['1', '2', '3', '4'].map((id) => work(id)) } })
    expect(lines(feed()).filter((line) => line.includes('terminou'))).toHaveLength(3)
    const sheet = seeAll()
    expect(words(sheet)).toEqual(expect.arrayContaining(['Terminou hoje · 4', 'Últimos 7 dias · 1']))
    expect(lines(sheet)).toEqual(expect.arrayContaining(['4. Lia · #plans. terminou. agora', 'Notes. Lia · #plans. parou. agora']))
    press(sheet, 'Notes')
    expect(feed().some((p) => p.type === 'Sheet')).toBe(false)
  })

  test('lets go at once of what was in a conversation that is gone, and of who did it alone', () => {
    gone = ['plans']
    expect(lines(feed())).toEqual(['Só arquivos, sem texto.. Lia. na fila. agora', 'Guests. No quadro da equipe Eventos'])
    gone = ['lia']
    expect(lines(feed())).toEqual(['Compare. Rex · #plans. trabalhando. agora', 'Guests. No quadro da equipe Eventos'])
    expect(counts()).toEqual([['Pendências', 4], ['Em andamento', '2'], ['Terminou hoje', '…']])
    const sheet = seeAll()
    expect(words(sheet)).toContain('Terminou hoje · …')
    expect(words(sheet)).not.toContain('Nada terminou hoje ainda.')
  })

  test('is read while Today is on screen, and not under another one', () => {
    feed()
    expect(did).toEqual(['shown', ['waits', 'q p']])
    phone.stack = ['a conversation']
    feed()
    phone.stack = []
    phone.tab = 1
    feed()
    expect(did.slice(2)).toEqual(['hidden'])
    phone.tab = 0
    phone.store.asked = []
    feed()
    expect(did.slice(3)).toEqual(['shown', ['waits', 'p']])
  })
})

describe('what couldn\'t be read', () => {
  const FAILED: [string, DayWork | null, string, unknown[]][] = [
    ['all of it', null, 'Não consegui carregar o seu dia.', ['…', '…']],
    ['all of it, with what was here', dayWith(FULL), 'Não consegui atualizar o seu dia. Isto é o que já estava carregado.', ['3', '2+']],
    ['the cards', dayWith({ missing: ['cards'] }), 'Não consegui carregar os cartões dos quadros das suas equipes.', ['…', '0']],
    ['what finished', dayWith({ missing: ['ended'] }), 'Não consegui carregar o que terminou.', ['0', '…']],
    ['what is under way', dayWith({ missing: ['asked', 'ended'] }), 'Não consegui carregar tudo o que está em andamento. Não consegui carregar o que terminou.', ['…', '…']],
  ]
  test.each(FAILED)('is said, and is never a zero: %s', (_name, day, said, numbers) => {
    Object.assign(shelf, { day, lost: 1 })
    const all = feed()
    expect(words(all)).toContain(said)
    expect(strip().slice(1).map(({ value }) => value)).toEqual(numbers)
    all.find((p) => p.type === 'SmallButton')!.props.onClick!()
    expect(did.at(-1)).toBe('retry')
  })

  test('has its words in the list of everything too, which doesn\'t say that there is nothing', () => {
    Object.assign(shelf, { day: dayWith({ underway: { items: [work('Compare')] }, missing: ['ended'] }), lost: 1 })
    const sheet = words(seeAll())
    expect(sheet).toContain('Não consegui carregar o que terminou.')
    expect(sheet).not.toContain('Nada terminou hoje ainda.')
  })
})

test('what is read again after a change of access is never said to be nothing', () => {
  Object.assign(shelf, { day: dayWith({}), unsure: true })
  expect(counts()).toEqual([['Pendências', 4], ['Em andamento', '…'], ['Terminou hoje', '…']])
  Object.assign(shelf, { day: dayWith({ earlier: FULL.earlier }) })
  const sheet = words(seeAll())
  expect(sheet).toContain('Carregando…')
  for (const nothing of ['Nada em andamento agora.', 'Nada terminou hoje ainda.']) expect(sheet).not.toContain(nothing)
  shelf.unsure = false
  expect(words(feed())).not.toContain('Carregando…')
})

test('a day with nothing in it takes no place, and the one still to come isn\'t zero', () => {
  shelf.day = dayWith({})
  expect([words(feed()), counts()]).toEqual([[], [['Pendências', 4], ['Em andamento', '0'], ['Terminou hoje', '0']]])
  shelf.day = null
  expect([words(feed()), counts()]).toEqual([[], [['Pendências', 4], ['Em andamento', '…'], ['Terminou hoje', '…']]])
})

test('the numbers open what they count', () => {
  strip()[0]!.open()
  expect(did).toEqual([['go', 'inbox']])
  strip()[1]!.open()
  expect(onScreen(h(TodaySummary)).some((p) => p.type === 'Sheet')).toBe(true)
})

test('the numbers are side by side while the longest word fits in a third of the phone, and then one under the other', async () => {
  const { SummaryStrip } = await vi.importActual<typeof import('../ActivityFeed')>('../ActivityFeed')
  const row = (letters: number): unknown => {
    phone.letters = letters
    return (onScreen(h(SummaryStrip, { metrics: strip() })).find((p) => p.type === 'View')!.props.style as { flexDirection?: string }).flexDirection
  }
  expect([1, 1.3, 1.5, 2].map(row)).toEqual(['row', 'row', undefined, undefined])
})

test('a server that doesn\'t tell the day has what Today had before', () => {
  phone.store.servesDay = false
  expect([...onScreen(h(TodaySummary)), ...feed()].map(({ type }) => type)).toEqual(['WorkSummary', 'ActivityFeed'])
  expect(did).toEqual([])
})
