import { readFileSync } from 'node:fs'
import { createElement as h } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Route } from '../../app/Nav'
import { Refusal } from '../../app/Store'
import { type JSON as Json, WikiPage } from '../../core/Models'
import { WikiDesk } from '../../core/WikiDesk'
import { WikiHistoryScreen, WikiPageScreen } from '../Wiki'
import { type Piece, clearScreen, onScreen } from './onScreen'

const { names, phone } = vi.hoisted(() => ({
  names: (...all: string[]) => Object.fromEntries(all.map((name) => [name, name])),
  phone: { store: {} as Record<string, unknown>, nav: {} as Record<string, unknown>, shown: true },
}))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => names('ActivityIndicator', 'Modal', 'Pressable', 'RefreshControl', 'ScrollView', 'Text', 'View'))
vi.mock('expo-document-picker', () => ({}))
vi.mock('expo-file-system', () => ({}))
vi.mock('../../app/Nav', async (original) => ({ ...(await original<object>()), useNav: () => phone.nav, useTabShown: () => phone.shown }))
vi.mock('../../app/Store', () => ({
  Refusal: class extends Error {
    constructor(readonly why: string, readonly offline = false) { super(why) }
  },
  useStore: () => phone.store,
}))
vi.mock('../../ui/L10n', () => ({ t: (x: string, ...args: unknown[]) => args.reduce<string>((out, arg) => out.replace('%@', String(arg)), x) }))
vi.mock('../../ui/When', () => ({ When: { ago: () => 'agora' } }))
vi.mock('../../ui/Theme', () => ({ alpha: () => '', body: () => ({}), useTheme: () => ({}) }))
vi.mock('../../ui/Components', () => names('MarkdownView'))
vi.mock('../../ui/Design', () => ({ ...names('GroupLabel', 'Icon', 'IconTile', 'Pill', 'PillButton'), Icons: {}, card: () => ({}) }))
vi.mock('../../ui/Scaffolds', () => names('BarAction', 'Confirm', 'Screen', 'Sheet', 'WholeTitle'))
vi.mock('../Connectors', () => names('YouSearchField'))
vi.mock('../YouForms', () => ({
  ...names('YouBarMenu', 'YouDiscardAsk', 'YouField', 'YouList', 'YouLoading', 'YouRow', 'YouSection', 'YouSpinner', 'YouUnavailable'),
  YouMenuItem: class { constructor(readonly title: string, _icon: unknown, _red: boolean, readonly onClick: () => void) {} },
  YouRows: ({ items, row }: { items: unknown[]; row: (item: unknown) => unknown }) => items.map(row),
  youWords: (e: { why: string }) => e.why,
}))

/** The wiki on the server: what each page is, and what it was sent. */
let page: { body: string; hash: string } | null
let sent: [string, Json][]
let answers: (() => void)[]
let held: boolean
let refused: boolean
let lost: boolean
const request = async (method: string, params: Record<string, Json>): Promise<Json | null> => {
  if (method === 'wikiPage') return page && { title: 'Hours', ...page }
  if (method === 'wikiHistory') return [{ id: 1, at: 1, action: 'create', after: 'Open at 8' }, { id: 2, at: 2, action: 'edit', after: page?.body ?? 'x' }]
  sent.push([method, params])
  if (held) await new Promise<void>((go) => answers.push(go))
  if (lost) throw new Refusal('No line', true)
  if (refused) throw new Refusal('Not yours')
  if (params.expectedHash !== (page?.hash ?? '')) throw new Refusal('This page changed')
  page = method === 'wikiRemove' ? null : { body: 'Open at 8', hash: 'restored' }
  return null
}

