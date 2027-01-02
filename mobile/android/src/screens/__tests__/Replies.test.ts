import { type ReactElement, createElement as h } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { type JSON as Json, Message } from '../../core/Models'
import { AgentReply } from '../../core/Replies'
import { followsFinger } from '../../ui/Standing'
import { FinishedWork, GoingReplies, NoNews, ReplyAttempts } from '../Replies'
import { clearScreen, onScreen } from './onScreen'

const { phone } = vi.hoisted(() => ({ phone: { store: {} as Record<string, unknown>, keyboard: (_covers: number): void => {} } }))
vi.mock('react', async (original) => ({ ...(await original<object>()), ...(await import('./onScreen')).hooks }))
vi.mock('react-native', () => ({ Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View', useWindowDimensions: () => ({ height: 900 }) }))
vi.mock('../../app/Nav', () => ({ Route: {}, useTabShown: () => true }))
vi.mock('../../app/Store', () => ({ Refusal: class {}, useLive: () => '', useStore: () => phone.store, useStoreRef: () => phone.store }))
vi.mock('../../ui/Components', () => ({ AgentFace: 'AgentFace' }))
vi.mock('../../ui/Design', () => ({ Field: 'Field', Icon: 'Icon', Icons: {}, PillButton: 'PillButton', WorkingDots: 'WorkingDots' }))
vi.mock('../../ui/L10n', () => ({ t: (x: string, ...args: unknown[]) => args.reduce<string>((out, arg) => out.replace('%@', String(arg)), x) }))
vi.mock('../../ui/Scaffolds', async () => {
  const { hooks } = await import('./onScreen')
  // As the phone's: it hears the keyboard from when it is on screen, and not that it was up before.
  const useKeyboardHeight = (): unknown => {
    const [covers, setCovers] = hooks.useState(0)
    hooks.useEffect(() => { phone.keyboard = setCovers as typeof phone.keyboard }, [])
    return covers
  }
  return { Sheet: 'Sheet', useKeyboardHeight }
})
vi.mock('../../ui/Theme', () => ({ body: () => ({}), useTheme: () => ({}) }))
vi.mock('../Artifacts', () => ({ ArtifactStrip: 'ArtifactStrip' }))
vi.mock('../TalkText', () => ({ TalkText: 'TalkText' }))

const text = (node: ReactElement): string[] => onScreen(node).filter((p) => p.type === 'Text').map((p) => String(p.props.children))

beforeEach(clearScreen)

describe('a reply the server cancelled', () => {
  const said = (reason: string | null): string[] => {
    clearScreen()
    const over = AgentReply.decode({ id: 'r', agentId: 'a', conversationId: 'c', requestId: 'm', status: 'refused', reason })
    phone.store = { agent: () => ({ name: 'Ana' }), leadOut: () => null, replyAttempts: () => [], replyOver: () => over }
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

describe('a reply that a limit on AI use had no room for', () => {
  const said = (more: Record<string, Json>, over = false): string[] => {
    clearScreen()
    const reply = AgentReply.decode({ id: 'r', agentId: 'a', conversationId: 'c', requestId: 'm', status: 'failed', reason: 'spending-limit', ...more })
    phone.store = { agent: () => ({ name: 'Ana' }), leadOut: () => null, replyAttempts: () => (over ? [] : [reply]), replyOver: () => (over ? reply : null), serves: () => true }
    return text(h(ReplyAttempts, { conversationId: 'c', threadRootId: null }))
  }

  test.each([
    ['agent', 'Ana não respondeu: o limite de IA dele no mês não tem mais espaço para isso.'],
    ['person', 'Ana não respondeu: o seu limite de IA no mês não tem mais espaço para isso.'],
    [undefined, 'Ana não respondeu: o limite de IA deste mês não tem mais espaço para isso.'],
  ])('says whose limit it was: %s', (limitOf, words) => {
    const more: Record<string, Json> = limitOf === undefined ? {} : { limitOf }
    expect(said(more)[0]).toBe(words)
    expect(said(more, true)[0]).toBe(words)
  })

  test('says it also of the AI that chooses who answers', () => {
    expect(said({ picked: 'choosing', limitOf: 'person' })[0]).toBe('A IA que escolhe quem responde não respondeu: o seu limite de IA no mês não tem mais espaço para isso.')
  })

  test('and nothing of a limit when that isn’t why', () => {
    expect(said({ reason: 'plan-limit', limitOf: 'agent' })[0]).toBe('Ana não conseguiu responder.')
  })
})

const IGNORED = ['Toque ignorado: o cartão tinha acabado de aparecer ou de mudar de lugar. Confira e toque de novo.', false, true]

describe('the line of a reply that failed', () => {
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
      agent: (id: string) => ({ name: id }), leadOut: () => null, replyAttempts: () => tries, replyOver: () => over,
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

describe('why messages that mention no one go unanswered, over the field of a channel', () => {
  const WHERE = 'Ninguém é avisado quando isso acontece com uma mensagem sem @. Quem responde a essas mensagens se escolhe nas configurações do canal, pelo navegador.'
  let now: number
  let left: AgentReply | null
  let tries: AgentReply[]
  let told: unknown[]
  const out = (id: string, more: Record<string, Json> = {}): AgentReply =>
    AgentReply.decode({ id, agentId: 'Ana', conversationId: 'c', requestId: id, status: 'failed', picked: 'lead', reason: 'plan-limit', leadOut: true, ...more })
  const draw = () => onScreen(h(ReplyAttempts, { conversationId: 'c', threadRootId: null }))
  const lines = (): string[] => draw().filter((p) => p.type === 'Text').map((p) => String(p.props.children))
  const closes = () => draw().filter((p) => p.props.accessibilityLabel === 'Dispensar')
  const close = (place = 0): void => {
    draw()
    now += 600
    closes()[place]!.props.onPress!()
  }

  beforeEach(() => {
    now = 0
    left = out('o1')
    tries = []
    told = []
    phone.keyboard = () => {}
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    phone.store = {
      agent: (id: string) => (id === 'hidden' || id === '' ? null : { name: id }), leadOut: () => left, replyAttempts: () => tries, replyOver: () => null,
      tell: (...said: unknown[]) => void told.push(said),
    }
  })
  afterEach(() => vi.restoreAllMocks())

  test.each([
    ['not-configured', 'Ana não conseguiu responder: este servidor não tem serviço de IA.'],
    ['rejected', 'Ana não conseguiu responder: o serviço de IA recusou o pedido. Peça para quem cuida do servidor verificar.'],
    ['provider-unavailable', 'Ana não conseguiu responder: o provedor de IA não está conectado ou a chave precisa de atenção. Peça a um administrador para conferir.'],
    ['signed-out', 'Ana não respondeu: a assinatura que usa precisa que alguém entre de novo.'],
    ['plan-limit', 'Ana não respondeu: a assinatura que usa chegou ao limite do plano.'],
    ['program-missing', 'Ana não respondeu: o programa da assinatura que usa não consegue rodar neste servidor.'],
    ['account-managed', 'Ana não respondeu: o workspace da assinatura que usa impõe configurações próprias, e por isso ela não pode ser usada aqui.'],
    ['account-private', 'Ana não respondeu a alguém daqui: a assinatura que usa não atende todo mundo.'],
    ['model-unavailable', 'Ana não conseguiu responder: o modelo escolhido para esta rotina não está disponível agora.'],
    ['spending-limit', 'Ana não respondeu: o limite de IA deste mês não tem mais espaço para isso.'],
  ])('says the reason and where who answers is chosen: %s', (reason, words) => {
    left = out('o1', { reason })
    expect(lines()).toEqual([`${words} ${WHERE}`])
  })

  test('says whose limit it was, who was choosing, and names no agent this person doesn’t see', () => {
    left = out('o1', { reason: 'spending-limit', limitOf: 'agent' })
    expect(lines()[0]).toBe(`Ana não respondeu: o limite de IA dele no mês não tem mais espaço para isso. ${WHERE}`)
    left = out('o1', { agentId: '', picked: 'choosing' })
    expect(lines()[0]).toBe(`A IA que escolhe quem responde não respondeu: a assinatura que usa chegou ao limite do plano. ${WHERE}`)
    left = out('o1', { agentId: 'hidden' })
    expect(lines()[0]).toBe(`O agente não respondeu: a assinatura que usa chegou ao limite do plano. ${WHERE}`)
  })

  test('offers nothing to try again, and what this person asked for keeps its line and its button', () => {
    expect(draw().filter((p) => p.type === 'PillButton')).toEqual([])
    tries = [AgentReply.decode({ id: 'r1', agentId: 'Beto', conversationId: 'c', requestId: 'm', status: 'failed' })]
    expect(draw().filter((p) => p.type === 'PillButton').map((p) => p.props.title)).toEqual(['Tentar de novo'])
    expect(lines().map((words) => words.split(' ')[0])).toEqual(['Beto', 'Ana'])
    close(1)
    expect(lines().map((words) => words.split(' ')[0])).toEqual(['Beto'])
  })

  test('closed, the next message left out for the same reason does not bring it back; another reason or another agent does', () => {
    close()
    expect(lines()).toEqual([])
    left = out('o2')
    expect(lines()).toEqual([])
    left = null
    expect(lines()).toEqual([])
    left = out('o3')
    expect(lines()).toEqual([])
    left = out('o4', { reason: 'signed-out' })
    expect(lines()).toHaveLength(1)
    close()
    left = out('o5', { reason: 'signed-out', agentId: 'Beto' })
    expect(lines()).toHaveLength(1)
    close()
    left = out('o6', { reason: 'spending-limit', agentId: 'Beto' })
    close()
    left = out('o7', { reason: 'spending-limit', limitOf: 'agent', agentId: 'Beto' })
    expect(lines()).toHaveLength(1)
  })

  test('goes when the agent answers there again', () => {
    expect(lines()).toHaveLength(1)
    left = null
    expect([lines(), closes()]).toEqual([[], []])
  })

  test('a second quick tap on ✕ does not put away the line that came down to its place, nor does one meant for what was there put it away', () => {
    tries = [AgentReply.decode({ id: 'r1', agentId: 'Beto', conversationId: 'c', requestId: 'm', status: 'failed' })]
    left = null
    draw()
    now += 600
    left = out('o1')
    draw()
    now += 100
    closes()[1]!.props.onPress!()
    expect([lines().length, told]).toEqual([2, [IGNORED]])
    close(1)
    now += 100
    closes()[0]!.props.onPress!()
    expect([lines().map((words) => words.split(' ')[0]), told]).toEqual([['Beto'], [IGNORED, IGNORED]])
  })

  test('a screen reader hears it when it comes, and its ✕ has a name', () => {
    const [words] = draw().filter((p) => p.type === 'Text')
    expect([words?.props.accessibilityLiveRegion, words?.props.numberOfLines]).toEqual(['polite', undefined])
    expect(closes().map((p) => p.props.accessibilityRole)).toEqual(['button'])
  })

  test('takes at most a third of what the keyboard leaves, and the rest of it scrolls', () => {
    const tallest = () => (draw().find((p) => p.type === 'ScrollView')?.props.style as { maxHeight: number }).maxHeight
    expect(tallest()).toBe(300)
    phone.keyboard(300)
    expect(tallest()).toBe(200)
    // The person is still writing when the next one comes.
    left = null
    draw()
    left = out('o2')
    expect(tallest()).toBe(200)
  })
})

describe('Stop, on each reply on its way', () => {
  let now: number
  let going: AgentReply[]
  let asked: string[]
  let told: unknown[]
  /** Whether the server stops what it is asked to. */
  let stops: boolean
  const reply = (id: string, more: Record<string, Json> = {}): AgentReply => AgentReply.decode({ id, agentId: id, conversationId: 'c', requestId: 'm', status: 'running', ...more })
  const buttons = () => onScreen(h(GoingReplies, { conversationId: 'c', threadRootId: null })).filter((p) => p.props.title === 'Parar')
  /** Taps the Stop at this place, from the top, and the server answers at once. */
  const stop = async (place: number, held = 0): Promise<void> => {
    buttons()
    followsFinger.onTouchStartCapture({ nativeEvent: { timestamp: now } })
    now += held
    const button = buttons()[place]!
    expect(button.props.enabled).toBe(true)
    button.props.onClick!()
    followsFinger.onTouchEnd()
    await vi.waitFor(() => expect(buttons().every((p) => p.props.enabled)).toBe(true))
  }

  beforeEach(() => {
    now = 10_000
    going = [reply('Ana'), reply('Beto')]
    asked = []
    told = []
    stops = true
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    phone.store = {
      agent: (id: string) => ({ name: id }), conversation: () => null, goingReplies: () => going, live: () => null, serves: () => true,
      launch: (run: () => Promise<void>) => void run(),
      stopReply: async ({ id }: AgentReply) => {
        asked.push(id)
        if (stops) going = going.filter((r) => r.id !== id)
      },
      tell: (...said: unknown[]) => void told.push(said),
    }
  })
  afterEach(() => {
    followsFinger.onTouchEnd()
    vi.restoreAllMocks()
  })

  test('one clock reveals the card, with two stop buttons and only the delivered files in the panel', async () => {
    const work = { showAt: Date.now() + 1000, stages: [{ at: Date.now(), kinds: ['wiki'] }] }
    going = [reply('Ana', { work, step: { kind: 'wiki' }, createdAt: Date.now() - 119000 })]
    const draw = () => onScreen(h(GoingReplies, { conversationId: 'c', threadRootId: null }))
    const panels = () => draw().filter((p) => p.type === 'Pressable' && p.props.accessibilityRole === 'button')
    phone.store.replyWork = () => going
    vi.useFakeTimers()
    try {
      expect(panels()).toHaveLength(0)
      vi.advanceTimersByTime(2000)
      expect(panels()).toHaveLength(1)
      going.push(reply('Beto', { work, createdAt: Date.now() - 119000 }))
      expect(panels()).toHaveLength(1)
      expect(buttons()).toHaveLength(2)
      expect(draw().some((p) => String(p.props.children).includes('Lendo a wiki'))).toBe(true)
      panels()[0]!.props.onPress!()
      expect(draw().some((p) => String(p.props.children).includes('Lendo a wiki'))).toBe(true)
      going = []
      expect(panels()).toHaveLength(0)
      phone.store.replyWork = () => [reply('Ana', { work, createdAt: 1, finishedAt: Date.now(), answerId: 'sent', status: 'done' })]
      phone.store.artifactsOf = (id: string) => id === 'sent' ? [{ id: 'picture' }, { id: 'sheet' }] : []
      const ended = () => onScreen(h(FinishedWork, { message: Message.decode({ id: 'm', conversationId: 'c' }), threadRootId: null }))
      ended().find((p) => p.type === 'Pressable')!.props.onPress!()
      expect(ended().find((p) => p.type === 'ArtifactStrip')?.props.artifacts).toEqual([{ id: 'picture' }, { id: 'sheet' }])
      phone.store.replyWork = () => []
      expect(ended()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  test.each([false, true])('shows work on the thread root even if it originally ran in the channel (same thread active: %s)', (sameThread) => {
    const work = { showAt: 1, stages: [], batch: 'both' }
    const finished = reply('Ana', { createdAt: 1, finishedAt: 2, requestId: 'root', status: 'done', work })
    const active = reply('Ana', {
      id: 'active', createdAt: 1, requestId: 'follow-up', threadId: sameThread ? 'root' : 'other', work,
    })
    phone.store.replyWork = (_: string, requestId: string, batch?: string, threadId: string | null = null) =>
      [finished, active].filter((r) => (batch === undefined ? r.requestId === requestId : r.work?.batch === batch) && (threadId === null || r.threadId === threadId))
    const message = Message.decode({ id: 'root', conversationId: 'c' })

    expect(text(h(FinishedWork, { message, threadRootId: 'root' }))).toContain('Trabalho')
  })

  test('shows finished work in its thread while another thread in the batch is active', () => {
    const work = { showAt: 1, stages: [], batch: 'both' }
    const finished = reply('Ana', { createdAt: 1, finishedAt: 2, requestId: 'first', status: 'done', threadId: 'first', work })
    const active = reply('Beto', { createdAt: 1, requestId: 'second', threadId: 'second', work })
    phone.store.replyWork = (_: string, requestId: string, batch?: string, threadId: string | null = null) =>
      [finished, active].filter((r) => (batch === undefined ? r.requestId === requestId : r.work?.batch === batch) && (threadId === null || r.threadId === threadId))
    const message = Message.decode({ id: 'first', conversationId: 'c' })

    expect(text(h(FinishedWork, { message, threadRootId: 'first' }))).toContain('Trabalho')
    expect(text(h(FinishedWork, { message, threadRootId: null }))).not.toContain('Trabalho')
  })

  test.each([
    ['the one below came up', 0, 'Ana', 'Beto'],
    ['the one above came down', 1, 'Beto', 'Ana'],
  ])('the second tap of a double one does not stop the reply that took the place of the first: %s', async (_, place, first, next) => {
    await stop(place)
    now += 200
    await stop(0)
    expect([asked, told]).toEqual([[first], [IGNORED]])
    now += 400
    await stop(0)
    expect([asked, told]).toEqual([[first, next], [IGNORED]])
  })

  test('nor the one that has just begun and came to that place, with the first still there', async () => {
    stops = false
    going = [reply('Ana')]
    await stop(0)
    now += 200
    going = [reply('Ana'), reply('Beto')]
    await stop(1)
    expect([asked, told]).toEqual([['Ana'], [IGNORED]])
  })

  test('nor when the app gets to it much later', async () => {
    await stop(0)
    now += 200
    await stop(0, 900)
    expect([asked, told]).toEqual([['Ana'], [IGNORED]])
  })

  test('a quick tap on each stops both while both are on screen', async () => {
    stops = false
    await stop(0)
    now += 200
    await stop(1)
    expect([asked, told]).toEqual([['Ana', 'Beto'], []])
  })

  test('a screen reader, which has no finger, stops each with a tap of its own', () => {
    for (const _ of ['Ana', 'Beto']) {
      now += 600
      followsFinger.onClickCapture()
      buttons()[0]!.props.onClick!()
    }
    expect([asked, told]).toEqual([['Ana', 'Beto'], []])
  })

  test('one that did not stop is asked again at once', async () => {
    stops = false
    await stop(0)
    now += 100
    await stop(0)
    expect([asked, told]).toEqual([['Ana', 'Ana'], []])
  })

  // The list changes with nobody touching it, and whoever is in a hurry is heard.
  test.each([
    ['its agent was picked', () => { going = [reply('Ana', { picked: 'choosing' })] }, () => { going = [reply('Ana', { picked: 'auto' })] }, 0, 'Ana'],
    ['it began', () => { going = [] }, () => { going = [reply('Ana')] }, 0, 'Ana'],
    ['another began', () => { going = [reply('Ana')] }, () => { going = [reply('Ana'), reply('Beto')] }, 1, 'Beto'],
    ['another ended', () => {}, () => { going = [reply('Beto')] }, 0, 'Beto'],
  ])('it stops right after %s', async (_, before, after, place, id) => {
    before()
    buttons()
    now += 5000
    after()
    buttons()
    now += 50
    await stop(place)
    expect([asked, told]).toEqual([[id], []])
  })
})

test("under a routine's request, that its run found nothing new; under any other message, nothing", () => {
  const request = (more: Record<string, Json> = {}): Message => Message.decode({ id: 'm', author: { kind: 'routine', id: 'daily' }, text: 'Any news?', ...more })
  expect(text(h(NoNews, { message: request({ noNews: true }) }))).toEqual(['Sem novidade.'])
  expect(text(h(NoNews, { message: request() }))).toEqual([])
  expect(text(h(NoNews, { message: request({ noNews: 'yes' }) }))).toEqual([])
})
