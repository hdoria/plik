import { type ReactElement, createElement as h } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AiLimitBook } from '../../core/AiLimits'
import { Agent, Inbox, type JSON as Json, type NearLimit, Person } from '../../core/Models'
import { AgentAiLimit, AiLimitSheet, LimitsNearCard, MyAiUse, PersonLimitSheet } from '../AiLimits'
import { clearScreen, onScreen, type Piece, spoken } from './onScreen'

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown>, opened: [] as unknown[], Refused: class extends Error {} }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => named('Pressable', 'ScrollView', 'Text', 'View'))
vi.mock('../../app/Nav', () => ({
  Route: { Agent: (id: string) => `agent ${id}`, People: 'people', Usage: 'usage' },
  useNav: () => ({ open: (route: unknown) => void phone.opened.push(route) }),
  useTabShown: () => true,
}))
vi.mock('../../app/Store', () => ({ Refusal: phone.Refused, useStore: () => phone.store, useStoreRef: () => phone.store }))
vi.mock('../../ui/Design', () => ({ ...named('Field', 'GroupLabel', 'Icon', 'IconTile', 'PillButton', 'SoftButton'), Icons: {}, card: () => ({}) }))
vi.mock('../../ui/L10n', () => ({
  L10n: { locale: 'pt-BR', isEnglish: false },
  t: (x: string, ...args: unknown[]) => args.reduce<string>((out, arg) => out.replace(/%@|%lld/, String(arg)), x).replaceAll('%%', '%'),
}))
vi.mock('../../ui/Scaffolds', () => named('Sheet'))
vi.mock('../../ui/Theme', () => ({ body: () => ({}), display: () => ({}), useTheme: () => ({ danger: 'red', accent: 'blue' }) }))
vi.mock('../../ui/Tokens', () => ({ usageTokens: (n: number) => `${n}` }))
vi.mock('../Invites', () => named('LoadFailed'))
vi.mock('../YouForms', () => named('YouLoading'))

const ana = new Agent({ id: 'a', name: 'Ana' })
const bia = new Agent({ id: 'b', name: 'Bia' })
const leo = new Person({ id: 'leo', name: 'Leo' })
const FULL = 'Não cabe mais nenhuma chamada: este agente para de responder até o mês virar ou o limite subir.'

let limits: Record<string, Json>
let sent: { tokens: Json; end: (error?: Error) => void }[]
let line: { you: string; isAdmin: boolean; methods: string[]; serves: (...need: string[]) => boolean; request: (method: string, params: Record<string, Json>) => Promise<Json> }
let book: AiLimitBook
/** What the Store says of a change that didn't go through. */
let why: string | null

const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
const shown = async (node: ReactElement): Promise<Piece[]> => {
  onScreen(node)
  await settled()
  return onScreen(node)
}
const words = (all: Piece[]): string[] => all.filter((p) => p.type === 'Text').map((p) => String(p.props.children))
const field = (all: Piece[]) => all.find((p) => p.type === 'Field')?.props
const button = (all: Piece[], title: string) => all.find((p) => p.props.title === title)?.props
const page = (agent = ana): ReactElement => h('View', {}, h(AgentAiLimit, { key: agent.id, agent }))
const closed = vi.fn()
const over = (id = 'a', of: 'agent' | 'person' = 'agent', name = 'Ana'): ReactElement => h('View', {}, h(AiLimitSheet, { key: id, of, id, name, onDismiss: closed }))