beforeEach(() => {
  clearScreen()
  page = { body: 'Open at 9', hash: 'h1' }
  sent = []
  answers = []
  held = false
  refused = false
  lost = false
  phone.shown = true
  phone.nav = { back: vi.fn(), close: vi.fn(), open: vi.fn() }
  phone.store = {
    phase: 'live', wikiRevision: 0, problem: null, wikiDesk: new WikiDesk({ request }), agent: () => null,
    wikiPage: async () => WikiPage.decode(await request('wikiPage', {}) as Json),
    saveWikiPage: vi.fn(async () => WikiPage.decode({ title: 'Hours', body: 'Mine', hash: 'h9' })),
    launch: (work: () => Promise<unknown>) => void work(),
  }
})

const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
const find = (pieces: Piece[], type: string): Record<string, never> | undefined => pieces.find((p) => p.type === type)?.props as never
const call = (props: Record<string, unknown> | undefined, what: string): unknown => (props![what] as () => unknown)()

describe('a page on screen', () => {
  const draw = () => onScreen(h(WikiPageScreen, { title: 'Hours' }))
  const asks = () => find(draw(), 'Confirm') as { title: string; action: string } | undefined
  const pick = (title: string): void => {
    const menu = (find(draw(), 'Screen') as unknown as { actions: { props: { items: { title: string; onClick: () => void }[] } } }).actions
    menu.props.items.find((i) => i.title === title)!.onClick()
  }
  /** The news of a change: the page behind whatever is open is read again. */
  const news = async (body: string, hash: string): Promise<void> => {
    page = { body, hash }
    phone.store.wikiRevision = (phone.store.wikiRevision as number) + 1
    draw()
    await settled()
  }

  test('is deleted as it was when that was asked for, even when news of it came meanwhile', async () => {
    draw()
    await settled()
    pick('Apagar página')
    await news('Open at 10', 'h2')
    call(find(draw(), 'Confirm'), 'onConfirm')
    call(find(draw(), 'Confirm'), 'onDismiss')
    await settled()
    expect(sent).toEqual([['wikiRemove', { title: 'Hours', expectedHash: 'h1' }]])
    expect(phone.nav.close).not.toHaveBeenCalled()
    expect(asks()).toMatchObject({ title: 'A página mudou', action: 'Apagar mesmo assim' })
    call(find(draw(), 'Confirm'), 'onConfirm')
    await settled()
    expect(sent[1]).toEqual(['wikiRemove', { title: 'Hours', expectedHash: 'h2' }])
    expect(phone.nav.close).toHaveBeenCalledExactlyOnceWith(Route.Wiki('Hours'))
    expect(phone.store.problem).toBeNull()
  })

  test('that nobody can tell was deleted stays open and says so, but not to who signed out', async () => {
    for (const phase of ['live', 'signedOut']) {
      phone.store.phase = phase
      phone.store.problem = null
      lost = true
      draw()
      await settled()
      pick('Apagar página')
      call(find(draw(), 'Confirm'), 'onConfirm')
      await settled()
      expect(phone.nav.close).not.toHaveBeenCalled()
      expect(phone.store.problem).toBe(phase === 'live' ? 'Não deu para saber se a página foi apagada. Confira antes de tentar de novo.' : null)
    }
    expect(sent).toHaveLength(2)
  })

  test('two quick taps delete it once, and the wait lasts until the answer', async () => {
    draw()
    await settled()
    held = true
    pick('Apagar página')
    const ask = find(draw(), 'Confirm')
    call(ask, 'onConfirm')
    call(ask, 'onConfirm')
    await settled()
    expect(sent).toHaveLength(1)
    const actions = () => (find(draw(), 'Screen') as unknown as { actions: { type: string } }).actions.type
    expect(actions()).toBe('YouSpinner')
    answers[0]!()
    await settled()
    expect(actions()).toBe('YouBarMenu')
    expect(phone.nav.close).toHaveBeenCalledTimes(1)
  })

  test('that changed asks nothing over another page opened from it, and says which one it was', async () => {
    draw()
    await settled()
    held = true
    pick('Apagar página')
    const ask = find(draw(), 'Confirm')
    call(ask, 'onConfirm')
    call(ask, 'onDismiss')
    // A link of the page is tapped: this screen stays alive under the other.
    phone.shown = false
    draw()
    page = { body: 'Open at 10', hash: 'h2' }
    answers[0]!()
    await settled()
    expect(asks()).toBeUndefined()
    expect(phone.store.problem).toBe('Não consegui apagar Hours. A página mudou depois que você a abriu.')
    // Nor does it wait there to come up on the way back, where the page is read as it is now.
    phone.shown = true
    draw()
    await settled()
    expect(asks()).toBeUndefined()
    expect(find(draw(), 'MarkdownView')).toMatchObject({ text: 'Open at 10' })
  })

  test('is saved over the copy that was opened to edit, not over one that came meanwhile', async () => {
    draw()
    await settled()
    pick('Editar')
    draw()
    await news('Open at 10', 'h2')
    call(find(draw(), 'Sheet'), 'onConfirm')
    expect(phone.store.saveWikiPage).toHaveBeenCalledWith('Hours', 'Open at 9', '', 'h1')
  })

  // What isn't sent would be lost when the editor closes.
  describe('while it is being saved', () => {
    type Field = { value: string; enabled: boolean; onChange: (text: string) => void }
    let writes: string[]
    let replies: PromiseWithResolvers<WikiPage>[]
    beforeEach(() => {
      writes = []
      replies = []
      phone.store.saveWikiPage = (_title: string, text: string) => {
        writes.push(text)
        const reply = Promise.withResolvers<WikiPage>()
        replies.push(reply)
        return reply.promise
      }
    })
    const field = (): Field | undefined => find(draw(), 'YouField') as Field | undefined
    const edit = async (text: string): Promise<void> => {
      draw()
      await settled()
      pick('Editar')
      field()!.onChange(text)
    }
    /** What the field has, and whether it takes more. */
    const now = (): unknown[] => [field()?.value, field()?.enabled]

    test('takes no more words, not even before it is drawn again, and closes with what was sent', async () => {
      await edit('Open at 10')
      const before = field()!
      expect(before.enabled).toBe(true)
      call(find(draw(), 'Sheet'), 'onConfirm')
      before.onChange('Open at 10. Closed on Mondays')
      expect(now()).toEqual(['Open at 10', false])
      field()!.onChange('Open at 10. Closed on Mondays')
      expect(now()).toEqual(['Open at 10', false])
      replies[0]!.resolve(WikiPage.decode({ title: 'Hours', body: 'Open at 10', hash: 'h9' }))
      await settled()
      expect([writes, field()]).toEqual([['Open at 10'], undefined])
      expect(find(draw(), 'MarkdownView')).toMatchObject({ text: 'Open at 10' })
    })

    test.each([['refused', new Refusal('This page changed')], ['with no answer', new Refusal('No line', true)]])('%s, takes words again, with the text still there', async (_, why) => {
      await edit('Open at 10')
      call(find(draw(), 'Sheet'), 'onConfirm')
      replies[0]!.reject(why)
      await settled()
      expect(now()).toEqual(['Open at 10', true])
      expect(draw().some((p) => p.type === 'Text' && p.props.children === why.why)).toBe(true)
      field()!.onChange('Open at 11')
      call(find(draw(), 'Sheet'), 'onConfirm')
      expect(writes).toEqual(['Open at 10', 'Open at 11'])
    })

    test('takes one of two quick taps', async () => {
      await edit('Open at 10')
      const sheet = find(draw(), 'Sheet')
      call(sheet, 'onConfirm')
      call(sheet, 'onConfirm')
      expect(writes).toEqual(['Open at 10'])
    })
  })
})

