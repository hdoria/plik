import { createElement as h, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Agent, Conversation, Person, Routine } from '../../core/Models'
import { L10n } from '../../ui/L10n'
import { followsFinger } from '../../ui/Standing'
import { ChannelSettings, MemberPicker, NewChannelSheet } from '../Channels'
import { ActivityFeed } from '../ActivityFeed'
import { AgentScreen, RoutinesScreen } from '../Team'
import { clearScreen, onScreen, type Piece } from './onScreen'

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown>, shown: true, uses24hours: false }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
// The pictures are required, not imported: Metro makes a number of each.
vi.hoisted(() => {
  const { _extensions } = process.getBuiltinModule('node:module') as unknown as { _extensions: Record<string, (m: { exports: unknown }) => void> }
  _extensions['.png'] = (m) => { m.exports = 1 }
})
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({ ...named('ActivityIndicator', 'FlatList', 'Pressable', 'ScrollView', 'Text', 'View'), useWindowDimensions: () => ({ width: 400, height: 800 }) }))
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }))
vi.mock('react-native-svg', () => ({ default: 'Svg', Rect: 'Rect' }))
vi.mock('expo-image', () => named('Image'))
vi.mock('expo-localization', () => ({
  getLocales: () => [{ languageCode: 'pt', languageTag: 'pt-BR' }],
  getCalendars: () => [{ uses24hourClock: phone.uses24hours }],
}))
vi.mock('../../app/Brand', () => ({ useBrandName: () => 'Tucano' }))
vi.mock('../../app/Nav', () => ({ Route: {}, useNav: () => ({ back: () => {} }), useTabShown: () => phone.shown }))
vi.mock('../../app/Store', () => ({ Refusal: class {}, useStore: () => phone.store, useStoreRef: () => phone.store }))
vi.mock('../../ui/Avatars', () => named('DrawnAgent'))
vi.mock('../../ui/Components', () => named('AgentFace'))
vi.mock('../../ui/Design', () => ({ ...named('GroupLabel', 'Icon', 'IconTile', 'WorkingRing'), Icons: { AutoMirrored: { Rounded: {} } } }))
vi.mock('../../ui/Presence', () => ({ Presence: { isWorking: () => false }, feminine: () => false, presence: () => ({ kind: 'free' }) }))
vi.mock('../../ui/Scaffolds', () => ({ ...named('Confirm', 'Empty', 'Screen', 'Sheet'), TopBar: ({ actions }: { actions: ReactElement }) => actions }))
vi.mock('../../ui/Theme', () => ({ alpha: () => '', body: () => ({}), display: () => ({}), useTheme: () => ({ agent: () => '', agentSoft: () => '', agentText: () => '' }) }))
vi.mock('../AgentEditor', () => ({ ...named('AgentEditor'), effortName: (x: string) => x }))
vi.mock('../AgentMemories', () => named('AgentMemoriesOf'))
vi.mock('../AgentTransfer', () => named('AgentExport', 'AgentImport'))
vi.mock('../AiLimits', () => named('AgentAiLimit'))
vi.mock('../Chat', () => named('Spinner'))
vi.mock('../Computers', () => ({ computerWord: (x: string) => x }))
vi.mock('../Invites', () => ({ startsInvites: () => false }))
vi.mock('../People', () => named('PeopleContent'))
vi.mock('../OpenRoutine', () => ({ ...named('OpenRoutine'), opens: () => false }))
vi.mock('../RoutineEditor', () => named('RoutineEditor'))
vi.mock('../TeamKit', () => ({
  ...named('DropdownMenu', 'FormButton', 'FormColumn', 'FormError', 'FormField', 'FormSection', 'MenuChoice', 'Refreshable', 'RoundInkButton', 'SegmentedTrack', 'SmallButton', 'TucanoSwitch'),
  rememberHaptics: () => ({ selection: () => {}, success: () => {} }),
}))
vi.mock('../TeamPending', () => named('TeamMeeting', 'TeamWikiAdd', 'TeamWikiPart'))

