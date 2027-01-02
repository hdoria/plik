// The board (Quadro): every agent's work as cards, in four columns — A fazer (my to-dos, and today's
// routines still to run), Fazendo, Precisa de você, Feito (today) — with what got stuck above them and
// the team's rings on top. A card opens at the side with everything about it: the decision first, the
// result, the parts it was split into, each step, and the conversation, where one more word goes.
// The cards are read off the conversations (../board.ts); only the to-dos are kept for the board.
// On PostgreSQL (served.ts) the page offers only what the server answers: the to-dos are kept there, a to-do goes
// to its agent's DM alone, and it starts only while agents answer on that server. A started to-do opens its DM
// when the answer comes, if the person is still on the board.
import { useCallback, useEffect, useEffectEvent, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import { L, locale } from '../../../shared/lang'
import { CONNECT_ACCOUNT, MAX_TASK_NOTES, MAX_TASK_TITLE, type Approval, type Inbox, type Task } from '../../../shared/types'
import { headsOf, sectorName, sectorOf } from '../../../shared/org'
import { canContinue } from '../../../shared/run-progress'
import { boardCards, costOf, dayEnd, liveStep, sameForCards, stepsOf, storyOf, tasksOf, type BoardCard, type BoardTask, type CrewMember } from '../board'
import { call } from '../rpc'
import { followEnter, followSpace, isHeldOrComposing } from '../held-enter'
import { dropRepeats, pressOnce } from '../held-key'
import { underKeyboard } from '../keep-keyboard'
import { saveTaskOnce } from '../made-once'
import { itemsOf, stepInMenu } from '../menu-keys'
import { isRepeat, ownClick } from '../repeat-click'
import { dropToDo, hasLeftWords, isToDoSaved, latestToDo, removeToDo, saveToDo, takesTask, useLeftWords, useToDos, wantToDo } from '../to-do-saves'
import type { Wants } from '../to-do-saves'
import { cardAt, useBoardFocus } from '../use-board-focus'
import { PRESS_SLACK, useCardPress } from '../use-card-press'
import { useRequestFocus } from '../use-request-focus'
import { useStillBoard } from '../use-still-board'
import { useToDoWords } from '../use-to-do-words'
import { answerDecision, cancelQuestion, continueRun, getState, isTeam, loadTasks, navigate, openThread, personName, retryRun, sendMessage, stopRun, submitDecisions, toast, useStore, useWholeSteps, type Agent, type Conversation, type State } from '../store'
import { onPostgres, serves } from '../served'
import { useAgentsOff } from '../agents-off'
import { useBoardReplies } from '../postgres-agents'
import { ApprovalCard, QuestionCard, ReplyText, StepsLoading } from './Conversation'
import { ArtifactCard } from './Panel'
import { ago, AgentAvatar, tokens as tokenWords } from './ui'
import { BeforeChange } from './BeforeChange'
import { KeepCaret } from './KeepCaret'
import { takeEsc } from './Modal'
import { LeftWords } from './LeftWords'
import { WentWords } from './WentWords'
import { DelegationActions } from './DelegationActions'
import { reducedMotion } from './IntroHandoff'
import { BoardDocs } from './docs/BoardDocs'
import type { KeptFiles } from './docs/BoardDocs'
import { DocBoardLine } from './docs/DocBoardLine'
import { BoardPicker } from './BoardPicker'
import { plainText } from '../plain'
import { useVisibleClock } from '../visible-clock'

type Col = 'todo' | 'doing' | 'you' | 'done'
type Group = 'none' | 'agent' | 'sector'
const COLS: { id: Col; name: () => string; hint?: () => string }[] = [
  { id: 'todo', name: () => L('ui.board.toDo') },
  { id: 'doing', name: () => L('ui.board.doing'), hint: () => L('ui.board.runsOnItsOwn') },
  { id: 'you', name: () => L('ui.board.needsYou') },
  { id: 'done', name: () => L('ui.board.done'), hint: () => L('ui.board.today') }
]
const RETRYABLE = new Set(['failed', 'stopped', 'interrupted', 'limit_reached'])

// ---------- small pieces ----------

function Glyph({ col }: { col: Col }): ReactNode {
  if (col === 'todo') return <svg className="bd-glyph" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="var(--text-3)" strokeWidth="1.6" strokeDasharray="2.4 2.4" /></svg>
  if (col === 'doing') return <svg className="bd-glyph doing" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="var(--bd-line2)" strokeWidth="1.8" /><path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="var(--icon-ink, var(--accent))" strokeWidth="1.8" strokeLinecap="round" /></svg>
  if (col === 'you') return <svg className="bd-glyph wait" viewBox="0 0 16 16" aria-hidden="true"><circle className="p" cx="8" cy="8" r="6" fill="var(--warn)" /><circle cx="8" cy="8" r="4" fill="var(--warn)" /></svg>
  return <svg className="bd-glyph" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="var(--ok)" /><path d="M5 8.2l2 2 4-4.2" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
}
const Check = (): ReactNode => <svg className="bd-ck" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="8" /><path d="M4.6 8.3l2.2 2.2 4.6-4.8" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
const Hourglass = (): ReactNode => <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 2h7M4.5 14h7M5 2c0 3 3 4 3 6s-3 3-3 6M11 2c0 3-3 4-3 6s3 3 3 6" fill="none" stroke="var(--text-3)" strokeWidth="1.4" strokeLinecap="round" /></svg>
const Clock = (): ReactNode => <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M8 5v3.2l2.2 1.4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
const Typing = (): ReactNode => <span className="bd-typing" aria-hidden="true"><i /><i /><i /></span>
const Send = (): ReactNode => <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
const Search = (): ReactNode => <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M16 16l4 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>

function Face({ agent, size = 22, busy, alone }: { agent: Agent | undefined; size?: number; busy?: boolean; alone?: boolean }): ReactNode {
  return agent ? <span className="bd-av"><AgentAvatar agent={agent} size={size} busy={busy} alone={alone} /></span> : <span className={`bd-none ${size > 24 ? 'md' : ''}`} />
}

// "4:07" since `at`, ticking by itself (only this span redraws each second).
function Since({ at }: { at: number }): ReactNode {
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [])
  const s = Math.max(0, Math.floor((Date.now() - at) / 1000))
  return <>{s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`}</>
}

// "3 min ago", kept right by itself: the board may go a minute without redrawing.
function Ago({ at }: { at: number }): ReactNode {
  useVisibleClock(true, 5000)
  return <>{ago(at)}</>
}

const span = (ms: number): string => {
  const m = Math.round(ms / 60_000)
  if (m < 1) return `${Math.max(1, Math.round(ms / 1000))} s`
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim()
}
const names = (list: string[]): string => (list.length > 1 ? `${list.slice(0, -1).join(', ')} ${L('ui.board.and')} ${list.at(-1)}` : (list[0] ?? ''))
const firstLine = (text: string): string => text.split('\n').map(plainText).find(Boolean) ?? ''
const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

function Where({ conv }: { conv: Conversation | undefined }): ReactNode {
  if (!conv) return null
  return <span className="where">{conv.kind === 'channel' ? `#${conv.name}` : 'DM'}</span>
}

// The files that came of it.
const filesOf = (c: BoardTask): string[] => c.replies.flatMap((r) => r.run?.artifactIds ?? [])

// Where the card rests, not where a slide still running (or a hover lift) shows it: measured
// mid-slide, the next render would take that for a move and slide it back from the other side.
const restOf = (el: HTMLElement, box: DOMRect): { x: number; y: number } => {
  const r = el.getBoundingClientRect()
  const t = getComputedStyle(el).transform
  const m = t && t !== 'none' ? new DOMMatrix(t) : undefined
  return { x: r.left - box.left - (m ? m.m41 + ((1 - m.m11) * el.offsetWidth) / 2 : 0), y: r.top - box.top - (m ? m.m42 + ((1 - m.m22) * el.offsetHeight) / 2 : 0) }
}

// ---------- the page ----------

interface Ctx {
  agents: Map<string, Agent>
  convs: Map<string, Conversation>
  cards: Map<string, BoardCard>
  tasks: Map<string, BoardTask>
  inbox: ReturnType<typeof useInbox>
  can: Can
  inDocs: KeptFiles | undefined
}
// What this server answers, so the board offers nothing it would refuse for lack of the method.
interface Can {
  decide: boolean
  answer: boolean
  cancelQuestion: boolean
  stop: boolean
  retry: boolean
  continue: boolean
  cancelRequest: boolean
}
const useCan = (): Can => ({ decide: !onPostgres() && serves('decideApproval'), answer: serves('submitDecisions'), cancelQuestion: serves('cancelQuestion'), stop: serves('stopRun'), retry: serves('retryRun'), continue: serves('continueRun'), cancelRequest: serves('cancelRequest') })
const useInbox = (): { approvals: Map<string, Approval>; questions: Map<string, Inbox['questions'][number]> } => {
  const inbox = useStore((s) => s.inbox)
  const all = useStore((s) => s.approvals)
  return useMemo(() => ({ approvals: new Map([...all, ...inbox.approvals].map((a) => [a.id, a])), questions: new Map(inbox.questions.map((q) => [q.id, q])) }), [inbox, all])
}

// What a task asks of me is one thing for the keys, its card and the card open beside the board, and it stays until I
// answer it: another reply may ask at any moment, and what I was about to answer would be something I haven't read.
// `open`: the card open beside the board. A part opened by itself shows a request that its task may not.
type ReadCards = (shown: BoardCard[]) => BoardCard[]
interface Cards {
  cards: BoardCard[]
  tasks: BoardTask[]
}
const useCards = (read: ReadCards, open: string | null): Cards => {
  const [page, setPage] = useState((): Cards & { read: ReadCards } => {
    const cards = read([])
    return { cards, read, tasks: tasksOf(cards) }
  })
  if (page.read === read) {
    return page
  }
  const part = page.tasks.some((t) => t.id === open) ? undefined : page.cards.find((c) => c.id === open)
  const cards = read([...page.tasks.flatMap((t) => t.asking ?? []), ...(part ? [part] : [])])
  const next = { cards, read, tasks: tasksOf(cards, page.tasks, part) }
  setPage(next)
  return next
}

// The messages the cards are drawn from. Every agent at work changes them at each step, and no card shows a step:
// only an open one does. With none open, they stay the ones on screen until something a card shows changes.
function useCardMessages(steps: boolean): State['messages'] {
  const drawn = useRef<State['messages'] | null>(null)
  return useStore((s) => {
    if (steps || !drawn.current || !sameForCards(drawn.current, s.messages)) drawn.current = s.messages
    return drawn.current
  })
}

export function BoardPage(): ReactNode {
  const [open, setOpen] = useState<string | null>(null) // a card's id, or "t:<task id>"
  const agentsAll = useStore((s) => s.agents)
  const messages = useCardMessages(!!open)
  const delegations = useStore((s) => s.delegations)
  const inboxRaw = useStore((s) => s.inbox)
  const you = useStore((s) => s.you)
  const people = useStore((s) => s.people)
  const me = useStore((s) => s.me)
  const former = useStore((s) => s.former)
  const conversations = useStore((s) => s.conversations)
  const routines = useStore((s) => s.routines)
  const tasks = useToDos()
  const left = useLeftWords()
  const inbox = useInbox()
  const can = useCan()
  const pg = onPostgres()
  const agentsOff = useAgentsOff()
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000))
  useEffect(() => {
    void loadTasks()
    const t = setInterval(() => setMinute(Math.floor(Date.now() / 60_000)), 30_000)
    return () => clearInterval(t)
  }, [])

  const team = useMemo(() => agentsAll.filter(isTeam).sort((a, b) => a.name.localeCompare(b.name, locale())), [agentsAll])
  const agents = useMemo(() => new Map(agentsAll.map((a) => [a.id, a])), [agentsAll])
  const convs = useMemo(() => new Map(conversations.map((c) => [c.id, c])), [conversations])
  const progress = useBoardReplies()
  const boardReplies = useMemo(() => conversations.flatMap((c) => progress.get(c.id) ?? []), [conversations, progress])
  const readCards = useCallback(
    (shown: BoardCard[]) => boardCards({ you, boardReplies, agents: agentsAll, messages, delegations, inbox: inboxRaw, name: (id) => personName({ you, people, me, former }, id) }, minute * 60_000, shown),
    [you, boardReplies, agentsAll, messages, delegations, inboxRaw, people, me, former, minute]
  )
  // One task, one card: a request split among agents shows once, in every view.
  const { cards, tasks: tasksAll } = useCards(readCards, open)
  const byId = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards])
  const taskById = useMemo(() => new Map(tasksAll.map((t) => [t.id, t])), [tasksAll])
  const files = useMemo(() => tasksAll.flatMap((t) => (t.column === 'done' ? filesOf(t) : [])), [tasksAll])
  const [inDocs, setInDocs] = useState<KeptFiles>()
  const ctx: Ctx = { agents, convs, cards: byId, tasks: taskById, inbox, can, inDocs }
  // A to-do starts where the server takes it, with an agent to give it to and, on PostgreSQL, agents that answer.
  const canStart = serves('startTask') && team.length > 0 && agentsOff === undefined
  const canSave = serves('saveTask')

  const [group, setGroup] = useState<Group>('none')
  const [allDone, setAllDone] = useState(false)
  const [showTeam, setShowTeam] = useState(false)
  const [allStuck, setAllStuck] = useState(false)
  const [only, setOnly] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [pop, setPop] = useState<{ x: number; y: number; kind: 'pick' | 'help'; task?: string; back?: HTMLElement | undefined } | null>(null)
  const [preview, setPreview] = useState<string[] | null>(null) // the to-dos' order while one is dragged
  const [moved, setMoved] = useState<Record<string, { position: number }>>({}) // a to-do's new place, while it is being saved
  const [over, setOver] = useState<string | null>(null) // the column or agent a dragged to-do is over
  const root = useRef<HTMLDivElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const colsRef = useRef<HTMLDivElement>(null)
  const { last: lastFocus, mark, marked, watch } = useBoardFocus(colsRef, open)
  const { presses } = useCardPress()
  const addRef = useRef<HTMLInputElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const sortedTasks = useMemo(() => {
    const list = tasks.map((t) => ({ ...t, ...moved[t.id] })).sort((a, b) => a.position - b.position || a.createdAt - b.createdAt)
    return preview ? preview.map((id) => list.find((t) => t.id === id)!).filter(Boolean) : list
  }, [tasks, moved, preview])
  const now = minute * 60_000
  const end = dayEnd(now)
  const todayRoutines = useMemo(() => routines.filter((r) => r.enabled && r.nextAt && r.nextAt <= end && agents.has(r.agentId)).sort((a, b) => a.nextAt! - b.nextAt!), [routines, end, agents])

  // Fresh in Feito: the check draws itself once.
  const lastCol = useRef(new Map<string, string>())
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  useEffect(() => {
    const now = new Set<string>()
    for (const c of cards) {
      const was = lastCol.current.get(c.id)
      if (c.column === 'done' && was && was !== 'done') now.add(c.id)
    }
    lastCol.current = new Map(cards.map((c) => [c.id, c.column]))
    if (!now.size) return
    setFresh(now)
    const t = setTimeout(() => setFresh(new Set()), 1600)
    return () => clearTimeout(t)
  }, [cards])

  // ---------- what shows ----------
  const matches = (title: string, agentId?: string): boolean => (!only || agentId === only) && (!q || fold(`${title} ${agentId ? (agents.get(agentId)?.name ?? '') : ''}`).includes(fold(q)))
  // A task matches by its title or by anyone on it.
  const visible = (c: BoardTask): boolean => matches(c.title, c.agentId) || (!!only && c.crew.some((m) => m.agentId === only) && matches(c.title))
  const shownCards = tasksAll.filter((c) => c.column !== 'stuck' && visible(c))
  const shownTasks = sortedTasks.filter((t) => matches(`${t.title} ${t.notes ?? ''}`, t.agentId))
  const shownRoutines = todayRoutines.filter((r) => matches(r.name, r.agentId))
  const stuck = cards.filter((c) => c.column === 'stuck' && matches(c.title, c.agentId))

  type Lane = { key: string; label?: ReactNode; has: (agentId: string | undefined) => boolean }
  const lanes: Lane[] = useMemo(() => {
    if (group === 'agent') return [...team.map((a) => ({ key: a.id, label: <><Face agent={a} size={28} />{a.name}<small>{a.role}</small></>, has: (id: string | undefined) => id === a.id })), { key: '_', label: <><Face agent={undefined} size={28} />{L('ui.board.noAgent')}</>, has: (id: string | undefined) => !id || !team.some((a) => a.id === id) }]
    if (group === 'sector') {
      const heads = headsOf(team)
      const head = (id: string | undefined): string | undefined => (id ? sectorOf(team, id)?.id : undefined)
      return [...heads.map((h) => ({ key: h.id, label: <>{sectorName(h, L('ui.board.sectorOf'))}</>, has: (id: string | undefined) => head(id) === h.id })), { key: '_', label: <>{L('ui.board.noSector')}</>, has: (id: string | undefined) => !head(id) }]
    }
    return [{ key: 'all', has: () => true }]
  }, [group, team])

  // ---------- cards moving: each slides from where it was, unless the person asked for less motion ----------
  const rects = useRef(new Map<string, { x: number; y: number }>())
  // Right before the page changes, for each to slide from where the person sees it: since it was last drawn its column
  // may have scrolled, or the window changed its width, and neither is a move. One just let go after a drag has no
  // place in the list, and comes in as a new one. Each place is on the screen, from where the columns begin.
  const lookAgain = (): void => {
    const box = wrapRef.current?.getBoundingClientRect()
    for (const el of colsRef.current?.querySelectorAll<HTMLElement>('[data-card]') ?? []) {
      const id = el.dataset.card
      if (box && id !== undefined && rects.current.has(id)) {
        rects.current.set(id, restOf(el, box))
      }
    }
  }
  const slide = (): void => {
    const box = wrapRef.current?.getBoundingClientRect()
    if (!box) return
    const next = new Map<string, { x: number; y: number }>()
    const first = rects.current.size === 0
    const isStill = reducedMotion()
    for (const el of colsRef.current!.querySelectorAll<HTMLElement>('[data-card]')) {
      const id = el.dataset.card!
      if (el.classList.contains('ghost')) continue
      const p = restOf(el, box)
      next.set(id, p)
      if (isStill) {
        continue
      }
      const was = rects.current.get(id)
      if (!was) {
        if (!first) el.animate([{ opacity: 0, transform: 'translateY(-8px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.22,1.2,.36,1)' })
        continue
      }
      const dx = was.x - p.x
      const dy = was.y - p.y
      if (Math.abs(dx) + Math.abs(dy) < 2) continue
      const far = Math.abs(dx) > 40
      el.animate(
        far ? [{ transform: `translate(${dx}px, ${dy}px) scale(1.02)` }, { transform: `translate(${dx * 0.06}px, ${dy * 0.06}px) scale(1.012)`, offset: 0.78 }, { transform: 'none' }] : [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
        { duration: far ? 640 : 380, easing: 'cubic-bezier(.22,1,.36,1)' }
      )
    }
    rects.current = next
  }
  // What the person is on stays in its place on the screen, whatever comes above it.
  const still = useStillBoard(wrapRef, { after: slide, before: lookAgain })
  useLayoutEffect(() => {
    // The words of a to-do that went come over the columns, and have to be seen: the columns go down for them.
    const went = [...left].flatMap(([id, { isGone }]) => (isGone ? [id] : []))
    still.current?.keep(JSON.stringify([group, q, only, allStuck, showTeam, went]))
    slide()
  })

  // ---------- to-dos ----------
  const keep = async (ask: () => Promise<Task | undefined>): Promise<Task | undefined> => {
    if (!canSave) return undefined
    try {
      return await ask()
    } catch (e) {
      // Leaving a field saves it, and so does the click that left it: refused twice, it is said once.
      const why = e instanceof Error ? e.message : L('ui.board.couldntSaveTheTask')
      if (!getState().toasts.some((said) => said.text === why && said.leaving !== true)) {
        toast(why)
      }
      return undefined
    }
  }
  const add = async (task: Partial<Task> & { title: string }): Promise<Task | undefined> => await keep(async () => await saveTaskOnce(task))
  const save = async (t: Task, wants: Wants): Promise<Task | undefined> => await keep(async () => await saveToDo(t, wantToDo(t, wants)))
  // An open to-do keeps what was written in it: it closes, gives way to another card or lets a to-do start once its
  // words are saved, and stays open, with them, when they couldn't be.
  const leaveTask = useRef<Leave | null>(null)
  // This to-do as it is once the open one was left, whichever that is. Nothing if its words couldn't be saved.
  const leftAs = async (t: Task): Promise<Task | undefined> => (!leaveTask.current || (await leaveTask.current.words()) ? latestToDo(t) : undefined)
  // What is being changed in each to-do, with a drop or in the open one: `went` once all of it was saved.
  const changes = useRef(new Map<string, Promise<{ kept: Task | undefined; went: boolean }>>())
  // In the open to-do a change waits for the words written there to be saved, and changes nothing when they couldn't be.
  // The changes of a to-do go one at a time, so the last is the one that stays.
  const change = async (t: Task, wants: Wants): Promise<Task | undefined> => {
    if (!canSave) {
      return undefined
    }
    const ask = wantToDo(t, wants)
    const before = changes.current.get(t.id)
    const turn = (async () => {
      const last = await before
      const asItIs = leaveTask.current?.id === t.id ? await leftAs(t) : latestToDo(t)
      if (!asItIs) {
        dropToDo(t, ask)
      }
      const kept = asItIs && (await keep(async () => await saveToDo(asItIs, ask)))
      return { kept, went: last?.went !== false && kept !== undefined }
    })()
    changes.current.set(t.id, turn)
    const { kept } = await turn
    if (changes.current.get(t.id) === turn) {
      changes.current.delete(t.id)
    }
    return kept
  }
  // One start per to-do at a time, from the press on, also while the open one is saved: a second click, key or drop
  // meanwhile does nothing.
  const startingRef = useRef(new Set<string>())
  const [starting, setStarting] = useState<ReadonlySet<string>>(new Set())
  const candidates = (t: Task | undefined): Agent[] => t?.conversationId ? team.filter((a) => takesTask(convs.get(t.conversationId!), a.id)) : team
  const start = async (asked: Task, { anchor, back, who }: Asking = {}): Promise<void> => {
    if (startingRef.current.has(asked.id)) return
    startingRef.current.add(asked.id)
    setStarting(new Set(startingRef.current))
    try {
      // Changed just before, it starts with that, or not at all when any of it couldn't be saved.
      const changed = await changes.current.get(asked.id)
      if (changed?.went === false || !(await isToDoSaved(asked))) {
        return
      }
      // Words of it that couldn't be saved would go with it: they say first what to do with them.
      if (hasLeftWords(asked.id)) {
        if (open === `t:${asked.id}`) {
          root.current?.querySelector<HTMLElement>('.bd-side .tb-clash')?.focus()
        } else {
          mark(`t:${asked.id}`)
          setOpen(`t:${asked.id}`)
        }
        return
      }
      const kept = await leftAs(asked)
      const t = kept && who !== undefined ? await save(kept, { agentId: who }) : kept
      if (!t || !canStart) return
      if (!t.agentId || !agents.has(t.agentId)) {
        if (!candidates(t).length) {
          // Its card has the keyboard again once it closes, whatever was open before. Already open, it stays as it is.
          if (open !== `t:${t.id}`) {
            mark(`t:${t.id}`)
          }
          setOpen('t:' + t.id)
          return
        }
        const r = (anchor ?? root.current?.querySelector(`[data-card="t:${t.id}"]`))?.getBoundingClientRect()
        // Whoever went somewhere else while it was being saved, such as to write, goes on there.
        setPop({ x: r?.left ?? 200, y: r?.bottom ?? 200, kind: 'pick', task: t.id, back: document.activeElement === back ? back : undefined })
        return
      }
      const r = await call('startTask', { id: t.id })
      setOpen((o) => (o === `t:${t.id}` ? null : o))
      const name = agents.get(t.agentId)?.name
      toast(L('ui.board.agentStarted', { name, hasName: name != null }))
      // To its DM, if the person is still on the board (a start doesn't take them away from where they went since), and
      // once what they wrote meanwhile in another to-do is saved.
      const isHere = (): boolean => {
        const s = getState()
        return s.view?.kind === 'board' && s.view.team === undefined && s.conversations.some((c) => c.id === r.conversationId)
      }
      if (pg && r?.conversationId && isHere() && (await leftAs(t)) && isHere()) navigate({ kind: 'conversation', id: r.conversationId })
    } catch (e) {
      toast(e instanceof Error && e.message ? e.message : L('ui.board.couldntStartTheTask'))
      // By agent, its card is drawn again in the lane of who was picked. The keyboard goes along by itself (useBoardFocus), unless
      // another card is open beside the board.
      if (back?.isConnected === false && document.activeElement === document.body) {
        root.current?.querySelector<HTMLElement>(`[data-card="t:${asked.id}"]`)?.focus({ preventScroll: true })
      }
    } finally {
      startingRef.current.delete(asked.id)
      setStarting(new Set(startingRef.current))
    }
  }
  const create = async (text: string): Promise<boolean> => {
    let agentId: string | undefined
    const title = text
      .replace(/@([\p{L}\p{N}_.-]+)/gu, (all, n: string) => {
        const a = team.find((x) => fold(x.name) === fold(n) || fold(x.handle) === fold(n))
        if (!a) return all
        agentId = a.id
        return ''
      })
      .replace(/\s+/g, ' ')
      .trim()
    if (!title) return false
    const t = await add({ title: title.charAt(0).toLocaleUpperCase(locale()) + title.slice(1), ...(agentId ? { agentId } : {}) })
    return !!t
  }

  // ---------- dragging a to-do: to Fazendo starts it, onto an agent gives it, within A fazer moves it ----------
  const drag = useRef<{ id: string; el: HTMLElement; x0: number; y0: number; on: boolean; dx: number; dy: number; order: string[]; clone?: HTMLElement } | null>(null)
  const justDragged = useRef(false)
  const onTaskDown = (e: ReactPointerEvent, t: Task): void => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
    drag.current = { id: t.id, el: e.currentTarget as HTMLElement, x0: e.clientX, y0: e.clientY, on: false, dx: 0, dy: 0, order: [] }
  }
  // Its new place shows from the drop on. Once saved, the to-do has it by itself; if it couldn't be, it goes back. Let go
  // somewhere else meanwhile, it stays there.
  const place = async (t: Task, position: number): Promise<void> => {
    const there = { position }
    setMoved((m) => ({ ...m, [t.id]: there }))
    await change(t, there)
    setMoved((m) => (m[t.id] === there ? Object.fromEntries(Object.entries(m).filter(([id]) => id !== t.id)) : m))
  }
  useEffect(() => {
    const target = (x: number, y: number): { who?: string; col?: string; el: Element | null } => {
      const el = document.elementFromPoint(x, y)
      return { el, who: (el?.closest('[data-who]') as HTMLElement | null)?.dataset.who, col: (el?.closest('[data-col]') as HTMLElement | null)?.dataset.col }
    }
    const move = (e: PointerEvent): void => {
      const d = drag.current
      if (!d) return
      if (!d.on) {
        if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < PRESS_SLACK) return
        d.on = true
        const r = d.el.getBoundingClientRect()
        d.dx = d.x0 - r.left
        d.dy = d.y0 - r.top
        const clone = d.el.cloneNode(true) as HTMLElement
        clone.classList.add('bd-clone')
        clone.removeAttribute('data-card')
        clone.style.width = `${r.width}px`
        root.current!.appendChild(clone)
        if (!reducedMotion()) {
          clone.animate([{ transform: 'rotate(0) scale(1)' }, { transform: 'rotate(2deg) scale(1.04)' }], { duration: 220, fill: 'forwards', easing: 'cubic-bezier(.22,1.2,.36,1)' })
        }
        d.clone = clone
        d.el.classList.add('ghost')
        d.order = sortedTasks.map((t) => t.id)
        setPreview(d.order)
      }
      d.clone!.style.left = `${e.clientX - d.dx}px`
      d.clone!.style.top = `${e.clientY - d.dy}px`
      const { who, col, el } = target(e.clientX, e.clientY)
      setOver(who && canSave ? `who:${who}` : (col === 'doing' && canStart) || col === 'todo' ? col : null)
      if (col === 'todo' && !who) {
        const others = [...(el?.closest('[data-col]')?.querySelectorAll<HTMLElement>('[data-card^="t:"]') ?? [])].filter((x) => x.dataset.card !== `t:${d.id}`)
        const after = others.find((o) => {
          const r = o.getBoundingClientRect()
          return e.clientY < r.top + r.height / 2
        })
        const list = d.order.filter((x) => x !== d.id)
        const at = after ? list.indexOf(after.dataset.card!.slice(2)) : list.length
        const next = [...list.slice(0, at), d.id, ...list.slice(at)]
        if (d.order.join() !== next.join()) {
          d.order = next
          setPreview(next)
        }
      }
    }
    const up = (e: PointerEvent): void => {
      const d = drag.current
      drag.current = null
      if (!d?.on) return
      justDragged.current = true
      setTimeout(() => (justDragged.current = false), 60)
      const { who, col } = target(e.clientX, e.clientY)
      const t = sortedTasks.find((x) => x.id === d.id)
      setOver(null)
      const land = (): void => {
        d.clone?.remove()
        d.el.classList.remove('ghost')
        setPreview(null)
      }
      if (!t) return land()
      if (who && canSave) {
        land()
        void change(t, { agentId: who }).then((x) => x && toast(L('ui.board.itsTheirsNow', { hasName: !!agents.get(who)?.name, name: agents.get(who)?.name ? agents.get(who)!.name : undefined, name2: agents.get(who)?.name, hasName2: agents.get(who)?.name != null })))
        return
      }
      if (col === 'doing' && canStart) {
        land()
        void start(t)
        return
      }
      // Within A fazer: its new place, between its neighbours.
      const i = d.order.indexOf(t.id)
      const pos = (id: string | undefined): number | undefined => (id ? sortedTasks.find((x) => x.id === id)?.position : undefined)
      const before = pos(d.order[i - 1])
      const after = pos(d.order[i + 1])
      const position = before !== undefined && after !== undefined ? (before + after) / 2 : before !== undefined ? before + 1 : after !== undefined ? after - 1 : t.position
      if (position !== t.position && canSave) {
        void place(t, position)
      }
      const home = root.current?.querySelector<HTMLElement>(`[data-card="t:${t.id}"]`)?.getBoundingClientRect()
      if (home && d.clone && !reducedMotion()) {
        d.clone.animate([{ left: d.clone.style.left, top: d.clone.style.top, transform: 'rotate(2deg) scale(1.04)' }, { left: `${home.left}px`, top: `${home.top}px`, transform: 'none' }], { duration: 280, easing: 'cubic-bezier(.22,1.2,.36,1)' }).onfinish = land
      } else land()
    }
    addEventListener('pointermove', move)
    addEventListener('pointerup', up)
    return () => {
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', up)
    }
  })

  // ---------- keys ----------
  const away = (then: () => void): void => {
    const leave = open?.startsWith('t:') ? leaveTask.current : null
    if (!leave) return then()
    void leave.words().then((ok) => ok && then())
  }
  const closeOpen = (): void => away(() => setOpen(null))
  // A click beside the cards leaves the keyboard on none of them, also when what it closed was saved first.
  const closeBeside = (): void => {
    away(() => {
      mark(null)
      setOpen(null)
    })
  }
  const openCard = (id: string): void => {
    // Once it closes, the keyboard goes back to its card only if it was there: "See" opens one that nobody is on.
    // Not before it opens: an open to-do that couldn't be saved stays, and so does its mark.
    const from = cardAt(document.activeElement) === id ? id : null
    const card = taskById.get(id)
    if (pg && card) return away(() => {
      navigate({ kind: 'conversation', id: card.conversationId })
      if (card.threadId) openThread(card.threadId, card.last?.id)
    })
    if (id === open) return mark(from)
    away(() => {
      mark(from)
      setOpen(id)
    })
  }
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      // Of a character being composed, in a field of what is open, they are the keyboard's.
      if (e.isComposing) {
        return
      }
      if (e.key === 'Escape') {
        if (pop) return setPop(null)
        if (open) return closeOpen()
        return
      }
      const el = e.target as HTMLElement | null
      if (el?.closest?.('input,textarea,select,[contenteditable="true"]') || e.metaKey || e.ctrlKey || e.altKey) return
      if (isBoardBehind()) return
      // Both go to a field, which the key still held down would write in.
      if (e.key === '/' || e.key.toLowerCase() === 'n') {
        dropRepeats(e)
      }
      if (e.key === '/') return void (e.preventDefault(), searchRef.current?.focus())
      if (e.key.toLowerCase() === 'n' && canSave) return void (e.preventDefault(), addRef.current?.focus())
      if (e.key === '?') {
        const r = root.current?.querySelector('.bd-help-btn')?.getBoundingClientRect()
        return setPop(pop?.kind === 'help' ? null : { x: (r?.right ?? 600) - 300, y: r?.bottom ?? 80, kind: 'help' })
      }
      // The keys act on the card the keyboard is in, and on no other.
      const here = cardAt(el)
      // On a button, Enter is the button's, and a routine has nothing to open. Held down, a key acts once: what it
      // answered is gone by then, and another question may be in its place.
      if (e.key === 'Enter') return here !== null && !here.startsWith('r:') && !e.repeat && !el?.closest?.('button, a') ? openCard(here) : undefined
      if (open) return
      const order = COLS.map((c) => [...(colsRef.current?.querySelectorAll<HTMLElement>(`[data-col="${c.id}"] [data-card]`) ?? [])].map((x) => x.dataset.card!))
      const from = here ?? lastFocus.current
      const ci = order.findIndex((l) => from && l.includes(from))
      const ri = ci >= 0 ? order[ci]!.indexOf(from!) : -1
      const go = (c: number, r: number): boolean => {
        const l = order[c]
        if (!l?.length) return false
        const id = l[Math.max(0, Math.min(l.length - 1, r))]!
        const node = colsRef.current?.querySelector<HTMLElement>(`[data-card="${id}"]`)
        node?.focus({ preventScroll: true })
        if (node) {
          still.current?.follow(node)
        }
        return true
      }
      if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'j', 'k'].includes(e.key)) {
        e.preventDefault()
        if (ci < 0) return void go(order.findIndex((l) => l.length), 0)
        if (e.key === 'ArrowDown' || e.key === 'j') go(ci, ri + 1)
        else if (e.key === 'ArrowUp' || e.key === 'k') go(ci, ri - 1)
        else {
          const dir = e.key === 'ArrowRight' ? 1 : -1
          for (let c = ci + dir; c >= 0 && c < order.length; c += dir) if (go(c, ri)) break
        }
        return
      }
      if (!here || e.repeat) return
      if (here.startsWith('t:')) {
        const t = tasks.find((x) => `t:${x.id}` === here)
        if (t && e.key.toLowerCase() === 's' && canStart) void start(t, { back: el ?? undefined })
        return
      }
      const t = taskById.get(here)
      const c = t?.asking ?? t ?? byId.get(here)
      if (!c?.last) return
      if (e.key.toLowerCase() === 'a' && c.state === 'approval' && can.decide) {
        const a = inbox.approvals.get(c.last.run?.approvalId ?? '')
        if (a && a.tool !== CONNECT_ACCOUNT) decide(a.id, 'approved') // an account is connected in its card, never approved
      } else if (/^[1-4]$/.test(e.key) && c.state === 'question' && can.answer) {
        const one = single(inbox.questions.get(c.last.id))
        if (one?.options?.[+e.key - 1]) answerOne(c.last.id, +e.key - 1)
      }
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  })

  // ---------- the team, right now ----------
  const mates = team.map((a) => {
    const mine = cards.filter((c) => c.agentId === a.id)
    const waiting = mine.some((c) => c.column === 'you')
    const busy = mine.filter((c) => c.column === 'doing' && c.state === 'working')
    const parts = mine.some((c) => c.column === 'doing' && c.state === 'parts')
    const state = waiting ? 'wait' : busy.length ? 'busy' : 'idle'
    const line = waiting ? <small className="wait">{L('ui.board.waitingForYou')}</small> : busy.length ? <small>{busy[0]!.title}{busy.length > 1 ? ` · +${busy.length - 1}` : ''}</small> : parts ? <small>{L('ui.board.waitingOnTheTeam')}</small> : <small>{L('ui.board.free')}</small>
    return (
      <button key={a.id} className={`bd-mate ${only && only !== a.id ? 'dim' : ''} ${only === a.id ? 'on' : ''} ${over === `who:${a.id}` ? 'drop' : ''}`} data-who={a.id} aria-pressed={only === a.id} onClick={() => setOnly(only === a.id ? null : a.id)}>
        <span className={`bd-ring ${state}`}>
          <svg viewBox="0 0 40 40" aria-hidden="true"><circle className="track" cx="20" cy="20" r="18" fill="none" strokeWidth="2" /><circle className="arc" cx="20" cy="20" r="18" fill="none" strokeWidth="2" strokeDasharray={state === 'wait' ? '113 0' : '28 85'} /></svg>
          <AgentAvatar agent={a} size={30} busy={state === 'busy'} />
        </span>
        <span><b>{a.name}</b>{line}</span>
      </button>
    )
  })
  // The team in one line: who's on something now, who waits on me, how many are free.
  // Only a hand-off waits for a first reply to count as work. A DM records its answer once the work ends.
  const busyIds = new Set(cards.filter((c) => c.column === 'doing' && c.state === 'working' && (!c.delegation || c.replies.length > 0)).map((c) => c.agentId))
  const askingIds = new Set(tasksAll.flatMap((t) => (t.asking ? [t.asking.agentId] : [])))
  const busyTeam = team.filter((a) => busyIds.has(a.id) && !askingIds.has(a.id))
  const askingTeam = team.filter((a) => askingIds.has(a.id))
  const freeN = team.length - busyTeam.length - askingTeam.length

  // ---------- actions on cards ----------
  const decide = (id: string, decision: 'approved' | 'refused'): void => {
    void call('decideApproval', { id, decision }).then(
      () => toast(decision === 'approved' ? L('ui.board.approvedTheAgentContinues') : L('ui.board.refusedNothingWasDone')),
      (e: unknown) => toast(e instanceof Error ? e.message : L('ui.board.couldntRecordTheDecision'))
    )
  }
  const answerOne = (messageId: string, index: number): void => {
    answerDecision(messageId, 0, { chosen: [index] })
    void submitDecisions(messageId)
  }

  const renderCard = (c: BoardTask): ReactNode => (
    <CardView key={c.id} c={c} ctx={ctx} focus={marked === c.id} fresh={fresh.has(c.id)} onOpen={() => (justDragged.current ? undefined : openCard(c.id))} onDecide={decide} onCancel={(id) => void cancelQuestion(id)} onAnswer={answerOne} />
  )
  const renderTask = (t: Task): ReactNode => {
    const a = t.agentId ? agents.get(t.agentId) : undefined
    const conv = t.conversationId ? convs.get(t.conversationId) : undefined
    return (
      <div key={t.id} data-card={`t:${t.id}`} tabIndex={0} className={`bd-card task ${marked === `t:${t.id}` ? 'focus' : ''}`} onPointerDown={(e) => onTaskDown(e, t)} onClick={(e) => !justDragged.current && !isOnStart(e.target) && openCard(`t:${t.id}`)} onKeyDown={(e) => { cardKeys(e, () => { openCard(`t:${t.id}`) }) }} aria-label={t.title}>
        <div className="bd-c-top"><Face agent={a} /><span className="nm">{a?.name ?? L('ui.board.noAgent')}</span><span className="time"><Ago at={t.createdAt} /></span></div>
        <div className="bd-c-title">{t.title}</div>
        {left.has(t.id) && <div className="bd-c-wait"><span>{L('ui.agentPage.unsaved')}</span></div>}
        <div className="bd-c-foot">{t.dueAt ? <span>{L('ui.board.by')} {new Date(t.dueAt).toLocaleDateString(locale(), { day: 'numeric', month: 'short' })}</span> : <span>{L('ui.board.you')}</span>}{takesTask(conv, t.agentId) ? <Where conv={conv} /> : t.conversationId && <span className="where">{L('ui.board.channelUnavailable')}</span>}</div>
        {/* Not `disabled` while its start is on the way: it would lose the keyboard, and Enter again would open the card. `start` does nothing meanwhile. */}
        {canStart && <button className="bd-go" aria-disabled={starting.has(t.id) || undefined} onClick={(e) => { if (!isRepeat(e)) { void start(t, { anchor: e.currentTarget, back: underKeyboard(e) }) } }}>{L('ui.board.start')} <kbd>S</kbd></button>}
      </div>
    )
  }

  const DONE_SHOWN = 5
  const column = (col: Col, lane: Lane, first: boolean): ReactNode => {
    const all = col === 'todo' ? [] : shownCards.filter((c) => c.column === col && lane.has(c.agentId))
    // Feito shows the latest few; the rest are a click away.
    const list = col === 'done' && !allDone && group === 'none' ? all.slice(0, DONE_SHOWN) : all
    const ts = col === 'todo' ? shownTasks.filter((t) => lane.has(t.agentId)) : []
    const rs = col === 'todo' ? shownRoutines.filter((r) => lane.has(r.agentId)) : []
    const empty = !list.length && !ts.length && !rs.length
    return (
      <div key={`${lane.key}:${col}`} className={`bd-col ${col === 'you' && list.length ? 'wait-col' : ''} ${over === col && first ? 'over' : ''}`} data-col={col}>
        {col === 'todo' && first && canSave && <QuickAdd team={team} inputRef={addRef} onCreate={create} />}
        {ts.map(renderTask)}
        {rs.map((r) => {
          const a = agents.get(r.agentId)
          return (
            <div key={`r:${r.id}`} data-card={`r:${r.id}`} tabIndex={-1} className={`bd-card routine ${marked === `r:${r.id}` ? 'focus' : ''}`} aria-label={r.name}>
              <div className="bd-c-top"><Face agent={a} /><span className="nm">{a?.name}</span><span className="time"><Clock /> {new Date(r.nextAt!).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })}</span></div>
              <div className="bd-c-title">{r.name}</div>
              <div className="bd-c-foot">{L('ui.board.routine')}<Where conv={convs.get(r.conversationId)} /></div>
            </div>
          )
        })}
        {list.map(renderCard)}
        {all.length > list.length && <button className="bd-more-done" onClick={() => setAllDone(true)}>{L('ui.board.seeAllAllcountFromToday', { allCount: all.length })} ›</button>}
        {col === 'done' && allDone && group === 'none' && all.length > DONE_SHOWN && <button className="bd-more-done" onClick={() => setAllDone(false)}>{L('ui.board.showFewer')}</button>}
        {empty && col !== 'todo' && group === 'none' && (
          <div className="bd-empty">
            {col === 'you' ? <><Glyph col="done" />{L('ui.board.nothingWaitingForYou')}</> : col === 'doing' ? (over === 'doing' && canStart ? L('ui.board.dropHereToStart') : L('ui.board.nobodyWorkingRightNow')) : L('ui.board.nothingYetToday')}
          </div>
        )}
      </div>
    )
  }

  const leaveQuestion = (): void => {
    pop?.back?.focus({ preventScroll: true })
    setPop(null)
  }

  const heading = useRef<HTMLHeadingElement>(null)
  // The to-do that went while it was open.
  const [wasOpen, setWasOpen] = useState<string | null>(null)
  const openTask = open?.startsWith('t:') ? tasks.find((t) => `t:${t.id}` === open) : undefined
  // A task opens as a task; a part (from a task's story) opens as itself.
  const openC = open && !open.startsWith('t:') ? (taskById.get(open) ?? byId.get(open)) : undefined
  useEffect(() => {
    if (!open || openTask || openC) return
    // Gone while someone may be writing in it: what they write next is for no card. The words of a to-do stay (WentWords).
    mark(null)
    setWasOpen(open.startsWith('t:') ? open.slice(2) : null)
    setOpen(null)
  }, [open, openTask, openC, mark])

  return (
    <div className={`bd ${group === 'none' ? 'flat' : ''}`} ref={root}>
      <BeforeChange onChange={() => { still.current?.look(); lookAgain() }} />
      {files.length > 0 && <BoardDocs files={files} onKept={setInDocs} />}
      <div className="bd-drag" />
      <div className="bd-top">
        <header className="bd-head">
          <div>
            <h1 ref={heading} tabIndex={-1}>{L('ui.board.board')}</h1>
            <div className="bd-date">{new Date(now).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' })}</div>
          </div>
          <div className="bd-grow" />
          <div className="bd-tools">
            <BoardPicker />
            <div className="bd-seg" role="group" aria-label={L('ui.board.group')}>
              <button aria-pressed={group === 'none'} onClick={() => setGroup('none')}>{L('ui.board.all')}</button>
              <button aria-pressed={group === 'agent'} onClick={() => setGroup('agent')}>{L('ui.board.byAgent')}</button>
              {headsOf(team).length > 0 && <button aria-pressed={group === 'sector'} onClick={() => setGroup('sector')}>{L('ui.board.bySector')}</button>}
            </div>
            <label className="bd-field">
              <Search />
              <input ref={searchRef} type="search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => {
                if (e.key === 'Escape' && e.nativeEvent.isComposing) {
                  // It only gives up on an accent, but the browser itself clears a search field with any Esc.
                  e.preventDefault()
                } else if (e.key === 'Escape') {
                  e.currentTarget.blur()
                  setQ('')
                }
              }} placeholder={L('ui.board.search')} aria-label={L('ui.board.searchCards')} />
              <kbd>/</kbd>
            </label>
            <button className="bd-icon-btn bd-help-btn" aria-label={L('ui.board.keyboardShortcuts')} onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              setPop(pop?.kind === 'help' ? null : { x: r.right - 300, y: r.bottom + 8, kind: 'help' })
            }}>?</button>
            {canSave && <button className="bd-btn ink" onClick={() => addRef.current?.focus()}>{L('ui.board.newTask')} <kbd>N</kbd></button>}
          </div>
        </header>
        <WentWords heading={heading} left={left} onMake={canSave ? async (words) => (await add(words)) !== undefined : undefined} wasOpen={wasOpen} />
        {team.length > 0 && (
          <div className="bd-now" role="group" aria-label={L('ui.board.teamNow')}>
            <span className="bd-now-faces">
              {[...askingTeam, ...busyTeam].map((a) => (
                <button key={a.id} data-who={a.id} className={`${only === a.id ? 'on' : ''} ${over === `who:${a.id}` ? 'drop' : ''}`} title={a.name} aria-pressed={only === a.id} onClick={() => setOnly(only === a.id ? null : a.id)}>
                  <AgentAvatar agent={a} size={24} busy={busyIds.has(a.id)} alone />
                </button>
              ))}
            </span>
            <span><b>{busyTeam.length}</b> {L('ui.board.doing2')}</span>
            {askingTeam.length > 0 && <span className="w">· {L('ui.board.namesWaitingForYou', { names: names(askingTeam.map((a) => a.name)) })}</span>}
            <span className="free">· {L('ui.board.freenFree', { freeN })}</span>
            {only && <button className="bd-now-clear" onClick={() => setOnly(null)}>{L('ui.board.onlyName', { name: agents.get(only)?.name ?? '' })} ✕</button>}
            <span className="bd-grow" />
            <button className="bd-now-toggle" aria-expanded={showTeam} onClick={() => setShowTeam(!showTeam)}>{showTeam ? L('ui.board.hideTheTeam') : L('ui.board.seeTheTeam')} ›</button>
          </div>
        )}
        {team.length > 0 && showTeam && <div className="bd-team">{mates}</div>}
        {stuck.length > 0 && (
          <div className="bd-stuck">
            {(allStuck ? stuck : stuck.slice(0, 2)).map((c) => {
              const a = agents.get(c.agentId)
              const paused = c.state === 'paused'
              return (
                <div key={c.id} className={`bd-stuck-row ${paused ? 'paused' : ''}`}>
                  <span className="bd-bang">{paused ? '‖' : '!'}</span>
                  <Face agent={a} />
                  <span className="bd-stuck-msg"><b>{a?.name}</b> {paused ? L('ui.board.pausedOn') : L('ui.board.stoppedOn')} “{c.title}” {c.last?.run?.error && <em>· {firstLine(c.last.run.error)}</em>}</span>
                  <span className="bd-grow" />
                  <button className="bd-btn quiet sm" onClick={() => openCard(c.id)}>{L('ui.board.see')}</button>
                  {c.last?.run && (paused || canContinue(c.last.run) ? can.continue && <button className="bd-btn ink sm" onClick={ownClick(() => continueRun(c.last!.id))}>{L('ui.board.continue')}</button> : can.retry && RETRYABLE.has(c.last.run.status) && <button className="bd-btn ink sm" onClick={ownClick(() => retryRun(c.last!.id))}>{L('ui.board.tryAgain')}</button>)}
                </div>
              )
            })}
            {stuck.length > 2 && (
              <button className="bd-stuck-more" onClick={() => setAllStuck(!allStuck)}>
                {allStuck ? L('ui.board.showFewer') : L('ui.board.stuckcountStoppedNames', { stuckCount: stuck.length - 2, names: names(stuck.slice(2).map((c) => agents.get(c.agentId)?.name ?? '').filter((n, i, all) => all.indexOf(n) === i)) })} ›
              </button>
            )}
          </div>
        )}
      </div>
      <div className="bd-wrap" ref={wrapRef} onPointerDown={(e) => open && !(e.target as HTMLElement).closest('[data-card], button, input, a') && closeBeside()}>
        <div className="bd-cols" ref={colsRef} {...watch} {...presses}>
          {COLS.map((col) => {
            const n = col.id === 'todo' ? shownTasks.length + shownRoutines.length : shownCards.filter((c) => c.column === col.id).length
            return (
              <div key={`h:${col.id}`} className={`bd-ch ${col.id === 'you' && n ? 'wait' : ''}`}>
                <Glyph col={col.id} /><h2>{col.name()}</h2><span className="n">{n}</span>{col.hint && <span className="hint">{col.hint()}</span>}
              </div>
            )
          })}
          {lanes.map((lane, i) => {
            if (group !== 'none') {
              const count = shownCards.filter((c) => lane.has(c.agentId) && c.column !== 'done').length + shownTasks.filter((t) => lane.has(t.agentId)).length
              const any = count || shownCards.some((c) => lane.has(c.agentId)) || shownRoutines.some((r) => lane.has(r.agentId))
              // Nothing open and nothing done today: one line at the end, not a row of empty boxes.
              if (!any) return null
              return [
                <div key={`l:${lane.key}`} className="bd-lane">{lane.label}<small>{L('ui.board.countOpen', { count })}</small></div>,
                ...COLS.map((col) => column(col.id, lane, i === 0))
              ]
            }
            return COLS.map((col) => column(col.id, lane, true))
          })}
          {group !== 'none' && (() => {
            const idle = lanes.filter((lane) => lane.key !== '_' && !shownCards.some((c) => lane.has(c.agentId)) && !shownTasks.some((t) => lane.has(t.agentId)) && !shownRoutines.some((r) => lane.has(r.agentId)))
            if (!idle.length) return null
            const label = (lane: Lane): string => (group === 'agent' ? (agents.get(lane.key)?.name ?? '') : (() => { const h = agents.get(lane.key); return h ? sectorName(h, L('ui.board.sectorOf')) : '' })())
            return <div className="bd-idle">{L('ui.board.nothingOpen')}{idle.map(label).filter(Boolean).join(', ')}</div>
          })()}
        </div>
      </div>

      {openC && <CardPanel key={openC.id} c={openC} ctx={ctx} onNav={setOpen} onClose={() => setOpen(null)} onAgain={canSave && canStart && agents.has(openC.agentId) && (convs.get(openC.conversationId)?.kind !== 'channel' || !!convs.get(openC.conversationId)?.members.includes(openC.agentId)) ? async (c) => {
        const t = await add({ title: c.title, agentId: c.agentId, ...(convs.get(c.conversationId)?.kind === 'channel' ? { conversationId: c.conversationId } : {}) })
        if (t) {
          setOpen(null)
          void start(t)
        }
      } : undefined} />}
      {openTask && <TaskPanel key={openTask.id} t={openTask} team={team} conversations={conversations} leave={leaveTask} canSave={canSave} canStart={canStart} {...(agentsOff === undefined ? {} : { agentsOff })} starting={starting.has(openTask.id)} onClose={() => setOpen(null)} save={async (wants) => await save(openTask, wants)} change={(wants) => void change(openTask, wants)} onStart={(t, back) => void start(t, { back })} onRemove={serves('removeTask') ? async (t) => {
        setOpen(null)
        try {
          await removeToDo(t.id, async () => {
            await call('removeTask', { id: t.id })
          })
        } catch (e) {
          toast(e instanceof Error && e.message ? e.message : L('ui.board.couldntDeleteTheTask'))
        }
      } : undefined} />}

      {pop && (
        <Pop x={pop.x} y={pop.y} asks={pop.task === undefined ? undefined : { about: `t:${pop.task}`, back: pop.back, label: L('ui.board.whoDoesIt'), onLeave: leaveQuestion }} onClose={() => setPop(null)}>
          {pop.kind === 'help' ? (
            <div className="bd-help">
              <h4>{L('ui.board.shortcuts')}</h4>
              {([[L('ui.board.move'), ['←', '↑', '↓', '→'], true], [L('ui.board.openTheCard'), ['Enter'], true], [L('ui.board.approve'), ['A'], can.decide], [L('ui.board.answer2'), ['1', '2', '3'], can.answer], [L('ui.board.start'), ['S'], canStart], [L('ui.board.newTask'), ['N'], canSave], [L('ui.board.search'), ['/'], true], [L('ui.board.close'), ['Esc'], true]] as [string, string[], boolean][]).filter(([, , on]) => on).map(([what, keys]) => (
                <div key={what}><span>{what}</span><span>{keys.map((k) => <kbd key={k}>{k}</kbd>)}</span></div>
              ))}
              {canStart && canSave && <p style={{ margin: '10px 0 0' }}>{L('ui.board.dragATaskFromToDoToDoing')}</p>}
            </div>
          ) : (
            <>
              <p>{L('ui.board.whoDoesIt')}</p>
              {candidates(tasks.find((x) => x.id === pop.task)).map((a) => (
                <button key={a.id} role="menuitem" onClick={() => {
                  const t = tasks.find((x) => x.id === pop.task)
                  leaveQuestion()
                  if (t) void start(t, { back: pop.back, who: a.id })
                }}><AgentAvatar agent={a} size={26} /><span>{a.name} <span style={{ color: 'var(--text-3)' }}>· {a.role}</span></span></button>
              ))}
            </>
          )}
        </Pop>
      )}
    </div>
  )
}

