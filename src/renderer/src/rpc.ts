import { L } from '../../shared/lang'
import { FAILED } from '../../shared/rpc'
import type { CoreEvent, Method, Params, Request, Result, Wire } from '../../shared/rpc'
import type { UpdateState } from '../../shared/types'
import type { OmarchyState } from '../../shared/omarchy'
import type { WorkspaceList, WorkspaceParts } from '../../shared/workspaces'
import type { DesktopPlaces, Place, ServerFace } from '../../shared/servers'
import { FailedError, NoAnswer, NotSent, Refused, RpcRejection } from './rpc-errors'
import { serves } from './served'

export type NotifyState = 'on' | 'ask' | 'blocked' | 'insecure' | 'unsupported'

declare global {
  interface Window {
    tucano: {
      workspaces?: {
        list: () => Promise<WorkspaceList>
        create: (name?: string) => Promise<void>
        delete: (id?: string) => Promise<void>
        duplicate: (id: string, name?: string, parts?: WorkspaceParts) => Promise<string>
        setPaused: (paused: boolean, id?: string) => Promise<void>
        switch: (id: string) => Promise<void>
        rename: (id: string, name: string) => Promise<void>
        setPicture: (id: string, picture: string) => Promise<void>
        subscribe: (cb: (list: WorkspaceList) => void) => () => void
      }
      connect: () => void
      // The bridge can start a reload before the renderer listens.
      isReloading?: () => boolean
      isSignedOut?: () => boolean // The server replaced the page after a 401.
      pickFolder: (o?: { start?: string; hidden?: boolean }) => Promise<string | null> // start: from the home folder
      // desktop only: the picture on the clipboard, if there is one; a right-clicked picture, saved where
      // the person says or put in the clipboard. `dir` without `dialog` is the one click into the last
      // folder; `dialog` opens the system's.
      image?: {
        paste: () => Promise<{ mime: string; data: string } | null>
        save: (
          url: string,
          title: string,
          opts?: { dir?: string; dialog?: boolean }
        ) => Promise<{ result: 'saved'; path: string; folder: string } | { result: 'missing_folder'; folder: string } | { result: 'cancelled' | 'failed' }>
        copy: (url: string) => Promise<boolean>
        read: (url: string) => Promise<{ mime: string; data: string } | null>
        // The folder a one-click save lands in before anything has been saved: the system's own.
        folder?: () => Promise<{ folder: string } | null>
      }
      pathOf?: (file: File) => string // a dropped or picked file's path on this computer (desktop only)
      upload?: (file: File, purpose?: 'message') => Promise<string> // a file sent to the server, and where it landed there (server only)
      onNavigate: (cb: (conversationId: string, threadId?: string, messageId?: string) => void) => void
      onNavigatePage?: (cb: (page: 'approvals' | 'skills' | 'servers' | 'connectors') => void) => void // desktop; on a server's page in the app, Connectors (where its lent computer gets its agents)
      // A server's page: a notice of a file, touched with the page open.
      onNavigateDocument?: (cb: (folderId: string, documentId: string) => void) => void
      // The same, of a change proposed to the wiki.
      onNavigateWikiChange?: (cb: (changeId: string) => void) => void
      openLending?: () => void // a server's page in the desktop app: this computer's Tucano, on Settings › Servers
      // A server's page in the desktop app: this computer's workspaces and the servers, for its own
      // workspace menu; going to one; and whether that menu is drawn (own), so the app's bar goes away.
      changeSpace?: () => void
      places?: {
        list: () => Promise<DesktopPlaces | null>
        onChanged: (cb: () => void) => () => void // returns the unsubscribe
        go: (place: Place) => void
        own: (on: boolean) => void
        os: string // the desktop's process.platform: 'darwin' keeps room for the window's buttons
        // This server's name and picture, for the others' rail. An older app has none.
        face?: (face: ServerFace) => void
      }
      // A browser only: starts the page over once the server answers, and keeps what's typed.
      reload?: () => void
      onCoreDown?: (cb: () => void) => void // desktop only: a browser reloads on its own
      // desktop, on a Mac: a mouse whose side buttons play the page swipe (Logi Options+) arrives
      // as the window's gesture, not as a click; left is back, right is forward (nav-keys.ts)
      onSwipe?: (cb: (direction: 'left' | 'right') => void) => () => void
      viewing: (conversationId: string | null) => void
      // Settings › General › Notifications: one sent now ('shown'), or why none can come here
      // (a browser: blocked by the person, or a page without HTTPS, where browsers show none).
      testNotify?: () => Promise<NotifyState | 'shown'>
      notifyState?: () => NotifyState // a browser only: where its notifications stand now
      capture?: () => Promise<{ type: 'image/png' | 'image/jpeg'; data: string } | null> // desktop only: this window's picture, base64
      // On a server's page: the version this page and its history of versions came with.
      serverVersion?: string
      updateState: () => Promise<UpdateState>
      onUpdate: (cb: (state: UpdateState) => void) => void
      checkUpdates: () => void
      omarchy?: {
        // desktop only: the Omarchy desktop's theme (null off Omarchy) and whether the window follows it
        initial: OmarchyState | null // as main had it when the page loaded
        state: () => Promise<OmarchyState | null>
        set: (on: boolean) => Promise<OmarchyState | null>
        onChanged: (cb: (state: OmarchyState | null) => void) => () => void
      }
      installUpdate: () => void
      servers?: {
        // desktop only: Tucanos on servers, shown in this window over the app; open: the one on screen
        list: () => Promise<{ id: string; name: string; origin: string; open: boolean; node: boolean; own?: boolean }[]>
        pair: (link: string) => Promise<'paired' | 'cancelled' | 'invalid' | 'unsafe' | 'used' | 'unreachable'>
        open: (id: string) => void
        local: () => void // back to this computer's Tucano
        forget: (id: string) => Promise<boolean>
        setNode: (id: string, on: boolean) => void // lends this computer to that server, or stops
        setNet?: (id: string, on: boolean) => void // lets that server's browsers use this computer's internet, or stops
        openAgents?: (id: string) => void // that server on screen, at Connectors: the agents that use this computer
        onChanged: (cb: () => void) => () => void // returns the unsubscribe
      }
    }
  }
}

