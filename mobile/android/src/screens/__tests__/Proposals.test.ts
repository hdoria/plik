import { createElement as h, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { JSON as Json } from '../../core/Models'
import { cardOf, type OwnTexts } from '../../core/Proposals'
import { AgentReply } from '../../core/Replies'
import { ApprovalsScreen } from '../Approvals'
import { ChatProposal, Proposal } from '../Proposals'
import { clearScreen, onScreen, type Piece } from './onScreen'

const { announced, phone, Refusal } = vi.hoisted(() => ({
  announced: [] as string[],
  phone: { store: {} as Record<string, unknown> },
  Refusal: class {
    constructor(readonly why: string) {}
  },
}))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: (words: string) => void announced.push(words) },
  Platform: { OS: 'android' }, ScrollView: 'ScrollView', Text: 'Text', View: 'View', useWindowDimensions: () => ({ height: 800 }),
}))
const shown = vi.hoisted(() => ({ now: true }))
vi.mock('../../app/Nav', () => ({ useNav: () => ({ back: () => {} }), useTabShown: () => shown.now }))
vi.mock('../../app/Store', () => ({ Refusal, useStore: () => phone.store, useStoreRef: () => phone.store }))
vi.mock('../../ui/Components', () => ({ AgentFace: 'AgentFace' }))
vi.mock('../../ui/Design', () => ({ QuietButton: 'QuietButton', SoftButton: 'SoftButton', card: () => ({}) }))
vi.mock('../../ui/L10n', () => ({ L10n: { locale: 'en' }, t: (x: string) => x }))
vi.mock('../../ui/Scaffolds', () => ({ Screen: 'Screen', Sheet: 'Sheet' }))
vi.mock('../../ui/Theme', () => ({ body: () => ({}), useTheme: () => ({}) }))
vi.mock('../TeamKit', () => ({
  FormColumn: 'FormColumn', FormError: 'FormError', FormField: 'FormField', FormSection: 'FormSection', FormSheet: 'FormSheet',
  rememberHaptics: () => ({ success: () => {} }),
}))

const TOOLS: Record<string, [text: string, fields: Record<string, Json>]> = {
  create_channel: ['channelTopic', { channelName: 'launch' }],
  create_task: ['notes', { title: 'Call the printer' }],
  create_routine: ['prompt', { name: 'Morning news', schedule: { days: [1], time: '09:00' } }],
  create_wiki_page: ['body', { title: 'Holidays' }],
  edit_wiki_page: ['after', { title: 'Holidays', before: 'Closed on Monday' }],
  create_document: ['content', { name: 'plan.md', folder: 'Plans' }],
  remember: ['text', {}],
  service_propose: ['arguments', { service: 'Mail', call: 'send_message' }],
}
const asking = (tool: string, words: string, more: Record<string, Json> = {}, id = 'p', requestId = 'm'): AgentReply => {
  const [key, fields] = TOOLS[tool]!
  return AgentReply.list([{
    id: `r-${id}`, agentId: 'a', conversationId: 'c', requestId, status: 'done', createdAt: 1,
    proposal: { id, tool, status: 'pending', createdAt: 1, expiresAt: 9, ...fields, [key]: words, ...more },
  }])[0]!
}
const SHORT = 'It fits'
const LONG = 'It does not fit. '.repeat(40)
const task = (id = 'p') => asking('create_task', SHORT, { editable: { tool: 'create_task', args: { title: 'Call the printer', notes: SHORT } } }, id)

