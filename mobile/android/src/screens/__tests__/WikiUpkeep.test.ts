import { readFileSync } from 'node:fs'
import { createElement as h, type ReactElement } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { type Entry, Nav, Route } from '../../app/Nav'
import { Refusal } from '../../app/Store'
import { type JSON as Json, WikiReview, WikiSource } from '../../core/Models'
import { WikiDesk } from '../../core/WikiDesk'
import { ModelSaves, type UnsavedModel } from '../../core/WikiUpkeep'
import { WikiReviewScreen, WikiSchemaScreen, WikiSourcesScreen } from '../Wiki'
import { type Piece, clearScreen, onScreen, spoken } from './onScreen'

const { names, phone } = vi.hoisted(() => ({
  names: (...all: string[]) => Object.fromEntries(all.map((name) => [name, name])),
  phone: { store: {} as Record<string, unknown>, nav: {} as unknown, copied: [] as string[] },
}))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => names('ActivityIndicator', 'Pressable', 'RefreshControl', 'ScrollView', 'Text', 'View'))
vi.mock('expo-document-picker', () => ({}))
vi.mock('expo-file-system', () => ({}))
vi.mock('../../app/LineNotice', () => names('LineNotice'))
vi.mock('../../app/Nav', async (original) => ({ ...(await original<object>()), useNav: () => phone.nav, useTabShown: () => phone.store.tabShown }))
vi.mock('../../app/Store', () => ({
  Refusal: class extends Error {
    constructor(readonly why: string, readonly offline = false, readonly code: string | null = null) { super(why) }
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
const DOUBT = 'Não deu para saber se o modelo foi salvo.'
const AGAIN = 'Pode salvar de novo: o mesmo texto não entra duas vezes.'
const UNSAVED = 'Não dá mais para salvar o que você escreveu. O texto fica aqui até você sair: copie se quiser guardar.'
const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
type Any = Piece['props'] & { selectable?: boolean; onChange?: (text: string) => void; onAction?: () => void; start?: unknown; end?: { title: string; action: () => void } | null; detail?: string | null }
const all = (pieces: Piece[], ...types: string[]): Any[] => pieces.filter((p) => types.includes(p.type)).map((p) => p.props as Any)
const texts = (pieces: Piece[]): string[] => all(pieces, 'Text').map((p) => [p.children].flat().join(''))
const buttons = (pieces: Piece[]): Any[] => all(pieces, 'YouAction', 'YouSmallButton', 'PillButton', 'BarAction')
/** What there is to tap, by its words. */
const offered = (pieces: Piece[]): (string | undefined)[] => buttons(pieces).map((p) => p.title)
const tap = (pieces: Piece[], title: string): void => buttons(pieces).find((p) => p.title === title)!.onClick!()
/** What a screen reader hears when it comes up. */
const aloud = (pieces: Piece[]): Piece[] => pieces.filter((p) => p.within.some((outer) => outer.props.accessibilityLiveRegion === 'polite'))

const modelEntry = { id: 1, route: Route.WikiSchema }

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
  phone.nav = { back: left, close: left, open: opened, current: [modelEntry], closeEntry: left }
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
    phase: 'live', isAdmin: true, wikiRevision: 0, sessionVisit: 0, problem: null, tabShown: true,
    launch: (work: () => Promise<unknown>) => void work(),
    request: async (method: string) => answers[method]!(),
    ingestAgain: (id: string) => ask(`read ${id}`),
    runWikiReview: () => ask('review'),
    dismissFinding: (id: string) => ask(`ignore ${id}`),
    saveWikiSchema: (text: string) => new WikiDesk({
      request: async (method) => method === 'wikiSaveSchema' ? (await ask(`save ${text}`), null) : (phone.store.request as (method: string) => Promise<Json>)(method),
    }).saveModel(text),
    // As in Store.ts, where Leaving.test.ts proves it.
    modelSaves: new ModelSaves(),
    keepWikiModel: (save: number, unsaved: UnsavedModel) => { if (saves().keep(save, unsaved)) phone.store.problem = unsaved.told },
    openWikiModel: (there: string) => {
      if (phone.store.problem !== null && phone.store.problem === saves().unsaved?.told) phone.store.problem = null
      return saves().open(there)
    },
  }
})
const saves = (): ModelSaves => phone.store.modelSaves as ModelSaves
const shown = async (place: ReactElement): Promise<Piece[]> => {
  for (let i = 0; i < 3; i += 1) {
    onScreen(place)
    await settled()
  }
  return onScreen(place)
}
const signOut = () => Object.assign(phone.store, { phase: 'signedOut', sessionVisit: 1 })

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

  test('is read whole after demotion, with nothing to tap but what opens a fix', async () => {
    await shown(place)
    phone.store.isAdmin = false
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

  test('opened offline, says so, and is read when the connection returns', async () => {
    const read = phone.store.request
    Object.assign(phone.store, { phase: 'offline', request: async () => { throw new Refusal('No connection') } })
    expect(all(await shown(place), 'YouUnavailable', 'YouLoading').map((p) => p.detail)).toEqual(['No connection'])
    Object.assign(phone.store, { phase: 'live', request: read })
    const open = await shown(place)
    expect([texts(open), all(open, 'YouUnavailable', 'YouLoading')]).toEqual([['Última revisão: às 7'], []])
  })

  test('ignores an older read that comes after a newer one', async () => {
    const late = Promise.withResolvers<unknown>()
    const read = vi.fn()
      .mockReturnValueOnce(late.promise)
      .mockResolvedValue(WikiReview.decode({ at: 9, findings: [] }))
    phone.store.request = read
    onScreen(place)
    phone.store.wikiRevision = 1
    expect(texts(await shown(place))).toContain('Última revisão: às 9')
    late.resolve(WikiReview.decode(review))
    await settled()
    expect(texts(onScreen(place))).toContain('Última revisão: às 9')
    expect(all(onScreen(place), 'MarkdownView')).toHaveLength(0)
  })

  test('clears review data on sign-out and discards the late read, even after reconnecting', async () => {
    const read = vi.fn(phone.store.request as (method: string) => Promise<unknown>)
    const late = Promise.withResolvers<unknown>()
    phone.store.request = read
    await shown(place)
    read.mockReturnValueOnce(late.promise)
    phone.store.wikiRevision = 1
    onScreen(place)
    signOut()
    const gone = onScreen(place)
    expect([offered(gone), texts(gone), all(gone, 'MarkdownView')]).toEqual([[], [], []])
    expect(all(gone, 'YouUnavailable')).toMatchObject([{ title: GONE }])
    expect(read).toHaveBeenCalledTimes(2)
    review = { at: 9, findings: [] }
    phone.store.phase = 'live'
    expect(texts(await shown(place))).toContain('Última revisão: às 9')
    late.resolve(WikiReview.decode({ at: 10, findings: [{ id: 'old', kind: 'broken', text: 'Old review' }] }))
    await settled()
    expect(texts(onScreen(place))).toContain('Última revisão: às 9')
    expect(all(onScreen(place), 'MarkdownView')).toHaveLength(0)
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

  test('has nothing to swipe after demotion, and still opens', async () => {
    await shown(place)
    phone.store.isAdmin = false
    const theirs = onScreen(place)
    // Without either side the row neither moves nor offers a screen reader anything (WikiWaiting.test.ts).
    expect([row(theirs).start ?? null, row(theirs).end ?? null]).toEqual([null, null])
    all(theirs, 'YouRow')[0]!.onClick!()
    await settled()
    expect(all(await shown(place), 'Sheet').map((p) => p.title)).toEqual(['Minutes'])
  })

  test('keeps the sources if rereading them fails after reconnecting', async () => {
    const read = vi.fn(phone.store.request as (method: string) => Promise<unknown>)
    phone.store.request = read
    await shown(place)
    phone.store.phase = 'offline'
    expect(all(await shown(place), 'YouRow')).toHaveLength(1)
    expect(read).toHaveBeenCalledTimes(1)
    read.mockRejectedValueOnce(new Refusal('No connection'))
    phone.store.phase = 'live'
    expect(all(await shown(place), 'YouRow')).toHaveLength(1)
    expect(read).toHaveBeenCalledTimes(2)
  })

  /** What stands in the list's place, by its words, and how many wheels turn. */
  const instead = (pieces: Piece[]): unknown[] => [all(pieces, 'YouUnavailable').map((p) => [p.title, p.detail, p.action]), all(pieces, 'YouLoading').length]
  const NONE = [[['Nenhuma fonte ainda', undefined, undefined]], 0]
  const unread = (why: string): unknown[] => [[['Não consegui abrir', why, 'Tentar de novo']], 0]

  test('isn’t said to be missing when the list doesn’t open, and it tries again', async () => {
    const read = phone.store.request
    phone.store.request = async () => { throw new Refusal('It broke', false, 'failed') }
    onScreen(place)
    expect(instead(onScreen(place))).toEqual([[], 1])
    const none = await shown(place)
    expect(instead(none)).toEqual(unread('It broke'))
    expect(all(aloud(none), 'YouUnavailable')).toHaveLength(1)
    phone.store.request = read
    all(none, 'YouUnavailable')[0]!.onAction!()
    expect(instead(onScreen(place))).toEqual([[], 1])
    const open = await shown(place)
    expect([all(open, 'YouRow').length, instead(open)]).toEqual([1, [[], 0]])
  })

  test('stays when another reading fails, with the connection there all along', async () => {
    await shown(place)
    phone.store.request = async () => { throw new Refusal('It broke', false, 'failed') }
    phone.store.wikiRevision = 1
    const still = await shown(place)
    expect([all(still, 'YouRow').length, instead(still)]).toEqual([1, [[], 0]])
  })

  test('is said to be missing only when the server says so', async () => {
    phone.store.request = async () => WikiSource.list([])
    expect(instead(await shown(place))).toEqual(NONE)
    phone.store.request = async () => { throw new Refusal('No connection', true) }
    phone.store.wikiRevision = 1
    expect(instead(await shown(place))).toEqual(NONE)
  })

  test('opened offline, the list says so each time, and is read when the connection returns', async () => {
    const read = phone.store.request
    const lost = vi.fn(async () => { throw new Refusal('No connection', true) })
    Object.assign(phone.store, { phase: 'offline', request: lost })
    const none = await shown(place)
    expect(instead(none)).toEqual(unread('No connection'))
    all(none, 'YouUnavailable')[0]!.onAction!()
    expect(instead(await shown(place))).toEqual(unread('No connection'))
    expect(lost).toHaveBeenCalledTimes(2)
    Object.assign(phone.store, { phase: 'live', request: read })
    const open = await shown(place)
    expect([all(open, 'YouRow').length, instead(open)]).toEqual([1, [[], 0]])
  })

  test('whose list failed on a line that is gone waits for the new one', async () => {
    const late = Promise.withResolvers<unknown>()
    const now = Promise.withResolvers<unknown>()
    const read = phone.store.request as (method: string) => Promise<unknown>
    Object.assign(phone.store, { phase: 'connecting', request: () => late.promise })
    onScreen(place)
    Object.assign(phone.store, { phase: 'live', request: () => now.promise })
    onScreen(place)
    late.reject(new Refusal('No connection', true))
    expect(instead(await shown(place))).toEqual([[], 1])
    now.resolve(await read('wikiSources'))
    expect(all(await shown(place), 'YouRow')).toHaveLength(1)
  })

  test('whose list fails after the access ends says only that it ended', async () => {
    const late = Promise.withResolvers<unknown>()
    const lost = vi.fn(() => late.promise)
    const read = phone.store.request
    phone.store.request = lost
    onScreen(place)
    signOut()
    late.reject(new Refusal('No connection', true))
    expect(instead(await shown(place))).toEqual([[[GONE, undefined, undefined]], 0])
    expect(lost).toHaveBeenCalledTimes(1)
    // Back in another session, with no line yet: it says that, and nothing of the last one.
    Object.assign(phone.store, { phase: 'connecting', request: async () => { throw new Refusal('No line yet', true) } })
    expect(instead(await shown(place))).toEqual(unread('No line yet'))
    Object.assign(phone.store, { phase: 'live', request: read })
    expect(all(await shown(place), 'YouRow')).toHaveLength(1)
  })

  test('clears the source list on sign-out without opening a late source', async () => {
    const read = vi.fn(phone.store.request as (method: string) => Promise<unknown>)
    const late = Promise.withResolvers<unknown>()
    phone.store.request = read
    const before = await shown(place)
    read.mockReturnValueOnce(late.promise)
    all(before, 'YouRow')[0]!.onClick!()
    signOut()
    late.resolve({ text: 'Old source content' })
    const gone = await shown(place)
    expect(all(gone, 'YouRow', 'Sheet', 'MarkdownView')).toHaveLength(0)
    expect(all(gone, 'YouUnavailable')).toMatchObject([{ title: GONE }])
  })

  const open = (pieces: Piece[], i = 0): void => all(pieces, 'YouRow')[i]!.onClick!()
  const sheets = (pieces: Piece[]): unknown[] => all(pieces, 'Sheet').map((p) => p.title)
  /** What the server answers for a source, in turn. The rest is as before. */
  const answering = (...answers: (() => unknown)[]): void => {
    const read = phone.store.request as (method: string) => Promise<unknown>
    phone.store.request = async (method: string) => method === 'wikiSource' ? answers.shift()!() : read(method)
  }

  test.each<[string, () => unknown, string]>([
    ['without an answer', () => { throw new Refusal('No connection', true) }, 'Não consegui abrir. No connection'],
    ['refused by the server', () => { throw new Refusal('Not yours') }, 'Não consegui abrir. Not yours'],
    ['that is not there any more', () => null, 'Não consegui abrir. Resposta vazia do servidor.'],
  ])('%s says why over the list, and opens when it is tapped again', async (_, fails, why) => {
    const second = Promise.withResolvers<unknown>()
    answering(fails, () => second.promise)
    open(await shown(place))
    const still = await shown(place)
    expect([phone.store.problem, all(still, 'YouRow').length, sheets(still)]).toEqual([why, 1, []])
    open(still)
    // What came of the first tap isn't taken for the answer to the second.
    expect(phone.store.problem).toBeNull()
    second.resolve({ text: 'What was said' })
    expect([sheets(await shown(place)), phone.store.problem]).toEqual([['Minutes'], null])
  })

  test('that opens leaves what something else said', async () => {
    phone.store.problem = 'Something else'
    open(await shown(place))
    expect([sheets(await shown(place)), phone.store.problem]).toEqual([['Minutes'], 'Something else'])
  })

  test.each(['opens', 'fails'])('tapped after another is the one that counts when the first %s later', async (how) => {
    const read = phone.store.request as (method: string) => Promise<unknown>
    phone.store.request = async (method: string) => method === 'wikiSources' ? WikiSource.list([{ id: 's1', title: 'Minutes', addedAt: 5 }, { id: 's2', title: 'Prices', addedAt: 4 }]) : read(method)
    const first = Promise.withResolvers<unknown>()
    answering(() => first.promise, () => ({ text: 'What it costs' }))
    const list = await shown(place)
    open(list, 0)
    open(list, 1)
    expect(sheets(await shown(place))).toEqual(['Prices'])
    if (how === 'opens') first.resolve({ text: 'What was said' })
    else first.reject(new Refusal('No connection', true))
    expect([sheets(await shown(place)), phone.store.problem]).toEqual([['Prices'], null])
  })

  test('that comes after this person went to another tab is not put over it, and is there when they are back', async () => {
    const late = Promise.withResolvers<unknown>()
    answering(() => late.promise)
    open(await shown(place))
    phone.store.tabShown = false
    onScreen(place)
    late.resolve({ text: 'What was said' })
    expect(sheets(await shown(place))).toEqual([])
    phone.store.tabShown = true
    expect(sheets(await shown(place))).toEqual(['Minutes'])
  })

  test.each<[string, () => void]>([
    ['left the screen', () => { onScreen(null) }],
    ['went to another tab', () => { phone.store.tabShown = false; onScreen(place) }],
    ['lost the access', () => { signOut(); onScreen(place) }],
    ['is in another session', () => { phone.store.sessionVisit = 1; onScreen(place) }],
  ])('that fails after this person %s says nothing', async (_, leaves) => {
    const late = Promise.withResolvers<unknown>()
    answering(() => late.promise)
    open(await shown(place))
    leaves()
    late.reject(new Refusal('No connection', true))
    await settled()
    expect(phone.store.problem).toBeNull()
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
    expect([sent, left.mock.calls]).toEqual([['save Two things.'], [[modelEntry]]])
  })

  test('is only to read for a member, and says why', async () => {
    phone.store.isAdmin = false
    const theirs = await shown(place)
    expect([field(theirs), offered(theirs), texts(theirs), toCopy(theirs)]).toEqual([undefined, [], [MEMBER, model], [model]])
    expect(spoken(theirs)).toEqual([MEMBER, model])
  })

  test('after demotion, keeps what they wrote to copy, and says that it can’t be saved', async () => {
    await write('What I wrote')
    phone.store.isAdmin = false
    const theirs = onScreen(place)
    expect([field(theirs), offered(theirs), texts(theirs), toCopy(theirs)]).toEqual([undefined, ['Copiar'], [MEMBER, UNSAVED, 'What I wrote'], ['What I wrote']])
    // Heard by who doesn't see the field turn into text.
    expect(spoken(aloud(theirs))).toEqual([MEMBER, UNSAVED])
    tap(theirs, 'Copiar')
    expect([phone.copied, offered(onScreen(place)), sent, left.mock.calls]).toEqual([['What I wrote'], ['Copiado'], [], []])
  })

  test('discards a model draft and ignores a late save after server access ends', async () => {
    const late = Promise.withResolvers<void>()
    phone.store.saveWikiSchema = () => late.promise
    tap(await write('Old draft'), 'Salvar')
    signOut()
    const gone = onScreen(place)
    expect([field(gone), offered(gone), toCopy(gone)]).toEqual([undefined, [], []])
    expect(all(gone, 'YouUnavailable')).toMatchObject([{ title: GONE }])
    late.resolve()
    await settled()
    expect(left).not.toHaveBeenCalled()
    model = 'The new model.'
    phone.store.phase = 'live'
    expect(field(await shown(place))?.value).toBe(model)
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

  const save = (pieces: Piece[]): Any | undefined => buttons(pieces).find((p) => p.title === 'Salvar')

  test.each([['no answer', new Refusal('No connection', true)], ['a server that failed', new Refusal('It broke', false, 'failed')]])('with %s, says that it may be saved, and saves again', async (_, no) => {
    refusal = no
    tap(await write('Two things.'), 'Salvar')
    await settled()
    const unsure = onScreen(place)
    expect([texts(unsure), field(unsure)?.value, save(unsure)?.enabled, left.mock.calls]).toEqual([[`${DOUBT} ${AGAIN}`], 'Two things.', true, []])
    expect(spoken(aloud(unsure))).toEqual([`${DOUBT} ${AGAIN}`])
    refusal = null
    tap(unsure, 'Salvar')
    // Gone while it tries, to be heard again if there is no answer again.
    expect(texts(onScreen(place))).toEqual([])
    await settled()
    expect([sent, left.mock.calls.length]).toEqual([['save Two things.', 'save Two things.'], 1])
    // Saved, there is no doubt left, for as long as the screen is still there.
    const saved = onScreen(place)
    expect([texts(saved), save(saved)?.enabled]).toEqual([[], false])
  })

  test('with no answer, but there when it is read again, is saved', async () => {
    refusal = new Refusal('No connection', true)
    const mine = await write('Two things.')
    model = 'Two things.'
    tap(mine, 'Salvar')
    await settled()
    expect([sent, left.mock.calls.length]).toEqual([['save Two things.'], 1])
    expect(texts(onScreen(place))).toEqual([])
  })

  test('refused, says why, with the text there to save again', async () => {
    refusal = new Refusal('Too long')
    tap(await write('Two things.'), 'Salvar')
    await settled()
    const no = onScreen(place)
    expect([texts(no), field(no)?.value, save(no)?.enabled, left.mock.calls]).toEqual([['Não consegui salvar. Too long'], 'Two things.', true, []])
    expect(spoken(aloud(no))).toEqual(['Não consegui salvar. Too long'])
    // The server has what it had: there is nothing to save in that.
    expect(save(await write(model))?.enabled).toBe(false)
  })

  test('with no answer, the text of before can be saved too: the server may have the new one', async () => {
    refusal = new Refusal('No connection', true)
    tap(await write('Two things.'), 'Salvar')
    await settled()
    refusal = new Refusal('Too long')
    tap(await write('Three things.'), 'Salvar')
    await settled()
    expect(texts(onScreen(place))).toEqual(['Não consegui salvar. Too long'])
    refusal = null
    const before = await write(model)
    expect(save(before)?.enabled).toBe(true)
    tap(before, 'Salvar')
    await settled()
    expect([sent, left.mock.calls.length]).toEqual([['save Two things.', 'save Three things.', `save ${model}`], 1])
  })

  test('with no answer in one session, says nothing of it in the next', async () => {
    refusal = new Refusal('No connection', true)
    tap(await write('Two things.'), 'Salvar')
    await settled()
    signOut()
    onScreen(place)
    phone.store.phase = 'live'
    const next = await shown(place)
    expect([texts(next), field(next)?.value, save(next)?.enabled]).toEqual([[], model, false])
  })

  test('with no answer and then demotion, says that it may be saved, and nothing about saving again', async () => {
    refusal = new Refusal('No connection', true)
    tap(await write('What I wrote'), 'Salvar')
    await settled()
    phone.store.isAdmin = false
    const theirs = onScreen(place)
    expect([texts(theirs), offered(theirs)]).toEqual([[DOUBT, MEMBER, UNSAVED, 'What I wrote'], ['Copiar']])
  })

  test.each([['demotion', () => { phone.store.isAdmin = false }, [MEMBER, UNSAVED, 'What I wrote']], ['the access ending', signOut, []]])('%s while it saves, says nothing of the answer that didn’t come', async (_, change, words) => {
    const late = Promise.withResolvers<'unsure'>()
    phone.store.saveWikiSchema = () => late.promise
    tap(await write('What I wrote'), 'Salvar')
    change()
    onScreen(place)
    late.resolve('unsure')
    await settled()
    expect(texts(onScreen(place))).toEqual(words)
  })

  describe('saved while the person is somewhere else', () => {
    let nav: Nav
    let answer: (end: 'done') => void
    const routes = (): Route[][] => nav.stacks.map((stack) => stack.map((e) => e.route))
    /** Opened over the review, in Team, and saved: the server has not answered yet. */
    beforeEach(async () => {
      phone.nav = nav = new Nav()
      phone.store.saveWikiSchema = () => new Promise((bring) => { answer = bring })
      nav.tab = 2
      nav.open(Route.WikiReview)
      nav.open(Route.WikiSchema)
      tap(await write('Two things.'), 'Salvar')
    })

    test.each([Route.Inbox, Route.Chat('team')])('preserves $kind on another tab', async (route) => {
      nav.tab = 0
      nav.open(route)
      onScreen(place)
      answer('done')
      await settled()
      expect([nav.tab, routes()]).toEqual([0, [[route], [], [Route.WikiReview], []]])
    })

    test('leaves a reopened model alone even before the old screen unmounts', async () => {
      nav.back()
      nav.open(Route.WikiSchema)
      const reopened = nav.current.at(-1)
      answer('done')
      await settled()
      expect(nav.current.at(-1)).toBe(reopened)
    })

    test('out of it, closes nothing else, nor the model opened again since', async () => {
      nav.back()
      onScreen(null)
      nav.open(Route.WikiSchema)
      await write('Three things.')
      answer('done')
      await settled()
      expect(routes()).toEqual([[], [], [Route.WikiReview, Route.WikiSchema], []])
      expect(field(onScreen(place))?.value).toBe('Three things.')
    })
  })

  // What isn't sent would be lost when the screen closes.
  describe('while it is being saved', () => {
    type Answer = PromiseWithResolvers<'done' | 'unsure'>
    let answers: Answer[]
    beforeEach(() => {
      answers = []
      phone.store.saveWikiSchema = (text: string) => {
        sent.push(`save ${text}`)
        const answer: Answer = Promise.withResolvers()
        answers.push(answer)
        return answer.promise
      }
    })
    /** What the field has, and whether it takes more. */
    const now = (): unknown[] => {
      const it = field(onScreen(place))
      return [it?.value, it?.enabled]
    }

    test('takes no more words, not even before it is drawn again, and closes with what was sent', async () => {
      const before = await write('Two things.')
      expect(field(before)?.enabled).toBe(true)
      tap(before, 'Salvar')
      field(before)!.onChange!('Two things. A third.')
      expect(now()).toEqual(['Two things.', false])
      field(onScreen(place))!.onChange!('Two things. A third.')
      expect(now()).toEqual(['Two things.', false])
      answers[0]!.resolve('done')
      await settled()
      expect([sent, now()[0], left.mock.calls]).toEqual([['save Two things.'], 'Two things.', [[modelEntry]]])
    })

    test.each<[string, (answer: Answer) => void, string]>([
      ['refused', (answer) => answer.reject(new Refusal('Too long')), 'Não consegui salvar. Too long'],
      ['with no answer', (answer) => answer.resolve('unsure'), `${DOUBT} ${AGAIN}`],
    ])('%s, takes words again, with the text still there', async (_, end, words) => {
      tap(await write('Two things.'), 'Salvar')
      end(answers[0]!)
      await settled()
      expect([now(), texts(onScreen(place)), left.mock.calls]).toEqual([['Two things.', true], [words], []])
      tap(await write('Two things. A third.'), 'Salvar')
      answers[1]!.resolve('done')
      await settled()
      expect([sent, left.mock.calls.length]).toEqual([['save Two things.', 'save Two things. A third.'], 1])
    })

    // The first answer would let go of the field with the other still on its way.
    test('takes one of two quick taps', async () => {
      const before = await write('Two things.')
      tap(before, 'Salvar')
      tap(before, 'Salvar')
      expect(sent).toEqual(['save Two things.'])
    })

    test('is still held when this person stops administering and does again', async () => {
      tap(await write('Two things.'), 'Salvar')
      phone.store.isAdmin = false
      expect(field(onScreen(place))).toBeUndefined()
      phone.store.isAdmin = true
      expect(now()).toEqual(['Two things.', false])
    })

    test('is free if the answer came while this person didn’t administer', async () => {
      tap(await write('Two things.'), 'Salvar')
      phone.store.isAdmin = false
      onScreen(place)
      answers[0]!.resolve('unsure')
      await settled()
      phone.store.isAdmin = true
      expect(now()).toEqual(['Two things.', true])
    })

    test('is free in the next session, where the old answer lets go of nothing', async () => {
      tap(await write('Two things.'), 'Salvar')
      signOut()
      onScreen(place)
      phone.store.phase = 'live'
      await shown(place)
      expect(now()).toEqual([model, true])
      tap(await write('Mine now.'), 'Salvar')
      expect(now()).toEqual(['Mine now.', false])
      answers[0]!.resolve('done')
      await settled()
      field(onScreen(place))!.onChange!('Mine now. More.')
      expect([now(), left.mock.calls]).toEqual([['Mine now.', false], []])
    })

    test('is free when it is opened again after leaving', async () => {
      tap(await write('Two things.'), 'Salvar')
      onScreen(null)
      await write('Three things.')
      expect(now()).toEqual(['Three things.', true])
      answers[0]!.resolve('done')
      await settled()
      expect(now()).toEqual(['Three things.', true])
    })
  })

  describe('whose screen is left before the answer', () => {
    const REFUSED = 'Não consegui salvar o modelo da wiki. It is too long. Abra o modelo de novo para ver o que você escreveu.'
    const UNKNOWN = 'Não deu para saber se o modelo da wiki foi salvo. Abra o modelo de novo para ver o que você escreveu.'
    const WHY = 'Não consegui salvar. It is too long.'
    const MOVED = 'Alguém mudou o modelo da wiki desde que você o abriu.'
    let nav: Nav
    let answers: PromiseWithResolvers<'done' | 'unsure'>[]
    /** The model's screen that the drawing is of. */
    let entry: Entry | undefined
    const ends: Record<string, (save?: number) => void> = {
      refused: (save = 0) => answers[save]!.reject(new Refusal('It is too long.')),
      unsure: (save = 0) => answers[save]!.resolve('unsure'),
      done: (save = 0) => answers[save]!.resolve('done'),
    }
    /** Where the person goes, and then what is on screen: the model stays alive under another screen or behind another tab. */
    const go = (move: () => void): Piece[] => {
      move()
      if (!nav.stacks.flat().includes(entry!)) onScreen(null)
      entry = nav.stacks.flat().find(({ route }) => route.kind === 'wikiSchema')
      phone.store.tabShown = nav.current.at(-1) === entry
      return onScreen(entry === undefined ? null : place)
    }
    const reopens = async (): Promise<Piece[]> => {
      go(() => { nav.tab = 2; nav.open(Route.WikiSchema) })
      return shown(place)
    }
    const leaves: Record<string, () => void> = {
      back: () => { nav.back() },
      'to another tab': () => { nav.tab = 0 },
      'to another screen of this tab': () => { nav.open(Route.Inbox) },
      'to the top of the tab': () => { nav.top(2) },
    }
    const now = (pieces: Piece[]): unknown[] => [texts(pieces), field(pieces)?.value, save(pieces)?.enabled, phone.store.problem]
    beforeEach(async () => {
      phone.nav = nav = new Nav()
      nav.tab = 2
      nav.open(Route.WikiReview)
      nav.open(Route.WikiSchema)
      entry = nav.current.at(-1)
      answers = []
      phone.store.saveWikiSchema = (text: string) => {
        sent.push(`save ${text}`)
        answers.push(Promise.withResolvers())
        return answers.at(-1)!.promise
      }
      tap(await write('Two things.'), 'Salvar')
    })

    test.each(Object.keys(leaves).flatMap((how) => [[how, 'refused', REFUSED], [how, 'unsure', UNKNOWN]]))('%s, %s, says so where the person is, which stays there', async (how, end, words) => {
      go(leaves[how]!)
      const there = nav.stacks
      ends[end]!()
      await settled()
      // The banner draws again a model that is behind: out of sight, it doesn't take the text or the banner.
      if (entry !== undefined) await shown(place)
      expect([phone.store.problem, nav.stacks]).toEqual([words, there])
    })

    test('back, says so even before the screen is gone', async () => {
      nav.back()
      ends.refused!()
      await settled()
      expect(phone.store.problem).toBe(REFUSED)
    })

    test.each(Object.entries(leaves).flatMap(([how, leave]) => [[how, 'refused', leave, WHY], [how, 'unsure', leave, `${DOUBT} ${AGAIN}`]] as const))('%s, %s, has the text there to save again', async (_, end, leave, words) => {
      go(leave)
      ends[end]!()
      await settled()
      const back = await reopens()
      // The screen says it now, and the banner that sent the person here goes.
      expect(now(back)).toEqual([[words], 'Two things.', true, null])
      expect(spoken(aloud(back))).toEqual([words])
      tap(back, 'Salvar')
      ends.done!(1)
      await settled()
      expect([sent, nav.current.some(({ route }) => route.kind === 'wikiSchema'), phone.store.problem]).toEqual([['save Two things.', 'save Two things.'], false, null])
      model = 'Two things.'
      expect(now(await reopens())).toEqual([[], model, false, null])
    })

    test('and not saved, comes back once: leaving it there is giving it up, as with any text here', async () => {
      go(leaves.back!)
      ends.refused!()
      await settled()
      await reopens()
      go(leaves.back!)
      expect(now(await reopens())).toEqual([[], model, false, null])
    })

    test('with no answer, says nothing more once the server turns out to have it', async () => {
      go(leaves.back!)
      ends.unsure!()
      await settled()
      model = 'Two things.'
      expect(now(await reopens())).toEqual([[], model, false, null])
    })

    test('keeps the text when it can’t be read, for when it can', async () => {
      go(leaves.back!)
      ends.unsure!()
      await settled()
      const read = phone.store.request
      phone.store.request = async () => { throw new Refusal('No connection', true) }
      const unread = await reopens()
      expect(all(unread, 'YouUnavailable')).toMatchObject([{ title: 'Não consegui abrir' }])
      phone.store.request = read
      all(unread, 'YouUnavailable')[0]!.onAction!()
      expect(now(await shown(place))).toEqual([[`${DOUBT} ${AGAIN}`], 'Two things.', true, null])
    })

    // The server takes the model from whoever writes last, without a word.
    test.each([['refused', WHY], ['unsure', DOUBT]])('%s, and changed by somebody since, is to copy and not to save over theirs', async (end, words) => {
      go(leaves.back!)
      ends[end]!()
      await settled()
      model = 'Somebody’s.'
      const back = await reopens()
      expect([texts(back), field(back), offered(back), toCopy(back), phone.store.problem]).toEqual([[words, MOVED, UNSAVED, 'Two things.'], undefined, ['Copiar'], ['Two things.'], null])
      expect(spoken(aloud(back))).toEqual([MOVED, UNSAVED])
      tap(back, 'Copiar')
      expect(phone.copied).toEqual(['Two things.'])
      go(leaves.back!)
      expect(now(await reopens())).toEqual([[], model, false, null])
    })

    test.each([['refused', WHY], ['unsure', `${DOUBT} ${AGAIN}`]])('and opened again before it is %s, has the text in place of the model as it was', async (end, words) => {
      go(leaves.back!)
      expect(now(await reopens())).toEqual([[], model, false, null])
      ends[end]!()
      await settled()
      expect(now(onScreen(place))).toEqual([[words], 'Two things.', true, null])
    })

    test('and opened again, keeps what is being written there, and the other text for the next time', async () => {
      go(leaves.back!)
      await reopens()
      await write('Three things.')
      ends.refused!()
      await settled()
      expect(now(onScreen(place))).toEqual([[], 'Three things.', true, REFUSED])
      go(leaves.back!)
      expect(now(await reopens())).toEqual([[WHY], 'Two things.', true, null])
    })

    test('and opened again, still has the text that it promised once what was written there is saved', async () => {
      go(leaves.back!)
      await reopens()
      const three = await write('Three things.')
      ends.refused!()
      await settled()
      tap(three, 'Salvar')
      ends.done!(1)
      await settled()
      model = 'Three things.'
      expect([go(() => {}), phone.store.problem]).toEqual([[], REFUSED])
      expect(now(await reopens())).toEqual([[WHY], 'Two things.', true, null])
    })

    test('and opened again, but left before the model is read, still says it and has the text for the next time', async () => {
      go(leaves.back!)
      const read = phone.store.request, late = Promise.withResolvers<string>()
      phone.store.request = () => late.promise
      await reopens()
      go(leaves['to another tab']!)
      ends.refused!()
      await settled()
      late.resolve(model)
      expect(field(await shown(place))?.value).toBe(model)
      expect(phone.store.problem).toBe(REFUSED)
      phone.store.request = read
      expect(now(await reopens())).toEqual([[WHY], 'Two things.', true, null])
    })

    test('with the screen drawn anew meanwhile, as when the language changes, has the text there', async () => {
      onScreen(null)
      expect(now(await shown(place))).toEqual([[], model, false, null])
      ends.refused!()
      await settled()
      expect(now(await shown(place))).toEqual([[WHY], 'Two things.', true, null])
    })

    test('and saved with another text since, says only what came of that one', async () => {
      go(leaves.back!)
      await reopens()
      tap(await write('Three things.'), 'Salvar')
      ends.refused!()
      await settled()
      expect([phone.store.problem, texts(onScreen(place))]).toEqual([null, []])
      go(leaves.back!)
      ends.unsure!(1)
      await settled()
      expect(phone.store.problem).toBe(UNKNOWN)
      expect(now(await reopens())).toEqual([[`${DOUBT} ${AGAIN}`], 'Three things.', true, null])
    })

    test('after a save that nobody knows of, can still be put back as it was', async () => {
      ends.unsure!()
      await settled()
      tap(await write('Three things.'), 'Salvar')
      go(leaves['to another tab']!)
      ends.refused!(1)
      await settled()
      expect(now(await reopens())).toEqual([[WHY], 'Three things.', true, null])
      // The server may have the first one.
      expect(save(await write(model))?.enabled).toBe(true)
    })

    test('with the first of two saves there after all, doesn’t take it for somebody else’s change', async () => {
      ends.unsure!()
      await settled()
      tap(await write('Three things.'), 'Salvar')
      go(leaves.back!)
      ends.refused!(1)
      await settled()
      model = 'Two things.'
      expect(now(await reopens())).toEqual([[WHY], 'Three things.', true, null])
    })

    test.each(Object.entries(leaves))('%s, and saved, interrupts nobody', async (_, leave) => {
      go(leave)
      ends.done!()
      await settled()
      expect(phone.store.problem).toBeNull()
      model = 'Two things.'
      expect(now(await reopens())).toEqual([[], model, false, null])
    })

    test.each(['refused', 'unsure'])('%s with the person still there, is said there and nowhere else', async (end) => {
      ends[end]!()
      await settled()
      expect([texts(onScreen(place)).length, phone.store.problem]).toEqual([1, null])
      go(leaves.back!)
      expect(now(await reopens())).toEqual([[], model, false, null])
    })

    test.each<[string, () => void, () => void]>([
      ['lost the access', signOut, () => { phone.store.phase = 'live' }],
      ['is in another session', () => { phone.store.sessionVisit = Number(phone.store.sessionVisit) + 1 }, () => {}],
      ['stopped being an administrator', () => { phone.store.isAdmin = false }, () => { phone.store.isAdmin = true }],
    ])('by who %s before the answer, says nothing, then or later', async (_, loses, regains) => {
      for (const end of ['refused', 'unsure']) {
        go(leaves.back!)
        loses()
        ends[end]!(answers.length - 1)
        await settled()
        expect(phone.store.problem).toBeNull()
        regains()
        expect(now(await reopens())).toEqual([[], model, false, null])
        tap(await write('Two things.'), 'Salvar')
      }
    })

    test('and not saved, is there to copy for who stopped being an administrator since', async () => {
      go(leaves.back!)
      ends.refused!()
      await settled()
      phone.store.isAdmin = false
      const back = await reopens()
      expect([texts(back), offered(back)]).toEqual([[WHY, MEMBER, UNSAVED, 'Two things.'], ['Copiar']])
    })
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
  // The same of the list: only what the server says counts as none, and it is tried without a connection when nothing was read.
  expect(sources).toMatch(/func load\(\) async \{\n +let visit = store\.sessionVisit\n +guard store\.keepsWikiVisit\(visit\), !Task\.isCancelled, store\.phase == \.live \|\| sources == nil else \{ return \}\n +failed = nil\n +do \{\n +let read = try await store\.request\(\.wikiSources, .+\n +guard store\.keepsWikiVisit\(visit\), !Task\.isCancelled else \{ return \}\n +sources = read\.sorted .+\n +\} catch \{\n +guard store\.keepsWikiVisit\(visit\), !Task\.isCancelled else \{ return \}\n +failed = error\.localizedDescription\n/u)
  expect(sources.match(/\bsources = /gu)).toHaveLength(2) // the other one, for another session: nothing read
  expect(sources).toContain('.onChange(of: store.sessionVisit) { sources = nil; failed = nil; reading = nil }')
  expect(sources).toMatch(/\.overlay \{\n +if store\.phase == \.signedOut \{ WikiAccessGone\(\) \}\n +else if sources == nil \{ unread \}/u)
  expect(sources).toMatch(/if let failed \{\n +ContentUnavailableView \{\n +Label\("Não consegui abrir".+\n +\} description: \{ Text\(failed\) \} actions: \{\n +Button\("Tentar de novo"\) \{ attempt \+= 1 \}/u)
  expect(sources).toMatch(/\.task\(id: ".+\\\(store\.phase == \.live\)\\\(store\.phase == \.signedOut\)\\\(attempt\)"\) \{ await load\(\) \}/u)
  expect(sources).toContain('.announces(sources == nil ? failed.map { String(localized: "Não consegui abrir") + ". " + $0 } : nil)')
  // A source that doesn't open says why. The last tap is the one that counts, and only who is still there hears of it.
  expect(sources).toMatch(/func open\(_ s: WikiSource\) async \{\n +let visit = store\.sessionVisit\n +guard store\.keepsWikiVisit\(visit\) else \{ return \}\n +taps \+= 1\n +let mine = taps\n +if store\.problem == unopened \{ store\.problem = nil \}.*\n +do \{\n +let read = try await store\.request\(\.wikiSource\(s\.id\), as: \[String: JSON\]\.self\)\n +guard store\.keepsWikiVisit\(visit\), mine == taps else \{ return \}\n +reading = .+\n +\} catch \{\n +guard store\.keepsWikiVisit\(visit\), mine == taps, here else \{ return \}\n +unopened = String\(localized: "Não consegui abrir"\) \+ "\. " \+ error\.localizedDescription\n +store\.problem = unopened\n/u)
  expect(sources).toContain('.modifier(InView(here: $here))')
  expect(sources).toContain('.sheet(isPresented: Binding(get: { store.phase != .signedOut && reading != nil && here }, set: { if !$0 { reading = nil } })) {')
  expect(swift).toMatch(/struct InView: ViewModifier \{[^}]+\{\n +content\n +\.onAppear \{ shown = true \}\n +\.onDisappear \{ shown = false; here = false \}.*\n +\.onChange\(of: shown && tabShown, initial: true\) \{ here = shown && tabShown \}/u)
  const found = within('struct WikiReviewScreen', 'struct WikiSchemaScreen')
  expect(found).toMatch(/if store\.noWikiUpkeep == nil \{\n +Button\(review\?\.running == true/u)
  expect(found).toMatch(/if store\.noWikiUpkeep == nil \{\n +Button\("Ignorar"\)/u)
  expect(found).toMatch(/func tend\(.*\n +let visit = store\.sessionVisit\n +Task \{\n +guard store\.keepsWikiVisit\(visit\), store\.noWikiUpkeep == nil else \{ return \}/u)
  expect(found.match(/tend \{ await store\.perform\(\.wiki(?:RunReview|DismissFinding\(f\.id\)), failed: /gu)).toHaveLength(2)
  expect(found).toMatch(/\.overlay \{\n +if store\.phase == \.signedOut \{ WikiAccessGone\(\) \}\n +else if review == nil \{ unread \}/u)
  // Read whether or not the server is there: without it, that is what the screen says.
  expect(found).toMatch(/\.task\(id: .+\) \{ await load\(\) \}\n/u)
  expect(found).toMatch(/let read = try await store\.request\(\.wikiReview, as: WikiReview\.self\)\n +guard store\.keepsWikiVisit\(visit\), mine == loads, !Task\.isCancelled else \{ return \}\n +review = read/u)
  expect(found).toMatch(/catch \{\n +guard store\.keepsWikiVisit\(visit\), mine == loads, !Task\.isCancelled else \{ return \}\n +failed = error\.localizedDescription/u)
  expect(found).toMatch(/if let failed \{\n +ContentUnavailableView \{\n +Label\("Não consegui abrir".+\n +\} description: \{ Text\(failed\) \} actions: \{\n +Button\("Tentar de novo"\) \{ Task \{ await load\(\) \} \}/u)
  const schema = within('struct WikiSchemaScreen', 'struct WikiHistoryScreen')
  expect(schema).toContain('WikiModelShown(store.noWikiUpkeep, changed: changed, moved: moved)')
  expect(schema).toContain('var changed: Bool { text != original || unsure }')
  expect(schema).toContain('SavingButton("Salvar", busy: busy, disabled: !changed, action: save)')
  expect(schema).toMatch(/let end = try await store\.wikiDesk\.saveModel\(sent\)\n +guard store\.keepsWikiVisit\(visit\), store\.noWikiUpkeep == nil else \{ return \}\n +if end == \.unsure, !stays \{ return tell\(save, sent, over: over, why: nil\) \}\n +unsure = end == \.unsure\n +if unsure \{ return \}\n +original = sent\n +here = false .+\n +dismiss\(\)\n +\} catch \{\n +guard store\.keepsWikiVisit\(visit\), store\.noWikiUpkeep == nil else \{ return \}\n +guard stays else \{ return tell\(save, sent, over: over, why: error\.localizedDescription\) \}\n +self\.error = String\(localized: "Não consegui salvar\. /u)
  expect(schema).toMatch(/if busy \{ return nil \}\n +if error != nil \|\| !unsure \{ return error \}/u)
  expect(schema).toMatch(/return shown == \.write \? doubt \+ " " \+ String\(localized: ".+"\) : doubt/u)
  expect(schema.match(/if let said \{ Text\(said\)/gu)).toHaveLength(2) // over the field, and over the text to read
  expect(schema.match(/\bunsure = false\b/gu)).toHaveLength(2) // before any save, and for another session
  expect(schema.match(/\bmoved = false\b/gu)).toHaveLength(2)
  // Who left before the answer is told where they are, and the text waits for them in the core (ModelSaves).
  expect(schema).toContain('.modifier(InView(here: $here))')
  expect(schema).toMatch(/Task \{\n +defer .+\n +guard store\.keepsWikiVisit\(visit\), store\.noWikiUpkeep == nil else \{ return \}\n +let save = store\.modelSaves\.send\(sent\)\n +do \{\n +let end = /u)
  expect(schema).toMatch(/let what = why\.map \{ String\(localized: "Não consegui salvar o modelo da wiki\. \\\(\$0\)"\) \} \?\? String\(localized: "Não deu para saber se o modelo da wiki foi salvo\."\)\n +let told = what \+ " " \+ String\(localized: "Abra o modelo de novo para ver o que você escreveu\."\)\n +store\.keepWikiModel\(save, UnsavedModel\(text: text, over: over, why: why, told: told\)\)/u)
  expect(swift).toContain('if modelSaves.keep(save, unsaved) { problem = unsaved.told }')
  expect(swift).toMatch(/if let told = modelSaves\.unsaved\?\.told, problem == told \{ problem = nil \}\n +return modelSaves\.open\(there\)/u)
  // It comes back when the screen opens and when it is in sight again, but never over what is being written there.
  expect(schema).toMatch(/let read = try await store\.request\(\.wikiSchema\)\?\.plain \?\? ""\n +guard store\.keepsWikiVisit\(visit\), !Task\.isCancelled else \{ return \}\n +original = read\n +text = read\n/u)
  expect(schema).toMatch(/guard let waits, let original, !changed \|\| text == waits\.text else \{ return \}\n +let opened = store\.openWikiModel\(original\)\n +text = opened\.text\n +error = opened\.why\.map \{ String\(localized: "Não consegui salvar\. \\\(\$0\)"\) \}\n +unsure = unsure \|\| opened\.unsure\n +moved = opened\.moved\n/u)
  expect(schema).toContain('var waits: UnsavedModel? { stays && !busy && original != nil ? store.modelSaves.unsaved : nil }')
  expect(schema).toMatch(/guard here, let tab, let paths = closeRoute\.paths\?\.wrappedValue else \{ return here \}\n +return paths\[tab\]\.last == \.wikiSchema\n/u)
  expect(schema).toContain('.onChange(of: waits) { takeBack() }')
  expect(schema).toMatch(/store\.noWikiUpkeep == nil \? String\(localized: "Alguém mudou o modelo da wiki desde que você o abriu\."\) : String\(localized: "Só quem administra muda o modelo da wiki\."\)/u)
  // Gone with the rest when the access ends.
  expect(readFileSync(new URL('../../../../ios/Tucano/Store.swift', import.meta.url), 'utf8')).toMatch(/phase == \.signedOut[^]+? {16}modelSaves\.left\(\)\n[^]+?visit \+= 1\n/u)
  expect(schema).toMatch(/func save\(\) \{\n +let visit = store\.sessionVisit\n +guard store\.keepsWikiVisit\(visit\), store\.noWikiUpkeep == nil, !busy else \{ return \}\n +busy = true\n +error = nil\n +let sent = text\n +let over = original \?\? ""\n +Task \{/u)
  // Held while it is saved: the field is off, and the one place it writes in takes nothing.
  expect(schema).toMatch(/\} else if original != nil \{\n +TextEditor\(text: written\)[^\n]*\n +\.disabled\(busy\)\n/u)
  expect(schema).toContain('var written: Binding<String> { Binding(get: { text }, set: { if !busy { text = $0 } }) }')
  expect(schema).not.toContain('$text')
  expect(schema).toMatch(/\.onChange\(of: store\.sessionVisit\) \{(?:(?!\n {8}\}\n)[^])*\n +busy = false\n {8}\}\n/u)
  expect(schema).toMatch(/if shown == \.unavailable \{\n +WikiAccessGone\(\)\n +\} else if original != nil, shown != \.write \{\n +toRead\n +\} else if original != nil \{\n +TextEditor/u)
  expect(schema).toMatch(/if let original, shown != \.read, shown != \.unavailable \{\n.+\n +if shown == \.unsaved \{\n +Button\(.+"Copiar"\) \{\n +guard shown == \.unsaved else \{ return \}\n +UIPasteboard\.general\.string = text/u)
  expect(schema).toMatch(/Text\(why\).+\n +if shown == \.unsaved \{ Text\(unsaved\).+\n +Text\(verbatim: text\).+\.textSelection\(\.enabled\)/u)
  // Each of the four is asked of the server in one place, which looks first.
  for (const call of ['.wikiIngestAgain(', '.wikiRunReview', '.wikiDismissFinding(', '.wikiDesk.saveModel(']) expect(swift.split(call)).toHaveLength(2)
  for (const words of [MEMBER, UNSAVED, DOUBT, AGAIN]) expect(schema).toContain(words)
  expect(swift).toContain(GONE)
  expect(schema).toContain('.announces(heard, first: true)')
  expect(schema).toMatch(/guard original != nil else \{ return nil \}\n +return switch shown \{\n +case \.write: said\n +case \.read: why\n +case \.unsaved: why \+ " " \+ unsaved\n +case \.unavailable: nil\n/u)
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