// Whether a click fell on the start button of a to-do's card, or on its letter. It is the button's, also while a start is on its way, and not the card's.
const isOnStart = (place: EventTarget): boolean => place instanceof HTMLElement && place.closest('.bd-go') !== null

// How a start was asked for. `anchor`: the button pressed, for "Who does it?" to open by it. `back`: what had the keyboard,
// when it was with it. `who`: the agent picked there.
interface Asking {
  anchor?: HTMLElement
  back?: HTMLElement | undefined
  who?: string
}

// A question is a menu of its answers, `about` a card. `back`: what had the keyboard, when it was asked with it. The question
// has it then, until `onLeave`.
interface Question {
  about: string
  back: HTMLElement | undefined
  label: string
  onLeave: () => void
}

// The keyboard goes to the first answer. The key that asked, still held down, answers nothing: it would start the work of that
// agent. Returns what to call as the question closes.
const toAnswers = (question: HTMLElement | null): (() => void) => {
  const letEnterGo = followEnter()
  const letSpaceGo = followSpace()
  itemsOf(question)[0]?.focus({ preventScroll: true })
  return () => {
    letEnterGo()
    letSpaceGo()
  }
}

function Pop({ x, y, asks, onClose, children }: { x: number; y: number; asks: Question | undefined; onClose: () => void; children: ReactNode }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  // A press on the start button of its to-do, as the second of a double click, isn't one away from the question.
  const from = asks && `[data-card="${asks.about}"] .bd-go`
  const back = asks?.back
  const isQuestion = asks !== undefined
  const leave = useEffectEvent(() => asks?.onLeave())
  useEffect(() => (isQuestion ? takeEsc(() => leave()) : undefined), [isQuestion])
  useLayoutEffect(() => (back ? toAnswers(ref.current) : undefined), [back])
  const [at, setAt] = useState({ left: x, top: y })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    setAt({ left: Math.max(12, Math.min(x, innerWidth - w - 12)), top: Math.max(12, y + h > innerHeight - 12 ? Math.min(y - h - 16, innerHeight - h - 12) : y) })
  }, [x, y])
  useEffect(() => {
    const away = (e: PointerEvent): void => {
      if (!ref.current?.contains(e.target as Node) && !(from !== undefined && e.target instanceof HTMLElement && e.target.closest(from))) onClose()
    }
    const t = setTimeout(() => addEventListener('pointerdown', away))
    return () => {
      clearTimeout(t)
      removeEventListener('pointerdown', away)
    }
  }, [from, onClose])
  useEffect(() => {
    const tabbed = (event: KeyboardEvent): void => {
      const menu = ref.current
      // A mouse-opened question leaves focus on the board. Tab moves on from there, but the title can still be edited.
      if (isQuestion && !event.isComposing && event.key === 'Tab' && event.target instanceof Node && menu !== null && !menu.contains(event.target)) {
        onClose()
      }
    }
    document.addEventListener('keydown', tabbed, true)
    return () => { document.removeEventListener('keydown', tabbed, true) }
  }, [isQuestion, onClose])
  return (
    <div className="bd-pop" ref={ref} style={at} {...(asks && {
      'aria-label': asks.label,
      'data-about': asks.about,
      onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
        stepInMenu(e)
        // Tab goes on from where it was asked.
        if (e.key === 'Tab' && back) {
          asks.onLeave()
        }
      },
      role: 'menu'
    })}>{children}</div>
  )
}

