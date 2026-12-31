import { readFileSync } from 'node:fs'
import { createElement as h, type ReactElement } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Route } from '../../app/Nav'
import { Refusal } from '../../app/Store'
import { type JSON as Json, WikiReview, WikiSource } from '../../core/Models'
import { WikiReviewScreen, WikiSchemaScreen, WikiSourcesScreen } from '../Wiki'
import { type Piece, clearScreen, onScreen, spoken } from './onScreen'

const { names, phone } = vi.hoisted(() => ({
  names: (...all: string[]) => Object.fromEntries(all.map((name) => [name, name])),
  phone: { store: {} as Record<string, unknown>, nav: {} as Record<string, unknown>, copied: [] as string[] },
}))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => names('ActivityIndicator', 'Pressable', 'RefreshControl', 'ScrollView', 'Text', 'View'))
vi.mock('expo-document-picker', () => ({}))
vi.mock('expo-file-system', () => ({}))
vi.mock('../../app/LineNotice', () => names('LineNotice'))
vi.mock('../../app/Nav', async (original) => ({ ...(await original<object>()), useNav: () => phone.nav, useTabShown: () => true }))
vi.mock('../../app/Store', () => ({
  Refusal: class extends Error {
    constructor(readonly why: string) { super(why) }
  },
  useStore: () => phone.store,
}))
vi.mock('../../ui/L10n', () => ({
  t: (x: string, ...args: unknown[]) => args.reduce<string>((out, arg) => out.replace(/%@|%lld/, String(arg)), x),
  tp: (x: string) => x,
}))
vi.mock('../../ui/When', () => ({ When: { ago: (at: number) => `às ${at}` } }))
vi.mock('../../ui/Theme', () => ({ alpha: () => '', body: () => ({}), useTheme: () => ({}) }))
vi.mock('../../ui/Standing', () => ({ useStanding: () => () => true }))
vi.mock('../../ui/Over', () => names('Over'))
vi.mock('../../ui/Components', () => ({ ...names('MarkdownView'), inline: (x: string) => x }))
vi.mock('../../ui/Design', () => ({ ...names('GroupLabel', 'Icon', 'IconTile', 'Pill', 'PillButton'), Icons: { AutoMirrored: { Rounded: {} } }, card: () => ({}) }))
vi.mock('../../ui/Scaffolds', async () => {
  const { createElement } = await import('react')
  return {
    ...names('BarAction', 'Confirm', 'Sheet', 'WholeTitle'),
    Screen: ({ title, actions, children }: { title: string; actions?: never; children?: never }) => createElement('Screen', { title } as object, actions, children),
  }
})
vi.mock('../YouForms', async () => {
  const { createElement } = await import('react')
  return {
    ...names('YouAction', 'YouErrorLine', 'YouField', 'YouList', 'YouLoading', 'YouRow', 'YouSection', 'YouSmallButton', 'YouSwipeRow', 'YouUnavailable'),
    YouText: ({ text, selectable }: { text: string; selectable?: boolean }) => createElement('Text', { selectable } as object, text),
    YouRows: ({ items, row }: { items: unknown[]; row: (item: unknown) => unknown }) => items.map(row),
    YouSwipe: class { constructor(readonly title: string, readonly icon: unknown, readonly color: unknown, readonly action: () => void) {} },
    rememberYouSuccess: () => () => {},
    youCopy: (text: string) => phone.copied.push(text),
    youWords: (e: { why: string }) => e.why,
  }
})

const MEMBER = 'Só quem administra muda o modelo da wiki.'
const GONE = 'O acesso a este servidor não vale mais'
const UNSAVED = 'Não dá mais para salvar o que você escreveu. O texto fica aqui até você sair: copie se quiser guardar.'
const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
type Any = Piece['props'] & { selectable?: boolean; onChange?: (text: string) => void; onAction?: () => void; start?: unknown; end?: { title: string; action: () => void } | null; detail?: string | null }
const all = (pieces: Piece[], ...types: string[]): Any[] => pieces.filter((p) => types.includes(p.type)).map((p) => p.props as Any)
const texts = (pieces: Piece[]): string[] => all(pieces, 'Text').map((p) => [p.children].flat().join(''))
const buttons = (pieces: Piece[]): Any[] => all(pieces, 'YouAction', 'YouSmallButton', 'PillButton', 'BarAction')
/** What there is to tap, by its words. */
const offered = (pieces: Piece[]): (string | undefined)[] => buttons(pieces).map((p) => p.title)
const tap = (pieces: Piece[], title: string): void => buttons(pieces).find((p) => p.title === title)!.onClick!()

