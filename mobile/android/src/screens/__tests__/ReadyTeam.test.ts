import { type ReactNode, createElement as h } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Agent, type JSON } from '../../core/Models'
import { ReadyTeamNotice, ReadyTeamStep } from '../ReadyTeam'
import { AiStep } from '../StartAi'
import { type Piece, clearScreen, onScreen, spoken } from './onScreen'

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown>, settled: true, backs: [] as (() => boolean)[] }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({
  ...named('FlatList', 'Pressable', 'ScrollView', 'Text', 'View'),
  AccessibilityInfo: {},
  BackHandler: {
    addEventListener: (_: string, back: () => boolean) => {
      phone.backs.push(back)
      return { remove: () => phone.backs.splice(phone.backs.indexOf(back), 1) }
    },
  },
  Platform: { OS: 'android' },
  useWindowDimensions: () => ({ height: 800 }),
}))
vi.mock('expo-localization', () => ({ getCalendars: () => [], getLocales: () => [{ languageCode: 'pt', languageTag: 'pt-BR' }] }))
vi.mock('../../app/ExportFile', () => ({ shareExport: () => {}, useShareVisit: () => ({ here: () => true, leave: () => {} }) }))
vi.mock('../../app/Nav', () => ({ Route: { Agent: (id: string) => `agent ${id}` }, useNav: () => ({}), useTabShown: () => true }))
vi.mock('../../app/PickedFile', () => ({}))
vi.mock('../../app/Store', () => ({
  Refusal: class extends Error {
    constructor(readonly why: string, readonly offline = false, readonly code: string | null = null) { super(why) }
  },
  useStore: () => phone.store,
  useStoreRef: () => phone.store,
}))
vi.mock('../../app/Tab', () => ({ useTab: () => 2 }))
vi.mock('../../ui/Components', () => named('AgentFace'))
vi.mock('../../ui/Design', () => ({ ...named('BigButton', 'GroupLabel', 'Headline', 'Icon', 'QuietButton', 'SoftButton'), Icons: {}, card: () => ({}) }))
vi.mock('../../ui/Over', () => ({ useSettled: () => () => phone.settled }))
vi.mock('../../ui/Scaffolds', () => named('Confirm', 'Sheet', 'WholeTitle'))
vi.mock('../../ui/Theme', () => ({ body: () => ({}), useTheme: () => ({}) }))
vi.mock('../AgentEditor', () => ({ effortName: (x: string) => x }))
vi.mock('../AiAccounts', () => named('AddSheet'))
vi.mock('../StartPieces', () => named('OnboardingBar'))
vi.mock('../TeamKit', () => ({ ...named('FormColumn', 'FormError', 'FormField', 'FormSection', 'FormSheet', 'FormToggle', 'SmallButton'), rememberHaptics: () => ({ success: () => {} }) }))
vi.mock('../WebView', () => ({ shareFiles: () => {} }))
vi.mock('../YouForms', () => ({ youPickDocument: async () => null }))
const { Refusal } = (await import('../../app/Store')) as unknown as { Refusal: new (why: string, offline?: boolean) => Error }

type More = Piece['props'] & { header?: string; subtitle?: string; visible?: boolean; skip?: () => void; only?: string }
type Shown = Piece & { props: More }
interface Asked { method: string; params: Record<string, JSON>; bring: (v: JSON | null) => void; fail: (e: Error) => void }
let asked: Asked[]
let went: string[]
let drawn: ReactNode
const shown = (): Shown[] => onScreen(drawn) as Shown[]
/** All that is written there, the app's words and the file's, in order. */
const written = (): string[] =>
  shown()
    .filter(({ type, within }) => type !== 'Confirm' && !within.some((outer) => outer.type === 'Confirm'))
    .flatMap(({ type, props }) => [props.header, type === 'Text' ? spoken([{ type, props, within: [] }])[0] : props.text, props.title, props.subtitle, props.footer])
    .filter((x): x is string => typeof x === 'string')
const find = (title: string): More | undefined => shown().find(({ props }) => props.title === title)?.props
const tap = (title: string): void => {
  const button = find(title)
  if (!button?.onClick) throw new Error(`Nothing to touch says ${title}`)
  // As the phone's: one that is off takes no tap.
  if (button.enabled !== false) button.onClick()
}
const bar = (): More => shown().find(({ type }) => type === 'OnboardingBar')!.props as More
const confirming = (): More | undefined => shown().find(({ type, props }) => type === 'Confirm' && (props as More).visible)?.props as More | undefined
const settled = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r))
    shown()
  }
}
const answer = async (v: JSON | null): Promise<void> => {
  asked.at(-1)!.bring(v)
  await settled()
}
const fail = async (e: Error): Promise<void> => {
  asked.at(-1)!.fail(e)
  await settled()
}
const methods = (): string[] => asked.map((a) => a.method)