let waiting: AgentReply[]
let used: Map<string, OwnTexts>
let typed: Map<string, OwnTexts>
let now: number
let working: Promise<void>[]
const decided = vi.fn<(r: AgentReply, approve: boolean, texts: OwnTexts | null) => Promise<unknown>>()
beforeEach(() => {
  clearScreen()
  announced.length = 0
  shown.now = true
  waiting = []
  used = new Map()
  typed = new Map()
  working = []
  now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  decided.mockReset().mockResolvedValue(null)
  const keep = (all: Map<string, OwnTexts>) => (id: string, texts: OwnTexts | null) => void (texts === null ? all.delete(id) : all.set(id, texts))
  phone.store = {
    agent: () => null, isDeciding: () => false, serverZone: 'UTC',
    proposals: () => waiting, endedProposal: () => null, endedProposals: () => [], showsEnds: () => () => {}, sawProposal: () => {},
    wordsOver: (id: string) => used.get(id) ?? null, writeOver: keep(used),
    wordsTyped: (id: string) => typed.get(id) ?? null, typeOver: keep(typed),
    decideProposal: decided,
    tell: (words: string, well: boolean) => void (phone.store[well ? 'notice' : 'problem'] = words),
    launch: (work: () => Promise<void>) => void working.push(work()),
  }
})
afterEach(() => vi.restoreAllMocks())

type Place = () => ReactElement
const list: Place = () => h('List', null, waiting.map((r) => h(Proposal, { key: r.id, reply: r, among: waiting.map((w) => w.id).join() })))
const chat: Place = () => h(ChatProposal, { conversationId: 'c', threadRootId: null })
const places: [where: string, place: Place][] = [['a list', list], ['the conversation', chat]]

const texts = (all: Piece[]) => all.filter((p) => p.type === 'Text').map((p) => p.props.children)
const buttons = (all: Piece[], title: string) => all.filter((p) => p.props.title === title && p.props.onClick !== undefined)
/** Draws it, waits for it to settle, and taps. */
const tap = async (place: Place, title: string, wait = 600): Promise<void> => {
  onScreen(place())
  now += wait
  buttons(onScreen(place()), title).at(-1)!.props.onClick!()
  await Promise.all(working)
}
/** Draws it for the first time, and what asks where it is hears it, as on a phone. */
const laid = (place: Place): void => {
  for (const p of onScreen(place())) p.props.onLayout?.({ nativeEvent: { layout: { x: 12, y: 300, width: 336, height: 200 } } })
}
const height = (p: Piece): boolean => /"(maxH|h)eight"/.test(JSON.stringify(p.props.style ?? null))
/** Where the words are on screen, and the button that approves them. */
const screen = (place: Place, words: string) => {
  const all = onScreen(place())
  return { all, said: all.findIndex((p) => p.type === 'Text' && p.props.children === words), yes: all.findIndex((p) => p.props.title === 'Aprovar') }
}

describe('the approvals screen of one request, from the step of a routine\'s run', () => {
  const opens = (requestId?: string): Place => () => h(ApprovalsScreen, requestId === undefined ? {} : { only: { conversationId: 'c', requestId } })
  const shows = (requestId?: string): string[] => ['Water', 'Prune'].filter((words) => texts(onScreen(opens(requestId)())).includes(words))
  const OVER = 'Este pedido não espera mais a sua decisão.'
  const read = vi.fn<(conversationId: string) => Promise<void>>()
  let came: string[]
  beforeEach(() => {
    came = ['c']
    Object.assign(phone.store, { isLive: true, knowsProposals: (id: string) => came.includes(id), refreshReplies: read.mockReset().mockResolvedValue() })
    waiting = [asking('remember', 'Water', {}, 'water', 'monday'), asking('remember', 'Prune', {}, 'prune', 'tuesday')]
  })

  test('with two that wait, has that one alone, and a yes there is to it', async () => {
    expect([shows('monday'), shows('tuesday'), shows()]).toEqual([['Water'], ['Prune'], ['Water', 'Prune']])
    clearScreen()
    await tap(opens('tuesday'), 'Aprovar')
    expect(decided).toHaveBeenCalledTimes(1)
    expect(decided).toHaveBeenCalledWith(waiting[1], true, null)
  })

  test('once it is over says so, never with another one in its place', () => {
    waiting = waiting.slice(1)
    expect(texts(onScreen(opens('monday')()))).toEqual([OVER])
  })

  test('says nothing of one that may still wait, until the line is back and its conversation was read again', () => {
    const [monday] = waiting
    const seen = () => texts(onScreen(opens('monday')()))
    expect(seen()).toContain('Water')
    expect(read.mock.calls).toEqual([['c']])
    waiting = []
    came = []
    phone.store.isLive = false
    expect(seen()).toEqual([])
    expect(read).toHaveBeenCalledTimes(1)
    phone.store.isLive = true
    expect(seen()).toEqual([])
    expect(read.mock.calls).toEqual([['c'], ['c']])
    came = ['c']
    expect(seen()).toEqual([OVER])
    waiting = [monday!]
    expect(seen()).toContain('Water')
    expect(read).toHaveBeenCalledTimes(2)
  })

  test('the list of them all reads none by itself, and says nothing when empty', () => {
    waiting = []
    expect(texts(onScreen(opens()()))).toEqual([])
    expect(read).not.toHaveBeenCalled()
  })
})

