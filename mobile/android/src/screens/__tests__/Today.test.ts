import { createElement as h, type ComponentProps, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Inbox, NearLimit, NearRoom, Question, WaitingDocument, type JSON as Json, type WaitingWiki } from '../../core/Models'
import { needsOf } from '../../core/Needs'
import { AgentReply } from '../../core/Replies'
import { followsFinger } from '../../ui/Standing'
import * as Haptics from 'expo-haptics'
import { AskBar, InboxScreen, NeedsYou, TeamLine, TodayScreen } from '../Today'
import { SameSend } from '../../core/SameSend'
import { clearScreen, onScreen, waits as whileDrawn, type Piece } from './onScreen'

const phone = vi.hoisted(() => ({ store: {} as Record<string, unknown> }))
const named = vi.hoisted(() => (...names: string[]) => Object.fromEntries(names.map((name) => [name, name])))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({
  ...named('ActivityIndicator', 'Pressable', 'RefreshControl', 'ScrollView', 'Text', 'View', 'KeyboardAvoidingView', 'TextInput'),
  Animated: { View: 'Animated.View', Value: class { setValue() {} interpolate() {} }, timing: () => ({ start() {} }) },
  AccessibilityInfo: { announceForAccessibility() {} }, AppState: {}, Easing: { bezier: () => null }, Keyboard: { dismiss() {} }, Linking: {}, StyleSheet: { create: (x: unknown) => x }, Platform: { OS: 'android' },
  useWindowDimensions: () => ({ width: 400, height: 800 }),
}))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({}) }))
vi.mock('expo-application', () => ({}))
vi.mock('expo-haptics', () => ({ performAndroidHapticsAsync: async () => {}, AndroidHaptics: {} }))
vi.mock('expo-notifications', () => ({}))
vi.mock('../../app/Nav', () => ({
  useTabShown: () => true,
  Route: { WikiChange: (id: string) => `change ${id}`, WikiChanges: 'changes' },
  useNav: () => ({ back: () => {}, open: (route: unknown) => void sent.push(route) }),
}))
vi.mock('../../app/Notifications', () => ({ Notifications: {} }))
vi.mock('../../app/Store', () => ({ Refusal: class {}, useStore: () => phone.store, useStoreRef: () => phone.store }))
vi.mock('../../app/TabBar', () => ({ Emphasized: 'Emphasized', emphasized: (x: string) => x, markdownSafe: (x: string) => x }))
vi.mock('../../ui/Components', () => named('AgentFace', 'MarkdownView'))
vi.mock('../../ui/Design', () => ({ ...named('BigButton', 'Field', 'Icon', 'IconTile', 'Pill', 'PillButton', 'QuietButton', 'SoftButton'), Icons: { AutoMirrored: { Rounded: {} } }, card: () => ({}) }))
vi.mock('../../ui/L10n', () => ({ L10n: { locale: 'en' }, t: (x: string) => x }))
vi.mock('../../ui/Markdown', () => named('MarkdownView'))
vi.mock('../../ui/Scaffolds', () => ({ ...named('Screen', 'Sheet'), useKeyboardHeight: () => 0 }))
vi.mock('../../ui/Theme', () => ({ alpha: () => '', body: () => ({}), display: () => ({}), softShadow: () => ({}), useTheme: () => ({}) }))
vi.mock('../../ui/When', () => ({ When: { ago: () => 'agora' } }))
vi.mock('../ActivityFeed', () => named('ActivityFeed', 'WorkSummary'))
vi.mock('../AiLimits', () => named('LimitsNearCard', 'PersonLimitSheet'))
vi.mock('../Artifacts', () => ({ absolute: () => '', ArtifactKinds: { icon: () => '' } }))
vi.mock('../Asked', () => named('AnswerSheet', 'AskedRow'))
vi.mock('../FileRoom', () => named('RoomNearCard'))
vi.mock('../Chat', () => ({ useHapticFeedback: () => ({ performHapticFeedback: () => {} }) }))
vi.mock('../ReadyTeam', () => named('ReadyTeamNotice'))
vi.mock('../StartFirstSteps', () => named('FirstSteps'))
vi.mock('../TalkDictation', () => ({ rememberDictation: () => ({}) }))
vi.mock('../TeamKit', () => ({ ...named('FormColumn', 'FormError', 'FormField', 'FormSection', 'FormSheet'), rememberHaptics: () => ({ success: () => {} }) }))