describe('a version of a page', () => {
  const draw = () => onScreen(h(WikiHistoryScreen, { title: 'Hours' }))
  const rows = () => draw().filter((p) => p.type === 'YouRow')

  test('goes back over the page read with the history, and asks when it changed after', async () => {
    draw()
    await settled()
    rows()[1]!.props.onClick!()
    page = { body: 'Open at 10', hash: 'h2' }
    call(find(draw(), 'Sheet'), 'onConfirm')
    await settled()
    expect(sent).toEqual([['wikiRestore', { id: 1, expectedHash: 'h1' }]])
    expect(find(draw(), 'Confirm')).toMatchObject({ title: 'A página mudou', action: 'Voltar mesmo assim' })
    // Not over it: nothing else is sent, and asked for again it asks again.
    call(find(draw(), 'Confirm'), 'onDismiss')
    call(find(draw(), 'Sheet'), 'onConfirm')
    await settled()
    expect(sent).toHaveLength(2)
    expect(page.body).toBe('Open at 10')
    call(find(draw(), 'Confirm'), 'onConfirm')
    await settled()
    expect(sent[2]).toEqual(['wikiRestore', { id: 1, expectedHash: 'h2' }])
    expect(phone.nav.close).toHaveBeenCalledExactlyOnceWith(Route.WikiHistory('Hours'))
  })

  test('says who made it: a person by their name, an agent by its own, what no one wrote by what it was', async () => {
    const wrote = ['ana', 'bia', 'vera', 'gone', 'auto', 'review', 'import']
    phone.store.wikiDesk = new WikiDesk({ request: async (method: string, params: Record<string, Json>) => method === 'wikiHistory' ? wrote.map((by, id) => ({ id, at: id, by, action: 'edit', after: 'x' })) : request(method, params) })
    phone.store.agent = (id: string) => (id === 'vera' ? { name: 'Vera' } : null)
    phone.store.person = (id: string) => (id === 'ana' || id === 'bia' ? { id } : null)
    phone.store.name = (id: string) => ({ ana: 'Você', bia: 'Bia' })[id] ?? 'Alguém que saiu'
    draw()
    await settled()
    const said = draw().filter((p) => p.type === 'Text').map((p) => p.props.children as unknown)
    // The newest first, each after its own line of what and when.
    expect(wrote.map((_, i) => said[2 * i + 1]).reverse()).toEqual(['Você', 'Bia', 'Vera', 'Um agente', 'O curador', 'A revisão', 'Veio do Obsidian'])
  })

  test('that nobody can tell came back says so in the sheet, and nothing else', async () => {
    lost = true
    draw()
    await settled()
    draw().filter((p) => p.type === 'YouRow')[1]!.props.onClick!()
    call(find(draw(), 'Sheet'), 'onConfirm')
    await settled()
    expect(JSON.stringify(draw().filter((p) => p.type === 'Text').map((p) => p.props))).toContain('Não deu para saber se a versão voltou.')
    expect(find(draw(), 'Confirm')).toBeUndefined()
    expect(sent).toHaveLength(1)
  })

  test('of a page deleted after says so, and makes it again only when told to', async () => {
    draw()
    await settled()
    rows()[1]!.props.onClick!()
    page = null
    call(find(draw(), 'Sheet'), 'onConfirm')
    await settled()
    expect(find(draw(), 'Confirm')).toMatchObject({ title: 'A página foi apagada' })
    call(find(draw(), 'Confirm'), 'onConfirm')
    await settled()
    expect(sent[1]).toEqual(['wikiRestore', { id: 1, expectedHash: '' }])
  })
})

