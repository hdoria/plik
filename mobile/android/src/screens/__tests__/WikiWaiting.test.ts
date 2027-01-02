import { readFileSync } from 'node:fs'
import { createElement as h, type ReactElement } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Route } from '../../app/Nav'
import { Refusal } from '../../app/Store'
import { Inbox, type JSON as Json, WikiChange } from '../../core/Models'
import { WikiChangeScreen, WikiChangesScreen, WikiScreen } from '../Wiki'
import { WikiWaitingCard } from '../WikiWaiting'
import { type Piece, clearScreen, onScreen } from './onScreen'

const { names, phone, succeeded } = vi.hoisted(() => ({
  succeeded: vi.fn(),
  names: (...all: string[]) => Object.fromEntries(all.map((name) => [name, name])),
  phone: { store: {} as Record<string, unknown>, nav: {} as Record<string, unknown> },
}))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({
  ...names('ActivityIndicator', 'Modal', 'Pressable', 'RefreshControl', 'ScrollView', 'Text', 'View'),
  Animated: { View: 'Animated.View', Value: class {} },
  PanResponder: { create: () => ({ panHandlers: { drags: true } }) },
  Platform: { OS: 'android' },
}))
vi.mock('expo-clipboard', () => ({}))
vi.mock('expo-haptics', () => ({}))
vi.mock('expo-web-browser', () => ({}))
vi.mock('expo-document-picker', () => ({}))
vi.mock('expo-file-system', () => ({}))
vi.mock('../../app/Nav', async (original) => ({ ...(await original<object>()), useNav: () => phone.nav, useTabShown: () => true }))
vi.mock('../../app/Store', () => ({
  Refusal: class extends Error {
    constructor(readonly why: string, readonly offline = false) { super(why) }
  },
  useStore: () => phone.store,
  useStoreRef: () => phone.store,
}))
vi.mock('../../ui/L10n', () => ({
  t: (x: string, ...args: unknown[]) => args.reduce<string>((out, arg) => out.replace(/%@|%lld/, String(arg)), x),
  tp: (x: string, count: number) => x.replace('%lld', String(count)),
}))
vi.mock('../../ui/When', () => ({ When: { ago: (at: number) => `às ${at}` } }))
vi.mock('../../ui/Theme', () => ({ alpha: () => '', body: () => ({}), useTheme: () => ({}) }))
vi.mock('../../ui/Components', () => names('MarkdownView'))
vi.mock('../../ui/Design', () => ({ ...names('GroupLabel', 'Icon', 'IconTile', 'Pill', 'PillButton'), Icons: { AutoMirrored: { Rounded: {} } }, card: () => ({}) }))
vi.mock('../../ui/Scaffolds', () => names('BarAction', 'Confirm', 'Screen', 'Sheet', 'WholeTitle'))
vi.mock('../YouForms', () => ({
  ...names('YouHalfButton', 'YouList', 'YouLoading', 'YouSearchField', 'YouSection', 'YouSegmented', 'YouSpinner', 'YouSwipeRow', 'YouUnavailable'),
  YouRows: ({ items, row }: { items: unknown[]; row: (item: unknown) => unknown }) => items.map(row),
  YouSwipe: class { constructor(readonly title: string, readonly icon: unknown, readonly color: unknown, readonly action: () => void) {} },
  rememberYouSuccess: () => succeeded,
  youWords: (e: { why: string }) => e.why,
}))

const change = (id: string, state = 'pending', at = 1): WikiChange => WikiChange.decode({ id, state, at, ops: [{ op: 'append', page: `Page ${id}`, text: 'x' }] })
const texts = (all: Piece[]): string[] => all.filter((p) => p.type === 'Text').map((p) => [p.props.children].flat().join(''))
type Swipe = { title: string; action: () => void }
const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
const DECIDED = 'Essa mudança já foi decidida.'
const ADMINS = 'Só quem administra decide as mudanças da wiki.'
const UNSURE = 'Não deu para saber se deu certo. Confira a lista antes de tentar de novo.'
const listed = (all: Piece[]): string[] => texts(all).filter((x) => x.startsWith('Page') || x === DECIDED)