const agent = (more: object = {}): Agent => Agent.decode({ id: 'a', name: 'Lia', handle: 'lia', web: false, ...more })
let team: Agent[]
let offer: 'edit' | 'restore' | null
beforeEach(() => {
  clearScreen()
  offer = null
  phone.shown = true
  L10n.setLanguage('pt')
  phone.store = {
    get agents() { return team }, get team() { return team }, agent: (id: string) => team.find((a) => a.id === id) ?? null,
    agentsOff: null, offers: () => offer, releases: () => false, serves: () => true, exportsAgents: false, isAdmin: false,
    messages: new Map(), connectors: [], routines: [], computers: { read: () => {}, standing: () => null },
  }
})
const words = (all: Piece[]): unknown[] => all.filter((p) => p.type === 'Text').map((p) => p.props.children)

describe('the page of an agent', () => {
  const page = (a: Agent): Piece[] => {
    team = [a]
    return onScreen(h(AgentScreen, { agentId: 'a' }))
  }
  const CHAT = 'Só conversa: não usa ferramentas.'

  test.each([
    ['read', 'Só lê'],
    ['write', 'Acesso desconhecido'],
  ])('says what it reads of the wiki: %s', (wiki, access) => {
    const said = words(page(agent({ wiki })))
    expect(said.slice(said.indexOf('Wiki'))[1]).toBe(access)
    expect(said).not.toContain(CHAT)
  })

  test('says nothing of the wiki for one that does not read it', () => {
    const said = words(page(agent({ wiki: 'none' })))
    expect(said).not.toContain('Wiki')
    expect(said).toContain(CHAT)
  })

  test('has the pencil only for who may change it', () => {
    const pencil = (): Piece | undefined => page(agent()).find((p) => (p.props as { accessibilityLabel?: string }).accessibilityLabel === 'Editar Lia')
    expect(pencil()).toBeUndefined()
    offer = 'edit'
    expect(pencil()).toBeDefined()
  })
})

describe('what an agent used this month, on its page', () => {
  const page = (): Piece[] => {
    team = [agent({ used: 1200, limit: 5000 })]
    return onScreen(h(AgentScreen, { agentId: 'a' }))
  }

  test('on PostgreSQL is only on its limit’s card: the agent itself comes with no count', () => {
    phone.store.onPostgres = true
    const all = page()
    expect(all.filter((p) => p.type === 'AgentAiLimit').map((p) => (p.props as { agent?: Agent }).agent?.id)).toEqual(['a'])
    expect(words(all)).toContain('pedidos feitos')
    expect(words(all)).not.toContain('do limite de 5k')
  })

  test('elsewhere is as the agent itself comes', () => {
    phone.store.onPostgres = false
    expect(words(page())).toContain('do limite de 5k')
  })
})

