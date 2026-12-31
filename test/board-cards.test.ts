// The board's cards (src/renderer/src/board.ts): one per request, read off the messages as they are.
import { describe, expect, it } from 'vitest'
import { boardCards, familyOf, sameForCards, storyOf, tasksOf, titleOf, type BoardInput } from '../src/renderer/src/board'
import { L } from '../src/shared/lang'
import { cleanTitle, shortTitle, titledAlready } from '../src/shared/titles'
import type { Agent, Approval, Delegation, Inbox, Message, Run } from '../src/shared/types'

const NOW = new Date(2026, 10, 16, 15, 0).getTime()
const MIN = 60_000
const agent = (id: string, name: string): Agent => ({ id, name, handle: id, kind: 'agent' }) as unknown as Agent
const AGENTS = [agent('lia', 'Lia'), agent('theo', 'Theo'), agent('nina', 'Nina'), { ...agent('tuca', 'Tuca'), kind: 'tuca' } as unknown as Agent]
type Column = ReturnType<typeof boardCards>[number]['column']
const NO_INBOX: Inbox = { approvals: [], questions: [] }
let n = 0
const me = (conversationId: string, text: string, at: number, extra: Partial<Message> = {}): Message => ({ id: `p${++n}`, conversationId, author: { kind: 'person', id: 'ana' }, text, at, ...extra })
const reply = (conversationId: string, by: string, at: number, run: Partial<Run>, extra: Partial<Message> = {}): Message =>
  ({ id: `r${++n}`, conversationId, author: { kind: 'agent', id: by }, text: extra.text ?? '', at, run: { status: 'done', steps: [], endedAt: at + MIN, ...run }, ...extra }) as Message
const input = (messages: Message[], o: Partial<BoardInput> = {}): BoardInput => {
  const byConv: Record<string, Message[]> = {}
  for (const m of messages) (byConv[m.conversationId] ??= []).push(m)
  return { you: 'ana', agents: AGENTS, messages: byConv, delegations: [], inbox: NO_INBOX, name: (id) => (id === 'bia' ? 'Bia' : id), ...o }
}
const approval = (id: string, createdAt: number): Approval => ({
  id, createdAt, hash: id, agentId: 'theo', conversationId: 'dados', messageId: id, connectorId: 'tracker', connectorName: 'Tracker', tool: 'close', args: {}, why: '', highRisk: false, state: 'pending', expiresAt: NOW + 60 * MIN
})
const question = (id: string, createdAt: number): Inbox['questions'][number] => ({
  id, createdAt, agentId: 'nina', conversationId: 'cont', text: 'Posto?', askedTo: 'ana', requestedBy: 'ana', state: 'open', deadlineAt: NOW + 60 * MIN
})
const partReply = (to: string, id: string, at: number, a: Approval | undefined): Message =>
  reply(to === 'theo' ? 'dados' : 'cont', to, at, { handed: id, ...(a ? { status: 'waiting_approval', approvalId: a.id } : { status: 'working' }) }, { threadId: id === 'd1' ? 'root1' : 'root2' })
// The request of each card, and the reply its answer goes to.
const asks = (cards: ReturnType<typeof boardCards>): unknown[] => cards.flatMap((c) => (c.ask ? [{ ask: c.ask.id, reply: c.last?.id, state: c.state }] : []))
const asked = (tasks: ReturnType<typeof tasksOf>): (string | undefined)[] => tasks.map((t) => t.asking?.last?.run?.approvalId)
// The requests in a column, from top to bottom.
const inColumn = (tasks: ReturnType<typeof boardCards>, column: string): (string | undefined)[] => tasks.filter((t) => t.column === column).map((t) => t.requestId)
// The same, of a whole board. The strip of what stopped is drawn from the cards, and the columns from the tasks.
const columnOf = (board: BoardInput, column: Column): (string | undefined)[] => {
  const cards = boardCards(board, NOW)
  return inColumn(column === 'stuck' ? cards : tasksOf(cards), column)
}
// A minute of the two hours before now.
const time = (minute: number): number => NOW - 120 * MIN + minute * MIN