/** The changes on the server, and what this phone asked of them. */
let server: WikiChange[]
let sent: string[]
let refusal: Refusal | null
let now: number
let opened: ReturnType<typeof vi.fn>
let closed: ReturnType<typeof vi.fn>
let told: ReturnType<typeof vi.fn>
beforeEach(() => {
  clearScreen()
  server = [change('a', 'pending', 3), change('b', 'conflict', 2), change('c', 'applied', 1)]
  sent = []
  refusal = null
  now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  opened = vi.fn()
  closed = vi.fn()
  told = vi.fn()
  succeeded.mockClear()
  phone.nav = { open: opened, close: closed }
  const answer = async <T>(value: () => T): Promise<T> => {
    if (refusal !== null) throw refusal
    return value()
  }
  const inState = (state: string): WikiChange[] => server.filter((c) => c.state === state)
  const decide = (id: string, state: string): WikiChange => {
    server = server.map((c) => (c.id === id && WikiChange.stillWaiting(c) !== null ? change(id, state, c.at) : c))
    return server.find((c) => c.id === id)!
  }
  phone.store = {
    phase: 'live', isAdmin: true, sessionVisit: 0, wikiRevision: 0, tell: told, agents: [], server: { pin: null },
    launch: (work: () => Promise<unknown>) => void work(),
    wikiChange: (id: string) => answer(() => server.find((c) => c.id === id) ?? null),
    wikiChanges: (state: string) => answer(() => inState(state)),
    waitingWikiChanges: () => answer(() => WikiChange.waiting(inState('pending'), inState('conflict'))),
    applyWikiChange: (id: string) => { sent.push(`apply ${id}`); return answer(() => decide(id, 'applied')) },
    refuseWikiChange: (id: string) => { sent.push(`refuse ${id}`); return answer(() => decide(id, 'refused')) },
    undoWikiChange: async (id: string) => void sent.push(`undo ${id}`),
    redoWikiChange: async (id: string) => void sent.push(`redo ${id}`),
    wiki: async () => ({ pages: [], pending: 2 }),
  }
})
/** Decided somewhere else: the server says that the wiki changed. */
const elsewhere = (...left: WikiChange[]): void => {
  server = left
  phone.store.wikiRevision = (phone.store.wikiRevision as number) + 1
}

describe('the card of the changes that wait', () => {
  const card = (wiki: Json): Piece[] => onScreen(h(WikiWaitingCard, { wiki: Inbox.decode({ wiki }).wiki! }))
  const buttons = (all: Piece[]) => all.filter((p) => p.type === 'Pressable').map((p) => p.props as Piece['props'] & { accessibilityRole?: string })

  test('says of each its pages, where it came from and when, and that a page changed since, also to a screen reader', () => {
    const all = card({ total: 2, newest: [{ id: 'a', at: 30, pages: ['Prices', 'Hours'], more: 4, source: 'Minutes' }, { id: 'b', at: 20, pages: ['Team'], conflict: true }] })
    expect(texts(all)).toEqual([
      'Mudanças na wiki esperando você · 2',
      'Prices, Hours e mais 4', 'De: Minutes · às 30',
      'Team', 'A página mudou depois', 'às 20',
    ])
    expect(buttons(all).map((b) => [b.accessibilityRole, b.accessibilityLabel])).toEqual([
      ['button', 'Prices, Hours e mais 4. De: Minutes. às 30'],
      ['button', 'Team. A página mudou depois. às 20'],
    ])
    // Larger letters take the lines they need.
    expect(all.filter((p) => p.props.numberOfLines !== undefined)).toEqual([])
  })

  test('opens each one, and the wiki for the ones that aren’t listed', () => {
    const all = card({ total: 4, newest: [{ id: 'a', pages: ['Prices'] }] })
    expect(texts(all).at(-1)).toBe('Ver mais 3 na wiki')
    for (const b of buttons(all)) b.onPress!()
    expect(opened.mock.calls).toEqual([[Route.WikiChange('a', true)], [Route.WikiChanges]])
  })

  test('offers no others when all are listed', () => {
    expect(buttons(card({ total: 1, newest: [{ id: 'a', pages: ['Prices'] }] }))).toHaveLength(1)
  })
})

test('the ones that wait are all in the wiki, those in conflict too, which can’t be applied as they are', async () => {
  const list = (): Piece[] => onScreen(h(WikiChangesScreen))
  list()
  await settled()
  const all = list()
  expect(texts(all).filter((x) => x.startsWith('Page') || x.startsWith('A página'))).toEqual(['Page a', 'Page b', 'A página mudou depois'])
  const swipes = all.filter((p) => p.type === 'YouSwipeRow').map((p) => p.props as { start?: { title: string } | null; end?: { title: string } })
  expect(swipes.map((s) => [s.start?.title, s.end?.title])).toEqual([['Aplicar', 'Descartar'], [undefined, 'Descartar']])
})

test.each([['start', 'refused'], ['end', 'applied']] as const)('one of them decided somewhere else before it was swiped to the %s leaves the list, and is not taken for done here', async (side, state) => {
  const list = (): Piece[] => onScreen(h(WikiChangesScreen))
  list()
  await settled()
  const [first] = list().filter((p) => p.type === 'YouSwipeRow').map((p) => p.props as { start?: Swipe | null; end?: Swipe })
  server = server.map((c) => (c.id === 'a' ? change('a', state, 3) : c))
  first![side]!.action()
  await settled()
  expect([phone.store.problem, listed(list())]).toEqual([DECIDED, ['Page b']])
})

