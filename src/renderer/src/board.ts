// The board (Quadro): every agent's work as cards, read off what the conversations already have.
// A card is one request: what someone asked (a person's message, a routine, an agent handing a part on),
// with every reply that worked on it: the one that asked a question and the one after the answer, the one
// that split it among the team and the one that put the parts together. Nothing is kept for it: it's
// the messages, the requests handed on (delegations) and what waits on me (the inbox), as they are now.
import type { BoardReplyProgress } from '../../shared/agents'
import { L } from '../../shared/lang'
import { isTeam, type Agent, type Delegation, type Inbox, type Message, type Run } from '../../shared/types'
import { canContinue, stillWaits } from '../../shared/run-progress'
import { doingNowText } from '../../shared/step-view'
import { isNextSteps, questionsOf } from '../../shared/questions'
import { shortTitle } from '../../shared/titles'

export type Column = 'doing' | 'you' | 'done' | 'stuck'
export type CardState =
  | 'working' // an agent is on it
  | 'parts' // its agent split it and waits on the parts
  | 'asked-up' // a part whose agent asked the one that handed it something
  | 'other' // waits on someone else (their approval, their answer)
  | 'approval' // waits on my approval
  | 'question' // waits on my answer
  | 'done'
  | 'stopped'
  | 'failed'
  | 'paused' // stopped at its budget: it can go on

export interface Asker {
  kind: 'me' | 'person' | 'routine' | 'agent'
  id?: string
  name: string
}

export interface BoardCard {
  id: string
  agentId: string
  title: string
  by: Asker
  conversationId: string
  threadId?: string // where it goes on: the thread its replies are in
  requestId?: string // the message that asked
  replies: Message[] // oldest first
  last?: Message // the reply that waits on me, or the latest (none yet: a part just handed on)
  column: Column
  state: CardState
  waitingOn?: string // who it waits on, when it's someone else
  at: number // when it was asked
  endedAt?: number // when it came to rest (done, stopped, failed)
  parent?: string // the card that handed it on
  parts: string[] // the cards it handed on, in order
  delegation?: Delegation // a part: the request it works on
  // The approval or the question it waits on me for. None on PostgreSQL.
  ask?: Pick<Inbox['approvals'][number], 'id' | 'createdAt'>
  // When what it waits on me for was asked. Only in "you".
  waitsSince?: number
}

export interface BoardInput {
  boardReplies?: BoardReplyProgress[]
  you: string
  agents: Agent[]
  messages: Record<string, Message[]>
  delegations: Delegation[]
  inbox: Inbox
  name: (personId: string) => string
}

const OPEN = new Set<Run['status']>(['working', 'waiting_input', 'waiting_approval'])
const asked = (m: Message): boolean => !!(m.run?.question || m.run?.questions?.length)
const place = (m: Pick<Message, 'conversationId' | 'threadId'>): string => `${m.conversationId}|${m.threadId ?? ''}`

// A request as a card's title: the short one made for it (src/core/titles.ts), else a few of its own words.
export const titleOf = (text: string, made?: string): string => made || shortTitle(text)

// The start of the day `now` is in, where the board's "done" begins.
const dayStart = (now: number): number => {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}
// Where that day ends: midnight by the calendar. On a day the clocks change, that isn't 24 hours after its start.
export const dayEnd = (now: number): number => new Date(now).setHours(24, 0, 0, 0)