describe('the board’s cards', () => {
  it('tracks each channel agent and routes an open question back to its thread', () => {
    const ask = me('ops', '@lia @theo check', NOW - MIN)
    const row = { conversationId: 'ops', requestId: ask.id, agentId: 'lia', answerId: null, approvalUntil: null, finishedAt: NOW, status: 'done' as const, threadId: ask.id }
    const cards = boardCards(input([ask], { boardReplies: [row, { ...row, agentId: 'theo', questionUntil: NOW + MIN }] }), NOW)
    expect(new Set(cards.map((r) => r.id)).size).toBe(2)
    expect(cards.find((r) => r.agentId === 'theo')).toMatchObject({ threadId: ask.id, state: 'question', column: 'you' })
    expect(cards.find((r) => r.agentId === 'lia')).toMatchObject({ threadId: ask.id, state: 'done', column: 'done' })
  })

  it('says that a request was deleted where its words were', () => {
    const ask = me('ops', '@lia check', NOW - MIN)
    const row = { conversationId: 'ops', requestId: ask.id, agentId: 'lia', answerId: null, approvalUntil: null, finishedAt: NOW, status: 'cancelled' as const, threadId: null }
    const title = (request: Message): string[] => boardCards(input([request], { boardReplies: [row] }), NOW).map((r) => r.title)
    expect(title(ask)).toStrictEqual(['Check'])
    expect(title({ ...ask, deletedAt: NOW, text: '' })).toStrictEqual([L('ui.ownMessage.deleted')])
  })

  it('shows what a channel lead answered, never what it only read', () => {
    const ask = me('ops', 'Bom dia', NOW - MIN)
    const row = { conversationId: 'ops', requestId: ask.id, agentId: 'lia', answerId: null, picked: 'lead' as const, approvalUntil: null, finishedAt: NOW, status: 'done' as const, threadId: null }
    const cards = (boardReplies: BoardInput['boardReplies']): number => boardCards(input([ask], { boardReplies }), NOW).length
    for (const status of ['pending', 'running', 'done', 'failed', 'refused', 'cancelled'] as const) {
      expect(cards([{ ...row, status }])).toBe(0)
    }
    expect(cards([{ ...row, answerId: 'said' }])).toBe(1)
  })

  it('uses the progress of visible private requests, including approvals and cancellations', () => {
    const ask = me('dm', 'Look at the brief', NOW - MIN)
    const row = { conversationId: ask.conversationId, requestId: ask.id, agentId: 'lia', answerId: null, approvalUntil: null, finishedAt: NOW, status: 'done' as const }
    const card = (status: NonNullable<BoardInput['boardReplies']>[number]['status'], approvalUntil: number | null = null) =>
      boardCards(input([ask], { boardReplies: [{ ...row, status, approvalUntil }] }), NOW)[0]
    expect(card('pending')).toMatchObject({ column: 'doing', state: 'working' })
    expect(card('running')).toMatchObject({ column: 'doing', state: 'working' })
    expect(card('done', NOW + MIN)).toMatchObject({ column: 'you', state: 'approval' })
    expect(card('done', NOW)).toMatchObject({ column: 'done', state: 'done' })
    expect(card('failed')).toMatchObject({ column: 'stuck', state: 'failed' })
    expect(card('cancelled')).toMatchObject({ column: 'done', state: 'stopped' })
    expect(boardCards(input([ask], { you: 'bia', boardReplies: [row] }), NOW)).toEqual([])
    expect(boardCards(input([ask], { agents: [], boardReplies: [row] }), NOW)).toEqual([])
    expect(boardCards(input([], { boardReplies: [row] }), NOW)).toEqual([])
    expect(boardCards(input([ask], { boardReplies: [{ ...row, finishedAt: NOW - 24 * 60 * MIN }] }), NOW)).toEqual([])
  })

  it('a request and its reply are one card, titled by what was asked; where it stands comes from the reply', () => {
    const ask = me('dm', '@lia Corrigir o **bug** do checkout\nno Safari', NOW - 9 * MIN)
    const working = reply('dm', 'lia', NOW - 8 * MIN, { status: 'working', replyTo: ask.id, steps: [{ id: 's', label: 'Rodando os testes', status: 'running' }] })
    const [c] = boardCards(input([ask, working]), NOW)
    expect(c).toMatchObject({ title: 'Corrigir o bug do checkout', by: { kind: 'me', name: 'Você' }, agentId: 'lia', column: 'doing', state: 'working', requestId: ask.id })
  })

  it('a question to me goes to "Precisa de você"; my answer and the reply after it stay on the same card', () => {
    const ask = me('dm', 'Responder a cliente do reembolso', NOW - 20 * MIN)
    const q = reply('dm', 'lia', NOW - 19 * MIN, { status: 'waiting_input', replyTo: ask.id, question: 'Devolvo?' })
    const waiting = boardCards(input([ask, q], { inbox: { approvals: [], questions: [{ id: q.id } as Inbox['questions'][number]] } }), NOW)
    expect(waiting).toHaveLength(1)
    expect(waiting[0]).toMatchObject({ column: 'you', state: 'question' })
    const answer = me('dm', 'Devolve', NOW - 10 * MIN)
    const after = reply('dm', 'lia', NOW - 9 * MIN, { status: 'done', replyTo: answer.id }, { text: 'Devolvi.' })
    const done = boardCards(input([ask, { ...q, run: { ...q.run!, status: 'done' } }, answer, after]), NOW)
    expect(done).toHaveLength(1)
    expect(done[0]).toMatchObject({ column: 'done', title: 'Responder a cliente do reembolso' })
    expect(done[0]!.replies.map((r) => r.id)).toEqual([q.id, after.id])
  })

  it("waiting on someone else's approval is still Fazendo, saying so", () => {
    const ask = me('c', 'Mandar o PR', NOW - 5 * MIN)
    const r = reply('c', 'lia', NOW - 4 * MIN, { status: 'waiting_approval', replyTo: ask.id, approvalId: 'ap1' })
    expect(boardCards(input([ask, r]), NOW)[0]).toMatchObject({ column: 'doing', state: 'other' })
    const mine = boardCards(input([ask, r], { inbox: { approvals: [{ id: 'ap1' } as Inbox['approvals'][number]], questions: [] } }), NOW)
    expect(mine[0]).toMatchObject({ column: 'you', state: 'approval' })
  })

  it('a request split among agents: the parts hang from it, it waits on them, and the reply that puts them together ends it', () => {
    const ask = me('eng', 'Preparar o lançamento de sexta', NOW - 14 * MIN)
    const split = reply('eng', 'lia', NOW - 13 * MIN, { status: 'done', replyTo: ask.id, delegations: [{ id: 'd1', to: 'theo', conversationId: 'dados', rootId: 'root1' }, { id: 'd2', to: 'nina', conversationId: 'cont', rootId: 'root2' }] })
    const root1 = reply('dados', 'lia', NOW - 12 * MIN, { status: 'done', delegation: { id: 'd1', to: 'theo', conversationId: 'dados', rootId: 'root1' } }, { id: 'root1', text: '@theo Números do lançamento' })
    const theo = reply('dados', 'theo', NOW - 11 * MIN, { status: 'working', handed: 'd1' }, { threadId: 'root1' })
    const d = (id: string, to: string, state: Delegation['state'], text: string): Delegation => ({ id, from: 'lia', to, conversationId: to === 'theo' ? 'dados' : 'cont', rootId: id === 'd1' ? 'root1' : 'root2', originConversationId: 'eng', originMessageId: split.id, requestedBy: 'ana', text, state, createdAt: NOW - 12 * MIN }) as Delegation
    const open = boardCards(input([ask, split, root1, theo], { delegations: [d('d1', 'theo', 'open', 'Números do lançamento'), d('d2', 'nina', 'open', 'Post de anúncio')] }), NOW)
    const parent = open.find((c) => c.title === 'Preparar o lançamento de sexta')!
    expect(parent).toMatchObject({ column: 'doing', state: 'parts' })
    expect(parent.parts).toHaveLength(2)
    const parts = open.filter((c) => c.parent === parent.id)
    expect(parts.map((p) => [p.title, p.agentId, p.by.name])).toEqual(expect.arrayContaining([['Números do lançamento', 'theo', 'Lia'], ['Post de anúncio', 'nina', 'Lia']]))
    expect(open.some((c) => c.title.includes('@theo') || c.requestId === undefined)).toBe(false) // the note opening the part isn't a card
    expect(familyOf(open, parts[0]!.id)).toEqual(new Set([parent.id, ...parent.parts]))

    const together = reply('eng', 'lia', NOW - 2 * MIN, { status: 'done' }, { text: 'Plano pronto.' })
    const done = boardCards(input([ask, split, root1, { ...theo, run: { ...theo.run!, status: 'done' } }, together], { delegations: [d('d1', 'theo', 'done', 'Números'), d('d2', 'nina', 'done', 'Post')] }), NOW)
    const p2 = done.find((c) => c.id === parent.id)!
    expect(p2).toMatchObject({ column: 'done', state: 'done' })
    expect(p2.replies.at(-1)!.id).toBe(together.id)
  })

  it('a routine’s run is titled by the routine; failed and paused ones go to the stuck strip', () => {
    const r = { id: 'rt', conversationId: 'cli', author: { kind: 'routine', id: 'routine1' }, text: 'Checar pedidos', at: NOW - 30 * MIN, routine: { name: 'Checar pedidos parados', scheduledAt: NOW - 30 * MIN } } as unknown as Message
    const failed = reply('cli', 'lia', NOW - 29 * MIN, { status: 'failed', error: 'O Linear pediu login.' })
    expect(boardCards(input([r, failed]), NOW)[0]).toMatchObject({ title: 'Checar pedidos parados', by: { kind: 'routine' }, column: 'stuck', state: 'failed' })
    const paused = reply('cli', 'lia', NOW - 29 * MIN, { status: 'paused' })
    expect(boardCards(input([r, paused]), NOW)[0]).toMatchObject({ column: 'stuck', state: 'paused' })
  })

  it('done shows today only; open work shows however old; Tuca and empty replies are left out', () => {
    const old = me('dm', 'Antigo', NOW - 30 * 60 * MIN)
    const oldDone = reply('dm', 'lia', NOW - 29 * 60 * MIN, { status: 'done', replyTo: old.id, endedAt: NOW - 29 * 60 * MIN })
    const oldOpen = me('dm2', 'Ainda aberto', NOW - 40 * 60 * MIN)
    const working = reply('dm2', 'theo', NOW - 40 * 60 * MIN, { status: 'working', replyTo: oldOpen.id })
    const tuca = reply('dm3', 'tuca', NOW - MIN, { status: 'working' }, { text: 'oi' })
    const cards = boardCards(input([old, oldDone, oldOpen, working, tuca]), NOW)
    expect(cards.map((c) => c.title)).toEqual(['Ainda aberto'])
  })

  // The board isn't drawn again when only this changed (Board.tsx): the cards must come out the same.
  it('a step more on a reply at work makes the same cards; its first step, its words or anything else may not', () => {
    const step = (id: string): Run['steps'][number] => ({ id, label: 'Rodou os testes', status: 'done' })
    const ask = me('dm', 'Revisar o PR', NOW - 9 * MIN)
    const quiet = reply('dm', 'theo', NOW - 8 * MIN, {}, { threadId: ask.id }) // said nothing, did nothing
    const at = (run: Partial<Run>, extra: Partial<Message> = {}): Record<string, Message[]> => input([ask, reply('dm', 'lia', NOW - 8.5 * MIN, { status: 'working', endedAt: undefined, replyTo: ask.id, ...run }, { id: 'r', threadId: ask.id, ...extra }), quiet]).messages
    const cards = (messages: Record<string, Message[]>): string[] => boardCards({ ...input([]), messages }, NOW).map((c) => `${c.title}: ${c.state}`)

    expect(sameForCards(at({ steps: [step('a')] }), at({ steps: [step('a')] }))).toBe(true)
    expect(sameForCards(at({ steps: [step('a')] }), at({ steps: [step('a'), step('b')] }))).toBe(true)
    // The first one makes the card show up: until then nobody on it has said or done a thing.
    expect([cards(at({})), cards(at({ steps: [step('a')] }))]).toEqual([[], ['Revisar o PR: done']])
    expect(sameForCards(at({}), at({ steps: [step('a')] }))).toBe(false)
    for (const [run, extra] of [[{}, { text: 'Vi' }], [{ status: 'done' }, {}], [{ status: 'waiting_input', question: 'Qual?' }, {}], [{ artifactIds: ['f1'] }, {}], [{ delegations: [] }, {}], [{}, { threadId: undefined }]] as [Partial<Run>, Partial<Message>][])
      expect(sameForCards(at({ steps: [step('a')] }), at({ steps: [step('a')], ...run }, extra)), JSON.stringify([run, extra])).toBe(false)
    // A reply that was cut can go on once it has work done: its steps count.
    expect(sameForCards(at({ status: 'failed', steps: [step('a')] }), at({ status: 'failed', steps: [step('a'), step('b')] }))).toBe(false)
    const now = at({ steps: [step('a')] })
    expect(sameForCards(now, { ...now, eng: [] })).toBe(false)
    expect(sameForCards(now, { dm: now['dm']!.slice(0, -1) })).toBe(false)
    expect(sameForCards({ eng: [], ...now }, { ...now, eng: [] })).toBe(false) // the order decides between cards of the same moment
  })

  it('titles drop mentions and Markdown, and stay short', () => {
    expect(titleOf('\n\n@lia   [veja](http://x) o `log`')).toBe('Veja o log')
    expect(titleOf('x'.repeat(300)).length).toBeLessThanOrEqual(60)
    expect(titleOf('qualquer coisa longa', 'Notas da versão 0.2.37')).toBe('Notas da versão 0.2.37')
  })

  it('a title skips greetings, the name it is addressed to and nudges, and keeps the first sentence', () => {
    expect(shortTitle('Otto, publique a v0.2.35 do Tucano (desktop), com o OK do Eduardo (dado às 08:44 de 16/11)')).toBe('Publique a v0.2.35 do Tucano (desktop), com o OK do…')
    expect(shortTitle('Quero o seguinte. Hoje a gente facilita a importação de quem vem do Open Bot.')).toBe('Hoje a gente facilita a importação de quem vem do Open Bot')
    expect(shortTitle('Bom dia! Revise o PR #531')).toBe('Revise o PR #531')
    expect(shortTitle('No projeto loja (~/dev/loja no meu computador) faltam três módulos: frete, cupons e relatório')).toBe('No projeto loja faltam três módulos: frete, cupons e…')
    expect(shortTitle('E aí?\nComo ficou o deploy do site?')).toBe('Como ficou o deploy do site?')
    expect(cleanTitle('Título: "Notas da versão."\n')).toBe('Notas da versão')
    expect(cleanTitle('Eu só gero títulos curtos para pedidos de trabalho, então não consigo')).toBe('') // a sentence, not a title
    expect(cleanTitle('Eu só gero títulos')).toBe('')
    expect(titledAlready('Revise o PR #531')).toBe(true)
    expect(titledAlready('Revise o PR #531\ne depois junte')).toBe(false)
  })
})

