import { createElement as h, type ReactElement } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Nav, Route } from '../../app/Nav'
import { AiHere } from '../../core/AiAccounts'
import { Connections } from '../../core/Connections'
import { AiAccountScreen } from '../AiAccounts'
import { ConnectorScreen } from '../Connectors'
import { clearScreen, onScreen, type Piece } from './onScreen'

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown>, nav: null as unknown }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => named('ScrollView', 'Text', 'View'))
vi.mock('../../app/Links', () => ({}))
vi.mock('../../app/Nav', async (original) => ({ ...(await original<object>()), useNav: () => phone.nav }))
vi.mock('../../app/Store', () => ({ useStore: () => phone.store }))
vi.mock('../../ui/Design', () => ({ ...named('Icon', 'Pill'), Icons: {} }))
vi.mock('../../ui/L10n', () => ({ L10n: { locale: 'pt-BR' }, t: (x: string) => x }))
vi.mock('../../ui/Scaffolds', () => named('Confirm', 'Screen', 'Sheet', 'WholeTitle'))
vi.mock('../../ui/Theme', () => ({ alpha: () => '', body: () => ({}), display: () => ({}), useTheme: () => ({}) }))
vi.mock('../YouForms', () => named('YouAction', 'YouBarIcon', 'YouDivider', 'YouErrorLine', 'YouField', 'YouList', 'YouLoading', 'YouPicker', 'YouRow', 'YouRows', 'YouSection', 'YouSpinner', 'YouText', 'YouUnavailable'))

const settled = (): Promise<void> => new Promise((done) => setTimeout(done))
const only = (pieces: Piece[], type: string, title?: string): Piece['props'] => {
  const found = pieces.filter((p) => p.type === type && (title === undefined || p.props.title === title))
  expect(found, title ?? type).toHaveLength(1)
  return found[0]!.props
}
/** The server's answer to what was asked last: whether it was removed. */
let answer: (removed: boolean) => void
let nav: Nav
const removing = (): Promise<boolean> => new Promise((bring) => { answer = bring })
const routes = (): Route[][] => nav.stacks.map((stack) => stack.map((e) => e.route))

beforeEach(() => {
  clearScreen()
  nav = new Nav()
  phone.nav = nav
  phone.store = {
    agents: [], phase: 'live', managesConnections: true, aiReach: 'installation',
    launch: (work: () => Promise<unknown>) => void work(),
    serves: (...what: string[]) => what.join() === 'removeConnection',
    changingConnection: () => false, changingAi: () => false,
    connections: Connections.decode({ connections: [{ id: 'x', name: 'Linear', origin: 'https://linear.app', auth: 'token', state: 'ready' }] }),
    ai: AiHere.installation({ accounts: [{ id: 'x', provider: 'anthropic', name: 'Mine', state: 'ready', mine: true, answers: 'owner' }], connections: [] }),
    removeConnection: removing, removeAiAccount: removing,
  }
})

type Place = { what: string; screen: ReactElement; button: string; list: Route; route: Route; gone: () => void }
describe.each<Place>([
  {
    what: 'a connected service', screen: h(ConnectorScreen, { id: 'x' }), button: 'Remover conector', list: Route.Connectors, route: Route.Connector('x'),
    gone: () => { phone.store.connections = Connections.decode({ connections: [] }) },
  },
  {
    what: 'an AI account', screen: h(AiAccountScreen, { id: 'x' }), button: 'Remover', list: Route.AiAccounts, route: Route.AiAccount('x'),
    gone: () => { phone.store.ai = AiHere.installation({ accounts: [], connections: [] }) },
  },
])('$what', ({ screen, button, list, route, gone }) => {
  /** Opened from its list, in You, and asked to be removed: the server has not answered yet. */
  const ask = (): void => {
    nav.tab = 3
    nav.open(list)
    nav.open(route)
    only(onScreen(screen), 'YouAction', button).onClick!()
    only(onScreen(screen), 'Confirm').onConfirm!()
  }
  /** It leaves the list first, as the server's news does, and then the answer comes. */
  const removed = async (): Promise<void> => {
    gone()
    onScreen(screen)
    answer(true)
    await settled()
  }

  test('once removed goes back to the list', async () => {
    ask()
    await removed()
    expect([nav.tab, routes()]).toEqual([3, [[], [], [], [list]]])
  })

  test('removed while the person is in another tab closes there, and nothing where they are', async () => {
    ask()
    nav.tab = 1
    nav.open(Route.Chat('c'))
    await removed()
    expect([nav.tab, routes()]).toEqual([1, [[], [Route.Chat('c')], [], [list]]])
  })

  test('removed after the person went back closes nothing else', async () => {
    ask()
    nav.back()
    await removed()
    expect([nav.tab, routes()]).toEqual([3, [[], [], [], [list]]])
  })

  test('that could not be removed stays open', async () => {
    ask()
    answer(false)
    await settled()
    expect(routes()).toEqual([[], [], [], [list, route]])
  })
})