describe('one of them swiped, with no answer', () => {
  type Row = { start?: Swipe | null; end?: Swipe | null }
  const list = (): Piece[] => onScreen(h(WikiChangesScreen))
  const tab = async (state?: string): Promise<Row[]> => {
    if (state !== undefined) (list().find((p) => p.type === 'YouSegmented')!.props as { onSelect?: (state: string) => void }).onSelect!(state)
    list()
    await settled()
    return list().filter((p) => p.type === 'YouSwipeRow').map((p) => p.props as Row)
  }
  /** The next decision gets to the server or not, and its answer is lost once `cut`. */
  const loses = (arrives: boolean, cut: Promise<void> = Promise.resolve()): void => {
    for (const call of ['applyWikiChange', 'refuseWikiChange']) {
      const ask = phone.store[call] as (id: string) => Promise<unknown>
      phone.store[call] = async (id: string) => {
        phone.store[call] = ask
        if (arrives) await ask(id)
        await cut
        throw new Refusal('Sem conexão', true)
      }
    }
  }

  test.each([['Aplicar', 'start'], ['Descartar', 'end']] as const)('is read again: decided, it leaves without an error, and otherwise it stays with the reason: %s', async (_what, side) => {
    const [first] = await tab()
    loses(false)
    first![side]!.action()
    await settled()
    expect([phone.store.problem, listed(list())]).toEqual(['Sem conexão', ['Page a', 'Page b']])
    phone.store.problem = null
    loses(true)
    first![side]!.action()
    await settled()
    expect([phone.store.problem, listed(list())]).toEqual([null, ['Page b']])
  })

  test('is told as decided when somebody else did it otherwise, and as in conflict when a page changed since', async () => {
    const [first] = await tab()
    loses(false)
    server = server.map((c) => (c.id === 'a' ? change('a', 'conflict', 3) : c))
    first!.start!.action()
    await settled()
    expect([phone.store.problem, listed(list())]).toEqual(['A página mudou desde que o curador escreveu essa mudança. Abra pra ver.', ['Page a', 'Page b']])
    loses(false)
    server = server.map((c) => (c.id === 'a' ? change('a', 'refused', 3) : c))
    first!.start!.action()
    await settled()
    expect([phone.store.problem, listed(list())]).toEqual([DECIDED, ['Page b']])
  })

  test('stays with the reason of the decision when it can’t be read either', async () => {
    const [first] = await tab()
    phone.store.applyWikiChange = async () => { throw new Refusal('Only an administrator') }
    refusal = new Refusal('Sem conexão', true)
    first!.start!.action()
    await settled()
    expect([phone.store.problem, listed(list())]).toEqual(['Only an administrator', ['Page a', 'Page b']])
  })

  test('doesn’t bring back another one decided while it was read', async () => {
    const [first, second] = await tab()
    let answer: (c: WikiChange) => void = () => {}
    phone.store.wikiChange = () => new Promise<WikiChange>((read) => { answer = read })
    loses(false)
    first!.start!.action()
    await settled()
    phone.store.refuseWikiChange = async () => change('b', 'refused', 2)
    second!.end!.action()
    await settled()
    expect([phone.store.problem, listed(list())]).toEqual([undefined, ['Page a']])
    answer(change('a', 'pending', 3))
    await settled()
    expect([phone.store.problem, listed(list())]).toEqual(['Sem conexão', ['Page a']])
  })

  test('stays in the tab of the applied ones, when that is the one open by then', async () => {
    const [first] = await tab()
    let cut: () => void = () => {}
    loses(true, new Promise((done) => { cut = done }))
    first!.start!.action()
    await tab('applied')
    expect(listed(list())).toEqual(['Page a', 'Page c'])
    cut()
    await settled()
    expect([phone.store.problem, listed(list())]).toEqual([undefined, ['Page a', 'Page c']])
  })

  test('tells nothing to who is out of this server by then', async () => {
    const [first] = await tab()
    for (const arrives of [false, true]) {
      loses(arrives)
      first!.end!.action()
      server = server.map((c) => (arrives && c.id === 'a' ? change('a', 'applied', 3) : c))
      phone.store.phase = 'signedOut'
      await settled()
      expect(phone.store.problem).toBeUndefined()
      phone.store.phase = 'live'
    }
  })

  test('refreshes after a redo with no answer and reports uncertainty even if someone discarded the old proposal', async () => {
    const [conflict] = await tab('conflict')
    const redo = vi.fn(async () => { throw new Refusal('Sem conexão', true) })
    phone.store.redoWikiChange = redo
    const read = vi.fn(async () => change('b', 'refused', 2))
    phone.store.wikiChange = read
    let answer = (_changes: WikiChange[]) => {}
    phone.store.wikiChanges = () => new Promise<WikiChange[]>((resolve) => { answer = resolve })
    conflict!.end!.action()
    await settled()
    expect(phone.store.problem).toBeUndefined()
    expect(listed(list())).toEqual(['Page b'])
    server = [change('b', 'refused', 2)]
    answer(server.filter((change) => change.state === 'conflict'))
    await settled()
    expect([phone.store.problem, listed(list())]).toEqual([UNSURE, []])
    expect(redo).toHaveBeenCalledExactlyOnceWith('b')
    expect(read).not.toHaveBeenCalled()
  })

  test('refreshes after an acknowledged redo with no warning', async () => {
    const [conflict] = await tab('conflict')
    phone.store.redoWikiChange = async () => { server = [change('b', 'refused', 2), change('d', 'pending', 4)] }
    conflict!.end!.action()
    await settled()
    expect([phone.store.problem, listed(list())]).toEqual([undefined, []])
    await tab('pending')
    expect(listed(list())).toEqual(['Page d'])
  })

  test.each(['administrator access', 'session'])('does not use a successful apply answer after losing %s', async (access) => {
    const [first] = await tab()
    let answer = (_change: WikiChange) => {}
    phone.store.applyWikiChange = () => new Promise<WikiChange>((resolve) => { answer = resolve })
    first!.start!.action()
    if (access === 'session') phone.store.sessionVisit = 1
    else phone.store.isAdmin = false
    answer(change('a', 'applied'))
    await settled()
    await tab()
    expect(listed(list())).toEqual(['Page a', 'Page b'])
    expect(phone.store.problem).toBeUndefined()
    expect(succeeded).not.toHaveBeenCalled()
  })

  test.each(['administrator access', 'session'])('does not reconcile or report an unanswered decision after losing %s', async (access) => {
    const [first] = await tab()
    const read = vi.fn(async () => change('a', 'pending', 3))
    phone.store.wikiChange = read
    let cut = () => {}
    loses(false, new Promise((resolve) => { cut = resolve }))
    first!.start!.action()
    if (access === 'session') phone.store.sessionVisit = 1
    else phone.store.isAdmin = false
    cut()
    await settled()
    expect(phone.store.problem).toBeUndefined()
    expect(read).not.toHaveBeenCalled()
    expect(succeeded).not.toHaveBeenCalled()
  })

  test('does not report a lost redo when admin access ends during the refresh', async () => {
    const [conflict] = await tab('conflict')
    phone.store.redoWikiChange = async () => { throw new Refusal('Sem conexão', true) }
    let answer = (_changes: WikiChange[]) => {}
    phone.store.wikiChanges = () => new Promise<WikiChange[]>((resolve) => { answer = resolve })
    conflict!.end!.action()
    await settled()
    phone.store.isAdmin = false
    answer([])
    await settled()
    expect(phone.store.problem).toBeUndefined()
    expect(listed(list())).toEqual(['Page b'])
  })

  test('to be suggested again and refused, says why, and leaves once somebody discarded it', async () => {
    const [conflict] = await tab('conflict')
    phone.store.redoWikiChange = async () => { throw new Refusal('It changed meanwhile') }
    server = [change('b', 'refused', 2)]
    conflict!.end!.action()
    await settled()
    expect([phone.store.problem, listed(list())]).toEqual(['It changed meanwhile', []])
  })
})