describe('an agent in test, on its page', () => {
  const RELEASE = 'Liberar para a equipe'
  const IGNORED = 'Toque ignorado: o cartão tinha acabado de aparecer ou de mudar de lugar. Confira e toque de novo.'
  let now: number
  let manages: boolean
  let released: string[]
  let told: string[]
  const page = (): Piece[] => onScreen(h(AgentScreen, { agentId: 'a' }))
  const tap = (): void => page().find(({ props }) => props.title === RELEASE)!.props.onClick!()
  const touch = (): void => followsFinger.onTouchStartCapture({ nativeEvent: { timestamp: now } })
  /** The page stays as it is for longer than a double tap takes. */
  const stays = (): void => { page(); now += 700 }
  beforeEach(() => {
    now = 0
    manages = true
    released = []
    told = []
    team = [agent({ testing: true })]
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    Object.assign(phone.store, {
      releases: (a: Agent) => manages && a.raw.testing === true && !a.archived, releasing: () => false,
      launch: (work: () => Promise<void>) => work(), releaseAgent: (id: string) => { released.push(id); return Promise.resolve(false) },
      tell: (text: string) => told.push(text),
    })
  })
  afterEach(() => {
    followsFinger.onTouchEnd()
    vi.restoreAllMocks()
  })

  describe.each([
    ['by a tap on its card, in a search or on a link', () => {}],
    ['by making it, when it gets to the phone after its page opened', () => { team = []; stays(); team = [agent({ testing: true })] }],
    ['by bringing it back from the archive', () => { team = [agent({ testing: true, archived: true })]; stays(); team = [agent({ testing: true })] }],
    ['by letting the person manage agents', () => { manages = false; stays(); manages = true }],
    ['by closing the screen that was over the page', () => { stays(); phone.shown = false; stays(); phone.shown = true }],
  ])('put under the finger %s', (_, comes) => {
    beforeEach(() => { comes(); page() })

    test('is not released by the second tap of a double tap, which says so', () => {
      now += 100
      tap()
      expect([released, told]).toEqual([[], [IGNORED]])
      now += 499
      tap()
      expect([released, told]).toEqual([[], [IGNORED, IGNORED]])
    })

    test('nor by one that a busy app gets to much later', () => {
      now += 100
      touch()
      now += 900
      tap()
      expect([released, told]).toEqual([[], [IGNORED]])
    })

    test.each(['a finger', 'a screen reader'])('is released by a tap of its own, by %s', (by) => {
      now += 600
      if (by === 'a finger') { touch(); now += 80 }
      tap()
      expect([released, told]).toEqual([['a'], []])
    })
  })

  test('takes the tap that comes right after the page scrolled, or after something over it grew', () => {
    stays()
    for (const { props } of page()) props.onLayout?.({ nativeEvent: { layout: { x: 20, y: 40, width: 360, height: 120 } } })
    now += 100
    tap()
    expect([released, told]).toEqual([['a'], []])
  })
})

test('the agents of a channel are picked among those the team has: not one in test, nor in the archive', () => {
  team = [agent(), agent({ id: 'b', name: 'Bia', testing: true }), agent({ id: 'c', name: 'Caio', archived: true })]
  const said = words(onScreen(h(MemberPicker, { has: () => false, onTurn: () => {} })))
  expect(said).toContain('Lia')
  expect(said).not.toContain('Bia')
  expect(said).not.toContain('Caio')
})

