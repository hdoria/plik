// Agents on an installation whose data is in PostgreSQL (src/server/postgres-agents.ts): whether they answer on
// this server, whether this person makes and edits them, and the replies they asked for, conversation by
// conversation, as the server last said. Kept apart from the store's state: only PostgreSQL sends them, and only
// the agents' own lines read them. They decide what the page offers, never what the server allows.
import { useCallback, useRef, useSyncExternalStore } from 'react'
import type { AgentReplyView, BoardReplyProgress } from '../../shared/agents'
import type { AgentAccess, CoreEvent } from '../../shared/rpc'
import type { Agent, Message } from '../../shared/types'
import { call, callWithTimeout } from './rpc'
import { Refused } from './rpc-errors'
import { serves } from './served'

let access: AgentAccess | null = null
const replies = new Map<string, AgentReplyView[]>()
let board = new Map<string, BoardReplyProgress[]>()
const readBoard = () => board
export function useBoardReplies(): ReadonlyMap<string, BoardReplyProgress[]> {
  return useSyncExternalStore(subscribe, readBoard, readBoard)
}

// The last words heard of each reply being written, by conversation: '' once they left. News of them comes in order,
// and what a read brings may be older.
const words = new Map<string, Map<string, string>>()

const directions = new Map<string, Map<string, string>>()

// Keep the original ID after a lost response. Check the receipt before a
// second send, and invalidate the whole operation when this access ends.
export async function directReply(reply: AgentReplyView, text: string): Promise<'sent' | 'unknown' | 'gone' | { refused: string }> {
  const place = reply.conversationId
  const pending = directions.get(place) ?? new Map<string, string>()
  directions.set(place, pending)
  const key = JSON.stringify([reply.id, text])
  const previous = pending.get(key)
  const clientId = previous ?? crypto.randomUUID()
  pending.set(key, clientId)
  const live = (): boolean => directions.get(place) === pending
  const received = async (): Promise<boolean | undefined> => {
    try {
      const list = await call('agentReplies', { conversationId: place })
      return list.some((r) => r.id === reply.id && r.steer?.receipts.includes(clientId) === true)
    } catch {
      return undefined
    }
  }
  if (previous !== undefined) {
    const sent = await received()
    if (sent === true) {
      pending.delete(key)
      return live() ? 'sent' : 'gone'
    }
    if (sent === undefined) {
      return live() ? 'unknown' : 'gone'
    }
  }
  if (!live()) {
    return 'gone'
  }
  try {
    await call('sendMessage', { conversationId: place, text, clientId, mode: 'steer', steerTo: reply.id })
    pending.delete(key)
    return live() ? 'sent' : 'gone'
  } catch (error) {
    if (!live()) {
      return 'gone'
    }
    if (error instanceof Refused) {
      pending.delete(key)
      return { refused: error.message }
    }
    const sent = await received()
    if (!live()) {
      return 'gone'
    }
    if (sent !== true) {
      return 'unknown'
    }
    pending.delete(key)
    return 'sent'
  }
}


function remember(id: string, list: AgentReplyView[]): void {
  const heard = words.get(id)
  // One read without words may be from after this person lost them: it is taken as it came.
  replies.set(id, list.map((r) => (r.draft === undefined ? r : { ...r, draft: heard?.get(r.id) ?? r.draft })))
  const came = list.filter((r) => !r.leadOut).map((r) => ({
    conversationId: id, requestId: r.requestId, agentId: r.agentId, status: r.status,
    answerId: r.answerId ?? null, picked: r.picked ?? null, finishedAt: r.finishedAt ?? null,
    threadId: r.threadId ?? null, questionUntil: r.question?.status === 'open' ? r.question.expiresAt : null,
    approvalUntil: r.proposal?.state === 'pending' ? r.proposal.expiresAt : null
  }))
  // All that go on come, but only the latest of those that ended (docs/postgres-agents.md, "Which replies come"): how an
  // older one ended stays as the opening or the older runs said it.
  const asked = new Set(came.map((r) => r.requestId))
  const older = (board.get(id) ?? []).filter((r) => r.status !== 'pending' && r.status !== 'running' && !asked.has(r.requestId))
  board = new Map(board).set(id, [...came, ...older])
}

let pendingAtOpen = new Set<string>()
// How many times something was said of a conversation's replies, by the news or by an answer: a read that started before is older.
const said = new Map<string, number>()
// Their last news of each conversation. Never what a read brought, which may be ahead of the news still to come.
const news = new Map<string, AgentReplyView[]>()
const listeners = new Set<() => void>()
const wake = (): void => listeners.forEach((l) => l())
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}

// Drop cached progress and invalidate a slow reply read when access ends.
export function forgetAgentReplies(id: string): void {
  said.set(id, (said.get(id) ?? 0) + 1)
  pendingAtOpen.delete(id)
  news.delete(id)
  words.delete(id)
  directions.delete(id)
  replies.delete(id)
  if (board.has(id)) {
    board = new Map(board)
    board.delete(id)
  }
  wake()
}