// `shown`: the cards whose request is on the page. It stays while it waits on me, even if another reply of the
// same card comes to ask me something older meanwhile: what I answer is what I read.
export function boardCards(input: BoardInput, now = Date.now(), shown: BoardCard[] = []): BoardCard[] {
  const { you, agents, messages, inbox, name } = input
  const read = new Set(shown.flatMap((c) => c.ask?.id ?? []))
  // Someone else's private hand-off (an agent going on in its DM with them) is none of my work: no card for it.
  const delegations = input.delegations.filter((d) => !d.private || d.requestedBy === you)
  const team = new Map(agents.filter(isTeam).map((a) => [a.id, a]))
  const byId = new Map<string, Message>()
  for (const list of Object.values(messages)) for (const m of list) byId.set(m.id, m)
  const askOf = ({ id, run }: Message): BoardCard['ask'] => {
    if (run?.status === 'waiting_input') {
      return inbox.questions.find((q) => q.id === id)
    }
    return run?.status === 'waiting_approval' ? inbox.approvals.find((a) => a.id === run.approvalId) : undefined
  }
  const agentAsker = (id: string): Asker => ({ kind: 'agent', id, name: agents.find((a) => a.id === id)?.name ?? L('ui.board.agent') })

  const asker = (m: Message | undefined): Asker => {
    if (!m) return { kind: 'person', name: L('ui.board.someone') }
    if (m.author.kind === 'routine') return { kind: 'routine', id: m.author.id, name: m.routine?.name ?? L('ui.board.routine') }
    if (m.author.kind === 'agent') return agentAsker(m.author.id)
    if (m.author.kind === 'person') return m.author.id === you ? { kind: 'me', id: you, name: L('ui.board.you') } : { kind: 'person', id: m.author.id, name: name(m.author.id) }
    return { kind: 'person', name: L('ui.board.tucano') }
  }

  type Draft = Omit<BoardCard, 'column' | 'state' | 'last' | 'parts' | 'endedAt'>
  const cards = new Map<string, Draft>()
  const cardOf = new Map<string, string>() // a reply's id → its card
  const byRequest = new Map<string, string>() // the message that asked (or opened the thread) → its card
  const answers = new Map<string, string>() // a person's message that answered a question → that question's card
  const splitter = new Map<string, string>() // agent|place → the card whose reply there split work on
  const lastAgent = new Map<string, Message>() // place → the latest agent message there
  const routineWaiting = new Map<string, Message>() // conversation → a routine message no reply took yet
  const delegationOf = new Map(delegations.map((d) => [d.id, d]))

  const open = (key: string, d: Draft): string => {
    if (!cards.has(key)) cards.set(key, d)
    if (d.requestId) byRequest.set(d.requestId, key)
    return key
  }

  for (const list of Object.values(messages)) {
    for (const m of list) {
      if (m.author.kind === 'routine' && !m.threadId) routineWaiting.set(m.conversationId, m)
      if (m.author.kind === 'person') {
        const before = lastAgent.get(place(m))
        const k = before && cardOf.get(before.id)
        // What a person writes right after an agent asked there is the answer: the reply to it goes on the same card.
        // After a next-steps card, only what was sent from that card: anything else is new work.
        if (k && (questionsOf(before.run).some(isNextSteps) ? before.run?.answerMessage === m.id : asked(before))) answers.set(m.id, k)
      }
      if (m.author.kind !== 'agent' || !m.run) continue
      // What opens a part in its agent's channel, an answer given there in the asker's name, what brings
      // a part back: notes about handed work, not work of their own.
      if (m.run.delegation && !m.run.handed) continue
      lastAgent.set(place(m), m)
      if (!team.has(m.author.id)) continue
      const run = m.run
      let key: string | undefined
      if (run.handed) {
        const d = delegationOf.get(run.handed)
        const root = byId.get(d?.rootId ?? '')
        key = open(`d:${run.handed}`, {
          id: `d:${run.handed}`,
          agentId: m.author.id,
          title: titleOf(d?.text ?? root?.text ?? m.text, root?.title),
          by: d ? agentAsker(d.from) : asker(root),
          conversationId: m.conversationId,
          ...(m.threadId ? { threadId: m.threadId } : {}),
          ...(d?.rootId ? { requestId: d.rootId } : {}),
          replies: [],
          at: d?.createdAt ?? m.at,
          ...(d ? { delegation: d } : {})
        })
      } else if (m.threadId && byRequest.has(m.threadId)) key = byRequest.get(m.threadId)
      else if (run.replyTo) {
        const p = byId.get(run.replyTo)
        if (p?.threadId && byRequest.has(p.threadId)) key = byRequest.get(p.threadId)
        else if (answers.has(run.replyTo)) key = answers.get(run.replyTo)
        else
          key = open(`m:${run.replyTo}`, {
            id: `m:${run.replyTo}`,
            agentId: m.author.id,
            title: titleOf(p?.text ?? m.text, p?.title) || L('ui.board.request'),
            by: asker(p),
            conversationId: m.conversationId,
            ...(m.threadId ? { threadId: m.threadId } : {}),
            requestId: run.replyTo,
            replies: [],
            at: p?.at ?? m.at
          })
      } else {
        const r = !m.threadId ? routineWaiting.get(m.conversationId) : undefined
        const follow = splitter.get(`${m.author.id}|${place(m)}`)
        if (r && (!follow || (cards.get(follow)?.at ?? 0) < r.at)) {
          routineWaiting.delete(m.conversationId)
          key = open(`m:${r.id}`, { id: `m:${r.id}`, agentId: m.author.id, title: titleOf(r.routine?.name ?? r.text) || L('ui.board.routine'), by: asker(r), conversationId: m.conversationId, requestId: r.id, replies: [], at: r.at })
        } else if (follow) key = follow
        else key = open(`m:${m.id}`, { id: `m:${m.id}`, agentId: m.author.id, title: titleOf(m.text) || L('ui.board.agentsWork'), by: asker(m), conversationId: m.conversationId, ...(m.threadId ? { threadId: m.threadId } : {}), replies: [], at: m.at })
      }
      if (!key) continue
      const card = cards.get(key)!
      card.replies.push(m)
      if (!card.threadId && m.threadId) card.threadId = m.threadId
      cardOf.set(m.id, key)
      if (run.delegations?.length) splitter.set(`${m.author.id}|${place(m)}`, key)
    }
  }

  // Parts handed on that no reply has taken yet: a card already, worked on soon.
  for (const d of delegations) {
    const key = `d:${d.id}`
    if (cards.has(key) || !team.has(d.to) || !cardOf.has(d.originMessageId)) continue
    cards.set(key, { id: key, agentId: d.to, title: titleOf(d.text, byId.get(d.rootId)?.title), by: agentAsker(d.from), conversationId: d.conversationId, threadId: d.threadId ?? d.rootId, requestId: d.rootId, replies: [], at: d.createdAt, delegation: d })
  }

  // Who handed what: a part's parent is the card of the reply that asked for it.
  const parts = new Map<string, string[]>()
  const parentOf = new Map<string, string>()
  for (const d of delegations) {
    const child = `d:${d.id}`
    const parent = cardOf.get(d.originMessageId)
    if (!cards.has(child) || !parent || parent === child) continue
    parentOf.set(child, parent)
    parts.set(parent, [...(parts.get(parent) ?? []), child])
  }

  const out: BoardCard[] = []
  const start = dayStart(now)
  for (const draft of cards.values()) {
    // A reply that waits on me goes on asking whatever came after it there: someone wrote to the agent, a part came back.
    // With more than one, it's the one the page shows, else what was asked first, wherever it is in the conversation.
    const waiting = draft.replies
      .flatMap((reply) => {
        const ask = askOf(reply)
        return ask ? [{ reply, ask }] : []
      })
      .toSorted((a, b) => a.ask.createdAt - b.ask.createdAt)
    const waits = waiting.find((w) => read.has(w.ask.id)) ?? waiting[0]
    const ask = waits?.ask
    const last = waits?.reply ?? draft.replies.at(-1)
    const run = last?.run
    const d = draft.delegation
    const kids = parts.get(draft.id) ?? []
    const openKids = kids.filter((k) => {
      const kd = cards.get(k)?.delegation
      return kd ? (delegationOf.get(kd.id)?.state ?? kd.state) === 'open' : false
    })
    let column: Column = 'doing'
    let state: CardState = 'working'
    let waitingOn: string | undefined
    if (ask) [column, state] = ['you', run?.status === 'waiting_approval' ? 'approval' : 'question']
    else if (d && d.state !== 'open') [column, state] = d.state === 'done' ? ['done', 'done'] : d.state === 'failed' ? ['stuck', 'failed'] : ['done', 'stopped']
    else if (!run || run.status === 'working') state = 'working'
    else if (run.status === 'waiting_approval') [state, waitingOn] = ['other', L('ui.board.waitingForApproval')]
    else if (run.status === 'waiting_input') {
      if (d?.asking === last!.id) [state, waitingOn] = ['asked-up', team.get(d.from)?.name ?? '']
      else [state, waitingOn] = ['other', run.askedTo ? name(run.askedTo) : L('ui.board.answer')]
    } else if (openKids.length) state = 'parts'
    else if (stillWaits(run)) [column, state] = ['doing', 'working']
    else if (run.status === 'done') [column, state] = ['done', 'done']
    else if (run.status === 'stopped') [column, state] = ['done', 'stopped']
    else if (run.status === 'paused' || canContinue(run)) [column, state] = ['stuck', 'paused']
    else [column, state] = ['stuck', 'failed']
    const resting = column === 'done' || column === 'stuck'
    const endedAt = resting ? (d?.endedAt ?? run?.endedAt ?? last?.at ?? draft.at) : undefined
    if (resting && endedAt! < start) continue
    // A reply that said nothing and did nothing (an answer to its team's question, a hand-off alone) isn't work to show.
    if (column === 'done' && !d && draft.replies.every((r) => !r.text.trim() && !r.run?.steps.length) && !kids.length) continue
    out.push({ ...draft, column, state, ...(last ? { last } : {}), parts: kids, ...(ask ? { ask, waitsSince: ask.createdAt } : {}), ...(endedAt ? { endedAt } : {}), ...(waitingOn ? { waitingOn } : {}), ...(parentOf.has(draft.id) ? { parent: parentOf.get(draft.id) } : {}) })
  }
  // The server tracks replies separately from messages. A card exists only while its
  // request and agent are still visible. Open the reply thread when the agent answered in one.
  for (const r of input.boardReplies ?? []) {
    const m = byId.get(r.requestId)
    if (!m || m.conversationId !== r.conversationId || m.author.kind !== 'person' || m.author.id !== you || !team.has(r.agentId)) continue
    // An agent nobody mentioned has no work here until it answers.
    if (r.picked && r.answerId === null) {
      continue
    }
    const answer = r.answerId ? byId.get(r.answerId) : undefined
    const last = answer?.conversationId === m.conversationId ? answer : undefined
    let column: Column = 'doing'
    let state: CardState = 'working'
    if (r.approvalUntil && r.approvalUntil > now) [column, state] = ['you', 'approval']
    else if (r.questionUntil && r.questionUntil > now) [column, state] = ['you', 'question']
    else if (r.status === 'cancelled') [column, state] = ['done', 'stopped']
    else if (r.status === 'done') [column, state] = ['done', 'done']
    else if (r.status === 'failed' || r.status === 'refused') [column, state] = ['stuck', 'failed']
    // What it waits on me for was asked by its answer, so it waits since it ended.
    const finishedAt = r.finishedAt ?? last?.at ?? m.at
    const endedAt = column === 'done' || column === 'stuck' ? finishedAt : undefined
    if (endedAt !== undefined && endedAt < start) continue
    out.push({
      id: `reply:${m.id}:${r.agentId}`, agentId: r.agentId, conversationId: m.conversationId, requestId: m.id,
      ...(r.threadId ? { threadId: r.threadId } : {}),
      by: asker(m), title: m.deletedAt === undefined ? titleOf(m.text) : L('ui.ownMessage.deleted'), at: m.at, column, state, parts: [],
      replies: last ? [last] : [], ...(last ? { last } : {}), ...(endedAt !== undefined ? { endedAt } : {}), ...(column === 'you' ? { waitsSince: finishedAt } : {})
    })
  }
  // A part whose parent didn't make it in (older than the board's day): it stands alone.
  const kept = new Set(out.map((c) => c.id))
  for (const c of out) {
    if (c.parent && !kept.has(c.parent)) delete c.parent
    c.parts = c.parts.filter((p) => kept.has(p))
  }
  return out.sort(order)
}