describe('the history of a page', () => {
  const place = h(WikiHistoryScreen, { title: 'Hours' })
  /** What the server answers, one method at a time. */
  let ask: ReturnType<typeof vi.fn<typeof request>>
  beforeEach(() => {
    ask = vi.fn(request)
    Object.assign(phone.store, { sessionVisit: 0, wikiDesk: new WikiDesk({ request: (method, params) => ask(method, params) }) })
  })
  const asked = (): number => ask.mock.calls.filter(([method]) => method === 'wikiPage').length
  const answered = async (): Promise<Piece[]> => {
    for (let i = 0; i < 3; i += 1) {
      onScreen(place)
      await settled()
    }
    return onScreen(place)
  }
  /** What stands in the list's place, by its words, how many lines the list has, and how many wheels turn. */
  const seen = (pieces: Piece[]): unknown[] => {
    const of = (type: string): Record<string, unknown>[] => pieces.filter((p) => p.type === type).map((p) => p.props as Record<string, unknown>)
    return [of('YouUnavailable').map((p) => [p.title, p.detail, p.action]), of('YouRow').length, of('YouLoading').length]
  }
  const READING = [[], 0, 1]
  const READ = [[], 2, 0]
  const GONE = [[['O acesso a este servidor não vale mais', undefined, undefined]], 0, 0]
  const unread = (why: string): unknown[] => [[['Não consegui abrir', why, 'Tentar de novo']], 0, 0]
  const again = (pieces: Piece[]): unknown => call(find(pieces, 'YouUnavailable'), 'onAction')
  const lose = async (): Promise<never> => { throw new Refusal('No line', true) }
  const signOut = () => Object.assign(phone.store, { phase: 'signedOut', sessionVisit: 1 })

  test.each(['wikiPage', 'wikiHistory'])('is being read until it comes, and says why when it doesn’t (%s)', async (lost) => {
    ask.mockImplementation(async (method, params) => {
      if (method === lost) throw new Refusal('It broke')
      return request(method, params)
    })
    expect(seen(onScreen(place))).toEqual(READING)
    const none = await answered()
    expect(seen(none)).toEqual(unread('It broke'))
    // Heard by who doesn't see it come up.
    expect(none.find((p) => p.type === 'YouUnavailable')!.within.some((outer) => outer.props.accessibilityLiveRegion === 'polite')).toBe(true)
    ask.mockImplementation(request)
    again(none)
    expect(seen(onScreen(place))).toEqual(READING)
    expect(seen(await answered())).toEqual(READ)
    expect(phone.store.problem).toBeNull()
  })

  test('that came as something else says so, and not that nothing happened to the page', async () => {
    ask.mockImplementation(async (method, params) => method === 'wikiHistory' ? { versions: 0 } : request(method, params))
    expect(seen(await answered())).toEqual(unread('Resposta inesperada do servidor.'))
  })

  test('with nothing in it says neither that it failed nor that it is on its way', async () => {
    ask.mockImplementation(async (method, params) => method === 'wikiHistory' ? [] : request(method, params))
    expect(seen(await answered())).toEqual([[], 0, 0])
  })

  test('stays when another reading fails, with the version open over it', async () => {
    await answered()
    onScreen(place).filter((p) => p.type === 'YouRow')[1]!.props.onClick!()
    ask.mockImplementation(lose)
    call(find(onScreen(place), 'Sheet'), 'onConfirm')
    const still = await answered()
    expect(asked()).toBe(3) // the first reading, what the lost answer left to find out, and the one that failed
    expect([seen(still), find(still, 'Sheet')]).toEqual([READ, expect.objectContaining({ title: 'agora' })])
    expect(phone.store.problem).toBeNull()
  })

  test('opened offline says so each time, and is read when the connection returns', async () => {
    ask.mockImplementation(lose)
    phone.store.phase = 'offline'
    const none = await answered()
    expect(seen(none)).toEqual(unread('No line'))
    again(none)
    expect(seen(await answered())).toEqual(unread('No line'))
    expect(asked()).toBe(2)
    ask.mockImplementation(request)
    phone.store.phase = 'live'
    expect(seen(await answered())).toEqual(READ)
    // Nothing is asked for what is on screen while there is no connection.
    phone.store.phase = 'offline'
    expect(seen(await answered())).toEqual(READ)
    expect(asked()).toBe(3)
  })

  test('that failed on a line that is gone waits for the new one', async () => {
    const late = Promise.withResolvers<Json | null>()
    const now = Promise.withResolvers<Json | null>()
    phone.store.phase = 'connecting'
    ask.mockImplementation(() => late.promise)
    onScreen(place)
    phone.store.phase = 'live'
    ask.mockImplementation(async (method, params) => method === 'wikiPage' ? now.promise : request(method, params))
    onScreen(place)
    late.reject(new Refusal('No line', true))
    expect(seen(await answered())).toEqual(READING)
    now.resolve(null)
    expect(seen(await answered())).toEqual(READ)
  })

  test.each(['comes', 'fails'])('that %s after the access ended is not shown, nor said', async (how) => {
    const late = Promise.withResolvers<Json | null>()
    ask.mockImplementation((method, params) => method === 'wikiPage' ? late.promise : request(method, params))
    onScreen(place)
    signOut()
    if (how === 'comes') late.resolve(null)
    else late.reject(new Refusal('No line', true))
    expect(seen(await answered())).toEqual(GONE)
    expect([asked(), phone.store.problem]).toEqual([1, null])
    // Back in another session, with no line yet: it says that, and shows nothing of the last one.
    phone.store.phase = 'connecting'
    ask.mockImplementation(lose)
    expect(seen(await answered())).toEqual(unread('No line'))
    phone.store.phase = 'live'
    ask.mockImplementation(request)
    expect(seen(await answered())).toEqual(READ)
  })

  test('goes away with the version open over it when the access ends', async () => {
    await answered()
    onScreen(place).filter((p) => p.type === 'YouRow')[1]!.props.onClick!()
    signOut()
    const gone = await answered()
    expect([seen(gone), find(gone, 'Sheet')]).toEqual([GONE, undefined])
    phone.store.phase = 'live'
    ask.mockImplementation(lose)
    const next = await answered()
    expect([seen(next), find(next, 'Sheet')]).toEqual([unread('No line'), undefined])
  })
})