describe('who is in a channel', () => {
  const box = (all: Piece[], name: string): Piece | undefined => all.find((p) => p.type === 'Pressable' && words(all.filter((x) => x.within.includes(p))).includes(name))
  const on = (all: Piece[]): string[] => team.map((a) => a.name).filter((name) => (box(all, name)?.props as { accessibilityState?: { checked: boolean } }).accessibilityState?.checked === true)
  const tap = (all: Piece[], name: string): void => box(all, name)!.props.onPress!()
  const save = (all: Piece[]): void => all.find((p) => p.type === 'Sheet')!.props.onConfirm!()
  let asked: unknown[][]
  let working: Promise<unknown>[]
  beforeEach(() => {
    asked = []
    working = []
    const ask = (name: string, answer: unknown = null) => async (...args: unknown[]) => { asked.push([name, ...args]); return answer }
    team = ['Ana', 'Bia', 'Caio', 'Davi'].map((name) => agent({ id: name.toLowerCase(), name }))
    Object.assign(phone.store, {
      people: [], you: 'p', onPostgres: true, launch: (work: () => Promise<unknown>) => void working.push(work()),
      renameChannel: ask('rename'), setTopic: ask('topic'), setMembers: ask('list'), changeAgents: ask('change'), createChannel: ask('create', 'new'),
    })
  })

  const settings = (): Piece[] => onScreen(h(ChannelSettings, { id: 'c', onDismiss: () => {} }))
  const warns = () => settings().filter((p) => p.props.accessibilityLiveRegion === 'polite').map((p) => p.props.children)
  const warning = 'Depois de salvar, nenhum agente responde em #vendas sem um @.'

  test('taking out the lead warns even with another left, until undone, and still saves', async () => {
    phone.store.conversation = () => new Conversation({ id: 'c', name: 'vendas', answers: 'lead', lead: 'ana', members: ['ana', 'bia'] })
    expect(warns()).toEqual([])
    tap(settings(), 'Ana')
    expect(warns()).toEqual([warning])
    tap(settings(), 'Ana')
    expect(warns()).toEqual([])
    tap(settings(), 'Bia')
    expect(warns()).toEqual([])
    tap(settings(), 'Ana')
    expect(settings().find((p) => p.type === 'Sheet')!.props.confirmEnabled).toBe(true)
    save(settings())
    await Promise.all(working)
    expect(asked).toEqual([['change', 'c', { add: [], remove: ['bia', 'ana'] }]])
  })

  test('automatic answers warn only a current owner or admin, counting all changes and who is there now', () => {
    let members = ['ana', 'bia']
    phone.store.conversation = () => new Conversation({ id: 'c', name: 'vendas', answers: 'auto', members })
    phone.store.people = [new Person({ id: 'p', role: 'owner' })]
    tap(settings(), 'Ana')
    expect(warns()).toEqual([])
    tap(settings(), 'Bia')
    expect(warns()).toEqual([warning])
    tap(settings(), 'Caio')
    expect(warns()).toEqual([])
    tap(settings(), 'Caio')
    members = ['ana', 'bia', 'davi']
    expect(warns()).toEqual([])
    members = ['ana', 'bia']
    phone.store.people = [new Person({ id: 'p', role: 'admin' })]
    L10n.setLanguage('en')
    expect(warns()).toEqual(['Once you save, no agent answers in #vendas without an @.'])
    phone.store.people = [new Person({ id: 'p', role: 'member' })]
    expect(warns()).toEqual([])
    phone.store.people = []
    expect(warns()).toEqual([])
  })

  test('alone, losing the sole released agent warns unless replaced or mentions are required', () => {
    team.push(agent({ id: 'old', archived: true }), agent({ id: 'new', testing: true }))
    let channel = new Conversation({ id: 'c', name: 'vendas', members: ['ana', 'old', 'new'] })
    phone.store.conversation = () => channel
    phone.store.people = [new Person({ id: 'p' })]
    tap(settings(), 'Ana')
    expect(warns()).toEqual([warning])
    phone.store.onPostgres = false
    expect(warns()).toEqual([])
    phone.store.onPostgres = true
    tap(settings(), 'Bia')
    expect(warns()).toEqual([])
    tap(settings(), 'Caio')
    expect(warns()).toEqual([warning])
    tap(settings(), 'Caio')
    tap(settings(), 'Bia')
    channel = channel.copy({ members: ['ana', 'bia'] })
    tap(settings(), 'Bia')
    expect(warns()).toEqual([])
    channel = channel.copy({ members: ['ana'], answers: 'mention' })
    expect(warns()).toEqual([])
    channel = channel.copy({ answers: null })
    phone.store.people = [new Person({ id: 'p' }), new Person({ id: 'q' })]
    expect(warns()).toEqual([])
  })

  test('its settings show who someone else puts in or takes out, and save only what the person turned', async () => {
    const holds = (...members: string[]): void => { phone.store.conversation = () => new Conversation({ id: 'c', name: 'team', members }) }
    holds('ana', 'bia')
    expect(on(settings())).toEqual(['Ana', 'Bia'])
    tap(settings(), 'Caio')
    tap(settings(), 'Ana')
    expect(on(settings())).toEqual(['Bia', 'Caio'])
    // Someone else puts Davi in and takes Bia out.
    holds('ana', 'davi')
    expect(on(settings())).toEqual(['Caio', 'Davi'])
    save(settings())
    await Promise.all(working)
    expect(asked).toEqual([['change', 'c', { add: ['caio'], remove: ['ana'] }]])
  })

  describe('the name and the topic in its settings', () => {
    const holds = (name: string, topic: string): void => { phone.store.conversation = () => new Conversation({ id: 'c', name, topic, members: ['ana'] }) }
    const field = (placeholder: string): Piece => settings().find((p) => p.type === 'FormField' && p.props.placeholder === placeholder)!
    const [NAME, TOPIC] = ['nome', 'Do que se fala aqui']
    const fields = (): unknown[] => [NAME, TOPIC].map((name) => field(name).props.value)
    const saves = async (): Promise<unknown[][]> => {
      asked = []
      save(settings())
      await Promise.all(working)
      return asked
    }
    const agents = (...add: string[]): unknown[] => ['change', 'c', { add, remove: [] }]
    beforeEach(() => holds('team', 'Plans'))

    test('show what someone else writes, and stay theirs when the person changes only the agents', async () => {
      expect(fields()).toEqual(['team', 'Plans'])
      tap(settings(), 'Bia')
      holds('sales', 'Prices')
      expect(fields()).toEqual(['sales', 'Prices'])
      expect(await saves()).toEqual([agents('bia')])
    })

    test('save only the one the person typed in, over what someone else wrote there', async () => {
      field(TOPIC).props.onValueChange!(' This week ')
      holds('sales', 'Prices')
      expect(fields()).toEqual(['sales', ' This week '])
      expect(await saves()).toEqual([['topic', 'c', 'This week'], agents()])
    })

    test('typed back to what they were, leave what someone else wrote', async () => {
      field(NAME).props.onValueChange!('teams')
      holds('sales', 'Plans')
      field(NAME).props.onValueChange!('team')
      expect(fields()).toEqual(['team', 'Plans'])
      expect(await saves()).toEqual([agents()])
    })

    test('once saved, are not sent again after a no to the rest', async () => {
      const { Refusal } = await import('../../app/Store')
      const no = Object.assign(new (Refusal as unknown as new () => Error)(), { why: 'No.' })
      const { changeAgents } = phone.store
      phone.store.changeAgents = () => Promise.reject(no)
      field(NAME).props.onValueChange!('deals')
      field(TOPIC).props.onValueChange!('')
      expect(await saves()).toEqual([['rename', 'c', 'deals'], ['topic', 'c', '']])
      expect(settings().some((p) => p.type === 'FormError' && p.props.text === 'No.')).toBe(true)
      // Someone else writes in both before the person tries again.
      holds('sales', 'Prices')
      phone.store.changeAgents = changeAgents
      expect(await saves()).toEqual([agents()])
    })

    test('leave the question before deleting it with the name it has now', () => {
      const asked = (): unknown => settings().find((p) => p.type === 'Confirm')?.props.title
      field(NAME).props.onValueChange!('deals')
      expect(asked()).toBeUndefined()
      settings().find((p) => p.type === 'FormButton')!.props.onClick!()
      expect(asked()).toBe('Apagar #team?')
      holds('sales', 'Plans')
      expect(asked()).toBe('Apagar #sales?')
      expect(fields()).toEqual(['deals', 'Plans'])
      // Someone else deletes it meanwhile: the last name it had, and never "#?".
      phone.store.conversation = () => null
      expect(asked()).toBe('Apagar #sales?')
    })

    test('wait for the channel, and send nothing once it is gone', async () => {
      phone.store.conversation = () => null
      const ready = (): unknown => settings().find((p) => p.type === 'Sheet')!.props.confirmEnabled
      expect(fields()).toEqual(['', ''])
      expect(ready()).toBe(false)
      holds('team', 'Plans')
      expect(fields()).toEqual(['team', 'Plans'])
      expect(ready()).toBe(true)
      field(NAME).props.onValueChange!('deals')
      phone.store.conversation = () => null
      expect(await saves()).toEqual([])
    })
  })

  test('a new one gets the whole list', async () => {
    const making = (): Piece[] => onScreen(h(NewChannelSheet, { created: () => {}, onDismiss: () => {} }))
    making().find((p) => p.type === 'FormField')!.props.onValueChange!('sales')
    for (const name of ['Ana', 'Bia', 'Ana', 'Davi']) tap(making(), name)
    expect(on(making())).toEqual(['Bia', 'Davi'])
    save(making())
    await Promise.all(working)
    expect(asked).toEqual([['create', 'sales'], ['list', 'new', ['bia', 'davi']]])
  })
})

