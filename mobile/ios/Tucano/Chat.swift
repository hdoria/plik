import PhotosUI
import SwiftUI
import TucanoCore
import UIKit
import UniformTypeIdentifiers

/// A conversation: its messages, live as the agents write, and the field to talk to them.
struct ChatScreen: View {
    let conversationId: String
    var threadRootId: String? = nil // a thread: its first message on top, its replies below
    @Environment(Store.self) private var store
    @State private var channelSettings = false
    @State private var gallery = false
    @State private var favorites = false
    @State private var summary = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.tab) private var tab
    @Environment(\.tabShown) private var tabShown

    /// Without the thread's first message there is no thread to show, and the channel never takes its place.
    private var standing: ThreadStanding { threadRootId.map { store.threadStanding(conversationId, $0) } ?? .here }

    var body: some View {
        let standing = standing, here = standing == .here
        let looks = standing == .looking && store.phase == .live ? store.threadRound : nil
        let all = store.rows(conversationId, thread: threadRootId)
        ZStack {
            if let threadRootId, !here {
                NoThread(standing: standing, live: store.phase == .live) { Task { await store.lookForThread(conversationId, threadRootId) } }
            } else {
                MessageList(store: store, tab: tab, conversationId: conversationId, threadRootId: threadRootId, all: all)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .lineNotice(at: .top) // the latest message is over the field, at the bottom
        .background(Theme.bg)
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 0) {
                if ReplyReader.shared.current != nil {
                    Button("Parar leitura", systemImage: "stop.circle.fill") { ReplyReader.shared.stop() }
                        .font(.subheadline.bold()).padding(8).background(Theme.panel, in: Capsule())
                }
                if let c = store.conversation(conversationId), !c.isChannel, let a = store.agent(c.name), a.shownInTest { AgentInTestOver(agent: a) }
                if here, store.conversation(conversationId)?.wikiCapture == true {
                    Text("A IA lê as mensagens deste canal para propor mudanças na wiki.").font(.footnote).foregroundStyle(.secondary).padding(.horizontal).padding(.vertical, 6)
                }
                if here {
                    ChatProposal(conversationId: conversationId, thread: threadRootId)
                    PausedOver(conversationId: conversationId, thread: threadRootId)
                    ReplyAttempts(conversationId: conversationId, thread: threadRootId)
                }
                if let draft = store.draft(conversationId, thread: threadRootId) {
                    Composer(conversationId: conversationId, thread: threadRootId, draft: draft, standing: standing)
                        .id(ObjectIdentifier(draft))
                }
            }
        }
        .navigationTitle(threadRootId == nil ? title : String(localized: "Thread"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbarRole(.editor) // the back button without the last screen's name: the header is the agent
        // The messages go under a solid bar of whoever you're talking to.
        .toolbarBackground(headerTint, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
        .toolbar {
            if threadRootId == nil, let c = store.conversation(conversationId) {
                ToolbarItem(placement: .principal) { header(c) }
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        if c.isChannel { Button("Canal", systemImage: "info.circle") { channelSettings = true } }
                        if !c.isChannel, let a = store.agent(c.name) { Button("Ver \(a.name)", systemImage: "person.crop.circle") { store.go(.agent(a.id)) } }
                        Button(store.chatPins.contains(c.id) ? "Desafixar conversa" : "Fixar conversa", systemImage: "pin") { store.toggleChatPin(c.id) }
                        Button("Mídias e arquivos", systemImage: "photo.on.rectangle") { gallery = true }
                        Button("Mensagens favoritas", systemImage: "bookmark") { favorites = true }
                        if store.serves("setPush") { Button(store.muted.contains(c.id) ? "Ativar avisos da conversa" : "Silenciar conversa", systemImage: "bell.slash") { store.toggleMute(c.id) } }
                        Button("Resumo da conversa", systemImage: "text.alignleft") { summary = true }
                    } label: { Image(systemName: "ellipsis") }
                    .accessibilityLabel("Mais opções")
                }
            }
            if let threadRootId, here, let root = store.messageById(threadRootId), all.count > 1 || root.threadArchivedAt != nil, store.serves("archiveThread") {
                ToolbarItem(placement: .primaryAction) {
                    Button(root.threadArchivedAt == nil ? "Arquivar thread" : "Desarquivar thread", systemImage: root.threadArchivedAt == nil ? "archivebox" : "arrow.up.bin") {
                        Task { await store.archiveThread(root, archived: root.threadArchivedAt == nil) }
                    }
                }
            }
            if let threadRootId, here, !store.hidesSummary(threadRootId) {
                ToolbarItem(placement: .primaryAction) { Button("Resumo", systemImage: "text.alignleft") { summary = true } }
            }
        }
        .sheet(isPresented: $channelSettings) { ChannelSettings(id: conversationId) }
        .sheet(isPresented: $gallery) { GalleryPanel(chat: conversationId) }
        .sheet(isPresented: $favorites) { FavoritesPanel(chat: conversationId) }
        .sheet(isPresented: $summary) {
            let root = threadRootId.flatMap { store.messageById($0) }
            if threadRootId == nil || root != nil { SummarySheet(conversationId: conversationId, threadRoot: root) }
        }
        .onChange(of: here) { if !here { summary = false } }
        .task(id: looks) { if looks != nil, let threadRootId { await store.lookForThread(conversationId, threadRootId) } }
        .onChange(of: store.conversation(conversationId) == nil) { if store.conversation(conversationId) == nil { dismiss() } } // deleted
        // On screen only while its tab is the one shown (the others stay alive, hidden).
        .onAppear { if tabShown { store.opened(conversationId) } }
        .onDisappear { ReplyReader.shared.stop(); if tabShown { store.closed(conversationId) } }
        .onChange(of: tabShown) { if tabShown { store.opened(conversationId) } else { ReplyReader.shared.stop(); store.closed(conversationId) } }
        .onChange(of: all.count) { if store.openConversation == conversationId { store.markRead(conversationId) } }
    }

    private var title: String { store.conversation(conversationId).map(store.title) ?? "" }

    /// The bar's color: a DM's agent's, soft; a channel's, the panel.
    private var headerTint: Color {
        guard threadRootId == nil, let c = store.conversation(conversationId) else { return Theme.bg }
        if !c.isChannel, let a = store.agent(c.name) { return Theme.agentSoft(a.color, custom: a.customColor) }
        return Theme.panel
    }

    private func members(_ c: Conversation) -> [Agent] { c.members.compactMap { store.agent($0) } }

    @ViewBuilder private func header(_ c: Conversation) -> some View {
        if c.isChannel {
            let busy = store.workingIn(c.id).compactMap { store.agent($0) }
            HStack(spacing: 10) {
                GroupFace(agents: members(c), size: 40, working: !busy.isEmpty, ring: Theme.panel)
                VStack(alignment: .leading, spacing: 0) {
                    Text("# \(c.name)").textStyle(.barName, .bold).foregroundStyle(Theme.text).lineLimit(1)
                    Text(busy.isEmpty ? (c.members.count == 1 ? String(localized: "1 agente") : String(localized: "\(c.members.count) agentes")) : busy.count == 1 ? "\(busy[0].name) está trabalhando…" : "\(busy.count) trabalhando…")
                        .textStyle(.barNote).foregroundStyle(busy.isEmpty ? Theme.text3 : Theme.actionText).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture { channelSettings = true }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityHint("Abre o canal")
        } else if let a = store.agent(c.name) {
            let work = store.working.first { $0.conversationId == c.id }
            let working = work != nil
            HStack(spacing: 10) {
                AgentFace(agent: a, size: 40, working: working)
                VStack(alignment: .leading, spacing: 0) {
                    Text(a.name).textStyle(.barName, .bold).foregroundStyle(Theme.text).lineLimit(1)
                    Text(work.map(Activity.word) ?? a.role).textStyle(.barNote, working ? .semibold : .regular)
                        .foregroundStyle(working ? Theme.actionText : Theme.agentText(a.color, custom: a.customColor)).lineLimit(1)
                        .contentTransition(.opacity)
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture { store.go(.agent(a.id)) }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityHint(String(localized: "Abre a página de \(a.name)"))
        }
    }
}

/// In the place of a thread whose first message isn't here: that it is gone, once the server said so, or that nobody knows yet.
private struct NoThread: View {
    let standing: ThreadStanding
    let live: Bool
    let retry: () -> Void

    var body: some View {
        GeometryReader { space in
            ScrollView {
                VStack(spacing: 6) {
                    if standing == .looking {
                        ProgressView().accessibilityLabel("Carregando…")
                    } else {
                        Text(standing == .gone ? "Essa mensagem não está mais aqui." : "Não consegui abrir esta thread.")
                            .foregroundStyle(Theme.text2).multilineTextAlignment(.center)
                    }
                    if standing == .unsure, live {
                        Button("Tentar novamente", action: retry).fontWeight(.semibold).frame(minHeight: 44)
                    }
                }
                .font(.subheadline)
                .padding(24)
                .frame(maxWidth: .infinity, minHeight: space.size.height)
            }
        }
        .tint(Theme.tint)
        .announces(standing == .gone ? String(localized: "Essa mensagem não está mais aqui.") : nil)
    }
}

/// The messages: the latest 50 (more on demand), opened where the person stopped or at the end, and following the end
/// while the person is there. What is kept and where it goes back to are the Core's (ReadingPlaces, Returning): this
/// measures and scrolls.
private struct MessageList: View {
    let store: Store
    let tab: Int?
    let conversationId: String
    let threadRootId: String?
    let all: [Message]
    @Environment(\.tabShown) private var tabShown
    @Environment(\.scenePhase) private var scene

    @State private var reading: Measures
    @State private var highlight: String?
    @State private var shown = 50 // the latest ones; earlier ones on demand
    @State private var atBottom: Bool // the end of the conversation is on screen
    @State private var far = false // from the end: a button leads to it
    @State private var placed: Bool // opened where it should: shown only once it's there
    @State private var place: CGFloat = 0 // where the top of the screen goes back to, in the content
    @State private var loadingOlder = false
    @State private var asked = 0 // answers to what was asked for to go back

    /// What the list measures. Nothing is drawn again for it.
    @MainActor private final class Measures {
        let back: Returning
        let opensAtEnd: Bool
        var goal: Returning.Goal?
        var visit: ReadingPlaces.Visit?
        var view = ListView()
        var rows: [String: CGRect] = [:] // each one, in the content
        var drawn: [Message] = []
        var asking = 0
        var focus: String? // the message a search came for, until the rows around it settle
        init(_ saved: ReadingPlace?, root: String?) {
            back = Returning(saved, root: root)
            opensAtEnd = saved == nil
        }
    }
    private struct Ask: Equatable {
        let through: String?
        let live: Bool
    }
    private struct Newest: Equatable {
        let id: String?
        let live: Bool
    }

    init(store: Store, tab: Int?, conversationId: String, threadRootId: String?, all: [Message]) {
        self.store = store
        self.tab = tab
        self.conversationId = conversationId
        self.threadRootId = threadRootId
        self.all = all
        // Who comes for a message doesn't go back to where they stopped.
        let focused = tab.flatMap { store.focusMessages[$0] }.map { id in all.contains { $0.id == id } } ?? false
        let saved = focused ? nil : store.places.of(ReadingPlaces.name(conversationId, thread: threadRootId))
        _reading = State(initialValue: Measures(saved, root: threadRootId))
        _atBottom = State(initialValue: saved == nil)
        _placed = State(initialValue: saved == nil)
    }

    private var name: String { ReadingPlaces.name(conversationId, thread: threadRootId) }
    /// The message a search came for in this tab.
    private var sought: String? { tab.flatMap { store.focusMessages[$0] } }
    private var now: TimeInterval { Date().timeIntervalSinceReferenceDate }

    /// The messages to draw. They keep the one gone back to and, for who isn't at the end, the first one there was: a new
    /// message below takes none from above.
    private func window() -> [Message] {
        _ = asked
        let goal = reading.back.find(all, cut: !store.wholeHistory.contains(conversationId), known: store.loaded)
        let count = Returning.rows(all, asked: shown, backTo: [goal?.id, atBottom ? nil : reading.drawn.first?.id])
        reading.goal = goal
        reading.drawn = Array(all.suffix(count))
        return reading.drawn
    }

    var body: some View {
        let messages = window()
        let more = all.count > messages.count || (threadRootId == nil && !store.wholeHistory.contains(conversationId) && all.count >= 50)
        return ScrollViewReader { proxy in
            ScrollView {
                // A plain stack, not a lazy one: with rows of unknown height a lazy stack anchored at
                // the bottom guessed wrong, opened blank and, while going back, laid itself out
                // forever. What's shown is a window (the latest 50, more on demand), so this stays light.
                VStack(alignment: .leading, spacing: 0) {
                    if more {
                        Button { earlier(messages, proxy) } label: {
                            if loadingOlder { ProgressView().controlSize(.small) } else {
                                Label("Mostrar anteriores", systemImage: "arrow.up.circle").font(.footnote.weight(.semibold))
                            }
                        }
                        .buttonStyle(.bordered).buttonBorderShape(.capsule).tint(Theme.actionText)
                        .disabled(loadingOlder)
                        .frame(maxWidth: .infinity).padding(.vertical, 12)
                    } else if threadRootId == nil, let c = store.conversation(conversationId), let topic = c.topic, !topic.isEmpty {
                        Text(topic).font(.footnote).foregroundStyle(Theme.text2).padding(.horizontal, 20).padding(.vertical, 12)
                    }
                    if all.isEmpty, threadRootId == nil, let c = store.conversation(conversationId), !c.isChannel, let a = store.agent(c.name) {
                        Hello(agent: a, conversationId: conversationId)
                    }
                    ForEach(Array(messages.enumerated()), id: \.element.id) { i, m in
                        let grouped = i > 0 && Self.together(messages[i - 1], m)
                        let tail = i + 1 >= messages.count || !Self.together(m, messages[i + 1])
                        MessageRow(message: m, grouped: grouped, tail: tail, inThread: threadRootId != nil) { store.go(.thread(conversationId, m.id)) }
                            .equatable()
                            .background(highlight == m.id ? Theme.accentSoft : .clear)
                            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("messages")) } action: { frame in
                                reading.rows[m.id] = frame
                                if m.id == reading.goal?.id { settle(proxy) }
                                if m.id == reading.focus { DispatchQueue.main.async { center(proxy) } }
                            }
                            .id(m.id)
                        if threadRootId != nil || m.threadArchivedAt == nil {
                            FinishedWork(message: m, thread: threadRootId)
                        }
                        if threadRootId != nil && i == 0 && all.count > 1 {
                            HStack {
                                Rectangle().fill(Theme.border).frame(height: 1)
                                Text(all.count == 2 ? String(localized: "1 resposta") : String(localized: "\(all.count - 1) respostas")).font(.caption).foregroundStyle(Theme.text3)
                                Rectangle().fill(Theme.border).frame(height: 1)
                            }
                            .padding(.horizontal, 20).padding(.vertical, 8)
                        }
                    }
                    GoingReplies(conversationId: conversationId, thread: threadRootId)
                    Color.clear.frame(height: 8).id("end")
                }
                .padding(.vertical, 8)
                // What goes to the top of the screen to be back at the place: the message, as far down as it was.
                .overlay(alignment: .top) { Color.clear.frame(height: 1).id("place").padding(.top, place).allowsHitTesting(false).accessibilityHidden(true) }
                .coordinateSpace(.named("messages"))
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .scrollView) } action: { frame in
                    moved(proxy) { $0.top = -frame.minY; $0.content = frame.height }
                }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in moved(proxy) { $0.height = height } }
            .scrollDismissesKeyboard(.interactively)
            .modifier(HandScroll {
                reading.back.stop()
                reading.focus = nil
            })
            .task(id: tabShown ? sought : nil) {
                guard tabShown, let id = sought, let i = all.firstIndex(where: { $0.id == id }) else { return }
                reading.back.stop()
                shown = max(shown, all.count - i)
                atBottom = false
                highlight = id
                reading.focus = id
                try? await Task.sleep(for: .milliseconds(180))
                guard !Task.isCancelled else {
                    reading.focus = nil
                    return
                }
                center(proxy)
                Task {
                    try? await Task.sleep(for: .seconds(1))
                    if reading.focus == id { reading.focus = nil }
                }
                if let tab { store.focusMessages[tab] = nil } // ends this task: nothing after it
            }
            .defaultScrollAnchor(reading.opensAtEnd ? .bottom : .top) // at the latest, as a chat does, or on its way to the place
            .opacity(placed ? 1 : 0)
            .onChange(of: reading.goal, initial: true) { _, goal in
                if goal == .end { goToEnd(proxy, animated: false) } else { settle(proxy) }
                // While the place is looked for, what is here shows.
                if goal?.id == nil { placed = true }
            }
            .onChange(of: Ask(through: reading.back.through, live: store.phase == .live), initial: true) { _, ask in lookBack(ask) }
            .onChange(of: Newest(id: all.last?.id, live: store.phase == .live)) { was, new in
                guard was.id != new.id, let last = all.last else { return }
                if Returning.newTakesToEnd(atEnd: atBottom, live: was.live, mine: store.isMine(last.author)) { goToEnd(proxy, animated: true) }
            }
            // A notice about this list, which was here already.
            .onChange(of: store.latest) { _, latest in
                guard latest?.name == name else { return }
                reading.visit = store.places.visit(name)
                goToEnd(proxy, animated: false)
                placed = true
            }
            .background { ForEach(store.goingReplies(conversationId, thread: threadRootId)) { FollowTail(live: store.live($0), atBottom: atBottom, proxy: proxy) } }
            .refreshable { await store.reload() }
            .overlay(alignment: .bottomTrailing) { if far && placed { endButton(proxy) } }
        }
        // Where the person is, kept as they leave and as the phone puts the app away, which it may never bring back.
        .onAppear { if reading.visit == nil { reading.visit = store.places.visit(name) } }
        .onDisappear { if tabShown { remember() } }
        .onChange(of: tabShown) { if !tabShown { remember() } }
        .onChange(of: scene) { if scene == .background, tabShown { remember() } }
        // A soft tap when a message arrives, a success one when it's an agent's answer.
        .sensoryFeedback(trigger: all.count) { old, new in new > old ? (all.last?.isAnswer == true ? .success : .impact(weight: .light)) : nil }
    }

    private func endButton(_ proxy: ScrollViewProxy) -> some View {
        Button { goToEnd(proxy, animated: true) } label: {
            Image(systemName: "arrow.down").fixedSymbol(17, .semibold).foregroundStyle(Theme.actionText)
                .frame(width: 44, height: 44)
                .background(Theme.panel, in: Circle())
                .overlay(Circle().stroke(Theme.border, lineWidth: 1))
        }
        .accessibilityLabel("Ir para o fim da conversa")
        .padding(.trailing, 16).padding(.bottom, 12)
    }

    /// The message a search came for, in the middle of the screen, and again while the rows brought with it settle.
    private func center(_ proxy: ScrollViewProxy) {
        if let id = reading.focus { proxy.scrollTo(id, anchor: .center) }
    }

    /// The end, asked for: where the person stopped doesn't count any more.
    private func goToEnd(_ proxy: ScrollViewProxy, animated: Bool) {
        reading.back.stop()
        reading.focus = nil
        atBottom = true
        if animated { withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("end", anchor: .bottom) } } else { proxy.scrollTo("end", anchor: .bottom) }
    }

    /// The list scrolled, or it or its room changed size. Who is at the end stays there while what's below grows (a reply,
    /// a picture that loads); someone reading further up isn't pulled down.
    private func moved(_ proxy: ScrollViewProxy, _ change: (inout ListView) -> Void) {
        let was = reading.view
        change(&reading.view)
        let view = reading.view
        guard view.height > 0, view.content > 0 else { return }
        if atBottom && (view.content > was.content || view.height != was.height) { proxy.scrollTo("end", anchor: .bottom) } else {
            // On the way to a message, or on a list too short to scroll while one is looked for, the person isn't at the end.
            let end = view.atEnd && !reading.back.looking && reading.focus == nil
            if atBottom != end { atBottom = end }
        }
        let away = view.far && !atBottom
        if far != away { far = away }
    }

    /// On the message it goes back to, as soon as its row is laid out, and again while the ones around it settle.
    private func settle(_ proxy: ScrollViewProxy) {
        guard case .row(let id, let offset)? = reading.goal, let row = reading.rows[id] else { return }
        place = max(0, row.minY - offset)
        DispatchQueue.main.async {
            if !reading.back.there || reading.back.holds(now) {
                proxy.scrollTo("place", anchor: .top)
                reading.back.arrived(now)
            }
            placed = true
        }
    }

    /// The messages back to the place, from the server: again when the line is back, for who had no answer.
    private func lookBack(_ ask: Ask) {
        guard let through = ask.through, ask.live else { return }
        reading.asking += 1
        let mine = reading.asking
        loadingOlder = true
        Task {
            if await store.loadBackTo(conversationId, through: through) { reading.back.answered(through) }
            guard mine == reading.asking else { return }
            loadingOlder = false
            asked += 1
        }
    }

    private func remember() {
        guard reading.back.there, let visit = reading.visit else { return }
        let rows = reading.drawn.compactMap { m in reading.rows[m.id].map { ListRow(at: m.at, id: m.id, top: $0.minY, bottom: $0.maxY) } }
        if let spot = ReadingSpot(rows, in: reading.view, atEnd: atBottom) { store.places.keep(visit, spot) }
    }

    /// Fifty more from what's here, or from the server once what's here is all shown.
    private func earlier(_ messages: [Message], _ proxy: ScrollViewProxy) {
        reading.back.stop()
        let first = messages.first?.id
        let grow = {
            atBottom = false
            shown = messages.count + 50
        }
        if all.count > messages.count {
            grow()
            DispatchQueue.main.async { if let first { proxy.scrollTo(first, anchor: .top) } }
            return
        }
        loadingOlder = true
        Task {
            if await store.loadOlder(conversationId) { grow() }
            loadingOlder = false
            if let first { proxy.scrollTo(first, anchor: .top) }
        }
    }

    /// One after the other from the same author, close in time: one group, one name over it.
    private static func together(_ a: Message, _ b: Message) -> Bool {
        a.author == b.author && b.at - a.at < 5 * 60_000
    }
}