describe('two screens of the same page', () => {
  const second = 'Já há outra mudança desta página a caminho. Espere ela terminar e tente de novo.'
  const both = () => onScreen([h(WikiPageScreen, { key: 'one', title: 'Hours' }), h(WikiPageScreen, { key: 'two', title: 'Hours' })])
  type Bar = { actions: { type: string; props: { items: { title: string; onClick: () => void }[] } } }
  const bar = (i: number): Bar['actions'] => (both().filter((p) => p.type === 'Screen')[i]!.props as unknown as Bar).actions
  const remove = (i: number): void => {
    bar(i).props.items.find((item) => item.title === 'Apagar página')!.onClick()
    const ask = find(both(), 'Confirm')
    call(ask, 'onConfirm')
    call(ask, 'onDismiss')
  }

  test('the second says that a change is on its way and answers again, whatever comes of the first', async () => {
    both()
    await settled()
    held = true
    remove(0)
    remove(1)
    await settled()
    expect(sent).toHaveLength(1)
    expect([bar(0).type, bar(1).type]).toEqual(['YouSpinner', 'YouBarMenu'])
    expect(phone.store.problem).toBe(second)

    refused = true
    answers[0]!()
    await settled()
    expect(phone.store.problem).toBe('Não consegui apagar. Not yours')
    expect([bar(0).type, bar(1).type]).toEqual(['YouBarMenu', 'YouBarMenu'])
    refused = false
    held = false
    remove(1)
    await settled()
    expect(sent).toHaveLength(2)
    expect(page).toBeNull()
  })

  test('that a change is on its way is said no more once it is done', async () => {
    both()
    await settled()
    held = true
    remove(0)
    remove(1)
    await settled()
    expect(phone.store.problem).toBe(second)
    answers[0]!()
    await settled()
    expect(page).toBeNull()
    expect(phone.store.problem).toBeNull()
  })

  test('nor once the version that was on its way is back', async () => {
    const draw = () => onScreen([h(WikiPageScreen, { key: 'page', title: 'Hours' }), h(WikiHistoryScreen, { key: 'history', title: 'Hours' })])
    draw()
    await settled()
    held = true
    draw().filter((p) => p.type === 'YouRow')[1]!.props.onClick!()
    call(find(draw(), 'Sheet'), 'onConfirm')
    ;(draw().find((p) => p.type === 'Screen')!.props as unknown as Bar).actions.props.items.find((item) => item.title === 'Apagar página')!.onClick()
    const ask = find(draw(), 'Confirm')
    call(ask, 'onConfirm')
    call(ask, 'onDismiss')
    await settled()
    expect(phone.store.problem).toBe(second)
    answers[0]!()
    await settled()
    expect(sent.map(([method]) => method)).toEqual(['wikiRestore'])
    expect(phone.store.problem).toBeNull()
  })

  test('a problem of something else stays when the change is done', async () => {
    both()
    await settled()
    held = true
    remove(0)
    phone.store.problem = 'Something else'
    answers[0]!()
    await settled()
    expect(page).toBeNull()
    expect(phone.store.problem).toBe('Something else')
  })

  test('a version asked for while the page is being deleted says so in its sheet, which closes', async () => {
    const draw = () => onScreen([h(WikiPageScreen, { key: 'page', title: 'Hours' }), h(WikiHistoryScreen, { key: 'history', title: 'Hours' })])
    draw()
    await settled()
    held = true
    ;(draw().find((p) => p.type === 'Screen')!.props as unknown as Bar).actions.props.items.find((item) => item.title === 'Apagar página')!.onClick()
    const ask = find(draw(), 'Confirm')
    call(ask, 'onConfirm')
    call(ask, 'onDismiss')
    draw().filter((p) => p.type === 'YouRow')[1]!.props.onClick!()
    call(find(draw(), 'Sheet'), 'onConfirm')
    await settled()
    expect(sent.map(([method]) => method)).toEqual(['wikiRemove'])
    expect(find(draw(), 'Sheet')).toMatchObject({ busy: false, dismissable: true })
    expect(draw().some((p) => p.type === 'Text' && p.props.children === second)).toBe(true)
  })

  test('two quick taps on a version send it once, and the sheet waits for the answer', async () => {
    const draw = () => onScreen(h(WikiHistoryScreen, { title: 'Hours' }))
    draw()
    await settled()
    held = true
    draw().filter((p) => p.type === 'YouRow')[1]!.props.onClick!()
    const sheet = find(draw(), 'Sheet')
    call(sheet, 'onConfirm')
    call(sheet, 'onConfirm')
    await settled()
    expect(sent).toHaveLength(1)
    expect(find(draw(), 'Sheet')).toMatchObject({ busy: true, dismissable: false })
    expect(draw().some((p) => p.type === 'Text' && p.props.children === second)).toBe(false)
    answers[0]!()
    await settled()
    expect(phone.nav.close).toHaveBeenCalledExactlyOnceWith(Route.WikiHistory('Hours'))
  })
})