// Two cards of different columns go by the column alone: each column has a time of its own, and one at work has no end.
// Which column comes first shows nowhere: every reader takes one column at a time.
const PLACE: Record<Column, number> = { doing: 0, you: 1, done: 2, stuck: 3 }

// Within a column: what waits on me by when it was requested, until tasksOf puts it by how long it waits; the rest, newest first.
function order(a: BoardCard, b: BoardCard): number {
  if (a.column !== b.column) {
    return PLACE[a.column] - PLACE[b.column]
  }
  if (a.column === 'you') return a.at - b.at
  if (a.column === 'done' || a.column === 'stuck') return (b.endedAt ?? 0) - (a.endedAt ?? 0)
  return b.at - a.at
}

// Of the steps a reply at work takes, a card reads only whether there are any (one that said and did nothing isn't
// shown, above). Everything else in the message is compared as it is: whatever changes there may change a card.
const besidesSteps = (m: Message): string => JSON.stringify({ ...m, run: { ...m.run, steps: !!m.run?.steps.length } })
const sameOnCard = (a: Message, b: Message): boolean => a === b || (a.run?.status === 'working' && b.run?.status === 'working' && besidesSteps(a) === besidesSteps(b))

// Whether two moments of the messages make the same cards: between them, replies at work only took more steps.
export function sameForCards(a: BoardInput['messages'], b: BoardInput['messages']): boolean {
  if (a === b) return true
  const before = Object.keys(a)
  const ids = Object.keys(b)
  return ids.length === before.length && ids.every((id, i) => {
    const was = a[id]
    const now = b[id]!
    return before[i] === id && (was === now || (was!.length === now.length && now.every((m, k) => sameOnCard(was![k]!, m))))
  })
}