/** `more`: beside what it proposed. */
const proposal = (id: string, more: Record<string, Json> = {}): AgentReply =>
  AgentReply.list([{ id: `r-${id}`, agentId: 'a', conversationId: 'c', status: 'done', ...more, proposal: { id, tool: 'remember', status: 'pending', createdAt: 1, expiresAt: 9, text: `words of ${id}` } }])[0]!
const paper = (id: string): WaitingDocument => WaitingDocument.decode({ doc: { id, name: `${id}.md`, version: 1 }, folderPath: [] })
const question = (id: string, more: Record<string, Json> = {}): Question => Question.decode({ id, conversationId: 'c', agentId: 'a', text: 'Which?\n- Red\n- Blue', ...more })
const PAIR = { question: 'Which?', kind: 'single', options: [{ label: 'Red' }, { label: 'Blue' }] }
/** All answered and not sent yet: it opens on the review. */
const ANSWERED = { decisions: [PAIR, PAIR], answers: [{ chosen: [0] }, { chosen: [1] }] }
const CHOICE = { decisions: [{ question: 'Which?', kind: 'single', options: [{ label: 'Red' }, { label: 'Blue' }] }] }

let waits: { asked: Question[]; proposals: AgentReply[]; documents: WaitingDocument[]; wiki: WaitingWiki | null; limits: NearLimit[]; room: NearRoom | null }
let now: number
/** Every decision that left the phone, in order. */
let sent: unknown[]
let working: Promise<unknown>[]
/** What the bar said of a tap that did nothing. */
let told: unknown[]
beforeEach(() => {
  clearScreen()
  waits = { asked: [], proposals: [], documents: [], wiki: null, limits: [], room: null }
  sent = []
  working = []
  told = []
  now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  phone.store = {
    agent: () => null, conversation: () => null, isDeciding: () => false, serverZone: 'UTC', wordsOver: () => null, wordsTyped: () => null,
    proposals: () => waits.proposals, sawProposal: () => {},
    tell: (...said: unknown[]) => void told.push(said),
    get asked() { return waits.asked },
    get waitingDocuments() { return waits.documents },
    get inbox() { return { wiki: waits.wiki } },
    get nearLimits() { return waits.limits },
    get nearRoom() { return waits.room },
    launch: (work: () => Promise<unknown>) => void working.push(work()),
    decideProposal: async (r: AgentReply) => {
      sent.push(r.proposal!.id)
      waits.proposals = waits.proposals.filter((w) => w !== r)
      return null
    },
    decideDocument: async (d: WaitingDocument) => {
      sent.push(d.id)
      waits.documents = waits.documents.filter((w) => w !== d)
    },
    answer: async (q: Question, text: string) => { sent.push([q.id, text]); return true },
    answerDecision: async (id: string, _: number, answer: { chosen: number[] | null }) => { sent.push([id, answer.chosen]); return true },
    submitDecisions: async (id: string) => { sent.push([id, 'sent']); return true },
    dismissQuestion: async (q: Question) => void sent.push([q.id, 'dismissed']),
  }
})
afterEach(() => vi.restoreAllMocks())

