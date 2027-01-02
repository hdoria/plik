import AsyncStorage from '@react-native-async-storage/async-storage'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Animated, AppState, BackHandler, Easing, Linking, View, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { AiAccountScreen, AiAccountsScreen } from '../screens/AiAccounts'
import { ComputersScreen } from '../screens/Computers'
import { ApprovalsScreen } from '../screens/Approvals'
import { ServerPage } from '../screens/Artifacts'
import { ChatScreen } from '../screens/Chat'
import { ChatsScreen } from '../screens/Chats'
import { ConnectorScreen, ConnectorsScreen } from '../screens/Connectors'
import { AccessGoneBanner } from '../screens/Home'
import { NameSheet } from '../screens/Join'
import { MemoryScreen, UsageScreen } from '../screens/MemoryUsage'
import { MoreScreen } from '../screens/More'
import { OnboardingFlow } from '../screens/Onboarding'
import { PeopleScreen } from '../screens/People'
import { SkillScreen, SkillsScreen } from '../screens/Skills'
import { TextLink } from '../core/TextLink'
import { AgentScreen, RoutinesScreen, TeamScreen } from '../screens/Team'
import { InboxScreen, TodayScreen } from '../screens/Today'
import {
  WikiChangeScreen,
  WikiChangesScreen,
  WikiHistoryScreen,
  WikiPageScreen,
  WikiReviewScreen,
  WikiSchemaScreen,
  WikiSourcesScreen,
} from '../screens/Wiki'
import type { SignInReturn } from '../core/Connections'
import { Pairing } from '../core/Pairing'
import { LocalOpenUrl } from '../ui/Components'
import { Icons } from '../ui/Design'
import { t } from '../ui/L10n'
import { Problem } from '../ui/Problem'
import { Confirm, Empty, Screen, SheetOverlay, useKeyboardHeight } from '../ui/Scaffolds'
import { alpha, useTheme } from '../ui/Theme'
import { useAccountLook } from './Account'
import { useServerBrand } from './Brand'
import { Banner, LineNotice } from './LineNotice'
import { Links } from './Links'
import { type Entry, LocalNav, LocalTabShown, Nav, Route, useNav, useNavState } from './Nav'
import { Notifications, useOpening } from './Notifications'
import { protectedForms } from './Secrets'
import { OpenRoutine } from '../screens/OpenRoutine'
import type { Server } from './Servers'
import { LocalStore, Store, useStore } from './Store'
import { LocalTab } from './Tab'
import { TabBar } from './TabBar'

/**
 * The app, once paired: four tabs on one Tucano, live (Hoje, Conversas, Time, Você). Before
 * anything, once per Tucano, the first minutes with what goes to the AI providers and a yes.
 * (Root.swift)
 */
export function RootView({
  server,
  token,
  switchServer,
  returned = null,
  onReturned = () => {},
}: {
  server: Server
  token: string
  switchServer: () => void
  /** Back from a service's sign-in in the browser (SignInReturn), to be finished once. */
  returned?: SignInReturn | null
  onReturned?: () => void
}) {
  // Here, so the place someone is in survives the words changing (the tabs are drawn again).
  const nav = useRef(new Nav()).current
  const store = useMemo(() => new Store(server, token, nav, protectedForms(server.id)), [server.id, token]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    store.start()
    return () => store.close()
  }, [store])
  useEffect(() => {
    if (returned === null || returned.origin !== Pairing.origin(server.origin)) return
    onReturned()
    store.launch(async () => {
      Links.signInAnswered(returned.state, await store.finishSignIn(returned))
    })
  }, [returned, store]) // eslint-disable-line react-hooks/exhaustive-deps
  const consentKey = `app:ai-consent-${server.id}`
  const [aiConsent, setAiConsent] = useState<boolean | null>(null)
  useEffect(() => {
    let alive = true
    AsyncStorage.getItem(consentKey)
      .then((v) => alive && setAiConsent(v === 'true'))
      .catch(() => alive && setAiConsent(false))
    return () => {
      alive = false
    }
  }, [consentKey])
  const language = useAccountLook(store)
  useServerBrand(store)
  if (aiConsent === null || language === undefined) return null
  return (
    <LocalStore.Provider value={store}>
      {aiConsent ? (
        <Tabs key={language ?? 'phone'} nav={nav} switchServer={switchServer} />
      ) : (
        // The first minutes (Onboarding.kt): ends with the agreement given, then the tabs.
        <OnboardingFlow
          done={() => {
            void AsyncStorage.setItem(consentKey, 'true').catch(() => {})
            setAiConsent(true)
          }}
          leave={switchServer}
        />
      )}
    </LocalStore.Provider>
  )
}