// ---------- quick add, with @ for the agent ----------

function QuickAdd({ team, inputRef, onCreate }: { team: Agent[]; inputRef: RefObject<HTMLInputElement | null>; onCreate: (text: string) => Promise<boolean> }): ReactNode {
  const [text, setText] = useState('')
  const [mention, setMention] = useState<{ at: number; hits: Agent[]; sel: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const tagged = (() => {
    const m = /@([\p{L}\p{N}_.-]+)/u.exec(text)
    return m ? team.find((a) => fold(a.name) === fold(m[1]!) || fold(a.handle) === fold(m[1]!)) : undefined
  })()
  const look = (value: string, caret: number): void => {
    const m = /@([\p{L}\p{N}_.-]*)$/u.exec(value.slice(0, caret))
    if (!m) return setMention(null)
    const hits = team.filter((a) => fold(a.name).startsWith(fold(m[1]!)) || fold(a.handle).startsWith(fold(m[1]!)))
    setMention(hits.length ? { at: caret - m[0].length, hits, sel: 0 } : null)
  }
  const pick = (a: Agent): void => {
    const el = inputRef.current!
    const caret = el.selectionStart ?? text.length
    const next = `${text.slice(0, mention!.at)}@${a.name} ${text.slice(caret).trimStart()}`
    setText(next)
    setMention(null)
    requestAnimationFrame(() => {
      el.focus()
      const at = mention!.at + a.name.length + 2
      el.setSelectionRange(at, at)
    })
  }
  const key = async (e: ReactKeyboardEvent<HTMLInputElement>): Promise<void> => {
    if (isHeldOrComposing(e.nativeEvent)) {
      return
    }
    if (mention) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const n = mention.hits.length
        return setMention({ ...mention, sel: (mention.sel + (e.key === 'ArrowDown' ? 1 : n - 1)) % n })
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        return pick(mention.hits[mention.sel]!)
      }
      if (e.key === 'Escape') return void (e.stopPropagation(), setMention(null))
    }
    if (e.key === 'Escape') return e.currentTarget.blur()
    if (e.key === 'Enter' && text.trim() && !busy) {
      e.preventDefault()
      setBusy(true)
      const ok = await onCreate(text)
      setBusy(false)
      if (ok) setText('')
    }
  }
  return (
    <label className="bd-add">
      <span className="plus">+</span>
      <input ref={inputRef} value={text} maxLength={MAX_TASK_TITLE + 40} placeholder={L('ui.board.newTaskToPickWhoDoesIt')} aria-label={L('ui.board.newTask')} autoComplete="off" onChange={(e) => (setText(e.target.value), look(e.target.value, e.target.selectionStart ?? e.target.value.length))} onKeyDown={(e) => void key(e)} onBlur={() => setTimeout(() => setMention(null), 120)} />
      {tagged && <span className="bd-who-tag"><AgentAvatar agent={tagged} size={18} />{tagged.name}</span>}
      {mention && (
        <div className="bd-mention" onMouseDown={(e) => e.preventDefault()}>
          {mention.hits.map((a, i) => (
            <button key={a.id} type="button" aria-selected={i === mention.sel} onClick={() => pick(a)}><AgentAvatar agent={a} size={26} />{a.name}<small>{a.role}</small></button>
          ))}
        </div>
      )}
    </label>
  )
}

