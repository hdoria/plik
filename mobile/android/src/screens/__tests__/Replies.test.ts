import { type ReactElement, createElement as h } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { type JSON as Json, Message } from '../../core/Models'
import { AgentReply } from '../../core/Replies'
import { followsFinger } from '../../ui/Standing'
import { NoNews, ReplyAttempts } from '../Replies'
import { clearScreen, onScreen } from './onScreen'

const { phone } = vi.hoisted(() => ({ phone: { store: {} as Record<string, unknown> } }))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({ Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View' }))
vi.mock('../../app/Nav', () => ({ Route: {} }))
vi.mock('../../app/Store', () => ({ Refusal: class {}, useStore: () => phone.store, useStoreRef: () => phone.store }))
vi.mock('../../ui/Components', () => ({ AgentFace: 'AgentFace' }))
vi.mock('../../ui/Design', () => ({ Field: 'Field', Icon: 'Icon', Icons: {}, PillButton: 'PillButton', WorkingDots: 'WorkingDots' }))
vi.mock('../../ui/L10n', () => ({ t: (x: string, ...args: unknown[]) => args.reduce<string>((out, arg) => out.replace('%@', String(arg)), x) }))
vi.mock('../../ui/Scaffolds', () => ({ Sheet: 'Sheet' }))
vi.mock('../../ui/Theme', () => ({ body: () => ({}), useTheme: () => ({}) }))
vi.mock('../TalkText', () => ({ TalkText: 'TalkText' }))

const text = (node: ReactElement): string[] => onScreen(node).filter((p) => p.type === 'Text').map((p) => String(p.props.children))

beforeEach(clearScreen)

describe('a reply the server cancelled', () => {
  const said = (reason: string | null): string[] => {
    clearScreen()
    const over = AgentReply.decode({ id: 'r', agentId: 'a', conversationId: 'c', requestId: 'm', status: 'refused', reason })
    phone.store = { agent: () => ({ name: 'Ana' }), replyAttempts: () => [], replyOver: () => over }
    const node = h(ReplyAttempts, { conversationId: 'c', threadRootId: null })
    expect(onScreen(node).filter((p) => p.type === 'PillButton')).toEqual([])
    return text(node)
  }

  test('says that the routine changed, or the access, and claims neither when the reason is one it does not know', () => {
    expect(said('interrupted')).toEqual(['A resposta de Ana foi cancelada porque a rotina mudou, foi desligada ou foi apagada.'])
    expect(said('revoked')).toEqual(['A resposta de Ana foi cancelada porque o acesso ou as informações consultadas mudaram.'])
    expect(said('something-new')).toEqual(['Ana não conseguiu responder.'])
    expect(said(null)).toEqual(['Ana não conseguiu responder.'])
  })
})

describe('the line of a reply that failed', () => {
  const IGNORED = ['Toque ignorado: o cartão tinha acabado de aparecer ou de mudar de lugar. Confira e toque de novo.', false, true]
  let now: number
  let tries: AgentReply[]
  let over: AgentReply | null
  /** What was said of a tap that did nothing. */
  let told: unknown[]
  const reply = (id: string, status = 'failed'): AgentReply => AgentReply.decode({ id, agentId: id, conversationId: 'c', requestId: 'm', status })
  const lines = () => onScreen(h(ReplyAttempts, { conversationId: 'c', threadRootId: null }))
  const left = (): string[] => lines().filter((p) => p.type === 'Text').map((p) => String(p.props.children).split(' ')[0]!)
  /** Taps the ✕ at this place, from the top. */
  const dismiss = (place: number): void => {
    const all = lines().filter((p) => (p.props as { accessibilityLabel?: string }).accessibilityLabel === 'Dispensar')
    all[place]!.props.onPress!()
  }

  beforeEach(() => {
    now = 0
    tries = [reply('Ana'), reply('Beto')]
    over = null
    told = []
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    phone.store = {
      agent: (id: string) => ({ name: id }), replyAttempts: () => tries, replyOver: () => over,
      tell: (...said: unknown[]) => void told.push(said),
    }
  })
  afterEach(() => {
    followsFinger.onTouchEnd()
    vi.restoreAllMocks()
  })

  // The lines stand on the field: with the lowest gone, the one above comes down to its ✕.
  test.each([
    ['the one above came down', () => {}, 1, 'Ana'],
    ['the one below came up', () => {}, 0, 'Beto'],
    ['one that takes no other try took its place', () => { tries = [reply('Ana')]; over = reply('Caio', 'refused') }, 0, 'Caio'],
    ['it was one that takes no other try', () => { tries = [reply('Ana')]; over = reply('Caio', 'refused') }, 1, 'Ana'],
  ])('a second quick tap on ✕ does not put away the next: %s', (_, having, first, next) => {
    having()
    lines()
    now += 600
    dismiss(first)
    expect([left(), told]).toEqual([[next], []])
    now += 100
    dismiss(0)
    expect([left(), told]).toEqual([[next], [IGNORED]])
    now += 500
    dismiss(0)
    expect([left(), told]).toEqual([[], [IGNORED]])
  })

  test.each([
    ['a finger', () => followsFinger.onTouchStartCapture({ nativeEvent: { timestamp: now } })],
    ['a screen reader, which has no finger', () => followsFinger.onClickCapture()],
  ])('a tap of its own on each ✕ puts both away, with %s', (_, tap) => {
    lines()
    for (const still of [['Ana'], []]) {
      now += 600
      tap()
      now += 50
      dismiss(left().length - 1)
      followsFinger.onTouchEnd()
      expect([left(), told]).toEqual([still, []])
    }
  })

  test('one that has just failed is not put away by a tap that was meant for another', () => {
    tries = [reply('Ana')]
    lines()
    now += 600
    tries = [reply('Ana'), reply('Beto')]
    lines()
    now += 100
    dismiss(1)
    expect([left(), told]).toEqual([['Ana', 'Beto'], [IGNORED]])
  })
})

test("under a routine's request, that its run found nothing new; under any other message, nothing", () => {
  const request = (more: Record<string, Json> = {}): Message => Message.decode({ id: 'm', author: { kind: 'routine', id: 'daily' }, text: 'Any news?', ...more })
  expect(text(h(NoNews, { message: request({ noNews: true }) }))).toEqual(['Sem novidade.'])
  expect(text(h(NoNews, { message: request() }))).toEqual([])
  expect(text(h(NoNews, { message: request({ noNews: 'yes' }) }))).toEqual([])
})