function Tabs({ nav, switchServer }: { nav: Nav; switchServer: () => void }) {
  const store = useStore()
  const T = useTheme()
  const insets = useSafeAreaInsets()
  useNavState(nav)
  const keyboardHeight = useKeyboardHeight()
  const keyboard = keyboardHeight > 0
  const [askName, setAskName] = useState(false)
  const askedName = useRef(false)
  const opening = useOpening()

  // Screens asked for from anywhere (a card that made an agent, a reply's header): each in the tab that waited for it, or else in the open one.
  useEffect(() => {
    const { toOpen } = store
    if (toOpen.length === 0) return
    for (const { tab = nav.tab, message } of toOpen) if (message !== undefined) store.focusMessages.set(tab, message)
    store.toOpen = []
    for (const { route, tab } of toOpen) nav.open(route, tab)
  }, [store.toOpen, store, nav])

  // A tapped notification of this Tucano: its conversation, on Conversas, once the team is in. One of
  // no conversation (a document waiting for approval) opens Hoje, where what needs you is.
  useEffect(() => {
    const o = opening
    if (o === null) return
    if (o.server !== store.server.id || store.phase !== 'live') return
    const c = o.conversation
    if (c === null) {
      Notifications.opening = null
      nav.top(0)
      nav.tab = 0
      return
    }
    let alive = true
    void (async () => {
      if (store.conversation(c) === null) await store.reload()
      if (alive && o.thread && !store.messageById(o.thread)) await store.loadOlder(c, o.thread)
      if (!alive) return
      Notifications.opening = null
      const thread = o.thread && store.messageById(o.thread)?.conversationId === c ? o.thread : null
      store.focusMessages.delete(1) // a message found there that nobody went to see: the notice opens at the end
      store.openForNotice(c, thread)
      nav.tab = 1
      if (store.conversation(c) !== null) nav.only(thread !== null ? Route.Thread(c, thread) : Route.Chat(c), 1)
    })()
    return () => {
      alive = false
    }
  }, [opening, store.phase, store, nav])

  // Development only: a problem to show and a notification tapped, a few seconds in.
  useEffect(() => {
    if (!__DEV__) return
    const timers: ReturnType<typeof setTimeout>[] = []
    const p = Links.debugProblem
    if (p) {
      Links.debugProblem = null
      timers.push(setTimeout(() => (store.problem = p), 4000))
    }
    const name = Links.debugNotify
    if (name) {
      Links.debugNotify = null
      timers.push(
        setTimeout(() => {
          const c = store.conversations.find((x) => store.title(x).toLowerCase().includes(name.toLowerCase()))
          if (c) Notifications.opening = { server: store.server.id, conversation: c.id }
        }, 6000),
      )
    }
    return () => timers.forEach(clearTimeout)
  }, [store])

  // A server's owner, the first time: their name, before the team needs it.
  useEffect(() => {
    if (store.needsName && !askedName.current) {
      askedName.current = true
      setAskName(true)
    }
  }, [store.needsName])

  // The app away and back: the line checked, the conversation on screen read again.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        store.resume()
      } else if (state === 'background') {
        store.pause()
      }
    })
    return () => sub.remove()
  }, [store])

  // Android's back: a screen back in the tab, else to Hoje, else out of the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (nav.current.length > 0) return nav.back()
      if (nav.tab !== 0) {
        nav.tab = 0
        return true
      }
      return false
    })
    return () => sub.remove()
  }, [nav])

  const openUrl = useCallback(
    (url: string) => {
      const to = TextLink.decide(url, store.server.origin)
      switch (to.kind) {
        case 'wiki': nav.open(Route.Wiki(to.title)); break
        case 'chat': if (store.conversation(to.id) !== null) nav.open(Route.Chat(to.id)); break
        case 'agent': if (store.agent(to.id) !== null) nav.open(Route.Agent(to.id)); break
        case 'server': store.page = url; break
        case 'outside': void Linking.openURL(url).catch(() => {}); break
        case 'refuse': break
      }
    },
    [store, nav],
  )

  const Overlay = useMemo(() => () => <ProblemBanner store={store} />, [store])
  const top = nav.current[nav.current.length - 1]
  // The app's own bar: on every screen but a conversation (its composer sits there), and away while typing.
  const showBar = !keyboard && !Route.isConversation(top?.route)
  // Hoje has the field for the team there.
  const area = top === undefined ? null : Route.area(top.route)
  const ownBottom = top === undefined
    ? nav.tab === 0
    : Route.hasOwnBottom(top.route) && (area === null || store.has(area))

  return (
    <LocalNav.Provider value={nav}>
      <LocalOpenUrl.Provider value={openUrl}>
        <SheetOverlay.Provider value={Overlay}>
          <View style={{ flex: 1, backgroundColor: T.bg, paddingBottom: ownBottom ? 0 : keyboardHeight }}>
            <View style={{ flex: 1 }}>
              {[0, 1, 2, 3].map((tab) => (
                <TabStack key={tab} tab={tab} nav={nav} switchServer={switchServer} keyboardShown={keyboard} />
              ))}
              {!ownBottom && !keyboard ? <LineNotice edge="bottom" /> : null}
            </View>
            {!ownBottom && keyboard ? <LineNotice /> : null}
            {showBar ? (
              <View style={{ paddingTop: 6, paddingBottom: 6 + insets.bottom, backgroundColor: alpha(T.bg, 0.92) }}>
                <TabBar store={store} tab={nav.tab} select={(i) => (nav.tab = i)} reselect={(i) => nav.top(i)} />
              </View>
            ) : null}
            <View style={{ position: 'absolute', top: insets.top, left: 0, right: 0, alignItems: 'center' }} pointerEvents="box-none">
              {store.phase === 'signedOut' ? <AccessGoneBanner server={store.server} reconnect={switchServer} /> : null}
              {store.notice !== null ? <NoticeBanner store={store} notice={store.notice} /> : null}
            </View>
            {/* Above everything here; each sheet draws it above itself too (SheetOverlay). */}
            <ProblemBanner store={store} />
            <EarlierCreation />
          </View>
          {store.page !== null ? <ServerPage url={store.page} onDismiss={() => (store.page = null)} /> : null}
          {askName ? <NameSheet onDismiss={() => setAskName(false)} /> : null}
        </SheetOverlay.Provider>
      </LocalOpenUrl.Provider>
    </LocalNav.Provider>
  )
}