/** What the phone asked of the server beyond reading, and what the server answers. */
let sent: string[]
let review: Json
let model: string
let refusal: Refusal | null
let left: ReturnType<typeof vi.fn>
let opened: ReturnType<typeof vi.fn>
beforeEach(() => {
  clearScreen()
  sent = []
  review = { at: 7, running: false, findings: [{ id: 'f1', kind: 'broken', text: 'Prices links to nothing' }, { id: 'f2', kind: 'missing', text: 'Hours has no page', change: { id: 'c2' } }] }
  model = 'Each page says one thing.'
  refusal = null
  phone.copied = []
  left = vi.fn()
  opened = vi.fn()
  phone.nav = { back: left, open: opened }
  const ask = async (what: string): Promise<void> => {
    sent.push(what)
    if (refusal !== null) throw refusal
  }
  const answers: Record<string, () => unknown> = {
    wikiSources: () => WikiSource.list([{ id: 's1', title: 'Minutes', kind: 'note', status: 'done', addedAt: 5 }]),
    wikiSource: () => ({ text: 'What was said' }),
    wikiReview: () => WikiReview.decode(review),
    wikiSchema: () => model,
  }
  phone.store = {
    phase: 'live', isAdmin: true, wikiRevision: 0,
    launch: (work: () => Promise<unknown>) => void work(),
    request: async (method: string) => answers[method]!(),
    ingestAgain: (id: string) => ask(`read ${id}`),
    runWikiReview: () => ask('review'),
    dismissFinding: (id: string) => ask(`ignore ${id}`),
    saveWikiSchema: (text: string) => ask(`save ${text}`),
  }
})
const shown = async (place: ReactElement): Promise<Piece[]> => {
  for (let i = 0; i < 3; i += 1) {
    onScreen(place)
    await settled()
  }
  return onScreen(place)
}
/** Whoever has none of the upkeep, and what the model's screen tells them. */
const OTHERS = [
  ['doesn’t administer', { isAdmin: false }, MEMBER],
  ['lost the access', { isAdmin: false, phase: 'signedOut' }, GONE],
  ['lost the access, alone on the server', { phase: 'signedOut' }, GONE],
] as const