/** What the field of Today asks goes with an id, which a doubt keeps: the Store has its tests (SendFiles.test.ts). */
describe('the field of Today', () => {
  const opened = vi.fn()
  const field = () => {
    const all = onScreen(h(AskBar, { dictation: {} as ComponentProps<typeof AskBar>['dictation'], openConversation: opened }))
    return all.find((p) => p.type === 'Field')!.props as { value: string; onValueChange: (text: string) => void; onDone: () => void }
  }
  let sends: SameSend
  let end: (went: boolean) => void
  beforeEach(() => {
    opened.mockReset()
    sends = new SameSend()
    Object.assign(phone.store, {
      conversations: [], team: [{ id: 'lia', name: 'Lia', handle: 'lia' }], todaySends: sends, dm: async () => 'd',
      send: (text: string, to: string, same: SameSend) => {
        sent.push([text, to, same === sends])
        return new Promise<boolean>((done) => { end = done })
      },
    })
  })

  test('sends one message for two quick taps, and another once the first ended', async () => {
    field().onValueChange('Plan it')
    const { onDone } = field()
    onDone()
    onDone()
    await vi.waitFor(() => expect(sent).toEqual([['Plan it', 'd', true]]))
    end(false)
    await Promise.all(working)
    expect(field().value).toBe('Plan it')
    field().onDone()
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    end(true)
    await Promise.all(working)
    expect([field().value, opened.mock.calls]).toEqual(['', [['d']]])
  })

  test('keeps the id of what was written until the field is empty', () => {
    field().onValueChange('Plan it')
    field()
    const id = sends.id('d', 'Plan it')
    field().onValueChange('Plan it now')
    field().onValueChange('Plan it')
    field()
    expect(sends.id('d', 'Plan it')).toBe(id)
    field().onValueChange('')
    field()
    expect(sends.id('d', 'Plan it')).not.toBe(id)
  })
})

const today = (): ReactElement => h(NeedsYou, { all: needsOf(waits), openConversation: () => {}, answer: () => {}, limit: () => {} })
const inbox = (): ReactElement => h(InboxScreen)

const IGNORED = ['Toque ignorado: o cartão tinha acabado de aparecer ou de mudar de lugar. Confira e toque de novo.', false, true]

/** The buttons with this title, in reading order: ours, or whatever is pressed with those words in it. */
const taps = (all: Piece[], title: string): (() => void)[] =>
  all.flatMap((p) => {
    if (p.props.title === title && p.props.onClick) return [p.props.onClick]
    const says = all.some((x) => x.type === 'Text' && x.props.children === title && x.within.at(-1) === p || (x.type === 'Text' && x.props.children === title && x.within.findLast((w) => w.props.onPress) === p))
    return p.props.onPress && says ? [p.props.onPress] : []
  })
const tap = async (place: () => ReactElement, title: string): Promise<void> => {
  taps(onScreen(place()), title)[0]!()
  await Promise.all(working)
  onScreen(place())
}

describe('a question answered as this phone was signed out', () => {
  let felt: unknown[]
  beforeEach(() => {
    felt = []
    vi.spyOn(Haptics, 'performAndroidHapticsAsync').mockImplementation(async (kind) => void felt.push(kind))
  })
  const ready = (q: Question): void => {
    waits.asked = [q]
    onScreen(today())
    now += 600
  }

  test('with an option: the request that sends it doesn’t go', async () => {
    let end = (_: boolean): void => {}
    phone.store.answerDecision = (id: string) => {
      sent.push([id, 'kept'])
      return new Promise<boolean>((done) => { end = done })
    }
    ready(question('q', CHOICE))
    taps(onScreen(today()), 'Red')[0]!()
    await vi.waitFor(() => expect(sent).toEqual([['q', 'kept']]))
    end(false)
    await Promise.all(working)
    expect(sent).toEqual([['q', 'kept']])
  })

  test('that didn’t go goes again with another tap', async () => {
    phone.store.submitDecisions = async (id: string) => {
      sent.push([id, 'sent'])
      throw new Error('failed')
    }
    ready(question('q', ANSWERED))
    for (let i = 0; i < 2; i += 1) {
      taps(onScreen(today()), 'Enviar')[0]!()
      await Promise.allSettled(working)
    }
    expect(sent).toEqual([['q', 'sent'], ['q', 'sent']])
  })

  test.each([[true, 1], [false, 0]])('is felt as done only by who is still here: %s', async (here, times) => {
    phone.store.answer = async () => here
    ready(question('q'))
    await tap(today, 'Red')
    expect(felt).toHaveLength(times)
  })
})

