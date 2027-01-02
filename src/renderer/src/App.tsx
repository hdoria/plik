import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { L, tagOf } from '../../shared/lang'
import { Snowfall, useHoliday } from './components/Holiday'
import { EmailBanner } from './components/EmailBanner'
import { FirstSetup, FirstSetupNotice, useFirstSetupNews } from './components/FirstSetup'
import { useArrivalNews } from './components/ArrivalCard'
import { MyEmailNotice } from './components/MyEmail'
import { BackToResults } from './components/BackToResults'
import { completoStart, getState, goBack, goForward, isLeve, LEVE_KINDS, navigate, openDialog, peoplePageServed, setNav, useStore } from './store'
import type { Dialog } from './store'
import { LeveApp } from './components/leve/Leve'
import { navButton, navKey, navSwipe, type NavStep } from './nav-keys'
import { DesktopCornerControls, DesktopLayoutProvider, useLayout } from './components/DesktopBar'
import { SharedInviteReady } from './components/SharedInviteReady'
import { ScreenFailed, ScreenGuard } from './components/ScreenGuard'
import { Sidebar } from './components/Sidebar'
import { SidebarResize } from './components/SidebarResize'
import { ConversationView } from './components/Conversation'
import { CallRings } from './components/CallRing'
import { CallStage } from './components/CallStage'
import { WaitingForServer } from './components/WaitingForServer'
import { Lightbox } from './components/Lightbox'
import { ImageMenu } from './components/ImageMenu'
import { AgentPage, ApprovalsPage, ConnectorsPage, SettingsPage } from './components/Pages'
import { VaultPage } from './components/Vault'
import { UsagePage } from './components/Usage'
import { MissionsPage } from './components/Missions'
import { StorePage } from './components/store/Store'
import { RoutinesPage } from './components/Routines'
import { WikiView } from './components/Wiki'
import { Onboarding } from './components/Onboarding'
import { MiniAppPage, MiniAppsPage } from './components/MiniApp'
import { Hub, hubTab } from './components/Hubs'
import { CoachLayer } from './components/Coach'
import { Dialogs } from './components/Dialogs'
import { AgentCardLayer } from './components/AgentCard'
import { LooksWindow } from './components/Looks'
import { WhatsNew } from './components/Update'
import { UsageInvite } from './components/UsageSetting'
import { leaveOnReturn } from './call-room'
import { Panels } from './components/Panels'
import { startUsage } from './usage'
import { CoreDown, Toasts } from './components/Toast'
import { BOOT_SLOW_MS, bootScreen } from '../../shared/boot-screen'
import { Icon } from './components/ui'
import { NameModal } from './components/People'
import { InviteDialogs, JoinedNotice } from './components/InviteFlow'
import { useSkin } from './skin'
import { paintOmarchy, useOmarchy } from './omarchy'
import { useBrand } from './brand'
import { onPostgres, serves } from './served'
import { hasWindowToLose } from './window-over'
import { dropOthersEdits } from './agent-edits'
import { dropOthersAsked } from './asked-email'
import { keepForReload, shareDrafts } from './composer-drafts'
import { restoreFormDrafts, stashFormDrafts } from './form-drafts'
import { restoreUnsavedEdits } from './own-messages'
import { restoreProposalCards, stashProposalCards } from './proposal-cards'
import { restoreProposalDrafts, stashProposalDrafts } from './proposal-drafts'
import { restoreToDoSaves } from './to-do-saves'
import { restoreWikiTexts, stashWikiTexts } from './wiki-reload'

const BoardPage = lazy(() => import('./components/Board').then((m) => ({ default: m.BoardPage })))
const TeamBoardPage = lazy(async () => {
  const m = await import('./components/TeamBoard')
  return { default: m.TeamBoardPage }
})
const OrgPage = lazy(() => import('./components/OrgChart').then((m) => ({ default: m.OrgPage })))
const ReportPage = lazy(() => import('./components/Report').then((m) => ({ default: m.ReportPage })))
const SkillsPage = lazy(() => import('./components/Skills').then((m) => ({ default: m.SkillsPage })))
const MemoryPage = lazy(() => import('./components/Memory').then((m) => ({ default: m.MemoryPage })))
const DocumentsView = lazy(() => import('./components/docs/Documents').then((m) => ({ default: m.DocumentsView })))
const PostgresAgentPage = lazy(async () => {
  const page = await import('./components/PostgresAgentPage')
  return { default: page.PostgresAgentPage }
})
const PeopleRolesPage = lazy(() => import('./components/PeopleRoles').then((m) => ({ default: m.PeopleRolesPage })))
const SearchPage = lazy(async () => {
  const { SearchPage: page } = await import('./components/SearchPage')
  return { default: page }
})