let port: MessagePort | null = null
// The number of the latest call. It goes up with each one, for the life of the page: by it the server puts two clicks that
// the network brought in the opposite order back in theirs (PageCall, src/core/postgres/administration.ts).
let seq = 0
const pending = new Map<number, { method: Method; resolve: (v: unknown) => void; reject: (e: Error) => void }>()

// What makes a reply: with no answer in this long, the person is told, and nothing is sent again.
const STARTS_A_REPLY: ReadonlySet<Method> = new Set<Method>(['sendMessage', 'openDm', 'retryAgentReply', 'continueAgentReply'])

// What opens a conversation, or changes a message, a reply or a question in one: with no answer, the conversation tells
// whether it was done. For any other method, a new one too, the person is told to look for the change itself.
const IN_A_CONVERSATION: ReadonlySet<Method> = new Set<Method>([
  ...STARTS_A_REPLY, 'openPair', 'editMessage', 'showVersion', 'deleteMessage', 'react', 'archiveThread', 'muteReach',
  'cancelAgentReply', 'stopRun', 'stopBackground', 'retryRun', 'continueRun', 'continueJob', 'cancelRequest',
  'answerQuestion', 'confirmQuestion', 'answerDecision', 'submitDecisions', 'cancelQuestion'
])

// What only reads: with no answer, the person is told to try again. That sentence on something that changes makes it
// happen twice, so a method comes in here once it was looked up in both servers, never by its name, and one nobody
// looked up yet is told as a change. Two of them keep something the first time, and find it there after that: docs, the
// person's own folder, and whatsappState, a token of the older server. docAsk uses the AI each time, but only once the
// person agrees to send that question.
const ONLY_READS: ReadonlySet<Method> = new Set<Method>([
  'agentComputers', 'docAsk', 'docHistory', 'docs', 'docSearch', 'exportAgents', 'openConnectorScreen', 'previewAgentFile', 'readyTeam',
  'whatsappChats', 'whatsappState', 'wiki', 'wikiChanges', 'wikiHistory', 'wikiOpenOriginal', 'wikiPage', 'wikiReview', 'wikiSchema',
  'wikiSource', 'wikiSources'
])
const noAnswer = (method: Method): NoAnswer => {
  if (ONLY_READS.has(method)) {
    return new NoAnswer(L('ui.rpc.notAnswered'))
  }
  return new NoAnswer(IN_A_CONVERSATION.has(method) ? L('ui.rpc.noConfirmation') : L('ui.rpc.changeNotConfirmed'))
}

