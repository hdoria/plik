import SwiftUI
import TucanoCore
import UIKit

private let blackKey = "appearance-black"

/// The app, once paired: four tabs on one Tucano, live (Hoje, Conversas, Time, Você).
struct RootView: View {
    let server: Server
    @State private var store: Store
    @State private var tab = 0
    @State private var paths: [[Route]] = [[], [], [], []]
    @State private var navigation = NavigationDrain()
    @State private var screenChanges = [0, 0, 0, 0] // each time another screen of a tab may be under the finger is one more (Standing.swift)
    @Environment(\.screenChanges) private var covers // and each time of what covers all the app (Home.swift)
    @State private var scenePausedAt: Date?
    @State private var keyboard = false
    @State private var bottomSafe: CGFloat = 34
    @State private var openFromToday: String?
    @State private var askName = false
    @State private var askedName = false // once per opening: "Agora não" means later
    @Environment(\.scenePhase) private var scene
    @AppStorage("appearance") private var appearance = "system" // the account's theme as this phone draws it: system, light, dark, oled
    @AppStorage(blackKey) private var black = false // dark is black on this phone, for a screen that saves by it
    @AppStorage private var aiConsent: Bool // this person said yes to what goes to the AI providers, for this Tucano
    var switchServer: () -> Void
    @Binding private var returned: SignInReturn? // back from a service's sign-in in the browser, to be finished once

    init(server: Server, token: String, returned: Binding<SignInReturn?>, switchServer: @escaping () -> Void) {
        self.server = server
        _store = State(initialValue: Store(server: server, token: token))
        // Before the account had a theme, black was one of this phone's looks.
        let kept = UserDefaults.standard
        if kept.object(forKey: blackKey) == nil { kept.set(kept.string(forKey: "appearance") == "oled", forKey: blackKey) }
        _aiConsent = AppStorage(wrappedValue: false, "ai-consent-\(server.id.uuidString)")
        self.switchServer = switchServer
        _returned = returned
    }

    // Before anything, once per Tucano: the first minutes, with what goes to the AI providers and a
    // yes (App Store 5.1.2). In place of the tabs, not over them: a cover asked for while this view
    // arrives (just paired) gets dropped. The store connects so the steps know who you are and the
    // team; nothing goes to the AI before the yes.
    var body: some View {
        opened
            .onChange(of: returned, initial: true) { finishSignIn() }
            .environment(\.locale, Spoken.shared.locale)
            // The person's own theme and language, wherever they changed them. The language is the one the server confirmed.
            .onChange(of: store.loaded ? store.look(black: black) : nil, initial: true) { _, look in
                if let look { appearance = look.rawValue }
            }
            .onAppear {
                Spoken.shared.remember(server.id)
                BrandNames.shared.opened(server.id)
            }
            .onChange(of: account, initial: true) { _, account in
                if account.known { Spoken.shared.follow(account.language, on: server.id) }
            }
            // Each time the line comes up: the company may have changed it. Coming in doesn't wait.
            .onChange(of: store.phase == .live, initial: true) { _, live in
                if live { Task { await BrandNames.shared.renew(server) } }
            }
            .onDisappear {
                store.stop()
                Spoken.shared.leave(server.id)
                BrandNames.shared.left(server.id)
            }
    }

    private func finishSignIn() {
        guard let back = returned, store.finishes(back) else { return }
        returned = nil
        Task { await store.finishSignIn(back) }
    }

    private struct Account: Equatable {
        var known: Bool
        var language: AppLanguage?
    }
    private var account: Account {
        store.phase == .signedOut ? Account(known: true) : Account(known: store.loaded, language: store.settings.language.flatMap(AppLanguage.init(rawValue:)))
    }

    @ViewBuilder private var opened: some View {
        if aiConsent {
            tabs
        } else {
            // The first minutes (Onboarding.swift): ends with the agreement given, then the tabs.
            OnboardingFlow(done: { withAnimation { aiConsent = true } }, leave: switchServer)
                .environment(store)
                .onAppear { store.start() }
            #if DEBUG
                .onAppear { if ProcessInfo.processInfo.environment["TUCANO_AI_OK"] != nil { aiConsent = true } }
            #endif
        }
    }