// What a shortcut opens takes the place of the app's own window (`dialog`). Any other would stay, and then it opens
// nothing: a question waits over it for its answer, and a window of the page keeps Esc and Tab from the search. The
// search is the one window of the app that isn't `aria-modal`. Leve's sheets leave Esc to it (use-sheet-focus.ts).
const anotherStays = (dialog: Dialog | null): boolean =>
  document.querySelectorAll('[aria-modal="true"]:not(.lv-sheet__box)').length > (dialog && dialog.kind !== 'search' ? 1 : 0)

// The window a shortcut asks for or, with null, the one it closes. Held down, it would open and close again and again.
const openByKey = (e: KeyboardEvent, dialog: Dialog | null): void => {
  if (!e.repeat && !anotherStays(getState().dialog)) {
    openDialog(dialog)
  }
}

// To another screen, by what is heard anywhere on the page: not with a window over this one, which would go with what is
// written in it. The key or the button is still taken: left to the browser, many of them would leave the page altogether.
const leaveScreen = (go: () => void): void => {
  if (!hasWindowToLose()) {
    go()
  }
}

// The slash of ⌘/ (Ctrl+/ off a Mac), by what the key writes: its place on an American keyboard is another sign's on many
// others, such as the `;` of a Brazilian one. That place still counts where it writes a letter that ASCII doesn't have,
// which is no other shortcut: a Hindi keyboard has no slash. Some write it with Shift (a German one, over the 7), and it
// counts, but not on a Mac: with ⌘ down, many keyboards there name the key as if Shift weren't, and ⌘? would come as ⌘/.
const writesSlash = (e: KeyboardEvent, mac: boolean): boolean =>
  e.key === '/' ? !(mac && e.shiftKey) : e.code === 'Slash' && !e.shiftKey && e.key > '~'