const agent = (name: string): JSON => ({ effort: 'low', handle: name.toLowerCase(), instructions: `Responda como ${name}.`, look: {}, name, role: `Cargo de ${name}`, skills: [] })
const team = (id: string, ...names: string[]): JSON => ({
  id,
  preview: {
    agents: names.map(agent), left: [], once: true, skills: [], stays: [],
    channels: [{ agents: names, answers: 'auto', closed: true, label: '', name: 'pedidos', threads: false, topic: 'Entregas' }],
    routines: [{ agent: names[0]!, name: 'Resumo', prompt: 'Some os pedidos.', schedule: { days: [1], time: '09:00' }, shared: false }],
  },
})
const came: JSON = { agents: [{ id: 'z', name: 'Zoe' }, { id: 'm', name: 'Max' }], channels: 1, routines: 1 }
const lost = (): Error => new Refusal('Sem conexão.', true)
const LEAVE = 'Não quero este time'
const IMPORT = 'Importar 2 agentes'

beforeEach(async () => {
  clearScreen()
  asked = []
  went = []
  phone.settled = true
  phone.backs = []
  phone.store = {
    agents: [], choosesReadyTeam: true, readyTeam: true, lacksAi: true, firstSetup: { agentId: null, later: false },
    importsAgents: true, me: { firstName: 'Mia' }, notice: null, phase: 'live', serverZone: 'America/Recife',
    agent: (id: string) => (went.includes('chosen z') ? new Agent({ id, name: 'Zoe', handle: 'zoe' }) : null),
    go: (route: string, tab: number) => went.push(`${route} in ${String(tab)}`),
    launch: (work: () => Promise<unknown>) => void work(),
    readyTeamChosen: async (id: string | null) => void went.push(`chosen ${String(id)}`),
    reload: async () => {},
    request: (method: string, params: Record<string, JSON>) => new Promise((bring, no) => asked.push({ method, params, bring, fail: no })),
  }
})

