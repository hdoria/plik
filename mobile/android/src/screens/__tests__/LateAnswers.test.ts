import { readFileSync } from 'node:fs'
import { createElement as h, type ReactElement } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { LocalTabShown, Nav, Route } from '../../app/Nav'
import { LocalTab } from '../../app/Tab'
import { Agent } from '../../core/Models'
import { AgentImport } from '../AgentTransfer'
import { ChatsScreen } from '../Chats'
import { FindResults } from '../Find'
import { FirstSteps } from '../StartFirstSteps'
import { AgentScreen, TeamScreen } from '../Team'
import { clearScreen, onScreen, type Piece } from './onScreen'

// What waits for the server before it opens, asked for in one tab (Team, for all of them), with the person in another by the time
// the answer comes.
// The Store's own part, what Root does with it and what Today asks for are in OpenScreens.test.ts; the wiki's sources, in WikiUpkeep.test.ts.
const CHATS = 1
const TEAM = 2
const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown>, nav: null as unknown }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
// The pictures are required, not imported: Metro makes a number of each.
vi.hoisted(() => {
  const { _extensions } = process.getBuiltinModule('node:module') as unknown as { _extensions: Record<string, (m: { exports: unknown }) => void> }
  _extensions['.png'] = (m) => { m.exports = 1 }
})
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({
  ...named('ActivityIndicator', 'FlatList', 'Pressable', 'ScrollView', 'Text', 'View'),
  Animated: { View: 'Animated.View', Value: class { interpolate = () => 0 } },
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  LayoutAnimation: { configureNext: () => {}, Types: {} },
  Platform: { OS: 'android' },
  useWindowDimensions: () => ({ width: 400, height: 800 }),
}))
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }))
vi.mock('react-native-svg', () => ({ default: 'Svg', Rect: 'Rect' }))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: async () => null } }))
vi.mock('expo-application', () => ({}))
vi.mock('expo-image', () => named('Image'))
vi.mock('expo-notifications', () => ({}))
vi.mock('../../app/ExportFile', () => ({}))
vi.mock('../../app/Nav', async (original) => ({ ...(await original<object>()), useNav: () => phone.nav }))
vi.mock('../../app/Notifications', () => ({ Notifications: { allowed: async () => true } }))
vi.mock('../../app/PickedFile', () => ({}))
vi.mock('../../app/Store', () => ({ Refusal: class {}, useStore: () => phone.store, useStoreRef: () => phone.store }))
vi.mock('../../core/AgentTransfer', () => ({
  /** The file is in already: what is left is the page of the first one that came. */
  ImportDesk: class { done = [{ id: 'a', name: 'Lia' }]; brought = { channels: 0, routines: 0 }; preview = null; look(): void {} close(): void {} },
}))
vi.mock('../../ui/Avatars', () => named('DrawnAgent'))
vi.mock('../../ui/Components', () => named('AgentFace', 'GroupFace', 'PersonFace'))
vi.mock('../../ui/Design', () => ({ ...named('Chip', 'Field', 'GroupLabel', 'Icon', 'IconTile', 'SoftButton', 'WorkingRing'), Icons: { AutoMirrored: { Rounded: {} } } }))
vi.mock('../../ui/L10n', () => ({ L10n: { locale: 'pt-BR' }, t: (x: string) => x, tp: (x: string) => x }))
vi.mock('../../ui/Presence', () => ({ Presence: { isWorking: () => false }, feminine: () => false, presence: () => ({ kind: 'free' }) }))
vi.mock('../../ui/Scaffolds', () => named('Confirm', 'Empty', 'Screen', 'Sheet', 'TopBar', 'WholeTitle'))
vi.mock('../../ui/Theme', () => ({ alpha: () => '', body: () => ({}), display: () => ({}), useTheme: () => ({ agent: () => '', agentSoft: () => '', agentText: () => '' }) }))
vi.mock('../../ui/When', () => named('When'))
vi.mock('../AgentEditor', () => named('AgentEditor'))
vi.mock('../AgentMemories', () => named('AgentMemoriesOf'))
vi.mock('../AgentTest', () => named('AgentInTestOnPage', 'TestBadge'))
vi.mock('../Artifacts', () => ({}))
vi.mock('../Channels', () => named('NewChannelSheet', 'NewConversationSheet'))
vi.mock('../Chat', () => named('AnimatedVisibility'))
vi.mock('../Computers', () => ({ computerWord: (x: string) => x }))
vi.mock('../Invites', () => ({ startsInvites: () => false }))
vi.mock('../OpenRoutine', () => named('OpenRoutine'))
vi.mock('../Paused', () => named('AgentsPaused', 'PausedNow'))
vi.mock('../People', () => named('PeopleContent'))
vi.mock('../RoutineEditor', () => named('RoutineEditor'))
vi.mock('../StartFirstAgent', () => ({ FirstAgentBack: { Provider: 'FirstAgentBack' }, FirstAgentFlow: 'FirstAgentFlow' }))
vi.mock('../StartPieces', () => ({ ...named('AnimatedVisibility'), animate: () => ({ start: () => {}, stop: () => {} }), pullUp: () => ({}) }))
vi.mock('../TeamKit', () => ({
  ...named('DropdownMenu', 'FormColumn', 'FormError', 'FormSection', 'FormSheet', 'FormToggle', 'MenuChoice', 'Refreshable', 'RoundInkButton', 'SegmentedTrack', 'SmallButton', 'TucanoSwitch'),
  rememberHaptics: () => ({ impact: () => {}, success: () => {} }),
}))
vi.mock('../TeamPending', () => named('TeamMeeting', 'TeamWikiAdd', 'TeamWikiPart', 'WikiAddSheet'))
vi.mock('../WebView', () => ({}))
vi.mock('../YouForms', () => ({}))