describe.each([['Today', today], ['the inbox', inbox]] as const)('in %s, a second quick tap', (_, place) => {
  test.each([
    ['another proposal', () => { waits.proposals.push(proposal('second')) }],
    ['a document', () => { waits.documents.push(paper('second')) }],
  ])('decides nothing of %s that took the place of the first', async (_what, add) => {
    waits.proposals = [proposal('first')]
    add()
    onScreen(place())
    now += 600
    await tap(place, 'Aprovar')
    expect(sent).toEqual(['first'])
    expect(told).toEqual([])
    now += 100
    await tap(place, 'Aprovar')
    expect([sent, told]).toEqual([['first'], [IGNORED]])
    now += 500
    await tap(place, 'Aprovar')
    expect([sent, told]).toEqual([['first', 'second'], [IGNORED]])
  })

  test('decides nothing of the document after another', async () => {
    waits.documents = [paper('first'), paper('second')]
    onScreen(place())
    now += 600
    await tap(place, 'Aprovar')
    now += 100
    await tap(place, 'Aprovar')
    expect(sent).toEqual(['first'])
  })
})

test.each([
  ['a document', () => { waits.documents = [paper('below')] }],
  ['another proposal', () => { waits.proposals.push(proposal('below')) }],
])('in the inbox, a tap decides nothing of %s that went down as the proposal over it can only be refused', async (_what, add) => {
  waits.proposals = [proposal('over')]
  add()
  onScreen(inbox())
  now += 600
  onScreen(inbox())
  waits.proposals[0] = proposal('over', { approvalUnavailable: true })
  onScreen(inbox())
  now += 599
  await tap(inbox, 'Aprovar')
  expect([sent, told]).toEqual([[], [IGNORED]])
  now += 1
  await tap(inbox, 'Aprovar')
  expect(sent).toEqual(['below'])
})

describe.each([['Today', today], ['the inbox', inbox]] as const)('in %s, the changes proposed to the wiki', (_, place) => {
  const TITLE = 'Mudanças na wiki esperando você · %lld'
  const wiki = (...ids: string[]): WaitingWiki | null => Inbox.decode({ wiki: { total: ids.length + 15, newest: ids.map((id) => ({ id, pages: [id] })) } }).wiki
  const words = (): unknown[] => onScreen(place()).filter((p) => p.type === 'Text').map((p) => p.props.children)

  test('come in one card after all that waits, and open from there', () => {
    waits.proposals = [proposal('first')]
    waits.documents = [paper('last')]
    waits.wiki = wiki('w1', 'w2')
    const all = words()
    expect(all.filter((x) => x === TITLE)).toHaveLength(1)
    expect(all.indexOf(TITLE)).toBeGreaterThan(all.lastIndexOf('Aprovar'))
    for (const title of ['w1', 'Ver mais %lld na wiki']) taps(onScreen(place()), title)[0]!()
    expect(sent).toEqual(['change w1', 'changes'])
  })

  test('leave when somebody decides them', () => {
    waits.wiki = wiki('w1', 'w2')
    expect(words()).toEqual(expect.arrayContaining(['w1', 'w2']))
    waits.wiki = wiki('w2')
    expect([words().includes('w1'), words().includes('w2')]).toEqual([false, true])
    waits.wiki = null
    expect(words()).not.toContain(TITLE)
  })
})

describe.each([['Today', today], ['the inbox', inbox]] as const)('in %s, the limits on AI use that are near', (_, place) => {
  const near = (...ids: string[]): NearLimit[] => Inbox.decode({ limits: ids.map((id) => ({ of: 'agent', id, name: id, limit: 9, used: 8 })) }).limits
  const cards = (): Piece[] => onScreen(place()).filter((p) => p.type === 'LimitsNearCard')

  test('come in one card after all that waits, which a tap knows when that moves', () => {
    waits.proposals = [proposal('first')]
    waits.limits = near('a', 'b')
    const all = onScreen(place())
    const [card] = cards()
    expect(all.findIndex((p) => p.type === 'LimitsNearCard')).toBeGreaterThan(all.findLastIndex((p) => p.props.title === 'Aprovar' || p.props.children === 'Aprovar'))
    const { among, limits } = card!.props as { among?: string; limits?: NearLimit[] }
    expect(limits!.map((l) => l.id)).toEqual(['a', 'b'])
    waits.proposals = [proposal('first'), proposal('second')]
    expect((cards()[0]!.props as { among?: string }).among).not.toBe(among)
  })

  test('leave with the last of them', () => {
    waits.limits = near('a')
    expect(cards()).toHaveLength(1)
    waits.limits = []
    expect(cards()).toEqual([])
  })
})