/** The iPhone's screens have no tests of their own: the same, read in their code. */
test.each([
  ['WikiScreens.swift', 'remove(page)', 'store.problem = WikiVersionSheet.onItsWay'],
  ['WikiMore.swift', 'restore(title, version, over: page)', 'error = Self.onItsWay'],
])('on the iPhone (%s), the screen waits only for its own change', (file, change, says) => {
  const code = readFileSync(new URL(`../../../../ios/Tucano/${file}`, import.meta.url), 'utf8')
  const asked = code.slice(0, code.indexOf(`if end == .busy { return ${says} }`))
  expect(asked.trimEnd().endsWith(`let end = try await store.wikiDesk.${change}`)).toBe(true)
  expect(asked.slice(asked.lastIndexOf('private func'))).toMatch(/guard !busy else \{ return \}\s+busy = true\s+defer \{ busy = false \}/)
})

/** Backlinks open other pages over this one while the answer is on its way: `dismiss()` there takes nothing out, or takes the page above. */
test.each([
  ['WikiScreens.swift', 'struct WikiPageScreen', 'closeRoute(.wiki(title))'],
  ['WikiMore.swift', 'struct WikiHistoryScreen', 'closeRoute(.wikiHistory(title))'],
])('on the iPhone (%s), a change that is done takes its own screen out, and no other', (file, screen, close) => {
  const code = readFileSync(new URL(`../../../../ios/Tucano/${file}`, import.meta.url), 'utf8')
  const start = code.indexOf(screen)
  const body = code.slice(start, code.indexOf('\n}\n', start))
  expect(body).toContain(close)
  expect(body).not.toContain('dismiss()')
})

