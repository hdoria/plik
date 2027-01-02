import { Offline, eraseOffline, type MediaDraft, type PendingSend } from './Offline'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto'
import { createContext, useContext, useSyncExternalStore } from 'react'
import { delay } from '../core/L'
import { Link } from '../core/Link'
import { comesBack, contentOf, conversationOf, filesWithout, foundWithout, revives, withoutManaging } from '../core/Access'
import { type DraftStorage, FormDrafts } from '../core/FormDrafts'
import { History, type OlderPage, readHistory } from '../core/History'
import { pushHandle } from '../core/Push'
import { OfflineVisit } from '../core/OfflineVisit'
import { OneWrite } from '../core/OneWrite'
import type { OpenFile } from '../core/OpenFile'
import { Outgoing, mayRepeat, type SendEnd, afterSend } from '../core/Outgoing'
import { SameSend } from '../core/SameSend'
import {
  Agent,
  WaitingDocument,
  Artifact,
  Author,
  Connector,
  Conversation,
  type DecodableLike,
  DecodingError,
  decodeWith,
  Inbox,
  type JSON,
  Memory,
  Message,
  type NearLimit,
  type NearRoom,
  Person,
  Question,
  Routine,
  Settings,
  type Skill,
  type SkillVersion,
  Snapshot,
  WikiChange,
  WikiHit,
  WikiIndex,
  WikiPage,
  obj,
  plain,
  randomUUID,
  str,
} from '../core/Models'
import type { Answer } from '../core/Questions'
import { type Ending, saidAway, type OwnTexts, type ToolProposal } from '../core/Proposals'
import { type Reading, Told, readBack } from '../core/Decision'
import { movesApprovals } from '../core/Approvals'
import { AgentReply, type AtWork, ReplyBook } from '../core/Replies'
import { type Arrival, type FirstSetup, type Look, type OpeningLacks, type OpeningStep, Picks, type ProfileChange, arrivalAfter, lacksAi, lacksFirstAgent, lookOf, openingKept, openingLeaves, partsOf, profileHas } from '../core/Preferences'
import { AiLimitBook, type LimitWhose } from '../core/AiLimits'
import { ComputerBook, type ComputerChange } from '../core/Computers'
import { DayShelf } from '../core/DayWork'
import { Elapsed } from '../core/Elapsed'
import { FileRoomBook, type RoomAsked } from '../core/FileRoom'
import { InboxBook } from '../core/InboxBook'
import { FileShelf } from '../core/ConversationFiles'
import { KeptFiles } from '../core/KeptFiles'
import { inSession } from '../core/InSession'
import { LostPictures } from '../core/LostPictures'
import { refused, refusedAs } from '../core/InviteDesk'
import { ReadingPlaces, placeName } from '../core/ReadingPlaces'
import { Reread } from '../core/Reread'
import { type AskedOfState, stateShows } from '../core/StateDoubt'
import { turned } from '../core/RoutineForm'
import type { SourcesShelf } from '../core/RoutineSources'
import type { StepsShelf } from '../core/RoutineSteps'
import type { RoutineWebhookDesk } from '../core/RoutineWebhook'
import { type Area, Served } from '../core/Served'
import { nameTaken } from '../core/SignInDesk'
import { SkillBook, type SkillChange, SkillDesk, SkillLibrary } from '../core/Skills'
import { ChannelSummary, OpenSummary } from '../core/Summaries'
import { type ThreadStanding, threadForReply, ThreadRoots } from '../core/ThreadRoots'
import { Turns } from '../core/Turns'
import { WikiDesk } from '../core/WikiDesk'
import { WikiSourceDesk } from '../core/WikiSourceDesk'
import { ModelSaves, type OpenedModel, type UnsavedModel } from '../core/WikiUpkeep'
import { AgentAccess, type AgentsOff } from '../core/AgentAccess'
import { type Need, countOf, needsOf } from '../core/Needs'
import { OwnMemoryDesk } from '../core/OwnMemoryDesk'
import { type AttachedFile, type FileLeave, type FileOffer, behind, calledBy, fileOffer, goesFurther, leaveParams, notSent, sameAgents } from '../core/AgentFiles'
import type { MemoryShelf } from '../core/AgentMemories'
import { AgentDesk } from '../core/AgentDesk'
import { type AgentFields, type AgentLine, JobDraft, type Known, type LostCreation, channelChanges, creation, editsChannel, inTest, knownSince, madeAfterAll, mayBeMade, saveOver, unseen, withoutLost } from '../core/AgentForm'
import { AgentReleases } from '../core/AgentRelease'
import { type Choice, changeAgents } from '../core/ChannelAgents'
import { AiHere, type AiReach, type AskedOfAi, type Audience, type Subscription, hasTypedKey, wentThrough } from '../core/AiAccounts'
import { type AiChoice, AiOptions, choiceKey, decodeChoice } from '../core/AiOptions'
import {
  type AskedOfConnections, type Connection, type ConnectionLevel, Connections, ConnectionTool, ConnectionWork, type ConnectOutcome, type RefusedSignIn,
  type ServiceTarget, type SignInEnd, type SignInReturn, type Typed,
  askedToConnect, connectOutcome, connectParams, howItWent, refusedSignIn,
} from '../core/Connections'
import type { Event, Incoming } from '../core/Wire'
import { wikiTakes } from '../core/WikiMessages'
import { L10n, t } from '../ui/L10n'
import { endingWords, endsWell } from '../ui/ProposalEnding'
import { roomSize } from '../ui/RoomSize'
import { Route, type ToOpen } from './Nav'
import { Network } from './Network'
import { Notifications } from './Notifications'
import type { Server } from './Servers'

/** What the server answered when it said no, in its own words, for a form to show. */
export class Refusal extends Error {
  /** `offline`: no answer came. `code`: which refusal it is, when the app does something about it. Whether it is a no at all: `refused`. */
  constructor(readonly why: string, readonly offline: boolean = false, readonly code: string | null = null) {
    super(why)
    this.name = 'Refusal'
  }
}

/** The refusal is of an agent's name or handle: the form says it next to them. */
export class NameTaken extends Refusal {
  constructor(why: string) {
    super(why, false, 'name-taken')
    this.name = 'NameTaken'
  }
}

/** One reply's words while it is written: the row that shows them follows this, and nothing else redraws. */
export class LiveText {
  private _text: string
  private listeners = new Set<() => void>()
  constructor(text: string) {
    this._text = text
  }
  get text(): string {
    return this._text
  }
  set text(v: string) {
    if (v === this._text) return
    this._text = v
    for (const l of [...this.listeners]) l()
  }
  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }
  getText = (): string => this._text
}

/** The words so far of a reply being written (only this component redraws as they arrive). */
export function useLive(live: LiveText): string {
  return useSyncExternalStore(live.subscribe, live.getText)
}

/** A picture fetched: as a data URI for expo-image, and its size in pixels (null until known). */
export type Picture = { readonly uri: string; readonly width: number | null; readonly height: number | null }

/** What the pictures kept may weigh together, and each: drawn, width × height × 4 (the Kotlin's ImageBitmap); its text until then. */
const PICTURES = 48 * 1024 * 1024
/** As much of the files as they came: a conversation full of photos would fill the phone. */
const FILES = 48 * 1024 * 1024
const weightOf = (p: Picture): number => (p.width != null && p.height != null ? p.width * p.height * 4 : p.uri.length)

export type Phase = 'connecting' | 'live' | 'offline' | 'signedOut'

/** What an agent answers through, as the count of who chose each account sees it. */
const aiOf = (a: Agent | null): string => (a === null || a.archived ? '' : choiceKey(decodeChoice(a.raw.ai)))

function upsert<T>(list: readonly T[], item: T, id: (t: T) => string): T[] {
  const i = list.findIndex((x) => id(x) === id(item))
  if (i >= 0) {
    const copy = list.slice()
    copy[i] = item
    return copy
  }
  return [...list, item]
}

function isCancel(e: unknown): boolean {
  return e instanceof Error && e.name === 'AbortError'
}

/**
 * One Tucano, live: the snapshot it sends when the line opens, kept current by its events.
 * Everything the screens show comes from here, and every action goes through here. (Store.swift)
 *
 * Observable: `useStore()` re-renders a component when anything here changes, as Compose state
 * does; the words of a reply being written change only its own LiveText (`useLive`).
 */
export class Store {
  private readonly offlineVisit: OfflineVisit
  private reader = 0
  static readonly Phase = { Connecting: 'connecting', Live: 'live', Offline: 'offline', SignedOut: 'signedOut' } as const

  readonly formDrafts: FormDrafts
  private readonly link: Link
  private stopIncoming: (() => void) | null = null
  private closed = false