describe.each([['Today', today], ['the inbox', inbox]] as const)('in %s, the room for files that is nearly full', (_, place) => {
  const near = (since: number): NearRoom => Inbox.decode({ fileRoom: { limit: 10, used: 8, since } }).fileRoom!
  const cards = () => onScreen(place()).filter((p) => p.type === 'RoomNearCard').map((p) => p.props as unknown as { near: NearRoom; among: string })

  test('is one card after the limits, which a tap knows when anything over it moves', () => {
    waits.proposals = [proposal('first')]
    waits.limits = Inbox.decode({ limits: [{ of: 'agent', id: 'a', name: 'a', limit: 9, used: 8 }] }).limits
    waits.room = near(5)
    const all = onScreen(place())
    expect(all.findIndex((p) => p.type === 'RoomNearCard')).toBeGreaterThan(all.findIndex((p) => p.type === 'LimitsNearCard'))
    const [{ near: shown, among }] = cards() as [{ near: NearRoom; among: string }]
    expect(shown.since).toBe(5)
    waits.limits = []
    const without = cards()[0]!.among
    waits.proposals = [proposal('first'), proposal('second')]
    expect(new Set([among, without, cards()[0]!.among]).size).toBe(3)
  })

  test('leaves when it isn’t any more', () => {
    waits.room = near(5)
    expect(cards()).toHaveLength(1)
    waits.room = null
    expect(cards()).toEqual([])
  })
})

describe.each([['Today', () => h(TodayScreen, { openConversation: () => {} })], ['the inbox', inbox]] as const)('in %s, the limit of a person that is near', (_, screen) => {
  const near = (...ids: string[]): NearLimit[] => Inbox.decode({ limits: ids.map((id) => ({ of: 'person', id, name: id, limit: 9, used: 8 })) }).limits
  const open = (id: string): void => (onScreen(screen()).find((p) => p.type === 'LimitsNearCard')!.props as { openPerson?: (id: string) => void }).openPerson!(id)
  const over = (): { id: string; onDismiss: () => void }[] => onScreen(screen()).filter((p) => p.type === 'PersonLimitSheet').map((p) => p.props as unknown as { id: string; onDismiss: () => void })
  beforeEach(() => {
    Object.assign(phone.store, { conversations: [], inboxKnown: true, isAdmin: true, me: null, phase: 'live', team: [], todaySends: new SameSend(), isWorking: () => false })
    Object.defineProperty(phone.store, 'needs', { get: () => needsOf(waits) })
    waits.limits = near('leo', 'rui')
  })

  test('opens theirs over the screen, which closes it', () => {
    expect(over()).toEqual([])
    open('rui')
    expect(over().map((p) => p.id)).toEqual(['rui'])
    over()[0]!.onDismiss()
    expect(over()).toEqual([])
  })

  test('leaves the card when it is raised, and theirs stays open', () => {
    open('leo')
    waits.limits = []
    expect(onScreen(screen()).some((p) => p.type === 'LimitsNearCard')).toBe(false)
    expect(over().map((p) => p.id)).toEqual(['leo'])
  })
})