/** One tab: its first screen and the screens pushed on it, all kept alive, only the top one shown. */
function TabStack({ tab, nav, switchServer, keyboardShown }: { tab: number; nav: Nav; switchServer: () => void; keyboardShown: boolean }) {
  const stack = nav.stacks[tab]
  const tabShown = nav.tab === tab
  const topId = stack.length > 0 ? stack[stack.length - 1].id : 0
  const first = (() => {
    switch (tab) {
      case 0:
        return (
          <TodayScreen
            openConversation={(c: string) => {
              nav.tab = 0
              nav.open(Route.Chat(c), 0)
            }}
          />
        )
      case 1:
        return <ChatsScreen />
      case 2:
        return <TeamScreen keyboardShown={keyboardShown} />
      default:
        return <MoreScreen switchServer={switchServer} />
    }
  })()
  return (
    <LocalTab.Provider value={tab}>
      <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, display: tabShown ? 'flex' : 'none' }}>
        <Layer shown={tabShown && topId === 0} animate={false}>
          {first}
        </Layer>
        {stack.map((e) => (
          <Layer key={e.id} shown={tabShown && e.id === topId} animate>
            <Destination entry={e} />
          </Layer>
        ))}
      </View>
    </LocalTab.Provider>
  )
}

/**
 * A screen in a stack: hidden (but alive) when another is over it; a new one slides in from the side. One that opened in a
 * tab not shown is drawn once the person gets there: before, it has no room to find its place in, and nobody reads it.
 */