describe('what the review found', () => {
  const place = h(WikiReviewScreen)

  test('is for who administers to review again, ignore or see fixed', async () => {
    const mine = await shown(place)
    expect([offered(mine), texts(mine)]).toEqual([['Revisar agora', 'Ignorar', 'Ignorar', 'Ver o conserto'], ['Última revisão: às 7']])
    tap(mine, 'Revisar agora')
    tap(mine, 'Ignorar')
    await settled()
    expect(sent).toEqual(['review', 'ignore f1'])
  })

  test.each(OTHERS)('is read whole by who %s, with nothing to tap but what opens a fix', async (_who, now) => {
    await shown(place)
    Object.assign(phone.store, now)
    // Drawn again and nothing else: no answer of the server is waited for.
    const theirs = onScreen(place)
    expect([offered(theirs), texts(theirs), all(theirs, 'MarkdownView').map((p) => p.text)]).toEqual([['Ver o conserto'], ['Última revisão: às 7'], ['Prices links to nothing', 'Hours has no page']])
    tap(theirs, 'Ver o conserto')
    expect(opened).toHaveBeenCalledWith(Route.WikiChange('c2'))
  })

  test('leaves no empty row or group where the buttons were', async () => {
    phone.store.isAdmin = false
    const rows = (pieces: Piece[]): number => all(pieces, 'View').filter((p) => (p.style as { flexDirection?: string }).flexDirection === 'row').length
    expect(rows(await shown(place))).toBe(1)
    review = { running: false, findings: [] }
    clearScreen()
    const none = await shown(place)
    expect([all(none, 'YouSection'), texts(none)]).toEqual([[], ['Nada pendente.']])
    review = { running: false, findings: [], error: 'It broke' }
    clearScreen()
    expect(texts(await shown(place))).toEqual(['It broke', 'Nada pendente.'])
  })

  test.each([[true, ['Revisar agora']], [false, []]])('says so when it doesn’t open, and tries again (an administrator: %s)', async (isAdmin, mine) => {
    const read = phone.store.request
    phone.store.isAdmin = isAdmin
    phone.store.request = async () => { throw new Refusal('No connection') }
    onScreen(place)
    expect(all(onScreen(place), 'YouLoading')).toHaveLength(1)
    const unread = await shown(place)
    expect([offered(unread), all(unread, 'YouLoading')]).toEqual([mine, []])
    expect(all(unread, 'YouUnavailable')).toMatchObject([{ title: 'Não consegui abrir', detail: 'No connection', action: 'Tentar de novo' }])
    phone.store.request = read
    all(unread, 'YouUnavailable')[0]!.onAction!()
    const again = onScreen(place)
    expect([all(again, 'YouUnavailable'), all(again, 'YouLoading').length]).toEqual([[], 1])
    const open = await shown(place)
    expect([texts(open), all(open, 'YouUnavailable', 'YouLoading')]).toEqual([['Última revisão: às 7'], []])
    // What was read stays when another reading doesn't come.
    phone.store.request = async () => { throw new Refusal('No connection') }
    phone.store.wikiRevision = 1
    const still = await shown(place)
    expect([texts(still), all(still, 'YouUnavailable', 'YouLoading')]).toEqual([['Última revisão: às 7'], []])
  })

  test.each(['offline', 'signedOut'])('opened with the server away (%s), says so, and is read when it is back', async (phase) => {
    const read = phone.store.request
    Object.assign(phone.store, { phase, request: async () => { throw new Refusal('No connection') } })
    expect(all(await shown(place), 'YouUnavailable', 'YouLoading').map((p) => p.detail)).toEqual(['No connection'])
    Object.assign(phone.store, { phase: 'live', request: read })
    const open = await shown(place)
    expect([texts(open), all(open, 'YouUnavailable', 'YouLoading')]).toEqual([['Última revisão: às 7'], []])
  })

  test.each(['Revisar agora', 'Ignorar'])('takes no tap that was on its way when this person stopped being an administrator: %s', async (what) => {
    const before = await shown(place)
    phone.store.isAdmin = false
    tap(before, what)
    await settled()
    expect(sent).toEqual([])
  })
})

describe('a source', () => {
  const place = h(WikiSourcesScreen)
  const row = (pieces: Piece[]): Any => all(pieces, 'YouSwipeRow')[0]!

  test('is read again when who administers swipes it', async () => {
    const mine = await shown(place)
    expect(row(mine).end?.title).toBe('Ler de novo')
    row(mine).end!.action()
    expect(sent).toEqual(['read s1'])
  })

  test.each(OTHERS)('has nothing to swipe for who %s, and still opens', async (_who, now) => {
    await shown(place)
    Object.assign(phone.store, now)
    const theirs = onScreen(place)
    // Without either side the row neither moves nor offers a screen reader anything (WikiWaiting.test.ts).
    expect([row(theirs).start ?? null, row(theirs).end ?? null]).toEqual([null, null])
    all(theirs, 'YouRow')[0]!.onClick!()
    await settled()
    expect(all(await shown(place), 'Sheet').map((p) => p.title)).toEqual(['Minutes'])
  })

  test('takes no swipe that was on its way when this person stopped being an administrator', async () => {
    const before = await shown(place)
    phone.store.isAdmin = false
    row(before).end!.action()
    expect(sent).toEqual([])
  })
})