beforeEach(() => {
  clearScreen()
  phone.opened = []
  closed.mockReset()
  limits = { a: { limit: 100_000, used: 40_000, held: 0 }, b: { limit: 7, used: 0, held: 0 }, leo: { limit: null, used: 12, held: 0 }, me: { limit: 0, used: 0, held: 0 } }
  sent = []
  why = null
  line = {
    you: 'me',
    isAdmin: true,
    methods: ['aiLimitOf', 'setAiLimitOf'],
    serves: (...need) => need.every((name) => line.methods.includes(name)),
    request: async (method, params) => {
      if (method === 'aiLimitOf') return limits[String(params.id)]!
      return new Promise((done, fail) => sent.push({ tokens: params.tokens!, end: (error) => (error === undefined ? done(null) : fail(error)) }))
    },
  }
  book = new AiLimitBook(line, () => {})
  phone.store = {
    aiLimits: book,
    people: [leo],
    problem: null,
    launch: (work: () => Promise<unknown>) => void work(),
    setAiLimit: async (whose: { of: 'agent' | 'person'; id: string }, tokens: number | null) => ((await book.set(whose, tokens)).kind === 'failed' ? why : null),
  }
})
afterEach(() => vi.restoreAllMocks())

describe('an agent’s, on its page', () => {
  test('says how much is gone and how much is left', async () => {
    expect(onScreen(page()).some((p) => p.type === 'YouLoading')).toBe(true)
    const said = words(await shown(page()))
    expect(said).toEqual(expect.arrayContaining(['40000', 'de 100000 tokens neste mês']))
    expect(said.some((x) => x.startsWith('40% usado, faltam 60000.'))).toBe(true)
    expect(said).not.toContain(FULL)
  })

  test('says that no other call fits, and what is only set aside', async () => {
    limits.a = { limit: 100_000, used: 99_000, held: 500 }
    const said = words(await shown(page()))
    expect(said).toContain(FULL)
    expect(said.some((x) => x.startsWith('Desse total, 500 estão reservados'))).toBe(true)
  })

  test('with none, says so', async () => {
    limits.a = { limit: null, used: 40_000, held: 0 }
    expect(words(await shown(page()))).toContain('tokens neste mês, sem limite')
  })

  test('is changed over the page, which closes it', async () => {
    const all = await shown(page())
    expect(field(all)).toBeUndefined()
    button(all, 'Mudar limite')!.onClick!()
    const now = onScreen(page())
    expect([field(now)?.value, words(now).filter((x) => x === 'Ana')]).toEqual(['100000', ['Ana']])
    now.find((p) => p.type === 'Sheet')!.props.onDismiss!()
    expect(field(onScreen(page()))).toBeUndefined()
  })

  test.each([
    ['who is not an administrator', () => { line.isAdmin = false }, ana],
    ['a server that doesn’t take a change', () => { line.methods = ['aiLimitOf'] }, ana],
    ['a server that knows none', () => { line.methods = [] }, ana],
    ['an archived one', () => {}, new Agent({ id: 'a', name: 'Ana', archived: true })],
  ])('isn’t there for %s', async (_, sets, agent) => {
    sets()
    expect(await shown(page(agent))).toHaveLength(1)
  })

  test('goes from the open page with the role', async () => {
    expect(words(await shown(page()))).toContain('40000')
    line.isAdmin = false
    book.doubt()
    expect(onScreen(page())).toHaveLength(1)
  })

  test('a reading that failed offers another', async () => {
    const { a } = limits
    limits.a = null
    const failed = (await shown(page())).find((p) => p.type === 'LoadFailed')!
    limits.a = a!
    ;(failed.props as unknown as { retry: () => void }).retry()
    await settled()
    const all = onScreen(page())
    expect([all.some((p) => p.type === 'LoadFailed'), words(all).includes('40000')]).toEqual([false, true])
  })
})