function Layer({ shown, animate, children }: { shown: boolean; animate: boolean; children: ReactNode }) {
  const T = useTheme()
  const { width } = useWindowDimensions()
  const x = useRef(new Animated.Value(animate ? width : 0)).current
  const seen = useRef(!animate)
  if (shown) seen.current = true
  useEffect(() => {
    if (!animate) return
    Animated.timing(x, { toValue: 0, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start()
  }, [animate, x])
  return (
    <LocalTabShown.Provider value={shown}>
      <Animated.View
        style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: T.bg, display: shown ? 'flex' : 'none', transform: [{ translateX: x }] }}
      >
        {seen.current ? children : null}
      </Animated.View>
    </LocalTabShown.Provider>
  )
}

/** Where a screen of an area this server doesn't have would be: a link in a conversation still leads to it. */
function NotServed() {
  const nav = useNav()
  return (
    <Screen title="" onBack={() => nav.back()}>
      <Empty title={t('Isso ainda não está disponível neste servidor.')} icon={Icons.Info} />
    </Screen>
  )
}

/** The screen a route opens, in a tab's stack. */
function Destination({ entry }: { entry: Entry }) {
  const store = useStore()
  const route = entry.route
  const area = Route.area(route)
  if (area !== null && !store.has(area)) return <NotServed />
  switch (route.kind) {
    case 'chat': return <ChatScreen conversationId={route.id} threadRootId={null} />
    case 'thread': return <ChatScreen conversationId={route.conversationId} threadRootId={route.rootId} />
    case 'agent': return <AgentScreen agentId={route.id} />
    case 'wiki': return <WikiPageScreen title={route.title} />
    case 'routines': return <RoutinesScreen />
    case 'memory': return <MemoryScreen />
    case 'approvals': return <ApprovalsScreen />
    case 'approval': return <ApprovalsScreen only={route} />
    case 'connectors': return <ConnectorsScreen />
    case 'connector': return <ConnectorScreen id={route.id} />
    case 'wikiChanges': return <WikiChangesScreen />
    case 'wikiChange': return <WikiChangeScreen id={route.id} waiting={route.waiting} />
    case 'skills': return <SkillsScreen />
    case 'skill': return <SkillScreen id={route.id} />
    case 'inbox': return <InboxScreen />
    case 'usage': return <UsageScreen />
    case 'wikiReview': return <WikiReviewScreen />
    case 'aiAccounts': return <AiAccountsScreen />
    case 'aiAccount': return <AiAccountScreen id={route.id} />
    case 'people': return <PeopleScreen />
    case 'wikiSources': return <WikiSourcesScreen />
    case 'wikiSchema': return <WikiSchemaScreen />
    case 'wikiHistory': return <WikiHistoryScreen title={route.title} />
    case 'computers': return <ComputersScreen />
  }
}

function NoticeBanner({ store, notice }: { store: Store; notice: string }) {
  const T = useTheme()
  useEffect(() => {
    const timer = setTimeout(() => {
      if (store.notice === notice) store.notice = null
    }, 3000)
    return () => clearTimeout(timer)
  }, [store, notice])
  return <Banner text={notice} icon={Icons.CheckCircle} color={T.good} />
}

/** What didn't go through, said above everything, sheets included. */
function ProblemBanner({ store }: { store: Store }) {
  const p = useStoreProblem(store)
  if (p === null) return null
  return <Problem text={p} onGone={() => { if (store.problem === p) store.problem = null }} />
}

/** The problem, followed even where the store isn't (a sheet's own window). */
function useStoreProblem(store: Store): string | null {
  const [p, setP] = useState(store.problem)
  useEffect(() => store.subscribe(() => setP(store.problem)), [store])
  return p
}


function EarlierCreation() {
  const store = useStore()
  const nav = useNav()
  const [opening, setOpening] = useState<string | null>(null)
  const first = store.formDrafts.notices[0]
  const routine = store.routines.find(r => r.id === opening)
  if (routine && store.canEdit(routine)) return <OpenRoutine routine={routine} onDismiss={() => setOpening(null)} />
  if (!first || store.phase !== 'live') return null
  return <Confirm
    title={first.kind === 'routine' ? t('A primeira rotina também foi criada.') : t('A primeira skill também foi criada.')}
    action={t('Abrir')}
    cancel={t('Fechar')}
    onDismiss={() => store.formDrafts.dismiss(first)}
    onConfirm={() => {
      if (first.kind === 'skill' && store.isAdmin && store.library.find(first.id)) nav.open(Route.Skill(first.id))
      if (first.kind === 'routine') setOpening(first.id)
    }}
  />
}