// ---------- a card ----------

// Where a card is, in a few words (a part in the open card's team, an agent's line on top).
function statusOf(k: BoardCard, ctx: Ctx): string {
  if (k.column === 'done') return k.last?.run?.cancelled ? L('ui.board.questionCancelled') : k.state === 'stopped' ? L('ui.board.stopped') : firstLine(k.last?.text ?? '') || L('ui.board.done2')
  if (k.column === 'you') return k.state === 'approval' ? L('ui.board.wantsYourApproval') : L('ui.board.askedYou')
  if (k.column === 'stuck') return firstLine(k.last?.run?.error ?? '') || L('ui.board.stopped2')
  if (k.state === 'asked-up') return L('ui.board.askedWaitingon', { waitingOn: k.waitingOn })
  if (k.state === 'other') return L('ui.board.waitingForWaitingon', { waitingOn: k.waitingOn })
  if (k.state === 'parts') {
    const open = k.parts.map((p) => ctx.cards.get(p)).filter((x) => x && x.column !== 'done').map((x) => ctx.agents.get(x!.agentId)?.name ?? '')
    return L('ui.board.waitingOnNames', { names: names(open) })
  }
  return liveStep(k) ?? L('ui.board.working')
}

const single = (q: { decisions?: { kind: string; options?: { label: string }[] }[] } | undefined): { options?: { label: string }[] } | undefined => (q?.decisions?.length === 1 && q.decisions[0]!.kind === 'single' ? q.decisions[0] : undefined)