// The steps of a card, across its replies: what it did, in order.
export const stepsOf = (c: BoardCard): (Run['steps'][number] & { replyId: string })[] => c.replies.flatMap((r) => (r.run?.steps ?? []).map((s) => ({ ...s, replyId: r.id })))

// What it cost: the time from the ask to the end (or now), and the tokens of every reply.
export function costOf(c: BoardCard, now = Date.now()): { ms: number; tokens: number } {
  const first = c.replies[0]?.at ?? c.at
  const ms = Math.max(0, (c.endedAt ?? (OPEN.has(c.last?.run?.status ?? 'working') ? now : (c.last?.run?.endedAt ?? now))) - first)
  const tokens = c.replies.reduce((n, r) => n + (r.run?.receipt ? r.run.receipt.inputTokens + r.run.receipt.outputTokens : 0), 0)
  return { ms, tokens }
}

// The words of the last thing a reply is doing ("Rodando os testes"), while it works.
export function runStep(run: Run | undefined): string | undefined {
  if (run?.status !== 'working') return undefined
  return doingNowText(run.steps) ?? L('ui.board.thinking')
}

// The same, for a card's agent.
export const liveStep = (c: BoardCard): string | undefined => runStep(c.last?.run)

// The family of a card: the request and every part of it (for the hover that lights them up).
export function familyOf(cards: BoardCard[], id: string): Set<string> {
  const byId = new Map(cards.map((c) => [c.id, c]))
  let root = byId.get(id)
  for (let i = 0; root?.parent && i < 5; i++) root = byId.get(root.parent) ?? root
  const out = new Set<string>()
  const walk = (c: BoardCard | undefined): void => {
    if (!c || out.has(c.id)) return
    out.add(c.id)
    for (const p of c.parts) walk(byId.get(p))
  }
  walk(root)
  return out
}