describe('the field', () => {
  const write = (text: string): void => field(onScreen(over()))!.onValueChange!(text)
  beforeEach(() => shown(over()))

  test('is under what the limit counts, and a screen reader hears once what it is for', () => {
    const all = onScreen(over())
    expect(words(all).some((x) => x.startsWith('Conta o que este agente usa por mês'))).toBe(true)
    expect(spoken(all).filter((x) => x === 'Tokens por mês')).toHaveLength(1)
  })

  test('is empty with no limit, and there is none to take away', async () => {
    const all = await shown(over('leo', 'person', 'Leo'))
    expect([field(all)?.value, button(all, 'Tirar limite')]).toEqual(['', undefined])
  })

  test('has the one there is, and saves another as it is written', async () => {
    expect([field(onScreen(over()))!.value, button(onScreen(over()), 'Salvar limite')!.enabled]).toEqual(['100000', false])
    write('250000')
    const all = onScreen(over())
    expect([button(all, 'Salvar limite')!.enabled, words(all).includes('250000 tokens. Zero interrompe todas as chamadas.')]).toEqual([true, true])
    button(all, 'Salvar limite')!.onClick!()
    expect(sent.map((s) => s.tokens)).toEqual([250_000])
    sent[0]!.end()
    await settled()
    expect(words(onScreen(over()))).toContain('de 250000 tokens neste mês')
    expect(button(onScreen(over()), 'Salvar limite')!.enabled).toBe(false)
  })

  test.each(['', 'mil', '1.5', '-1', '1000000000001'])('doesn’t save “%s”, and says what it takes', (text) => {
    write(text)
    const all = onScreen(over())
    expect([button(all, 'Salvar limite')!.enabled, words(all).includes('Um número inteiro. Zero interrompe todas as chamadas.')]).toEqual([false, true])
  })

  test('zero is a limit, and taking it away is none', () => {
    write('0')
    button(onScreen(over()), 'Salvar limite')!.onClick!()
    expect(sent[0]!.tokens).toBe(0)
  })

  test('takes it away', async () => {
    button(onScreen(over()), 'Tirar limite')!.onClick!()
    expect(sent[0]!.tokens).toBeNull()
    sent[0]!.end()
    await settled()
    expect(words(onScreen(over()))).toContain('tokens neste mês, sem limite')
  })

  test('is held while it is saved: nothing in it moves, and it is sent once', async () => {
    write('250000')
    const { onClick } = button(onScreen(over()), 'Salvar limite')!
    onClick!()
    onClick!()
    const all = onScreen(over())
    expect([field(all)!.editable, button(all, 'Salvar limite')!.enabled, button(all, 'Tirar limite')!.enabled]).toEqual([false, false, false])
    // What a keyboard still had to say.
    field(all)!.onValueChange!('2500009')
    expect([field(onScreen(over()))!.value, sent.length]).toEqual(['250000', 1])
  })

  test('keeps what was written when it is refused, and says why there; the next try clears it', async () => {
    why = 'No.'
    write('250000')
    button(onScreen(over()), 'Salvar limite')!.onClick!()
    sent[0]!.end(Object.assign(new Error('no'), { offline: false }))
    await settled()
    const all = onScreen(over())
    expect([field(all)!.value, field(all)!.editable, words(all).includes('No.'), phone.store.problem]).toEqual(['250000', true, true, null])
    button(all, 'Salvar limite')!.onClick!()
    expect(words(onScreen(over()))).not.toContain('No.')
  })

  test('refused after its screen is gone, it says so in the banner', async () => {
    why = 'No.'
    write('250000')
    button(onScreen(over()), 'Salvar limite')!.onClick!()
    onScreen(h('View'))
    sent[0]!.end(Object.assign(new Error('no'), { offline: false }))
    await settled()
    expect(phone.store.problem).toBe('No.')
  })

  test('what is being written stays when someone else changes it; with nothing written, theirs shows', async () => {
    const theirs = async (limit: number): Promise<Piece[]> => {
      limits.a = { limit, used: 0, held: 0 }
      book.news()
      await settled()
      return onScreen(over())
    }
    expect(field(await theirs(300_000))!.value).toBe('300000')
    write('25')
    const all = await theirs(400_000)
    expect([field(all)!.value, words(all).includes('de 400000 tokens neste mês')]).toEqual(['25', true])
  })

  test('nothing written for one agent is left for another', async () => {
    write('250000')
    expect(field(await shown(over('b', 'agent', 'Bia')))!.value).toBe('7')
  })
})