describe.each(Object.keys(TOOLS))('%s', (tool) => {
  test.each(places)('in %s, is approved below all of its words', (_, place) => {
    waiting = [asking(tool, SHORT)]
    const { all, said, yes } = screen(place, SHORT)
    expect(said).toBeGreaterThan(-1)
    expect(yes).toBeGreaterThan(said)
    const text = all[said]!
    expect(text.props.numberOfLines).toBeUndefined()
    // What limits the height of the words scrolls, and has the button in it: reaching it goes past them all.
    for (const box of text.within.filter(height)) {
      expect(box.type).toBe('ScrollView')
      expect(all[yes]!.within).toContain(box)
    }
  })

  test.each(places)('in %s, too long to show, says so and offers no yes', (_, place) => {
    waiting = [asking(tool, LONG)]
    const { all, said, yes } = screen(place, LONG)
    expect(all[said]!.props.numberOfLines).toBeGreaterThan(0)
    expect(yes).toBe(-1)
    expect(buttons(all, 'Ver e aprovar')).toHaveLength(1)
  })

  test('opened whole, is approved below all of its words, and not once they are others', async () => {
    waiting = [asking(tool, LONG)]
    await tap(list, 'Ver e aprovar')
    const all = onScreen(list())
    const said = all.findLastIndex((p) => p.type === 'Text' && p.props.children === LONG)
    expect(all[said]!.within.some((p) => p.type === 'Sheet')).toBe(true)
    expect(all[said]!.props.numberOfLines).toBeUndefined()
    expect(all.findIndex((p) => p.props.title === 'Aprovar')).toBeGreaterThan(said)

    const other = LONG + 'And more.'
    waiting = [asking(tool, other)]
    expect(screen(list, other).yes).toBe(-1)
    expect(onScreen(list()).some((p) => p.type === 'Sheet')).toBe(false)
    waiting = [asking(tool, LONG)]
    expect(screen(list, LONG).yes).toBe(-1)
  })

  test('says before the decision what it would mean', () => {
    waiting = [asking(tool, SHORT)]
    const notes = cardOf(waiting[0]!.proposal!)!.notes
    const said = texts(onScreen(list()))
    // Its heading, whose it is, and each field with its name come first; then one text for each note.
    expect(notes.length).toBeGreaterThan(0)
    expect(said.slice(-notes.length).every((x) => typeof x === 'string' && x.endsWith('.'))).toBe(true)
    expect(new Set(said.slice(-notes.length)).size).toBe(notes.length)
  })

  test('each button says which one it is for', () => {
    waiting = [asking(tool, SHORT)]
    const all = onScreen(list())
    const first = cardOf(waiting[0]!.proposal!)!.fields[0] as { text: string }
    for (const title of ['Aprovar', 'Recusar']) {
      const label = buttons(all, title)[0]!.props.label!
      expect(label.startsWith(`${title}. `)).toBe(true)
      expect(label.endsWith(`: ${first.text}`)).toBe(true)
    }
  })
})