// Who's on a task, in a few words: "Otto e Xavi fazendo · Davi ✓", or just its agent.
function crewLine(c: BoardTask, ctx: Ctx): string {
  const name = (m: CrewMember): string => ctx.agents.get(m.agentId)?.name ?? ''
  if (c.family.length <= 1) return ctx.agents.get(c.agentId)?.name ?? L('ui.board.agent')
  const of = (s: CrewMember['state']): string[] => c.crew.filter((m) => m.state === s).map(name)
  const working = of('working')
  const done = of('done')
  const waiting = c.crew.filter((m) => m.state === 'waiting' && m.agentId !== c.agentId).map(name)
  const head = working.length ? L('ui.board.namesOnIt', { names: names(working) }) : waiting.length ? L('ui.board.waitingOnNames', { names: names(waiting) }) : (ctx.agents.get(c.agentId)?.name ?? '')
  return done.length && c.column !== 'done' ? `${head} · ${names(done)} ✓` : head
}

function Crew({ c, ctx, live }: { c: BoardTask; ctx: Ctx; live?: boolean }): ReactNode {
  // The ones on it now first; the one who split it shows only when nobody else is on it.
  const shown = c.family.length <= 1 ? [{ agentId: c.agentId, state: 'working' as const }] : c.crew.filter((m) => m.state !== 'done' && !(m.agentId === c.agentId && m.state === 'waiting' && c.crew.length > 1)).slice(0, 3)
  const list = shown.length ? shown : [{ agentId: c.agentId, state: 'done' as const }]
  // The line beside them (crewLine) names those at work, or else those waited for, or else who split it. Anyone else's face says the name.
  const first = c.crew.find((m) => m.state === 'working') ?? c.crew.find((m) => m.state === 'waiting' && m.agentId !== c.agentId)
  const named = (m: Pick<CrewMember, 'agentId' | 'state'>): boolean => c.family.length <= 1 || (first ? m.state === first.state : m.agentId === c.agentId)
  return (
    <span className="bd-crew">
      {list.map((m) => <span key={m.agentId} className="bd-crew-face"><AgentAvatar agent={ctx.agents.get(m.agentId) ?? { name: '?', color: 'graphite' }} size={18} busy={live && m.state === 'working'} alone={!named(m)} /></span>)}
    </span>
  )
}