    /// A tapped notification: its conversation, on Conversas, over anything that was open. One not
    /// here yet (a new channel) waits for the next snapshot; one that's gone opens Conversas.
    private func openTapped() {
        guard let o = PushCenter.shared.opening, o.server == server.id.uuidString, store.phase == .live else { return }
        PushCenter.shared.opening = nil
        closeCovers()
        guard let c = o.conversation else { paths[0] = []; tab = 0; return }
        tab = 1
        Task {
            if store.conversation(c) == nil { await store.reload() }
            guard store.conversation(c) != nil else { paths[1] = []; return }
            store.focusMessages[1] = nil // a message found there that nobody went to see: the notice opens at the end
            store.openForNotice(c, thread: o.thread)
            paths[1] = [.chat(c)]
            if let thread = o.thread {
                if store.messageById(thread) == nil { await store.loadOlder(c, through: thread) }
                guard paths[1] == [.chat(c)] else { return }
                if store.messageById(thread)?.conversationId == c { paths[1].append(.thread(c, thread)) }
                else { store.openForNotice(c, thread: nil) }
            }
        }
    }

    private var presented: UIViewController? {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        return scene?.windows.first { $0.isKeyWindow }?.rootViewController?.presentedViewController
    }

    /// Whatever sheet or cover is up, closed: what comes next has to be seen.
    private func closeCovers() {
        presented?.presentingViewController?.dismiss(animated: false)
    }

    private func canOpenScreens(in visit: Int) -> Bool {
        !Task.isCancelled && !store.stopped && store.phase != .signedOut && store.sessionVisit == visit
    }

    /// A screen pushed while a sheet goes away is dropped by SwiftUI: wait for it to be gone, and
    /// close one that stays (the screen was asked for from inside it), unless the screen opens in a
    /// tab that isn't shown: what is up then is something else, that the person opened since.
    private func clearOfSheets(for i: Int, visit: Int) async {
        for _ in 0..<12 where presented != nil {
            guard canOpenScreens(in: visit) else { return }
            try? await Task.sleep(nanoseconds: 60_000_000)
        }
        guard canOpenScreens(in: visit) else { return }
        if presented != nil, i == tab {
            closeCovers()
            try? await Task.sleep(nanoseconds: 350_000_000)
        }
    }

    /// A screen, on a tab: one already in its stack is gone back to, not opened twice (agent →
    /// conversation → agent… stays two deep).
    private func open(_ r: Route, in i: Int) {
        if let k = paths[i].lastIndex(of: r) { paths[i].removeSubrange((k + 1)...) } else { paths[i].append(r) }
    }

    /// What was asked for from anywhere, each with its tab: the one that waited for it, or else the one shown now.
    private func takeToOpen() -> [(tab: Int, screen: Store.ToOpen, visit: Int)] {
        let visit = store.sessionVisit
        guard canOpenScreens(in: visit) else { return [] }
        let screens = store.toOpen.map { ($0.tab ?? tab, $0, visit) }
        if !screens.isEmpty { store.toOpen = [] }
        return screens
    }

    private func open(_ screen: Store.ToOpen, in i: Int) {
        if let message = screen.message { store.focusMessages[i] = message }
        open(screen.route, in: i)
    }

    private func openQueuedScreens() async {
        await navigation.run(take: takeToOpen, open: { item in
            guard canOpenScreens(in: item.visit) else { return false }
            await clearOfSheets(for: item.tab, visit: item.visit)
            guard canOpenScreens(in: item.visit) else { return false }
            open(item.screen, in: item.tab)
            return true
        })
    }