// From the opening: unset on SQLite.
export function setAgentAccess(a: AgentAccess | undefined, pendingDms: string[] = [], progress: BoardReplyProgress[] = []): void {
  access = a ?? null
  pendingAtOpen = new Set(pendingDms)
  board = new Map()
  for (const r of progress) {
    const list = board.get(r.conversationId) ?? []
    list.push(r)
    board.set(r.conversationId, list)
  }
  replies.clear()
  news.clear()
  words.clear()
  directions.clear()
  said.clear()
  wake()
}

// How older runs of routines went (loadRuns in store.ts). What is known of a request since then is newer.
export function addProgress(progress: BoardReplyProgress[]): void {
  const next = new Map(board)
  for (const r of progress) {
    const list = next.get(r.conversationId) ?? []
    if (!list.some((had) => had.requestId === r.requestId && had.agentId === r.agentId)) {
      next.set(r.conversationId, [...list, r])
    }
  }
  board = next
  wake()
}

const stepsOf = (list: AgentReplyView[]): string => JSON.stringify(list.map((r) => [r.step, r.draft, r.work]))
const restOf = (list: AgentReplyView[]): string => JSON.stringify(list.map(({ step: _step, draft: _draft, work: _work, ...rest }) => rest))

// Whether all this news says is what a reply went to read or wrote so far. Asked before agentNews takes it in.
export function onlyStepsMoved(e: Extract<CoreEvent, { type: 'agent_replies' }>): boolean {
  const last = news.get(e.conversationId)
  return last !== undefined && restOf(last) === restOf(e.replies) && stepsOf(last) !== stepsOf(e.replies)
}

// The server's news about them (store.ts's apply).
export function agentNews(e: Extract<CoreEvent, { type: 'agent_replies' | 'agent_access' }>): void {
  if (e.type === 'agent_access') access = e.access
  else {
    if (!e.replies.some((r) => r.status === 'running')) {
      words.delete(e.conversationId)
    }
    remember(e.conversationId, e.replies)
    news.set(e.conversationId, e.replies)
    said.set(e.conversationId, (said.get(e.conversationId) ?? 0) + 1)
  }
  wake()
}

// Empty when its model was asked again, from the start.
export const writing = (r: AgentReplyView): boolean => (r.draft ?? '') !== ''

function heardWords(conversationId: string, replyId: string, draft: string): void {
  const heard = words.get(conversationId) ?? new Map<string, string>()
  words.set(conversationId, heard.set(replyId, draft))
}

// The words so far of one of them. A page that doesn't know it yet shows them with the replies it is about to read.
export function draftNews({ conversationId, draft, replyId }: Extract<CoreEvent, { type: 'agent_draft' }>): void {
  heardWords(conversationId, replyId, draft)
  const list = replies.get(conversationId)
  if (list?.some((r) => r.id === replyId && r.status === 'running') === true) {
    replies.set(conversationId, list.map((r) => (r.id === replyId ? { ...r, draft } : r)))
    wake()
  }
}

// The messages that took the place of what this page showed being written: they were on the screen already.
const settled = new Set<string>()
export const wasDraft = (messageId: string): boolean => settled.has(messageId)

export const readAccess = (): AgentAccess | null => access
export const agentsCanAnswer = (): boolean => access?.service === 'available'
export const useAgentAccess = (): AgentAccess | null => useSyncExternalStore(subscribe, readAccess, readAccess)
// Whether an agent's page opens to this person (components/PostgresAgentPage.tsx).
export const opensAgent = (a: AgentAccess | null, agent: Agent | undefined): agent is Agent =>
  a?.manage === true && serves('updateAgent') && agent !== undefined && agent.deleted !== true

// May this person make and edit agents here: on PostgreSQL, as the server said; elsewhere, an admin's.
export const managesAgents = (admin: boolean): boolean => (access ? access.manage && serves('createAgent', 'updateAgent') : admin)

const NONE: AgentReplyView[] = []
export function useAgentBusy(id: string): boolean {
  const read = () => replies.get(id)?.some((r) => r.status === 'pending' || r.status === 'running') ?? pendingAtOpen.has(id)
  return useSyncExternalStore(subscribe, read, read)
}

// None of a conversation this page didn't read.
export const agentRepliesIn = (conversationId: string): AgentReplyView[] => replies.get(conversationId) ?? NONE

export function useAgentReplies(conversationId: string): AgentReplyView[] {
  const read = useCallback(() => agentRepliesIn(conversationId), [conversationId])
  return useSyncExternalStore(subscribe, read, read)
}