// Behind a window or a menu, "Who does it?" being one, the keys of the board do nothing on the cards.
const isBoardBehind = (): boolean => document.querySelector('.modal, .dialog, [role="menu"], [role="dialog"]:not(.bd-side)') !== null

// Enter and Space on a card and on the buttons in it. That Enter opens the card is the page's to hear.
const cardKeys = (e: ReactKeyboardEvent, onOpen: () => void): void => {
  if (e.key === 'Enter' && e.repeat) {
    // Held down, it presses a button again and again, which may be the one of the task's next part by then, or be on again after a refusal.
    e.preventDefault()
  } else if (e.key === ' ' && e.target === e.currentTarget) {
    // On a button, Space is the button's. Held down on one, it is over the card once that is answered.
    e.preventDefault()
    if (!e.repeat && !isBoardBehind()) {
      onOpen()
    }
  }
}

function CardView({ c, ctx, focus, fresh, onOpen, onDecide, onCancel }: { c: BoardTask; ctx: Ctx; focus: boolean; fresh: boolean; onOpen: () => void; onDecide: (id: string, d: 'approved' | 'refused') => void; onCancel: (messageId: string) => void; onAnswer?: (messageId: string, i: number) => void }): ReactNode {
  const a = ctx.agents.get(c.agentId)
  const conv = ctx.convs.get(c.conversationId)
  const live = c.column === 'doing' && c.crew.some((m) => m.state === 'working')
  const cls = `bd-card ${live ? 'live' : ''} ${c.column === 'you' ? 'wait' : ''} ${c.column === 'done' ? 'done' : ''} ${fresh ? 'fresh' : ''} ${focus ? 'focus' : ''}`
  const stop = (e: ReactMouseEvent): void => e.stopPropagation()
  const parts = c.family.length - 1
  const ready = c.family.slice(1).filter((k) => k.column === 'done').length
  const openRequests = c.family.filter((part) => part.delegation?.state === 'open')
  let body: ReactNode
  if (c.column === 'done') {
    const cancelled = !!c.last?.run?.cancelled // the person dismissed its question: not a result, so grey like a stop
    const result = c.delegation?.state === 'cancelled' ? L('ui.conversation.cancelled2') : c.state === 'stopped' ? L('ui.board.stoppedBeforeFinishing') : cancelled ? L('ui.board.questionCancelled2') : firstLine(c.last?.text ?? '') || (c.parts.length ? L('ui.board.teamDelivered') : L('ui.board.done3'))
    body = (
      <>
        <div className="bd-done-row"><Face agent={a} alone /><div className="bd-c-title">{c.title}</div><span className="time">{c.endedAt ? new Date(c.endedAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : ''}</span></div>
        <div className={`bd-res ${c.state === 'stopped' || cancelled ? 'stopped' : ''}`}><Check /><span>{result}</span></div>
        <DocBoardLine artifactIds={filesOf(c)} kept={ctx.inDocs} />
      </>
    )
  } else if (c.column === 'you') {
    // What waits on me may be a part, deep in the task: the card says who asks, and what.
    const q = c.asking ?? c
    const asker = ctx.agents.get(q.agentId)
    const approval = q.state === 'approval' ? ctx.inbox.approvals.get(q.last?.run?.approvalId ?? '') : undefined
    const question = q.state === 'question' ? ctx.inbox.questions.get(q.last?.id ?? '') : undefined
    const inChat = (q.state === 'approval' && !approval) || (q.state === 'question' && !question && !q.last?.run)
    const text = inChat ? firstLine(q.last?.text ?? '') : approval ? approval.why || `${approval.connectorName} · ${approval.tool}` : (question?.decisions?.[0]?.question ?? question?.text ?? q.last?.run?.question ?? '')
    body = (
      <>
        <div className="bd-c-top"><Face agent={asker} /><span className="nm">{asker?.name ?? L('ui.board.agent')}</span><span className="st">{q.state === 'approval' ? L('ui.board.wantsApproval') : L('ui.board.asked')}</span></div>
        <div className="bd-c-title">{c.title}</div>
        {text && <div className="bd-ask"><b>{asker?.name}:</b> {text}</div>}
        <div className="bd-acts" onClick={stop}>
          {inChat ? (
            <button className="bd-btn ink sm" onClick={onOpen}>{L('ui.board.openInTheConversation')}</button>
          ) : approval?.tool === CONNECT_ACCOUNT ? (
            // Asked to connect my own account: done in its card, which the task opens.
            <>
              <button className="bd-btn go sm" onClick={onOpen}>{L('ui.board.connectMyAccount')}</button>
              {ctx.can.decide && <button className="bd-btn quiet sm" onClick={ownClick(() => onDecide(approval.id, 'refused'))}>{L('ui.board.notNow')}</button>}
            </>
          ) : approval ? (
            ctx.can.decide && (
              <>
                <button className="bd-btn go sm" onClick={ownClick(() => onDecide(approval.id, 'approved'))}>{L('ui.board.approve')}</button>
                <button className="bd-btn quiet sm" onClick={ownClick(() => onDecide(approval.id, 'refused'))}>{L('ui.board.refuse')}</button>
              </>
            )
          ) : (
            <>
              <button className="bd-btn ink sm" onClick={onOpen}>{L('ui.board.answer2')}</button>
              {question?.decisions?.length && ctx.can.cancelQuestion ? <button className="bd-btn quiet sm" onClick={ownClick(() => onCancel(question.id))}>{L('ui.board.cancel')}</button> : null}
            </>
          )}
          {parts > 0 && <span className="bd-of">{L('ui.board.askedOfNameReadyOfPartsDone', { name: a?.name ?? '', ready, parts })}</span>}
        </div>
      </>
    )
  } else {
    const waitLine =
      c.family.length <= 1 && c.state === 'asked-up' ? L('ui.board.askedWaitingon2', { waitingOn: c.waitingOn })
      : c.family.length <= 1 && c.state === 'other' ? L('ui.board.waitingForWaitingon2', { waitingOn: c.waitingOn })
      : undefined
    const since = c.family.flatMap((k) => k.replies.map((r) => r.at))
    body = (
      <>
        <div className="bd-c-top">
          <Crew c={c} ctx={ctx} live={live} />
          <span className="nm">{crewLine(c, ctx)}</span>
          <span className="time">{live && <Typing />}<Since at={since.length ? Math.min(...since) : c.at} /></span>
        </div>
        <div className="bd-c-title">{c.title}</div>
        {waitLine && <div className="bd-c-wait"><Hourglass /><span>{waitLine}</span></div>}
        {(parts > 0 || conv?.kind === 'channel') && (
          <div className="bd-c-foot">
            {parts > 0 && <span className="bd-bar" aria-label={L('ui.board.readyOfPartsPartsDone', { ready, parts })}><i style={{ width: `${Math.round((ready / parts) * 100)}%` }} /></span>}
            {parts > 0 && <span>{L('ui.board.readyOfPartsParts', { ready, parts })}</span>}
            {conv?.kind === 'channel' && <Where conv={conv} />}
          </div>
        )}
      </>
    )
  }
  return (
    <div data-card={c.id} tabIndex={0} className={cls} onClick={onOpen} aria-label={`${c.title}, ${a?.name ?? ''}`} onKeyDown={(e) => { cardKeys(e, onOpen) }}>
      {body}
      {ctx.can.cancelRequest && openRequests.map((part) => <DelegationActions key={part.id} delegation={part.delegation} board label={openRequests.length > 1 ? part.delegation?.text : undefined} />)}
    </div>
  )
}

// ---------- the open card ----------

const PILL: Record<BoardCard['column'], () => string> = { doing: () => L('ui.board.doing'), you: () => L('ui.board.needsYou'), done: () => L('ui.board.done'), stuck: () => L('ui.board.stopped3') }

const BEAT_MARK: Record<CrewMember['state'], () => string> = { working: () => L('ui.board.onIt'), you: () => L('ui.board.waitingForYou2'), waiting: () => L('ui.board.queued'), done: () => '✓', stuck: () => L('ui.board.stopped2') }

// A task's story, one line per step of the team: who asked, who split it, each part (nested when a
// part was handed on again). A line opens that agent's part, with its steps.
function Story({ task, ctx, onNav }: { task: BoardTask; ctx: Ctx; onNav: (id: string) => void }): ReactNode {
  const time = (at: number): string => new Date(at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })
  return (
    <ol className="bd-story">
      {storyOf(task).map((b, i) => {
        const ag = b.agentId ? ctx.agents.get(b.agentId) : undefined
        const who = b.kind === 'asked' ? (b.by?.kind === 'routine' ? L('ui.board.routineName', { name: b.by.name }) : (b.by?.name ?? '')) : (ag?.name ?? '')
        const to = ctx.agents.get(task.agentId)?.name ?? ''
        const what =
          b.kind === 'asked' ? (b.by?.kind === 'routine' ? L('ui.board.ranForTo', { to }) : L('ui.board.askedTo', { to }))
          : b.kind === 'split' ? L('ui.board.splitItIntoTitle', { title: b.title })
          : b.kind === 'delivered' ? L('ui.board.putThePartsTogetherAndDelivered')
          : b.title
        const opens = b.kind === 'part'
        const line = (
          <>
            <span className="face">{ag ? <AgentAvatar agent={ag} size={20} busy={b.state === 'working'} /> : <span className="bd-me-dot" />}</span>
            <span className="tx"><b>{who}</b> {what}</span>
            {b.kind === 'part' && <span className={`mark ${b.state}`}>{BEAT_MARK[b.state]()}</span>}
            <span className="at">{time(b.at)}</span>
          </>
        )
        return (
          <li key={`${b.cardId}:${b.kind}:${i}`} style={{ paddingLeft: `${Math.max(0, b.depth - 1) * 22}px` }} className={b.state === 'you' && b.kind === 'part' ? 'you' : ''}>
            {opens ? <button onClick={() => onNav(b.cardId)}>{line}</button> : <div>{line}</div>}
          </li>
        )
      })}
    </ol>
  )
}