test('in Today, no card keeps the height of the changes proposed to the wiki once fewer of them are listed', () => {
  const wiki = (...ids: string[]): WaitingWiki | null => Inbox.decode({ wiki: { total: ids.length, newest: ids.map((id) => ({ id, pages: [id] })) } }).wiki
  const cards = (): { style: { minHeight?: number }; lays: NonNullable<Piece['props']['onLayout']> }[] =>
    onScreen(today()).flatMap(({ props }) => {
      const style = (props.style ?? {}) as { minHeight?: number }
      return 'minHeight' in style && props.onLayout !== undefined ? [{ style, lays: props.onLayout }] : []
    })
  const heights = (): unknown[] => cards().map(({ style }) => style.minHeight)
  waits.proposals = [proposal('first')]
  waits.wiki = wiki('w1', 'w2')
  expect(heights()).toEqual([0, 0])
  cards()[1]!.lays({ nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 420 } } })
  expect(heights()).toEqual([420, 420])
  waits.wiki = wiki('w2')
  expect(heights()).toEqual([0, 0])
})

// The line is one button, and a screen reader says its sentence in place of what is in it: a face it doesn't name says who it is.
describe('the team in Today', () => {
  test('has the card of the one that came with the installation', () => {
    Object.assign(phone.store, { conversations: [], inboxKnown: true, isAdmin: true, me: null, phase: 'live', team: [], todaySends: new SameSend(), isWorking: () => false })
    Object.defineProperty(phone.store, 'needs', { configurable: true, get: () => needsOf(waits) })
    expect(onScreen(h(TodayScreen, { openConversation: () => {} })).filter((p) => p.type === 'ReadyTeamNotice')).toHaveLength(1)
  })

  test.each([
    ['nobody works', [], ['Caio', 'Lia', 'Téo']],
    ['one works, and is named', ['Lia'], ['Caio', 'Téo']],
    ['three work, and only two are named', ['Caio', 'Lia', 'Téo'], ['Téo']],
  ])('says who the sentence leaves out when %s', (_what, busy, left) => {
    const isWorking = (id: string) => busy.includes(id)
    Object.assign(phone.store, { isWorking, team: ['Caio', 'Lia', 'Téo'].map((name) => ({ id: name, name })), working: [] })
    const faces = onScreen(h(TeamLine, { openConversation: () => {} })).filter((p) => p.type === 'AgentFace')
    const said = faces.map(({ props }) => props as { agent: { name: string }; alone: boolean })
    expect(said.filter((face) => face.alone).map((face) => face.agent.name)).toEqual(left)
  })
})

describe.each([['Today', today], ['the inbox', inbox]] as const)('in %s, a card that has just been drawn', (_, place) => {
  /** The screen, with something in it after the cards that takes long to draw, once. */
  const slowly = (): (() => ReactElement) => {
    let slow = 300
    const Rest = (): null => {
      now += slow
      slow = 0
      return null
    }
    return () => h('Phone', null, place(), h(Rest))
  }

  test('is there from when it was drawn, and not from when that began', async () => {
    waits.proposals = [proposal('first')]
    const screen = slowly()
    onScreen(screen())
    now += 599
    await tap(screen, 'Aprovar')
    expect([sent, told]).toEqual([[], [IGNORED]])
    now += 1
    await tap(screen, 'Aprovar')
    expect([sent, told]).toEqual([['first'], [IGNORED]])
  })
})

test('a tap that was waiting as the card above was decided is heard first, and decides nothing of the one that came up', async () => {
  waits.proposals = [proposal('first'), proposal('second')]
  onScreen(inbox())
  now += 5000
  const approves = taps(onScreen(inbox()), 'Aprovar')[1]!
  waits.proposals = waits.proposals.slice(1)
  whileDrawn(approves)
  onScreen(inbox())
  await Promise.all(working)
  expect([sent, told]).toEqual([[], [IGNORED]])
})