test('they are read again when the line is back', async () => {
  const list = (): Piece[] => onScreen(h(WikiChangesScreen))
  list()
  await settled()
  phone.store.phase = 'offline'
  list()
  await settled()
  server = [change('b', 'conflict', 2)]
  phone.store.phase = 'live'
  list()
  await settled()
  expect(listed(list())).toEqual(['Page b'])
})

test('an older read of them that answers last doesn’t bring back one decided since', async () => {
  const answers: Array<(all: WikiChange[]) => void> = []
  phone.store.waitingWikiChanges = () => new Promise<WikiChange[]>((answer) => answers.push(answer))
  const list = (): Piece[] => onScreen(h(WikiChangesScreen))
  list()
  elsewhere(change('b', 'conflict', 2))
  list()
  answers[1]!(server)
  await settled()
  answers[0]!([change('a', 'pending', 3), ...server])
  await settled()
  expect(listed(list())).toEqual(['Page b'])
})

describe('a change opened from what needs this person', () => {
  const screen = (id: string, waiting = true): ReactElement => h(WikiChangeScreen, { id, waiting })
  /** What is there once all it asked for came. */
  const shown = async (place: ReactElement): Promise<Piece[]> => {
    for (let i = 0; i < 3; i += 1) {
      onScreen(place)
      await settled()
    }
    return onScreen(place)
  }
  const buttons = (all: Piece[]) => all.filter((p) => p.type === 'YouHalfButton').map((p) => p.props)
  const press = (all: Piece[], title: string): void => buttons(all).find((b) => b.title === title)!.onClick!()
  const title = (all: Piece[]): string | undefined => all.find((p) => p.type === 'Screen')!.props.title

  test('is the change, to apply or discard; in conflict, only to discard', async () => {
    const a = await shown(screen('a'))
    expect([title(a), buttons(a).map((b) => b.title)]).toEqual(['Page a', ['Descartar', 'Aplicar']])
    clearScreen()
    const b = await shown(screen('b'))
    expect([title(b), buttons(b).map((x) => x.title)]).toEqual(['Page b', ['Descartar']])
  })

  test.each([['decided already', 'c'], ['gone', 'nobody']])('%s, gives its place to the ones that still wait, without an error', async (_what, id) => {
    const all = await shown(screen(id))
    expect([title(all), listed(all)]).toEqual(['Mudanças na wiki', [DECIDED, 'Page a', 'Page b']])
    expect(all.some((p) => p.type === 'YouUnavailable')).toBe(false)
  })

  test('decided somewhere else while it is open here, does the same', async () => {
    await shown(screen('a'))
    elsewhere(change('a', 'refused'), change('b', 'conflict'))
    expect(listed(await shown(screen('a')))).toEqual([DECIDED, 'Page b'])
  })

  test.each([['Aplicar', 'refused'], ['Descartar', 'applied']])('decided somewhere else and tapped before the news came, isn’t taken for done here: %s', async (what, state) => {
    for (const waiting of [true, false]) {
      clearScreen()
      server = [change('a')]
      const before = await shown(screen('a', waiting))
      server = [change('a', state)]
      now += 600
      press(before, what)
      expect(texts(await shown(screen('a', waiting)))).toContain(DECIDED)
      expect(closed).not.toHaveBeenCalled()
    }
  })

  test('without a line is an error, not a decision, and opens when the line is back', async () => {
    refusal = new Refusal('Sem conexão', true)
    const all = await shown(screen('a'))
    expect(all.find((p) => p.type === 'YouUnavailable')!.props).toMatchObject({ title: 'Não consegui abrir', detail: 'Sem conexão' })
    expect(texts(all)).not.toContain(DECIDED)
    phone.store.phase = 'offline'
    await shown(screen('a'))
    refusal = null
    phone.store.phase = 'live'
    expect(title(await shown(screen('a')))).toBe('Page a')
  })

  test('with no answer to a decision, stays with the reason, and shows what it became once that is known', async () => {
    const before = await shown(screen('a'))
    now += 600
    refusal = new Refusal('Sem conexão', true)
    press(before, 'Aplicar')
    const lost = await shown(screen('a'))
    expect([title(lost), texts(lost).includes('Sem conexão'), buttons(lost).map((b) => b.enabled)]).toEqual(['Page a', true, [true, true]])
    // The app hears that the line is gone only then: the reason stays until it is back.
    phone.store.phase = 'offline'
    expect(texts(await shown(screen('a')))).toContain('Sem conexão')
    refusal = null
    phone.store.phase = 'live'
    expect(texts(await shown(screen('a')))).not.toContain('Sem conexão')
    // It had arrived.
    elsewhere(change('a', 'applied'))
    expect(texts(await shown(screen('a')))).toContain(DECIDED)
  })

  test.each(['Aplicar', 'Descartar'])('with no answer to a decision that arrived, is read again at once: %s', async (what) => {
    for (const waiting of [true, false]) {
      clearScreen()
      server = [change('a'), change('b', 'conflict')]
      const before = await shown(screen('a', waiting))
      now += 600
      phone.store[what === 'Aplicar' ? 'applyWikiChange' : 'refuseWikiChange'] = async () => {
        server = [change('a', what === 'Aplicar' ? 'applied' : 'refused'), change('b', 'conflict')]
        throw new Refusal('Sem conexão', true)
      }
      press(before, what)
      const all = await shown(screen('a', waiting))
      expect([listed(all), buttons(all), closed.mock.calls]).toEqual([waiting ? [DECIDED, 'Page b'] : ['Page a', DECIDED], [], []])
    }
  })

  test('isn’t taken for one that waits by an older read of it that answers last', async () => {
    const answers: Array<(c: WikiChange) => void> = []
    phone.store.wikiChange = () => new Promise<WikiChange>((answer) => answers.push(answer))
    onScreen(screen('a', false))
    elsewhere(change('a', 'applied'))
    onScreen(screen('a', false))
    answers[1]!(change('a', 'applied'))
    await settled()
    answers[0]!(change('a'))
    await settled()
    expect([title(onScreen(screen('a', false))), buttons(onScreen(screen('a', false)))]).toEqual(['Page a', []])
  })

  test('refused by the server, says why and stays to be decided', async () => {
    const before = await shown(screen('a'))
    now += 600
    phone.store.applyWikiChange = async () => { throw new Refusal('Only an administrator') }
    press(before, 'Aplicar')
    const all = await shown(screen('a'))
    expect([title(all), texts(all).includes('Only an administrator')]).toEqual(['Page a', true])
  })

  test.each([['Aplicar', 'apply a'], ['Descartar', 'refuse a']])('%s decides it and closes this screen, wherever this person is by then', async (what, asked) => {
    const before = await shown(screen('a'))
    now += 600
    press(before, what)
    await settled()
    expect([sent, closed.mock.calls]).toEqual([[asked], [[Route.WikiChange('a', true)]]])
    // The other screens of the wiki read again, without waiting for the server to say that it changed.
    expect(phone.store.wikiRevision).toBe(1)
    // While it goes away, its own decision doesn't turn it into the ones that still wait.
    const going = await shown(screen('a'))
    expect([title(going), buttons(going).some((b) => b.enabled)]).toEqual(['Page a', false])
  })

  test.each([
    ['is no longer an administrator', { isAdmin: false }, 'Só quem administra decide as mudanças da wiki.'],
    ['is out of this server', { phase: 'signedOut' }, 'O acesso a este servidor não vale mais'],
  ])('brought to someone who %s, isn’t shown any more, nor are the others, though the server still answers', async (_who, now, why) => {
    for (const id of ['a', 'c']) {
      clearScreen()
      Object.assign(phone.store, { isAdmin: true, phase: 'live' })
      expect(texts(await shown(screen(id))).join()).toContain('Page a')
      Object.assign(phone.store, now)
      const all = await shown(screen(id))
      expect([title(all), texts(all), buttons(all), all.find((p) => p.type === 'YouUnavailable')!.props.title]).toEqual(['Mudança', [], [], why])
    }
  })

  // The app leaves how the line is to the screen of a change, also when something else took the change's place on it.
  test.each([
    ['the change', 'a', {}, 1],
    ['the ones that still wait', 'c', {}, 1],
    ['why it is not shown any more', 'a', { isAdmin: false }, 1],
    ['the list of the wiki, where the app says it', null, {}, 0],
  ])('without a line, says so over %s', async (_what, id, now, times) => {
    const place = id === null ? h(WikiChangesScreen) : screen(id)
    const said = async (): Promise<string[]> => texts(await shown(place)).filter((x) => x === 'Sem conexão: tentando de novo')
    expect(await said()).toEqual([])
    Object.assign(phone.store, now, { phase: 'offline' })
    expect(await said()).toHaveLength(times)
  })

  test('takes no decision from the second tap of a double one on its line', async () => {
    const all = await shown(screen('a'))
    now += 200
    press(all, 'Aplicar')
    await settled()
    expect([sent, told.mock.calls.length]).toEqual([[], 1])
  })

  test('opened in the wiki and decided somewhere else, says so for as long as it is there', async () => {
    await shown(screen('a', false))
    for (let i = 0; i < 2; i += 1) {
      elsewhere(change('a', 'applied'))
      const all = await shown(screen('a', false))
      expect([title(all), listed(all), buttons(all)]).toEqual(['Page a', ['Page a', DECIDED], []])
    }
    // Gone altogether, as when its source is removed on an older server.
    elsewhere()
    const all = await shown(screen('a', false))
    expect(buttons(all)).toEqual([])
    expect(all.find((p) => p.type === 'YouUnavailable')!.props).toMatchObject({ detail: DECIDED })
  })

  test('from the list of the decided ones, stays as it is', async () => {
    const all = await shown(screen('c', false))
    expect([title(all), buttons(all), texts(all).includes(DECIDED)]).toEqual(['Page c', [], false])
  })
})