describe('one task, one card', () => {
  const split = (): { ask: Message; msgs: Message[]; d: (id: string, to: string, state: Delegation['state']) => Delegation; splitId: string } => {
    const ask = me('eng', 'Lançar a 0.2.35', NOW - 60 * MIN)
    const s = reply('eng', 'lia', NOW - 59 * MIN, { status: 'done', replyTo: ask.id, delegations: [{ id: 'd1', to: 'theo', conversationId: 'dados', rootId: 'root1' }, { id: 'd2', to: 'nina', conversationId: 'cont', rootId: 'root2' }] })
    const d = (id: string, to: string, state: Delegation['state']): Delegation => ({ id, from: 'lia', to, conversationId: to === 'theo' ? 'dados' : 'cont', rootId: id === 'd1' ? 'root1' : 'root2', originConversationId: 'eng', originMessageId: s.id, requestedBy: 'ana', text: to === 'theo' ? 'Revisar o commit' : 'Escrever o post', state, createdAt: NOW - 58 * MIN }) as Delegation
    return { ask, msgs: [ask, s], d, splitId: s.id }
  }

  it('a part that asks me puts the whole task in "Precisa de você", once, saying who asks', () => {
    const { msgs, d } = split()
    const theo = reply('dados', 'theo', NOW - 50 * MIN, { status: 'done', handed: 'd1' }, { threadId: 'root1', text: 'Revisado.' })
    const nina = reply('cont', 'nina', NOW - 40 * MIN, { status: 'waiting_input', handed: 'd2', question: 'Posto sem imagem?' }, { threadId: 'root2' })
    const cards = boardCards(input([...msgs, theo, nina], { delegations: [d('d1', 'theo', 'done'), d('d2', 'nina', 'open')], inbox: { approvals: [], questions: [{ id: nina.id } as Inbox['questions'][number]] } }), NOW)
    const tasks = tasksOf(cards)
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({ title: 'Lançar a 0.2.35', column: 'you' })
    expect(tasks[0]!.asking!.agentId).toBe('nina')
    expect(tasks[0]!.crew).toEqual([{ agentId: 'nina', state: 'you' }, { agentId: 'lia', state: 'waiting' }, { agentId: 'theo', state: 'done' }])
  })

  it('a task delivered still goes to "Precisa de você" while a part of it asks me', () => {
    const { msgs, d } = split()
    const nina = reply('cont', 'nina', NOW - 40 * MIN, { status: 'waiting_input', handed: 'd2', question: 'Posto sem imagem?' }, { threadId: 'root2' })
    const together = reply('eng', 'lia', NOW - 5 * MIN, { status: 'done' }, { text: 'Lançado.' })
    const tasks = tasksOf(boardCards(input([...msgs, nina, together], { delegations: [d('d1', 'theo', 'done'), d('d2', 'nina', 'open')], inbox: { approvals: [], questions: [{ id: nina.id } as Inbox['questions'][number]] } }), NOW))
    expect(tasks.map((t) => t.column)).toEqual(['you'])
  })

  // Theo's part and Nina's, which started after it, with the approval each waits on me for.
  const parts = (theoAsks: Approval | undefined, ninaAsks: Approval | undefined): ReturnType<typeof boardCards> => {
    const { msgs, d } = split()
    const inbox: Inbox = { approvals: [theoAsks, ninaAsks].filter((a) => a !== undefined), questions: [] }
    return boardCards(input([...msgs, partReply('theo', 'd1', NOW - 50 * MIN, theoAsks), partReply('nina', 'd2', NOW - 40 * MIN, ninaAsks)], { delegations: [d('d1', 'theo', 'open'), d('d2', 'nina', 'open')], inbox }), NOW)
  }

  it('asks what was asked first, whichever part started first', () => {
    expect(asked(tasksOf(parts(approval('theo', NOW - 10 * MIN), approval('nina', NOW - 20 * MIN))))).toStrictEqual(['nina'])
    expect(asked(tasksOf(parts(approval('theo', NOW - 20 * MIN), approval('nina', NOW - 10 * MIN))))).toStrictEqual(['theo'])
  })

  it.each([
    { came: { status: 'working' }, end: 'open', rests: 'doing' },
    { came: { status: 'done' }, end: 'done', rests: 'done' },
    { came: { status: 'failed', error: 'Sem rede' }, end: 'failed', rests: 'stuck' }
  ] as const)('goes on asking with a newer reply in the same part: $came.status', ({ came, end, rests }) => {
    const { msgs, d } = split()
    const waits = partReply('nina', 'd2', NOW - 40 * MIN, approval('nina', NOW - 10 * MIN))
    const theo = partReply('theo', 'd1', NOW - 50 * MIN, approval('theo', NOW - 5 * MIN))
    const newer = reply('cont', 'nina', NOW - MIN, { handed: 'd2', ...came }, { threadId: 'root2', text: 'Postado.' })
    const tasks = (approvals: Approval[], messages: Message[], page?: ReturnType<typeof tasksOf>): ReturnType<typeof tasksOf> =>
      tasksOf(boardCards(input([...msgs, ...messages], { delegations: [d('d1', 'theo', 'open'), d('d2', 'nina', messages.includes(newer) ? end : 'open')], inbox: { approvals, questions: [] } }), NOW), page)
    const both = [approval('theo', NOW - 5 * MIN), approval('nina', NOW - 10 * MIN)]
    const page = tasks(both, [theo, waits])
    expect(asked(page)).toStrictEqual(['nina'])
    const written = tasks(both, [theo, waits, newer], page)
    expect(asked(written)).toStrictEqual(['nina'])
    // Answered, the part is where its newer reply left it.
    const [after] = tasks(both.slice(0, 1), [theo, waits, newer], written)
    expect(asked([after!])).toStrictEqual(['theo'])
    expect(after!.family.find((c) => c.agentId === 'nina')).toMatchObject({ column: rests, last: { id: newer.id } })
  })

  it('goes on asking what the page shows while it waits on me, and then what waited longest', () => {
    const page = tasksOf(parts(undefined, approval('nina', NOW - 10 * MIN)))
    expect(asked(page)).toStrictEqual(['nina'])
    const both = tasksOf(parts(approval('theo', NOW - 20 * MIN), approval('nina', NOW - 10 * MIN)), page)
    expect(asked(both)).toStrictEqual(['nina'])
    expect(asked(tasksOf(parts(approval('theo', NOW - 20 * MIN), undefined), both))).toStrictEqual(['theo'])
    expect(asked(tasksOf(parts(undefined, undefined), both))).toStrictEqual([undefined])
  })

  it('asks next what a part open by itself shows, and only next', () => {
    const cards = parts(approval('theo', NOW - 20 * MIN), approval('nina', NOW - 10 * MIN))
    const nina = cards.find((c) => c.agentId === 'nina')
    expect(asked(tasksOf(cards, [], nina))).toStrictEqual(['nina'])
    expect(asked(tasksOf(cards, tasksOf(cards), nina))).toStrictEqual(['theo'])
  })

  it('a part open by itself goes on asking what it shows once its task leaves the board', () => {
    const { msgs, d } = split()
    const nina = partReply('nina', 'd2', NOW - 40 * MIN, approval('nina', NOW - 10 * MIN))
    // Nina handed a part of hers to Theo, who asked before her.
    const theo = partReply('theo', 'd3', NOW - 30 * MIN, approval('theo', NOW - 20 * MIN))
    const delegations = [d('d2', 'nina', 'open'), { ...d('d3', 'theo', 'open'), originMessageId: nina.id }]
    const cards = (messages: Message[]): ReturnType<typeof boardCards> =>
      boardCards(input(messages, { delegations, inbox: { approvals: [approval('nina', NOW - 10 * MIN), approval('theo', NOW - 20 * MIN)], questions: [] } }), NOW)
    const whole = cards([...msgs, nina, theo])
    const page = tasksOf(whole)
    const opened = whole.find((c) => c.agentId === 'nina')
    expect(asked(page)).toStrictEqual(['theo'])
    expect(asked(tasksOf(whole, page, opened))).toStrictEqual(['theo'])
    expect(asked(tasksOf(cards([nina, theo]), page, opened))).toStrictEqual(['nina'])
  })

  it('a part that asks again once answered waits its turn', () => {
    const page = tasksOf(parts(approval('theo', NOW - 20 * MIN), approval('nina', NOW - 10 * MIN)))
    expect(asked(page)).toStrictEqual(['theo'])
    expect(asked(tasksOf(parts(approval('theo again', NOW - 5 * MIN), approval('nina', NOW - 10 * MIN)), page))).toStrictEqual(['nina'])
  })

  it('is where what its part asks puts it, and not when it was requested', () => {
    const { msgs, d } = split()
    const alone = me('dm', 'Arrumar a sala', NOW - 30 * MIN)
    const waits = reply('dm', 'theo', NOW - 29 * MIN, { replyTo: alone.id, status: 'waiting_approval', approvalId: 'alone' })
    // `nina`: for how many minutes her part has waited on me.
    const tasks = (nina?: number, before?: ReturnType<typeof tasksOf>): ReturnType<typeof tasksOf> => {
      const hers = nina === undefined ? undefined : approval('nina', NOW - nina * MIN)
      const inbox: Inbox = { approvals: [approval('alone', NOW - 20 * MIN), ...(hers ? [hers] : [])], questions: [] }
      return tasksOf(boardCards(input([...msgs, partReply('nina', 'd2', NOW - 40 * MIN, hers), alone, waits], { delegations: [d('d2', 'nina', 'open')], inbox }), NOW), before)
    }
    expect(asked(tasks(5))).toStrictEqual(['alone', 'nina'])
    expect(asked(tasks(25))).toStrictEqual(['nina', 'alone'])
    // It was at work, and its part comes to ask.
    const page = tasks()
    expect(asked(page)).toStrictEqual(['alone', undefined])
    expect(asked(tasks(5, page))).toStrictEqual(['alone', 'nina'])
    expect(asked(tasks(25, page))).toStrictEqual(['alone', 'nina'])
  })

  // Nina's part, with two replies that wait on someone: one above the other in the conversation.
  describe.each(['approval', 'question'] as const)('two replies of one part that wait: %s', (kind) => {
    const { msgs, d } = split()
    const waits = (id: string, at: number): Message => ({
      ...reply('cont', 'nina', at, { handed: 'd2', ...(kind === 'approval' ? { status: 'waiting_approval', approvalId: id } : { status: 'waiting_input', question: 'Posto?' }) }, { threadId: 'root2' }),
      id
    })
    const replies = [waits('above', NOW - 50 * MIN), waits('below', NOW - 40 * MIN)]
    // `mine`: when each one that waits on me was asked. The other waits on someone else.
    const cards = (mine: Record<string, number>, shown?: ReturnType<typeof boardCards>): ReturnType<typeof boardCards> => {
      const all = Object.entries(mine)
      const inbox: Inbox = kind === 'approval' ? { approvals: all.map((a) => approval(...a)), questions: [] } : { approvals: [], questions: all.map((q) => question(...q)) }
      return boardCards(input([...msgs, ...replies], { delegations: [d('d2', 'nina', 'open')], inbox }), NOW, shown)
    }
    const only = (id: string): unknown[] => [{ ask: id, reply: id, state: kind }]

    it.each([{ asked: 'before', at: NOW - 20 * MIN }, { asked: 'after', at: NOW - 5 * MIN }])('go on asking what is shown when the one above, asked $asked it, comes to me', ({ at }) => {
      const page = cards({ below: NOW - 10 * MIN })
      expect(asks(page)).toStrictEqual(only('below'))
      const both = cards({ above: at, below: NOW - 10 * MIN }, page)
      expect(asks(both)).toStrictEqual(only('below'))
      expect(asks(cards({ above: at }, both))).toStrictEqual(only('above'))
      expect(asks(cards({}, both))).toStrictEqual([])
    })

    it('ask what was asked first when nothing is shown, wherever it is in the conversation', () => {
      expect(asks(cards({ above: NOW - 10 * MIN, below: NOW - 20 * MIN }))).toStrictEqual(only('below'))
      expect(asks(cards({ above: NOW - 20 * MIN, below: NOW - 10 * MIN }))).toStrictEqual(only('above'))
    })
  })

  it('while the parts run, the task is in Fazendo and its crew is who is on it now', () => {
    const { msgs, d } = split()
    const theo = reply('dados', 'theo', NOW - 50 * MIN, { status: 'working', handed: 'd1' }, { threadId: 'root1' })
    const tasks = tasksOf(boardCards(input([...msgs, theo], { delegations: [d('d1', 'theo', 'open'), d('d2', 'nina', 'open')] }), NOW))
    expect(tasks).toHaveLength(1)
    expect(tasks[0]!.column).toBe('doing')
    expect(tasks[0]!.crew[0]).toEqual({ agentId: 'theo', state: 'working' })
  })

  it('its story: who asked, who split it, each part, in order', () => {
    const { msgs, d } = split()
    const theo = reply('dados', 'theo', NOW - 50 * MIN, { status: 'done', handed: 'd1' }, { threadId: 'root1', text: 'Revisado.' })
    const [task] = tasksOf(boardCards(input([...msgs, theo], { delegations: [d('d1', 'theo', 'done'), d('d2', 'nina', 'open')] }), NOW))
    expect(storyOf(task!).map((b) => [b.kind, b.agentId ?? b.by?.name, b.state])).toEqual([
      ['asked', 'Você', 'waiting'],
      ['split', 'lia', 'done'],
      ['part', 'theo', 'done'],
      ['part', 'nina', 'waiting']
    ])
  })

  it('does not show delivery for a blank handoff with a cancelled part', () => {
    const { msgs, d } = split()
    const [task] = tasksOf(boardCards(input(msgs, { delegations: [d('d1', 'theo', 'cancelled'), d('d2', 'nina', 'done')] }), NOW))
    expect(task).toMatchObject({ column: 'done', state: 'stopped' })
    expect(storyOf(task!).some((b) => b.kind === 'delivered')).toBe(false)
  })
})