export function App(): ReactNode {
  const view = useStore((s) => s.view)
  const home = useStore((s) => completoStart(s))
  const atHome = home.kind === view?.kind && (home.kind !== 'conversation' || (view.kind === 'conversation' && home.id === view.id))
  const theme = useStore((s) => s.settings.theme)
  const language = useStore((s) => s.settings.language)
  // The first setup is the only introduction in PopOS: Tucano's own (Intro.tsx) never opens, and stays to keep merging cleanly.
  const intro = useStore((s) => s.ready && s.firstSetup?.later === false)
  useFirstSetupNews()
  useArrivalNews()
  // For the shortcuts only. The room the styles leave for the window's buttons (<html data-os='mac'>) comes with the
  // workspace menu (Workspaces.tsx), which is what puts them over this page.
  const mac = useStore((s) => s.platform === 'mac') || window.tucano?.places?.os === 'darwin'
  const navOpen = useStore((s) => s.navOpen)
  const tab = hubTab(view)
  const omarchy = useOmarchy()
  const leve = useStore(isLeve)
  const layout = useLayout(!!view && !intro && !leve, mac)
  useEffect(startUsage, [])
  useEffect(leaveOnReturn, [])
  useEffect(() => { layout.hide() }, [view])
  // Save once per tab, even if the person moved to another screen before the reload.
  useEffect(() => {
    const keep = (): void => {
      keepForReload()
      stashFormDrafts()
      stashProposalCards()
      stashProposalDrafts()
      stashWikiTexts()
    }
    window.addEventListener('tucano:reloading', keep)
    window.addEventListener('pagehide', keep)
    return () => {
      window.removeEventListener('tucano:reloading', keep)
      window.removeEventListener('pagehide', keep)
    }
  }, [])
  useEffect(shareDrafts, [])
  const you = useStore((s) => s.you)
  useEffect(dropOthersEdits, [you])
  useEffect(dropOthersAsked, [you])
  useEffect(restoreFormDrafts, [you])
  useEffect(restoreProposalCards, [you])
  useEffect(restoreProposalDrafts, [you])
  useEffect(restoreUnsavedEdits, [you])
  useEffect(restoreToDoSaves, [you])
  useEffect(restoreWikiTexts, [you])
  // A Leve screen left in the history (or the address) after switching to Completo: its first channel.
  const leveOnly = !leve && !!view && LEVE_KINDS.includes(view.kind)
  useEffect(() => {
    if (leveOnly) navigate(completoStart(getState()))
  }, [leveOnly])

  useEffect(() => {
    document.documentElement.lang = tagOf(language)
  }, [language])

  useEffect(() => paintOmarchy(omarchy, theme), [omarchy, theme])

  // The look (skins.css) is Completo's: the introduction and Leve have their own. Before the first frame is painted.
  const skin = useSkin()
  useLayoutEffect(() => {
    if (intro || leve) delete document.documentElement.dataset['skin']
    else document.documentElement.dataset['skin'] = skin ?? 'desktop'
  }, [skin, intro, leve])

  // Christmas: the hat and the red come from styles.css under this mark.
  const holiday = useHoliday()
  useEffect(() => {
    if (holiday) document.documentElement.dataset['holiday'] = 'natal'
    else delete document.documentElement.dataset['holiday']
  }, [holiday])

  // ⌘K go anywhere · ⌘N new channel · ⌘1–9 the channels in order · ⌘, settings · ⌘[ back · ⌘] forward (Ctrl off a Mac)
  useEffect(() => {
    const keys = (e: KeyboardEvent): void => {
      if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Tab' && !intro) {
        const s = getState()
        if (s.dialog || isLeve(s) || hasWindowToLose()) return
        const ids = s.recents.filter((id) => s.conversations.some((c) => c.id === id && !c.archived))
        if (ids.length < 2) return
        e.preventDefault()
        const active = s.view?.kind === 'conversation' ? s.view.id : undefined
        const i = active ? ids.indexOf(active) : -1
        navigate({ kind: 'conversation', id: ids[(i + (e.shiftKey ? -1 : 1) + ids.length) % ids.length]! })
        return
      }
      const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      if (!mod || e.altKey || intro) return
      const s = getState()
      const channel = /^[1-9]$/.test(e.key) && document.querySelectorAll<HTMLButtonElement>('.channel-row .nav-item')[Number(e.key) - 1]
      if (writesSlash(e, mac) && !isLeve(s)) openByKey(e, s.dialog?.kind === 'shortcuts' ? null : { kind: 'shortcuts' })
      else if (e.key.toLowerCase() === 'f' && !e.shiftKey && s.view?.kind === 'conversation' && (!s.dialog || s.dialog.kind === 'search') && !document.querySelector('[aria-modal="true"]')) {
        // Over the search too, whose list offers it, and over no other window. Held down, it would start over again and
        // again, without what was typed.
        if (!e.repeat) {
          openDialog({ kind: 'search', conversationId: s.view.id })
        }
      }
      else if (e.key.toLowerCase() === 'k' && !e.shiftKey) {
        // Taken also where it does nothing: the browser would go to its address bar.
        openByKey(e, s.dialog?.kind === 'search' ? null : { kind: 'search' })
      }
      else if (e.key.toLowerCase() === 'n' && !e.shiftKey && !isLeve(s) && serves('createChannel')) openByKey(e, { kind: 'new-channel' })
      else if (e.key === ',' && serves('updateSettings')) leaveScreen(() => { navigate({ kind: 'settings' }) })
      else if (e.key === '[') leaveScreen(goBack)
      else if (e.key === ']') leaveScreen(goForward)
      else if (channel && !isLeve(s)) leaveScreen(() => { channel.click() })
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  }, [intro, mac])

  // Alt+← / Alt+→ off a Mac, the mouse's side buttons and a Mac's page swipe: back and forward too (nav-keys.ts).
  useEffect(() => {
    const move = (what: NavStep | null): void => {
      if (!what || intro) return
      leaveScreen(what === 'back' ? goBack : goForward)
    }
    const go = (what: NavStep | null, e: Event): void => {
      if (!what) return
      e.preventDefault()
      move(what)
    }
    const keys = (e: KeyboardEvent): void => go(navKey(e, mac), e)
    // Beside a window, the press of any button closes it. One of these is no click there: the window doesn't hear it, and
    // the keyboard stays where it was.
    const press = (e: MouseEvent): void => {
      if (navButton(e.button) && hasWindowToLose()) {
        e.stopPropagation()
        // Not of the pointer's own event: after it, no mouseup would come, and the browser would leave the page.
        if (e.type === 'mousedown') {
          e.preventDefault()
        }
      }
    }
    // On mouseup, where a browser would otherwise leave the page for the one before it.
    const buttons = (e: MouseEvent): void => go(navButton(e.button), e)
    window.addEventListener('keydown', keys)
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('mousedown', press, true)
    window.addEventListener('mouseup', buttons)
    // A Mac's page swipe — a mouse whose side buttons play it (Logi Options+) is one — is no click:
    // main hears the window's gesture and sends the direction (src/main/index.ts).
    const offSwipe = window.tucano?.onSwipe?.((direction) => move(navSwipe(direction)))
    return () => {
      window.removeEventListener('keydown', keys)
      window.removeEventListener('pointerdown', press, true)
      window.removeEventListener('mousedown', press, true)
      window.removeEventListener('mouseup', buttons)
      offSwipe?.()
    }
  }, [intro, mac])

  // The core may stop before the app shows: the banner says so even then.
  if (!view)
    return (
      <div className="boot">
        <BootWait />
        <CoreDown />
      </div>
    )
  // Dialogs too: connecting a tool from the introduction may open one (on a server).
  if (intro)
    return (
      <>
        <div className="setup-page">
          <CallStage />
          <WaitingForServer />
          <FirstSetup />
        </div>
        <CallRings />
        <Dialogs />
        <Toasts />
        <CoreDown />
      </>
    )
  // Leve has its own ways to the Tuca (Pedidos, Alguém novo): his Completo screen opens as those.
  if (leve)
    return (
      <>
        <LeveApp />
        <Snowfall />
      </>
    )
  if (view.kind === 'tuca')
    return (
      <>
        <Onboarding key={view.byHand ? 'by-hand' : view.making ? 'making' : 'tuca'} build from={view.from} making={view.making} byHand={view.byHand} />
        <Dialogs />
        <Toasts />
        <CoreDown />
      </>
    )


  return (
    <DesktopLayoutProvider value={layout}>
    <div data-density={layout.density} className={`app ${layout.collapsed ? 'is-collapsed' : ''} ${layout.focus ? 'is-focused' : ''} ${layout.peek ? 'is-peeking' : ''} ${navOpen ? 'is-nav-open' : ''}`}>
      {/* On a phone the sidebar is a drawer: this opens it, the shade closes it. */}
      <button className="mobile-nav" aria-label={L('ui.app.openTheMenu')} onClick={() => setNav(true)}>
        <Icon name="menu" size={18} />
      </button>
      <div className="nav-shade" onClick={() => setNav(false)} />
      {layout.peek && <button className="desk-shade" aria-label={L('ui.desktop.collapse')} onClick={layout.hide} />}
      <Sidebar />
      <SidebarResize />
      <main className="main">
        <CallStage />
        <WaitingForServer />
        {view.kind !== 'conversation' && <DesktopCornerControls />}
        {atHome && serves('answerMyEmail', 'updateSettings') && <EmailBanner />}
        {onPostgres() && serves('myEmail') && <MyEmailNotice />}
        {view.kind === 'conversation' && <FirstSetupNotice />}
        <BackToResults />
        <ScreenGuard failed={<ScreenFailed />} screen={view}>
        <Suspense fallback={<div role="status" className="muted small">{L('ui.workspaceManager.loading')}</div>}>
          {view.kind === 'conversation' && <ConversationView key={view.id} id={view.id} />}
          {view.kind === 'agent' && (onPostgres() ? <PostgresAgentPage key={view.id} id={view.id} /> : <AgentPage key={view.id} id={view.id} />)}
          {view.kind === 'new-agent' && <AgentPage key={view.fromMessage ?? 'new'} draft={view.draft} fromMessage={view.fromMessage} />}
          {view.kind === 'approvals' && <ApprovalsPage />}
          {view.kind === 'connectors' && <ConnectorsPage />}
          {view.kind === 'vault' && <VaultPage tab={view.tab} />}
          {/* Conhecimento and Operação: one header with tabs over the page (Hubs.tsx). */}
          {tab && (
            <Hub tab={tab}>
              {tab === 'memory' && <MemoryPage />}
              {tab === 'wiki' && <WikiView />}
              {tab === 'skills' && <SkillsPage {...(view.kind === 'skills' && view.id !== undefined ? { id: view.id } : {})} />}
              {tab === 'documents' && <DocumentsView />}
              {tab === 'routines' && <RoutinesPage {...(view.kind === 'routines' && view.agent !== undefined ? { agent: view.agent } : {})} />}
              {tab === 'report' && <ReportPage />}
              {tab === 'usage' && <UsagePage />}
            </Hub>
          )}
          {view.kind === 'wiki' && !tab && <WikiView />}
          {view.kind === 'org' && <OrgPage />}
          {view.kind === 'board' && (view.team === undefined ? <BoardPage /> : <TeamBoardPage id={view.team} card={view.card} />)}
          {view.kind === 'settings' && serves('updateSettings') && <SettingsPage />}
          {view.kind === 'people' && peoplePageServed() && <PeopleRolesPage />}
          {view.kind === 'search' && <SearchPage view={view} />}
          {view.kind === 'missions' && <MissionsPage />}
          {view.kind === 'app' && <MiniAppPage key={view.id} id={view.id} />}
          {view.kind === 'apps' && <MiniAppsPage />}
          {view.kind === 'store' && <StorePage item={view.item} tab={view.tab} />}
        </Suspense>
        </ScreenGuard>
        {onPostgres() && <JoinedNotice />}
        <div className="desk-hold" />
      </main>
      <CallRings />
      <CoachLayer />
      <AgentCardLayer />
      <Snowfall />
      <Dialogs />
      <InviteDialogs />
      <SharedInviteReady />
      <NameModal />
      {/* Settled with updateSettings: not offered where it doesn't answer (served.ts). */}
      {serves('updateSettings') && <LooksWindow />}
      {serves('setMySeenVersion') && <WhatsNew />}
      {serves('updateSettings') && <UsageInvite />}
      <Panels />
      <Lightbox />
      <ImageMenu />
      {!onPostgres() && <JoinedNotice />}
      <Toasts />
      <CoreDown />
    </div>
    </DesktopLayoutProvider>
  )
}