function CardPanel({ c, ctx, onNav, onClose, onAgain }: { c: BoardCard; ctx: Ctx; onNav: (id: string) => void; onClose: () => void; onAgain?: (c: BoardCard) => void }): ReactNode {
  const task = ctx.tasks.get(c.id)
  const team = task && task.family.length > 1 ? task : undefined
  // What waits on me may be a part of it: the decision is that part's.
  const q = task?.asking ?? c
  const a = ctx.agents.get(c.agentId)
  const conv = ctx.convs.get(c.conversationId)
  const parent = c.parent ? ctx.cards.get(c.parent) : undefined
  const request = useStore((s) => (c.requestId ? (s.messages[c.conversationId] ?? []).find((m) => m.id === c.requestId) : undefined))
  const people = useStore((s) => s.people.length > 1)
  const [showSteps, setShowSteps] = useState(!team)
  const [details, setDetails] = useState<Set<string>>(new Set())
  const [draft, setDraft] = useState('')
  const area = useRef<HTMLTextAreaElement>(null)
  const last = c.last
  const run = last?.run
  const approval = q.state === 'approval' ? ctx.inbox.approvals.get(q.last?.run?.approvalId ?? '') : undefined
  const question = q.state === 'question' && q.last ? ctx.inbox.questions.get(q.last.id) : undefined
  const qAgent = ctx.agents.get(q.agentId)
  // Answered, one part's request gives its place to the next one's: a card of its own (`key`), so nothing open or
  // written on the first goes to the second, and Enter still held down on its button doesn't answer the other unread.
  const asks = { ...useRequestFocus(), role: 'group', className: 'bd-box answer-place', 'aria-label': L('ui.board.nameAsks', { name: qAgent?.name ?? '' }) }
  const steps = stepsOf(c)
  const briefIds = c.replies.filter((r) => r.run?.brief).map((r) => r.id)
  const whole = useWholeSteps(briefIds, showSteps && briefIds.length > 0)
  const cost = costOf(c)
  const kids = c.parts.map((p) => ctx.cards.get(p)).filter((k): k is BoardCard => !!k)
  const artifacts = c.replies.flatMap((r) => r.run?.artifactIds ?? [])
  const plainQuestion = q === c && c.state === 'question' && !question?.decisions?.length
  useEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(120, el.scrollHeight)}px`
  }, [draft])
  const send = (): void => {
    const t = draft.trim()
    if (!t) return
    sendMessage(c.conversationId, t, [], c.threadId)
    setDraft('')
    toast(L('ui.board.sentToTheAgent', { name: a?.name, hasName: a?.name != null }))
  }
  const goConversation = (): void => {
    navigate({ kind: 'conversation', id: c.conversationId, message: c.threadId ?? c.requestId ?? last?.id })
    if (c.threadId) openThread(c.threadId)
  }
  const chat: { me: boolean; text: string; id: string }[] = [
    ...(request && request.text.trim() ? [{ me: request.author.kind === 'person', text: request.text, id: request.id }] : []),
    ...c.replies.filter((r) => r.text.trim() && !(c.column === 'done' && r === last)).map((r) => ({ me: false, text: r.text, id: r.id }))
  ]
  const by = c.by.kind === 'routine' ? L('ui.board.runByTheRoutineName', { name: c.by.name }) : c.by.kind === 'agent' ? L('ui.board.askedByName', { name: c.by.name }) : L('ui.board.askedByName', { name: c.by.name })
  const where = conv ? (conv.kind === 'channel' ? L('ui.board.inName', { name: conv.name }) : L('ui.board.inTheDm')) : ''
  const working = c.column === 'doing' && c.state === 'working'
  return (
    <aside className="bd-side" role="dialog" aria-label={c.title}>
      <div className="bd-side-body">
        <div className="bd-side-top">
          {team ? (
            <>
              <span className="bd-crew big">{team.crew.map((m) => <span key={m.agentId} className="bd-crew-face"><AgentAvatar agent={ctx.agents.get(m.agentId) ?? { name: '?', color: 'graphite' }} size={30} busy={m.state === 'working'} /></span>)}</span>
              <div><b>{names(team.crew.map((m) => ctx.agents.get(m.agentId)?.name ?? ''))}</b><small>{L('ui.board.familycountPartsFamilycount2Done', { familyCount: team.family.length - 1, familyCount2: team.family.slice(1).filter((k) => k.column === 'done').length })}</small></div>
            </>
          ) : (
            <>
              <Face agent={a} size={44} busy={working} />
              <div><b>{a?.name}</b><small>{a?.role}</small></div>
            </>
          )}
          <span className="bd-grow" />
          <span className={`bd-pill ${c.column}`}>{PILL[c.column]()}</span>
          <button className="bd-icon-btn" onClick={onClose} aria-label={L('ui.board.close')}>✕</button>
        </div>
        {parent && <div className="bd-crumb">↳ {L('ui.board.partOf')} <button onClick={() => onNav(parent.id)}>{parent.title}</button> · {ctx.agents.get(parent.agentId)?.name}</div>}
        <h3>{c.title}</h3>
        <div className="bd-by">
          {by} · {where} · {ago(c.at)}
          {working && c.replies[0] && <> · {L('ui.board.workingFor')} <Since at={c.replies[0].at} /></>}
        </div>

        {approval && <div key={approval.id} {...asks}>{q !== c && <div className="bd-box-who">{L('ui.board.nameAsks', { name: qAgent?.name ?? '' })}</div>}<ApprovalCard approval={approval} /></div>}
        {question && q.last && (
          <div key={q.last.id} {...asks}>
            <QuestionCard id={q.last.id} agentName={qAgent?.name} askedTo={question.askedTo} question={question.text} {...(question.decisions ? { decisions: question.decisions, ...(question.answers ? { answers: question.answers } : {}) } : {})} answered={false} inbox />
          </div>
        )}
        {c.column === 'stuck' && run?.error && <div className="bd-box bad"><b>{c.state === 'paused' ? L('ui.board.paused') : L('ui.board.stopped4')}</b> {run.error}</div>}

        {c.column === 'done' && (
          <>
            <div className="bd-sec">{L('ui.board.result')}</div>
            <div className="bd-reply">{last?.text.trim() ? <ReplyText text={last.text} /> : <p>{c.state === 'stopped' ? L('ui.board.stoppedBeforeFinishing2') : L('ui.board.doneWithNoTextInTheReply')}</p>}</div>
          </>
        )}
        {artifacts.length > 0 && <div className="bd-outs">{artifacts.map((id) => <ArtifactCard key={id} id={id} />)}</div>}

        {team ? (
          <>
            <div className="bd-sec">{L('ui.board.history')}</div>
            <Story task={team} ctx={ctx} onNav={onNav} />
          </>
        ) : kids.length > 0 && (
          <>
            <div className="bd-sec">{L('ui.board.teamKidscountOfKidscount2', { kidsCount: kids.filter((k) => k.column === 'done').length, kidsCount2: kids.length })}</div>
            <div className="bd-tree">
              {kids.map((k) => {
                const ka = ctx.agents.get(k.agentId)
                return (
                  <button key={k.id} onClick={() => onNav(k.id)}>
                    <Face agent={ka} size={30} />
                    <span className="tx"><b>{k.title}</b><small>{ka?.name} · {statusOf(k, ctx)}</small></span>
                    <span className={`bd-pill ${k.column}`}>{PILL[k.column]()}</span>
                  </button>
                )
              })}
            </div>
          </>
        )}

        {(steps.length > 0 || c.state === 'parts') && !showSteps && (
          <button className="bd-sec bd-sec-btn" onClick={() => setShowSteps(true)}>› {L('ui.board.nameSStepsStepscount', { name: a?.name ?? '', stepsCount: steps.length })}</button>
        )}
        {(steps.length > 0 || c.state === 'parts') && showSteps && (
          <>
            <div className="bd-sec">{L('ui.board.steps')}</div>
            <StepsLoading failed={whole.failed} here={briefIds.length === 0} retry={whole.retry} />
            {briefIds.length === 0 && <ul className="bd-tl">
              {steps.map((s, i) => {
                const key = `${s.replyId}:${s.id ?? i}`
                const more = [s.input, s.output && `→ ${s.output}`, s.detail, s.error].filter(Boolean).join('\n')
                const isLive = s.status === 'running' && working
                return (
                  <li key={key} className={s.status === 'error' ? 'error' : s.status === 'done' ? 'done' : isLive ? 'live' : ''}>
                    <span className="pt"><i /></span>
                    <span className="lbl">
                      {s.label}
                      {s.note && <span className="note">{s.note}</span>}
                      {more && <button className="more" onClick={() => setDetails((d) => { const n = new Set(d); if (n.has(key)) n.delete(key); else n.add(key); return n })}>{details.has(key) ? L('ui.board.hideDetails') : L('ui.board.seeDetails')}</button>}
                      {more && details.has(key) && <pre>{more}</pre>}
                    </span>
                    <span className="dur">{isLive ? L('ui.board.now') : s.ms ? span(s.ms) : ''}</span>
                  </li>
                )
              })}
              {c.state === 'parts' && <li><span className="pt"><i /></span><span className="lbl" style={{ color: 'var(--text)' }}>{L('ui.board.waitingOnTheTeamsParts')}</span><span className="dur" /></li>}
            </ul>}
          </>
        )}

        <div className="bd-sec">{L('ui.board.inTheConversation')}</div>
        <div className="bd-chat">
          {chat.map((m) => (m.me ? <div key={m.id} className="bd-bub me">{m.text}</div> : <div key={m.id} className="bd-bub it"><Face agent={a} alone /><span>{m.text}</span></div>))}
          {working && <div className="bd-bub it"><Face agent={a} busy alone /><span className="bd-shimmer">{liveStep(c) ?? L('ui.board.thinking2')}…</span></div>}
        </div>
        {a && c.column !== 'stuck' && (!question || plainQuestion) && (
          <>
            <div className="bd-composer">
              <textarea ref={area} rows={1} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } }} placeholder={plainQuestion ? L('ui.board.answerName', { name: a.name }) : L('ui.board.writeToName', { name: a.name })} aria-label={L('ui.board.writeToTheAgent')} />
              <button onClick={send} disabled={!draft.trim()} aria-label={L('ui.board.send')}><Send /></button>
            </div>
            <div className="bd-hint">{plainQuestion && !people ? L('ui.board.yourAnswerGoesToTheConversation') : c.threadId ? (c.column === 'done' ? L('ui.board.askForAChangeItGoesToThe') : L('ui.board.changeCourseWithoutStopping')) : L('ui.board.goesToTheConversationAsYour', { where: where.replace(/^(em|na|in) /, ''), hasWhere: !!where.replace(/^(em|na|in) /, ''), where2: where.replace(/^in (the )?/, ''), hasWhere2: !!where.replace(/^in (the )?/, '') })}</div>
          </>
        )}
      </div>
      <div className="bd-side-foot">
        <span className="cost">{span(cost.ms)}{cost.tokens ? ` · ${tokenWords(cost.tokens)} tokens` : ''}</span>
        {ctx.can.cancelRequest && <DelegationActions delegation={c.delegation} board />}
        {working && last && ctx.can.stop && <button className="bd-btn quiet danger" onClick={() => stopRun(last.id)}>{L('ui.board.stop')}</button>}
        {c.column === 'stuck' && last && run && (c.state === 'paused' || canContinue(run) ? ctx.can.continue && <button className="bd-btn soft" onClick={() => continueRun(last.id)}>{L('ui.board.continue')}</button> : ctx.can.retry && RETRYABLE.has(run.status) && <button className="bd-btn soft" onClick={() => retryRun(last.id)}>{L('ui.board.tryAgain')}</button>)}
        {c.column === 'done' && !c.parent && onAgain && <button className="bd-btn soft" onClick={() => onAgain(c)}>{L('ui.board.doItAgain')}</button>}
        <button className="bd-btn ink" onClick={goConversation}>{L('ui.board.openInTheConversation')}</button>
      </div>
    </aside>
  )
}

// ---------- a to-do, being written ----------

// How the board leaves the open one: `words` saves what was written in it, and says whether it could.
interface Leave {
  id: string
  words: () => Promise<boolean>
}

function TaskPanel({ t, team, conversations, leave, canSave, canStart, agentsOff, starting, onClose, save, change, onStart, onRemove }: { t: Task; team: Agent[]; conversations: Conversation[]; leave: RefObject<Leave | null>; canSave: boolean; canStart: boolean; agentsOff?: string; starting: boolean; onClose: () => void; save: (wants: Wants) => Promise<Task | undefined>; change: (wants: Wants) => void; onStart: (t: Task, back: HTMLElement | undefined) => void; onRemove?: (t: Task) => void }): ReactNode {
  const { leave: words, leaveField, notes, notesRef, title, titleRef, write } = useToDoWords(t, save)
  const who = useId()
  // As it is, while it starts or when nothing can be saved.
  const fixed = !canSave || starting
  const a = t.agentId ? team.find((x) => x.id === t.agentId) : undefined
  const places = conversations.filter((c) => takesTask(c, t.agentId))
  // A destination the person no longer reads, set aside or without the agent: said so, never shown as the DM it isn't.
  const lost = !!t.conversationId && !places.some((c) => c.id === t.conversationId)
  const due = t.dueAt ? new Date(t.dueAt) : undefined
  const dueValue = due ? `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}` : ''
  useImperativeHandle(leave, () => ({ id: t.id, words }))
  const close = (): void => void words().then((ok) => ok && onClose())
  return (
    <aside className="bd-side" role="dialog" aria-label={t.title} tabIndex={-1}>
      <div className="bd-side-body">
        <div className="bd-side-top">
          <Face agent={a} size={44} />
          <div><b>{a?.name ?? L('ui.board.noAgent')}</b><small>{a?.role ?? L('ui.board.pickWhoDoesIt')}</small></div>
          <span className="bd-grow" />
          <span className="bd-pill todo">{L('ui.board.toDo')}</span>
          <button className="bd-icon-btn" onClick={close} aria-label={L('ui.board.close')}>✕</button>
        </div>
        <LeftWords id={t.id} fixed={fixed} onDrop={(texts) => {
          // Sent with no answer, the server may have them: what the fields say is saved over them.
          for (const field of ['title', 'notes'] as const) {
            if (texts[field] !== undefined) {
              write(field, field === 'title' ? title : notes)
            }
          }
          void leaveField()
        }} onKeep={(texts) => {
          for (const field of ['title', 'notes'] as const) {
            if (texts[field] !== undefined) {
              write(field, texts[field])
            }
          }
          titleRef.current?.focus()
          void leaveField()
        }} />
        <div className="bd-form">
          <KeepCaret fields={[titleRef, notesRef]} />
          <input ref={titleRef} className="title-in" value={title} maxLength={MAX_TASK_TITLE} readOnly={fixed} onChange={(e) => { write('title', e.target.value) }} onBlur={() => void leaveField()} aria-label={L('ui.board.title')} />
          <label>
            {L('ui.board.detailsForTheAgent')}
            <textarea ref={notesRef} value={notes} maxLength={MAX_TASK_NOTES} readOnly={fixed} onChange={(e) => { write('notes', e.target.value) }} onBlur={() => void leaveField()} placeholder={L('ui.board.includeContextCompletion')} />
          </label>
          {/* Not a `label`: one over many buttons presses the first, and gives it its name. */}
          <div className="bd-who" role="group" aria-labelledby={who}>
            <span id={who}>{L('ui.board.whoDoesIt2')}</span>
            <span className="bd-pick">
              {team.map((x) => (
                <button key={x.id} type="button" aria-pressed={t.agentId === x.id} disabled={fixed} onClick={() => { change({ agentId: x.id }) }}>
                  <AgentAvatar agent={x} size={22} />{x.name}
                </button>
              ))}
            </span>
          </div>
          <div className="bd-row2">
            {/* Where it goes: a channel the agent is in, or its DM. */}
            <label>
              {L('ui.board.where')}
              <select value={t.conversationId ?? ''} disabled={fixed} onChange={(e) => { change({ conversationId: e.target.value }) }}>
                <option value="">{a ? L('ui.board.dmWithName', { name: a.name }) : 'DM'}</option>
                {lost && <option value={t.conversationId} disabled>{L('ui.board.channelUnavailable')}</option>}
                {places.map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
              </select>
            </label>
            <label>
              {L('ui.board.due')}
              <input type="date" value={dueValue} disabled={fixed} onChange={(e) => {
                const [y, m, d] = e.target.value.split('-').map(Number)
                change({ dueAt: y && m && d ? new Date(y, m - 1, d, 12).getTime() : 0 })
              }} />
            </label>
          </div>
        </div>
      </div>
      <div className="bd-side-foot">
        <span className="cost">{agentsOff ?? L('ui.board.createdAgo', { ago: ago(t.createdAt) })}</span>
        {onRemove && <button className="bd-btn quiet danger" onClick={() => onRemove(t)}>{L('ui.board.delete')}</button>}
        {/* Not `disabled` while its start is on the way, as on its card: it would lose the keyboard. */}
        {canStart && <button className="bd-btn ink" aria-disabled={starting || undefined} onKeyDown={pressOnce} onClick={(e) => {
          const back = underKeyboard(e)
          if (!starting) {
            void words().then((ok) => ok && onStart(t, back))
          }
        }}>{L('ui.board.start')}</button>}
      </div>
    </aside>
  )
}