// ---------- one task, one card ----------

// Someone on a task: the agents of its parts (and its own), each with where their part stands.
export type CrewState = 'working' | 'you' | 'waiting' | 'done' | 'stuck'
export interface CrewMember {
  agentId: string
  state: CrewState
}
export interface BoardTask extends BoardCard {
  crew: CrewMember[] // who has worked on it, the ones on it now first
  asking?: BoardCard // the card in it that waits on me (it may be a part, deep down)
  family: BoardCard[] // the request and every part, in the order they were asked
}

const longestWait = (a: BoardCard, b: BoardCard): number => (a.waitsSince ?? a.at) - (b.waitsSince ?? b.at)

const URGENT: Record<CrewState, number> = { you: 0, working: 1, waiting: 2, stuck: 3, done: 4 }
// A part handed on that nobody has taken yet waits in line: it isn't being worked on.
const crewState = (c: BoardCard): CrewState =>
  c.column === 'you' ? 'you' : c.column === 'done' ? 'done' : c.column === 'stuck' ? 'stuck' : c.state === 'working' && c.replies.length ? 'working' : 'waiting'

// The board's cards as tasks: a request split among agents is ONE card, whatever view and however deep
// the parts go. It stands where its most urgent part does: anything in it waiting on me puts it in
// "Precisa de você"; otherwise it's where the request itself is. Counting tasks, every view agrees.
// With more than one part waiting on me, it asks what was asked first: what a part asks later waits its turn.
// `before`: the tasks as the page shows them. What one of them asks stays while it waits on me, even if something
// older comes to me meanwhile (a question someone else let pass): what I answer is what I read.
// For the same reason a task in "Precisa de você" keeps its place while it's there, and one that comes goes below, however
// old what it asks. With nothing on the page yet, what was asked first is first.
// `opened`: a part open by itself beside the board. Its request is on the page too, so it's the next of its task, and
// the first once the part stands alone here (its task left the board): the card open beside it shows that one.
export function tasksOf(cards: BoardCard[], before: BoardTask[] = [], opened?: BoardCard): BoardTask[] {
  const shown = new Set(before.flatMap((t) => t.asking?.ask?.id ?? []))
  const byId = new Map(cards.map((c) => [c.id, c]))
  const out: BoardTask[] = []
  for (const top of cards) {
    if (top.parent && byId.has(top.parent)) continue
    const family: BoardCard[] = []
    const walk = (c: BoardCard | undefined, depth: number): void => {
      if (!c || family.includes(c) || depth > 6) return
      family.push(c)
      for (const p of c.parts) walk(byId.get(p), depth + 1)
    }
    walk(top, 0)
    const waiting = family.filter((c) => c.column === 'you').sort(longestWait)
    const asks = waiting.find((c) => c.ask !== undefined && shown.has(c.ask.id))
    const next = waiting.find((c) => c.ask !== undefined && c.ask.id === opened?.ask?.id)
    const asking = (top.id === opened?.id ? (next ?? asks) : (asks ?? next)) ?? waiting[0]
    const best = new Map<string, CrewState>()
    for (const c of family) {
      // The one who split it and only waits on the parts isn't "on it": the parts' agents are.
      if (c === top && c.state === 'parts' && family.length > 1) {
        if (!best.has(c.agentId)) best.set(c.agentId, 'waiting')
        continue
      }
      const s = crewState(c)
      const was = best.get(c.agentId)
      if (was === undefined || URGENT[s] < URGENT[was]) best.set(c.agentId, s)
    }
    const crew = [...best].map(([agentId, state]) => ({ agentId, state })).sort((a, b) => URGENT[a.state] - URGENT[b.state])
    // Even a task delivered goes back to "Precisa de você" while a part of it still asks me something.
    const column = asking ? 'you' : top.column
    const stopped = column === 'done' && !top.delegation && !top.last?.text.trim() && !top.last?.run?.artifactIds?.length
      && family.some((part) => part.delegation?.state === 'cancelled')
    out.push({ ...top, column, state: stopped ? 'stopped' : top.state, crew, family, ...(asking ? { asking, waitsSince: asking.waitsSince ?? asking.at } : {}) })
  }
  const places = new Map(before.filter((t) => t.asking).map((t, i) => [t.id, i]))
  const placeOf = (t: BoardTask): number => places.get(t.id) ?? places.size
  const mine = out.filter((t) => t.asking).toSorted((a, b) => placeOf(a) - placeOf(b) || longestWait(a, b))
  return [...mine, ...out.filter((t) => !t.asking)]
}