describe('the wiki’s model', () => {
  const place = h(WikiSchemaScreen)
  const field = (pieces: Piece[]): Any | undefined => all(pieces, 'YouField')[0]
  const write = async (text: string): Promise<Piece[]> => {
    field(await shown(place))!.onChange!(text)
    return onScreen(place)
  }
  /** What is text on the screen, to select. */
  const toCopy = (pieces: Piece[]): unknown[] => all(pieces, 'Text').filter((p) => p.selectable === true).map((p) => p.children)

  test('is a field to who administers, and is saved', async () => {
    const mine = await shown(place)
    expect([field(mine)?.value, offered(mine), texts(mine)]).toEqual([model, ['Salvar'], []])
    tap(await write('Two things.'), 'Salvar')
    await settled()
    expect([sent, left.mock.calls.length]).toEqual([['save Two things.'], 1])
  })

  test.each(OTHERS)('is only to read for who %s, and says why', async (_who, now, why) => {
    Object.assign(phone.store, now)
    const theirs = await shown(place)
    expect([field(theirs), offered(theirs), texts(theirs), toCopy(theirs)]).toEqual([undefined, [], [why, model], [model]])
    expect(spoken(theirs)).toEqual([why, model])
  })

  test.each(OTHERS)('being written when this person %s, keeps what they wrote to copy, and says that it can’t be saved', async (_who, now, why) => {
    await write('What I wrote')
    Object.assign(phone.store, now)
    const theirs = onScreen(place)
    expect([field(theirs), offered(theirs), texts(theirs), toCopy(theirs)]).toEqual([undefined, ['Copiar'], [why, UNSAVED, 'What I wrote'], ['What I wrote']])
    // Heard by who doesn't see the field turn into text.
    const aloud = theirs.filter((p) => p.within.some((outer) => outer.props.accessibilityLiveRegion === 'polite'))
    expect(spoken(aloud)).toEqual([why, UNSAVED])
    tap(theirs, 'Copiar')
    expect([phone.copied, offered(onScreen(place)), sent, left.mock.calls]).toEqual([['What I wrote'], ['Copiado'], [], []])
  })

  test('not touched when this person stopped being an administrator, has nothing of theirs to copy', async () => {
    await shown(place)
    phone.store.isAdmin = false
    const theirs = onScreen(place)
    expect([offered(theirs), texts(theirs)]).toEqual([[], [MEMBER, model]])
  })

  test('goes back to the field, as it was left, when this person administers again', async () => {
    await write('What I wrote')
    phone.store.isAdmin = false
    tap(onScreen(place), 'Copiar')
    onScreen(place)
    phone.store.isAdmin = true
    const back = onScreen(place)
    expect([field(back)?.value, offered(back)]).toEqual(['What I wrote', ['Salvar']])
    // Written on and lost again: what was copied isn't it any more.
    await write('What I wrote since')
    phone.store.isAdmin = false
    expect(offered(onScreen(place))).toEqual(['Copiar'])
  })

  test('takes no tap on Save that was on its way when this person stopped being an administrator', async () => {
    const before = await write('What I wrote')
    phone.store.isAdmin = false
    tap(before, 'Salvar')
    await settled()
    expect([sent, texts(onScreen(place))]).toEqual([[], [MEMBER, UNSAVED, 'What I wrote']])
  })

  test('refused by the server before the phone knew, keeps the reason with the text', async () => {
    refusal = new Refusal('Only an administrator')
    tap(await write('What I wrote'), 'Salvar')
    await settled()
    phone.store.isAdmin = false
    const theirs = onScreen(place)
    expect([texts(theirs), offered(theirs), left.mock.calls]).toEqual([['Não consegui salvar. Only an administrator', MEMBER, UNSAVED, 'What I wrote'], ['Copiar'], []])
  })
})