test('what a page says now and what it would say are each under its own name', () => {
  waiting = [asking('edit_wiki_page', 'Closed on Friday')]
  const said = texts(onScreen(list()))
  expect(said[said.indexOf('Antes') + 1]).toBe('Closed on Monday')
  expect(said[said.indexOf('Depois') + 1]).toBe('Closed on Friday')
})

describe('a second quick tap', () => {
  test.each(places)('in %s, decides nothing of the one that took the place of the first', async (_, place) => {
    const [first, second] = [task('p1'), task('p2')]
    waiting = [first, second]
    decided.mockImplementation(async (r) => {
      waiting = waiting.filter((w) => w !== r)
      return null
    })
    laid(place)
    now += 600
    buttons(onScreen(place()), 'Aprovar')[0]!.props.onClick!()
    await Promise.all(working)
    expect(decided).toHaveBeenCalledTimes(1)

    for (const title of ['Aprovar', 'Recusar']) {
      buttons(onScreen(place()), title)[0]!.props.onClick!()
      now += 250
    }
    expect(decided).toHaveBeenCalledTimes(1)
    now += 100
    buttons(onScreen(place()), 'Recusar')[0]!.props.onClick!()
    expect(decided).toHaveBeenLastCalledWith(second, false, null)
  })
})

describe('the words of whoever asked', () => {
  test('are what the card shows and sends, and not the agent’s', async () => {
    waiting = [task()]
    used.set('p', { title: 'Call them' })
    expect(texts(onScreen(list()))).toContain('Call them')
    expect(texts(onScreen(list()))).not.toContain('Call the printer')
    await tap(list, 'Aprovar')
    expect(decided).toHaveBeenCalledWith(waiting[0], true, { title: 'Call them' })
  })

  test('still being typed when the card goes are there when it comes back', async () => {
    waiting = [task()]
    await tap(list, 'Editar o texto')
    onScreen(list()).find((p) => p.type === 'FormField')!.props.onValueChange!('Call th')
    const all = waiting
    waiting = []
    onScreen(list())
    waiting = all
    await tap(list, 'Editar o texto')
    expect(onScreen(list()).find((p) => p.type === 'FormField')!.props.value).toBe('Call th')
  })

  test('are used or thrown away only by them', async () => {
    waiting = [task()]
    const field = () => onScreen(list()).find((p) => p.type === 'FormField')!.props
    const sheet = () => onScreen(list()).find((p) => p.type === 'FormSheet')?.props
    await tap(list, 'Editar o texto')
    field().onValueChange!('Not this')
    sheet()!.onDismiss!()
    expect(sheet()).toBeUndefined()
    await tap(list, 'Editar o texto')
    expect(field().value).toBe('Call the printer')
    field().onValueChange!('Call them')
    sheet()!.onConfirm!()
    expect([used.get('p'), typed.get('p'), sheet()]).toEqual([{ title: 'Call them' }, undefined, undefined])
  })
})

test('what the server refused is said in the sheet it was approved in', async () => {
  waiting = [asking('remember', LONG)]
  decided.mockRejectedValue(new Refusal('No longer yours.'))
  await tap(list, 'Ver e aprovar')
  await tap(list, 'Aprovar')
  const said = onScreen(list()).filter((p) => p.props.children === 'No longer yours.')
  expect(said).toHaveLength(1)
  expect(said[0]!.within.some((p) => p.type === 'Sheet')).toBe(true)
  expect(phone.store.problem).toBe('No longer yours.')
})

test('a decision with no answer is said as such', async () => {
  waiting = [task()]
  decided.mockResolvedValue('unconfirmed')
  await tap(list, 'Aprovar')
  expect(phone.store.problem).toMatch(/^Sua decisão foi enviada, mas não consegui ver como terminou/)
})