// Whether this page has the replies of a conversation. Forgotten, it has none until they are read again.
export function useRepliesRead(conversationId: string): boolean {
  const read = (): boolean => replies.has(conversationId)
  return useSyncExternalStore(subscribe, read, read)
}

// The reply a message of an agent's answers, when it is this person's.
export function useReplyOf({ conversationId, id }: Pick<Message, 'conversationId' | 'id'>): AgentReplyView | undefined {
  const read = (): AgentReplyView | undefined => agentRepliesIn(conversationId).find((r) => r.answerId === id)
  return useSyncExternalStore(subscribe, read, read)
}

// A proposal as the server last said it, whether it can't be approved for now and whether a service's card asked for it.
type ProposalSaid = Pick<AgentReplyView, 'approvalFromScreen' | 'approvalUnavailable' | 'proposal'>

// What the server last said of these proposals, by id: nothing of one that left its conversation's replies, and none at
// all of a conversation this page didn't read. The same map until one of them changes, whatever is being written there.
export function useProposalsSaid(asked: readonly { conversationId: string; id: string }[]): ReadonlyMap<string, ProposalSaid | undefined> {
  const last = useRef<ReadonlyMap<string, ProposalSaid | undefined>>(new Map())
  const read = (): ReadonlyMap<string, ProposalSaid | undefined> => {
    const now = new Map<string, ProposalSaid | undefined>()
    for (const { conversationId, id } of asked) {
      const list = replies.get(conversationId)
      if (list) {
        now.set(id, list.find((r) => r.proposal?.id === id))
      }
    }
    const moved = ([id, one]: [string, ProposalSaid | undefined]): boolean => {
      const before = last.current.get(id)
      return !last.current.has(id) || before?.proposal !== one?.proposal || before?.approvalUnavailable !== one?.approvalUnavailable
    }
    if (now.size !== last.current.size || [...now].some(moved)) {
      last.current = now
    }
    return last.current
  }
  return useSyncExternalStore(subscribe, read, read)
}

// How many reads of replies this page asked for, and the latest that was answered in each conversation.
let reads = 0
const lastRead = new Map<string, number>()

// Reads the person's replies in a conversation: as the server has them now, or nothing when it doesn't say, or the page was
// opened again or signed out meanwhile.
export async function readAgentReplies(conversationId: string, timeoutMs?: number): Promise<AgentReplyView[] | undefined> {
  if (!access || !serves('agentReplies')) return undefined
  const before = said.get(conversationId) ?? 0
  const opening = pendingAtOpen
  reads += 1
  const read = reads
  let list: AgentReplyView[]
  try {
    const asked = { conversationId }
    list = await (timeoutMs === undefined ? call('agentReplies', asked) : callWithTimeout(timeoutMs, 'agentReplies', asked))
  } catch {
    return undefined
  }
  if (opening !== pendingAtOpen) return undefined
  // What was asked later, and answered sooner, is newer.
  if ((said.get(conversationId) ?? 0) === before && (lastRead.get(conversationId) ?? 0) <= read) {
    lastRead.set(conversationId, read)
    remember(conversationId, list)
    wake()
  }
  return list
}

// The same once, for no one in particular (opened, or came back): what is still waiting shows again.
export function loadAgentReplies(conversationId: string): void {
  void readAgentReplies(conversationId)
}

// Something that an approval may take changed: whether what waits can be approved is asked again, wherever this page shows
// it. So is whether the card of a service's own interface still opens.
export function recheckProposals(): void {
  for (const [id, list] of replies) {
    if (list.some((r) => r.proposal?.status === 'pending' || r.screen !== undefined)) {
      loadAgentReplies(id)
    }
  }
}

// An agent's message comes before the news that its reply ended: what it was doing goes at once, so the two never show
// together. It may be the answer to someone else there, so the server is asked again, and what was asked before is left.
// It never is, to one that shows words it doesn't go on from.
export function answerCame({ author, conversationId, id, text, threadId }: Message): void {
  const list = replies.get(conversationId)
  const here = list?.filter((r) => author.kind === 'agent' && r.agentId === author.id && r.threadId === threadId && r.picked !== 'choosing' && text.startsWith((r.draft ?? '').trimEnd()))
  // The one whose words it goes on from, before an older one still at work. One that failed at once may end before the page
  // hears that it began.
  const answered = here?.findLast((r) => r.status === 'running' && writing(r)) ?? here?.findLast((r) => r.status === 'running') ?? here?.findLast((r) => r.status === 'pending')
  if (!list || !answered) {
    return
  }
  if (writing(answered)) {
    settled.add(id)
    heardWords(conversationId, answered.id, '')
  }
  replies.set(conversationId, list.map((r) => (r === answered ? { ...r, status: 'done', answerId: id } : r)))
  said.set(conversationId, (said.get(conversationId) ?? 0) + 1)
  wake()
  loadAgentReplies(conversationId)
}