describe('who doesn’t administer', () => {
  type Row = { start?: Swipe | null; end?: Swipe | null }
  const WAIT = 'Arraste pra direita pra aplicar, pra esquerda pra descartar. Toque pra ver o que muda.'
  const shown = async (place: ReactElement): Promise<Piece[]> => {
    for (let i = 0; i < 3; i += 1) {
      onScreen(place)
      await settled()
    }
    return onScreen(place)
  }
  /** The list of one of the tabs. */
  const tab = async (state: string): Promise<Piece[]> => {
    const first = await shown(h(WikiChangesScreen))
    if (state === 'pending') return first
    const tabs = first.find((p) => p.type === 'YouSegmented')!.props as { onSelect?: (state: string) => void }
    tabs.onSelect!(state)
    return shown(h(WikiChangesScreen))
  }
  const rows = (all: Piece[]): Row[] => all.filter((p) => p.type === 'YouSwipeRow').map((p) => p.props as Row)
  const swipes = (all: Piece[]): string[][] => rows(all).map((r) => [r.start, r.end].flatMap((s) => (s ? [s.title] : [])))
  const footers = (all: Piece[]): unknown[] => all.filter((p) => p.type === 'YouSection').map((p) => p.props.footer ?? null)
  const buttons = (all: Piece[]): (string | undefined)[] => all.filter((p) => p.type === 'YouHalfButton').map((p) => p.props.title)
  const TABS = [
    ['pending', ['Page a', 'Page b'], [['Aplicar', 'Descartar'], ['Descartar']], WAIT],
    ['applied', ['Page c'], [['Desfazer']], null],
    ['conflict', ['Page b'], [['Refazer']], null],
  ] as const

  test.each(TABS)('reads the changes of a tab and has nothing to swipe on them, unlike who does: %s', async (state, pages, offered, footer) => {
    const mine = await tab(state)
    expect([listed(mine), swipes(mine), footers(mine), texts(mine).includes(ADMINS)]).toEqual([pages, offered, [footer], false])
    clearScreen()
    phone.store.isAdmin = false
    const all = await tab(state)
    expect([listed(all), swipes(all), footers(all), texts(all).includes(ADMINS)]).toEqual([pages, pages.map(() => []), [null], true])
    const line = all.find((p) => p.type === 'Pressable')!
    line.props.onPress!()
    expect(opened).toHaveBeenLastCalledWith(Route.WikiChange(pages[0].slice(-1)))
  })

  // The app keeps who this is, and forgets the people: whoever administered no longer seems to.
  test('and lost the access with it open, is told that, and not that they don’t administer', async () => {
    const GONE = 'O acesso a este servidor não vale mais'
    for (const isAdmin of [true, false]) {
      for (const place of [h(WikiChangesScreen), h(WikiChangeScreen, { id: 'a' })]) {
        clearScreen()
        Object.assign(phone.store, { isAdmin: true, phase: 'live' })
        await shown(place)
        Object.assign(phone.store, { isAdmin, phase: 'signedOut' })
        const all = await shown(place)
        expect([texts(all).filter((x) => x === GONE || x === ADMINS), swipes(all).flat(), buttons(all)]).toEqual([[GONE], [], []])
      }
    }
  })

  test('isn’t told, with none waiting, that they come to be approved', async () => {
    server = []
    const why = async (): Promise<unknown> => (await shown(h(WikiChangesScreen))).find((p) => p.type === 'YouUnavailable')!.props
    expect(await why()).toMatchObject({ detail: 'Quando o curador quiser guardar algo novo na wiki, aparece aqui pra você aprovar.' })
    phone.store.isAdmin = false
    expect(await why()).toMatchObject({ detail: 'Quando o curador quiser guardar algo novo na wiki, aparece aqui.' })
  })

  test('is told in the wiki how many wait, not that they wait for this person', async () => {
    const said = async (): Promise<string[]> => texts(await shown(h(WikiScreen, { embedded: true }))).filter((x) => x.includes('mudanças'))
    expect(await said()).toEqual(['2 mudanças esperando sua aprovação'])
    phone.store.isAdmin = false
    expect(await said()).toEqual(['2 mudanças esperando aprovação'])
  })

  test.each([['a', ['Descartar', 'Aplicar']], ['b', ['Descartar']]])('reads the whole change, with why it has no buttons in their place: %s', async (id, offered) => {
    const place = h(WikiChangeScreen, { id })
    const mine = await shown(place)
    expect([buttons(mine), texts(mine).includes(ADMINS)]).toEqual([offered, false])
    phone.store.isAdmin = false
    const all = await shown(place)
    expect([listed(all), buttons(all), texts(all).includes(ADMINS)]).toEqual([[`Page ${id}`], [], true])
    phone.store.isAdmin = true
    expect(buttons(await shown(place))).toEqual(offered)
  })

  test('is told nothing of it on a change that nobody is to decide any more', async () => {
    phone.store.isAdmin = false
    const all = await shown(h(WikiChangeScreen, { id: 'c' }))
    expect([listed(all), buttons(all), texts(all).includes(ADMINS)]).toEqual([['Page c'], [], false])
  })

  test.each(TABS)('and stopped with the list open, loses its swipes at once, and one on its way asks nothing: %s', async (state) => {
    const before = await tab(state)
    phone.store.isAdmin = false
    for (const row of rows(before)) for (const side of [row.start, row.end]) side?.action()
    await settled()
    // Drawn again and nothing else: no answer of the server is waited for.
    expect([sent, swipes(onScreen(h(WikiChangesScreen))).flat(), phone.store.problem]).toEqual([[], [], undefined])
  })

  test.each(['Aplicar', 'Descartar'])('and stopped with the change open, loses its buttons at once, and a tap on its way asks nothing: %s', async (what) => {
    const place = h(WikiChangeScreen, { id: 'a' })
    const before = await shown(place)
    now += 600
    phone.store.isAdmin = false
    before.find((p) => p.type === 'YouHalfButton' && p.props.title === what)!.props.onClick!()
    await settled()
    expect([sent, buttons(onScreen(place)), told.mock.calls]).toEqual([[], [], []])
  })

  test('has a line that stays in place and offers a screen reader nothing but to open it', async () => {
    const { YouSwipeRow, YouSwipe } = await vi.importActual<typeof import('../YouForms')>('../YouForms')
    const line = (end: InstanceType<typeof YouSwipe> | null): Piece[] => onScreen(h(YouSwipeRow, { end }, h('Text', null, 'Page a')))
    const moves = (all: Piece[]): [unknown[], boolean] => [
      all.flatMap((p) => (p.props as { accessibilityActions?: { label: string }[] }).accessibilityActions ?? []).map((a) => a.label),
      all.some((p) => (p.props as { drags?: boolean }).drags === true),
    ]
    expect(moves(line(new YouSwipe('Descartar', 'x' as never, 'red', () => {})))).toEqual([['Descartar'], true])
    clearScreen()
    expect([moves(line(null)), texts(line(null))]).toEqual([[[], false], ['Page a']])
  })
})