const passed = (ms = 0): Promise<void> => new Promise((done) => setTimeout(done, ms))
const lia = Agent.decode({ id: 'a', name: 'Lia', handle: 'lia', web: false })
let nav: Nav
let here: readonly Agent[]
/** The server's answer to what was asked last. */
let answer: (said: string | null) => void
const routes = (): Route[][] => nav.stacks.map((stack) => stack.map((e) => e.route))
const words = (node: unknown): string => {
  if (Array.isArray(node)) return node.map(words).join('')
  if (typeof node === 'object' && node !== null) return words((node as ReactElement<{ children?: unknown }>).props.children)
  return typeof node === 'string' ? node : ''
}
/** A screen in Team, as the tabs draw it: alive in any of them, and told whether its tab is the one shown. */
const inTeam = (screen: ReactElement): Piece[] =>
  onScreen(h(LocalTab.Provider, { value: TEAM }, h(LocalTabShown.Provider, { value: nav.tab === TEAM }, screen)))
const shown = async (screen: ReactElement): Promise<Piece[]> => {
  for (let i = 0; i < 3; i += 1) {
    inTeam(screen)
    await passed()
  }
  return inTeam(screen)
}
const tap = (pieces: Piece[], label: string): void => {
  const found = pieces.filter(({ props }) => typeof props.onPress === 'function' && (props.accessibilityLabel === label || words(props.children).includes(label)))
  expect(found, label).toHaveLength(1)
  found[0]!.props.onPress!()
}

beforeEach(() => {
  clearScreen()
  phone.nav = nav = new Nav()
  nav.tab = TEAM
  nav.open(Route.Skills)
  here = [lia]
  const asked = (): Promise<string | null> => new Promise((bring) => { answer = bring })
  phone.store = {
    phase: 'live', server: { id: 's' }, isAdmin: true, managesAgents: true, importsAgents: true, exportsAgents: false,
    get agents() { return here }, get team() { return here }, agent: (id: string) => here.find((a) => a.id === id) ?? null,
    offers: () => null, serves: () => false, has: () => false, isMine: () => false, ai: null, connections: null, computers: { read: () => {}, standing: () => null },
    aiLimits: { changes: false },
    messages: new Map(), connectors: [], routines: [], conversations: [], recentConversations: [], chatPins: new Set(), people: [], artifacts: [], waitingDocuments: [],
    found: (hits: unknown) => hits, wikiSearch: async () => [],
    request: async () => [{ messageId: 'm', conversationId: 'c', where: '# c', author: 'Ana', snippet: 'the words' }],
    launch: (work: () => Promise<unknown>) => void work(),
    // As Root opens them (OpenScreens.test.ts).
    go: (route: Route, tab?: number) => nav.open(route, tab),
    dm: asked,
    openHit: async (_: string, id: string, tab?: number) => { if (await asked() !== null) nav.open(Route.Thread('c', id), tab) },
    reload: async () => { await asked(); here = [lia] },
  }
})

