// Servers (docs/server.md), shown in the app's own window: picking one puts its page
// over the app, under a bar the app draws (BAR px) to go back. The page is in a view of its own,
// which brings its own bridge to its core over HTTP: it never gets this app's preload, so a server,
// even one taken over, can't reach this computer through it. Its own small preload
// (src/preload/server.ts) only hands the app the notifications to show. Each server keeps its own
// session (cookies, storage), apart from this app's and from the others'.
import { BrowserWindow, session, shell, WebContentsView } from 'electron'
import type { MenuItemConstructorOptions, Session, WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { L, lang } from '../shared/lang'
import { displayNameProblem, PRODUCT } from '../shared/product'
import { isOutsideLink } from '../shared/links'
import { frameMayLeave } from '../shared/mini-app-kit'
import { CALM_MS, isPreviewOf, isServerFile, onServer, pairProblem, parsePairing, retryIn, serverMayHave, serverName, unreachablePage } from '../shared/servers'
import type { ServerFace, ServerNote } from '../shared/servers'
import { isOwnPage, mayAskForScreen, mediaGiven } from '../shared/server-media'
import { parseSignInReturn } from '../shared/sign-in-return'
import type { SignInReturn } from '../shared/sign-in-return'
import { isCovered } from './ask-over'
import { CameraOff } from './camera-off'
import { Cameras } from './cameras'
import { spaceOrigin } from './cloud-spaces'
import type { CloudSpace } from './cloud-spaces'
import { finishSignIn } from './finish-sign-in'
import { menuKey } from './menu-key'
import type { AnsweredByMenuKey } from './menu-key'
import { Questions } from './questions'
import type { Agrees } from './questions'
import { askForCamera, giveMedia, Refusals } from './server-media'
import { ScreenShare } from './screen-share'
import type { SharedFrame } from './screen-share'
import { chooseScreen, sayNotShared, screenGate, TOO_SOON_MS } from './server-screen'
import { redeemCode, thisDevice } from './redeem'
import { saidName } from './said-name'
import { signOut } from './sign-out'

interface Saved {
  id: string
  origin: string
  // Alongside the address even before the page loads.
  spaceName?: string
  token: string // sealed with the system's keychain
  open?: boolean // it was on screen when the app last quit: it comes back there
  node?: boolean // this computer is lent to it: its agents use this computer's terminal, files, browser and apps (core/node-link.ts)
  // Its key came ready-made in the link, so other devices may use it too: forgetting never ends it there.
  given?: boolean
  // The person let its page use the camera.
  camera?: boolean
  net?: boolean // its agents' browsers may go out through this computer's internet (core/net-link.ts), apart from the rest
}

// How often it looks again at a window with a question over it.
const BUSY_MS = 100

const spaceNameOf = ({ spaceName }: Saved): string | undefined =>
  typeof spaceName === 'string' && displayNameProblem(spaceName, 'name', 40) === undefined ? spaceName : undefined

const labelOf = (server: Saved): string => [spaceNameOf(server), serverName(server.origin)].filter((part) => part !== undefined).join(' · ')
// A menu takes one & for the key that picks the item.
const menuLabel = (server: Saved): string => labelOf(server).replaceAll('&', '&&')

// The app's bar above a server's page (the renderer's ServerBar): where to go back. A page that
// draws the way back in its own workspace menu says so (own), and then fills the window: an older
// server's page, or one that isn't drawn yet (it doesn't answer, it's still loading), keeps the bar.
export const BAR = 40
// Where a Mac's window buttons, 14 px tall, go: in the middle of the bar, or of the page's own header when the page fills
// the window. That one is 60 px tall (--head-h in completo.css) and grows with the page's zoom.
export const BUTTONS_IN_BAR = { x: 16, y: 12 }
const buttonsInPage = (zoom: number): { x: number; y: number } => ({ x: 16, y: Math.round(30 * zoom) - 7 })
// How long a server's page may wait for the server's first answer before it's taken as not loading.
const HANG_MS = 15_000

// What the app's own page sees of a server: never its token.
export interface ServerInfo {
  id: string
  name: string
  origin: string
  spaceName?: string
  open: boolean // on screen now, in the app's window
  node: boolean // this computer is lent to it
  net: boolean // its browsers may use this computer's internet
  own: boolean // its page draws the way back itself (its workspace menu), and no bar is over it
  // Its page has the camera on.
  camera: boolean
}

// paired; cancelled (the person said no); invalid (not a pairing link); unsafe (nowhere safe to keep it);
// used (a one-time code already spent or past its time); unreachable (the server didn't answer);
// invite (the person said yes to an invite's server: the app's page asks their name)
export type PairResult = 'invite' | 'paired' | 'cancelled' | 'invalid' | 'unsafe' | 'used' | 'unreachable'

// Who a link comes from: the person, who pasted it, or who took it from the clipboard by the menu, or the system, which
// any web page can have open one.
type Brought = 'menu' | 'person' | 'system'

// A server this computer lends something to, with its key: the computer itself, its internet, or both.
export interface LentLink {
  serverId: string
  origin: string
  token: string
  node: boolean
  net: boolean
}

export interface ServersDeps {
  dataDir: () => string
  seal: (text: string) => string | null // null: this computer can't keep it safely
  unseal: (sealed: string) => string | null
  changed: () => void // the menus and the app's page list the servers, and which is on screen
  // An invite's link, once the person agreed to its server.
  invited?: (origin: string, code: string) => Promise<void>
  // Credentials being entered no longer belong to the screen.
  leaveDoor?: () => void
  lent?: (links: LentLink[]) => void // the servers this computer is lent to, with their keys, for the core
  window: () => BrowserWindow | null // the app's window, where a server is shown
  showLocal: () => void // the app's window, on screen
}

// What a server's page may ask for: notifications, writing to the clipboard, the microphone, full
// screen, and for calls, which only its own page has, the camera, if the person lets this server
// (server-media.ts), and the screen they pick (server-screen.ts). Never files, devices or the location.
interface Page {
  gotCamera: () => void
  is: (sender: WebContents | null) => boolean
  mayUseCamera: () => Promise<boolean>
  chooseScreen: () => Promise<SharedFrame | undefined>
  seen: () => boolean
  // The person's yes, as it is now.
  hasCamera: () => boolean
}
function guard(ses: Session, origin: string, page: Page): void {
  const askForScreen = screenGate(ses, page.chooseScreen)
  ses.setPermissionRequestHandler((sender, permission, done, details) => {
    const { isMainFrame: mainFrame, requestingUrl: frameUrl } = details
    if (!onServer(frameUrl, origin)) return done(false)
    if (permission === 'media') {
      const types = 'mediaTypes' in details ? (details.mediaTypes ?? []) : []
      const [ask, where] = [{ frameUrl, mainFrame, types }, { origin, own: page.is(sender) }]
      if (mayAskForScreen(ask, where)) {
        askForScreen(sender, done)
      } else {
        void giveMedia(mediaGiven(ask, where), { gotCamera: page.gotCamera, mayUseCamera: page.mayUseCamera, stillMay: () => page.seen() && page.hasCamera() }, done)
      }
      return
    }
    done(['notifications', 'clipboard-sanitized-write', 'fullscreen'].includes(permission))
  })
  // What a page reads without asking: of the camera, its name and that it may be used, only the one that gets it, once it may.
  ses.setPermissionCheckHandler((sender, permission, requestingOrigin, { isMainFrame: mainFrame, mediaType, requestingUrl: frameUrl = '' }) =>
    serverMayHave(permission, requestingOrigin, origin) &&
    (permission !== 'media' || mediaType === 'audio' || (mediaGiven({ frameUrl, mainFrame, types: ['video'] }, { origin, own: page.is(sender) }).length > 0 && page.hasCamera()))
  )
  ses.setDevicePermissionHandler(() => false)
}

export class Servers {
  private views = new Map<string, WebContentsView>() // kept while the app runs: going back and forth is instant
  // What the server answered each view with last, by its address then.
  private readonly loaded = new WeakMap<WebContents, string>()
  private owned = new Set<string>() // the servers whose page draws the way back itself, as it is now
  // How each server's page last said it shows.
  private readonly faces = new Map<string, ServerFace>()
  private active: string | null = null // the server on screen; null: this computer
  // A slow first load cannot take the screen back after the next choice.
  private switching = 0
  private host: BrowserWindow | null = null // the window the view is in now
  private guarded = new WeakSet<Session>()
  private quitting = false
  private readonly questions = new Questions({
    asking: () => this.asking(),
    quitting: () => this.quitting,
    show: () => {
      this.deps.showLocal()
    },
    window: () => this.deps.window()
  })
  // The links, and the servers to forget, whose question is still to be answered.
  private readonly asked = new Set<string>()
  // The question about a camera that is open now.
  private cameraAsked: { access: string; answer: Promise<boolean | undefined> } | undefined
  // How far a page's request for the screen is: a question is in front of the person, the choice or the notice that
  // it failed, or what they picked is about to be shown, with nothing for them to answer.
  private screen: 'asking' | 'starting' | undefined
  private pickedAt = -Infinity
  private readonly share = new ScreenShare()
  private readonly refusals = new Refusals()
  private readonly cameraOff = new CameraOff()
  // The servers whose page would take the whole window, and has the app's bar over it.
  private readonly barred = new Set<string>()
  private readonly cameras = new Cameras({
    changed: () => {
      this.place()
      this.deps.changed()
    },
    off: this.cameraOff,
    reopen: (id) => {
      this.drop(id)
      void this.again(id)
    }
  })
  // The servers that got no camera since the app's window closed, or the person took their yes back.
  private readonly closedSince = new Set<string>()
  // A server's page that didn't load: the address it was at, since when, how many tries so far, the next one.
  private retries = new Map<string, { url: string; since: number; n: number; timer?: ReturnType<typeof setTimeout> }>()
  private hangs = new Map<string, ReturnType<typeof setTimeout>>() // a load still waiting for the server's first answer
  private crashed = new Map<string, number>() // when each server's page last crashed
  // Waiting for the server's answer to forget it, until it's done: not opened again meanwhile.
  private readonly forgetting = new Map<string, Promise<boolean>>()

  constructor(private deps: ServersDeps) {}

  private file(): string {
    return join(this.deps.dataDir(), 'servers.json')
  }

  list(forAdding = false): Saved[] {
    try {
      const l = JSON.parse(readFileSync(this.file(), 'utf8')) as Saved[]
      const list = Array.isArray(l) ? l.filter((s) => s && typeof s.id === 'string' && typeof s.origin === 'string' && typeof s.token === 'string') : []
      if (forAdding && (!Array.isArray(l) || l.length !== list.length)) {
        throw new Error('Invalid account list')
      }
      return list
    } catch (error) {
      // Reading the menu can skip missing entries. Adding an account must
      // never replace unreadable data with a fresh list.
      if (forAdding && !(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
      return []
    }
  }

  // Whole, or not at all: a full disk leaves the list as it was.
  private write(list: Saved[]): void {
    const temp = `${this.file()}.tmp`
    writeFileSync(temp, JSON.stringify(list, null, 2), { mode: 0o600 })
    renameSync(temp, this.file())
  }

  private save(list: Saved[]): void {
    this.write(list)
    this.deps.changed()
    this.deps.lent?.(this.lentLinks())
  }

  // The servers this computer is lent to, each with its key opened from the keychain (one it can't open is left out).
  lentLinks(): LentLink[] {
    return this.list().flatMap((s) => {
      if (!s.node && !s.net) return []
      const token = this.deps.unseal(s.token)
      return token ? [{ serverId: s.id, origin: s.origin, token, node: !!s.node, net: !!s.net }] : []
    })
  }

  // Lends this computer to a server, or stops: the core calls it, or hangs up, right away.
  setNode(id: string, on: boolean, what: 'node' | 'net' = 'node'): void {
    const list = this.list()
    if (!list.some((s) => s.id === id)) return
    this.save(list.map((s) => (s.id === id ? { ...s, [what]: on || undefined } : s)))
  }

  summary(): ServerInfo[] {
    return this.list().map((s) => ({ id: s.id, name: serverName(s.origin), origin: s.origin, spaceName: spaceNameOf(s), open: this.active === s.id, node: !!s.node, net: !!s.net, own: this.fills(s.id), camera: this.cameras.isOn(s.id) }))
  }

  face(id: string): ServerFace | undefined {
    return this.faces.get(id)
  }

  // Whether it changed.
  setFace(id: string, face: ServerFace): boolean {
    const was = this.faces.get(id)
    if (!this.views.has(id) || (was?.name === face.name && was.picture === face.picture)) {
      return false
    }
    this.faces.set(id, face)
    return true
  }

  // A server's page draws the way back in its own menu (on), or stopped (its menu is gone: the
  // first run's screens, a page going away). The bar comes back the moment it stops.
  own(id: string, on: boolean): void {
    if (!this.views.has(id)) {
      return
    }
    if (this.owned.has(id) === on) {
      // Said again when the page's zoom changes: the buttons go with its header.
      if (on && this.active === id) {
        this.place()
      }
      return
    }
    // A page that doesn't say how it shows is from an older server, with no way to the app's own page: the bar has it.
    if (on && !this.faces.has(id)) {
      return
    }
    if (on) this.owned.add(id)
    else this.owned.delete(id)
    if (this.active === id) this.place()
    this.deps.changed()
  }

  // A link the system hands over: one that pairs, or the way back from a service's sign-in page.
  async openLink(link: string): Promise<void> {
    const back = parseSignInReturn(link)
    await (back === undefined ? this.pairFromOutside(link) : this.finish(back))
  }

  // Finished with this computer's key, only at a server it already has: the link can't bring it another. The server's
  // page hears of the new connector by itself, so only a sign-in that didn't end well needs words.
  private async finish(back: SignInReturn): Promise<void> {
    const s = this.list().find((x) => x.origin === back.origin)
    const key = s === undefined ? null : this.deps.unseal(s.token)
    if (s === undefined) {
      await this.notFinished(L('main.servers.signInFromElsewhere', { name: serverName(back.origin) }))
      return
    }
    if (key === null) {
      await this.notFinished(L('main.servers.connectAgainWithTheServers'))
      return
    }
    // Only then on screen: a link from any web page doesn't change what the person is looking at.
    const done = await finishSignIn(back, key, lang())
    if (done === 'connected') {
      await this.show(s.id)
      return
    }
    await this.notFinished(done === 'in-doubt' ? L('main.servers.signInInDoubt') : done.refused)
  }

  private async notFinished(detail: string): Promise<void> {
    await this.questions.fromOutside(async () => {
      await this.questions.say({ type: 'warning', message: L('main.servers.signInNotFinished'), detail })
    })
  }

  // A pairing link from outside the app (the system, the menu's clipboard): it says so when it isn't one. Of those that the
  // system hands over, only so many times: nobody said yes to any of them.
  async pairFromOutside(link: string, from: Brought = 'system', byMenuKey?: AnsweredByMenuKey): Promise<void> {
    const r = await this.pair(link, true, from, byMenuKey)
    if (r !== 'invalid' && r !== 'used' && r !== 'unreachable') return
    const { title, detail } = pairProblem(r)
    // The other two come after a yes, which the menu's key doesn't give.
    const says = async (): Promise<void> => { await this.questions.say({ type: 'warning', message: title, detail }, r === 'invalid' ? byMenuKey : undefined) }
    await (from === 'system' && r === 'invalid' ? this.questions.fromOutside(says) : says())
  }

  // A pairing link. One from outside the app may come from any web page (it can make the system
  // hand one over), so the person is asked first, with the address in plain sight. One pasted in
  // Settings was put there by the person, who reads the same warning on that screen.
  async pair(link: string, ask: boolean, from: Brought = 'system', byMenuKey?: AnsweredByMenuKey): Promise<PairResult> {
    const p = parsePairing(link)
    if (!p) return 'invalid'
    if (ask && !(await this.agreed(link, p.origin, from, byMenuKey))) return 'cancelled'
    this.deps.leaveDoor?.()
    // Whoever an invite brings says their name first, on the app's own page: nothing is spent yet.
    if ('invite' in p) {
      this.showLocal()
      this.deps.showLocal()
      await this.deps.invited?.(p.origin, p.invite)
      return 'invite'
    }
    // A one-time code is spent here, after the click, never by opening the link: a key of this
    // computer's own comes back, and it signs in the way the server's token would.
    if (!('code' in p)) {
      return await this.keep(p.origin, p.token, true)
    }
    const r = await redeemCode(p.origin, p.code, thisDevice(hostname(), process.platform))
    return 'error' in r ? r.error : await this.keep(p.origin, r.key)
  }

  // The person's yes to a link's server, before anything of the link is used. The same link again, with the question that the
  // first one brings still to be answered, brings no other.
  private async agreed(link: string, origin: string, from: Brought, byMenuKey?: AnsweredByMenuKey): Promise<boolean> {
    if (this.asked.has(link)) {
      this.questions.bringBack()
      return false
    }
    this.asked.add(link)
    const asks = async (): Promise<boolean> => await this.questions.agreed(async (agrees) => await this.agreesTo(origin, from, agrees), byMenuKey)
    try {
      return (from === 'system' ? await this.questions.fromOutside(asks) : await asks()) === true
    } finally {
      this.asked.delete(link)
    }
  }

  // The address is always the question; anything else about the server comes after it, with the name the server gives itself.
  // A link the person brought is their own go-ahead to ask it for that name, so the question already has it. To the address of
  // one the system hands over nothing goes before the yes: the name comes after it, in a question of its own.
  // The yes is already chosen only for a link pasted on the connection page, which waits for Enter to be let go. One that the
  // system hands over opens the question over whatever the person is typing, in any program, and in the menu Enter picks as
  // it goes down.
  private async agreesTo(origin: string, from: Brought, agrees: Agrees): Promise<boolean> {
    const connects = async (detail: string): Promise<boolean> =>
      await agrees({
        type: 'question',
        buttons: [L('main.servers.connect'), L('main.servers.cancel')],
        defaultId: from === 'person' ? 0 : 1,
        cancelId: 1,
        message: L('main.servers.connectToTheTucanoAtName', { name: serverName(origin) }),
        detail
      })
    const warning = L('main.servers.thisLinkGivesAccessToATucano')
    if (from === 'system' && !(await connects(warning))) {
      return false
    }
    const { quitting } = this
    const said = await saidName(origin)
    // The app is quitting since: a question now would hold it open.
    if (this.quitting !== quitting) {
      return false
    }
    const named = said === undefined ? undefined : L('main.servers.itCallsItself', { name: said })
    if (from === 'system') {
      return named === undefined || (await connects(named))
    }
    return await connects(named === undefined ? warning : `${named}\n\n${warning}`)
  }

  // A directory cannot replace an account already paired on this computer. No
  // await between checking and saving. Adding alone leaves the chooser open.
  addSpace(space: CloudSpace, key: string): string | undefined {
    const { id: slug, name, origin } = space
    const id = randomUUID()
    try {
      const list = this.list(true)
      if (spaceOrigin(slug) !== origin || list.some((item) => item.origin === origin)) {
        return undefined
      }
      const token = this.deps.seal(key)
      if (token === null || token === '') {
        return undefined
      }
      this.write([...list, { id, origin, spaceName: name, token }])
    } catch {
      return undefined
    }
    this.deps.changed()
    return id
  }

  // A key of this computer's own at a server (a link's, or signing in by email: door.ts): sealed, and the
  // server on screen. Or a ready-made one, from an old link (given).
  async keep(origin: string, token: string, given = false): Promise<PairResult> {
    const sealed = this.deps.seal(token)
    if (!sealed) {
      await this.questions.say({
        type: 'error',
        message: L('main.servers.thisAccessCantBeKeptSafely'),
        detail: L('main.servers.systemsPasswordStoreIsnt')
      })
      return 'unsafe'
    }
    // Being forgotten right now: it goes first, or the new key would go with the old one. Whoever forgets hears if
    // it fails.
    await this.forgetting.get(this.list().find((s) => s.origin === origin)?.id ?? '')?.catch(() => false)
    const list = this.list()
    const known = list.find((s) => s.origin === origin)
    // A new token for a server already here: its page starts again with it.
    if (known) this.drop(known.id)
    const id = known?.id ?? randomUUID()
    // Paired again, with a new key: not lent any more. The key could be someone else's (a link someone sent),
    // and the computer would be theirs on that server: the person turns it on again, knowing.
    this.save([...list.filter((s) => s.origin !== origin), { id, origin, token: sealed, open: true, given: given ? true : undefined }])
    await this.show(id)
    return 'paired'
  }

  // A server on screen, in the app's window, over the app; made the first time, kept after.
  async show(id: string): Promise<void> {
    const s = this.list().find((x) => x.id === id)
    if (!s || this.forgetting.has(id)) return
    this.switching += 1
    const turn = this.switching
    this.deps.leaveDoor?.()
    let view = this.views.get(id)
    if (!view || view.webContents.isDestroyed()) {
      const made = await this.making(s)
      if (turn !== this.switching) {
        return
      }
      // Not made again (its access can't be opened any more) while it was the one on screen, its
      // page crashed: back to this computer, not a window that still says a server is shown (#970).
      if (!made) return void (this.active === id && this.showLocal())
      view = made
    }
    this.active = id
    this.setOpen(id, true)
    this.place()
    this.deps.showLocal() // the window, in front
    view.webContents.focus()
    this.deps.changed()
  }

  // Back to the connection page, in the same window.
  showLocal(): void {
    this.switching += 1
    if (this.active) this.setOpen(this.active, false)
    this.active = null
    this.place()
    this.deps.changed()
  }

  // Its page takes the whole window. With another server's camera on, the app's bar is there to say so.
  private fills(id: string): boolean {
    return this.owned.has(id) && !this.list().some((s) => s.id !== id && this.cameras.isOn(s.id))
  }

  // The app's bar is over the page of this server, which would take the whole window: as it was the last time on screen.
  barOver(id: string): boolean {
    return this.barred.has(id)
  }

  // That page leaves the window's buttons no room then. Only the one on screen is told: to the others, it would say that
  // a camera is on somewhere else.
  private tellBar(id: string, page: WebContents): void {
    const over = this.owned.has(id) && !this.fills(id)
    if (this.barred.has(id) === over) {
      return
    }
    if (over) {
      this.barred.add(id)
    } else {
      this.barred.delete(id)
    }
    page.send('server:places', null)
  }

  // The view on screen, or none, in the app's window as it is now (made again, resized).
  place(): void {
    const win = this.deps.window()
    if (this.host && this.host !== win && !this.host.isDestroyed()) for (const v of this.views.values()) this.host.contentView.removeChildView(v)
    this.host = win
    if (!win || win.isDestroyed()) return
    for (const [id, v] of this.views) if (id !== this.active) win.contentView.removeChildView(v)
    const view = this.active ? this.views.get(this.active) : undefined
    const fills = !!view && this.fills(this.active!)
    if (process.platform === 'darwin') {
      win.setWindowButtonPosition(fills ? buttonsInPage(view.webContents.getZoomFactor()) : BUTTONS_IN_BAR)
    }
    if (!view) return void win.setTitle(PRODUCT.displayName)
    const { width, height } = win.getContentBounds()
    const top = fills ? 0 : BAR
    view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) })
    win.contentView.addChildView(view)
    if (this.active !== null) {
      this.tellBar(this.active, view.webContents)
    }
    const s = this.list().find((x) => x.id === this.active)
    if (s) win.setTitle(`${PRODUCT.displayName} · ${serverName(s.origin)}`)
  }

  // One view per server, even when it's asked for again while the first is being made.
  private pending = new Map<string, Promise<WebContentsView | null>>()
  private making(s: Saved, quiet = false): Promise<WebContentsView | null> {
    const p = this.pending.get(s.id) ?? this.make(s, quiet).finally(() => this.pending.delete(s.id))
    this.pending.set(s.id, p)
    return p
  }

  private async make(s: Saved, quiet = false): Promise<WebContentsView | null> {
    const token = this.deps.unseal(s.token)
    if (!token) {
      console.error('[servers] the saved access could not be unsealed')
      if (!quiet) void this.questions.say({ type: 'error', message: L('main.servers.couldntOpenTheSavedAccess'), detail: L('main.servers.connectAgainWithTheServers') })
      return null
    }
    const ses = session.fromPartition(`persist:server-${s.id}`)
    if (!this.guarded.has(ses)) {
      guard(ses, s.origin, {
        gotCamera: () => {
          this.cameraOff.gave()
          this.closedSince.delete(s.id)
          this.cameras.gave(s.id)
        },
        is: (sender) => sender !== null && this.views.get(s.id)?.webContents === sender && isOwnPage(this.loaded.get(sender) ?? '', s.origin),
        hasCamera: () => this.list().some((item) => item.id === s.id && item.camera === true),
        mayUseCamera: async () => await this.mayUseCamera(s.id),
        chooseScreen: async () => await this.chooseScreen(s),
        seen: () => this.seen(s.id)
      })
      this.follow(ses, s)
      this.guarded.add(ses)
    }
    // Signed in the way the server's own link would: its cookie, so the token is never in an address.
    await ses.cookies.set({ url: s.origin, name: 'tucano', value: token, httpOnly: true, secure: s.origin.startsWith('https:'), sameSite: 'lax', expirationDate: Date.now() / 1000 + 365 * 86400 })
    if (this.forgetting.has(s.id) || !this.list().some((item) => item.id === s.id)) {
      return null
    }
    const name = serverName(s.origin)
    const webPreferences = { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false }
    // Only the server's own page gets the notifications' preload, not an agent's page from it.
    const view = new WebContentsView({ webPreferences: { ...webPreferences, preload: join(import.meta.dirname, '../preload/server.cjs') } })
    const wc = view.webContents
    this.views.set(s.id, view)
    this.refusals.watch(s.id, wc)
    // A window of this server's own session, where its sign-in is (the system's browser hasn't signed
    // in to the server). It goes only to the server and its preview addresses; the rest opens in the system.
    const windowOptions = { width: 1100, height: 760, title: `${PRODUCT.displayName} · ${name}`, webPreferences }
    const fence = (child: BrowserWindow): void => {
      const keep = (event: { preventDefault: () => void }, url: string): void => {
        if (onServer(url, s.origin) || isPreviewOf(url, s.origin)) return
        event.preventDefault()
        if (isOutsideLink(url)) void shell.openExternal(url)
      }
      child.webContents.on('will-navigate', keep)
      child.webContents.on('will-redirect', keep)
      child.webContents.setWindowOpenHandler(({ url }) => {
        if (isOutsideLink(url) && !onServer(url, s.origin) && !isPreviewOf(url, s.origin)) void shell.openExternal(url)
        return { action: 'deny' }
      })
    }
    // One of the server's files (a PDF, say) or an agent's page: in this view it would replace the page, with no way back,
    // so it gets a window of its own, on screen once there's something to show. One that isn't shown but
    // saved (a .docx) is downloaded from this view, as before, and leaves no empty window behind.
    const openFile = (url: string): void => {
      const child = new BrowserWindow({ ...windowOptions, show: false })
      fence(child)
      const saved = (event: { preventDefault: () => void }, _item: unknown, from: WebContents): void => {
        if (child.isDestroyed() || from !== child.webContents || child.isVisible()) return
        event.preventDefault()
        child.destroy()
        if (!wc.isDestroyed()) wc.downloadURL(url)
      }
      ses.on('will-download', saved)
      child.once('closed', () => ses.removeListener('will-download', saved))
      child.webContents.once('did-navigate', () => child.show())
      // The server didn't answer: Chromium's own error page, better than a click that does nothing.
      child.webContents.once('did-fail-load', (_e, code) => void (code !== -3 && !child.isDestroyed() && child.show())) // -3: became a download
      child.loadURL(url).catch(() => {})
    }
    // Only the server's own pages in this view. Web and mail links open in the system, and the server's
    // files in a window of their own; anything else (a local file, the app's own tucano: pages, another
    // server) goes nowhere. An agent's page, opened from the panel, gets a window too.
    wc.setWindowOpenHandler(({ url }) => {
      if (onServer(url, s.origin) && new URL(url).pathname.startsWith('/preview/')) return { action: 'allow', overrideBrowserWindowOptions: windowOptions }
      if (isServerFile(url, s.origin)) openFile(url)
      else if (isOutsideLink(url) && !onServer(url, s.origin)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    wc.on('did-create-window', fence)
    const stay = (event: { preventDefault: () => void }, url: string): void => {
      const file = isServerFile(url, s.origin) || (onServer(url, s.origin) && new URL(url).pathname.startsWith('/preview/'))
      if (onServer(url, s.origin) && !file) return
      event.preventDefault()
      if (file) openFile(url)
      else if (isOutsideLink(url)) void shell.openExternal(url)
    }
    wc.on('will-navigate', stay)
    wc.on('will-redirect', stay)
    // A mini-app's page from the server never goes anywhere else (frameMayLeave).
    wc.on('will-frame-navigate', (e) => {
      if (!frameMayLeave(e.frame?.url ?? '', e.isMainFrame)) e.preventDefault()
    })
    wc.on('will-attach-webview', (e) => e.preventDefault())
    // Didn't load (the computer just woke and its network isn't back, the server is restarting): tries
    // again by itself, sooner first; waking up or coming back to the app tries at once. Meanwhile the
    // window says it's reconnecting, and only after half a minute that the server didn't answer.
    // All of it here, in the app: it works the same with a server of any version, kept up to date or not.
    const failed = (url: string): void => {
      this.unhang(s.id)
      const r = this.retries.get(s.id) ?? { url: `${s.origin}/`, since: Date.now(), n: 0 }
      if (onServer(url, s.origin)) r.url = url
      const seconds = retryIn(r.n++)
      clearTimeout(r.timer)
      r.timer = setTimeout(() => this.retry(s.id), seconds * 1000)
      this.retries.set(s.id, r)
      const long = Date.now() - r.since >= CALM_MS
      void wc.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(unreachablePage(name, s.origin, r.url, seconds, long))}`).catch(() => {})
    }
    // A load the server never answers (after a sleep, the old connection can be dead without the
    // system knowing it yet) would leave the window blank for minutes: cut after HANG_MS, and taken
    // as a load that failed. Only until the server's first answer: a slow page after that is fine.
    wc.on('did-start-navigation', (d) => {
      if (!d.isMainFrame || d.isSameDocument || !onServer(d.url, s.origin)) return
      this.unhang(s.id)
      this.hangs.set(s.id, setTimeout(() => {
        this.hangs.delete(s.id)
        if (wc.isDestroyed() || !wc.isLoading()) return
        wc.stop() // ends in a did-fail-load -3, left alone below
        failed(d.url)
      }, HANG_MS))
    })
    // A new page (a reload, the server's own restart) says again, once drawn, that it has the way back.
    // The server answered: nothing left to try again (a failed load's error page finishes loading at
    // the server's address too, but never gets here). Unless what answered is the proxy in front of
    // a server that isn't up yet (502, 503): a blank page otherwise, so taken as not loading.
    wc.on('did-navigate', (_e, url, code) => {
      this.loaded.set(wc, url)
      this.unhang(s.id)
      this.own(s.id, false)
      this.cameras.says(s.id, false)
      if (!onServer(url, s.origin)) return
      if (code >= 500) failed(url)
      else this.settle(s.id)
    })
    wc.on('did-fail-load', (_e, code, _desc, url, mainFrame) => {
      if (!mainFrame || code === -3) return // -3: a navigation cut short, not a failure
      failed(url)
    })
    // Its page crashed, or the system took its memory while the computer slept: made again at once
    // (on screen if it was), unless it crashed a moment ago too; then back to this computer, not a loop.
    wc.on('render-process-gone', () => {
      const shown = this.active === s.id
      this.drop(s.id)
      if (this.quitting) return
      const again = Date.now() - (this.crashed.get(s.id) ?? 0) > 60_000
      this.crashed.set(s.id, Date.now())
      if (!again) return void (shown && this.showLocal())
      void this.again(s.id)
    })
    // Not awaited: the view is there, its page comes as the server answers (or the page above says why not).
    void wc.loadURL(`${s.origin}/`).catch(() => {})
    return view
  }

  // Its page made again, where it was. Nobody asked for it, so a window that is hidden stays so.
  private async again(id: string): Promise<void> {
    const s = this.list().find((x) => x.id === id)
    if (s === undefined || this.forgetting.has(id)) {
      return
    }
    const view = await this.making(s, this.active !== id).catch(() => null)
    if (this.active !== id) {
      return
    }
    if (view === null) {
      this.showLocal()
      return
    }
    this.place()
    if (this.front(id)) {
      view.webContents.focus()
    }
    this.deps.changed()
  }

  // Signing in again on the server's own page (this device had been signed out) gives a new key by cookie: it is
  // sealed over the old one, or the next launch would go back to a key that opens nothing. Only the server's own
  // host counts: a preview's address can't set a cookie of that host.
  private follow(ses: Session, s: Saved): void {
    const { hostname: host } = new URL(s.origin)
    ses.cookies.on('changed', (_e, cookie, _cause, removed) => {
      const isKey = !removed && cookie.name === 'tucano' && cookie.hostOnly === true && cookie.domain === host
      const list = this.list()
      const saved = isKey ? list.find((x) => x.id === s.id) : undefined
      if (saved && this.deps.unseal(saved.token) !== cookie.value) {
        const token = this.deps.seal(cookie.value)
        if (token !== null) {
          this.save(list.map((x) => (x.id === s.id ? { ...x, token, given: undefined } : x)))
        }
      }
    })
  }

  // Its page is what the person has in front of them.
  seen(id: string): boolean {
    const window = this.deps.window()
    return this.active === id && window !== null && !window.isDestroyed() && window.isVisible() && !window.isMinimized()
  }

  // And the window is the one they are in: neither behind another nor minimized.
  front(id: string): boolean {
    return this.seen(id) && this.deps.window()?.isFocused() === true
  }

  // Each page hears when that changes for it: the app calls this once the window, or what is in it, did.
  private readonly fronts = new Map<string, boolean>()
  tellFront(): void {
    for (const [id, { webContents }] of this.views) {
      const front = this.front(id)
      if (this.fronts.get(id) !== front && !webContents.isDestroyed()) {
        this.fronts.set(id, front)
        webContents.send('server:front', front)
      }
    }
  }

  // Asked once, and never given out of sight, not even to a server that already may.
  private async mayUseCamera(id: string): Promise<boolean> {
    const saved = this.list().find((s) => s.id === id)
    const window = this.deps.window()
    if (saved === undefined || window === null || !this.seen(id)) {
      return false
    }
    // The window closed with it on: only the person turns it on again.
    if (saved.camera === true) {
      return !this.refusals.holds(id)
    }
    // About this access: paired again meanwhile, the yes isn't the new one's. And one question at a time: a server
    // can change its own access, and would have another each time.
    const access = `${id} ${saved.token}`
    if (this.screen === 'asking') {
      return false
    }
    if (this.cameraAsked ? this.cameraAsked.access !== access : this.refusals.holds(id) || isCovered(window)) {
      return false
    }
    this.cameraAsked ??= { access, answer: this.askCamera(id, window, serverName(saved.origin)).finally(() => { this.cameraAsked = undefined }) }
    const given = await this.cameraAsked.answer
    if (given === false) {
      this.refusals.hold(id)
    }
    if (given !== true) {
      return false
    }
    if (!this.list().some((s) => `${s.id} ${s.token}` === access)) {
      return false
    }
    this.save(this.list().map((s) => (s.id === id ? { ...s, camera: true } : s)))
    return true
  }

  // The click that picked a screen may be the first of two, and the second isn't an answer about the camera: the
  // question waits. What let it be asked is looked at again after, and each time it comes back. Undefined when nobody
  // was asked in the end.
  private async askCamera(id: string, window: BrowserWindow, server: string): Promise<boolean | undefined> {
    const mayAsk = (): boolean => !window.isDestroyed() && this.seen(id) && !isCovered(window)
    const left = this.pickedAt + TOO_SOON_MS - performance.now()
    if (left > 0) {
      await wait(left)
      if (!mayAsk()) {
        return undefined
      }
    }
    return await askForCamera(window, server, mayAsk)
  }

  // Picked each time, and only for the server on screen, then and once it is picked.
  private async chooseScreen({ id, origin }: Saved): Promise<SharedFrame | undefined> {
    const window = this.deps.window()
    if (window === null || !this.seen(id) || this.refusals.holds(id) || this.asking() || isCovered(window)) {
      return undefined
    }
    this.screen = 'asking'
    try {
      const picked = await chooseScreen(window, serverName(origin))
      if (picked === undefined) {
        this.refusals.hold(id)
      }
      if (picked === undefined || !this.seen(id)) {
        return undefined
      }
      this.screen = 'starting'
      this.pickedAt = performance.now()
      try {
        return await this.share.start(picked, serverName(origin), window)
      } catch {
        // Another question may have come up meanwhile, about the camera or to restart: they answer that first.
        while (this.cameraAsked !== undefined || (!window.isDestroyed() && isCovered(window))) {
          // oxlint-disable-next-line no-await-in-loop -- until the window is free
          await wait(BUSY_MS)
        }
        this.screen = 'asking'
        if (!window.isDestroyed()) {
          await sayNotShared(window)
        }
        return undefined
      }
    } finally {
      this.screen = undefined
    }
  }

  // Whether the person has a question about the camera or the screen in front of them, or may be told any moment now
  // that the screen couldn't be shown: no other comes over it.
  private asking(): boolean {
    return this.cameraAsked !== undefined || this.screen !== undefined
  }

  // The server whose page this is: its main frame, on its own address. Anything else, none.
  serverOf(sender: WebContents, frameUrl: string | undefined): string | undefined {
    for (const [id, v] of this.views) {
      if (v.webContents !== sender) continue
      const s = this.list().find((x) => x.id === id)
      return s && frameUrl && onServer(frameUrl, s.origin) ? id : undefined
    }
    return undefined
  }

  // Something for every server's page (the app's update state).
  tell(channel: string, payload: unknown): void {
    for (const v of this.views.values()) if (!v.webContents.isDestroyed()) v.webContents.send(channel, payload)
  }

  // A click on a server's notification: that server on screen, at what it's about.
  async openNote(id: string, note: ServerNote): Promise<void> {
    await this.show(id)
    const v = this.views.get(id)
    if (!v || v.webContents.isDestroyed()) return
    const go = (): void => v.webContents.send('server:open', { conversationId: note.conversationId, threadId: note.threadId, messageId: note.messageId, documentId: note.documentId, folderId: note.folderId, changeId: note.changeId, page: note.page })
    if (v.webContents.isLoading()) v.webContents.once('did-finish-load', go)
    else go()
  }

  // A server's page that didn't load, asked again (at its time, or now).
  private retry(id: string): void {
    const r = this.retries.get(id)
    const v = this.views.get(id)
    if (!r) return
    clearTimeout(r.timer)
    if (!v || v.webContents.isDestroyed()) return void this.retries.delete(id)
    void v.webContents.loadURL(r.url).catch(() => {})
  }

  private settle(id: string): void {
    this.unhang(id)
    clearTimeout(this.retries.get(id)?.timer)
    this.retries.delete(id)
  }

  private unhang(id: string): void {
    clearTimeout(this.hangs.get(id))
    this.hangs.delete(id)
  }

  // The computer woke up, or the app came back on screen: each page that didn't load is tried now,
  // and from the start of its waits again (the network may still take a few seconds). Every page is
  // drawn again too: after a wake the system can lose what was drawn and leave a view blank.
  wake(): void {
    for (const [id, r] of this.retries) {
      r.n = 0
      this.retry(id)
    }
    this.repaint()
  }

  // The views drawn again (the GPU process went away, the computer woke), not left blank.
  repaint(): void {
    for (const v of this.views.values()) if (!v.webContents.isDestroyed()) v.webContents.invalidate()
  }

  // A server's view, gone (forgotten, paired again, crashed).
  private drop(id: string): void {
    this.settle(id)
    const v = this.views.get(id)
    if (!v) return
    this.views.delete(id)
    this.owned.delete(id)
    this.faces.delete(id)
    this.fronts.delete(id)
    this.barred.delete(id)
    if (this.host && !this.host.isDestroyed()) this.host.contentView.removeChildView(v)
    if (!v.webContents.isDestroyed()) v.webContents.close()
    this.cameras.gone(id)
  }

  private setOpen(id: string, open: boolean): void {
    const list = this.list()
    const s = list.find((x) => x.id === id)
    const others = open ? list.filter((item) => item.open === true && item.id !== id) : []
    if (!s || (!!s.open === open && others.length === 0)) return
    for (const other of others) {
      other.open = false
    }
    s.open = open
    this.write(list)
  }

  // Forgetting a server: its window, its cookie and storage, its saved access, and its key on the server. Settings
  // asks in its own dialog first; the menu asks here. A server that doesn't answer is forgotten all the same, and the
  // person hears that the key may still work there. One this computer can't forget stays in the list, and they hear it.
  async forget(id: string, ask: boolean, byMenuKey?: AnsweredByMenuKey): Promise<boolean> {
    const s = this.list().find((x) => x.id === id)
    if (!s) return false
    if (ask && !(await this.mayForget(s, byMenuKey))) {
      return false
    }
    if (this.forgetting.has(id)) return false
    this.deps.leaveDoor?.()
    let ended: boolean
    try {
      if (this.active === id) this.showLocal()
      this.drop(id)
      const ending = this.end(id)
      this.forgetting.set(id, ending)
      ended = await ending
    } catch (error) {
      // oxlint-disable-next-line no-console -- the app's log is its output
      console.error('[servers] forget', error instanceof Error ? error.message : error)
      await this.questions.say({
        type: 'error',
        message: L('main.servers.couldntForget', { serverName: serverName(s.origin) }),
        detail: L('main.servers.stillInTheList')
      })
      return false
    }
    if (!ended) {
      await this.questions.say({
        type: 'warning',
        message: L('main.servers.didntConfirmTheSignOut', { serverName: serverName(s.origin) }),
        detail: L('main.servers.disconnectThisComputerThere')
      })
    }
    return true
  }

  // One question about each server at a time, and none about one that is gone by its turn.
  private async mayForget({ given, id, origin }: Saved, byMenuKey?: AnsweredByMenuKey): Promise<boolean> {
    if (this.asked.has(id)) {
      return false
    }
    this.asked.add(id)
    try {
      return await this.questions.agreed(
        async (agrees) =>
          this.list().some((s) => s.id === id) &&
          (await agrees({
            type: 'warning',
            buttons: [L('main.servers.forget'), L('main.servers.cancel')],
            defaultId: 1,
            cancelId: 1,
            message: L('main.servers.forgetTheTucanoAtServername', { serverName: serverName(origin) }),
            detail: L(given === true ? 'main.servers.onlyThisComputerForgetsThe' : 'main.servers.thisComputerSignsOutThere')
          })),
        byMenuKey
      )
    } finally {
      this.asked.delete(id)
    }
  }

  // The server first: an app closed before the answer still has the entry, to forget it again. False: its key may
  // still work there.
  private async end(id: string): Promise<boolean> {
    try {
      const ended = await this.endKey(id)
      await session.fromPartition(`persist:server-${id}`).clearStorageData()
      this.save(this.list().filter((x) => x.id !== id))
      this.closedSince.delete(id)
      return ended
    } finally {
      this.forgetting.delete(id)
    }
  }

  // This computer's key stops working on its server; false when that is in doubt. The key is the latest: the page may
  // have signed in again while the question was open (follow). One other devices may use too is left as it is.
  private async endKey(id: string): Promise<boolean> {
    const s = this.list().find((x) => x.id === id)
    if (s === undefined || s.given === true) {
      return true
    }
    const key = this.deps.unseal(s.token)
    return key !== null && (await signOut(s.origin, key))
  }

  // At launch: the server that was on screen when the app quit, on screen again.
  // The others load behind it, off screen, so their notifications come from the start.
  restore(): void {
    const last = this.list().find((s) => s.open)
    if (last) void this.show(last.id).catch((e: unknown) => console.error('[servers] restore', e instanceof Error ? e.message : e))
    for (const s of this.list()) if (s.id !== last?.id && !this.views.has(s.id)) void this.making(s, true).catch((e: unknown) => console.error('[servers] restore', e instanceof Error ? e.message : e))
  }

  quit(): void {
    this.switching += 1
    this.deps.leaveDoor?.()
    this.quitting = true
  }

  // The app's window closed: the calls go on, and no screen or camera does. The pages are told, so that they show it off.
  windowClosed(): void {
    this.switching += 1
    this.deps.leaveDoor?.()
    this.share.stop()
    for (const { id } of this.list()) {
      this.refusals.hold(id)
      this.closedSince.add(id)
    }
    this.tell('server:window-closed', null)
    this.cameras.clear()
    this.cameraOff.start()
  }

  // What a server's page says of its own camera (src/main/cameras.ts).
  cameraSays(id: string, on: boolean): void {
    this.cameras.says(id, on)
  }

  // The person's yes to its camera, taken back: off at once, and asked again the next time they turn it on there. Its
  // voice and the other servers' cameras go on. With one of those on, its page is opened again, which stops its call for
  // a moment (src/main/cameras.ts).
  async takeCameraBack(id: string): Promise<void> {
    const s = this.list().find((x) => x.id === id)
    if (s?.camera !== true) {
      return
    }
    this.refusals.hold(id)
    this.closedSince.add(id)
    const page = this.views.get(id)?.webContents
    if (page?.isDestroyed() === false) {
      page.send('server:window-closed', 'camera')
    }
    this.cameras.takeBack(id)
    try {
      this.save(this.list().map((x) => (x.id === id ? { ...x, camera: undefined } : x)))
    } catch (error) {
      // oxlint-disable-next-line no-console -- the app's log is its output
      console.error('[servers] camera', error instanceof Error ? error.message : error)
      await this.questions.say({
        type: 'error',
        message: L('main.servers.couldntTakeTheCameraBack', { server: serverName(s.origin) }),
        detail: L('main.servers.cameraIsOffForNow')
      })
    }
  }

  // Whether the window closed, or the yes was taken back, since this page's server last got the camera, whatever the person did in it meanwhile:
  // coming back to its call, the page leaves the camera off then.
  closedSinceCamera(sender: WebContents): boolean {
    return [...this.views].some(([id, view]) => view.webContents === sender && this.closedSince.has(id))
  }

  // Before the app's window opens again: no camera is on in it that the person didn't turn on there.
  windowOpening(): void {
    this.cameraOff.finish()
  }

  // For the tray: each server, to show.
  windowsMenu(): MenuItemConstructorOptions[] {
    return this.list().map((s): MenuItemConstructorOptions => ({ label: menuLabel(s), click: () => void this.show(s.id) }))
  }

  // Whose camera is on.
  camerasOn(): string[] {
    return this.list().filter((s) => this.cameras.isOn(s.id)).map(labelOf)
  }

  // For the tray: each one whose camera is on, to go there.
  camerasMenu(): MenuItemConstructorOptions[] {
    return this.list()
      .filter((s) => this.cameras.isOn(s.id))
      .map((s) => ({
        label: L('main.servers.cameraIsOnAt', { server: menuLabel(s) }),
        click: () => {
          void this.show(s.id)
        }
      }))
  }

  // For both menus: the servers that the person let use the camera, to let them no more.
  takeBackMenu(): MenuItemConstructorOptions[] {
    const submenu = this.list()
      .filter((s) => s.camera === true)
      .map((s) => ({
        label: menuLabel(s),
        click: () => {
          void this.takeCameraBack(s.id)
        }
      }))
    return submenu.length > 0 ? [{ label: L('main.servers.takeTheCameraBack'), submenu }] : []
  }

  // For the app's menu: this computer, each server, and pairing.
  menu(pasted: () => string | Promise<string>): MenuItemConstructorOptions[] {
    const list = this.list()
    return [
      { label: L('main.servers.thisComputer'), click: () => (this.showLocal(), this.deps.showLocal()) },
      ...this.windowsMenu(),
      { type: 'separator' },
      { label: L('main.servers.connectWithTheCopiedLink'), click: (_item, _window, event) => void Promise.resolve(pasted()).then((t) => this.pairFromOutside(t, 'menu', menuKey(event))) },
      ...(list.length
        ? [{ label: L('main.servers.forgetAServer'), submenu: list.map((s): MenuItemConstructorOptions => ({ label: menuLabel(s), click: (_item, _window, event) => void this.forget(s.id, true, menuKey(event)) })) }]
        : []),
      ...this.takeBackMenu()
    ]
  }
}
