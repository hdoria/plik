import { unanswered } from './InviteDesk'
import { type Conversation, Decodable, type JSON, type Message, type Routine, keyed, listOf } from './Models'
import { Reread } from './Reread'
import type { Event } from './Wire'

/** One thing a routine's run did (src/shared/routine-steps.ts): its kinds, when and how it went, never of what. */
export interface RoutineStep {
  readonly at: number
  /** `start`, `work`, `approval` or `end`. */
  readonly what: string
  readonly kinds: readonly string[]
  /** How it went. Null: the server doesn't know, or it isn't this person's to know. */
  readonly state: string | null
}

function stepOf(json: JSON): RoutineStep {
  const c = keyed(json)
  return { at: c.need('at', Decodable.double), what: c.str('what', ''), kinds: c.strs('kinds'), state: c.str('state') }
}

/** What one run of a routine did, as whoever reads the conversation may follow it. */
export class RoutineSteps {
  constructor(
    /** Something may still come. */
    readonly going: boolean,
    /** False: it ran before the server kept its steps, so that none is listed doesn't say that there was none. */
    readonly recorded: boolean,
    readonly steps: readonly RoutineStep[],
  ) {}

  static decode(json: JSON): RoutineSteps {
    const c = keyed(json)
    return new RoutineSteps(c.bool('going', false), c.bool('recorded', true), c.need('steps', listOf(stepOf)))
  }

  /** What to say of a run over that lists nothing it looked up. */
  get empty(): string | null {
    if (this.going || this.steps.some(({ what }) => what === 'work')) return null
    return this.recorded ? 'Esta execução não precisou consultar nada.' : 'Sem etapas registradas: esta execução é de antes de elas serem guardadas.'
  }
}

type Say = (key: string) => string

const KINDS: ReadonlyMap<string, string> = new Map([
  ['wiki', 'Wiki'],
  ['documents', 'Documentos'],
  ['skills', 'Skills'],
  ['memories', 'Memórias'],
  ['threads', 'Threads anteriores'],
  ['file', 'Arquivo'],
  ['computer', 'Código'],
  ['web', 'Página da web'],
  ['search', 'Pesquisa na web'],
  ['service', 'Serviço conectado'],
])
const WENT: ReadonlyMap<string, string> = new Map([
  ['done', 'Concluída'],
  ['partly', 'Veio só uma parte'],
  ['failed', 'Não deu certo'],
  ['working', 'Em andamento'],
  ['stopped', 'Parada'],
])
const DECIDED: ReadonlyMap<string, string> = new Map([
  ['waiting', 'Esperando você'],
  ['approved', 'Aprovado'],
  ['refused', 'Recusado'],
  ['closed', 'Encerrado'],
])
const ENDED: ReadonlyMap<string, string> = new Map([
  ['answered', 'Respondeu'],
  ['quiet', 'Sem novidade'],
  ['failed', 'Não terminou'],
  ['interrupted', 'Interrompida'],
  ['stopped', 'Parada'],
])
/** A server newer than this app may say a word it doesn't know: it says what it knows, and no more. */
const OTHER = 'Outra etapa'

/** What happened, and how it went, in the page's words (RoutineSteps.tsx). */
export function sayStep({ what, kinds, state }: RoutineStep, say: Say): { readonly title: string; readonly went: string | null } {
  const word = (words: ReadonlyMap<string, string>): string | null => {
    const known = words.get(state ?? '')
    return known === undefined ? null : say(known)
  }
  switch (what) {
    case 'start': return { title: say(state === 'waiting' ? 'Esperando a vez' : 'Começou'), went: null }
    case 'work': return { title: kinds.map((kind) => say(KINDS.get(kind) ?? OTHER)).join(' · ') || say(OTHER), went: word(WENT) }
    case 'approval': return { title: say('Pedido de aprovação'), went: state === null ? say('Para quem salvou a rotina') : word(DECIDED) }
    default: return { title: (what === 'end' ? word(ENDED) : null) ?? say(OTHER), went: null }
  }
}

/** Something there went wrong. */
export const wentWrong = ({ state }: RoutineStep): boolean => state === 'failed' || state === 'partly' || state === 'interrupted'

export interface StepsServer {
  readonly routines: readonly Routine[]
  readonly servesSteps: boolean
  /** The line is open. When it opens again, the Store has every shelf on screen `load`. */
  readonly isLive: boolean
  /** The app is in front of whoever uses it. */
  readonly inSight: boolean
  request(method: string, params?: Record<string, JSON>): Promise<JSON | null>
}

/** The request a run answers. */
export type RunRequest = Pick<Message, 'id' | 'conversationId' | 'author' | 'deleted'>

/** The routine whose run answers this message, where the server tells its steps and only while this person sees it. */
export function stepsOf(server: Pick<StepsServer, 'routines' | 'servesSteps'>, { author, deleted }: RunRequest): Routine | undefined {
  return server.servesSteps && !deleted && author.kind === 'routine' ? server.routines.find((r) => r.id === author.id) : undefined
}

/** What to wait before a read that the network lost goes again: the page's (read-again.ts). After the last one, it failed. */
const AGAIN_MS = [1000, 3000, 9000]
/** How often a run that goes on is asked about again. Only whoever it is for hears of each step as it comes. */
const FOLLOW_MS = 10_000