/** From the menu over the list of conversations, in a sheet closed before the answer. */
const fromTheMenu = (title: string, sheet: string, done: string) => async (screen: ReactElement): Promise<void> => {
  const inside = (node: unknown): ReactElement<Record<string, unknown>>[] => {
    if (Array.isArray(node)) return node.flatMap(inside)
    if (typeof node !== 'object' || node === null) return []
    const piece = node as ReactElement<Record<string, unknown>>
    return [piece, ...inside(piece.props.children)]
  }
  const drawn = async (kind: string): Promise<Record<string, unknown>> => ({ ...(await shown(screen)).find(({ type }) => type === kind)?.props })
  const { ListHeaderComponent: head } = await drawn('FlatList')
  const choice = inside(head).find(({ type, props }) => type === 'MenuChoice' && props.title === title)
  ;(choice?.props.onClick as () => void)()
  const open = await drawn(sheet)
  answer = open[done] as typeof answer
  ;(open.onDismiss as () => void)()
}

type Place = { what: string; screen: ReactElement; ask: (screen: ReactElement) => Promise<void>; opens: Route }
describe.each<Place>([
  { what: 'the first conversation with an agent', screen: h(AgentScreen, { agentId: 'a' }), ask: async (screen) => tap(await shown(screen), 'Conversar com %@'), opens: Route.Chat('c') },
  { what: 'an agent picked in the list of conversations', screen: h(ChatsScreen), ask: fromTheMenu('Nova conversa', 'NewConversationSheet', 'opened'), opens: Route.Chat('c') },
  { what: 'a channel just made', screen: h(ChatsScreen), ask: fromTheMenu('Novo canal', 'NewChannelSheet', 'created'), opens: Route.Chat('c') },
  { what: 'the first step that asks for a task', screen: h(FirstSteps), ask: async (screen) => tap(await shown(screen), 'Pedir a primeira tarefa'), opens: Route.Chat('c') },
  {
    what: 'the page of an agent just made, its form still up over the tab that a notice went to', screen: h(TeamScreen), opens: Route.Agent('a'),
    ask: async (screen) => {
      const drawn = async (kind: string, title?: string): Promise<Record<string, unknown>> =>
        ({ ...(await shown(screen)).find(({ type, props }) => type === kind && props.title === title)?.props })
      ;((await drawn('MenuChoice', 'Criar do zero')).onClick as () => void)()
      answer = (await drawn('AgentEditor')).created as typeof answer
    },
  },
  {
    what: 'the page of an agent brought in from a file', screen: h(AgentImport, { onDismiss: () => {} }), opens: Route.Agent('a'),
    ask: async (screen) => {
      here = []
      await shown(screen)
    },
  },
  {
    what: 'a message found in a search', screen: h(FindResults, { query: 'words' }), opens: Route.Thread('c', 'm'),
    ask: async (screen) => {
      await shown(screen)
      await passed(300) // the search waits for the words to be all there
      tap(await shown(screen), '# c · Ana')
    },
  },
])('$what', ({ screen, ask, opens }) => {
  beforeEach(() => ask(screen))

  test('opens where it was asked for when the person went to another tab, and they stay where they are', async () => {
    nav.tab = CHATS
    nav.open(Route.Chat('d'))
    inTeam(screen)
    answer(opens.kind === 'agent' ? 'a' : 'c')
    await passed()
    expect([nav.tab, routes()]).toEqual([CHATS, [[], [Route.Chat('d')], [Route.Skills, opens], []]])
  })

  test('opens as ever for who is back before the answer', async () => {
    nav.tab = CHATS
    inTeam(screen)
    nav.tab = TEAM
    inTeam(screen)
    answer(opens.kind === 'agent' ? 'a' : 'c')
    await passed()
    expect([nav.tab, routes()]).toEqual([TEAM, [[], [], [Route.Skills, opens], []]])
  })
})

describe('the first step that asks for a task, with no conversation to open', () => {
  const sheets = async (): Promise<number> => (await shown(h(FirstSteps))).filter(({ type }) => type === 'Sheet').length
  beforeEach(async () => tap(await shown(h(FirstSteps)), 'Pedir a primeira tarefa'))

  test('offers to make an agent', async () => {
    answer(null)
    expect(await sheets()).toBe(1)
  })

  test('puts nothing over another tab', async () => {
    nav.tab = CHATS
    inTeam(h(FirstSteps))
    answer(null)
    expect(await sheets()).toBe(0)
  })
})