// Today goes back to its first card when the one on screen is decided, and the questions come first.
describe('in Today, a question that took the place of a proposal', () => {
  test.each([
    ['with its choices in the text', {}, 'Red', [['q', 'Red']]],
    ['with one decision', CHOICE, 'Red', [['q', [0]], ['q', 'sent']]],
    ['dismissed', {}, 'Dispensar', [['q', 'dismissed']]],
    ['skipped', CHOICE, 'Pular', [['q', null], ['q', 'sent']]],
    ['answered before and only to send', ANSWERED, 'Enviar', [['q', 'sent']]],
  ] as const)('%s, takes no answer from a second quick tap', async (_what, more, title, answered) => {
    waits.proposals = [proposal('first')]
    waits.asked = [question('q', more as Record<string, Json>)]
    onScreen(today())
    now += 600
    await tap(today, 'Aprovar')
    now += 100
    await tap(today, title)
    expect([sent, told]).toEqual([['first'], [IGNORED]])
    now += 500
    await tap(today, title)
    expect([sent, told]).toEqual([['first', ...answered], [IGNORED]])
  })
})

describe('a tap the app gets to late', () => {
  afterEach(() => followsFinger.onTouchEnd())
  const touch = () => followsFinger.onTouchStartCapture({ nativeEvent: { timestamp: now } })

  test('decides nothing when the finger went down before the card had been there long enough', async () => {
    waits.proposals = [proposal('first')]
    onScreen(today())
    now += 100
    touch()
    now += 900
    await tap(today, 'Aprovar')
    expect([sent, told]).toEqual([[], [IGNORED]])
  })

  test('decides when the finger went down in time', async () => {
    waits.proposals = [proposal('first')]
    onScreen(today())
    now += 600
    touch()
    now += 900
    await tap(today, 'Aprovar')
    expect([sent, told]).toEqual([['first'], []])
  })

  test.each([
    ['went up', () => followsFinger.onTouchEnd()],
    ['was taken by the list to scroll', () => followsFinger.onTouchCancel()],
    ['was on something that left the screen, so nobody heard it go up', () => followsFinger.onClickCapture()],
  ])('counts from now when a screen reader or a keyboard gives it, after the last finger %s', async (_what, before) => {
    waits.proposals = [proposal('first')]
    onScreen(today())
    now += 100
    touch()
    now += 900
    before()
    await tap(today, 'Aprovar')
    expect([sent, told]).toEqual([['first'], []])
  })

  // As React Native tells it on Android: what the first finger is on gets every finger of the gesture, and is pressed as the
  // last one goes up. `left`: the ones still down.
  describe('with two fingers on the screen', () => {
    const [button, other] = [{ identifier: 0 }, { identifier: 1 }]
    const down = (...touches: object[]) => followsFinger.onTouchStartCapture({ nativeEvent: { timestamp: now, touches } })
    const up = (...left: object[]) => followsFinger.onTouchEnd({ nativeEvent: { touches: left } })
    const orders: [string, () => void][] = [
      ['the second one gone first', () => { down(button); now += 50; down(button, other); now += 50; up(button) }],
      ['the first one gone first', () => { down(button); now += 50; down(button, other); now += 50; up(other) }],
      ['the second one put down much later', () => { down(button); now += 700; down(button, other); up(button) }],
      ['the second one put down twice', () => { down(button); down(button, other); up(button); now += 700; down(button, other); up(button) }],
    ]

    test.each(orders)('decides nothing when the first went down too early: %s', async (_how, fingers) => {
      waits.proposals = [proposal('first')]
      onScreen(today())
      now += 100
      fingers()
      now += 900
      await tap(today, 'Aprovar')
      expect([sent, told]).toEqual([[], [IGNORED]])
      up()
    })

    test.each(orders)('decides when the first went down in time: %s', async (_how, fingers) => {
      waits.proposals = [proposal('first')]
      onScreen(today())
      now += 600
      fingers()
      now += 900
      await tap(today, 'Aprovar')
      expect([sent, told]).toEqual([['first'], []])
      up()
    })

    test('the next tap is its own, with one finger, two or none', async () => {
      waits.proposals = [proposal('first')]
      onScreen(today())
      now += 100
      // Nobody hears these go up: what was under them left the screen.
      down(button)
      down(button, other)
      now += 900
      down(button)
      await tap(today, 'Aprovar')
      expect([sent, told]).toEqual([['first'], []])
    })
  })
})