// A task's story, in the order it happened: who asked whom, who split it, what each part did.
export interface Beat {
  cardId: string
  agentId?: string // none: the person who asked
  by?: Asker
  depth: number
  kind: 'asked' | 'split' | 'part' | 'delivered'
  title: string
  state: CrewState
  at: number
}
export function storyOf(task: BoardTask): Beat[] {
  const byId = new Map(task.family.map((c) => [c.id, c]))
  const beats: Beat[] = [{ cardId: task.id, by: task.by, depth: 0, kind: 'asked', title: task.title, state: crewState(task), at: task.at }]
  if (task.parts.length) {
    const first = Math.min(...task.parts.map((p) => byId.get(p)?.at ?? task.at))
    beats.push({ cardId: task.id, agentId: task.agentId, depth: 0, kind: 'split', title: String(task.parts.length), state: 'done', at: first })
  }
  const walk = (c: BoardCard, depth: number): void => {
    for (const id of [...c.parts].sort((a, b) => (byId.get(a)?.at ?? 0) - (byId.get(b)?.at ?? 0))) {
      const k = byId.get(id)
      if (!k) continue
      beats.push({ cardId: k.id, agentId: k.agentId, depth, kind: 'part', title: k.title, state: crewState(k), at: k.endedAt ?? k.at })
      walk(k, depth + 1)
    }
  }
  walk(task, 1)
  if (task.parts.length && task.column === 'done' && task.state === 'done') beats.push({ cardId: task.id, agentId: task.agentId, depth: 0, kind: 'delivered', title: task.title, state: 'done', at: task.endedAt ?? task.at })
  return beats
}