test('on the iPhone, the history says that it is being read, why it doesn’t come, and nothing of a session that ended', () => {
  const code = readFileSync(new URL('../../../../ios/Tucano/WikiMore.swift', import.meta.url), 'utf8')
  const history = code.slice(code.indexOf('struct WikiHistoryScreen'), code.indexOf('struct WikiVersionSheet'))
  expect(history).toMatch(/func load\(\) async \{\n +let visit = store\.sessionVisit\n +guard store\.keepsWikiVisit\(visit\), !Task\.isCancelled, store\.phase == \.live \|\| history == nil else \{ return \}\n +failed = nil\n +do \{\n +let read = try await store\.wikiDesk\.history\(title\)\n +guard store\.keepsWikiVisit\(visit\), !Task\.isCancelled else \{ return \}\n +history = read\n +\} catch \{\n +guard store\.keepsWikiVisit\(visit\), !Task\.isCancelled else \{ return \}\n +failed = \(error as\? Refusal\)\?\.why \?\? String\(localized: "Resposta inesperada do servidor\."\)\n/u)
  expect(history.match(/\bhistory = /gu)).toHaveLength(2) // the other one, for another session: nothing read
  expect(history).toContain('.onChange(of: store.sessionVisit) { history = nil; failed = nil; open = nil }')
  expect(history).toMatch(/List\(versions\) \{[\s\S]+var versions: \[WikiVersion\] \{\n +guard store\.phase != \.signedOut, let history else \{ return \[\] \}\n +return history\.versions\n/u)
  expect(history).toMatch(/\.overlay \{\n +if store\.phase == \.signedOut \{ WikiAccessGone\(\) \}\n +else if history == nil \{ unread \}/u)
  expect(history).toMatch(/if let failed \{\n +ContentUnavailableView \{\n +Label\("Não consegui abrir".+\n +\} description: \{ Text\(failed\) \} actions: \{\n +Button\("Tentar de novo"\) \{ attempt \+= 1 \}.+\n +\}\n +\} else \{\n +ProgressView\(\)/u)
  expect(history).toMatch(/\.task\(id: ".+\\\(store\.phase == \.live\)\\\(store\.phase == \.signedOut\)\\\(attempt\)"\) \{ await load\(\) \}/u)
  expect(history).toContain('.announces(history == nil ? failed.map { String(localized: "Não consegui abrir") + ". " + $0 } : nil)')
  // The version open over it goes with the access, and stays when only the list couldn't be read again.
  expect(history).toContain('.sheet(item: Binding(get: { store.phase == .signedOut ? nil : open }, set: { open = $0 }))')
  expect(history).toContain('changed: { attempt += 1 }')
})

test('on the iPhone, a version of a page says the name of the person who made it', () => {
  const code = readFileSync(new URL('../../../../ios/Tucano/WikiMore.swift', import.meta.url), 'utf8')
  expect(code.includes('case let id? where store.person(id) != nil: store.name(ofPerson: id)')).toBe(true)
})

test.each([
  ['review', 'A revisão'],
  ['import', 'Veio do Obsidian'],
])('on the iPhone, a wiki version by %s has its own name', (author, label) => {
  const code = readFileSync(new URL('../../../../ios/Tucano/WikiMore.swift', import.meta.url), 'utf8')
  expect(code).toContain(`case "${author}": String(localized: "${label}")`)
})

test.each(['WikiScreens.swift', 'WikiMore.swift'])('on the iPhone (%s), that a change is on its way is said no more once it is done', (file) => {
  const code = readFileSync(new URL(`../../../../ios/Tucano/${file}`, import.meta.url), 'utf8')
  expect(code).toMatch(/if end == \.busy \{[^\n]*\}\n\s+if store\.problem == \S*onItsWay \{ store\.problem = nil \}/)
})