  // MARK: observation
  private listeners = new Set<() => void>()
  private version = 0
  private notifying = false
  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }
  getVersion = (): number => this.version
  /** Something the screens read changed: they redraw (once per tick, however many changes). */
  private changed(): void {
    this.version++
    if (this.notifying) return
    this.notifying = true
    queueMicrotask(() => {
      this.notifying = false
      for (const l of [...this.listeners]) l()
    })
  }

  private s = {
    phase: 'connecting' as Phase,
    settings: new Settings({}),
    served: new Served(), // the methods this Tucano answers
    agentAccess: new AgentAccess(), // what this person may do with agents
    firstSetup: null as FirstSetup | null, // what the installation still lacks, for its owner
    readyTeam: false, // a team that came with the installation waits for its owner
    arrival: null as Arrival | null, // what receives who an invite just brought
    agents: [] as Agent[],
    conversations: [] as Conversation[],
    routines: [] as Routine[],
    memories: [] as Memory[],
    connectors: [] as Connector[],
    connections: null as Connections | null, // the services connected here, for who manages them; null until read
    connectionsUnread: false, // the last read of them failed
    refusedSignIn: null as RefusedSignIn | null, // the last one the server refused to finish, for the form that waits for it
    ai: null as AiHere | null, // the accounts agents answer through that this person reaches; null until read
    aiUnread: false, // the last read of them failed
    artifacts: [] as Artifact[],
    // People: who has access, who this phone is, and what waits on them. An older server sends none of this.
    people: [] as Person[],
    former: [] as Person[],
    you: null as string | null,
    needsName: false,
    inbox: null as Inbox | null,
    toOpen: [] as readonly ToOpen[], // the screens to open from anywhere, in order
    wikiRevision: 0,
    invitesRevision: 0,
    aiRevision: 0, // goes up when what agents may answer through changed
    problem: null as string | null, // an action that didn't go through, for a banner
    notice: null as string | null, // something that went well, for a moment
    page: null as string | null, // a page of the server's to open in the app
    latest: null as { readonly name: string } | null, // the list a notice is about: one on screen already goes to its end
    revision: 0,
  }

  private set<K extends keyof Store['s']>(k: K, v: Store['s'][K]): void {
    if (this.s[k] === v) return
    this.s[k] = v
    this.changed()
  }

  get phase(): Phase { return this.s.phase }
  set phase(v: Phase) {
    const previous = this.s.phase
    this.s.phase = v
    if (v === 'signedOut') {
      this.eraseCopy(true)
      for (const desk of this.routineWebhooks) desk.forget()
    } else if (previous === 'live' && v !== 'live') {
      for (const desk of this.routineWebhooks) desk.disconnected()
    }
    if (previous !== v) this.changed()
    if (v === 'signedOut') {
      this.lostPictures.pause()
      this.copying.drop()
      this.chatPins = new Set()
      this.favorites = []
      this.muted = []
      this.pushJob?.abort()
      this.registeredToken = null
      this.s.settings = new Settings({})
      this.picks = new Picks()
      this.s.firstSetup = null
      this.s.readyTeam = false
      this.s.arrival = null
      this.s.needsName = false
      this.s.former = []
      this.inboxBook.left()
      this.dismissing = new Map()
      this.asking = new Turns()
      this.s.inbox = null
      this.timeInbox()
      this.s.agentAccess = new AgentAccess()
      this.lostCreation = null
      this.agentDesk.left()
      this.agentReleases.forget()
      this.s.agents = []
      this.s.conversations = []
      this.s.routines = []
      this.s.memories = []
      this.skillBook.left()
      this.computers.left()
      this.aiLimits.left()
      this.fileRoom.left()
      this.s.people = []
      this.s.connectors = []
      this.forgetConnections(true)
      this.forgetAi()
      this.artifacts = []
      this.s.revision++
      this.replyBook.left()
      this.wikiSourceDesk.left()
      this.modelSaves.left()
      this.memoryDesk.left()
      this.toldWell = new Told()
      this.toldBadly = new Told()
      this.saidEnds.clear()
      this.ownWords.clear()
      this.typedWords.clear()
      this.todaySends.clear()
      this.suggestedSends.clear()
      this.directionSends.clear()
      this.visit++
      for (const shelf of this.shelves) shelf.forget()
      for (const shelf of this.sources) shelf.forget()
      this.day.forget()
      this.loaded = false
      this.archiving.clear()
      this.history.clear()
      this.listFiles()
      this.threadRoots.opened()
      this.drafts.clear()
      this.draftLosses.clear()
    }
  }
  get settings(): Settings { return this.s.settings }
  set settings(v: Settings) { this.set('settings', v) }
  /** What the person picked here and the server hasn't confirmed yet. */
  private picks = new Picks()
  get theme(): string { return str(this.picks.shown('theme', this.settings.theme)) ?? 'system' }
  get language(): string | null { return str(this.picks.shown('language', this.settings.raw.language ?? null)) ?? null }
  /** No agent starts to work, for the whole installation. */
  get paused(): boolean { return this.picks.shown('paused', this.settings.raw.paused ?? false) === true }
  get firstSetup(): FirstSetup | null { return this.s.firstSetup }
  get arrival(): Arrival | null { return this.s.arrival }
  /** The installation's first agent is still to be made, by this person. */
  get lacksFirstAgent(): boolean { return lacksFirstAgent(this.firstSetup, this.team) }
  /** May see the team of agents that came with the installation, and choose about it: its owner alone. */
  get choosesReadyTeam(): boolean { return this.phase !== 'signedOut' && this.isOwner && this.serves('readyTeam', 'bringReadyTeam', 'refuseReadyTeam') }
  /** One waits for this person. */
  get readyTeam(): boolean { return this.s.readyTeam && this.choosesReadyTeam }
  /** The first agent has no AI to answer with, and this person may connect one. */
  get lacksAi(): boolean {
    const { ai } = this
    return lacksAi(this.firstSetup) && this.aiReach === 'installation' && (ai === null || (ai.keys.length === 0 && ai.accounts.every((a) => a.signedInAt === null)))
  }
  get openingLacks(): OpeningLacks { return { ai: this.lacksAi, firstAgent: this.lacksFirstAgent, readyTeam: this.readyTeam } }
  get agents(): Agent[] { return this.s.agents }
  set agents(v: Agent[]) { this.set('agents', v) }
  get conversations(): Conversation[] { return this.s.conversations }
  set conversations(v: Conversation[]) { this.set('conversations', v) }
  get routines(): Routine[] { return this.s.routines }
  set routines(v: Routine[]) {
    this.set('routines', v)
    this.checkRoutineDrafts()
    for (const desk of this.routineWebhooks) {
      if (this.followRoutineWebhook(desk)) void desk.load()
    }
  }
  get memories(): Memory[] { return this.s.memories }
  set memories(v: Memory[]) { this.set('memories', v) }
  get connectors(): Connector[] { return this.s.connectors }
  set connectors(v: Connector[]) { this.set('connectors', v) }
  get connections(): Connections | null { return this.s.connections }
  get connectionsUnread(): boolean { return this.s.connectionsUnread }
  get ai(): AiHere | null { return this.s.ai }
  get aiUnread(): boolean { return this.s.aiUnread }
  get refusedSignIn(): RefusedSignIn | null { return this.s.refusedSignIn }
  get people(): Person[] { return this.s.people }
  set people(v: Person[]) { this.set('people', v) }
  get former(): Person[] { return this.s.former }
  set former(v: Person[]) { this.set('former', v) }
  get you(): string | null { return this.s.you }
  set you(v: string | null) { this.set('you', v) }
  get needsName(): boolean { return this.s.needsName }
  set needsName(v: boolean) { this.set('needsName', v) }
  get inbox(): Inbox | null { return this.s.inbox }
  get toOpen(): readonly ToOpen[] { return this.s.toOpen }
  set toOpen(v: readonly ToOpen[]) { this.set('toOpen', v) }
  get wikiRevision(): number { return this.s.wikiRevision }
  set wikiRevision(v: number) { this.set('wikiRevision', v) }
  /** Goes up when the open invites changed, or may have (a new snapshot). */
  get invitesRevision(): number { return this.s.invitesRevision }
  get aiRevision(): number { return this.s.aiRevision }
  get problem(): string | null { return this.s.problem }
  set problem(v: string | null) { this.set('problem', v) }
  get notice(): string | null { return this.s.notice }
  set notice(v: string | null) { this.set('notice', v) }
  get page(): string | null { return this.s.page }
  set page(v: string | null) { this.set('page', v) }
  get latest(): { readonly name: string } | null { return this.s.latest }
  /** Conversations whose whole history is here (the snapshot brings only the latest). */
  get wholeHistory(): ReadonlySet<string> { return this.history.whole }
  /** Bumped when messages change (not while a reply is written: that's its LiveText). */
  get revision(): number { return this.s.revision }
  private bumpRevision(): void {
    this.listFiles()
    this.set('revision', this.s.revision + 1)
  }

  // The messages, read only through `revision`: a reply being written changes its own
  // LiveText, not every screen that lists messages; the other changes come together at most ten
  // times a second (bump). The screens stay still while agents write.
  private readonly history = new History()
  private readonly threadRoots = new ThreadRoots()
  private get index(): History['here'] { return this.history.here }
  private get stored(): ReadonlyMap<string, Message> { return this.history.messages }
  get messages(): ReadonlyMap<string, Message> { return this.stored }
  private lives = new Map<string, { readonly conversationId: string; readonly words: LiveText }>()
  private bumping = false
  private lastBump = 0
  /** The snapshot on its way, if there is one. */
  private reloading: Promise<boolean> | null = null
  /** A snapshot came: what is here isn't from the cache. */
  loaded = false

  /** The conversations on screen, the top one last: quiet notifications, read on the server. */
  private _onScreen: string[] = []
  get onScreen(): readonly string[] { return this._onScreen }
  get openConversation(): string | null { return this._onScreen[this._onScreen.length - 1] ?? null }

  private readonly prefsKey: string
  private drafts = new Map<string, string>()

  /** `tabs`: the navigation, which knows the conversations with a screen alive in any tab (Nav). */
  constructor(readonly server: Server, token: string, private readonly tabs: { readonly conversations: ReadonlySet<string> } = { conversations: new Set() }, storage?: DraftStorage) {
    // Until a snapshot confirms access, this visit only sees the previous cache.
    this.offlineVisit = new OfflineVisit(server.id, () => this.discardUnverifiedCache())
    this.formDrafts = new FormDrafts(this, storage, () => this.changed(),
      () => { this.problem = t('Não consegui guardar o rascunho neste aparelho. Mantenha o formulário aberto.') },
      (kind, target, draft) => {
        if (!this.loaded || this.closed || this.phase === 'signedOut') return false
        if (this.onPostgres && this.you === null) return false
        if (this.you !== null && !this.people.some(p => p.id === this.you && p.role !== '')) return false
        if (kind === 'skill') return this.isAdmin && this.has('skills') &&
          (!target || !draft || this.skillBook.standing !== 'here' || this.library.find(target) !== null)
        if (!this.has('routines') || !this.serves('saveRoutine')) return false
        if (draft) {
          for (const f of [draft.sent, draft.current]) {
            if (f.kind !== 'routine') return false
            const agent = this.agent(f.agentId)
            if (!agent || agent.archived || agent.deleted) return false
            if (f.place !== 'dm' && !this.conversation(f.place)?.members.includes(f.agentId)) return false
          }
          if (draft.conversation && !this.conversation(draft.conversation)) return false
        }
        if (target && !this.routines.some(r => r.id === target && this.canEdit(r))) {
          return this.unsure.has(this.routineReads) ? 'checking' : false
        }
        return true
      })
    this.offline = new Offline(server.id)
    const cached = this.offline.recent()
    this.places = new ReadingPlaces(server.id, { kept: this.offline.places(), deferred: this.offline.unavailable, person: cached?.you ?? null, save: (kept) => this.offline.savePlaces(kept) })
    this.chatPins = this.offline.chatPins()
    this.favorites = this.offline.favorites()
    this.muted = this.offline.muted()
    this.link = new Link(server.origin, token, server.pin)
    if (cached) {
      this.s.agents = cached.agents
      this.s.conversations = cached.conversations
      this.s.people = cached.people
      this.s.you = cached.you
      this.s.served = cached.served
      this.history.restore(cached.messages)
      this.listFiles()
    }
    this.prefsKey = `store-${server.id}`
    void this.loadDrafts()
  }

  readonly offline: Offline
  /** Where this person stopped reading each conversation. The lists on screen keep it, and go back to it. */
  readonly places: ReadingPlaces
  private flushingQueue = false
  enqueue(chat:string,thread:string|null,text:string,media:MediaDraft,leave:FileLeave|null=null):boolean {
    if (!this.canCompose(chat)) return false
    try {
      this.offline.enqueue(chat,thread,text,media,leave)
      this.changed()
      void this.flushQueue()
      return true
    } catch {
      this.problem=t('Não consegui guardar o envio neste aparelho.')
      return false
    }
  }
  /** `sure`: the person was told that it may be there twice (mayRepeat), and said to send it. */
  retryPending(item:PendingSend,sure=false) {
    if(item.state!=='failed' || !this.offline.pending.includes(item)) return
    try {this.offline.setState(item,{state:'queued',sure})} catch {this.problem=t('Não consegui guardar o envio neste aparelho.');return}
    this.changed()
    void this.flushQueue()
  }
  removePending(item:PendingSend) {
    if(item.state==='sending') return
    try {this.offline.discard(item)} catch {this.problem=t('Não consegui remover o envio.');return}
    this.changed()
  }
  private async flushQueue() {
    if(this.flushingQueue || this.closed) return
    this.flushingQueue=true
    try {
      let checked:string|null=null
      while(this.phase==='live' && !this.closed) {
        const item=this.offline.pending.find(p=>p.state==='queued')
        if(!item) break
        if(!this.conversation(item.conversation)){
          this.offline.setState(item,{state:'failed'})
          this.changed()
          continue
        }
        // While it waited, the server may have forgotten it: only the person sends it then.
        if(mayRepeat(item) && item.sure!==true){
          this.offline.setState(item,{state:'failed'})
          this.problem=t('Envio sem confirmação. Confira a conversa antes de repetir.')
          this.changed()
          continue
        }
        // While it waited, a channel's agents or its people may have changed: its files go to no one else.
        if(item.leave && !sameAgents(item.leave, this.calledBy(item.text,item.conversation))){
          this.offline.setState(item,{state:'failed'})
          this.problem=t('A mensagem agora chama outros agentes. Confira se ela já está na conversa. Se não estiver, edite-a para escolher de novo se eles recebem os arquivos.')
          this.changed()
          continue
        }
        // While it waited, the thread's first message may have been deleted: without it, an older server would write the reply in the channel.
        const root=item.thread
        if(root!==null){
          const thread=await threadForReply(()=>this.history.sure(root),()=>this.lookForThread(item.conversation,root))
          if(this.closed) return
          if(this.phase!=='live' || !this.offline.pending.includes(item)) continue
          if(thread!=='here'){
            this.offline.setState(item,{state:'failed'})
            this.problem=thread==='gone'?t('A thread não está mais aqui, e a resposta não foi enviada.'):t('Não consegui enviar a mensagem.')
            this.changed()
            continue
          }
        }
        // What the option said changes once an agent has a computer: who has one now is asked last, with nothing left to wait for.
        if(item.leave?.there){
          await this.computers.read()
          if(this.closed) return
          if(this.phase!=='live' || !this.offline.pending.includes(item) || (root!==null && !this.history.sure(root))) continue
          const known=this.computers.known
          if(!known || goesFurther(item.leave,this.calledBy(item.text,item.conversation),(a)=>this.computers.opens(a))){
            this.offline.setState(item,{state:'failed'})
            this.problem=known?t('Um agente desta mensagem agora tem computador e pode receber os arquivos inteiros. Confira se ela já está na conversa. Se não estiver, edite-a para escolher de novo se ele recebe os arquivos.'):t('Não consegui enviar a mensagem.')
            this.changed()
            continue
          }
        }
        this.offline.setState(item,{state:'sending'})
        this.changed()
        const end=await this.deliver(item.text,item.conversation,item.thread,
          item.images.map(({name,mime,data})=>({name,mime,data})),item.docs.map(({name,data})=>({name,data})),{clientId:item.id,...leaveParams(item.leave??null)})
        if(this.closed || !this.offline.pending.includes(item)) return
        const after=afterSend(end,this.history.gone(item.conversation),checked===item.id)
        if(after==='over') this.offline.discard(item)
        else {
          this.offline.setState(item,after)
          if(after.state==='queued'){
            checked=item.id
            await this.reload()
            continue
          }
          if(end==='unsent') this.problem=t('Não consegui enviar a mensagem.')
        }
        this.changed()
      }
    } catch {this.problem=t('Não consegui guardar o envio neste aparelho.')}
    finally {this.flushingQueue=false}
  }

  draftsLoaded = false
  /** Lost before the drafts were read, also one that came back. */
  private readonly lostUnread = new Set<string>()
  private async loadDrafts(): Promise<void> {
    const { visit } = this
    try {
      const text = await AsyncStorage.getItem(`${this.prefsKey}:drafts`)
      if (!text || visit !== this.visit || this.offlineVisit.revoked || this.closed || this.phase === 'signedOut') return
      const saved = JSON.parse(text) as Record<string, string>
      let lost = false
      for (const [k, v] of Object.entries(saved)) {
        const id = conversationOf(k)
        // Lost while these were being read, or while the app was closed.
        if (this.lostUnread.has(id) || (this.loaded && this.conversation(id) === null)) lost = true
        else if (!this.drafts.has(k)) this.drafts.set(k, v)
      }
      if (lost) this.saveDrafts()
    } catch {} finally {
      this.draftsLoaded = true
      this.changed()
    }
  }

  // An empty cache is normal offline. After sign-out, wait for a fresh list instead.
  canCompose(id: string): boolean {
    if (this.closed || this.offlineVisit.revoked || this.phase === 'signedOut' || this.history.gone(id)) return false
    return this.loaded ? this.conversation(id) !== null : this.visit === 0
  }

  // Losing one conversation invalidates its field even if it comes back before React draws again.
  private readonly draftLosses = new Map<string, number>()
  draftVisit(conversationId: string): string {
    return this.visit + ':' + (this.draftLosses.get(conversationId) ?? 0)
  }

  draft(conversationId: string, thread: string | null): string {
    return this.drafts.get(`${conversationId}|${thread ?? ''}`) ?? ''
  }
  keepDraft(text: string, conversationId: string, thread: string | null): void {
    if (!this.canCompose(conversationId)) return
    const key = `${conversationId}|${thread ?? ''}`
    const value = text.trim().length > 0 ? text : null
    if ((this.drafts.get(key) ?? null) === value) return
    if (value === null) this.drafts.delete(key)
    else this.drafts.set(key, value)
    this.saveDrafts()
  }
  /** The photos and files of a draft. */
  keepMedia(conversationId: string, thread: string | null, media: MediaDraft): void {
    if (!this.canCompose(conversationId)) return
    try { this.offline.saveDraft(conversationId, thread, media) } catch { this.problem = t('Não consegui guardar os anexos neste aparelho.') }
  }
  private saveDrafts(): void {
    void AsyncStorage.setItem(`${this.prefsKey}:drafts`, JSON.stringify(Object.fromEntries(this.drafts))).catch(() => {})
  }

  start(): void {
    if (this.stopIncoming !== null || this.closed) return
    if (!this.loaded) this.offlineVisit.watch()
    this.stopTokens = Notifications.watchToken((token) => this.registerPush(token))
    const owner = this.reader
    this.stopIncoming = this.link.incoming((i) => this.handle(i, owner), () => this.lateSignOut(owner))
    this.watchNetwork()
  }

  stop(): void {
    if (this.stopIncoming) this.reader++
    this.offlineVisit.stop()
    this.reloading = null
    this.copying.now()
    this.stopTokens?.()
    this.stopTokens = null
    this.pushJob?.abort()
    this.pushJob = null
    if (Notifications.liveServer === this.server.id) Notifications.liveServer = null
    this.stopIncoming?.()
    this.stopIncoming = null
    this.watchNetwork()
    this.lostPictures.pause()
    this.timeInbox()
    this.link.stop()
    for (const desk of this.routineWebhooks) desk.forget()
  }

  close(): void {
    if (!this.closed) this.visit++
    this.closed = true
    this.stop()
    this.skillBook.left()
    this.formDrafts.suspend()
  }

  private eraseCopy(active: boolean): void {
    this.offlineVisit.signOut(() => {
      this.firstAccess = undefined
      try {
        this.formDrafts.clear()
        eraseOffline(this.server.id, active)
      } finally {
        this.offline.reset()
        this.places.left()
      }
    })
  }

  private lateSignOut(owner: number): void {
    if (!this.closed || owner + 1 !== this.reader) return
    this.eraseCopy(false)
  }

  private discardUnverifiedCache(): void {
    this.firstAccess = undefined
    this.visit++
    this.copying.drop()
    this.offline.reset()
    this.places.left()
    this.drafts.clear()
    this.draftLosses.clear()
    this.history.clear()
    this.chatPins = new Set()
    this.favorites = []
    this.muted = []
    this.s.agents = []
    this.s.conversations = []
    this.s.people = []
    this.s.you = null
    this.s.served = new Served()
    this.bumpRevision()
  }

  private foreground = true
  private stopNetwork: (() => void) | null = null

  /** The line hears of the network while there is one to keep and the app is in sight. Back in it, the next try goes at once anyway. */
  private watchNetwork(): void {
    if (this.foreground && this.stopIncoming !== null) {
      this.stopNetwork ??= Network.watch((now) => this.link.network(now))
      return
    }
    this.stopNetwork?.()
    this.stopNetwork = null
  }

  /** A conversation came on screen, or went: its notifications quiet, read on the server. */
  opened(conversationId: string): void {
    this._onScreen = [...this._onScreen, conversationId]
    this.tellViewing()
    void this.refreshReplies(conversationId)
  }
  closedConversation(conversationId: string): void {
    const i = this._onScreen.lastIndexOf(conversationId)
    if (i >= 0) this._onScreen = [...this._onScreen.slice(0, i), ...this._onScreen.slice(i + 1)]
    this.tellViewing()
  }

  private tellViewing(): void {
    const top = this.openConversation
    if (top !== null && this.foreground) this.markRead(top)
    void this.link.viewing(this.foreground ? top : null).catch(() => {})
  }

  markRead(conversationId: string): void {
    if ((this.conversation(conversationId)?.unread ?? 0) <= 0) return
    this.conversations = this.conversations.map((c) => (c.id === conversationId ? c.copy({ unread: 0 }) : c))
    void this.link.call('markRead', { conversationId }).catch(() => {})
  }

  private pausedAt: number | null = null

  /**
   * The app came back: after more than a moment away the line is likely dead (the system froze
   * it, and a quiet line says nothing either way for up to 25 s), so a new one now, as when there
   * was none. After a moment only, the open conversation counts as seen again, and a server that
   * doesn't take that has lost the line too.
   */
  resume(): void {
    this.foreground = true
    this.watchNetwork()
    const away = this.pausedAt !== null ? (Date.now() - this.pausedAt) / 1000 : null
    this.pausedAt = null
    this.elapsed.back()
    if (away !== null && this.phase !== 'signedOut') this.lostPictures.back()
    if (this.phase !== 'live') {
      this.lookAtInbox()
      this.comeBack(away)
      return
    }
    this.registerPush()
    const stale = Link.stale(away ?? 0, this.link.quiet())
    if (stale) this.comeBack(away)
    this.lookAtInbox() // after that: nothing is read through a line that is likely dead
    if (stale) return
    void (async () => {
      const top = this.openConversation
      if (top !== null) this.markRead(top)
      if (!(await this.link.viewing(top, true))) this.startOver()
    })()
  }

  /** The state again, on the line there is or with the next one: what is here may be old until then. */
  private comeBack(away: number | null): void {
    if (this.phase === 'live') this.phase = 'connecting'
    if (this.link.comeBack(away)) this.launch(() => this.catchUp())
  }

  /** A new line. What is here may be old until its state comes: nothing waiting goes before that. */
  private startOver(): void {
    if (this.phase === 'live') this.phase = 'connecting'
    this.link.reconnect()
  }

  /** The app went away: nothing is on screen for the server. */
  pause(): void {
    this.foreground = false
    this.watchNetwork()
    this.lostPictures.pause()
    this.copying.now()
    if (Notifications.liveServer === this.server.id) Notifications.liveServer = null
    this.pausedAt = Date.now()
    this.elapsed.away()
    void this.link.viewing(null).catch(() => {})
  }

  private async handle(incoming: Incoming, owner = this.reader): Promise<void> {
    if (this.closed || owner !== this.reader) return
    switch (incoming.kind) {
      case 'hello':
        this.phase = 'connecting'
        // One asked while there was no line may have given up as this one came: then one of its own.
        if (this.reloading !== null) await this.reloading
        if (owner !== this.reader) return
        if (this.phase === 'connecting' || this.phase === 'offline') await this.catchUp()
        if (owner !== this.reader) return
        this.tellViewing()
        break
      case 'ping':
        // The line is there and the snapshot failed: once more, also with one from before. Without it
        // the app would go on with what it had, and miss what came meanwhile.
        if (this.phase === 'offline') await this.catchUp()
        break
      case 'down':
        if (Notifications.liveServer === this.server.id) Notifications.liveServer = null
        if (this.phase !== 'signedOut') this.phase = 'offline'
        break
      case 'event':
        this.apply(incoming.event)
        break
      case 'notify':
        if (incoming.body === 'signed-out') {
          this.phase = 'signedOut'
          return
        }
        if (!this.foreground && this.registeredToken != null) return
        if (incoming.conversationId && (this.silenced(incoming.conversationId) || this.history.gone(incoming.conversationId))) return
        void Notifications.post(this.server, incoming.title, incoming.body, incoming.conversationId, this.openConversation, this.foreground,
          () => this.phase === 'signedOut' || this.history.gone(incoming.conversationId))
        break
      case 'response':
        break
      case 'synced':
        // What comes behind the snapshot is newer than it: it waits for the snapshot to be in place.
        await this.reloading
        break
    }
  }

  /** The whole state again, as it is from now on, and whether it came: one already on its way may be from before. */
  async reload(): Promise<boolean> {
    const owner = this.reader
    await this.reloading
    if (owner !== this.reader || this.closed) return false
    return this.catchUp()
  }

  /**
   * The whole state, for a line that opens or comes back: the one on its way serves. One at a time:
   * with two, the failure of one would undo what the other brought.
   */
  private catchUp(): Promise<boolean> {
    const owner = this.reader
    this.reloading ??= this.takeSnapshot(owner).finally(() => {
      if (owner === this.reader) this.reloading = null
    })
    return this.reloading
  }

  // The first list can exclude a conversation that rejoins before the disk unlocks.
  // Further losses arrive through clearPhone, including between two snapshots.
  private firstAccess?: Set<string>
  private recoverOffline(): void {
    if (!this.offline.unavailable) return
    this.firstAccess ??= new Set(this.conversations.map(c => c.id))
    const first = this.firstAccess
    const allowed = (id: string) => first.has(id) && !this.draftLosses.has(id) && this.conversation(id) !== null
    if (!this.offline.recover(allowed)) return
    this.firstAccess = undefined
    this.places.recover(this.offline.places(), this.you, allowed)
    this.chatPins = this.offline.chatPins()
    this.favorites = this.offline.favorites()
    this.muted = this.offline.muted()
  }

  private async takeSnapshot(owner: number): Promise<boolean> {
    this.newsMeanwhile = false
    this.accessMeanwhile = null
    this.withdrawn.clear()
    this.inboxBook.asking()
    const asked = this.history.asking()
    try {
      const snap = await this.link.call('snapshot', Snapshot)
      if (owner !== this.reader || this.closed || this.phase === 'signedOut') return false
      if (!this.offlineVisit.confirm()) return false
      this.s.settings = snap.settings
      this.picks.opened(snap.settings.raw)
      this.s.firstSetup = snap.firstSetup
      this.s.readyTeam = snap.readyTeam
      this.s.arrival = snap.arrival
      this.arrivalReads.told()
      this.s.served = snap.served
      this.history.open(snap, asked, this.loaded, this.tabs.conversations)
      this.threadRoots.opened()
      this.s.agentAccess = this.accessMeanwhile ?? snap.agentAccess
      this.s.agents = snap.agents
      const before = this.conversations
      this.s.conversations = snap.conversations.filter((c) => !this.history.gone(c.id))
      this.s.memories = snap.memories
      this.s.connectors = snap.connectors
      this.skillBook.opened(snap.skills)
      this.artifacts = snap.artifacts.filter((a) => !this.history.gone(a.conversationId))
      this.s.people = snap.people
      this.s.former = snap.former
      this.s.you = snap.you
      this.s.needsName = snap.needsName
      this.inboxBook.opened(snap.you === null ? null : (snap.inbox ?? new Inbox({})), this.elapsed.now())
      this.s.inbox = this.inboxBook.shown
      this.timeInbox()
      this.serverZone = snap.serverZone
      this.routineReads.told()
      // What an access took while this was on its way stays out: this may be from before it.
      if (!this.withdrawn.has(this.routineReads)) {
        this.s.routines = snap.routines
        this.unsure.delete(this.routineReads)
      }
      this.replyBook.open({ ...snap.replies, available: this.s.agentAccess.answers === true }, snap.atWork.filter((w) => !this.history.gone(w.conversationId)))
      this.lives.clear()
      this.recoverOffline()
      // What an access took goes from the phone too: while this was on its way, while there was no line, or with the app
      // closed, when all that says so is what was left here.
      for (const id of new Set([...before.map((c) => c.id), ...[...this.drafts.keys()].map(conversationOf), ...this.offline.conversations()])) {
        if (this.conversation(id) !== null) continue
        this.history.leave(id)
        this.clearPhone(id)
      }
      this.places.opened(snap.you, new Set(this.conversations.map((c) => c.id)))
      void Notifications.leave(this.server, (id) => this.conversation(id) === null)
      if (this.accessMeanwhile !== null && !this.s.agentAccess.manage) this.stopManaging()
      this.listFiles()
      this.s.revision++
      this.s.invitesRevision++
      this.loaded = true
      const back = this.phase !== 'live'
      this.s.phase = 'live'
      if (!this.withdrawn.has(this.routineReads)) {
        this.formDrafts.open(JSON.stringify([this.server.id, this.server.origin, this.you]))
        this.checkRoutineDrafts()
        this.checkSkillDrafts()
      }
      this.changed()
      if (back && this.foreground) this.lostPictures.back()
      this.computers.doubt()
      this.aiLimits.doubt()
      this.fileRoom.doubt()
      this.loadOpenReplies(snap.proposedIn)
      if (this.managesConnections) void this.readConnections()
      else this.forgetConnections()
      this.followAi(true)
      for (const shelf of this.sources) void shelf.load()
      this.day.load()
      for (const desk of this.routineWebhooks) {
        this.followRoutineWebhook(desk)
        void desk.load()
      }
      if (this.newsMeanwhile) {
        void this.readInbox()
        void this.readRoutines()
        void this.readArrival()
      }
      this.keepCopy()
      void this.renewPages()
      void this.flushQueue()
      this.registerPush()
      return true
    } catch (e) {
      if (this.closed) {
        if (e instanceof Link.Failure.SignedOut) this.lateSignOut(owner)
        return false
      }
      if (owner !== this.reader) return false
      if (e instanceof Link.Failure.SignedOut) {
        this.phase = 'signedOut'
        return false
      }
      // A key taken off stays said: the snapshot can't come without one (only a hello clears it).
      if (this.phase !== 'signedOut') this.phase = 'offline'
      return false
    }
  }

  private apply(e: Event): void {
    // Late news: neither an agent deleted for good nor what is in a conversation this person lost comes back.
    if (this.history.gone(contentOf(e)) || (e.kind === 'agent' && this.onPostgres && revives(this.agent(e.agent.id), e.agent))) return
    this.skillBook.heard(e, e.kind === 'agent' ? this.agent(e.agent.id) : null)
    const before = e.kind === 'conversation' ? this.conversation(e.conversation.id) : null
    for (const shelf of this.sources) shelf.heard(e, before)
    this.day.heard(e, before)
    for (const desk of this.routineWebhooks) desk.heard(e, before)
    // Whether what waits can be approved is asked again, wherever it waits.
    const moved = movesApprovals(e, e.kind === 'agent' ? this.agent(e.agent.id) : null, before) ? this.replyBook.waitingIn : []
    for (const id of moved) void this.refreshReplies(id)
    switch (e.kind) {
      case 'message': {
        const m = e.message
        this.take(m)
        if (this.replyBook.answered(m)) {
          this.repliesChanged(m.conversationId)
          void this.refreshReplies(m.conversationId)
        }
        break
      }
      case 'messageChanged': {
        const m = e.message
        // Its files went with it, or an administrator took them away to make room: only the ones it still brings stay.
        if (m.deleted || m.filesRemoved !== null) {
          const left = this.artifacts.filter((a) => a.messageId !== m.id || m.attachments.some((f) => f.id === a.id))
          if (left.length < this.artifacts.length) this.artifacts = left // many messages lose theirs at once: only a change draws again
        }
        // What an agent asked for on a message taken back is nobody's to decide any more.
        if (m.deleted) void this.readInbox()
        const before = this.messageById(m.id)
        const archiveChanged = before?.threadArchivedAt !== m.threadArchivedAt
        const filesTaken = before?.filesRemoved !== m.filesRemoved
        if (this.history.changed(m)) {
          this.bump()
          if (m.deleted || archiveChanged || filesTaken) this.copying.soon()
        }
        break
      }
      case 'threadSummary': if (this.history.summed(e.rootId, e.text, e.at)) this.bump(); break
      case 'agent': {
        const before = this.agent(e.agent.id)
        this.agents = upsert(this.agents, e.agent, (x) => x.id)
        // Deleted, it leaves its channels, and nothing else says so.
        if (e.agent.deleted) this.conversations = this.conversations.map((c) => (c.isChannel && c.members.includes(e.agent.id) ? c.copy({ members: c.members.filter((id) => id !== e.agent.id) }) : c))
        if (before === null || before.archived !== e.agent.archived || before.deleted !== e.agent.deleted) {
          if (e.agent.archived || e.agent.deleted) this.withdrawRoutines((r) => r.agentId === e.agent.id)
          else void this.readRoutines()
        }
        if (before !== null && before.archived !== e.agent.archived) this.loadOpenReplies()
        // How many agents chose each account is in the list too.
        if (aiOf(before) !== aiOf(e.agent)) void this.readAi()
        void this.readArrival()
        break
      }
      case 'conversation': {
        const before = this.conversation(e.conversation.id)
        this.history.told(e.conversation)
        this.conversations = upsert(this.conversations, e.conversation, (x) => x.id)
        if (comesBack(before, e.conversation)) {
          void this.readInbox()
          void this.loadOlder(e.conversation.id) // its messages went with it, and only the conversation comes back
        }
        // This comes with every message and every read: only a change in who answers is worth another read.
        if (before?.answersLike(e.conversation) !== true && this._onScreen.includes(e.conversation.id) && !moved.includes(e.conversation.id)) void this.refreshReplies(e.conversation.id)
        if (before?.audienceLike(e.conversation) !== true) this.withdrawRoutines((r) => r.conversationId === e.conversation.id)
        break
      }
      case 'conversationRemoved':
        this.lose(e.id)
        this.keepCopy()
        this.withdrawRoutines((r) => r.conversationId === e.id)
        this.withdrawInbox()
        break
      case 'messagesRemoved':
        this.history.removed(e.ids)
        this.threadRoots.removed(e.ids)
        this.bump()
        this.copying.soon()
        if (e.files.length > 0) this.artifacts = this.artifacts.filter((a) => !e.files.includes(a.id))
        break
      case 'routine': this.routines = upsert(this.routines, e.routine, (x) => x.id); break
      case 'routineRemoved': this.routines = this.routines.filter((r) => r.id !== e.id); break
      case 'routinesChanged':
        void this.readRoutines()
        this.loadOpenReplies() // a run can't be tried again once its routine is another one, and nothing else says so
        break
      case 'memory': this.memories = upsert(this.memories, e.memory, (x) => x.id); break
      case 'memoryRemoved': this.memories = this.memories.filter((m) => m.id !== e.id); break
      case 'connector': this.connectors = upsert(this.connectors, e.connector, (x) => x.id); break
      case 'connectorRemoved': this.connectors = this.connectors.filter((c) => c.id !== e.id); break
      case 'artifact': this.artifacts = upsert(this.artifacts, e.artifact, (x) => x.id); break
      case 'agentComputers': this.computers.news(); break
      case 'settings':
        for (const key of Object.keys(e.settings.raw)) this.picks.heard(key)
        this.settings = e.settings.after(this.settings)
        break
      case 'workspacePicture': this.settings = this.settings.having('workspacePicture', e.picture); break
      case 'docs': void this.readInbox(); break
      case 'wiki': this.wikiRevision = this.wikiRevision + 1; break
      case 'invites':
        if (e.summaryFloor !== null) {
          this.history.invited(e.summaryFloor)
          this.bump()
        }
        this.set('invitesRevision', this.s.invitesRevision + 1)
        break
      case 'people':
        this.people = e.people
        if (e.former.length > 0) this.former = e.former
        if ((this.me?.name ?? '').length > 0) this.needsName = false
        void this.readArrival()
        this.withdrawRoutines(() => true)
        this.withdrawInbox()
        // A role that changed says so only here.
        if (!this.managesConnections) this.forgetConnections()
        else if (this.connections === null) void this.readConnections()
        this.followAi(false)
        this.computers.doubt()
        this.aiLimits.doubt()
        this.fileRoom.doubt()
        break
      case 'personPicture': this.people = this.people.map((p) => (p.id === e.id ? p.copy({ picture: e.picture }) : p)); break
      case 'inbox':
        if (e.inbox === null) void this.readInbox()
        else {
          this.inboxBook.told(e.inbox, this.elapsed.now())
          this.showInbox()
        }
        break
      case 'ai':
        this.set('aiRevision', this.aiRevision + 1)
        this.aiLimits.news()
        void this.readAi()
        void this.readArrival()
        break
      case 'readyTeam':
        this.set('readyTeam', false)
        // Its first agent is the one that lacks an AI, and only the whole state says which that is.
        if (this.firstSetup !== null && this.firstSetup.agentId === null) void this.reload()
        break
      case 'connections': void this.readConnections(); break // the open routine's sources heard it too
      case 'agentReplies':
        // A question asked, answered or closed says so only here: the server sends no inbox with it.
        if (this.replyBook.heard(e.conversationId, e.replies)) void this.readInbox()
        this.repliesChanged(e.conversationId)
        break
      case 'agentDraft':
        // Only the row that shows the words redraws.
        if (this.replyBook.wrote(e.conversationId, e.replyId, e.draft)) this.showWords(e.conversationId)
        break
      case 'agentAccess':
        this.accessMeanwhile = e.access
        this.s.agentAccess = e.access
        if (!e.access.manage) {
          this.stopManaging()
          this.keepCopy()
        }
        this.replyBook.available(e.access.answers === true)
        this.changed()
        this.loadOpenReplies()
        this.withdrawRoutines(() => true)
        this.withdrawInbox()
        break
      case 'agentsPaused':
        this.picks.heard('paused')
        this.settle('paused', e.paused)
        this.computers.doubt()
        break
      case 'skillsChanged': break // the SkillBook heard it
      case 'other': break
    }
    if (e.kind === 'people' || e.kind === 'conversation' || e.kind === 'agent' || e.kind === 'conversationRemoved') this.formDrafts.review()
  }

  private take(m: Message): void {
    this.history.heard(m)
    this.bump()
  }

  /** What an access took while a snapshot was on its way, which may be from before it. */
  private accessMeanwhile: AgentAccess | null = null

  /** This person no longer reads a conversation: nothing of it stays on the screens. */
  private lose(id: string): void {
    const messages = this.history.leave(id)
    this.conversations = this.conversations.filter((c) => c.id !== id)
    this.artifacts = filesWithout(this.artifacts, id, messages)
    this.clearPhone(id)
    void Notifications.leave(this.server, (shown) => shown === id)
    this.showWords(id)
    for (const [reply, l] of this.lives) if (l.conversationId === id) this.lives.delete(reply)
    this.bumpRevision()
  }

  /** …nor anything else of it: its replies and proposals, what a screen read of its memories, what was being written there and what waited to go. */
  private clearPhone(id: string): void {
    this.draftLosses.set(id, (this.draftLosses.get(id) ?? 0) + 1)
    this.directionSends.delete(id)
    for (const [asked, conversation] of this.archiving) if (conversation === id) this.archiving.delete(asked)
    for (const proposal of this.replyBook.forget(id)) {
      this.ownWords.delete(proposal)
      this.typedWords.delete(proposal)
    }
    if (this.serves('agentMemories')) for (const shelf of this.shelves) void shelf.left(id)
    if (!this.draftsLoaded) this.lostUnread.add(id)
    let had = false
    for (const key of [...this.drafts.keys()]) if (conversationOf(key) === id) had = this.drafts.delete(key)
    if (had) this.saveDrafts()
    this.places.forget(id)
    try { this.offline.leave(id) } catch { this.problem = t('Não consegui remover o envio.') }
  }

  /** Without managing agents: the ones in test go, and of the others what only a manager reads. */
  private stopManaging(): void {
    if (!this.onPostgres) return
    const { agents, lost } = withoutManaging(this.agents, this.conversations)
    this.agents = agents
    for (const id of lost) this.lose(id)
  }

  /** The copy again, soon: something in it went. With no copy (this server left the phone meanwhile), there is nothing to take out. */
  private readonly copying = new OneWrite(() => { if (this.offline.hasCopy) this.keepCopy() })

  /** What is here now, for the next time the app opens without a line. */
  private keepCopy(): void {
    this.copying.drop()
    if (this.offlineVisit.revoked) return
    try {
      this.offline.cache({ you: this.you, people: this.people, agents: this.agents, conversations: this.conversations, served: this.s.served, messages: this.stored.values() })
    } catch { /* The connection remains usable without the disk. */ }
  }

  // MARK: what the screens read

  /** The person this phone is, on a server with people. */
  get me(): Person | null { return this.person(this.you) }
  person(id: string | null | undefined): Person | null {
    if (id == null) return null
    return this.people.find((p) => p.id === id) ?? this.former.find((p) => p.id === id) ?? null
  }
  /** Several people share this Tucano: names start to matter. */
  get isShared(): boolean { return this.people.length > 1 }
  /** May change the Tucano itself: an admin, or anyone on an older server, where the one person is the owner. */
  get isAdmin(): boolean { return this.you === null || this.me?.isAdmin === true }
  get isOwner(): boolean { return this.you === null || this.me?.role === 'owner' }

  /** This Tucano answers every one of these methods: an entry that leads to another isn't shown. */
  serves(...need: string[]): boolean { return this.s.served.all(...need) }
  silenced(conversationId: string): boolean { return this.s.served.silences(conversationId, this.muted) }
  /** The wiki, the memory, the skills or the routines are on this Tucano: without them, nothing leads there. */
  has(area: Area): boolean { return this.s.served.has(area) }

  /** On PostgreSQL: it lists what it answers, and says that some things changed without sending them. */
  get onPostgres(): boolean { return this.s.served.methods !== null }

  /** How this person's day is going, read while a screen shows it (`DayShelf.shown`). */
  readonly day = new DayShelf(this, () => this.elapsed.now())
  get servesDay(): boolean { return this.onPostgres && this.serves('dayWork') }

  /** It says what a routine can look up. An older server lists nothing, and refuses to say. */
  get servesSources(): boolean { return this.onPostgres && this.serves('routineSources') }
  /** It tells the steps of a routine's run to whoever reads it. */
  get servesSteps(): boolean { return this.onPostgres && this.serves('routineSteps') }
  get servesRoutineWebhook(): boolean { return !this.closed && this.phase !== 'signedOut' && this.onPostgres && this.serves('routineWebhook', 'configureRoutineWebhook', 'removeRoutineWebhook') }
  get isLive(): boolean { return this.phase === 'live' }
  get inSight(): boolean { return this.foreground }

  /** Written by this phone's person. */
  isMine(a: Author): boolean {
    if (a.kind === 'me') return true
    if (a.kind === 'person') return a.id === this.you
    return false
  }

  /** A person's name as a chat shows it: "Você" for me, the first name otherwise. */
  name(ofPerson: string | null | undefined): string {
    if (ofPerson == null) return t('Alguém')
    if (ofPerson === this.you) return t('Você')
    const p = this.person(ofPerson)
    if (p === null) return t('Alguém que saiu')
    return p.firstName.length > 0 ? p.firstName : t('Alguém')
  }

  get team(): Agent[] { return this.agents.filter((a) => a.isTeam) }
  agent(id: string | null | undefined): Agent | null {
    if (id == null) return null
    return this.agents.find((a) => a.id === id) ?? null
  }
  conversation(id: string): Conversation | null { return this.conversations.find((c) => c.id === id) ?? null }
  messageById(id: string): Message | null { return this.stored.get(id) ?? null }

  /** The lists, told that messages changed: at once when it's been a while, else once the burst settles. */
  private bump(): void {
    this.listFiles() // what went of them doesn't wait for the burst
    const now = Date.now()
    if (!this.bumping && now - this.lastBump > 100) {
      this.lastBump = now
      this.bumpRevision()
      return
    }
    if (this.bumping) return
    this.bumping = true
    setTimeout(() => {
      this.bumping = false
      this.lastBump = Date.now()
      this.bumpRevision()
    }, 100)
  }

  /** A channel's name, or the agent's for a DM. */
  title(c: Conversation): string {
    return c.isChannel ? c.name : (this.agent(c.name)?.name ?? t('Conversa'))
  }

  /** A conversation, as it reads: a DM in one line (thread replies in place), a channel with its threads folded. */
  timeline(conversationId: string): Message[] {
    const flat = this.conversation(conversationId)?.isChannel === false
    return this.index.timeline(conversationId, flat)
  }

  /** What a conversation's screen shows, or a thread's. */
  rows(conversationId: string, threadRootId: string | null): Message[] {
    return this.index.rows(conversationId, threadRootId, this.conversation(conversationId)?.isChannel === false)
  }

  /** The latest reply in a thread, for the chip that opens it. */
  lastReply(rootId: string): Message | null { return this.index.lastReply(rootId) }
  thread(rootId: string): Message[] { return this.index.thread(rootId) }
  replies(rootId: string): number { return this.index.replies(rootId) }
  last(conversationId: string): Message | null { return this.index.last(conversationId) }

  /** Conversations, the most recent first. */
  get recentConversations(): Conversation[] {
    return [...this.conversations].sort((a, b) => this.index.lastAt(b.id) - this.index.lastAt(a.id))
  }

  /** Questions agents asked this person. */
  get asked(): Question[] {
    return (this.inbox?.questions ?? []).filter((q) => q.state === 'open').sort((a, b) => b.createdAt - a.createdAt)
  }

  /** Documents waiting for this person's yes (servers from 0.2.49), oldest first: the longest waiting. */
  get waitingDocuments(): WaitingDocument[] {
    return [...(this.inbox?.documents ?? [])].sort((a, b) => a.updatedAt - b.updatedAt)
  }

  /** Everything that waits on this person, in the order it is shown. */
  get needs(): Need[] {
    return needsOf({ asked: this.asked, proposals: this.proposals(), documents: this.waitingDocuments, wiki: this.inbox?.wiki ?? null, limits: this.nearLimits, room: this.nearRoom })
  }
  /** The limits on AI use that are near: whose they are is only for who runs the installation. */
  get nearLimits(): readonly NearLimit[] {
    return this.isAdmin && this.serves('dismissAiLimit') ? (this.inbox?.limits ?? []) : []
  }
  /** The team's room for files, nearly full: for the same people. */
  get nearRoom(): NearRoom | null {
    return this.isAdmin && this.serves('dismissAttachmentRoom') ? (this.inbox?.fileRoom ?? null) : null
  }
  get waitingCount(): number { return countOf(this.needs) }

  /** Who is at work on what this person asked. Without the line, nobody knows. */
  get working(): AtWork[] {
    return this.phase === 'live' ? this.replyBook.working : []
  }

  /** The agents at work in a conversation, each one once. */
  workingIn(conversationId: string): string[] {
    return [...new Set(this.working.filter((w) => w.conversationId === conversationId).map((w) => w.agentId))]
  }

  get upcomingRoutines(): Routine[] {
    if (!this.has('routines')) return []
    return this.routines.filter((r) => r.enabled && r.nextAt !== null).sort((a, b) => (a.nextAt ?? 0) - (b.nextAt ?? 0))
  }

  isWorking(agentId: string): boolean {
    return this.working.some((w) => w.agentId === agentId)
  }

  // MARK: actions

  private readonly directionSends = new Map<string, SameSend>()

  async directReply(reply: AgentReply, text: string): Promise<boolean> {
    const { conversationId, id } = reply
    if (this.phase !== 'live' || this.history.gone(conversationId)) return false
    const sends = this.directionSends.get(conversationId) ?? new SameSend()
    this.directionSends.set(conversationId, sends)
    const previous = sends.pending(id, text)
    const clientId = sends.id(id, text)
    const live = () => this.directionSends.get(conversationId) === sends && this.phase === 'live'
    const received = async () => {
      try {
        const list = await this.link.call('agentReplies', { conversationId }, AgentReply.list)
        return list.some((r) => r.id === id && r.directionReceipts.includes(clientId))
      } catch {
        return undefined
      }
    }
    const unknown = () => { this.problem = t('Envio sem confirmação. Confira a conversa antes de repetir.') }
    if (previous) {
      const known = await received()
      if (!live()) return false
      if (known === true) {
        sends.went(id, text)
        return true
      }
      if (known === undefined) {
        unknown()
        return false
      }
    }
    if (!live()) return false
    try {
      await this.link.call('sendMessage', { conversationId, text, mode: 'steer', steerTo: id, clientId })
    } catch (error) {
      if (!live()) return false
      if (error instanceof Link.Failure.Refused && refused(error)) {
        sends.went(id, text)
        this.problem = notSent(error.why, error.code)
        return false
      }
      const known = await received()
      if (!live()) return false
      if (known !== true) {
        unknown()
        return false
      }
    }
    sends.went(id, text)
    return live()
  }

  /** The ids of what Today asks and of what a new conversation suggests: after a doubt, each goes again as the same message. */
  readonly todaySends = new SameSend()
  readonly suggestedSends = new SameSend()

  /** Sends one that isn't in the queue. True once the server has it, and false when this phone was signed out meanwhile. */
  async send(text: string, conversationId: string, same: SameSend): Promise<boolean> {
    const { visit } = this
    const end = await this.deliver(text, conversationId, null, [], [], { clientId: same.id(conversationId, text) })
    if (visit !== this.visit || end !== 'sent') return false
    same.went(conversationId, text)
    return true
  }

  /**
   * A line that broke mid-way, or a server that failed, may have delivered it anyway: then it is in the
   * conversation in a few seconds, and that counts as sent (no double).
   * `more`: the send's own id, and the leave for the agents to have the files (leaveParams). With a leave, 'unsent' when the
   * line went before the message did: nothing was written, and who it calls has to be checked again.
   */
  private async deliver(text: string, conversationId: string, thread: string | null, images: Record<string, JSON>[], files: Record<string, JSON>[], more: Record<string, JSON>): Promise<SendEnd> {
    const { visit } = this
    const p: Record<string, JSON> = { conversationId, text, ...more }
    if (thread !== null) p.threadId = thread
    if (images.length > 0) p.images = images
    // Files that aren't photos go with the message: the server keeps them with it and reads them for the agents.
    if (files.length > 0) p.files = files
    const outgoing = new Outgoing(conversationId, thread, text, this.stored.values())
    try {
      await this.link.call('sendMessage', p)
      return 'sent'
    } catch (e) {
      if (visit !== this.visit) return 'unsure' // another session: it hears nothing of this one
      if (e instanceof Link.Failure.Refused && refused(e)) {
        this.problem = notSent(e.why, e.code)
        if (behind(e.code)) void this.reload()
        return 'refused'
      }
      if (more.shareFiles === true && e instanceof Link.Failure.Gone) return 'unsent'
      const end = await outgoing.lookedFor({
        isMine: (a) => this.isMine(a),
        here: () => this.stored.values(),
        read: () => this.readLast(conversationId, thread),
        again: this.onPostgres ? () => this.link.call('sendMessage', p).then(() => true, () => false) : null,
        reload: () => this.reload(),
        left: () => visit !== this.visit,
      })
      if (end === 'unsure' && visit === this.visit) this.problem = t('Envio sem confirmação. Confira a conversa antes de repetir.')
      return end
    }
  }

  /** The last messages the server has of a conversation, back to `thread`. Only to look at: what comes in goes through loadOlder or a snapshot. */
  private async readLast(conversationId: string, thread: string | null): Promise<Message[]> {
    const page = { conversationId, before: Number.MAX_SAFE_INTEGER, asked: this.history.asking() }
    return (await this.readPage(page, thread ?? undefined)).messages
  }

  private calledBy(text: string, conversationId: string): Agent[] {
    return calledBy(text, this.conversation(conversationId), this.agents, this.isShared)
  }

  /** The option to send a message's files to the agents it calls: only once the server said that they answer. */
  fileOffer(text: string, conversationId: string, files: readonly AttachedFile[]): FileOffer | null {
    if (!this.loaded || !this.replyBook.active) return null
    return fileOffer(text, files, this.calledBy(text, conversationId), (a) => this.computers.stillOpens(a), this.s.served.readsDocuments && this.computers.stands)
  }

  /** Earlier messages of a conversation, from the server, before what's here. False when there are none. */
  async loadOlder(conversationId: string, through?: string): Promise<boolean> {
    return (await this.askOlder(conversationId, through)) === 'came'
  }

  /** Whether the server answered with the messages back to this one, or had none left to bring. With no answer, what is further back is not known. */
  async loadBackTo(conversationId: string, through: string): Promise<boolean> {
    let end = await this.askOlder(conversationId, through)
    // The whole state came first, and the page was from before it: only that, and it may be asked again.
    for (let more = 2; end === 'stale' && more > 0; more--) end = await this.askOlder(conversationId, through)
    return end === 'came' || end === 'none'
  }

  /** `stale`: the page doesn't count any more, for a whole state came meanwhile. */
  private async askOlder(conversationId: string, through?: string): Promise<'came' | 'none' | 'stale' | 'lost'> {
    const asked = this.history.older(conversationId)
    if (asked === null) return 'none'
    const over = (): 'stale' | 'lost' => (this.closed || this.phase === 'signedOut' || this.history.gone(conversationId) ? 'lost' : 'stale')
    try {
      const page = await this.readPage(asked, through)
      if (!this.historyCurrent(asked)) return over()
      this.history.join(asked, page.messages, page.since)
      this.bumpRevision()
      return page.messages.length > 0 ? 'came' : 'none'
    } catch (e) {
      if (isCancel(e)) throw e
      if (!this.historyCurrent(asked)) return over()
      this.problem = t('Não consegui trazer as mensagens anteriores.')
      return 'lost'
    }
  }

  // An ordinary reload can replace a page of history while the action is still ours.
  // Losing access, even briefly, withdraws it in clearPhone.
  private readonly archiving = new Map<number, string>()

  /** A lost answer is settled by the thread, never by repeating the change. */
  async archiveThread(root: Message, archived: boolean): Promise<void> {
    const { id: rootId, conversationId } = root
    const here = () => !this.closed && this.phase !== 'signedOut' && this.conversation(conversationId) !== null
    if (!here() || !this.serves('archiveThread') || this.messageById(rootId)?.conversationId !== conversationId) return
    const asked = this.history.asking()
    this.archiving.set(asked, conversationId)
    const current = () => here() && this.archiving.has(asked)
    try {
      await this.request('archiveThread', { rootId, archived })
    } catch (e) {
      if (!current()) return
      if (e instanceof Refusal && refused(e)) {
        this.problem = e.why
        return
      }
      const reading = this.history.asking()
      const messages = await this.readThread(conversationId, rootId, reading).catch(() => null)
      if (!current()) return
      if (!this.history.counts({ conversationId, asked: reading })) {
        // A newer opening has precedence over the page we just read.
        const latest = this.messageById(rootId)
        if (latest?.conversationId === conversationId && (latest.threadArchivedAt != null) === archived) return
      } else if (messages?.some(m => m.id === rootId && m.conversationId === conversationId)) {
        this.history.joinThread(conversationId, rootId, reading, messages)
        this.bumpRevision()
        if ((this.messageById(rootId)?.threadArchivedAt != null) === archived) return
      }
      this.problem = t('Não deu para confirmar a alteração na thread.')
    } finally {
      this.archiving.delete(asked)
    }
  }

  /** Where the first message of a thread is, as far as this phone knows. */
  threadStanding(conversationId: string, rootId: string): ThreadStanding {
    return this.threadRoots.standing(rootId, conversationId, this.messageById(rootId), this.phase !== 'offline')
  }

  /** A screen that looks for a thread asks again when this changes (ThreadRoots.round). */
  get threadRound(): number { return this.threadRoots.round }

  /** Asks the server for a thread whose first message isn't here, or may not be there any more. */
  async lookForThread(conversationId: string, rootId: string): Promise<ThreadStanding> {
    const look = this.threadRoots.look(rootId, async () => {
      const asked = this.history.asking()
      const counts = (): boolean => this.historyCurrent({ conversationId, asked })
      try {
        const thread = await this.readThread(conversationId, rootId, asked)
        if (counts()) return this.history.joinThread(conversationId, rootId, asked, thread) ? 'here' : 'gone'
      } catch (e) {
        if (counts()) throw e
      }
      return this.closed || this.phase === 'signedOut' || this.history.gone(conversationId) ? 'unsure' : 'stale'
    })
    this.changed()
    await look
    this.bumpRevision()
    return this.threadStanding(conversationId, rootId)
  }

  private historyCurrent(page: Pick<OlderPage, 'conversationId' | 'asked'>): boolean {
    return !this.closed && this.phase !== 'signedOut' && !this.history.gone(page.conversationId) && this.history.counts(page)
  }

  private readPage(page: OlderPage, through = page.through): Promise<{ messages: Message[]; since: number | null }> {
    const params = { conversationId: page.conversationId, before: page.before, ...(through ? { through } : {}) }
    return readHistory(page, this.s.served.historyPages, () => this.historyCurrent(page),
      (cursor) => this.link.call('olderMessages', { ...params, ...cursor }))
  }

  private async readThread(conversationId: string, rootId: string, asked: number): Promise<Message[]> {
    const page = { conversationId, rootId, asked }
    const thread = await readHistory(page, this.s.served.historyPages, () => this.historyCurrent(page),
      (cursor) => this.link.call('threadMessages', { rootId, ...cursor }))
    return thread.messages
  }

  private renewals = 0
  /**
   * What is here from before the whole state that came, as it is now: nothing else says what was changed or deleted there
   * while there was no line. The conversation on screen first, its pages and then the threads that are here on their own.
   * One request at a time, however many there are: they share the line with what the person does. One with no answer
   * holds no other, and stays for the next whole state.
   */
  private async renewPages(): Promise<void> {
    const mine = ++this.renewals
    const open = this.openConversation
    const over = (): boolean => this.closed || mine !== this.renewals || this.phase !== 'live'
    for (const id of this.history.stale.sort((a, b) => Number(b === open) - Number(a === open))) {
      for (let page = this.history.again(id); page !== null; page = this.history.again(id)) {
        try {
          const now = await this.readPage(page)
          if (over()) return
          if (!this.history.counts(page)) break
          this.history.renew(page, now.messages, now.since)
        } catch {
          if (over()) return
          this.history.putOff(page)
        }
        this.bumpRevision()
        this.copying.soon()
      }
      for (const root of this.history.alone(id)) {
        if (!this.history.alone(id).includes(root)) continue // it came meanwhile, or the conversation went
        await this.lookForThread(id, root)
        if (over()) return
        this.copying.soon()
      }
    }
  }

  // The replies this person asked for, by conversation: read when it opens, then kept by the server's news.
  private readonly replyBook = new ReplyBook()

  /** Waiting or being written. */
  replyWork(conversationId: string, requestId: string, batch?: string, threadId: string | null = null): AgentReply[] {
    return this.phase === 'live' ? this.replyBook.work(conversationId, requestId, batch, threadId) : []
  }

  goingReplies(conversationId: string, threadId: string | null): AgentReply[] {
    return this.phase === 'live' ? this.replyBook.going(conversationId, threadId) : []
  }

  /** Ended without a whole answer, with another go. */
  replyAttempts(conversationId: string, threadId: string | null): AgentReply[] {
    if (this.phase !== 'live') return []
    return this.replyBook
      .attempts(conversationId, threadId, (id) => this.agent(id)?.archived === true)
      .filter((r) => (r.attempt === 'continue' ? this.serves('continueAgentReply') : this.serves('retryAgentReply')))
  }

  /** Ended badly, with nothing to try. */
  replyOver(conversationId: string, threadId: string | null): AgentReply | null {
    return this.phase === 'live' ? this.replyBook.over(conversationId, threadId, (id) => this.agent(id)?.archived === true) : null
  }

  /** What keeps the channel's lead, or the AI that chooses who answers, from answering there, for whoever the server tells. */
  leadOut(conversationId: string, threadId: string | null): AgentReply | null {
    return this.phase === 'live' ? this.replyBook.leadOut(conversationId, threadId) : null
  }

  /** Why no agent answers here, when this conversation says so over its field. */
  offOver(conversationId: string, threadId: string | null): AgentsOff | null {
    const c = this.conversation(conversationId)
    const alone = c !== null && !c.isChannel && this.agent(c.name) !== null
    return this.s.agentAccess.offOver({ alone, paused: this.replyBook.pausedOver(conversationId, threadId, alone) })
  }

  /** Another go at it would be refused: it was repeated already, here or on another device. */
  attemptGone(reply: AgentReply): boolean {
    return this.phase === 'live' && this.replyBook.gone(reply)
  }

  /** The words of a reply being written: only the views that show them follow them (`useLive`). */
  live(reply: AgentReply): LiveText {
    let l = this.lives.get(reply.id)
    if (!l) {
      l = { conversationId: reply.conversationId, words: new LiveText(this.replyBook.words(reply.conversationId, reply.id)) }
      this.lives.set(reply.id, l)
    }
    return l.words
  }

  private showWords(conversationId: string): void {
    for (const [id, l] of this.lives) if (l.conversationId === conversationId) l.words.text = this.replyBook.words(conversationId, id)
  }

  private repliesChanged(conversationId: string): void {
    this.showWords(conversationId)
    this.tellCleared()
    this.changed()
  }

  /** Decisions whose answer was lost, or that a service was still running: how they ended, now that it is here. */
  private tellCleared(): void {
    const ended = this.replyBook.cleared()
    for (const p of ended) this.ownWords.delete(p.id)
    const unsaid = ended.filter((p) => this.leftToTheBar(p))
    const [well, badly] = [true, false].map((asAsked) => {
      const these = unsaid.filter((p) => endsWell(p.ending ?? 'unseen') === asAsked)
      return [...new Set(these.map((p) => saidAway(p, endingWords(p.ending ?? 'unseen'))))].join(' ')
    })
    if (well) this.tell(well, true, true)
    if (badly) this.tell(badly, false, true)
  }

  // How each proposal was last said to have ended. Null: seen waiting on this phone, with no end said yet.
  private readonly saidEnds = new Map<string, Ending | null>()
  private readonly endCards = new Set<(id: string, words: string) => boolean>()
  /** A card on screen that says how its own proposal ended: it answers whether it did. Returns how to end it. */
  showsEnds(card: (id: string, words: string) => boolean): () => void {
    this.endCards.add(card)
    return () => { this.endCards.delete(card) }
  }

  /** The decision, the news and the card may each find out the same end: only the first one is said, and in one place. */
  private leftToTheBar(p: ToolProposal): boolean {
    const ending = p.ending ?? 'unseen'
    if (this.saidEnds.get(p.id) === ending) return false
    this.saidEnds.set(p.id, ending)
    return ![...this.endCards].some((says) => says(p.id, endingWords(ending)))
  }

  /** Says how a proposal ended, once: on the card that shows it, or else in the bar. `lost`: as in `tell`. */
  sayEnd(p: ToolProposal, lost = false): void {
    const ending = p.ending ?? 'unseen'
    if (this.leftToTheBar(p)) this.tell(endingWords(ending), endsWell(ending), lost)
  }

  /** A card shows it as it is now. One that was seen waiting may have ended with the line down, or decided elsewhere. */
  sawProposal(p: ToolProposal): void {
    if (this.saidEnds.has(p.id)) {
      if (p.ending !== null) this.sayEnd(p, true) // others may have ended with it
    } else if (p.waits) this.saidEnds.set(p.id, null)
  }

  private toldWell = new Told()
  private toldBadly = new Told()
  /** Says how a decision ended, over what was said of another unless that one's answer was `lost`. */
  tell(words: string, well: boolean, lost = false): void {
    if (well) this.notice = this.toldWell.next(this.notice, words, lost)
    else this.problem = this.toldBadly.next(this.problem, words, lost)
  }

  /**
   * With the AI service out too: what waits for this person can still be decided. It goes out at once, for who acted and
   * waits to know how that went. When it is only for the list to be right, `refreshReplies` asks for less.
   */
  private async loadReplies(conversationId: string, since = this.replyBook.reading()): Promise<Reading> {
    if (this.closed || this.phase !== 'live' || !this.serves('agentReplies') || this.history.gone(conversationId)) return 'failed'
    try {
      const list = await this.link.call('agentReplies', { conversationId }, AgentReply.list)
      if (this.closed) return 'failed'
      if (!this.replyBook.read(conversationId, since, list)) return 'overtaken'
      this.repliesChanged(conversationId)
      return 'taken'
    } catch { // The news of each reply still comes down the stream.
      return 'failed'
    }
  }

  /** News says that these may be others now: one read at a time, and one more for all that comes meanwhile. */
  async refreshReplies(conversationId: string): Promise<void> {
    const since = this.replyBook.ask(conversationId)
    if (since === null) return
    await this.loadReplies(conversationId, since)
    if (this.replyBook.landed(conversationId, since)) void this.refreshReplies(conversationId)
  }

  private loadOpenReplies(others: readonly string[] = []): void {
    for (const id of new Set([...this._onScreen, ...others, ...this.replyBook.doubtful])) void this.refreshReplies(id)
  }

  private readonly inboxBook = new InboxBook()
  private inboxTimer: ReturnType<typeof setTimeout> | undefined
  private readonly elapsed = new Elapsed()
  private readonly routineReads = new Reread()
  /** What an access that changed may have taken from this person, until it is read again. */
  private readonly unsure = new Set<Reread>()
  /** What an access took since the last snapshot was asked for. */
  private readonly withdrawn = new Set<Reread>()
  /** The server said something changed while a snapshot was on its way, which may be from before it. */
  private newsMeanwhile = false

  /** The inbox again, when the server only says it changed. */
  private async readInbox(): Promise<void> {
    this.newsMeanwhile = true
    if (this.phase !== 'live' || !this.serves('inbox')) return
    const asked = this.inboxBook.ask()
    if (asked === null) return
    let read: Inbox | null = null
    try {
      read = await this.link.call('inbox', Inbox)
    } catch { /* What's here stays, and the book says when to try again. */ }
    const next = this.inboxBook.ended(asked, read, this.elapsed.now(), !this.closed && this.phase === 'live')
    this.showInbox()
    if (next === 'again') void this.readInbox()
    else if (next === 'whole') void this.reload()
  }

  /** What the book says goes on screen, and its timer runs for what comes next. */
  private showInbox(): void {
    this.set('inbox', this.inboxBook.shown)
    this.timeInbox()
  }

  private timeInbox(): void {
    clearTimeout(this.inboxTimer)
    const wait = this.stopIncoming === null ? null : this.inboxBook.wait(this.elapsed.now())
    this.inboxTimer = wait === null ? undefined : setTimeout(() => this.lookAtInbox(), wait)
  }

  /** A question's time may be over, or a read that failed may be due again. */
  private lookAtInbox(): void {
    const read = this.inboxBook.tick(this.elapsed.now())
    this.showInbox()
    if (read) void this.readInbox()
  }

  /** What's in the inbox is what this person may see now. False: an access changed, and it is empty until it is read again. */
  get inboxKnown(): boolean { return this.inboxBook.known }

  /** An access changed: the inbox empties now, as on the page, and is read again. */
  private withdrawInbox(): void {
    if (!this.onPostgres || !this.serves('inbox')) return
    this.inboxBook.withdraw()
    this.showInbox()
    void this.readInbox()
  }

  /** The routines again: the server only says they changed. */
  private async readRoutines(): Promise<void> {
    this.newsMeanwhile = true
    if (this.phase !== 'live' || !this.onPostgres || !this.serves('listRoutines') || !this.routineReads.ask()) return
    let read: Routine[] | null = null
    try {
      read = await this.link.call('listRoutines', Routine.list)
    } catch { /* What's here stays: the next news, or the next snapshot, brings them. */ }
    const { keep, again } = this.routineReads.ended()
    if (this.closed || this.phase !== 'live') return
    if (read !== null && keep) {
      this.unsure.delete(this.routineReads)
      this.routines = read
    }
    if (again) void this.readRoutines()
    else if (this.unsure.has(this.routineReads)) void this.reload()
  }

  private readonly arrivalReads = new Reread()
  /**
   * Which agents answer who an invite just brought, when what decides it changes, as the page reads it (ArrivalCard.tsx
   * useArrivalNews). Without an answer, what's here stays: they asked for nothing.
   */
  private async readArrival(): Promise<void> {
    this.newsMeanwhile = true
    if (this.arrival === null || this.phase !== 'live' || !this.serves('arrival') || !this.arrivalReads.ask()) return
    let read: { readonly answer: JSON } | null = null
    try {
      read = { answer: await this.link.call('arrival') }
    } catch { /* The next change, or the next snapshot, brings it. */ }
    const { keep, again } = this.arrivalReads.ended()
    if (this.closed || this.phase !== 'live' || this.arrival === null) return
    if (read !== null && keep) this.set('arrival', arrivalAfter(read.answer, this.arrival))
    if (again) void this.readArrival()
  }

  /** An access changed: the routines it may have taken leave now, as on the page, and all are read again. */
  private withdrawRoutines(lost: (r: Routine) => boolean): void {
    if (!this.onPostgres || !this.serves('listRoutines')) return
    this.unsure.add(this.routineReads)
    if (this.routines.some(lost)) this.routines = this.routines.filter((r) => !lost(r))
    this.withdrawn.add(this.routineReads)
    this.routineReads.told()
    void this.readRoutines()
  }

  async stopReply(reply: AgentReply): Promise<void> {
    await this.act('cancelAgentReply', { id: reply.id }, t('Não consegui parar.'), async () =>
      (await this.loadReplies(reply.conversationId)) !== 'failed' && !this.replyBook.going(reply.conversationId, null).some((r) => r.id === reply.id))
    await this.loadReplies(reply.conversationId)
  }

  /** Another go at a reply, from the start (with a direction, if any) or from where it was cut. Throws what the server refused. */
  async attemptReply(reply: AgentReply, direction: string): Promise<void> {
    const note = direction.trim()
    try {
      if (reply.attempt === 'continue') await this.request('continueAgentReply', { id: reply.id })
      else await this.request('retryAgentReply', { id: reply.id, ...(note.length > 0 ? { note } : {}) })
    } finally {
      void this.refreshReplies(reply.conversationId)
    }
  }

  /** The time zone a proposed routine's times are in. */
  serverZone: string | null = null

  private get showsProposals(): boolean { return this.phase === 'live' && this.serves('decideApproval') }

  /** What agents propose, waiting for this person: in a conversation, in a thread, or everywhere. */
  proposals(conversationId: string | null = null, threadId: string | null = null): AgentReply[] {
    return this.showsProposals ? this.replyBook.proposed(conversationId, threadId) : []
  }

  waitsOver(messageId: string): boolean { return this.showsProposals && this.replyBook.waitsOver(messageId) }

  /** With none of a conversation's proposals here, whether that is because there is none: the line is up, and its replies came. */
  knowsProposals(conversationId: string): boolean { return this.showsProposals && this.replyBook.knows(conversationId) }

  /** The latest one in a conversation that ended while this phone had it waiting, until it is closed. */
  endedProposal(conversationId: string, threadId: string | null): AgentReply | null {
    return this.showsProposals ? this.replyBook.ended(conversationId, threadId) : null
  }

  closeProposal(id: string): void {
    this.replyBook.close(id)
    this.changed()
  }

  /** How the ones of the conversations read so far ended, the newest first. */
  endedProposals(): AgentReply[] {
    return this.showsProposals ? this.replyBook.allEnded() : []
  }

  // What this person wrote over a proposal and hasn't approved, by proposal: every card of it shows the same.
  private readonly ownWords = new Map<string, OwnTexts>()
  wordsOver(id: string): OwnTexts | null { return this.ownWords.get(id) ?? null }
  writeOver(id: string, texts: OwnTexts | null): void {
    if (texts === null) this.ownWords.delete(id)
    else this.ownWords.set(id, texts)
    this.changed()
  }

  // What is still in the editor of each: the card, and the editor with it, go while the line is down.
  private readonly typedWords = new Map<string, OwnTexts>()
  wordsTyped(id: string): OwnTexts | null { return this.typedWords.get(id) ?? null }
  /** Redraws nothing: only the editor, which knows it already, shows it. */
  typeOver(id: string, texts: OwnTexts | null): void {
    if (texts === null) this.typedWords.delete(id)
    else this.typedWords.set(id, texts)
  }

  private readonly shelves = new Set<MemoryShelf>()
  /** A screen with agents' memories: what it read goes when this person may no longer read it. Returns how to end it. */
  shows(shelf: MemoryShelf): () => void {
    this.shelves.add(shelf)
    return () => { this.shelves.delete(shelf) }
  }

  private readonly sources = new Set<SourcesShelf | StepsShelf>()
  /** The screen of a routine, with what it can look up, or the steps of its run: read now, or as soon as the line opens. Returns how to end it. */
  showsSources(shelf: SourcesShelf | StepsShelf): () => void {
    this.sources.add(shelf)
    if (this.phase === 'live') void shelf.load()
    return () => {
      this.sources.delete(shelf)
      shelf.stop()
    }
  }

  private readonly routineWebhooks = new Set<RoutineWebhookDesk>()
  private followRoutineWebhook(desk: RoutineWebhookDesk): boolean {
    return desk.follow(this.routines.find((r) => r.id === desk.routineId) ?? null)
  }

  showsRoutineWebhook(desk: RoutineWebhookDesk): () => void {
    this.routineWebhooks.add(desk)
    this.followRoutineWebhook(desk)
    if (this.phase === 'live') void desk.load()
    return () => {
      this.routineWebhooks.delete(desk)
      desk.forget()
    }
  }

  private readonly deciding = new Turns()
  private visit = 0 // invalidates work from a closed store or a signed-out session
  get sessionVisit(): number { return this.visit }
  isDeciding(reply: AgentReply): boolean { return this.deciding.has(reply.proposal?.id ?? '') }

  /**
   * Approves or refuses what an agent proposed; `texts` are the words approved in place of the agent's, as the card
   * showed them. Returns the proposal as it ended, 'unconfirmed' when the server took it, or may have, but this phone
   * couldn't read how it ended (it is told once it is read: tellCleared), or null when there is nothing to say: it was
   * already deciding it, or it can't be approved any more, as its card says by now, or was signed out or lost the
   * conversation meanwhile. Throws what the server refused.
   */
  async decideProposal(reply: AgentReply, approve: boolean, texts: OwnTexts | null = null): Promise<ToolProposal | 'unconfirmed' | null> {
    const p = reply.proposal
    if (p === null || !p.decidable || (approve && this.replyBook.held(reply, this.paused) !== null)) return null
    const { visit } = this
    const left = (): boolean => visit !== this.visit || this.history.gone(reply.conversationId)
    try {
      return await this.deciding.run(p.id, async () => {
        this.changed()
        const doubted = this.replyBook.trust(p.id)
        const params: Record<string, JSON> = { id: p.id, decision: approve ? 'approved' : 'refused' }
        if (approve && texts !== null && Object.keys(texts).length > 0) params.texts = { ...texts }
        let failed: unknown = null
        try {
          await this.request('decideApproval', params)
        } catch (e) {
          failed = e
        }
        if (left()) return null
        this.replyBook.decided(reply.conversationId, failed === null ? reply.id : null)
        const { known, proposal: now } = await readBack(
          failed === null,
          async () => (left() ? 'failed' : this.loadReplies(reply.conversationId)),
          () => this.replyBook.proposal(reply.conversationId, p.id),
        )
        if (left()) return null
        const lost = failed instanceof Refusal && !refused(failed)
        // The answer to this one was lost, or to one before it: it may have been decided, and how it is now says so.
        if (now?.waits === false && (failed === null || lost || doubted)) {
          this.ownWords.delete(p.id)
          return this.replyBook.saying(reply.conversationId, now)
        }
        if (failed === null || lost || doubted) this.replyBook.doubt(reply.conversationId, p.id)
        if (failed !== null && (!lost || (known && now?.waits === true))) throw failed
        if (failed === null) this.ownWords.delete(p.id)
        return 'unconfirmed'
      })
    } finally {
      this.changed()
    }
  }

  /**
   * Approves a document, or sends it back with what to change (`note`, required then). The version
   * seen goes along: a newer one that arrived meanwhile is refused, never approved unseen.
   */
  async decideDocument(d: WaitingDocument, approve: boolean, note: string | null = null): Promise<void> {
    if (this.waitingDocuments.find(item => item.id === d.id)?.version !== d.version) throw new Refusal(t('Confira a versão mais recente.'))
    const p: Record<string, JSON> = { id: d.id, ok: approve, version: d.version }
    if (note != null && note.length > 0) p.note = note
    await this.request('docDecide', p)
    this.notice = approve ? t('Documento aprovado') : t('Ajustes solicitados')
    await this.reload()
  }

  setEnabled(r: Routine, on: boolean): Promise<void> {
    return this.act('saveRoutine', turned(r, on), on ? t('Não consegui ligar a rotina.') : t('Não consegui desligar a rotina.'), this.showing({ kind: 'routine', id: r.id, on }))
  }

  /** One request at a time for each routine: a second tap while the first is on its way asks nothing. */
  async run(r: Routine): Promise<void> {
    await this.asking.run(r.id, () => {
      this.changed()
      return this.act('runRoutine', { id: r.id }, t('Não consegui rodar a rotina.'))
    })
    this.changed()
  }
  private asking = new Turns() // the routines with a request to run on its way, in this session
  isAsking(r: Routine): boolean { return this.asking.has(r.id) }

  // people
  // What is asked about a question says false when this phone was signed out meanwhile (inSession).
  answer(q: Question, text: string): Promise<boolean> {
    return inSession(() => this.visit, () => this.request('answerQuestion', { id: q.id, text }))
  }
  /**
   * Closes the question without an answer: the agent isn't woken. False when this phone was signed out meanwhile: there
   * is nothing to say, not even what the server refused.
   */
  dismissQuestion(q: Question): Promise<boolean> {
    const { dismissing } = this // of this session: the end of one from before takes nothing out of the next one's
    const closing = dismissing.get(q.id) ?? this.closeQuestion(q.id).finally(() => dismissing.delete(q.id))
    dismissing.set(q.id, closing)
    return closing
  }
  /** On their way: a second tap waits for the first, and hears how it ended. */
  private dismissing = new Map<string, Promise<boolean>>()
  private async closeQuestion(id: string): Promise<boolean> {
    if (!await inSession(() => this.visit, () => this.request('cancelQuestion', { messageId: id }))) return false
    this.inboxBook.dismissed(id)
    this.showInbox()
    return true
  }
  /** Takes a limit that is near out of the inbox, for this person alone. False when this phone was signed out meanwhile. */
  async dismissLimit(near: NearLimit): Promise<boolean> {
    const { of, id, limit } = near
    try {
      if (!await inSession(() => this.visit, () => this.request('dismissAiLimit', { of, limit, ...(of === 'installation' ? {} : { id }) }))) return false
    } catch (e) {
      void this.readInbox() // it may have been done, or another limit is there by now
      throw e
    }
    this.inboxBook.dismissedLimit(near)
    this.showInbox()
    void this.readInbox()
    return true
  }
  /** The same of the room for files that is nearly full, until it is again. */
  async dismissRoom(near: NearRoom): Promise<boolean> {
    try {
      if (!await inSession(() => this.visit, () => this.request('dismissAttachmentRoom', { since: near.since }))) return false
    } catch (e) {
      void this.readInbox() // it may have been done, or there may be room by now
      throw e
    }
    this.inboxBook.dismissedRoom(near)
    this.showInbox()
    void this.readInbox()
    return true
  }
  // A question with decisions (ask_user's options), answered on its card: each answer is kept on
  // the asking message as it's given (null clears it), and sending turns them into my message.
  answerDecision(messageId: string, index: number, answer: Answer | null): Promise<boolean> {
    return this.decide(() => this.link.call('answerDecision', { messageId, index, answer: answer?.json ?? null }), t('Não consegui guardar a resposta.'))
  }
  submitDecisions(messageId: string): Promise<boolean> { return this.decide(() => this.link.call('submitDecisions', { messageId }), t('Não consegui enviar as respostas.')) }
  /** A failure is said as `act` says it, to who is still here. */
  private async decide(ask: () => Promise<unknown>, failed: string): Promise<boolean> {
    try {
      return await inSession(() => this.visit, ask)
    } catch (e) {
      this.problem = e instanceof Link.Failure.Refused ? `${failed} ${e.why}` : failed
      return true
    }
  }
  /** Without `about`, what they said they do stays as it is. */
  async setMyName(name: string, about?: string): Promise<void> {
    await this.saveProfile('setMyName', { name, ...(about !== undefined && { about }) })
    this.needsName = false
  }
  /** What someone said they do when they joined, saved behind the screens: a banner when it fails. */
  async tellAbout(name: string, about: string): Promise<void> {
    const picks = this.picks
    try {
      await this.saveProfile('setMyName', { name, about })
    } catch (e) {
      if (picks !== this.picks || this.closed || !(e instanceof Refusal)) return
      this.problem = e.offline ? e.why : `${t('Não consegui salvar o que você faz.')} ${e.why}`
    }
  }
  /** Null takes it off. */
  setMyPicture(picture: string | null): Promise<void> { return this.saveProfile('setMyPicture', { picture }) }
  private saveProfile(method: string, sent: ProfileChange): Promise<void> {
    return this.saving(() => this.request(method, { ...sent }), () => profileHas(this.me, sent), t('Não deu para saber se o perfil foi salvo. Confira antes de tentar de novo.'))
  }
  /** Without an answer it may have been saved: the whole state, read again, says so (`has`), and else nobody knows (`unsure`). */
  private async saving(write: () => Promise<unknown>, has: () => boolean, unsure: string): Promise<void> {
    const picks = this.picks
    try {
      await write()
    } catch (e) {
      if (!(e instanceof Refusal) || refused(e) || picks !== this.picks || this.closed) throw e
      const read = await this.reload()
      if (picks !== this.picks || this.closed) throw e
      if (read && has()) return
      throw new Refusal(unsure, true)
    }
  }
  /** Leaving this Tucano for good. */
  async leave(): Promise<void> { await this.request('leave') }
  async removePerson(id: string): Promise<void> { await this.request('removePerson', { id }) }
  watch(r: Routine, on: boolean): Promise<void> { return this.act('watchRoutine', { id: r.id, on }, t('Não consegui mudar o aviso.'), this.showing({ kind: 'watch', id: r.id, by: this.you, on })) }
  /** May change this routine: admins any; a member their own. */
  canEdit(r: Routine): boolean { return this.isAdmin || (!r.isTeams && (r.owner === null || r.owner === this.you)) }
  /** "Rodar agora" is there: not while no agent would do it. A tap that comes too late still goes up, and the server says why not. */
  runs(r: Routine): boolean { return this.canEdit(r) && this.agentsOff === null }
  private readonly memoryDesk = new OwnMemoryDesk(this)
  addMemory(text: string): Promise<void> { return this.memoryDesk.add(text) }
  forget(m: Memory): Promise<void> { return this.act('forgetMemory', { id: m.id }, t('Não consegui esquecer.'), this.showing({ kind: 'forget', id: m.id })) }

  async dm(agent: Agent): Promise<string | null> {
    const known = this.conversations.find((c) => !c.isChannel && c.name === agent.id)
    if (known) return known.id
    let id: string | null = null
    try { id = plain(await this.link.call('openDm', { agentId: agent.id })) ?? null } catch {}
    if (id !== null) return id
    this.problem = t('Não consegui abrir a conversa com %@.', agent.name)
    return null
  }

  private readonly keeping = new Turns()
  /** The wiki takes this message: elsewhere the server always says no. */
  keepsInWiki(m: Message): boolean { return this.serves('wikiKeepMessage') && wikiTakes(m, this.conversation(m.conversationId)) }
  /** Copies a message's text to the wiki, for everyone. False when it is on its way already. Throws what the server refused. */
  async keepInWiki(m: Message): Promise<boolean> {
    const visit = this.visit
    const kept = await this.keeping.run(m.id, async () => {
      // The answer counts the pages it changed: always none, for the text alone is kept.
      await this.wikiSourceDesk.message(m.id, m.text)
      if (visit === this.visit) this.notice = t('Mensagem guardada na wiki')
      return true
    })
    return kept === true
  }
  wiki(): Promise<WikiIndex> { return this.request('wiki', {}, WikiIndex) }
  wikiPage(title: string): Promise<WikiPage> { return this.request('wikiPage', { title }, WikiPage) }
  async wikiSearch(q: string): Promise<WikiHit[]> { return this.has('wiki') ? this.request('wikiSearch', { q }, WikiHit.list) : [] }

  /** The open search shows nothing of a conversation this person lost since. */
  found<T extends { readonly conversationId: string }>(hits: readonly T[]): T[] { return foundWithout(hits, (id) => this.history.gone(id)) }

  /** The message a search came for, in each tab: the same conversation open in another one stays where it is. */
  readonly focusMessages = new Map<number | undefined, string>()
  openResult(m: Message, tab?: number): void {
    this.toOpen = [...this.toOpen, { route: m.threadId ? Route.Thread(m.conversationId, m.threadId) : Route.Chat(m.conversationId), tab, message: m.id }]
  }
  async openHit(conversationId: string, id: string, tab?: number): Promise<void> {
    if (!this.messages.has(id)) await this.loadOlder(conversationId, id)
    const m = this.messages.get(id)
    if (m) this.openResult(m, tab)
    else this.problem = t('Mensagem indisponível. Atualize a conversa.')
  }
  /** Who waits for something before it opens says its `tab` (`useTab`): the person may be in another one by then. */
  go(route: Route, tab?: number): void { this.toOpen = [...this.toOpen, { route, tab }] }

  /** Before a notice opens its conversation, or its thread: it opens at its end, and one on screen already goes there. */
  openForNotice(conversationId: string, rootId: string | null): void {
    this.places.notice(conversationId, rootId)
    this.set('latest', { name: placeName(conversationId, rootId) })
  }

  /** The ones an older server lists apart from the messages. The screens read `allFiles`. */
  get artifacts(): Artifact[] { return this.s.artifacts }
  set artifacts(v: Artifact[]) {
    this.set('artifacts', v)
    this.listFiles()
  }
  private readonly shelf = new FileShelf()
  /** Every file of the conversations here, of people and of agents, each once. */
  get allFiles(): readonly Artifact[] { return this.shelf.files }
  /** With every change to the messages or to the list: of a file that went, nothing that was brought stays. */
  private listFiles(): void {
    if (!this.shelf.put(this.s.artifacts, this.index.files)) return
    const paths = this.allFiles.map((a) => a.path)
    this.files.only(paths)
    this.pictures.only(paths)
  }
  /** What an agent or a person sent with a message. */
  artifactsOf(messageId: string): Artifact[] {
    // PostgreSQL delivers the files on the message, including on a history page.
    const attached = this.messageById(messageId)?.attachments
    return attached?.length ? attached : this.s.artifacts.filter((a) => a.messageId === messageId)
  }

  private readonly files = new KeptFiles<Uint8Array>(FILES, (bytes) => bytes.length)
  /** The pictures already drawn: scrolling back doesn't decode them again. */
  readonly pictures = new KeptFiles<Picture>(PICTURES, weightOf)
  /** A file of the server's, signed in; pictures are kept while the app runs. */
  async fetch(path: string, signal?: AbortSignal): Promise<Uint8Array> {
    const kept = this.files.get(path)
    if (kept) return kept
    const d = await this.link.fetch(path, signal)
    if (d.length < 8_000_000) this.files.put(path, d)
    return d
  }
  /** What came of it is no picture: asked for again, it comes from the server. */
  spoiled(path: string): void {
    this.files.drop(path)
    this.pictures.drop(path)
  }
  /** The pictures on screen, asked for again when the network loses them. */
  readonly lostPictures = new LostPictures<Picture>()

  /** A file that is open, to be saved: from the server each time, never from `files` (Link.bring). */
  bring(file: OpenFile, signal?: AbortSignal): Promise<Uint8Array> { return this.link.bring(file, signal) }

  async upload(data: string | Uint8Array | Blob, name: string): Promise<string> {
    try {
      return await this.link.upload(data, name, true)
    } catch (e) {
      if (e instanceof Link.Failure.Refused) throw new Refusal(e.why)
      throw new Refusal(t('Não consegui enviar o arquivo.'))
    }
  }

  // MARK: what the "Página completa" did, now here: the same calls its page makes

  /**
   * A call whose refusal the form shows: it throws the server's own words. An answer too late, empty or that can't be read
   * says its own too, and is no refusal (`failed`): the server may have done what was asked.
   */
  async request(method: string, params?: Record<string, JSON>, type?: undefined, late?: string): Promise<JSON | null>
  /** `late`: what to say when the answer takes too long, for a call that may. */
  async request<T>(method: string, params: Record<string, JSON>, type: DecodableLike<T>, late?: string): Promise<T>
  async request<T>(method: string, params: Record<string, JSON> = {}, type?: DecodableLike<T>, late?: string): Promise<JSON | null | T> {
    let json: JSON | null
    try {
      json = await this.link.call(method, params)
    } catch (e) {
      if (e instanceof Link.Failure.Refused) throw new Refusal(e.why, false, e.code)
      if (late !== undefined && e instanceof Link.Failure.Timeout) throw new Refusal(late, false, 'failed')
      throw new Refusal(t('Sem conexão com o seu servidor.'), true)
    }
    if (type === undefined) return json
    if (json === null) throw new Refusal(t('Resposta vazia do servidor.'), false, 'failed')
    try {
      return decodeWith(json, type)
    } catch (e) {
      if (e instanceof DecodingError) throw new Refusal(t('Resposta inesperada do servidor.'), false, 'failed')
      throw e
    }
  }

  /** Fire and forget, with a banner when it fails. `asked`: what the state shows once it is done, for when no answer comes. */
  perform(method: string, params: Record<string, JSON> = {}, failed: string, asked?: AskedOfState): Promise<void> {
    return this.act(method, params, failed, asked && this.showing(asked))
  }

  // the wiki's pending changes
  wikiChanges(state = 'pending'): Promise<WikiChange[]> { return this.request('wikiChanges', { state }, WikiChange.list) }
  /** The ones nobody decided yet, those in conflict too. */
  async waitingWikiChanges(): Promise<WikiChange[]> { return WikiChange.waiting(...(await Promise.all([this.wikiChanges(), this.wikiChanges('conflict')]))) }
  /** null: it is gone. */
  async wikiChange(id: string): Promise<WikiChange | null> {
    const json = await this.request('wikiChange', { id })
    try {
      return json === null ? null : WikiChange.decode(json)
    } catch {
      throw new Refusal(t('Resposta inesperada do servidor.'), false, 'failed')
    }
  }
  applyWikiChange(id: string): Promise<WikiChange> { return this.request('wikiApplyChange', { id }, WikiChange) }
  /** What it is then, since the server says nothing when somebody had decided it first. null: it is gone. */
  async refuseWikiChange(id: string, current = (): boolean => true): Promise<WikiChange | null> {
    await this.request('wikiRefuseChange', { id })
    return current() ? this.wikiChange(id) : null
  }
  saveWikiPage(title: string, body: string, kind: string | null, expectedHash: string | null): Promise<WikiPage> {
    const p: Record<string, JSON> = { title, body }
    if (kind) p.kind = kind
    if (expectedHash) p.expectedHash = expectedHash
    return this.request('wikiSave', p, WikiPage)
  }
  undoWikiChange(id: string, current?: () => boolean): Promise<void> {
    return this.act('wikiUndoChange', { id }, t('Não consegui desfazer.'), undefined, current)
  }
  async redoWikiChange(id: string): Promise<void> { await this.request('wikiRedoChange', { id }) }

  // the wiki's pages, what it is made from and its review
  readonly wikiDesk = new WikiDesk(this)
  saveWikiSchema(text: string): Promise<'done' | 'unsure'> { return this.wikiDesk.saveModel(text) }
  readonly modelSaves = new ModelSaves()
  /** Says, wherever the person is, that the model they left being saved isn't, and keeps its text for them. */
  keepWikiModel(save: number, unsaved: UnsavedModel): void {
    if (!this.modelSaves.keep(save, unsaved)) return
    this.problem = unsaved.told
    this.changed()
  }
  /** What the model's screen opens with. It says itself what the banner was saying of it. */
  openWikiModel(there: string): OpenedModel {
    if (this.problem !== null && this.problem === this.modelSaves.unsaved?.told) this.problem = null
    return this.modelSaves.open(there)
  }
  private readonly wikiSourceDesk = new WikiSourceDesk(this, (text) => digestStringAsync(CryptoDigestAlgorithm.SHA256, text))
  addWikiNote(text: string, title: string): Promise<void> { return this.wikiSourceDesk.note(text, title) }
  addWikiLink(url: string): Promise<void> { return this.wikiSourceDesk.link(url) }
  addWikiFile(name: string, data: string): Promise<void> { return this.wikiSourceDesk.file(name, data) }
  ingestAgain(source: string): Promise<void> { return this.act('wikiIngestAgain', { id: source }, t('Não consegui.')) }
  runWikiReview(): Promise<void> { return this.act('wikiRunReview', {}, t('Não consegui começar a revisão.')) }
  dismissFinding(id: string): Promise<void> { return this.act('wikiDismissFinding', { id }, t('Não consegui.')) }

  // agents
  /** Why no agent answers now, if none does: said to everyone, where the page says it. */
  get agentsOff(): AgentsOff | null { return this.s.agentAccess.off(this.paused) }
  /** May create agents and change them: the server says who, whatever their role. */
  get managesAgents(): boolean { return this.s.agentAccess.manage && this.serves('createAgent', 'updateAgent') }
  /** May take agents out in a file, and bring them in from one: who manages them, as the page has it. */
  get exportsAgents(): boolean { return this.s.agentAccess.manage && this.serves('exportAgents') }
  get importsAgents(): boolean { return this.s.agentAccess.manage && this.serves('previewAgentFile', 'importAgentFile') }
  /** An AI service can write what a new agent does, from a few words. */
  get draftsAgents(): boolean { return this.managesAgents && this.s.agentAccess.answers === true && this.serves('draftAgent') }
  /** What may be done to this agent: its form, bringing it back, or nothing. */
  offers(a: Agent): 'edit' | 'restore' | null { return this.managesAgents ? this.s.agentAccess.offers(a) : null }
  /** A new agent may start in test, seen only by who manages agents. `first`: the first of all, which never does. */
  testsAgents(first = false): boolean { return this.managesAgents && this.serves('releaseAgent') && this.s.agentAccess.testsFirst(this.me, this.people, first) }
  private readonly agentReleases = new AgentReleases(this, () => this.changed())
  /** May give this agent in test to the team. */
  releases(a: Agent): boolean { return this.serves('releaseAgent') && this.s.agentAccess.releases(a) }
  releasing(id: string): boolean { return this.agentReleases.going(id) }
  /** True once the team has it; false when there is nothing to say. */
  releaseAgent(id: string): Promise<boolean> { return this.agentReleases.release(id) }
  editsChannel(c: Conversation): boolean { return editsChannel(c, this.you, this.people) }
  /**
   * Makes the agent and puts it in its channels: its id, or null when this person doesn't see it.
   * Made, it stays, even when a channel doesn't take it.
   */
  async createAgent(form: AgentFields, handleTyped: boolean, first = false, known: readonly Known[] = []): Promise<string | null> {
    const { visit } = this
    const f = { ...form, testing: form.testing && this.testsAgents(first) }
    const id = await this.makeAgent(f, handleTyped, first, known)
    if (id === null || visit !== this.visit) return null
    if (first) this.set('firstSetup', { agentId: id, later: false })
    const read = this.agent(id) !== null || (await this.reload())
    if (visit !== this.visit) return null
    if (this.agent(id) === null) {
      const why = unseen(f, read)
      // The server would leave it out of the channels too, and say nothing.
      this.problem = why === 'no-access'
        ? t('%@ foi criado, mas você ainda não vê esse agente. Peça acesso ao dono ou a um administrador.', f.name.trim())
        : t('%@ foi criado, mas o app perdeu contato com o servidor e ainda não mostra esse agente. Confira a lista quando a conexão voltar.', f.name.trim())
          + (why === 'not-read-nor-placed' ? ` ${t('Ele ainda não entrou nos canais que você escolheu.')}` : '')
      return null
    }
    if (inTest(this.agent(id)!)) return id
    if (f.testing) this.problem = t('%@ já está disponível para a equipe.', f.name.trim())
    const left: string[] = []
    let kept: string | null = null
    for (const c of channelChanges(id, f, this.conversations)) {
      try { await this.changeAgents(c.id, c.choice) } catch (e) {
        if (c.choice.add.length > 0) left.push(`#${this.conversation(c.id)?.name ?? ''}`)
        // Made by a call whose answer never came, someone may have put it there since: it stays, and the server says why.
        else if (e instanceof Refusal) kept = e.why
      }
      if (visit !== this.visit) return null
    }
    const said = [left.length > 0 ? t('%@ foi criado, mas não entrou em %@.', f.name.trim(), left.join(', ')) : null, kept].filter((x) => x !== null)
    if (said.length > 0) this.problem = said.join(' ')
    return id
  }
  private readonly agentDesk = new AgentDesk(async (params) => (await this.request('createAgent', params, Agent)).id)
  /** With what was sent for it, as the desk above knows it. */
  private lostCreation: (LostCreation & { readonly sent: Record<string, JSON> }) | null = null
  /** The agent with this name that a creation made though its answer never came. */
  madeBefore(name: string): Agent | null { return madeAfterAll(this.lostCreation, name, this.agents) }
  /** Tells the refusal of a name apart from the others. */
  private async naming<T>(call: Promise<T>): Promise<T> {
    try { return await call } catch (e) { throw e instanceof Refusal && nameTaken(e) ? new NameTaken(e.why) : e }
  }
  /**
   * Makes the agent; asked again after an answer that never came, goes on with the one it made: found among the agents
   * here, or by the server, for who doesn't see it. Null when this phone was signed out meanwhile: nothing more is sent,
   * since it would go as whoever comes next.
   */
  private async makeAgent(f: AgentFields, handleTyped: boolean, first: boolean, known: readonly Known[]): Promise<string | null> {
    const { visit } = this
    const lost = this.lostCreation
    const read = lost === null || this.madeBefore(f.name) !== null || (await this.reload())
    if (visit !== this.visit) return null
    const made = this.madeBefore(f.name)
    if (lost !== null && made !== null) {
      const since = knownSince(lost, known)
      const was = { ...lost.asked, name: made.name, handle: handleTyped ? made.handle : f.handle }
      await this.sendAgent(made, was, f, since, (sent) => {
        if (visit === this.visit) this.lostCreation = { ...lost, since: [...since, sent] }
      })
      if (visit !== this.visit) return null
      if (lost.asked.testing && !f.testing) {
        await this.request('releaseAgent', { id: made.id })
        await this.reload()
        if (visit !== this.visit) return null
      }
      this.lostCreation = null
      this.agentDesk.found(lost.sent)
      return made.id
    }
    const before = new Set(this.agents.map((a) => a.id))
    const sent = creation(f, handleTyped)
    // Made for sure, or gone: nothing with this name is in doubt any more.
    const settled = () => { if (visit === this.visit) this.lostCreation = withoutLost(this.lostCreation, f.name) }
    try {
      const id = await this.naming(this.agentDesk.make(sent, first))
      settled()
      return id
    } catch (e) {
      if (refusedAs(e, 'not-found')) settled()
      if (e instanceof NameTaken && mayBeMade(lost, f.name, this.me, read)) {
        throw new NameTaken(t('Esse nome já está em uso, talvez pelo agente que você acabou de criar e ainda não vê. Confirme com o dono ou um administrador antes de criar outro.'))
      }
      if (e instanceof Refusal && !refused(e) && visit === this.visit) this.lostCreation = { asked: f, sent, before }
      throw e
    }
  }
  /** Only over what this person knows of it (`saveOver`). */
  private sendAgent(a: Agent, was: AgentFields, now: AgentFields, known: readonly Known[], mayBeSaved: AgentLine['mayBeSaved']): Promise<void> {
    const { visit } = this
    return this.naming(saveOver({
      current: () => this.agent(a.id) ?? a,
      send: (p) => this.request('updateAgent', p),
      reread: async () => (await this.reload()) && visit === this.visit,
      mayBeSaved,
    }, was, now, known))
  }
  /**
   * Sends what changed of an agent since its form opened (`was`), then the channels it goes into or leaves. `mayBeSaved`:
   * the server took the change, or nobody knows. Not called for one it refused. Throws an `Overwrite` when someone else
   * changed the same, but for what is `known`.
   */
  async updateAgent(a: Agent, was: AgentFields, now: AgentFields, mayBeSaved: AgentLine['mayBeSaved'] = () => {}, known: readonly Known[] = []): Promise<void> {
    await this.sendAgent(a, was, now, known, mayBeSaved)
    for (const c of channelChanges(a.id, now, this.conversations)) await this.changeAgents(c.id, c.choice)
  }
  /** What an agent for this job would be told. Nothing is saved. */
  draftAgent(job: string, ai: AiChoice | null): Promise<JobDraft> {
    return this.request('draftAgent', { job: job.trim(), ...(ai !== null && { ai: { ...ai } }) }, JobDraft, t('O rascunho está demorando demais. Tente de novo daqui a pouco.'))
  }
  /** What is connected here for an agent to answer through. */
  aiOptions(): Promise<AiOptions> { return this.request('aiOptions', {}, AiOptions) }
  /** A card on its team's board, which only the page has: the server's own screen, here in the app (src/renderer/src/address.ts). */
  openBoard(teamId: string, cardId: string): void {
    this.page = new URL(`/#/board/team/${encodeURIComponent(teamId)}/card/${encodeURIComponent(cardId)}`, this.server.origin).toString()
  }
  /** Opens where an agent is at work. */
  openWork(w: AtWork): void {
    if (w.threadId !== null) this.openAt(w.conversationId, w.threadId)
    else this.go(Route.Chat(w.conversationId))
  }
  private openAt(conversationId: string, root: string): void {
    const c = this.conversation(conversationId)
    if (!c) return
    this.go(c.isChannel ? Route.Thread(conversationId, root) : Route.Chat(conversationId))
  }
  async archiveAgent(id: string, archived: boolean): Promise<void> { await this.request('archiveAgent', { id, archived }) }

  // channels
  async createChannel(name: string): Promise<string | null> { return plain(await this.request('createChannel', { name })) ?? null }
  async renameChannel(id: string, name: string): Promise<void> { await this.request('renameChannel', { id, name }) }
  async setTopic(id: string, topic: string): Promise<void> { await this.request('setTopic', { id, topic }) }
  /** All the agents of a channel just made. */
  async setMembers(id: string, agents: string[]): Promise<void> { await this.request('setChannelMembers', { id, agentIds: agents }) }
  /** Puts agents in a channel and takes others out, and leaves whoever else is in it. */
  changeAgents(id: string, choice: Choice): Promise<void> {
    const { visit } = this
    return changeAgents(this, id, choice, () => (visit === this.visit ? (this.conversation(id)?.members ?? null) : null))
  }
  async deleteConversation(id: string): Promise<void> { await this.request('deleteConversation', { id }) }

  // summaries
  /** A thread's summary isn't this person's to read: what it covers is from before people came in. */
  hidesSummary(rootId: string): boolean {
    const root = this.messageById(rootId)
    return root !== null && this.history.hidesSummary(root)
  }
  /** What the agents remember of a conversation's older part, or of a thread's, as it is now. */
  async openSummary(conversationId: string, root: Message | null): Promise<OpenSummary> {
    if (root !== null) {
      const now = this.messageById(root.id) ?? root
      return OpenSummary.thread(now.id, now.threadSummary ?? '', now.threadSummaryAt)
    }
    const c = this.conversation(conversationId)
    if (c?.isChannel && this.onPostgres && this.serves('channelSummary')) return OpenSummary.channel(conversationId, await this.request('channelSummary', { conversationId }, ChannelSummary))
    return OpenSummary.direct(conversationId, c?.summary ?? '')
  }
  async saveSummary(s: OpenSummary, text: string): Promise<void> {
    if (s.isThread) await this.request('editThreadSummary', s.changed(text))
    else await this.request('editSummary', s.changed(text))
  }
  async redoSummary(s: OpenSummary): Promise<void> {
    if (s.isThread) await this.request('summarizeThreadNow', s.redone)
    else await this.request('summarizeNow', s.redone)
  }

  private checkRoutineDrafts(): void {
    if (this.phase === 'live') void this.formDrafts.updated('routine', id => this.routines.some(r => r.id === id && this.canEdit(r)))
  }

  private checkSkillDrafts(): void {
    if (this.phase === 'live' && this.skillBook.standing === 'here') void this.formDrafts.updated('skill', id => this.library.find(id) !== null)
  }

  // routines
  /** A fresh list for recovery, including on servers that only supply it in a snapshot. */
  async routinesNow(): Promise<readonly Routine[]> {
    if (this.onPostgres) {
      const before = this.routines
      const visit = this.visit
      const list = await this.request('listRoutines', {}, Routine.list)
      if (this.closed || visit !== this.visit || this.phase !== 'live') throw new Refusal(t('Sem conexão com o seu servidor.'), true)
      if (before === this.routines) this.routines = list
      return this.routines
    }
    if (!await this.reload()) throw new Refusal(t('Sem conexão com o seu servidor.'), true)
    return this.routines
  }
  async removeRoutine(id: string): Promise<void> { await this.request('removeRoutine', { id }) }

  // the connected services
  /** Sees and changes them: an admin, once the app knows who this is. */
  get managesConnections(): boolean { return this.you !== null && this.isAdmin && this.serves('connections') }

  private readonly connectionWork = new ConnectionWork()
  /** Nothing read before this counts any more: an answer to it is let go. */
  private forgetConnections(left = false): void {
    this.connectionWork.forget({ left })
    this.set('connections', null)
    this.set('connectionsUnread', false)
    this.set('refusedSignIn', null)
    this.changed()
  }

  /** The services as they are now. The news of them says nothing else. */
  async readConnections(): Promise<void> {
    if (this.phase !== 'live' || !this.managesConnections || !this.connectionWork.read()) return
    const { session } = this.connectionWork
    await this.askConnections()
    if (this.connectionWork.ended(session) === true && !this.closed) void this.readConnections()
  }

  /** What the server has now, shown unless something asked for after it already is. Null: there was no answer. */
  private async askConnections(): Promise<Connections | 'refused' | null> {
    const { session } = this.connectionWork
    const turn = this.connectionWork.turn()
    let read: Connections | 'refused' | null = null
    try {
      read = await this.link.call('connections', Connections)
    } catch (e) {
      // Without an answer, what's here stays, and the screen says that it may be old. A no is about who asks: nothing stays.
      if (refused(e)) read = 'refused'
    }
    if (this.closed || session !== this.connectionWork.session || !this.connectionWork.stands(turn)) return read
    this.set('connectionsUnread', !(read instanceof Connections))
    if (read !== null) this.set('connections', read === 'refused' ? null : read)
    return read
  }

  /** Being changed now: the service itself, or what one agent may do with it. */
  changingConnection(id: string, agentId?: string): boolean { return this.connectionWork.isChanging(agentId === undefined ? id : `${id} ${agentId}`) }

  /**
   * Once at a time for each thing changed, from the first tap and not from the next drawing. Null: it is on its way
   * already, or whoever asked has since lost the right or left. When the answer is lost, what the server has now says
   * whether it went through (`went`), and `doubt` is said when that can't be told either.
   */
  private async changeConnection<T>(key: string, asked: AskedOfConnections, went: T, doubt: string, change: () => Promise<T>, receipt?: string): Promise<T | null> {
    const work = this.connectionWork
    if (!work.change(key)) return null
    this.changed()
    const { session } = work
    try {
      const done = await change()
      return session === work.session ? done : null
    } catch (e) {
      if (session !== work.session) return null
      if (!(e instanceof Refusal) || refused(e)) throw e
      if (receipt !== undefined) {
        const done = await this.request('connectionEditDone', { clientId: receipt }, (json: JSON) => json === true).catch(() => false)
        if (session !== work.session) return null
        if (done) return went
      }
      const has = await this.askConnections()
      if (session !== work.session || has === 'refused') return null
      const how = howItWent(asked, has)
      if (how === 'done') return went
      throw how === 'undone' ? new Refusal(e.why) : new Refusal(doubt, true)
    } finally {
      // One of an older session holds nothing back any more, and the same thing may be under way in this one.
      if (work.changed(key, session)) this.changed()
    }
  }

  /** The same, with a banner when it fails or nobody can tell: whether it went through. */
  private async tryChange(key: string, asked: AskedOfConnections, failed: string, change: () => Promise<unknown>): Promise<boolean> {
    const doubt = t('Não deu para saber se deu certo. Veja como está o conector antes de tentar de novo.')
    try {
      return (await this.changeConnection(key, asked, true, doubt, async () => { await change(); return true })) === true
    } catch (e) {
      const why = e instanceof Refusal ? e : null
      if (this.phase !== 'signedOut') this.problem = why?.offline ? why.why : why ? `${failed} ${why.why}` : failed
      return false
    }
  }

  /** Connects a service, or signs in again to one; what was typed goes up and is kept nowhere. Null: one is on its way already. */
  connect(target: ServiceTarget, typed: Typed): Promise<ConnectOutcome | null> {
    const doubt = t('Não sei se o serviço foi conectado. Confira a lista antes de tentar de novo.')
    const p = connectParams(target, typed)
    const asked = askedToConnect(target, typed, this.connections)
    const went: ConnectOutcome = { kind: 'connected' }
    if (target.kind === 'edit') {
      const clientId = randomUUID()
      const unconfirmed = t('Não deu para confirmar a mudança. Confira o conector antes de tentar de novo.')
      return this.changeConnection(target.connection.id, asked, went, unconfirmed, () => this.request('editConnection', { ...p, clientId }, connectOutcome), clientId)
    }
    if (target.kind !== 'again') return this.changeConnection('', asked, went, doubt, () => this.request('connectService', p, connectOutcome))
    return this.changeConnection(target.connection.id, asked, went, doubt, () => this.request('reconnectService', p, connectOutcome))
  }
  connectionTools(id: string): Promise<ConnectionTool[]> { return this.request('connectionTools', { id }, ConnectionTool.list) }
  async checkConnection(c: Connection): Promise<boolean> {
    const since = this.connections?.find(c.id)?.checkedAt ?? c.checkedAt
    const done = await this.tryChange(c.id, { kind: 'check', id: c.id, since }, t('Não consegui conferir.'), () => this.request('checkConnection', { id: c.id }))
    if (done) this.notice = t('%@ respondeu e as ferramentas estão atualizadas.', c.name)
    return done
  }
  renameConnection(c: Connection, name: string): Promise<boolean> {
    return this.tryChange(c.id, { kind: 'rename', id: c.id, name }, t('Não consegui mudar o nome.'), () => this.request('renameConnection', { id: c.id, name: name.trim() }))
  }
  removeConnection(c: Connection): Promise<boolean> {
    return this.tryChange(c.id, { kind: 'remove', id: c.id }, t('Não consegui remover.'), () => this.request('removeConnection', { id: c.id }))
  }
  setConnectionAccess(c: Connection, agentId: string, level: ConnectionLevel): Promise<boolean> {
    return this.tryChange(`${c.id} ${agentId}`, { kind: 'access', id: c.id, agentId, level }, t('Não consegui mudar o acesso.'), () => this.request('setConnectionAccess', { id: c.id, agentId, level }))
  }
  /**
   * Ends a sign-in whose page sent the person back to the app (SignInReturn). Gives what the server said, even to who
   * has left; and to the same link come twice at once, a doubt with nothing said: the first says how it ended.
   */
  async finishSignIn(back: SignInReturn): Promise<SignInEnd> {
    const work = this.connectionWork
    if (!work.finish(back.state)) return { kind: 'inDoubt' }
    const hearer = work.hearer
    const session = this.managesConnections ? work.session : null
    const end = await this.link.finishSignIn(back, L10n.isEnglish ? 'en' : 'pt-BR').finally(() => work.finished(back.state))
    if (this.closed || this.phase === 'signedOut' || hearer !== work.hearer || (session !== null && session !== work.session)) return end
    if (end.kind === 'signedOut') {
      this.phase = 'signedOut'
      return end
    }
    if (end.kind === 'connected') this.notice = t('%@ foi conectado.', end.name)
    else if (end.kind === 'refused') {
      const no = refusedSignIn(this.refusedSignIn, back.state, end.why)
      this.problem = no.why
      this.set('refusedSignIn', no)
    } else this.problem = t('Não sei se o serviço foi conectado. Confira a lista antes de tentar de novo.')
    void this.readConnections()
    return end
  }

  // the AI accounts
  /** What this person reaches of them, once the app knows who this is: all, for who runs the installation, or only their own. */
  get aiReach(): AiReach | null {
    if (this.you === null) return null
    if (this.isAdmin) return this.serves('aiSettings') ? 'installation' : null
    return this.serves('myAiAccounts') ? 'own' : null
  }

  /** The same, for them: it starts over when what this person reaches changes. */
  private readonly aiWork = new ConnectionWork()
  private aiFor: AiReach | null = null
  private forgetAi(): void {
    this.aiWork.forget()
    this.aiFor = null
    this.set('ai', null)
    this.set('aiUnread', false)
    this.changed()
  }
  /** What was read belongs to who could read it: a role that changed starts over. */
  private followAi(again: boolean): void {
    const reach = this.aiReach
    const changed = reach !== this.aiFor
    if (changed) this.forgetAi()
    this.aiFor = reach
    if (again || changed) void this.readAi()
  }

  /** The accounts as they are now. The news of them says nothing else. */
  async readAi(): Promise<void> {
    if (this.phase !== 'live' || this.aiReach === null || this.aiReach !== this.aiFor || !this.aiWork.read()) return
    const { session } = this.aiWork
    await this.askAi()
    if (this.aiWork.ended(session) === true && !this.closed) void this.readAi()
  }

  /** What the server has now, shown unless something asked for after it already is. Null: there was no answer. */
  private async askAi(): Promise<AiHere | 'refused' | null> {
    const { session } = this.aiWork
    const turn = this.aiWork.turn()
    let read: AiHere | 'refused' | null = null
    try {
      read = this.aiFor === 'installation' ? await this.link.call('aiSettings', AiHere.installation) : await this.link.call('myAiAccounts', AiHere.own)
    } catch (e) {
      // Refused, it isn't this person's to see. With no answer, what's here stays, and the screen says that it may be old.
      if (refused(e)) read = 'refused'
    }
    if (this.closed || session !== this.aiWork.session || !this.aiWork.stands(turn)) return read
    this.set('aiUnread', !(read instanceof AiHere))
    if (read !== null) this.set('ai', read === 'refused' ? null : read)
    return read
  }

  /** Being changed now: an account, a provider's key, or the default model (`default`). */
  changingAi(id: string): boolean { return this.aiWork.isChanging(id) }
  /**
   * Null: one is on its way already, or how it ended is no longer this person's to know: they signed out, or lost the
   * right. When the answer is lost, what the server has now says whether it went through; when that can't be told
   * either, it says so. `late`: what is said instead of one that took too long.
   */
  private async changeAi(id: string, asked: AskedOfAi, change: () => Promise<unknown>, late?: string): Promise<true | null> {
    const work = this.aiWork
    if (!work.change(id)) return null
    this.changed()
    const { session } = work
    try {
      await change()
      return session === work.session ? true : null
    } catch (e) {
      if (session !== work.session) return null
      if (!(e instanceof Refusal) || refused(e)) throw e
      const has = await this.askAi()
      if (session !== work.session || has === 'refused') return null
      if (has !== null && wentThrough(asked, has)) return true
      throw new Refusal(e.why === late ? late : t('Não deu para saber se deu certo. Confira a lista antes de tentar de novo.'), true)
    } finally {
      // One of an older reach holds nothing back any more, and the same thing may be under way in this one.
      if (work.changed(id, session)) this.changed()
    }
  }
  /** The same, with a banner when it fails or nobody can tell: whether it went through. */
  private async tryAi(id: string, asked: AskedOfAi, failed: string, change: () => Promise<unknown>): Promise<boolean> {
    try {
      return (await this.changeAi(id, asked, change)) === true
    } catch (e) {
      const why = e instanceof Refusal ? e : null
      this.problem = why?.offline ? why.why : why ? `${failed} ${why.why}` : failed
      return false
    }
  }

  renameAiAccount(a: Subscription, name: string): Promise<boolean> {
    return this.tryAi(a.id, { kind: 'rename', id: a.id, name }, t('Não consegui mudar o nome.'), () => this.request('renameAiAccount', { id: a.id, name: name.trim() }))
  }
  removeAiAccount(a: Subscription): Promise<boolean> {
    return this.tryAi(a.id, { kind: 'remove', id: a.id }, t('Não consegui remover.'), () => this.request('removeAiAccount', { id: a.id }))
  }
  setAiAudience(a: Subscription, audience: Audience): Promise<boolean> {
    return this.tryAi(a.id, { kind: 'audience', id: a.id, audience }, t('Não consegui mudar para quem ela responde.'), () => this.request('setAiAccountAudience', { id: a.id, audience }))
  }
  /** The provider checks it, and it goes up and is kept nowhere. Throws why it wasn't taken; false: one is on its way already, or the person left. */
  async connectAiKey(provider: string, key: string): Promise<boolean> {
    const late = t('O provedor está demorando demais. Confira a lista antes de tentar de novo.')
    const typed = key.trim()
    const since = this.ai?.keys.find((k) => k.provider === provider)?.checkedAt ?? null
    const asked: AskedOfAi = { kind: 'connectKey', provider, had: this.ai === null ? null : hasTypedKey(this.ai, provider), last4: typed.slice(-4), since }
    return (await this.changeAi(provider, asked, () => this.request('connectAiProvider', { provider, key: typed }, undefined, late), late)) === true
  }
  async checkAiKey(provider: string, name: string): Promise<boolean> {
    const since = this.ai?.keys.find((k) => k.provider === provider)?.checkedAt ?? 0
    const done = await this.tryAi(provider, { kind: 'checkKey', provider, since }, t('Não consegui conferir.'), () => this.request('checkAiProvider', { provider }))
    if (done) this.notice = t('%@ aceitou a chave.', name)
    return done
  }
  removeAiKey(provider: string): Promise<boolean> {
    return this.tryAi(provider, { kind: 'removeKey', provider }, t('Não consegui remover.'), () => this.request('removeAiProvider', { provider }))
  }
  setAiDefault(choice: AiChoice | null): Promise<boolean> {
    return this.tryAi('default', { kind: 'default', choice }, t('Não consegui mudar o modelo padrão.'), () => this.request('setAiDefault', { choice: choice === null ? null : { ...choice } }))
  }

  // skills
  private readonly skillBook = new SkillBook((method, params) => this.request(method, params), () => { this.changed(); this.checkSkillDrafts() })
  /** The skills as this person may see and change them. */
  get library(): SkillLibrary { return new SkillLibrary(this.skillBook.skills, this.isAdmin, this.skillBook.standing) }
  async readSkills(): Promise<void> { await this.skillBook.read() }
  /** A form for a skill, or for a new one. */
  skillDesk(existing: Skill | null, changed?: () => void): SkillDesk { return new SkillDesk(this.skillBook, existing, changed, this.formDrafts) }
  skillVersions(id: string): Promise<SkillVersion[]> { return this.skillBook.versions(id, this.isAdmin) }
  archiveSkill(s: Skill, archived: boolean): Promise<boolean> { return this.said(this.skillBook.archive(s, archived), t('Não consegui arquivar.')) }
  removeSkill(s: Skill): Promise<boolean> { return this.said(this.skillBook.remove(s), t('Não consegui apagar.')) }
  restoreSkill(s: Skill, v: SkillVersion): Promise<boolean> { return this.said(this.skillBook.restore(s, v), t('Não consegui voltar.')) }
  /** Whether it went through; what the server refused, or nobody can tell, goes to the banner. */
  private async said(change: Promise<SkillChange | ComputerChange>, failed: string): Promise<boolean> {
    const end = await change
    if (end.kind === 'failed') this.problem = this.whyNot(end.error, failed)
    return end.kind === 'done'
  }
  private whyNot(error: unknown, failed?: string): string {
    return refused(error) && error instanceof Refusal ? [failed, error.why].filter(Boolean).join(' ') : t('Não deu para saber se deu certo. Confira antes de tentar de novo.')
  }

  // the agents' computers
  readonly computers = new ComputerBook(this, () => this.changed())
  /** Shows the computers, and changes which agents may use one. */
  get managesComputers(): boolean { return this.isAdmin && this.serves('agentComputers', 'setComputerAccess') }
  allowComputer(agentId: string, allowed: boolean): Promise<boolean> { return this.said(this.computers.allow(agentId, allowed), t('Não consegui mudar o acesso.')) }

  // the month's limits on AI use
  readonly aiLimits = new AiLimitBook(this, () => this.changed())
  /** null takes it away. What to say when it didn't go through; null when it did, or there is no one to tell. */
  async setAiLimit(whose: LimitWhose, tokens: number | null): Promise<string | null> {
    const end = await this.aiLimits.set(whose, tokens)
    return end.kind === 'failed' ? this.whyNot(end.error, t('Não consegui mudar o limite.')) : null
  }

  // the room the files of the chats take
  readonly fileRoom = new FileRoomBook(this, () => this.changed())
  /** Takes away what was confirmed, and says how it ended: in the server's words when it said no. */
  async freeRoom(asked: RoomAsked): Promise<void> {
    const end = await this.fileRoom.free(asked)
    if (end.kind === 'done') this.tell(end.files === 0 ? t('Não havia mais nada para liberar.') : t('Espaço liberado: %@', roomSize(end.bytes)), true)
    else if (end.kind === 'kept') this.problem = t('Os arquivos não foram apagados. Tente de novo.')
    else if (end.kind === 'failed') this.problem = this.whyNot(end.error)
  }

  // settings
  /** The account's theme, as this phone draws it. `black`: how dark it was so far. */
  look(black: boolean): Look { return lookOf(this.theme, this.picks.own('theme') ?? black) }
  /** Light, dark, or as the phone, on every device. How dark is this phone's, kept with the theme it came with. */
  async setLook(look: Look, keepBlack: (black: boolean) => void): Promise<void> {
    const { black, theme } = partsOf(look)
    if (theme !== this.theme || this.picks.going('theme')) return this.choose('theme', theme, (value) => this.link.call('setMyTheme', { theme: value }), { own: black, keep: keepBlack })
    if (black !== undefined) keepBlack(black)
    this.changed()
  }
  setLanguage(language: string): Promise<void> { return this.choose('language', language, (value) => this.link.call('setMyLanguage', { language: value })) }
  setPaused(paused: boolean): Promise<void> { return this.choose('paused', paused, (value) => this.link.call('pauseAgents', { paused: value })) }

  /**
   * A preference picked here: it shows at once, the last pick stays, and one refused gives way to what was there.
   * One without an answer stays in view until the server says what it has.
   */
  private async choose(key: string, value: JSON, write: (value: JSON) => Promise<unknown>, here?: { own: boolean | undefined; keep: (own: boolean) => void }): Promise<void> {
    const picks = this.picks
    const now = picks.pick(key, value, here?.own)
    this.changed()
    let next: JSON | undefined = now ? value : undefined
    while (next !== undefined) {
      let no: string | null = null
      try {
        await write(next)
      } catch (e) {
        no = e instanceof Link.Failure.Refused && refused(e) ? e.why : ''
      }
      // A state asked for before this answer may be from before the change.
      await this.reloading
      if (picks === this.picks && !this.closed && no === null && picks.landed(key)) await this.reload()
      if (picks !== this.picks || this.closed) return
      const end = picks.ended(key, no === null, no !== '')
      if (end.own !== undefined) here?.keep(end.own)
      if (end.keep !== undefined) this.settle(key, end.keep)
      if (end.failed) this.problem = `${t('Não consegui salvar a configuração.')} ${no ?? ''}`.trim()
      this.changed()
      next = end.next
      if (end.lost !== true) continue
      await this.reload()
      if (picks !== this.picks || this.closed) return
      if (picks.unsure(key, this.settings.raw[key])) this.problem = this.unsureOfSetting
    }
  }

  private get unsureOfSetting(): string { return t('Não deu para saber se a configuração foi salva. Confira antes de tentar de novo.') }

  /** The server's word on one of the settings. */
  private settle(key: string, value: JSON): void {
    this.settings = this.settings.having(key, value)
    if (key === 'paused') this.replyBook.paused(value === true)
    this.changed()
  }

  /** The app opens without what is missing. */
  putOffFirstSetup(): Promise<void> { return this.tellOpening('putOffFirstSetup', () => this.request('putOffFirstSetup', { later: true })) }
  /** The team that came with the installation waits no more: here is what came in, when this phone brought it, and then all there is now. */
  async readyTeamChosen(made: string | null): Promise<void> {
    if (this.closed || this.phase === 'signedOut') return
    this.set('readyTeam', false)
    if (made !== null && this.firstSetup?.agentId === null) this.set('firstSetup', { agentId: made, later: false })
    await this.reload()
  }
  /** The team was met: nothing receives this person again. */
  endArrival(): Promise<void> { return this.tellOpening('endArrival', () => this.request('endArrival', {})) }
  /** A failure is only said: nothing waits on it. */
  private async tellOpening(told: 'endArrival' | 'putOffFirstSetup', write: () => Promise<unknown>): Promise<void> {
    const picks = this.picks
    const hadAgent = this.firstSetup !== null && this.firstSetup.agentId !== null
    try {
      await this.saving(write, () => openingKept(told, { arrival: this.arrival, setup: this.firstSetup }, hadAgent), this.unsureOfSetting)
    } catch (e) {
      if (picks !== this.picks || this.closed || !(e instanceof Refusal)) return
      this.problem = e.offline ? e.why : `${t('Não consegui salvar a configuração.')} ${e.why}`
    }
  }

  /** A step of the first opening was left: what the server has to know of it. */
  async leftStep(step: OpeningStep, later = false): Promise<void> {
    const tells = openingLeaves(step, { lacksAgent: this.lacksFirstAgent, later })
    if (tells !== null) await this[tells]()
  }

  /** With no answer, `went` finds out whether it was done; when that can't be told, it says so, and nothing goes up again. */
  private async act(method: string, params: Record<string, JSON>, failed: string, went?: () => Promise<boolean>, current = (): boolean => true): Promise<void> {
    const { visit } = this
    try {
      await this.link.call(method, params)
    } catch (e) {
      const no = e instanceof Link.Failure.Refused && refused(e)
      if (visit !== this.visit || !current()) return
      if (!no && (await went?.()) === true) return
      // Whoever signs in next asked for nothing.
      if (visit !== this.visit || !current()) return
      this.problem = no ? `${failed} ${e.why}` : t('Não deu para saber se deu certo. Confira antes de tentar de novo.')
    }
  }
  private showing(asked: AskedOfState): () => Promise<boolean> { return async () => (await this.reload()) && stateShows(asked, this) }

  /** Launch from a click: the screens' Task { … }. Errors that escape end up in the problem banner's silence (logged). */
  launch(block: () => Promise<unknown>): void {
    void block().catch((e) => {
      if (!this.closed) console.warn('store.launch', e)
    })
  }

  chatPins: ReadonlySet<string>
  toggleChatPin(chat: string) {
    const next = new Set(this.chatPins)
    if (!next.delete(chat)) next.add(chat)
    try { this.offline.saveChatPins(next) } catch { this.problem = t('Não consegui salvar a configuração.'); return }
    this.chatPins = next
    this.changed()
  }

  favorites: [string, string][]
  isFavorite(chat: string, id: string) {
    return this.favorites.some(([c, m]) => c === chat && m === id)
  }
  toggleFavorite(chat: string, id: string) {
    const next = this.favorites.filter(([c, m]) => c !== chat || m !== id)
    if (next.length === this.favorites.length) next.unshift([chat, id])
    try { this.offline.saveFavorites(next) } catch { this.problem = t('Não consegui salvar a configuração.'); return }
    this.favorites = next
    this.changed()
  }

  muted: string[]
  toggleMute(chat: string) {
    const ids = this.muted.includes(chat) ? this.muted.filter(id => id !== chat) : [...this.muted, chat]
    if (ids.length > 10) { this.problem = t('Você pode silenciar até 10 conversas por aparelho.'); return }
    try { this.offline.saveMuted(ids) } catch { this.problem = t('Não consegui salvar a configuração.'); return }
    this.muted = ids
    this.notice = t('Filtro local salvo. Confira o registro em Notificações.')
    this.renewPush()
  }
  get pushReady() { return this.registeredToken != null }
  renewPush() {
    this.pushJob?.abort()
    this.pushJob = null
    this.registeredToken = undefined
    this.changed()
    this.registerPush()
  }
  private stopTokens: (() => void) | null = null
  private registeredToken: string | null | undefined = undefined
  private pushJob: AbortController | null = null

  registerPush(refreshed?: string): void {
    if (this.closed || this.phase !== 'live' || !this.serves('setPush')) return
    if (this.foreground) Notifications.liveServer = this.server.id
    if (this.pushJob && !refreshed) return
    this.pushJob?.abort()
    const job = new AbortController()
    this.pushJob = job
    void this.syncPush(job.signal, refreshed).finally(() => {
      if (this.pushJob === job) this.pushJob = null
    })
  }

  private async syncPush(signal: AbortSignal, refreshed?: string): Promise<void> {
    for (const wait of [0, 5000, 30000, 120000]) {
      try {
        if (wait) await delay(wait, signal)
        if (this.phase !== 'live' || signal.aborted) return
        const token = await Notifications.token(refreshed)
        if (token === this.registeredToken || signal.aborted) return
        const handle = token === null ? null : await pushHandle(token, signal, this.muted)
        if (signal.aborted) return
        const result = await this.link.call('setPush', { handle, tag: this.server.id })
        if (!signal.aborted) {
          this.registeredToken = obj(result)?.on === true ? token : null
          this.changed()
        }
        return
      } catch (e) {
        if (signal.aborted || refused(e) || e instanceof Link.Failure.SignedOut) return
      }
    }
  }
}

/** The store of the Tucano on screen, for any view under the Root. (LocalStore) */
export const LocalStore = createContext<Store | null>(null)

/** The store, re-rendering the component when anything in it changes. */
export function useStore(): Store {
  const store = useContext(LocalStore)
  if (!store) throw new Error('no Store')
  useSyncExternalStore(store.subscribe, store.getVersion)
  return store
}

/** The store without following its changes (an action handler, a component that shows nothing of it). */
export function useStoreRef(): Store {
  const store = useContext(LocalStore)
  if (!store) throw new Error('no Store')
  return store
}