// That the words are the page's is in test/mobile-service-notices.test.ts, which runs when only the page's change too.
test.each([
  ['code ran', { ranCode: true }, /^Um agente pode ter rodado código nesta conversa/],
  ['something was read', { readOutside: true }, /^Um agente pode ter lido um arquivo/],
  ['both', { ranCode: true, readOutside: true }, /^Um agente pode ter rodado código e lido arquivos/],
  ['the same one, which was made', { repeats: true }, /^O cartão já pediu isto antes, você aprovou, e a mudança foi feita/],
])('a call to a service says once, below the rest, what came before it: %s', (_what, before, words) => {
  waiting = [asking('service_propose', SHORT, before)]
  const said = texts(onScreen(list()))
  expect(said.at(-1)).toMatch(words)
  expect(said.filter((x) => typeof x === 'string' && words.test(x))).toHaveLength(1)
})

describe('one that can only be refused for now', () => {
  const CHANGED = 'Por enquanto não dá para aprovar. Mudou algo de que isto depende, como o seu acesso ou o do agente. Se continuar assim, peça de novo ao agente.'
  const PAUSED = 'Os agentes estão pausados. Dá para aprovar quando eles voltarem, se ainda houver prazo.'
  const YES = ['Aprovar', 'Ver e aprovar', 'Editar o texto']
  let since = 0
  beforeEach(() => {
    // What was said in the test before is no echo here.
    since += 100_000
    now = since
  })
  const asks = (id: string, notes: string, more: Record<string, Json>): AgentReply => AgentReply.decode({
    id: `r-${id}`, agentId: 'a', conversationId: 'c', requestId: 'm', status: 'done', createdAt: 1, ...more,
    proposal: { id, tool: 'create_task', status: 'pending', createdAt: 1, expiresAt: 9, title: 'Call the printer', notes, editable: { tool: 'create_task', args: { title: 'Call the printer', notes } } },
  })
  const free = (notes = SHORT, id = 'p') => asks(id, notes, {})
  /** As the server says it: beside the proposal. */
  const held = (notes = SHORT, id = 'p') => asks(id, notes, { approvalUnavailable: true })
  const offers = (all: Piece[]): string[] => YES.filter((title) => buttons(all, title).length > 0)
  const said = (all: Piece[], words: string): Piece[] => all.filter((p) => p.type === 'Text' && p.props.children === words)
  const inThe = (all: Piece[], sheet: string): Piece[] => all.filter((p) => p.within.some((outer) => outer.type === sheet))

  test.each(places)('in %s, offers only the refusal, says why, and gives the rest back by itself', async (_, place) => {
    waiting = [held()]
    let all = onScreen(place())
    expect(offers(all)).toEqual([])
    expect(said(all, CHANGED)).toHaveLength(1)
    laid(place)
    await tap(place, 'Recusar')
    expect(decided).toHaveBeenCalledWith(waiting[0], false, null)

    waiting = [free()]
    all = onScreen(place())
    expect(offers(all)).toEqual(['Aprovar', 'Editar o texto'])
    expect(said(all, CHANGED)).toHaveLength(0)
    await tap(place, 'Aprovar')
    expect(decided).toHaveBeenLastCalledWith(waiting[0], true, null)
  })

  test.each(places)('in %s, the same while agents are paused, and what changed is said before it', (_, place) => {
    const why = () => {
      const all = onScreen(place())
      return [offers(all), said(all, PAUSED).length, said(all, CHANGED).length]
    }
    phone.store.paused = true
    waiting = [free()]
    expect(why()).toEqual([[], 1, 0])
    waiting = [held()]
    expect(why()).toEqual([[], 0, 1])
    phone.store.paused = false
    waiting = [free()]
    expect(why()).toEqual([['Aprovar', 'Editar o texto'], 0, 0])
  })

  test.each(places)('in %s, a long one can still be read whole, and not approved there', async (_, place) => {
    waiting = [held(LONG)]
    expect(offers(onScreen(place()))).toEqual([])
    await tap(place, 'Ver tudo')
    const inside = inThe(onScreen(place()), 'Sheet')
    expect(said(inside, LONG)[0]!.props.numberOfLines).toBeUndefined()
    expect(said(inside, CHANGED)).toHaveLength(1)
    expect(offers(inside)).toEqual([])
    expect(buttons(inside, 'Recusar')).toHaveLength(1)
  })

  test('in the sheet that was open to approve it, the yes goes and comes back', async () => {
    waiting = [free(LONG)]
    await tap(list, 'Ver e aprovar')
    const inside = () => inThe(onScreen(list()), 'Sheet')
    expect(offers(inside())).toContain('Aprovar')
    waiting = [held(LONG)]
    expect(offers(inside())).toEqual([])
    expect(said(inside(), CHANGED)).toHaveLength(1)
    waiting = [free(LONG)]
    expect(offers(inside())).toContain('Aprovar')
  })

  test('with other words being written, keeps them, says why there, and does not approve with them', async () => {
    waiting = [free()]
    await tap(list, 'Editar o texto')
    const field = () => onScreen(list()).find((p) => p.type === 'FormField')!.props
    field().onValueChange!('Call them')
    waiting = [held()]
    expect(field().value).toBe('Call them')
    expect(said(inThe(onScreen(list()), 'FormSheet'), CHANGED)).toHaveLength(1)
    onScreen(list()).find((p) => p.type === 'FormSheet')!.props.onConfirm!()
    expect(offers(onScreen(list()))).toEqual([])
    expect(texts(onScreen(list()))).toContain('Call them')

    waiting = [free()]
    await tap(list, 'Aprovar')
    expect(decided).toHaveBeenCalledWith(waiting[0], true, { title: 'Call them' })
  })

  test.each([
    ['refuse it, with the yes gone as the finger came down', free, held, 'Recusar'],
    ['approve it, with the yes back as the finger came down', held, free, 'Aprovar'],
  ])('a tap doesn’t %s', async (_, before, after, title) => {
    waiting = [before()]
    onScreen(list())
    now += 600
    onScreen(list())
    waiting = [after()]
    await tap(list, title, 599)
    expect(decided).not.toHaveBeenCalled()
    await tap(list, title, 1)
    expect(decided).toHaveBeenCalledTimes(1)
  })

  test('a tap decides nothing of the one below, which went up or down with it', async () => {
    const approvals: Place = () => h(ApprovalsScreen)
    const below = free(SHORT, 'below')
    waiting = [free(SHORT, 'over'), below]
    onScreen(approvals())
    now += 600
    for (const over of [held(SHORT, 'over'), free(SHORT, 'over')]) {
      decided.mockClear()
      onScreen(approvals())
      waiting = [over, below]
      await tap(approvals, 'Aprovar', 599)
      expect(decided).not.toHaveBeenCalled()
      await tap(approvals, 'Aprovar', 1)
      expect(decided).toHaveBeenCalledWith(below, true, null)
    }
  })

  test('says why to who hears the screen as it takes the place of the buttons: once, however many cards', () => {
    waiting = [free(SHORT, 'p1'), free(SHORT, 'p2')]
    onScreen(list())
    expect(announced).toEqual([])
    phone.store.paused = true
    onScreen(list())
    onScreen(list())
    expect(announced).toEqual([PAUSED])
    waiting = [held(SHORT, 'p1'), free(SHORT, 'p2')]
    onScreen(list())
    expect(announced).toEqual([PAUSED, CHANGED])
    // The buttons are back, and nothing is said over what they are doing.
    phone.store.paused = false
    waiting = [free(SHORT, 'p1'), free(SHORT, 'p2')]
    onScreen(list())
    expect(announced).toHaveLength(2)
  })

  test('says nothing by itself on a card that comes with it, nor behind another tab', () => {
    waiting = [held()]
    onScreen(list())
    waiting = [free()]
    onScreen(list())
    shown.now = false
    waiting = [held()]
    onScreen(list())
    expect(announced).toEqual([])
  })
})