    private var tabs: some View {
        // The four places, each its own navigation, all kept alive (where you were stays) and only
        // the current one shown. Not a TabView: on iOS 26 its hidden bar still takes the touches
        // meant for the app's own bar, which floats in the same place.
        ZStack {
            place(0) { stack(0) { TodayScreen(openConversation: $openFromToday) } }
            place(1) { stack(1) { ChatsScreen().lineNotice(at: .bottom) } }
            place(2) { stack(2) { TeamScreen().lineNotice(at: .bottom) } }
            place(3) { stack(3) { MoreScreen(switchServer: switchServer).lineNotice(at: .bottom) } }
        }
        .tint(Theme.tint)
        .environment(store)
        .background { GeometryReader { g in Color.clear.onAppear { bottomSafe = g.safeAreaInsets.bottom }.onChange(of: g.safeAreaInsets.bottom) { bottomSafe = $1 } }.ignoresSafeArea(.keyboard) }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboard = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboard = false }
        .overlay(alignment: .top) { if store.phase == .signedOut { AccessGoneBanner(server: store.server, reconnect: switchServer) } }
        .overlay(alignment: .top) {
            if let n = store.notice {
                Label(n, systemImage: "checkmark.circle.fill").font(.footnote.weight(.semibold)).foregroundStyle(Theme.good)
                    .padding(.horizontal, 14).padding(.vertical, 8).background(.regularMaterial, in: Capsule()).padding(.top, 4)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .task { try? await Task.sleep(nanoseconds: 3_000_000_000); withAnimation { store.notice = nil } }
            }
        }
        .animation(.spring(duration: 0.35), value: store.notice)
        // A server's owner, the first time: their name, before the team (and the agents) need it.
        .onChange(of: store.needsName) { if store.needsName && !askedName { askedName = true; askName = true } }
        .sheet(isPresented: $askName) { NameSheet().environment(store) } // presented outside the tabs, where the store is set
        .onChange(of: paths, initial: true) { store.openInTabs = paths.conversations(\.conversation) }
        // A tapped notification of this Tucano: its conversation opens (once the team is in).
        .task(id: PushCenter.shared.opening.map { "\($0.server)|\($0.conversation ?? "")" }) { openTapped() }
        .onChange(of: store.phase, initial: true) {
            if store.phase == .live {
                PushCenter.shared.liveServer = server.id.uuidString
                openTapped()
            } else if PushCenter.shared.liveServer == server.id.uuidString {
                PushCenter.shared.liveServer = nil
            }
        }
        // The token can come after the first load (Apple answers when it does).
        .onChange(of: PushCenter.shared.token) { store.registerPush() }
        .onChange(of: store.toOpen) {
            if !store.toOpen.isEmpty { Task { await openQueuedScreens() } }
        }
        // A screen asked for just before the tabs came (the last onboarding step opening the Tuca).
        .task { await openQueuedScreens() }
        .onChange(of: openFromToday) {
            guard let c = openFromToday else { return }
            openFromToday = nil
            let visit = store.sessionVisit
            // It may have waited for the server first: whoever is in another tab by now stays there.
            Task {
                await clearOfSheets(for: 0, visit: visit)
                guard canOpenScreens(in: visit) else { return }
                open(.chat(c), in: 0)
            }
        }
        .onAppear {
            store.start()
            #if DEBUG
            // Development only: a tab, and a conversation by name, to look at each screen in the simulator.
            let env = ProcessInfo.processInfo.environment
            if let t = env["TUCANO_TAB"].flatMap(Int.init) { tab = min(max(t, 0), 3) } // 0 Hoje, 1 Conversas, 2 Time, 3 Você
            if let a = env["TUCANO_THEME"] { appearance = a }
            if let name = env["TUCANO_CHAT"] {
                Task {
                    for _ in 0..<50 where store.conversations.isEmpty { try? await Task.sleep(nanoseconds: 200_000_000) }
                    if let c = store.conversations.first(where: { store.title(of: $0).localizedCaseInsensitiveContains(name) }) { paths[tab].append(Route.chat(c.id)) }
                }
            }
            if let name = env["TUCANO_AGENT"] {
                Task {
                    for _ in 0..<50 where store.agents.isEmpty { try? await Task.sleep(nanoseconds: 200_000_000) }
                    if let a = store.agents.first(where: { $0.name.localizedCaseInsensitiveContains(name) }) { paths[tab].append(Route.agent(a.id)) }
                }
            }
            if let title = env["TUCANO_WIKI"] { paths[tab].append(Route.wiki(title)) }
            let routes: [String: Route] = ["skills": .skills, "wikiChanges": .wikiChanges, "connectors": .connectors, "routines": .routines, "usage": .usage, "memory": .memory, "aiAccounts": .aiAccounts, "wikiSources": .wikiSources, "people": .people]
            if let r = env["TUCANO_ROUTE"].flatMap({ routes[$0] }) { paths[tab].append(r) }
            // A problem to show (the banner over sheets), and a notification tapped, after a few seconds.
            if let p = env["TUCANO_PROBLEM"] { Task { try? await Task.sleep(nanoseconds: 4_000_000_000); store.problem = p } }
            if let name = env["TUCANO_NOTIFY"] {
                Task {
                    try? await Task.sleep(nanoseconds: 6_000_000_000)
                    if let c = store.conversations.first(where: { store.title(of: $0).localizedCaseInsensitiveContains(name) }) {
                        PushCenter.shared.opening = (server.id.uuidString, c.id, nil)
                    }
                }
            }
            #endif
        }
        .onChange(of: scene) {
            switch scene {
            case .active:
                PushCenter.shared.start()
                store.registerPush()
                store.resume()
            case .background: store.pause()
            default: break
            }
        }
        .sheet(item: Binding(get: { store.page }, set: { store.page = $0 })) { url in ServerPage(url: url).environment(store) }
        // Above everything, sheets included: a banner in a window of its own (Overlay.swift).
        .background { ProblemWindow(store: store) }
        .onChange(of: appearance, initial: true) { _, value in Theme.appearance.oled = value == "oled" }
        .preferredColorScheme(appearance == "dark" || appearance == "oled" ? .dark : appearance == "light" ? .light : nil)
    }

    private func place<Content: View>(_ i: Int, @ViewBuilder content: () -> Content) -> some View {
        content()
            .environment(\.tab, i)
            .environment(\.tabShown, tab == i)
            .environment(\.screenChanges, ScreenChanges(count: covers.count + screenChanges[i], inTab: $screenChanges[i]))
            .opacity(tab == i ? 1 : 0)
            .allowsHitTesting(tab == i)
            .accessibilityHidden(tab != i)
            .zIndex(tab == i ? 1 : 0)
    }

    private func stack<Content: View>(_ i: Int, @ViewBuilder content: () -> Content) -> some View {
        NavigationStack(path: $paths[i]) {
            content()
                // The app's own bar (TabBar.swift), floating at the bottom of each place's first screen,
                // part of its layout so lists end above it and it gets its own touches (an overlay
                // over a List loses them to the rows under it). Away on pushed screens (a
                // conversation's composer sits there) and while typing.
                .safeAreaInset(edge: .bottom, spacing: 0) { bar(shown: !keyboard) }
                .countsAsScreen()
                .navigationDestination(for: Route.self) { route in
                    // On pushed screens too, so another tab (or this one's top) is a tap away, from
                    // anywhere; not on a conversation, where the composer sits.
                    destination(route)
                        .safeAreaInset(edge: .bottom, spacing: 0) { bar(shown: !keyboard && !route.isConversation) }
                        .countsAsScreen()
                }
        }
        // [[Wiki]] links, in a reply or a page, open that page in this tab.
        .environment(\.openURL, OpenURLAction { url in
            switch TextLink.decide(url, server: store.server.origin) {
            case .wiki(let title): open(.wiki(title), in: i)
            case .chat(let id): if store.conversation(id) != nil { open(.chat(id), in: i) }
            case .agent(let id): if store.agent(id) != nil { open(.agent(id), in: i) }
            case .server: store.page = url
            case .outside: return .systemAction
            case .refuse: return .discarded
            }
            return .handled
        })
        // What a screen shows is gone: out of the tab it is in, and every other screen stays where it is.
        .environment(\.closeRoute, CloseRoute(paths: $paths))
    }

    /// The app's own bar (TabBar.swift), part of each screen's layout so lists end above it and it
    /// gets its own touches (an overlay over a List loses them to the rows under it). The tab you're
    /// in, tapped again: back to its top.
    @ViewBuilder private func bar(shown: Bool) -> some View {
        if shown {
            TabBar(tab: $tab) { t in paths[t] = [] }
                .padding(.top, 6).padding(.bottom, bottomSafe > 0 ? 0 : 10)
                .background(alignment: .bottom) {
                    LinearGradient(colors: [Theme.bg.opacity(0), Theme.bg.opacity(0.92)], startPoint: .top, endPoint: .bottom)
                        .padding(.top, -18).ignoresSafeArea(edges: .bottom).allowsHitTesting(false)
                }
        }
    }

    @ViewBuilder private func destination(_ route: Route) -> some View {
        if let area = route.area, !store.has(area) {
            NotServed().lineNotice(at: .bottom)
        } else {
            screen(route).lineNotice(at: route.hasOwnBottom ? nil : .bottom)
        }
    }

    @ViewBuilder private func screen(_ route: Route) -> some View {
        switch route {
        case .chat(let id): ChatScreen(conversationId: id)
        case .thread(let id, let root): ChatScreen(conversationId: id, threadRootId: root)
        case .agent(let id): AgentScreen(agentId: id)
        case .wiki(let title): WikiPageScreen(title: title)
        case .routines: RoutinesScreen()
        case .memory: MemoryScreen()
        case .approvals: ApprovalsScreen()
        case .approval(let conversationId, let requestId): ApprovalsScreen(only: (conversationId, requestId))
        case .connectors: ConnectorsScreen()
        case .connector(let id): ConnectorScreen(id: id)
        case .wikiChanges: WikiChangesScreen()
        case .wikiChange(let id, let waiting): WikiChangeScreen(id: id, waiting: waiting)
        case .skills: SkillsScreen()
        case .skill(let id): SkillScreen(id: id)
        case .inbox: InboxScreen()
        case .usage: UsageScreen()
        case .wikiReview: WikiReviewScreen()
        case .aiAccounts: AiAccountsScreen()
        case .aiAccount(let id): AiAccountScreen(id: id)
        case .people: PeopleScreen()
        case .computers: ComputersScreen()
        case .wikiSources: WikiSourcesScreen()
        case .wikiSchema: WikiSchemaScreen()
        case .wikiHistory(let t): WikiHistoryScreen(title: t)
        }
    }
}