const turnedDown = (words: string, code: string | undefined): Error => {
  if (code === FAILED) {
    return new FailedError(words)
  }
  return code ? new Refused(words, code) : new RpcRejection(words)
}

// Resolves once the core's port arrives. Events flow to onEvent from then on.
export function connect(onEvent: (e: CoreEvent) => void): Promise<void> {
  return new Promise((resolve) => {
    const onMessage = (e: MessageEvent): void => {
      if (e.source !== window || e.data !== 'core:port' || !e.ports[0]) return
      window.removeEventListener('message', onMessage)
      port = e.ports[0]
      port.onmessage = (m: MessageEvent<Wire>) => {
        const data = m.data
        if ('event' in data) return onEvent(data.event)
        const p = pending.get(data.id)
        if (!p) return
        pending.delete(data.id)
        if ('transport' in data) p.reject(data.transport === 413 ? new NotSent(L('ui.rpc.tooLarge')) : noAnswer(p.method))
        else if (data.error !== undefined) p.reject(turnedDown(data.error, data.code))
        else p.resolve(data.result)
      }
      resolve()
    }
    window.addEventListener('message', onMessage)
    window.tucano.connect()
  })
}

// The core's process ended: nothing in flight will be answered, and nothing new goes out.
let down = false
const downError = (): Error => new Error(L('ui.rpc.tucanoStoppedWorkingReopen'))
export function disconnect(): void {
  down = true
  port = null
  for (const p of pending.values()) p.reject(downError())
  pending.clear()
}

type Args<M extends Method> = Params<M> extends undefined ? [] : [Params<M>]

export function call<M extends Method>(method: M, ...params: Args<M>): Promise<Result<M>> {
  const form = method === 'saveRoutine' || method === 'saveSkill'
  const timeout = form ? 30_000 : undefined
  return callWithTimeout(STARTS_A_REPLY.has(method) ? 120_000 : timeout, method, ...params)
}

export function callWithTimeout<M extends Method>(timeoutMs: number | undefined, method: M, ...params: Args<M>): Promise<Result<M>> {
  if (!port) return Promise.reject(new NotSent(down ? downError().message : L('ui.rpc.tucanoIsStillStartingTry')))
  // Not answered on this server (served.ts): said here, without asking.
  if (!serves(method)) return Promise.reject(new NotSent(L('ui.rpc.notOnThisServerYet')))
  const id = ++seq
  const req: Request = { id, method, params: params[0] }
  return new Promise((resolve, reject) => {
    // A successful POST can still lose its reply on the event stream. Never retry a send automatically.
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
      pending.delete(id)
      reject(noAnswer(method))
    }, timeoutMs)
    pending.set(id, {
      method,
      resolve: (value) => { clearTimeout(timer); resolve(value as Result<M>) },
      reject: (error) => { clearTimeout(timer); reject(error) }
    })
    try {
      port!.postMessage(req)
    } catch (e) {
      pending.delete(id)
      clearTimeout(timer)
      reject(e)
    }
  })
}