/**
 * The steps of the run whose list is open: read when it opens, when the server says that something it depends on
 * changed, and now and then while the run goes on. Kept only while the list is open, never on the phone's disk.
 */
export class StepsShelf {
  /** Null until an answer comes, and while what was read may no longer be this person's to see. */
  told: RoutineSteps | null = null
  /** The last read didn't come, or was refused: nothing is known of the run now. */
  failed = false
  private reads = new Reread()
  private reading: Promise<void> = Promise.resolve()
  /** Until a lost read goes again, or a run that goes on is asked about again. */
  private resting: ReturnType<typeof setTimeout> | undefined
  /** What whoever the run is for last heard of it. */
  private mine = ''
  private version = 0
  private readonly listeners = new Set<() => void>()

  constructor(private readonly server: StepsServer, private readonly run: RunRequest) {}

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l)
    return () => { this.listeners.delete(l) }
  }
  getVersion = (): number => this.version

  private show(told: RoutineSteps | null, failed: boolean): void {
    this.told = told
    this.failed = failed
    this.version++
    for (const l of [...this.listeners]) l()
  }

  private get routine(): Routine | undefined { return stepsOf(this.server, this.run) }

  /** Read from now on, without waiting for a read from before: it opened, the line came back, or someone tries again. */
  load(): Promise<void> {
    this.stop()
    // They may have lost it while the line was down.
    if (this.failed || this.routine === undefined) this.show(null, false)
    return this.again()
  }

  /** The list closed: nothing more is asked, and an answer still on its way changes nothing. */
  stop(): void {
    this.reads = new Reread()
    clearTimeout(this.resting)
  }

  /** This phone was signed out: nothing read stays, nor comes in with an answer still on its way. */
  forget(): void {
    this.stop()
    this.show(null, false)
  }

  /** The server's news. `before`: the conversation it brings, as it was here. Goes before the Store takes it in. */
  heard(e: Event, before: Conversation | null): void {
    const { id, conversationId } = this.run
    const routine = this.routine
    switch (e.kind) {
      case 'people':
      case 'agentAccess': return this.withdraw()
      case 'conversation':
        // This comes with every message and every read: only a change of who reads it counts.
        if (e.conversation.id === conversationId && before?.audienceLike(e.conversation) !== true) this.withdraw()
        return
      case 'conversationRemoved': return e.id === conversationId ? this.withdraw() : undefined
      case 'routineRemoved': return e.id === routine?.id ? this.withdraw() : undefined
      case 'agent':
        if (e.agent.id !== routine?.agentId) return
        if (e.agent.archived || e.agent.deleted) return this.withdraw()
        return void this.again()
      case 'routine':
        if (e.routine.id === routine?.id) void this.again()
        return
      case 'routinesChanged': return void this.again()
      // Its answer, or the word that it found nothing new.
      case 'message':
        if (e.message.conversationId === conversationId && e.message.threadId === id) void this.again()
        return
      case 'messageChanged':
        if (e.message.id === id) void this.again()
        return
      case 'agentReplies': {
        if (e.conversationId !== conversationId) return
        const mine = e.replies.filter((r) => r.requestId === id).map((r) => [r.id, r.status, r.work?.current, r.proposal?.status].join(' ')).join('|')
        if (mine === this.mine) return
        this.mine = mine
        return void this.again()
      }
    }
  }

  /** This person may no longer see it: what was read goes at once, and the server says what is left. */
  private withdraw(): void {
    this.show(null, false)
    void this.again()
  }

  private again(): Promise<void> {
    if (this.server.servesSteps && this.reads.ask()) {
      clearTimeout(this.resting)
      this.reading = this.read(0)
    }
    return this.reading
  }

  /** `lost`: how many reads the network lost in a row before this one. */
  private async read(lost: number): Promise<void> {
    const { reads } = this
    let told: RoutineSteps | null = null
    let silent = false
    try {
      told = RoutineSteps.decode((await this.server.request('routineSteps', { requestId: this.run.id })) ?? null)
    } catch (e) { silent = unanswered(e) }
    if (reads !== this.reads) return
    // News came meanwhile: this answer may be from before it.
    if (reads.ended().again) return this.again()
    if (silent && this.goesAgain(lost)) return
    this.show(told, told === null)
    if (told?.going === true) this.follow()
  }

  /** One question for each answer: the next waits for the last, and for the app to be in sight. */
  private follow(): void {
    this.resting = setTimeout(() => {
      if (!this.server.isLive) return
      if (this.server.inSight) void this.again()
      else this.follow()
    }, FOLLOW_MS)
  }

  /** After a read the network lost: whether another comes by itself. Meanwhile what was said stays, as on the page. */
  private goesAgain(lost: number): boolean {
    if (!this.server.isLive) return true
    const wait = AGAIN_MS[lost]
    if (wait === undefined || this.routine === undefined) return false
    this.resting = setTimeout(() => {
      if (!this.server.isLive) return
      if (this.routine === undefined) this.show(null, true)
      else if (this.reads.ask()) this.reading = this.read(lost + 1)
    }, wait)
    return true
  }
}