// Its screens have no tests: what decides is in the tests of its core (WikiUpkeepTests.swift), and here, that they ask it.
test('the iPhone asks the same of its core', () => {
  const swift = readFileSync(new URL('../../../../ios/Tucano/WikiMore.swift', import.meta.url), 'utf8')
  const within = (from: string, to: string): string => swift.slice(swift.indexOf(from), swift.indexOf(to))
  expect(swift).toContain('var noWikiUpkeep: NoWikiUpkeep? { .of(signedOut: phase == .signedOut, admin: isAdmin) }')
  const sources = within('struct WikiSourcesScreen', 'struct WikiReviewScreen')
  expect(sources).toMatch(/\.swipeActions \{\n +if store\.noWikiUpkeep == nil \{ Button\("Ler de novo"/u)
  expect(sources).toMatch(/func readAgain\(_ s: WikiSource\) async \{\n +guard store\.noWikiUpkeep == nil else \{ return \}/u)
  const found = within('struct WikiReviewScreen', 'struct WikiSchemaScreen')
  expect(found).toMatch(/if store\.noWikiUpkeep == nil \{\n +Button\(review\?\.running == true/u)
  expect(found).toMatch(/if store\.noWikiUpkeep == nil \{\n +Button\("Ignorar"\)/u)
  expect(found).toMatch(/func tend\(.*\n +guard store\.noWikiUpkeep == nil else \{ return \}/u)
  expect(found.match(/tend \{ await store\.perform\(\.wiki(?:RunReview|DismissFinding\(f\.id\)), failed: /gu)).toHaveLength(2)
  expect(found).toMatch(/\.overlay \{ if review == nil \{ unread \} \}/u)
  // Read whether or not the server is there: without it, that is what the screen says.
  expect(found).toMatch(/\.task\(id: .+\) \{ await load\(\) \}\n/u)
  expect(found).toMatch(/failed = nil\n +do \{ review = try await store\.request\(\.wikiReview, as: WikiReview\.self\) \} catch \{\n +if !Task\.isCancelled \{ failed = error\.localizedDescription \}/u)
  expect(found).toMatch(/if let failed \{\n +ContentUnavailableView \{\n +Label\("Não consegui abrir".+\n +\} description: \{ Text\(failed\) \} actions: \{\n +Button\("Tentar de novo"\) \{ Task \{ await load\(\) \} \}/u)
  const schema = within('struct WikiSchemaScreen', 'struct WikiHistoryScreen')
  expect(schema).toContain('WikiModelShown(store.noWikiUpkeep, changed: text != original)')
  expect(schema).toMatch(/func save\(\) async \{\n +guard store\.noWikiUpkeep == nil else \{ return \}/u)
  expect(schema).toMatch(/if original != nil, shown != \.write \{\n +toRead\n +\} else if original != nil \{\n +TextEditor/u)
  expect(schema).toMatch(/if let original, shown != \.read \{\n.+\n +if shown == \.unsaved \{\n +Button\(.+"Copiar"\) \{ UIPasteboard\.general\.string = text; copied = text \}\n +\} else \{\n +SavingButton\("Salvar"/u)
  expect(schema).toMatch(/Text\(why\).+\n +if shown == \.unsaved \{ Text\(unsaved\).+\n +Text\(verbatim: text\).+\.textSelection\(\.enabled\)/u)
  // Each of the four is asked of the server in one place, which looks first.
  for (const call of ['.wikiIngestAgain(', '.wikiRunReview', '.wikiDismissFinding(', '.wikiSaveSchema(']) expect(swift.split(call)).toHaveLength(2)
  for (const words of [MEMBER, GONE, UNSAVED]) expect(schema).toContain(`"${words}"`)
  expect(schema).toContain('.announces(original == nil || shown == .write ? nil : shown == .unsaved ? why + " " + unsaved : why, first: true)')
})

test('one change that waits is said as one in Portuguese too, on both phones', () => {
  const read = (file: string): unknown => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
  const iphone = read('../../../../ios/Tucano/Localizable.xcstrings') as { strings: Record<string, { localizations: Record<string, { variations?: { plural: Record<string, { stringUnit: { value: string } }> } }> }> }
  const android = Object.values(read('../../generated/strings.json') as Record<string, Record<string, Record<string, string>>>)
  for (const what of ['esperando sua aprovação', 'esperando aprovação']) {
    const forms = iphone.strings[`%lld mudanças ${what}`]!.localizations['pt-BR']!.variations?.plural
    expect([forms?.one?.stringUnit.value, forms?.other?.stringUnit.value]).toEqual([`%lld mudança ${what}`, `%lld mudanças ${what}`])
    expect(android.map((language) => language[`%lld mudanças ${what}`]?.one)).toContain(`%lld mudança ${what}`)
  }
})