// Its screens have no tests: what decides is in the tests of its core (WikiWaitingTests.swift), and here, that they ask it.
test('the iPhone asks the same of its core', () => {
  const swift = (file: string): string => readFileSync(new URL(`../../../../ios/Tucano/${file}.swift`, import.meta.url), 'utf8')
  const store = swift('Store')
  expect(store).toContain('Need.all(asked: asked, proposals: proposals(), documents: waitingDocuments, wiki: inbox?.wiki, limits: nearLimits, room: nearRoom)')
  expect(store).toContain('var waitingCount: Int { Need.count(needs) }')
  const today = swift('Today')
  expect(today).toContain('private var needs: [Need] { store.needs }')
  expect(today).toContain('case .wiki(let w): shell { WikiWaitingCard(wiki: w) }')
  expect(today).toContain('if let wiki = store.inbox?.wiki { WikiWaitingCard(wiki: wiki).card() }')
  expect(swift('WikiWaiting')).toContain('store.go(.wikiChange(c.id, waiting: true))')
  const review = swift('WikiReview')
  expect(review).toContain('let waits = WikiChange.stillWaiting(c) != nil\n        if waiting, !waits { over = true; return }')
  expect(review.split('guard visit == store.sessionVisit, mine == loads, asked == state, current() else { return }')).toHaveLength(3)
  expect(review).toContain('if over { WikiChangesScreen(decided: true).lineNotice(at: .bottom) } else { one }')
  expect(review).toContain('asked == "pending" ? try await store.waitingWikiChanges()')
  expect(review).toContain('if waiting, let out {')
  expect(review).toContain('phase == .signedOut ? "O acesso a este servidor não vale mais" : !isAdmin ? "Só quem administra decide as mudanças da wiki." : nil')
  expect(review.split('private var out: LocalizedStringKey? { store.keptFromDeciding }')).toHaveLength(3)
  expect(review).toContain('if done?.state != (apply ? "applied" : "refused") {')
  expect(review).toContain('if store.phase == .live { error = nil }')
  // Only who administers has what decides a change, and what was on its way when they stopped asks nothing.
  expect(review).toContain('let may = c.decisions(admin: out == nil, in: state)')
  expect(review).toContain('foot(c.decisions(admin: out == nil))')
  expect(review.match(/Button(?:\("(?:Aplicar|Descartar|Desfazer|Refazer)"| \{ Task \{ await decide\().*/gu)?.map((line) => line.trim())).toHaveLength(6)
  for (const [may, button] of [
    ['apply', 'Button("Aplicar", systemImage: "checkmark") { decide { await apply(c, current: $0) } }'],
    ['refuse', 'Button("Descartar", systemImage: "xmark") { decide { await refuse(c, current: $0) } }.tint(Theme.dangerFill)'],
    ['undo', 'Button("Desfazer", systemImage: "arrow.uturn.backward") { decide { await undo(c, current: $0) } }'],
    ['redo', 'Button("Refazer", systemImage: "arrow.clockwise") { decide { await redo(c, current: $0) } }'],
    ['refuse', '\n                    Button { Task { await decide(false) } }'],
    ['apply', '\n                    Button { Task { await decide(true) } }'],
  ]) expect(review).toContain(`if may.contains(.${may}) {${button.startsWith('\n') ? '' : ' '}${button}`)
  expect(review).toContain('let current: CurrentDecision = { visit == store.sessionVisit && out == nil }')
  expect(review).toMatch(/Task \{\n +guard current\(\) else \{ return \}\n +await work\(current\)/u)
  expect(review).toMatch(/func decide\(_ apply: Bool\) async \{\n(?: +\/\/.*\n)? +guard out == nil else \{ return \}/u)
  expect(review).toContain('            if let out { Text(out).foregroundStyle(Theme.text2)')
  expect(review).toContain('        if let out {\n            Text(out).font(.callout)')
  expect(review).toContain('if out == nil { Text("Arraste pra direita')
  expect(review).toMatch(/description: out == nil\n +\? Text\("Quando[^"]+ pra você aprovar\."\)\n +: Text\("Quando[^"]+ aparece aqui\."\)/u)
  expect(swift('WikiScreens')).toContain('store.isAdmin ? "\\(count) mudanças esperando sua aprovação" : "\\(count) mudanças esperando aprovação"')
  // A decision with no answer is read again before anything is said of it.
  for (const decision of [
    '.apply, ask: { try await store.applyWikiChange(c.id) }',
    '.refuse, ask: { try await store.refuseWikiChange(c.id, current: current) }',
  ]) expect(review).toContain(`try await WikiDesk.decided(${decision}, read: { try await readDecision(c, current: current) })\n            guard current() else { return }`)
  expect(review.split('leaves(c, now: done)')).toHaveLength(3)
  // Suggesting it again reads the list after a failure too.
  const redo = review.slice(review.indexOf('private func redo('), review.indexOf('struct WikiChangeRow'))
  expect(redo).toContain('try await store.request(.wikiRedoChange(c.id))')
  expect(redo).toContain('problem = refused(error) ? error.localizedDescription')
  expect(redo).toContain(UNSURE)
  expect(redo).toContain('await load(current: current)\n        if current(), let problem')
  expect(review).toContain('if state != now?.state { changes?.removeAll { $0.id == c.id } }')
  expect(review).toContain('if current() { store.problem = error.localizedDescription }')
  expect(review).toContain('if current(), let problem { store.problem = problem }')
  expect(review).toContain('await read(afterDeciding: true)')
  expect(review).toContain('if !Task.isCancelled, afterDeciding || !busy { show(c) }')
  // Both read again when the wiki changes and when the line is back.
  expect(review).toContain(".task(id: \"\\(store.sessionVisit)\\(store.wikiRevision)\\(store.phase == .live)\")")
  expect(review).toContain(".task(id: \"\\(store.wikiRevision)\\(store.phase == .live)\")")
})