/// A conversation with an agent that hasn't started: its hello, and a few things to ask it, a tap away.
struct Hello: View {
    let agent: Agent
    let conversationId: String
    @Environment(Store.self) private var store
    @State private var sending: String? // the example on its way: one tap, one message

    var body: some View {
        let examples = agent.kind == "tuca" || store.offOver(conversationId, thread: nil) != nil ? [] : Suggestions.examples(for: agent)
        VStack(alignment: .leading, spacing: 10) {
            Text(Greeting.line(for: agent, you: store.me?.firstName))
                .textStyle(.message).lineSpacing(3).foregroundStyle(Theme.text)
                .padding(.horizontal, 16).padding(.vertical, 13)
                .background(Theme.panel, in: Bubble(mine: false))
                .widest(300)
            if !examples.isEmpty {
                Flow(spacing: 8) {
                    ForEach(examples, id: \.self) { e in
                        Button {
                            guard sending == nil else { return }
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            sending = e
                            Task { await store.send(e, to: conversationId, same: store.suggestedSends); sending = nil }
                        } label: {
                            Text(e).textStyle(.detail, .semibold).foregroundStyle(Theme.agentText(agent.color, custom: agent.customColor))
                                .multilineTextAlignment(.leading)
                                .padding(.horizontal, 14).padding(.vertical, 9).frame(minHeight: 36)
                                .background(Theme.agentSoft(agent.color, custom: agent.customColor), in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("Envia esta mensagem")
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16).padding(.top, 10)
    }
}

/// Copies a message's text to the wiki, where the server takes it. A view of its own: only it follows the conversations,
/// which change with every message, and not each row.
private struct KeepInWiki: View {
    let message: Message
    @Environment(Store.self) private var store

    var body: some View {
        if store.keepsInWiki(message) {
            Button("Guardar na wiki", systemImage: "books.vertical") {
                Task {
                    do {
                        if try await store.keepInWiki(message) { UINotificationFeedbackGenerator().notificationOccurred(.success) }
                    } catch { store.problem = error.localizedDescription }
                }
            }
        }
    }
}

/// One message: who, when, what.
struct MessageRow: View, Equatable {
    let message: Message
    var grouped = false // not the first of its group: no name over it
    var tail = true // the last of its group: the tighter corner by the speaker
    var inThread = false
    var openThread: () -> Void = {}
    @Environment(Store.self) private var store
    @Environment(\.openURL) private var openURL
    @State private var allSources = false
    @State private var unsent: Help.Report? // a report that no e-mail took

    // Redrawn by its parent only when what it shows changed.
    nonisolated static func == (a: MessageRow, b: MessageRow) -> Bool {
        a.message == b.message && a.grouped == b.grouped && a.tail == b.tail && a.inThread == b.inThread
    }

    private var text: String { message.text }

    var body: some View {
        Group {
            switch message.author {
            case _ where !inThread && message.threadArchivedAt != nil:
                Button(action: openThread) {
                    HStack {
                        Label("Thread arquivada", systemImage: "archivebox").foregroundStyle(Theme.actionText)
                        let about = text.isEmpty ? (store.artifacts(of: message.id).first?.name ?? filesRemovedLine ?? String(localized: "Arquivo")) : text
                        Text(about).foregroundStyle(Theme.text2).lines(1, large: 2)
                        Spacer()
                    }.font(.subheadline).frame(minHeight: 44)
                }
            case _ where store.isMine(message.author): mine
            case .person(let id): someone(id)
            case .me: mine
            case .system: system
            default: theirs
            }
        }
        .contextMenu {
            let saved = store.favorites.contains(.init(chat: message.conversationId, id: message.id))
            Button(saved ? "Remover dos favoritos" : "Salvar nos favoritos", systemImage: saved ? "bookmark.fill" : "bookmark") {
                store.toggleFavorite(message.conversationId, message.id)
            }
            if !inThread, message.threadId == nil, message.threadArchivedAt == nil,
               store.conversation(message.conversationId)?.isChannel == false,
               store.serves("archiveThread"), store.replies(to: message.id) > 0 {
                Button("Abrir a thread", systemImage: "bubble.left.and.bubble.right", action: openThread)
                Button("Arquivar thread", systemImage: "archivebox") {
                    Task { await store.archiveThread(message, archived: true) }
                }
            }
            if !text.isEmpty {
                Button("Ouvir mensagem", systemImage: "speaker.wave.2") { ReplyReader.shared.read(text) }
                Button("Copiar", systemImage: "doc.on.doc") { UIPasteboard.general.string = text }
                KeepInWiki(message: message)
            }
            // Something an agent or someone else said that shouldn't be there: to whoever answers for this server.
            if let author = reportable {
                Button("Denunciar", systemImage: "flag", role: .destructive) { send(Help.report(message, by: author, server: store.server)) }
            }
        }
        .modifier(UnsentReport(report: $unsent))
    }

    private func send(_ report: Help.Report) {
        guard let mail = report.mail else { return unsent = report }
        openURL(mail) { opened in
            if !opened { unsent = report }
        }
    }

    /// Who said it, when it's someone else's words: an agent's reply or a teammate's message.
    private var reportable: String? {
        if store.isMine(message.author) { return nil }
        if let id = message.author.agentId { return store.agent(id)?.name ?? String(localized: "Agente") }
        if let id = message.author.personId { return store.name(ofPerson: id) }
        return nil
    }

    /// What the page says of a message whose files an administrator took away to make room; nil: they are all there.
    private var filesRemovedLine: String? {
        message.filesRemoved.map { String(localized: "\($0) arquivos saíram daqui para abrir espaço") }
    }

    @ViewBuilder private var filesRemoved: some View {
        if let filesRemovedLine { Text(verbatim: filesRemovedLine).font(.footnote).foregroundStyle(Theme.text3).padding(.horizontal, 4) }
    }

    private var mine: some View {
        HStack {
            Spacer(minLength: 56)
            VStack(alignment: .trailing, spacing: 4) {
                let made = store.artifacts(of: message.id)
                if !made.isEmpty { ArtifactStrip(artifacts: made) }
                if text.isEmpty, message.filesRemoved != nil {} else // no empty bubble over its line
                if !text.isEmpty || made.isEmpty {
                    MarkdownView(text: text, links: .white, quiet: .white, boxes: Theme.actionSunk)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 16).padding(.vertical, 12)
                        .background(Theme.actionFill, in: Bubble(mine: true, tail: tail))
                }
                filesRemoved
                threadChip
            }
        }
        .padding(.horizontal, 16).padding(.top, grouped ? 3 : 12)
    }

    /// Someone else of the team: their initials, their name, their words on the left.
    private func someone(_ id: String) -> some View {
        let p = store.person(id)
        return HStack(alignment: .bottom, spacing: 8) {
            // The name is over the first of a group and the face under the last: only a group of one has both.
            if !tail { Color.clear.frame(width: 34, height: 1) } else { PersonFace(person: p, size: 34, alone: grouped) }
            VStack(alignment: .leading, spacing: 6) {
                if !grouped {
                    HStack(spacing: 6) {
                        Text(p?.name ?? String(localized: "Alguém que saiu")).font(.subheadline.weight(.bold)).foregroundStyle(Theme.text)
                        Text(When.ago(message.at)).font(.caption).foregroundStyle(Theme.text3)
                    }
                    .padding(.leading, 4)
                }
                if !text.isEmpty {
                    MarkdownView(text: text).foregroundStyle(Theme.text)
                        .padding(.horizontal, 16).padding(.vertical, 12)
                        .background(Theme.accentSoft, in: Bubble(mine: false, tail: tail))
                }
                let made = store.artifacts(of: message.id)
                if !made.isEmpty { ArtifactStrip(artifacts: made) }
                filesRemoved
                threadChip
            }
            Spacer(minLength: 28)
        }
        .padding(.horizontal, 14).padding(.top, grouped ? 3 : 14)
    }

    private var system: some View {
        Text((try? AttributedString(markdown: text)) ?? AttributedString(text)).font(.footnote).foregroundStyle(Theme.text3)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .background(Theme.sunk.opacity(0.7), in: Capsule())
            .frame(maxWidth: .infinity).padding(.horizontal, 24).padding(.vertical, 8)
    }

    /// An agent's reply. In a channel, its face and name over it; in a DM the header already says who.
    private var theirs: some View {
        let agent = store.agent(message.author.agentId)
        let routine = routineOfMessage
        let color = routine == nil ? Theme.agentText(agent?.color ?? "graphite", custom: agent?.customColor) : Theme.actionText
        let named = inChannel || routine != nil
        return HStack(alignment: .bottom, spacing: 8) {
            if named {
                if !tail { Color.clear.frame(width: 34, height: 1) } else if routine != nil {
                    Image(systemName: "clock.arrow.circlepath").fixedSymbol(16, .semibold).foregroundStyle(Theme.actionText).frame(width: 34, height: 34).background(Theme.accentSoft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                } else {
                    AgentFace(agent: agent, size: 34, alone: grouped)
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                if named && !grouped {
                    HStack(spacing: 6) {
                        Text(routine.map { String(localized: "Rotina · \($0.name)") } ?? agent?.name ?? String(localized: "Agente")).font(.subheadline.weight(.bold)).foregroundStyle(color)
                        Text(When.ago(message.at)).font(.caption).foregroundStyle(Theme.text3)
                    }
                    .padding(.leading, 4)
                }
                if !text.isEmpty {
                    VStack(alignment: .leading, spacing: 12) {
                        MarkdownView(text: text).foregroundStyle(Theme.text)
                        sources
                    }
                    .padding(.horizontal, 16).padding(.vertical, 13)
                    .background(Theme.panel, in: Bubble(mine: false, tail: tail))
                }
                let made = store.artifacts(of: message.id)
                if let card = message.result {
                    let after = made.first { $0.id == card.image && $0.kind == "image" }
                    let before = made.first { $0.id == card.imageBefore && $0.kind == "image" }
                    VStack(alignment: .leading, spacing: 6) {
                        Group {
                            if card.status == .stopped { Text("Parou no meio") }
                            else if card.status == .checked && (card.image == nil || after != nil) { Text("Conferido") }
                            else { Text("Não conferido") }
                        }.font(.subheadline.bold())
                        if let run = card.run {
                            if card.passed == true { Text("Execução \(run) concluída com sucesso") }
                            else { Text("A execução \(run) falhou") }
                        }
                        if let before { HStack { Text("Antes"); Text(verbatim: before.name) } }
                        if let after { HStack { if before != nil { Text("Depois") }; Text(verbatim: after.name) } }
                        if let why = card.unchecked { Text(verbatim: why) }
                        if let needs = card.needs { Text("Próximo passo").bold(); Text(verbatim: needs) }
                        if let page = card.page {
                            Button { openURL(page) } label: { Text(verbatim: page.absoluteString).foregroundStyle(Theme.actionText) }
                        }
                    }.font(.subheadline).foregroundStyle(Theme.text).padding(12).background(Theme.panel, in: RoundedRectangle(cornerRadius: 12))
                }
                if !made.isEmpty { ArtifactStrip(artifacts: made) }
                filesRemoved
                // Its run found nothing new, and no answer will come.
                if message.noNews { Text("Sem novidade.").font(.footnote).foregroundStyle(Theme.text3).padding(.leading, 4) }
                if let ran = message.ranWith { RanWith(ran: ran) }
                threadChip
            }
            Spacer(minLength: 28)
        }
        .padding(.horizontal, named ? 14 : 16).padding(.top, grouped ? 3 : 14)
    }

    /// The sites the reply cites, as small chips: two, and how many more (a tap shows them all).
    @ViewBuilder private var sources: some View {
        let links = Sources.links(text)
        if !links.isEmpty {
            let shown = allSources || links.count <= 3 ? links : Array(links.prefix(2))
            Flow(spacing: 6) {
                ForEach(shown, id: \.absoluteString) { url in
                    Button { openURL(url) } label: {
                        HStack(spacing: 6) {
                            Circle().fill(Sources.color(url)).frame(width: 14, height: 14)
                            Text(Sources.site(url)).lines(1)
                        }
                        .modifier(SourceChip())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(String(localized: "Abrir \(Sources.site(url))"))
                }
                if shown.count < links.count {
                    Button { withAnimation(.spring(duration: 0.3)) { allSources = true } } label: {
                        Text(verbatim: "+\(links.count - shown.count)").modifier(SourceChip())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(String(localized: "Mostrar mais \(links.count - shown.count) fontes"))
                }
            }
        }
    }

    /// The routine that posted it, when one did.
    private var routineOfMessage: Routine? {
        guard case .routine(let id) = message.author else { return nil }
        return store.routines.first { $0.id == id }
    }

    // Direct conversations show open replies in line.
    private var inChannel: Bool { store.conversation(message.conversationId)?.isChannel == true }

    @ViewBuilder private var threadChip: some View {
        let n = inThread || !inChannel ? 0 : store.replies(to: message.id)
        if n > 0, let last = store.lastReply(to: message.id) {
            let who = store.agent(last.author.agentId)
            let work = store.working.first { $0.threadId == message.id }
            Button(action: openThread) {
                HStack(spacing: 8) {
                    if let work { AgentFace(agent: store.agent(work.agentId), size: 18, working: true) } else if let id = last.author.personId, !store.isMine(last.author) { PersonFace(person: store.person(id), size: 18) } else if last.author.isHuman { Image(systemName: "person.fill").font(.caption2) } else { AgentFace(agent: who, size: 18) }
                    VStack(alignment: .leading, spacing: 1) {
                        Text(n == 1 ? "1 resposta · \(When.ago(last.at))" : "\(n) respostas · \(When.ago(last.at))").font(.caption2.weight(.semibold)).foregroundStyle(Theme.actionText)
                        Text(work != nil ? "\(store.agent(work?.agentId)?.name ?? String(localized: "Agente")) está respondendo…" : "\(last.author.isHuman ? store.name(ofPerson: last.author.personId ?? store.you) : who?.name ?? String(localized: "Agente")): \(last.text.replacingOccurrences(of: #"[*_`#>]"#, with: "", options: .regularExpression))")
                            .font(.caption).foregroundStyle(Theme.text2).lines(1, large: 2)
                    }
                    Image(systemName: "chevron.right").font(.caption2.weight(.bold)).foregroundStyle(Theme.text3)
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(Theme.panel, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .widest(300)
            }
            .buttonStyle(.plain)
        } else if !inThread, inChannel, message.author.agentId != nil || (message.author.personId != nil && !store.isMine(message.author)) {
            Button(action: openThread) { Text("Responder em thread").font(.caption).frame(minHeight: 28) }.foregroundStyle(Theme.text3)
        }
    }
}

extension EnvironmentValues {
    /// The tab this view is in is the one on screen (Root keeps the others alive, hidden).
    @Entry var tabShown = true
    /// The tab this view is in, on screen or not: what it waits for before it opens goes there (`Store.go`). nil: in none.
    @Entry var tab: Int? = nil
}

/// A source's chip: small, round, on the paper.
private struct SourceChip: ViewModifier {
    func body(content: Content) -> some View {
        content.textStyle(.label, .semibold).foregroundStyle(Theme.text2)
            .padding(.horizontal, 10).frame(minHeight: 28)
            .background(Theme.bg, in: Capsule())
            .contentShape(Capsule())
    }
}

/// The field: what you type (or say), photos and files, and who you're calling with @.
struct Composer: View {
    let conversationId: String
    var thread: String? = nil
    @Environment(Store.self) private var store
    @Bindable var draft: ChatDraft
    /// Where the thread's first message is. Without it nothing is sent, and what was written stays in view, to be taken
    /// elsewhere.
    var standing = ThreadStanding.here
    @State private var discarding = false
    @State private var photos: [PhotosPickerItem] = []
    @State private var dictation = Dictation()
    @FocusState private var focused: Bool
    @State private var pickPhotos = false
    @State private var pickFiles = false

    var body: some View {
        let open = standing == .here
        let offer = store.fileOffer(draft, in: conversationId)
        let attached = !draft.images.isEmpty || !draft.docs.isEmpty
        VStack(spacing: 10) {
            OutboxRows(conversation: conversationId, thread: thread, draft: draft, standing: standing)
            if open, let q = mentionQuery {
                let options = store.team.filter { !Mentions.isChannelMention($0.handle) && (q.isEmpty || $0.name.lowercased().hasPrefix(q) || $0.handle.lowercased().hasPrefix(q)) }.prefix(6)
                // Someone of the team too, with a server shared by several people: @ana asks Ana.
                let people = store.people.filter { $0.id != store.you && !$0.handle.isEmpty && (q.isEmpty || $0.handle.hasPrefix(q) || $0.name.lowercased().hasPrefix(q)) }.prefix(4)
                if !options.isEmpty { PausedMention(conversationId: conversationId, thread: thread) }
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        if store.people.count > 1, let handle = Mentions.channel(q, in: store.conversation(conversationId)) {
                            Button { mention(handle) } label: {
                                Label("@\(handle) · Pessoas do canal", systemImage: "person.3")
                                    .textStyle(.detail, .semibold).foregroundStyle(Theme.text)
                                    .padding(.horizontal, 12).frame(minHeight: 36).background(Theme.panel, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                        ForEach(Array(options)) { a in
                            Button { mention(a.handle) } label: {
                                HStack(spacing: 6) { AgentFace(agent: a, size: 24); Text(a.name).textStyle(.detail, .semibold).foregroundStyle(Theme.text) }
                                    .padding(.leading, 6).padding(.trailing, 12).frame(minHeight: 36).background(Theme.panel, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                        ForEach(Array(people)) { p in
                            Button { mention(p.handle) } label: {
                                HStack(spacing: 6) { PersonFace(person: p, size: 24); Text(p.name).textStyle(.detail, .semibold).foregroundStyle(Theme.text) }
                                    .padding(.leading, 6).padding(.trailing, 12).frame(minHeight: 36).background(Theme.panel, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 12)
                }
            }
            if let sending = draft.sending {
                HStack(spacing: 8) { ProgressView().controlSize(.small); Text("Enviando \(sending)…").font(.caption).foregroundStyle(Theme.text2); Spacer() }.padding(.horizontal, 16)
            }
            if let p = dictation.problem {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "mic.slash").foregroundStyle(Theme.danger)
                    Text(p).font(.caption).foregroundStyle(Theme.text2).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    if dictation.needsSettings {
                        Button("Abrir os Ajustes") { if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) } }.font(.caption.weight(.semibold))
                    }
                    Button { dictation.problem = nil } label: { Image(systemName: "xmark").font(.caption2.weight(.bold)).foregroundStyle(Theme.text3) }
                        .accessibilityLabel("Fechar")
                }
                .padding(.horizontal, 16)
            }
            if !draft.images.isEmpty || draft.loadingPhotos > 0 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(0..<draft.loadingPhotos, id: \.self) { _ in
                            ProgressView().frame(width: 56, height: 56).background(Theme.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        }
                        ForEach(Array(draft.images.enumerated()), id: \.offset) { i, img in
                            if let ui = UIImage(data: img.data) {
                                Image(uiImage: ui).resizable().scaledToFill().frame(width: 56, height: 56).clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                                    .overlay(alignment: .topTrailing) {
                                        Button { if draft.images.indices.contains(i) { draft.images.remove(at: i) } } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.white, .black.opacity(0.6)) }
                                            .offset(x: 6, y: -6).accessibilityLabel("Tirar a foto")
                                    }
                            }
                        }
                    }
                    .padding(.horizontal, 16).padding(.top, 6)
                }
            }
            if !draft.docs.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Array(draft.docs.enumerated()), id: \.offset) { i, doc in
                            HStack(spacing: 6) {
                                Image(systemName: "doc.fill").symbol(13, .semibold).foregroundStyle(Theme.text3)
                                Text(doc.name).font(.footnote.weight(.semibold)).foregroundStyle(Theme.text).lines(1, large: 2).widest(180)
                                Button { if draft.docs.indices.contains(i) { draft.docs.remove(at: i) } } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.text3) }
                                    .accessibilityLabel("Tirar o arquivo")
                            }
                            .padding(.leading, 11).padding(.trailing, 8).frame(minHeight: 36)
                            .background(Theme.panel, in: Capsule())
                        }
                    }
                    .padding(.horizontal, 16).padding(.top, 6)
                }
            }
            if !open, draft.hasContent { unsent }
            if open, let offer { SendFiles(offer: offer, draft: draft) }
            if open, draft.leaveCleared {
                Text(Self.leaveCleared).font(.caption).foregroundStyle(Theme.text2)
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16)
            }
            if open { field }
        }
        .padding(.top, 10)
        .background(Theme.bg)
        .tint(Theme.tint)
        .disabled(draft.posting)
        .onChange(of: offer?.leave) { draft.offered(offer?.leave) }
        .onChange(of: draft.text) { draft.offered(offer?.leave) }
        .announces(draft.leaveCleared ? Self.leaveCleared : nil)
        // Whether the agents have a computer to open any file on.
        .task(id: attached) { if attached { await store.computers.read() } }
        .onDisappear { dictation.stop(); draft.leave = nil }
        .onChange(of: open) { if !open { dictation.stop(); focused = false; draft.leave = nil } }
    }

    private var field: some View {
        HStack(alignment: .bottom, spacing: 8) {
            Menu {
                Button("Fotos", systemImage: "photo.on.rectangle") { pickPhotos = true }
                    .disabled(draft.images.count >= Attach.maxPhotos)
                Button("Arquivo", systemImage: "doc") { pickFiles = true }
            } label: {
                Image(systemName: draft.sending == nil ? "plus" : "arrow.up").fixedSymbol(19, .bold).foregroundStyle(Theme.text)
                    .frame(width: 44, height: 44).background(Theme.panel, in: Circle())
                    .symbolEffect(.pulse, isActive: draft.sending != nil)
            }
            .accessibilityLabel("Anexar")
            .disabled(draft.busy)
            .padding(.bottom, 2)
            .photosPicker(isPresented: $pickPhotos, selection: $photos, maxSelectionCount: max(1, Attach.maxPhotos - draft.images.count), matching: .images)
            .fileImporter(isPresented: $pickFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
                if canAttach, case .success(let urls) = result, let first = urls.first, !draft.busy {
                    draft.sending = first.lastPathComponent
                    Task { await send(files: urls) }
                }
            }
            .onChange(of: photos) { load() }
            HStack(alignment: .bottom, spacing: 6) {
                TextField(dictation.listening ? String(localized: "Ouvindo…") : placeholder, text: $draft.text, axis: .vertical)
                    .textStyle(.field)
                    .lineLimit(1...6)
                    .focused($focused)
                    .accessibilityIdentifier("composer")
                    .padding(.leading, 16).padding(.vertical, 13)
                if dictation.listening || (draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && draft.images.isEmpty && draft.docs.isEmpty) {
                    Button { ReplyReader.shared.stop(); dictation.toggle { draft.text = $0 } } label: {
                        Image(systemName: dictation.listening ? "stop.fill" : "mic.fill").fixedSymbol(16, .semibold).foregroundStyle(.white)
                            .frame(width: 38, height: 38).background(dictation.listening ? Theme.dangerFill : Theme.actionFill, in: Circle())
                            .symbolEffect(.pulse, isActive: dictation.listening)
                    }
                    .accessibilityLabel(dictation.listening ? "Parar de ditar" : "Ditar")
                    .padding(dictation.listening && canSend ? 0 : 5)
                    .padding(.vertical, dictation.listening && canSend ? 5 : 0)
                }
                if canSend {
                    Button(action: send) {
                        Group {
                            if draft.busy { ProgressView().tint(.white) } else { Image(systemName: "arrow.up").fixedSymbol(16, .bold) }
                        }
                        .foregroundStyle(.white)
                        .frame(width: 38, height: 38).background(Theme.actionFill, in: Circle())
                    }
                    .disabled(draft.busy)
                    .accessibilityLabel("Enviar")
                    .padding(5)
                    .transition(.scale.combined(with: .opacity))
                }
            }
            .frame(minHeight: 48)
            .background(Theme.panel, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(dictation.listening ? Theme.action : .clear, lineWidth: 2))
        }
        .padding(.horizontal, 12).padding(.bottom, 8)
        .animation(.spring(duration: 0.25), value: draft.text.isEmpty)
    }

    /// What was written and can't be sent: it is only the person's to take or to throw away.
    private var unsent: some View {
        let written = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
        return VStack(alignment: .leading, spacing: 6) {
            if !written.isEmpty {
                Text(written).foregroundStyle(Theme.text).lines(6, large: 12).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 14) { unsentActions(written) }
                VStack(alignment: .leading, spacing: 0) { unsentActions(written) }
            }
            .font(.footnote.weight(.semibold))
        }
        .font(.subheadline).padding(.horizontal, 16).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.horizontal, 12).padding(.bottom, 8)
        .confirmationDialog("Descartar mensagem?", isPresented: $discarding, titleVisibility: .visible) {
            Button("Descartar", role: .destructive) { draft.clear() }
        }
    }

    @ViewBuilder private func unsentActions(_ written: String) -> some View {
        Text("Não enviado").foregroundStyle(Theme.text2)
        if !written.isEmpty { Button("Copiar") { UIPasteboard.general.string = written }.frame(minHeight: 44) }
        DangerButton("Descartar") { discarding = true }.frame(minHeight: 44)
    }

    private var canSend: Bool { draft.hasContent }

    private static var leaveCleared: String { String(localized: "Mudou quem receberia os arquivos ou o que pode ir, e a opção de enviar os arquivos foi desmarcada.") }

    private var placeholder: String {
        guard let c = store.conversation(conversationId) else { return String(localized: "Mensagem") }
        if thread != nil { return String(localized: "Responder na thread") }
        return c.isChannel ? String(localized: "Mensagem em #\(c.name)") : String(localized: "Mensagem para \(store.title(of: c))")
    }

    /// What's typed after the last @, while it's being typed.
    private var mentionQuery: String? {
        guard let at = draft.text.range(of: "@", options: .backwards) else { return nil }
        let after = draft.text[at.upperBound...]
        guard !after.contains(" "), at.lowerBound == draft.text.startIndex || draft.text[draft.text.index(before: at.lowerBound)].isWhitespace else { return nil }
        return after.lowercased()
    }

    private func mention(_ handle: String) {
        guard let at = draft.text.range(of: "@", options: .backwards) else { return }
        draft.text.replaceSubrange(at.lowerBound..., with: "@\(handle) ")
    }

    private var canAttach: Bool {
        !draft.discarded && !store.stopped && store.canCompose(conversationId)
    }

    private func load() {
        guard canAttach else { return }
        let picked = photos
        guard !picked.isEmpty else { return }
        photos = []
        draft.loadingPhotos += picked.count
        Task {
            var failed = 0
            for p in picked {
                defer { draft.loadingPhotos -= 1 }
                guard canAttach else { continue }
                guard let data = try? await p.loadTransferable(type: Data.self), let jpeg = await Self.jpeg(data) else { failed += 1; continue }
                guard canAttach else { continue }
                draft.images.append((name: "foto.jpg", mime: "image/jpeg", data: jpeg))
            }
            if canAttach, failed > 0 { store.problem = failed == 1 ? String(localized: "Não consegui abrir uma das fotos. Se ela está no iCloud, espere baixar e tente de novo.") : String(localized: "Não consegui abrir \(failed) fotos. Se elas estão no iCloud, espere baixar e tente de novo.") }
        }
    }

    /// A photo as the agents get it: at most 1600 px on its longest side, under the server's 5 MB.
    nonisolated static func jpeg(_ data: Data) async -> Data? {
        guard let ui = UIImage(data: data) else { return nil }
        let small = ui.resized(maxSide: 1600)
        for quality in [0.82, 0.65, 0.5, 0.35] as [CGFloat] {
            if let jpeg = small.jpegData(compressionQuality: quality), jpeg.count < 4_500_000 { return jpeg }
        }
        return nil
    }

    /// A file that isn't a photo goes with the message, as on the desktop: it shows as an attachment
    /// and the agents read what it says. Only one too big for that (TucanoCore's Attach) goes up to the
    /// server (~/Enviados) and the message says where: an agent with a computer opens it there.
    private func send(files: [URL]) async {
        defer { draft.sending = nil }
        for url in files {
            guard canAttach else { return }
            draft.sending = url.lastPathComponent
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            do {
                try await draft.attach(url.lastPathComponent) {
                    do { return try await Attach.readForMessage(url, held: draft.docs.map(\.data.count)) }
                    catch { throw Refusal(String(localized: "Não consegui ler \(url.lastPathComponent).")) }
                } upload: {
                    guard canAttach else { throw CancellationError() }
                    let path = try await store.upload(url)
                    return String(localized: "Arquivo enviado: `\(path)`")
                }
            } catch {
                guard canAttach else { return }
                store.problem = error.localizedDescription
            }
        }
        if canAttach { focused = true }
    }

    private func send() {
        guard standing == .here else { return }
        guard draft.beginSend() else { return }
        dictation.stop()
        draft.offered(store.fileOffer(draft, in: conversationId)?.leave)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        draft.finishSend(accepted: store.queue(draft, to: conversationId, thread: thread))
    }
}

/// Above the field: the person lets the agents this message calls have its files, or reads why they can't go.
private struct SendFiles: View {
    let offer: FileOffer
    let draft: ChatDraft

    private var on: Bool { draft.leave != nil && draft.leave == offer.leave }
    private var hint: String {
        // The page's words (filesWords and filesHint, src/renderer/src).
        if offer.zip {
            let zip = String(localized: "Só com esta mensagem, o serviço de IA recebe os nomes, os tamanhos e o conteúdo em texto dos arquivos legíveis do ZIP. O ZIP fica fora do computador do agente.")
            let read = String(localized: "O serviço de IA também recebe as imagens, os PDFs e o texto dos arquivos Word, das planilhas, dos CSV e dos arquivos de texto.")
            return switch offer.reach {
            case .seen: zip + " " + String(localized: "O serviço de IA também recebe as imagens e os PDFs anexados.")
            case .read: zip + " " + read
            case .mixed: zip + " " + read + " " + String(localized: "Os agentes com computador recebem lá os demais anexos. O serviço de IA recebe o que eles lerem nesses arquivos.")
            case .computers: zip + " " + String(localized: "Os demais anexos vão para o computador do agente. O serviço de IA também recebe as imagens, os PDFs e o que o agente ler nesses arquivos.")
            }
        }
        return switch offer.reach {
        case .seen: String(localized: "Vão para o serviço de IA só com esta mensagem, nunca com as anteriores.")
        case .read: String(localized: "O serviço de IA recebe, só com esta mensagem, as imagens, os PDFs e o texto dos arquivos Word, das planilhas, dos CSV e dos arquivos de texto. Outros tipos só abrem em agente com computador.")
        case .mixed: String(localized: "Só com esta mensagem, os agentes com computador recebem lá todos os arquivos. Os outros recebem as imagens, os PDFs e o texto dos arquivos Word, das planilhas, dos CSV e dos arquivos de texto. O serviço de IA recebe tudo isso e o que os agentes lerem no computador.")
        case .computers:
            offer.takesTurns
                ? String(localized: "Vão para o computador dos agentes só com esta mensagem. Enquanto um usa, o outro responde sem rodar código. O serviço de IA recebe as imagens, os PDFs e o que eles lerem nos outros arquivos.")
                : String(localized: "Vão para o computador do agente só com esta mensagem. O serviço de IA recebe as imagens, os PDFs e o que o agente ler nos outros arquivos.")
        }
    }

    var body: some View {
        Group {
            if let over = offer.over { reason(over).font(.caption) } else { option }
        }
        .foregroundStyle(Theme.text2)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
    }

    private func reason(_ over: FileOffer.Limit) -> Text {
        if offer.zip { return Text("Com ZIP, envie até \(FileOffer.count) arquivos de no máximo \(FileOffer.sizeMB) MB cada e \(FileOffer.totalMB) MB no total.") }
        // A document counts with the pictures and PDFs, and may be the one over.
        let documents = offer.reach != .seen
        return switch over {
        case .count: documents ? Text("Até \(FileOffer.count) arquivos por mensagem vão para o agente.") : Text("Até \(FileOffer.count) imagens e PDFs por mensagem vão para o agente.")
        case .size: documents ? Text("Cada arquivo enviado ao agente pode ter até \(FileOffer.sizeMB) MB.") : Text("Cada imagem ou PDF enviado ao agente pode ter até \(FileOffer.sizeMB) MB.")
        case .total: documents ? Text("Os arquivos enviados ao agente somam no máximo \(FileOffer.totalMB) MB.") : Text("As imagens e os PDFs enviados ao agente somam no máximo \(FileOffer.totalMB) MB.")
        }
    }

    private var title: Text {
        let names = offer.agents.map(\.name).said()
        if offer.takesTurns { return Text("Enviar os arquivos para \(names). Só um por vez roda código") }
        if offer.reach != .seen { return Text("Enviar os arquivos para \(names)") }
        return offer.zip ? Text("Enviar imagens, PDFs e o conteúdo dos ZIPs para \(names)") : Text("Enviar imagens e PDFs para \(names)")
    }

    private var option: some View {
        Button { draft.leave = on ? nil : offer.leave } label: {
            HStack(spacing: 10) {
                Image(systemName: on ? "checkmark.circle.fill" : "circle").symbol(20).foregroundStyle(on ? Theme.accent : Theme.text3)
                VStack(alignment: .leading, spacing: 2) {
                    title.font(.subheadline.weight(.medium)).foregroundStyle(Theme.text)
                    if on || offer.zip { Text(hint).font(.caption) }
                }
                Spacer(minLength: 0)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // A switch, which says that it is off too.
        .accessibilityRepresentation {
            Toggle(isOn: Binding(get: { on }, set: { draft.leave = $0 ? offer.leave : nil })) { title }.accessibilityHint(hint)
        }
    }
}

extension UIImage {
    func resized(maxSide: CGFloat) -> UIImage {
        let scale = min(1, maxSide / max(size.width, size.height))
        guard scale < 1 else { return self }
        let target = CGSize(width: (size.width * scale).rounded(), height: (size.height * scale).rounded())
        // In pixels, not points: the screen's 3x would make a 1600 px photo 4800 px.
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        return UIGraphicsImageRenderer(size: target, format: format).image { _ in draw(in: CGRect(origin: .zero, size: target)) }
    }
}


/// Takes the view along while the reply being written grows, only when the person is at the end:
/// someone reading further up isn't pulled down. Only this redraws as the words arrive.
private struct FollowTail: View {
    let live: LiveText
    let atBottom: Bool
    let proxy: ScrollViewProxy
    var body: some View {
        Color.clear
            .onChange(of: live.text) { if atBottom { proxy.scrollTo("end", anchor: .bottom) } }
    }
}

/// The person's own hand on the list, and not the list moving by itself.
private struct HandScroll: ViewModifier {
    let heard: () -> Void
    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.onScrollPhaseChange { _, phase in if phase == .interacting { heard() } }
        } else {
            content.simultaneousGesture(DragGesture(minimumDistance: 8).onChanged { _ in heard() })
        }
    }
}

private struct GalleryPanel: View {
    let chat: String
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss

    private var files: [Artifact] {
        store.artifacts.filter { file in
            if let id = file.conversationId { return id == chat }
            guard let id = file.messageId else { return false }
            return store.messageById(id)?.conversationId == chat
        }.sorted { ($0.createdAt ?? 0) > ($1.createdAt ?? 0) }
    }

    var body: some View {
        let items = files
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    if items.isEmpty { Text("Nenhum arquivo nesta conversa.").foregroundStyle(Theme.text2) }
                    ForEach(items) { file in ArtifactStrip(artifacts: [file]) }
                }.padding()
            }
            .navigationTitle("Mídias e arquivos")
            .toolbar { Button("Fechar") { dismiss() } }
            .onChange(of: store.page) { if store.page != nil { dismiss() } }
        }
    }
}

private struct FavoritesPanel: View {
    let chat: String
    @Environment(Store.self) private var store
    @Environment(\.tab) private var tab
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let items = store.favorites.filter { $0.chat == chat }
        NavigationStack {
            List {
                if items.isEmpty { Text("Nenhuma mensagem favorita.").foregroundStyle(Theme.text2) }
                ForEach(items, id: \.self) { item in
                    HStack {
                        Button {
                            dismiss()
                            Task {
                                if store.messageById(item.id) == nil { _ = await store.loadOlder(chat, through: item.id) }
                                if let m = store.messageById(item.id), m.conversationId == chat { store.openResult(m, in: tab) }
                                else { store.problem = String(localized: "Mensagem indisponível. Atualize a conversa.") }
                            }
                        } label: {
                            if let m = store.messageById(item.id), m.conversationId == chat, !m.text.isEmpty {
                                Text(verbatim: m.text).lines(3, large: 6)
                            } else { Text("Abrir mensagem") }
                        }
                        Spacer()
                        Button { store.toggleFavorite(chat, item.id) } label: {
                            Image(systemName: "xmark").frame(width: 44, height: 44)
                        }.accessibilityLabel("Remover dos favoritos")
                    }.buttonStyle(.borderless)
                }
            }
            .navigationTitle("Mensagens favoritas")
            .toolbar { Button("Fechar") { dismiss() } }
        }
    }
}