/// Where a screen of an area this server doesn't have would be: a link in a conversation still leads to it.
private struct NotServed: View {
    var body: some View {
        ContentUnavailableView("Isso ainda não está disponível neste servidor.", systemImage: "info.circle")
            .frame(maxWidth: .infinity, maxHeight: .infinity).background(Theme.bg)
    }
}

private extension AppLanguage {
    /// In its own words.
    var name: String { self == .pt ? "Português" : "English" }
}

/// You: who you are on this Tucano, and the rest of it (people, routines, memory, skills, approvals,
/// the admins' connectors, your look and language, help, the servers).
struct MoreScreen: View {
    @Environment(Store.self) private var store
    let switchServer: () -> Void
    @State private var full = false
    @State private var diagnostics = false
    @State private var editingMe = false
    @State private var unopened: String? // where a line of help leads, when no app on the phone opened it
    @AppStorage("appearance") private var appearance = "system"
    @AppStorage(blackKey) private var black = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                Text("Você").titleStyle(.screen).foregroundStyle(Theme.text).frame(minHeight: 44).accessibilityAddTraits(.isHeader)
                if store.me == nil { header } else {
                    Button { editingMe = true } label: { header }.buttonStyle(.plain).accessibilityHint("Seu perfil")
                }
                if store.you != nil {
                    group {
                        link(.people, String(localized: "Pessoas"), "person.2.fill", store.isShared ? "\(store.people.count)" : String(localized: "só você"))
                    }
                }
                group {
                    if store.has(.routines) { link(.routines, String(localized: "Rotinas"), "clock.arrow.circlepath", String(localized: "\(store.routines.filter(\.enabled).count) ligadas")) }
                    if store.has(.memory) { link(.memory, String(localized: "Memória"), "brain.head.profile", "\(store.memories.filter { $0.state == "active" }.count)") }
                    if store.has(.skills) { link(.skills, String(localized: "Skills"), "wand.and.stars", "\(store.library.active.count)") }
                    let approvals = store.proposals().count
                    link(.approvals, String(localized: "Aprovações"), "checkmark.shield.fill", approvals == 0 ? "" : String(localized: "\(approvals) esperando"))
                    // From when they ran the installation: only there does anyone connect one.
                    if store.aiReach == .own, let mine = store.ai?.accounts, !mine.isEmpty { link(.aiAccounts, String(localized: "Suas assinaturas"), "sparkles", "\(mine.count)") }
                }
                // The Tucano itself (its connectors, settings, the wiki's decisions) is the admins'.
                if store.isAdmin {
                    VStack(alignment: .leading, spacing: 8) {
                        GroupLabel(text: BrandNames.shared.name).padding(.horizontal, 6)
                        group {
                            if store.managesConnections {
                                link(.connectors, String(localized: "Conectores"), "puzzlepiece.extension.fill", store.connections.map { "\($0.list.count)" } ?? "")
                            }
                            if store.aiReach == .installation {
                                link(.aiAccounts, String(localized: "Contas de IA"), "sparkles", store.ai.map { "\($0.accounts.count + $0.keys.count)" } ?? "")
                            }
                            if store.has(.wiki) { link(.wikiChanges, String(localized: "Mudanças na wiki"), "tray.full.fill", "") }
                            if store.managesComputers { link(.computers, String(localized: "Computador dos agentes"), "desktopcomputer", "") }
                            link(.usage, String(localized: "Uso"), "chart.bar.fill", "")
                        }
                        if store.serves("pauseAgents") {
                            group {
                                Toggle(isOn: Binding(get: { store.paused }, set: { on in Task { await store.setPaused(on) } })) {
                                    HStack(spacing: 14) {
                                        IconTile(systemImage: "pause.circle.fill", tint: Theme.warn, fill: Theme.accentSoft, size: 34)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text("Pausar tudo").textStyle(.message, .medium).foregroundStyle(Theme.text)
                                            Text("Nenhum agente começa a trabalhar, nenhuma rotina roda.").textStyle(.note).foregroundStyle(Theme.text3)
                                                .fixedSize(horizontal: false, vertical: true)
                                        }
                                    }
                                }
                                .tint(Theme.good)
                                .padding(.horizontal, 14).padding(.vertical, 8)
                            }
                        }
                    }
                }
                if store.serves("setMyTheme") || store.serves("setMyLanguage") {
                    VStack(alignment: .leading, spacing: 8) {
                        GroupLabel(text: String(localized: "Preferências")).padding(.horizontal, 6)
                        group {
                            if store.serves("setMyTheme") {
                                Menu {
                                    Picker(selection: Binding(get: { appearance }, set: pick)) {
                                        Text("Igual ao iPhone").tag("system")
                                        Text("Claro").tag("light")
                                        Text("Escuro").tag("dark")
                                        Text("Preto OLED").tag("oled")
                                    } label: { EmptyView() }
                                } label: {
                                    row(String(localized: "Aparência"), "circle.lefthalf.filled", appearanceName, trailing: "chevron.up.chevron.down")
                                }
                            }
                            if store.serves("setMyLanguage") {
                                Menu {
                                    Picker(selection: Binding(get: { store.language ?? "" }, set: { code in Task { await store.setLanguage(code) } })) {
                                        ForEach(AppLanguage.allCases, id: \.self) { Text(verbatim: $0.name).tag($0.rawValue) }
                                    } label: { EmptyView() }
                                } label: {
                                    // One picked on the page that the app has no words in still shows as the one picked.
                                    row(String(localized: "Idioma"), "globe", store.language.map { AppLanguage(rawValue: $0)?.name ?? $0.uppercased() } ?? "", trailing: "chevron.up.chevron.down")
                                }
                            }
                        }
                        footnote("Valem em todos os seus aparelhos e na página. O Preto OLED é só deste aparelho.")
                    }
                }
                if store.serves("setPush") {
                    VStack(alignment: .leading, spacing: 8) {
                        GroupLabel(text: String(localized: "Este iPhone")).padding(.horizontal, 6)
                        group {
                            Button { diagnostics = true } label: {
                                row(String(localized: "Notificações"), "bell", store.pushReady ? String(localized: "Registrado") : String(localized: "Sem registro"), trailing: "chevron.right")
                            }.sheet(isPresented: $diagnostics) { PushDetails() }
                        }
                    }
                }
                whoAnswers
                VStack(alignment: .leading, spacing: 8) {
                    group {
                        Button { full = true } label: { row(String(localized: "Página completa"), "macwindow", "", trailing: "chevron.right") }
                        Button(action: switchServer) { row(String(localized: "Trocar de espaço"), "square.stack.fill", "", trailing: "chevron.right") }
                    }
                    footnote("A página completa é a tela do seu servidor, como no computador.")
                }
            }
            .padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 28)
        }
        .background(Theme.bg)
        // Only the list says whether there is a link to it here.
        .onAppear { if store.aiUnread { Task { await store.readAi() } } }
        .navigationTitle("Você")
        .toolbar(.hidden, for: .navigationBar)
        .sheet(isPresented: $editingMe) { NameSheet() }
        .fullScreenCover(isPresented: $full) {
            NavigationStack {
                FullTucano(server: store.server) { full = false }
            }
        }
    }

    /// Who you are here: your face, your name, your role, and which Tucano (live or not).
    private var header: some View {
        HStack(spacing: 16) {
            if let me = store.me {
                PersonFace(person: me, size: 64)
            } else {
                Image("ProductMark").resizable().frame(width: 64, height: 64).clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(store.me?.name.ifEmpty(String(localized: "Você")) ?? store.settings.workspaceName.ifEmpty(BrandNames.shared.name))
                    .titleStyle(.person).foregroundStyle(Theme.text).lines(2)
                if let me = store.me {
                    Text([role(me.role), me.about.isEmpty ? nil : me.about].compactMap { $0 }.joined(separator: " · "))
                        .textStyle(.body).foregroundStyle(Theme.text2).lines(2)
                }
                HStack(spacing: 6) {
                    Circle().fill(store.phase == .live ? Theme.good : Theme.warn).frame(width: 8, height: 8)
                    if let company = UIImage(dataURL: store.settings.workspacePicture) {
                        Image(uiImage: company).resizable().scaledToFill().frame(width: 20, height: 20).clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous)).accessibilityHidden(true)
                    }
                    Text(tucanoLine).textStyle(.detail, .semibold).foregroundStyle(Theme.text3).lines(1)
                }
                .accessibilityElement(children: .combine)
            }
            Spacer(minLength: 0)
            if store.me != nil { Image(systemName: "chevron.right").symbol(13, .bold).foregroundStyle(Theme.text3).accessibilityHidden(true) }
        }
        .padding(18)
        .background(Theme.panel, in: RoundedRectangle(cornerRadius: 30, style: .continuous))
    }

    /// The Tucano's name, and the server's when it says something else.
    private var tucanoLine: String {
        let name = store.settings.workspaceName.ifEmpty(BrandNames.shared.name)
        if store.me == nil { return store.server.name.ifEmpty(name) } // the title already says the Tucano's name
        return name == store.server.name || store.server.name.isEmpty ? name : "\(name) · \(store.server.name)"
    }

    private func role(_ r: String) -> String? {
        ["owner": String(localized: "dono"), "admin": String(localized: "admin"), "member": String(localized: "membro")][r] ?? (r.isEmpty ? nil : r)
    }

    private var appearanceName: String {
        appearance == "oled" ? String(localized: "Preto OLED") : appearance == "light" ? String(localized: "Claro") : appearance == "dark" ? String(localized: "Escuro") : String(localized: "Igual ao iPhone")
    }

    /// Light, dark, or as the phone: the person's, on every device. Black is this phone's way of dark.
    private func pick(_ look: String) {
        guard let look = Look(rawValue: look) else { return }
        Task { await store.setLook(look) { black = $0 } }
    }

    /// A soft group of rows, on the panel.
    private func group<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(spacing: 0) { content() }
            .padding(.vertical, 6)
            .background(Theme.panel, in: RoundedRectangle(cornerRadius: 26, style: .continuous))
    }

    /// Help, the privacy policy and a way to report something, each while there is somewhere for it to go.
    private var whoAnswers: some View {
        let ways = BrandNames.shared.ways(for: store.server)
        let support = Help.support(ways), problem = Help.problem(ways)
        return VStack(alignment: .leading, spacing: 8) {
            if support != nil || ways.privacy != nil {
                group {
                    if let support { Button { reach(support, ways) } label: { row(String(localized: "Ajuda e suporte"), "questionmark.circle.fill", "", trailing: "arrow.up.forward") } }
                    if let privacy = ways.privacy { Link(destination: privacy) { row(String(localized: "Política de privacidade"), "hand.raised.fill", "", trailing: "arrow.up.forward") } }
                    if let problem { Button { reach(problem, ways) } label: { row(String(localized: "Denunciar um problema"), "flag.fill", "", trailing: "arrow.up.forward") } }
                }
            }
            if let hours = ways.answerHours {
                footnote("Pra denunciar uma resposta ou mensagem, toque e segure nela. A gente responde em até \(hours) horas.")
            } else {
                footnote("Pra denunciar uma resposta ou mensagem, toque e segure nela.")
            }
        }
        .modifier(UnopenedPlace(address: $unopened))
    }

    private func reach(_ place: URL, _ ways: Ways) {
        Task { unopened = await Help.reach(place, ways) }
    }

    private func footnote(_ text: LocalizedStringKey) -> some View {
        Text(text).textStyle(.note).foregroundStyle(Theme.text3).padding(.horizontal, 8).fixedSize(horizontal: false, vertical: true)
    }

    private func link(_ r: Route, _ title: String, _ icon: String, _ detail: String) -> some View {
        NavigationLink(value: r) { row(title, icon, detail, trailing: "chevron.right") }.buttonStyle(.plain)
    }

    private func row(_ title: String, _ icon: String, _ detail: String, trailing: String) -> some View {
        HStack(spacing: 14) {
            IconTile(systemImage: icon, tint: Theme.actionText, fill: Theme.accentSoft, size: 34)
            SideOrStack(spacing: 14, stacked: 0, margin: 8) {
                Text(title).textStyle(.message, .medium).foregroundStyle(Theme.text)
                SideOnly { Spacer(minLength: 8) }
                if !detail.isEmpty { Text(detail).textStyle(.body).foregroundStyle(Theme.text3).lines(1) }
            }
            Image(systemName: trailing).symbol(13, .bold).foregroundStyle(Theme.text3)
        }
        .padding(.horizontal, 14).frame(minHeight: 54)
        .contentShape(Rectangle())
    }
}