describe('a person’s', () => {
  const sheet = (): ReactElement => over(leo.id, 'person', leo.name)

  test('has their name, what they used and what it counts', async () => {
    const said = words(await shown(sheet()))
    expect(said).toEqual(expect.arrayContaining(['Leo', '12', 'tokens neste mês, sem limite']))
    expect(said.some((x) => x.startsWith('Conta o que é pedido à IA para esta pessoa por mês'))).toBe(true)
  })

  test('closes when who opened it is no longer an administrator', async () => {
    await shown(sheet())
    expect(closed).not.toHaveBeenCalled()
    line.isAdmin = false
    book.doubt()
    expect(onScreen(sheet())).toHaveLength(1)
    expect(closed).toHaveBeenCalled()
  })
})

describe('each one’s own', () => {
  const own = (): ReactElement => h('View', {}, h(MyAiUse, { me: new Person({ id: 'me', name: 'Me' }) }))

  test('is only to read, for who is not an administrator', async () => {
    line.isAdmin = false
    limits.me = { limit: 100_000, used: 99_999, held: 0 }
    const all = await shown(own())
    expect(words(all)).toEqual(expect.arrayContaining(['O seu uso de IA no mês', '99999', 'de 100000 tokens neste mês', 'Não cabe mais nenhuma chamada: a IA para de responder a você, e às suas rotinas, até o mês virar ou um administrador subir o limite.']))
    expect([field(all), button(all, 'Salvar limite'), button(all, 'Tirar limite'), button(all, 'Mudar limite')]).toEqual([undefined, undefined, undefined, undefined])
  })

  test('has the way to change it for an administrator, which goes with the role', async () => {
    button(await shown(own()), 'Mudar limite')!.onClick!()
    expect(field(onScreen(own()))?.value).toBe('0')
    line.isAdmin = false
    book.doubt()
    await settled()
    const all = onScreen(own())
    expect([field(all), button(all, 'Mudar limite'), words(all).includes('O seu uso de IA no mês')]).toEqual([undefined, undefined, true])
  })

  test('isn’t there on a server that doesn’t say', async () => {
    line.methods = []
    expect(await shown(own())).toHaveLength(1)
  })
})

describe('a person’s, over the screen it was asked on', () => {
  let asked: boolean
  const screen = (): ReactElement => h('View', {}, asked ? h(PersonLimitSheet, { id: 'leo', onDismiss: () => { asked = false } }) : null)
  const isOpen = (): boolean => onScreen(screen()).some((p) => p.type === 'Sheet')
  beforeEach(() => { asked = true })

  test('is theirs, by name, and is changed there', async () => {
    limits.leo = { limit: 1000, used: 850, held: 0 }
    const all = await shown(screen())
    expect([words(all).includes('Leo'), field(all)?.value]).toEqual([true, '1000'])
    field(all)!.onValueChange!('5000')
    button(onScreen(screen()), 'Salvar limite')!.onClick!()
    await settled()
    expect(sent.map((s) => s.tokens)).toEqual([5000])
  })

  test('goes with whoever left, and doesn’t come back by itself when they do', () => {
    expect(isOpen()).toBe(true)
    phone.store.people = []
    expect(isOpen()).toBe(false)
    phone.store.people = [leo]
    expect(isOpen()).toBe(false)
  })
})