// "Precisa de você", from top to bottom.
describe('the order of what waits on me', () => {
  // A request in the DM, made `asked` minutes ago. It has waited on me for `waits` minutes; without that, the agent is on it.
  interface Work { id: string; asked: number; waits: number | undefined; kind: 'approval' | 'question' }
  const request = (w: Work): Message => ({ ...me('dm', `Do ${w.id}`, NOW - w.asked * MIN), id: w.id })
  const SERVERS = [
    {
      server: 'PostgreSQL',
      board: (work: Work[]): BoardInput =>
        input(work.map(request), {
          boardReplies: work.map(({ id, waits, kind }) => ({
            conversationId: 'dm', requestId: id, agentId: 'lia', answerId: null, picked: null, threadId: null,
            status: waits === undefined ? 'running' : 'done', finishedAt: waits === undefined ? null : NOW - waits * MIN,
            approvalUntil: waits !== undefined && kind === 'approval' ? NOW + 60 * MIN : null,
            questionUntil: waits !== undefined && kind === 'question' ? NOW + 5 * MIN : null
          }))
        })
    },
    {
      server: 'SQLite',
      board: (work: Work[]): BoardInput => {
        const waiting = (kind: Work['kind']): [string, number][] => work.flatMap((w) => (w.kind === kind && w.waits !== undefined ? [[`r-${w.id}`, NOW - w.waits * MIN]] : []))
        const status = (w: Work): Run['status'] => {
          if (w.waits === undefined) {
            return 'working'
          }
          return w.kind === 'approval' ? 'waiting_approval' : 'waiting_input'
        }
        return input(
          work.flatMap((w) => [request(w), { ...reply('dm', 'lia', NOW - w.asked * MIN + 1, { replyTo: w.id, status: status(w), approvalId: `r-${w.id}` }), id: `r-${w.id}` }]),
          { inbox: { approvals: waiting('approval').map((a) => approval(...a)), questions: waiting('question').map((q) => question(...q)) } }
        )
      }
    }
  ]
  const KINDS = [
    { what: 'approvals', old: 'approval', young: 'approval' },
    { what: 'questions', old: 'question', young: 'question' },
    { what: 'a question and an approval', old: 'question', young: 'approval' },
    { what: 'an approval and a question', old: 'approval', young: 'question' }
  ] as const

  describe.each(SERVERS.flatMap((s) => KINDS.map((k) => ({ ...s, ...k }))))('$what on $server', ({ board, old, young }) => {
    // Three requests, made in this order: old, middle, young. Each number is for how long it has waited on me.
    const page = (waits: { old?: number; middle?: number; young?: number }, before?: ReturnType<typeof tasksOf>): ReturnType<typeof tasksOf> =>
      tasksOf(boardCards(board([{ id: 'old', asked: 50, waits: waits.old, kind: old }, { id: 'middle', asked: 45, waits: waits.middle, kind: old }, { id: 'young', asked: 40, waits: waits.young, kind: young }]), NOW), before)

    it('is, on a page that just opened, by how long each has waited, and not by when it was requested', () => {
      expect(inColumn(page({ old: 5, young: 20 }), 'you')).toStrictEqual(['young', 'old'])
      expect(inColumn(page({ old: 20, young: 5 }), 'you')).toStrictEqual(['old', 'young'])
      expect(inColumn(page({ old: 5, middle: 1, young: 20 }), 'you')).toStrictEqual(['young', 'old', 'middle'])
    })

    it('has at the end the one that comes, also when what it asks is older', () => {
      const first = page({ middle: 20 })
      expect(inColumn(first, 'you')).toStrictEqual(['middle'])
      expect(inColumn(first, 'doing')).toStrictEqual(['young', 'old'])
      expect(inColumn(page({ old: 5, middle: 20 }, first), 'you')).toStrictEqual(['middle', 'old'])
      expect(inColumn(page({ old: 30, middle: 20 }, first), 'you')).toStrictEqual(['middle', 'old'])
    })

    it('has the ones that come together by how long each has waited', () => {
      expect(inColumn(page({ old: 5, middle: 25, young: 20 }, page({ young: 20 })), 'you')).toStrictEqual(['young', 'middle', 'old'])
    })

    it('stays for the others when one is answered, which is at the end if it asks again', () => {
      const all = page({ old: 30, middle: 25, young: 20 }, page({ middle: 25, young: 20 }, page({ young: 20 })))
      expect(inColumn(all, 'you')).toStrictEqual(['young', 'middle', 'old'])
      const answered = page({ old: 30, middle: 25 }, all)
      expect(inColumn(answered, 'you')).toStrictEqual(['middle', 'old'])
      expect(inColumn(page({ old: 30, middle: 25, young: 1 }, answered), 'you')).toStrictEqual(['middle', 'old', 'young'])
    })
  })
})