describe('the step of the first minutes', () => {
  beforeEach(async () => {
    const goes = (name: string) => () => void went.push(name)
    drawn = h(ReadyTeamStep, { step: 2, of: 3, back: goes('back'), done: goes('done'), later: goes('later'), gone: goes('gone') })
    await settled()
  })

  test('shows all of it, with what to do under all of it', async () => {
    expect(written()).toContain('Abrindo o time…')
    expect(find(LEAVE)).toBeUndefined()
    await answer(team('one', 'Zoe', 'Max'))
    const words = written()
    for (const line of ['Oi, Mia. Um time de agentes veio com esta instalação.', 'Zoe', 'Cargo de Zoe', 'Responda como Zoe.', 'Max', 'Responda como Max.', '#pedidos', 'Entregas', 'Resumo', 'Some os pedidos.'])
      expect(words).toContain(line)
    expect(words.join('\n')).toContain('Os agentes entram em teste e sem nenhum acesso.')
    expect(words.indexOf(IMPORT)).toBeGreaterThan(Math.max(words.indexOf('Some os pedidos.'), words.indexOf('#pedidos'), words.indexOf('Responda como Max.')))
    expect(words.at(-1)).toBe(LEAVE)
    expect(methods()).toEqual(['readyTeam'])
  })

  test('brings it once, holds the step meanwhile, and goes on when the app knows it', async () => {
    await answer(team('one', 'Zoe', 'Max'))
    const button = find(IMPORT)!
    button.onClick!()
    button.onClick!()
    find(LEAVE)!.onClick!()
    bar().back!()
    bar().skip!()
    expect(phone.backs.map((back) => back())).toEqual([true])
    phone.store.readyTeam = false // the news of it, before the answer
    await settled()
    expect([confirming(), asked.slice(1).map(({ method, params }) => [method, params]), went]).toEqual([undefined, [['bringReadyTeam', { id: 'one' }]], []])
    await answer(came)
    expect(went).toEqual(['chosen z', 'done'])
    expect(phone.store.notice).toBe('2 agentes entraram em teste, com 1 canal e 1 rotina desligada.')
  })

  test('is left out only after saying what that does', async () => {
    await answer(team('one', 'Zoe', 'Max'))
    tap(LEAVE)
    expect(methods()).toEqual(['readyTeam'])
    expect(confirming()).toMatchObject({ title: 'Deixar este time de fora?', destructive: true })
    confirming()!.onDismiss!()
    expect([confirming(), methods()]).toEqual([undefined, ['readyTeam']])
    tap(LEAVE)
    confirming()!.onConfirm!()
    expect([asked.at(-1)!.method, asked.at(-1)!.params]).toEqual(['refuseReadyTeam', { id: 'one' }])
    await answer(null)
    expect([went, phone.store.notice]).toEqual([['chosen null', 'done'], null])
  })

  test('may stay for later, or be come back from, while nothing is chosen', async () => {
    await answer(team('one', 'Zoe', 'Max'))
    expect(phone.backs.map((back) => back())).toEqual([false])
    bar().skip!()
    bar().back!()
    expect([went, methods()]).toEqual([['later', 'back'], ['readyTeam']])
  })

  test('one that cannot come in says why, and is only left out', async () => {
    await answer({ id: 'two', refused: 'Este arquivo é de uma versão mais nova.' })
    const words = written()
    expect(words).toContain('O time que veio com esta instalação não pode entrar agora.')
    expect(words).toContain('Este arquivo é de uma versão mais nova.')
    expect(words.join('\n')).not.toMatch(/Importar|Não quero este time/)
    tap('Seguir sem este time')
    expect(confirming()).toBeDefined()
    expect(methods()).toEqual(['readyTeam'])
  })

  test('another file left meanwhile shows in its place, says so first, and takes no tap or question meant for the other', async () => {
    await answer(team('one', 'Zoe', 'Max'))
    tap(LEAVE)
    confirming()!.onConfirm!()
    await fail(new Refusal('Outro time chegou. Veja este antes de escolher.'))
    await answer(team('two', 'Nina', 'Davi'))
    const words = written()
    expect(words).toContain('Responda como Nina.')
    expect(words).not.toContain('Responda como Zoe.')
    expect(words.indexOf('Outro time chegou. Veja este antes de escolher.')).toBeLessThan(words.indexOf('Nina'))
    expect([confirming(), went]).toEqual([undefined, []])
    // A tap on the question as it goes out is about the other one still.
    const leaving = shown().find(({ type }) => type === 'Confirm')!.props as More
    leaving.onConfirm!()
    expect(methods()).toEqual(['readyTeam', 'refuseReadyTeam', 'readyTeam'])
    phone.settled = false
    tap(IMPORT)
    expect(methods()).toEqual(['readyTeam', 'refuseReadyTeam', 'readyTeam'])
    expect(written().join('\n')).toContain('Toque ignorado')
    phone.settled = true
    tap(IMPORT)
    expect(asked.at(-1)!.params).toEqual({ id: 'two' })
  })

  test('with the answer lost, only what happened may be asked, and it goes on once that is known', async () => {
    await answer(team('one', 'Zoe', 'Max'))
    tap(IMPORT)
    await fail(lost())
    await fail(lost())
    expect(written()).toContain('Não deu para confirmar a importação, e os agentes podem ter entrado.')
    expect([find(IMPORT), find(LEAVE), went]).toEqual([undefined, undefined, []])
    tap('Conferir de novo')
    await answer(null)
    expect(went).toEqual(['chosen null', 'done'])
    expect(methods()).toEqual(['readyTeam', 'bringReadyTeam', 'readyTeam', 'readyTeam'])
  })

  test('a no is said by the button, and the same team may be chosen again', async () => {
    await answer(team('one', 'Zoe', 'Max'))
    tap(IMPORT)
    await fail(new Refusal('Não cabem mais agentes aqui.'))
    await answer(team('one', 'Zoe', 'Max'))
    const words = written()
    expect(words.indexOf('Não cabem mais agentes aqui.')).toBeGreaterThan(words.indexOf('Some os pedidos.'))
    tap(IMPORT)
    expect(written()).not.toContain('Não cabem mais agentes aqui.')
  })

  test('that could not be read says so, and is read again by a tap', async () => {
    await fail(lost())
    expect(written()).toContain('Sem conexão.')
    tap('Tentar de novo')
    await answer(team('one', 'Zoe', 'Max'))
    expect(find(IMPORT)).toBeDefined()
  })

  test('chosen on another device with it open, it reads again and goes on', async () => {
    await answer(team('one', 'Zoe', 'Max'))
    phone.store.readyTeam = false
    await settled()
    expect(methods()).toEqual(['readyTeam', 'readyTeam'])
    await answer(null)
    expect(went).toEqual(['chosen null', 'done'])
  })

  test.each([['no longer the owner', { choosesReadyTeam: false }], ['signed out', { choosesReadyTeam: false, phase: 'signedOut' }]])('%s, nothing of it stays, and a late answer changes nothing', async (_, now) => {
    await answer(team('one', 'Zoe', 'Max'))
    tap(IMPORT)
    Object.assign(phone.store, now)
    await settled()
    expect([written(), went]).toEqual([[], ['gone']])
    await answer(came)
    expect([went, phone.store.notice]).toEqual([['gone'], null])
  })
})