/// The server's own page, for what the app doesn't draw (ServerWebView: no bridge of the app's).
struct FullTucano: View {
    let server: Server
    let onClose: () -> Void
    @State private var preview: URL?

    var body: some View {
        ServerWindow(server: server, onOpenWindow: { preview = $0 }, onClose: onClose)
            .sheetTitle(server.name)
            .sheet(item: $preview) { url in
                NavigationStack {
                    ServerWindow(server: server, start: url) { preview = nil }
                        .navigationBarTitleDisplayMode(.inline)
                }
                .presentationDragIndicator(.visible)
            }
    }
}

/// A page of the server's with Fechar on top: the full one, or the preview it opened over it. What each downloads is offered
/// over itself, and nothing is once it was closed.
private struct ServerWindow: View {
    let server: Server
    var start: URL? = nil
    var onOpenWindow: (URL) -> Void = { _ in }
    let onClose: () -> Void
    @Environment(Store.self) private var store
    @State private var files = PageFiles()

    var body: some View {
        ServerWebView(server: server, start: start, files: files, onOpenWindow: onOpenWindow, onLost: { store.problem = $0.why })
            .ignoresSafeArea(edges: .bottom)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Fechar") {
                        files.close()
                        onClose()
                    }
                }
            }
            .sheet(item: $files.offered, onDismiss: { files.next() }) { file in ShareSheet(items: [file]).presentationDetents([.medium, .large]) }
            .holds(files, store)
    }
}