// Every column, from top to bottom, with cards in the others too.
describe('the order within each column', () => {
  // A request in a conversation of its own. `ended`: when it was done, stopped or came to wait on me. One still in
  // "doing" has none on the board. Both in minutes.
  interface Work { id: string; column: Column; asked: number; ended: number }
  const request = (w: Work): Message => ({ ...me(`c-${w.id}`, `Do ${w.id}`, time(w.asked)), id: w.id })
  const SERVERS = [
    {
      server: 'PostgreSQL',
      board: (work: Work[]): BoardInput =>
        input(work.map(request), {
          boardReplies: work.map(({ id, column, ended }) => ({
            conversationId: `c-${id}`, requestId: id, agentId: 'lia', answerId: null, picked: null, threadId: null,
            status: ({ doing: 'running', you: 'done', done: 'done', stuck: 'failed' } as const)[column],
            finishedAt: column === 'doing' ? null : time(ended), approvalUntil: column === 'you' ? NOW + 60 * MIN : null, questionUntil: null
          }))
        })
    },
    {
      server: 'SQLite',
      board: (work: Work[]): BoardInput => {
        const status = { doing: 'working', you: 'waiting_approval', done: 'done', stuck: 'failed' } as const
        const answer = (w: Work): Message => reply(`c-${w.id}`, 'lia', time(w.asked), { replyTo: w.id, status: status[w.column], approvalId: w.id, endedAt: w.column === 'doing' ? undefined : time(w.ended) }, { text: 'Ok.' })
        return input(work.flatMap((w) => [request(w), answer(w)]), { inbox: { approvals: work.flatMap((w) => (w.column === 'you' ? [approval(w.id, time(w.ended))] : [])), questions: [] } })
      }
    }
  ]

  const inEveryOrder = (work: Work[]): Work[][] => (work.length < 2 ? [work] : work.flatMap((w) => inEveryOrder(work.filter((x) => x !== w)).map((rest) => [w, ...rest])))

  describe.each(SERVERS)('on $server', ({ board }) => {
    it.each(['done', 'stuck'] as const)('has first in "%s" what ended last, whatever order the cards come in', (column) => {
      const work: Work[] = [
        { id: 'late', column, asked: 21, ended: 52 },
        { id: 'at work', column: 'doing', asked: 23, ended: 0 },
        { id: 'early', column, asked: 19, ended: 21 }
      ]
      expect(new Set(inEveryOrder(work).map((w) => columnOf(board(w), column).join(' ')))).toStrictEqual(new Set(['late early']))
    })

    it('has first in "doing" what was asked last, whatever order the cards come in', () => {
      const work: Work[] = [
        { id: 'done 1', column: 'done', asked: 10, ended: 90 },
        { id: 'old', column: 'doing', asked: 20, ended: 0 },
        { id: 'done 2', column: 'done', asked: 40, ended: 80 },
        { id: 'done 3', column: 'done', asked: 5, ended: 70 },
        { id: 'new', column: 'doing', asked: 30, ended: 0 }
      ]
      expect(new Set(inEveryOrder(work).map((w) => columnOf(board(w), 'doing').join(' ')))).toStrictEqual(new Set(['new old']))
    })

    it('is right with any mix of columns, and two of the same time stay as they came', () => {
      // The same boards on every run: each number follows from the one before.
      let last = 1104
      const draw = (below: number): number => {
        last = (last * 48_271) % 2_147_483_647
        return last % below
      }
      const columns: Column[] = ['doing', 'you', 'done', 'stuck']
      const first: Record<Column, (x: Work, y: Work) => number> = {
        doing: (x, y) => y.asked - x.asked,
        you: (x, y) => x.ended - y.ended || x.asked - y.asked,
        done: (x, y) => y.ended - x.ended,
        stuck: (x, y) => y.ended - x.ended
      }
      for (let i = 0; i < 300; i += 1) {
        const work = Array.from({ length: 2 + draw(11) }, (_, k): Work => {
          const start = draw(40)
          return { id: `${i}-${k}`, column: columns[draw(4)]!, asked: start, ended: start + 1 + draw(40) }
        })
        const cards = board(work)
        for (const column of columns) {
          const right = work.filter((w) => w.column === column).toSorted(first[column])
          expect({ work, column, shown: columnOf(cards, column) }).toStrictEqual({ work, column, shown: right.map((w) => w.id) })
        }
      }
    })
  })
})

describe('titles that say nothing', () => {
  it('a nudge alone keeps its words', () => {
    expect(shortTitle('E aí?')).toBe('E aí?')
    expect(shortTitle('Oi')).toBe('Oi')
  })
})