test.each([
  ['paused', 'Os agentes estão pausados agora.'],
  ['service', 'Agentes não respondem neste servidor agora.'],
])('the routines say why no agent runs them, to everyone, while it lasts: %s', (why, now) => {
  const said = (): unknown[] => words(onScreen(h(RoutinesScreen)))
  expect(said()).not.toContain(now)
  phone.store.agentsOff = why
  expect(said()).toContain(now)
  phone.store.agentsOff = null
  expect(said()).not.toContain(now)
})

test.each([
  ['pt', false, '2:15 PM', 'Próxima:'],
  ['en', true, '14:15', 'Next:'],
] as const)('Today and Routines agree on the next run with %s and a 24-hour clock of %s', (language, uses24hours, time, next) => {
  L10n.setLanguage(language)
  phone.uses24hours = uses24hours
  const routine = Routine.decode({ id: 'r', name: 'Check orders', enabled: true, nextAt: new Date(2027, 0, 10, 14, 15).getTime() })
  Object.assign(phone.store, {
    routines: [routine], upcomingRoutines: [routine], working: [], isAsking: () => false,
    conversation: () => null, agent: () => null, canEdit: () => false, runs: () => false,
  })
  const visible = (view: ReactElement): string => words(onScreen(view)).join(' ').replace(/\s+/g, ' ')
  expect(visible(h(ActivityFeed))).toContain(time)
  const list = visible(h(RoutinesScreen))
  expect(list).toContain(next)
  expect(list).toContain(time)
})