// Until the workspace arrives, the opening screen (src/shared/boot-screen.ts), never a blank window.
// On a server the page already shows it before the app starts, so it stays, at once and without fading
// in again; on this computer the workspace is there at once, so it waits a moment before showing.
// Past BOOT_SLOW_MS from the page's start, it says it's taking longer than usual: a class on what is already
// there, as in the server's page (src/server/index.ts WEB), so that nothing on it starts over.
function BootWait(): ReactNode {
  const web = !!(window as { __TUCANO_WEB__?: boolean }).__TUCANO_WEB__
  const { icon, name, ownIcon } = useBrand()
  const [shown, setShown] = useState(web)
  const [slow, setSlow] = useState(() => performance.now() >= BOOT_SLOW_MS)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (shown) return
    const t = setTimeout(() => setShown(true), 600)
    return () => clearTimeout(t)
  }, [shown])
  useEffect(() => {
    if (slow) return
    const t = setTimeout(() => setSlow(true), Math.max(0, BOOT_SLOW_MS - performance.now()))
    return () => clearTimeout(t)
  }, [slow])
  // After every render, before it's painted: a new brand draws the screen again, without the class.
  useLayoutEffect(() => {
    if (slow) {
      box.current?.firstElementChild?.classList.add('is-slow')
    }
  })
  if (!shown) return null
  return <div ref={box} dangerouslySetInnerHTML={{ __html: bootScreen({ title: L('ui.app.loadingYourTucano', { product: name }), slow: L('ui.app.takingLongerThanUsual'), icon: ownIcon ? icon : null, fade: !web }) }} />
}