describe('the notice over Hoje', () => {
  const NOTICE = 'Um time de agentes veio com esta instalação.'
  beforeEach(async () => {
    drawn = h(ReadyTeamNotice, {})
    await settled()
  })

  test('shows only while one waits for this person, and reads nothing until it is opened', () => {
    expect([written(), methods()]).toEqual([[NOTICE, 'Ver o time'], []])
    phone.store.phase = 'offline'
    expect(written()).toEqual([])
    Object.assign(phone.store, { phase: 'live', readyTeam: false })
    expect(written()).toEqual([])
  })

  test('opens all of it, and what came in opens on its page', async () => {
    tap('Ver o time')
    await settled()
    await answer(team('one', 'Zoe', 'Max'))
    expect(written()).toContain('Responda como Max.')
    // At 320 points the bar cuts even 'Time de agentes', and at the normal size of text nothing under it says the rest.
    expect(shown().find(({ type }) => type === 'FormSheet')!.props.title).toBe('Time pronto')
    tap(IMPORT)
    phone.store.readyTeam = false // the news of it: the sheet waits for its own answer
    await settled()
    expect(shown().find(({ type }) => type === 'FormSheet')!.props.busy).toBe(true)
    await answer(came)
    expect(went).toEqual(['chosen z', 'agent z in 2'])
    expect(written()).toEqual([])
  })

  test('closes by itself when it was chosen on another device', async () => {
    tap('Ver o time')
    await settled()
    await answer(team('one', 'Zoe', 'Max'))
    phone.store.readyTeam = false
    await settled()
    await answer(null)
    expect([written(), went]).toEqual([[], ['chosen null']])
  })

  test('closes with the access', async () => {
    tap('Ver o time')
    await settled()
    Object.assign(phone.store, { choosesReadyTeam: false, phase: 'signedOut', readyTeam: false })
    await settled()
    expect(written()).toEqual([])
    await answer(team('one', 'Zoe', 'Max'))
    expect([written(), went]).toEqual([[], []])
  })
})

describe('who will talk to its first agent', () => {
  const zoe = (released: boolean) => Agent.decode({ id: 'z', name: 'Zoe', handle: 'zoe', ...(released ? {} : { testing: true }) })
  const option = (title: string): void => shown().find(({ type, props }) => type === 'Text' && props.children === title)!.within.findLast(({ type }) => type === 'Pressable')!.props.onPress!()
  beforeEach(async () => {
    Object.assign(phone.store, { agent: () => zoe(true), firstSetup: { agentId: 'z', later: false } })
    const goes = (name: string) => () => void went.push(name)
    drawn = h(AiStep, { step: 3, of: 3, back: goes('back'), done: goes('done'), later: goes('later') })
    await settled()
  })

  test('decides which AI to connect, and goes on once one is', async () => {
    expect(written()).toContain('Quem vai falar com Zoe?')
    const adding = (): string | undefined => (shown().find(({ type }) => type === 'AddSheet')?.props as More | undefined)?.only
    option('A equipe')
    expect(adding()).toBe('key')
    shown().find(({ type }) => type === 'AddSheet')!.props.onDismiss!()
    option('Só eu, por enquanto')
    expect(adding()).toBe('plan')
    phone.store.lacksAi = false
    await settled()
    expect(went).toEqual([]) // not under the sheet
    shown().find(({ type }) => type === 'AddSheet')!.props.onDismiss!()
    await settled()
    expect(went).toEqual(['done'])
  })

  test('may stay for later', () => {
    tap('Conectar depois')
    expect(went).toEqual(['later'])
  })

  test('says that people only see the team once it is released, while it is being tried', async () => {
    const told = (): boolean => written().some((x) => x.includes('As pessoas só veem um agente depois que você libera'))
    expect(told()).toBe(false)
    phone.store.agent = () => zoe(false)
    await settled()
    expect(told()).toBe(true)
  })

  test('connected on another device, it goes on by itself, and never once signed out', async () => {
    Object.assign(phone.store, { lacksAi: false, phase: 'signedOut' })
    await settled()
    expect(went).toEqual([])
    Object.assign(phone.store, { lacksAi: true, phase: 'live' })
    await settled()
    phone.store.lacksAi = false
    await settled()
    expect(went).toEqual(['done'])
  })
})