test('a routine asked to run has its button off until the answer comes, a tap on it opens nothing, and the others stay as they are', () => {
  let asking = ['r1']
  Object.assign(phone.store, {
    you: 'me', isShared: false, conversation: () => null, canEdit: () => true, runs: () => true, isAsking: (r: Routine) => asking.includes(r.id),
    routines: ['r1', 'r2'].map((id) => Routine.decode({ id, name: id, agentId: 'a', owner: 'me' })),
  })
  /** Of each card: whether "Rodar agora" is on, and whether the card opens. */
  const cards = (): unknown[] => onScreen(h(RoutinesScreen)).filter(({ props }) => props.title === 'Rodar agora')
    .map(({ props, within }) => [props.enabled, within.findLast(({ type }) => type === 'Pressable')!.props.onPress !== undefined])
  expect(cards()).toEqual([[false, false], [true, true]])
  asking = []
  expect(cards()).toEqual([[true, true], [true, true]])
})

test('a routine is run now only where the Store says it runs, and the rest of its card stays', () => {
  let runs = false
  const ran: string[] = []
  Object.assign(phone.store, {
    you: 'me', isShared: true, conversation: () => null, name: () => 'Ana', canEdit: () => true, runs: () => runs, isAsking: () => false,
    routines: [Routine.decode({ id: 'r', name: 'Resumo', agentId: 'a', prompt: 'Resuma', scope: 'channel', enabled: true })],
    launch: (work: () => unknown) => work(), run: (r: Routine) => ran.push(r.id),
  })
  const buttons = (): Piece[] => onScreen(h(RoutinesScreen)).filter(({ type }) => type === 'SmallButton' || type === 'TucanoSwitch')
  const titles = (): unknown[] => buttons().map(({ type, props }) => props.title ?? type)
  expect(titles()).toEqual(['TucanoSwitch', 'Me avise'])
  runs = true
  expect(titles()).toEqual(['TucanoSwitch', 'Me avise', 'Rodar agora'])
  buttons().at(-1)?.props.onClick?.()
  expect(ran).toEqual(['r'])
  runs = false
  expect(titles()).toEqual(['TucanoSwitch', 'Me avise'])
})