/** The iPhone does the same: nothing here runs Swift, so its files are read. */
describe('on the iPhone', () => {
  const read = (file: string): string => readFileSync(new URL(`../../../../ios/Tucano/${file}`, import.meta.url), 'utf8')

  test.each([
    ['Screens.swift', 'the first conversation with an agent', 'if let c = await store.dm(with: a) { store.go(.chat(c), in: tab, behind: true) }'],
    ['Screens.swift', 'an agent picked in the list of conversations', 'NewConversationSheet { store.go(.chat($0), in: tab) }'],
    ['Screens.swift', 'a channel just made', 'NewChannelSheet { store.go(.chat($0), in: tab) }'],
    ['Screens.swift', 'the page of an agent just made', 'AgentEditor(existing: nil) { if let id = $0 { store.go(.agent(id), in: tab) } }'],
    ['FirstSteps.swift', 'the first step that asks for a task', 'if let a = store.team.first, let c = await store.dm(with: a) { store.go(.chat(c), in: tab, behind: true) }'],
    ['AgentTransfer.swift', 'the page of an agent brought in from a file', 'store.agent(id) != nil { store.go(.agent(id), in: tab) }'],
    ['Find.swift', 'a message found in a search', 'Task { await store.openHit(hit, in: tab) }'],
    ['Chat.swift', 'a favorite message', 'm.conversationId == chat { store.openResult(m, in: tab) }'],
  ])('%s: %s opens in the tab it was asked for in', (file, _, line) => {
    const screen = read(file).split(/^(?=(?:private )?struct \w+: View)/mu).find((part) => part.includes(line))
    expect(screen).toContain('@Environment(\\.tab) private var tab\n')
  })

  test.each([
    ['FirstSteps.swift', 'a sheet does not go over another tab', 'else if store.managesAgents, here { makingAgent = true }'],
    ['FirstSteps.swift', 'and it knows whether it is in sight', '.modifier(InView(here: $here))'],
    ['Root.swift', 'each tab tells its screens which one it is', '.environment(\\.tab, i)\n'],
    ['Root.swift', 'what Today waited for opens in it, and moves nobody', 'Task {\n                await clearOfSheets(for: 0, visit: visit, behind: true)\n                guard canOpenScreens(in: visit) else { return }\n                open(.chat(c), in: 0)\n            }'],
    ['Root.swift', 'a notice closes the sheet that is up, so one is never over a tab that it is not of', 'PushCenter.shared.opening = nil\n        closeCovers()\n'],
    ['Root.swift', 'what has no tab opens in the one shown', 'store.toOpen.map { ($0.tab ?? tab, $0, visit) }'],
    ['Root.swift', 'navigation waits for the sheet and checks the session again', 'await clearOfSheets(for: item.tab, visit: item.visit, behind: item.screen.behind)\n            guard canOpenScreens(in: item.visit) else { return false }\n            open(item.screen, in: item.tab)'],
    ['Root.swift', 'only the same signed-in visit can keep opening screens', '!Task.isCancelled && !store.stopped && store.phase != .signedOut && store.sessionVisit == visit'],
    ['Root.swift', 'the sheet of the tab shown stays for what opens in another, or behind it', 'if presented != nil, i == tab, !behind {\n            closeCovers()\n'],
    ['Root.swift', 'a sheet that stayed is waited for while the person closes it', 'while presented?.isBeingDismissed == true, canOpenScreens(in: visit) {'],
    ['Today.swift', 'the conversation asked for in the sheet of a question still closes it', 'AnswerSheet(question: q) { store.go(.chat($0)) }'],
    ['Root.swift', 'the message goes with its tab', 'if let message = screen.message { store.focusMessages[i] = message }'],
    ['Root.swift', 'a notice takes the place of a message nobody went to see', 'store.focusMessages[1] = nil'],
    ['Store.swift', 'the second one does not take the place of the first', 'toOpen.append(ToOpen(route: r, tab: tab, behind: behind))'],
    ['Store.swift', 'what a search waited for opens behind the sheet opened since', 'if let m = messageById(hit.messageId) { openResult(m, in: tab, behind: true) }'],
    ['Store.swift', 'and so does what a line of the day waited for', 'if let m = messageById(w.messageId) { openResult(m, behind: behind) }'],
    ['TodayDay.swift', 'when it was tapped on the screen, and not in the sheet of the day', 'close?()\n            Task { await store.openWork(work, behind: close == nil) }'],
    ['Chat.swift', 'a list goes to the message of its own tab', 'private var sought: String? { tab.flatMap { store.focusMessages[$0] } }'],
    ['Chat.swift', 'and only once the person is there', 'guard tabShown, let id = sought,'],
    ['Chat.swift', 'a conversation in a tab not shown is not read', '.onAppear { if tabShown { store.opened(conversationId) } }'],
  ])('%s: %s', (file, _, line) => {
    expect(read(file)).toContain(line)
  })
})