describe('the ones that are near', () => {
  const near = (...of: Record<string, Json>[]): NearLimit[] => Inbox.decode({ limits: of }).limits
  const ofAna = { of: 'agent', id: 'a', name: 'Ana', limit: 1000, used: 850 }
  const ofLeo = { of: 'person', id: 'leo', name: 'Leo', limit: 1000, used: 300, short: true }
  const ofAll = { of: 'installation', limit: 9000, used: 8500 }
  let now: number
  let there: NearLimit[]
  let gone: { key: string; end: (error?: Error) => void }[]
  let among: string
  const card = (): Piece[] => onScreen(h('View', {}, h(LimitsNearCard, { limits: there, among, openPerson: (id) => void phone.opened.push(`limit of ${id}`) })))
  const dismiss = (all: Piece[]): { label?: string; enabled?: boolean; onClick: () => void }[] => all.filter((p) => p.props.title === 'Dispensar').map((p) => p.props as { onClick: () => void })
  beforeEach(() => {
    now = 0
    among = ''
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    there = near(ofAna, ofLeo, ofAll)
    gone = []
    phone.store.tell = () => {}
    phone.store.dismissLimit = ({ key }: NearLimit) => new Promise((done, fail) => gone.push({ key, end: (error) => (error === undefined ? done(true) : fail(error)) }))
    card()
    now += 700
  })

  const open = (all: Piece[]): void => {
    for (const p of all) if (p.type === 'Pressable') p.props.onPress!()
  }

  test('say whose, how much is gone or that a call didn’t fit, and each opens what it is about', () => {
    const all = card()
    expect(words(all)).toEqual(expect.arrayContaining([
      'Limites de IA · 3',
      '85% do limite de IA de Ana neste mês já foi usado.', '850 de 1000 tokens. Sem espaço, a IA para até o mês virar ou o limite subir.',
      'Uma chamada não coube no limite de IA de Leo neste mês.', '300 de 1000 tokens. Sem espaço, a IA para até o mês virar ou o limite subir.',
      '94% do limite de IA da instalação neste mês já foi usado.',
    ]))
    open(all)
    expect(phone.opened).toEqual(['agent a', 'limit of leo', 'usage'])
  })

  test('each person’s opens theirs, and not another’s', () => {
    phone.store.people = [new Person({ id: 'rui', name: 'Leo' }), leo]
    there = near({ ...ofLeo, id: 'rui' }, ofLeo)
    open(card())
    expect(phone.opened).toEqual(['limit of rui', 'limit of leo'])
  })

  test.each([['who already left', () => { phone.store.people = [] }], ['on a server that only tells of them', () => { line.methods = [] }]])('a person’s, %s, opens the people', (_, goes) => {
    goes()
    open(card())
    expect(phone.opened).toEqual(['agent a', 'people', 'usage'])
  })

  test('a screen reader tells one button from another', () => {
    const all = card()
    expect(dismiss(all).map((p) => p.label)).toEqual(['85% do limite de IA de Ana neste mês já foi usado.', 'Uma chamada não coube no limite de IA de Leo neste mês.', '94% do limite de IA da instalação neste mês já foi usado.'].map((x) => `Dispensar: ${x}`))
  })

  test('one is dismissed once, and none other while it goes', async () => {
    const [first, second] = dismiss(card())
    first!.onClick()
    first!.onClick()
    expect(dismiss(card()).map((p) => p.enabled)).toEqual([false, false, false])
    dismiss(card())[1]!.onClick()
    expect(gone.map((g) => g.key)).toEqual(['agent a 1000'])
    gone[0]!.end()
    await settled()
    expect(dismiss(card()).map((p) => p.enabled)).toEqual([true, true, true])
    expect(second).toBeDefined()
  })

  test('that didn’t go says so, and can be asked again', async () => {
    dismiss(card())[0]!.onClick()
    gone[0]!.end(new phone.Refused('no'))
    await settled()
    expect(phone.store.problem).toBe('Não consegui dispensar. Tente de novo.')
    dismiss(card())[0]!.onClick()
    expect(gone).toHaveLength(2)
  })

  test.each([['another limit took its place', () => { there = near(ofLeo, ofAll) }], ['something came over the card', () => { among = 'q1' }]])('a tap as %s dismisses nothing', (_, moves) => {
    moves()
    card()
    now += 100
    dismiss(card())[0]!.onClick()
    expect(gone).toEqual([])
    now += 700
    dismiss(card())[0]!.onClick()
    expect(gone).toHaveLength(1)
  })
})
