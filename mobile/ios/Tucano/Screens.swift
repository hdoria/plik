import SwiftUI
import TucanoCore
import UIKit

/// Channels and direct messages, the latest first: who's working shows it, what's new is counted.
struct ChatsScreen: View {
    @Environment(Store.self) private var store
    @Environment(\.tab) private var tab
    @State private var search = ""
    @State private var filter = Filter.all
    @State private var newChannel = false
    @State private var newConversation = false
    @FocusState private var searching: Bool

    enum Filter: CaseIterable { case all, unread, agents, channels, people }

    var body: some View {
        let people = filter == .people ? withPeople : []
        var shown = store.recentConversations.filter { matches($0) && kept($0, people) }
        // Stable sort preserves recency in both groups without changing Today.
        if !store.chatPins.isEmpty {
            shown.sort { store.chatPins.contains($0.id) && !store.chatPins.contains($1.id) }
        }
        return ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Text("Conversas").titleStyle(.screen).foregroundStyle(Theme.text)
                    Spacer()
                    Menu {
                        Button("Nova conversa", systemImage: "bubble.left") { newConversation = true }
                        Button("Novo canal", systemImage: "number") { newChannel = true }
                    } label: {
                        Image(systemName: "plus").fixedSymbol(19, .bold).foregroundStyle(Theme.onInk)
                            .frame(width: 44, height: 44).background(Theme.ink, in: Circle())
                    }
                    .accessibilityLabel("Nova conversa")
                }
                .padding(.top, 8)
                if store.paused { AgentsPaused().padding(.top, 14) }

                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(filters, id: \.self) { f in
                            Chip(title: title(f), selected: filter == f) {
                                UISelectionFeedbackGenerator().selectionChanged()
                                withAnimation(.spring(duration: 0.3)) { filter = f }
                            }
                        }
                    }
                    .padding(.horizontal, 20)
                }
                .padding(.horizontal, -20)
                .padding(.top, 16)

                searchField.padding(.top, 12)

                LazyVStack(spacing: 4) {
                    ForEach(shown) { c in
                        NavigationLink(value: Route.chat(c.id)) { row(c) }.buttonStyle(.plain)
                    }
                }
                .padding(.top, 14)

                if !search.isEmpty && filter == .all { FindResults(query: search) }
                if shown.isEmpty && (search.isEmpty || filter != .all) {
                    Text(emptyMessage)
                        .textStyle(.body).foregroundStyle(Theme.text3)
                        .frame(maxWidth: .infinity).padding(.top, 40)
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 16)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.bg)
        .refreshable { await store.reload() }
        .navigationTitle("Conversas")
        .toolbar(.hidden, for: .navigationBar)
        .sheet(isPresented: $newChannel) { NewChannelSheet { store.go(.chat($0), in: tab) } }
        .sheet(isPresented: $newConversation) { NewConversationSheet { store.go(.chat($0), in: tab) } }
    }

    // People only on a Tucano with people.
    private var filters: [Filter] { store.isShared ? Filter.allCases : [.all, .unread, .agents, .channels] }

    private func title(_ f: Filter) -> String {
        switch f {
        case .all: String(localized: "Tudo")
        case .unread: String(localized: "Não lidas")
        case .agents: String(localized: "Agentes")
        case .channels: String(localized: "Canais")
        case .people: String(localized: "Pessoas")
        }
    }

    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").symbol(15, .semibold).foregroundStyle(Theme.text3)
            TextField("Buscar conversas", text: $search).focused($searching).submitLabel(.search).autocorrectionDisabled()
            if !search.isEmpty {
                Button { search = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.text3).frame(width: 32, height: 32) }
                    .buttonStyle(.plain).accessibilityLabel("Limpar a busca")
            }
        }
        .textStyle(.field)
        .padding(.leading, 14).padding(.trailing, 6)
        .frame(minHeight: 44)
        .background(Theme.sunk, in: Capsule())
        .frame(maxWidth: .infinity)
        // While searching the tab bar steps aside for the keyboard: Cancelar gets out of it.
        .safeAreaInset(edge: .trailing, spacing: 8) {
            if searching {
                Button("Cancelar") { search = ""; searching = false }.textStyle(.bar, .medium).foregroundStyle(Theme.actionText)
                    .transition(.move(edge: .trailing).combined(with: .opacity))
            }
        }
        .animation(.spring(duration: 0.25), value: searching)
    }

    private var emptyMessage: LocalizedStringKey {
        if filter == .unread {
            return search.isEmpty ? "Você está em dia." : "Nenhuma conversa não lida com esse nome."
        }
        return search.isEmpty ? "Nenhuma conversa aqui ainda." : "Nenhuma conversa com esse nome."
    }

    private func matches(_ c: Conversation) -> Bool { search.isEmpty || store.title(of: c).localizedCaseInsensitiveContains(search) }

    private func kept(_ c: Conversation, _ withPeople: Set<String>) -> Bool {
        switch filter {
        case .all: true
        case .unread: c.unread > 0
        case .agents: !c.isChannel && store.agent(c.name) != nil
        case .channels: c.isChannel
        case .people: (!c.isChannel && store.agent(c.name) == nil && store.person(c.name) != nil) || withPeople.contains(c.id)
        }
    }

    /// The conversations someone else of the team wrote in.
    private var withPeople: Set<String> {
        Set(store.messages.values.filter { $0.author.personId != nil && !store.isMine($0.author) }.map(\.conversationId))
    }

    private func writer(_ c: Conversation) -> String? {
        if !c.isChannel { return store.agent(c.name)?.name }
        let busy = store.workingIn(c.id).compactMap { store.agent($0)?.name }
        return busy.count > 1 ? String(localized: "\(busy[0]) e mais \(busy.count - 1)") : busy.first
    }

    private func row(_ c: Conversation) -> some View {
        let last = store.last(in: c.id)
        let author = last.flatMap { store.agent($0.author.agentId) }
        let work = store.working.first { $0.conversationId == c.id }
        let busy = work != nil
        let agent = c.isChannel ? nil : store.agent(c.name)
        return HStack(spacing: 14) {
            face(c, busy)
            VStack(alignment: .leading, spacing: 2) {
                SideOrStack(alignment: .firstTextBaseline, spacing: 8, stacked: 2, from: agent?.shownInTest == true ? .xLarge : .accessibility1) {
                    Text(c.isChannel ? "# \(c.name)" : store.title(of: c)).textStyle(.message, .bold).foregroundStyle(Theme.text).lines(1)
                    if let agent { TestBadge(agent: agent) }
                    SideOnly { Spacer(minLength: 0) }
                    if store.chatPins.contains(c.id) {
                        Image(systemName: "pin.fill").font(.caption).foregroundStyle(Theme.text2)
                            .accessibilityLabel("Conversa fixada")
                    }
                    if let last { Text(When.ago(last.at)).textStyle(.note).foregroundStyle(c.unread > 0 ? Theme.actionText : Theme.text3) }
                }
                HStack(spacing: 8) {
                    if let work {
                        let word = Activity.word(work)
                        Text(c.isChannel ? writer(c).map { "\($0) · \(word)" } ?? word : word)
                            .textStyle(.body, .semibold).foregroundStyle(Theme.actionText).lines(1)
                            .contentTransition(.opacity)
                    } else {
                        preview(last, author).textStyle(.body).foregroundStyle(c.unread > 0 ? Theme.text : Theme.text2).lines(1, large: 2)
                    }
                    Spacer(minLength: 0)
                    if store.silenced(c.id) {
                        Image(systemName: "bell.slash.fill").font(.caption).foregroundStyle(Theme.text2)
                            .accessibilityLabel("Conversa silenciada")
                    }
                    if c.unread > 0 {
                        Text("\(c.unread)").textStyle(.label, .bold).foregroundStyle(.white).monospacedDigit()
                            .padding(.horizontal, 6).frame(minWidth: 22, minHeight: 22)
                            .background(Theme.actionFill, in: Capsule())
                            .accessibilityLabel(String(localized: "\(c.unread) novas"))
                    }
                }
            }
        }
        .padding(.vertical, 12).padding(.horizontal, 10)
        .background { if busy { RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Theme.panel) } }
        .contentShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .padding(.horizontal, -10)
    }

    @ViewBuilder private func face(_ c: Conversation, _ busy: Bool) -> some View {
        if c.isChannel {
            GroupFace(agents: c.members.compactMap { store.agent($0) }, size: 52, working: busy, ring: busy ? Theme.panel : Theme.bg)
        } else if let a = store.agent(c.name) {
            AgentFace(agent: a, size: 52, working: busy)
        } else if let p = store.person(c.name) {
            // The title is the agent's name, and of a person only "Conversa".
            PersonFace(person: p, size: 52, alone: true)
        } else {
            AgentFace(agent: nil, size: 52)
        }
    }

    /// The last message, short: who wrote it (in bold, in a channel), then what.
    private func preview(_ m: Message?, _ author: Agent?) -> Text {
        guard let m else { return Text("Nenhuma mensagem ainda") }
        // In a DM the name is already the title.
        let inChannel = store.conversation(m.conversationId)?.isChannel == true
        let who = store.isMine(m.author) ? String(localized: "Você") : m.author.personId.map { store.name(ofPerson: $0) } ?? (inChannel ? author?.name : nil)
        let text = m.text.replacingOccurrences(of: #"[*_`#>]"#, with: "", options: .regularExpression).replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespacesAndNewlines)
        let shown = text.isEmpty ? "…" : text
        guard let who else { return Text(verbatim: shown) }
        return Text(verbatim: "\(who): ").fontWeight(.semibold).foregroundStyle(Theme.text) + Text(verbatim: shown)
    }
}

/// A channel's face: two of its members, one over the other's corner, as a group shows in a chat list.
/// Beside it is the channel's name and never theirs, so it says them.
struct GroupFace: View {
    let agents: [Agent]
    var size: CGFloat = 52
    var working = false
    var ring: Color = Theme.bg // what's behind it, for the cut between the two faces

    var body: some View {
        let small = size * 0.65
        ZStack {
            if agents.count >= 2 {
                AgentFace(agent: agents[0], size: small).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                AgentFace(agent: agents[1], size: small)
                    .overlay(RoundedRectangle(cornerRadius: small * 0.3 + 3, style: .continuous).strokeBorder(ring, lineWidth: 3).padding(-3))
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
            } else if let a = agents.first {
                AgentFace(agent: a, size: size)
            } else {
                Text("#").fixedSymbol(size * 0.45, .bold).foregroundStyle(Theme.text2).frame(width: size, height: size).background(Theme.chip, in: RoundedRectangle(cornerRadius: size * 0.34, style: .continuous))
            }
        }
        .frame(width: size, height: size)
        .overlay { if working { WorkingRing(corner: size * 0.4).padding(-4) } }
        .accessibilityElement()
        .accessibilityLabel(agents.prefix(3).map(\.name).joined(separator: ", "))
    }
}

/// The team: its agents as cards of their color, the people, and what the team knows (the wiki).
struct TeamScreen: View {
    @Environment(Store.self) private var store
    @Environment(\.tab) private var tab
    @State private var picked = 0 // 0 Agentes, 1 Pessoas, 2 Wiki
    @State private var creating = false
    @State private var importing = false
    @State private var meeting = false // the Tuca making a new agent with you
    @State private var inviting = false
    @Namespace private var segment
    /// Two, or one when larger text leaves no room in half the width for a word of ten letters and the card's margins.
    private var columns: [GridItem] {
        if chosen > .large, !chosen.isAccessibilitySize { return [GridItem(.adaptive(minimum: TextStyle.card.points(at: chosen) * 6 + 32), spacing: 12)] }
        return Array(repeating: GridItem(.flexible(), spacing: 12), count: chosen.isAccessibilitySize ? 1 : 2)
    }
    @Environment(\.dynamicTypeSize) private var chosen

    var body: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Text("Time").titleStyle(.screen).foregroundStyle(Theme.text)
                    Spacer()
                    action
                }
                .frame(minHeight: 44)
                AgentsPaused()
                picker
            }
            .padding(.horizontal, 20).padding(.top, 8).padding(.bottom, part == 0 ? 0 : 10)

            switch part {
            case 1: ScrollView { PeopleContent(inviting: $inviting).padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 120) }.refreshable { await store.reload() }
            case 2: WikiScreen(embedded: true)
            default: agents
            }
        }
        .background(Theme.bg)
        .navigationTitle("Time")
        .toolbar(.hidden, for: .navigationBar)
        .sheet(isPresented: $creating) { AgentEditor(existing: nil) { if let id = $0 { store.go(.agent(id), in: tab) } } }
        .sheet(isPresented: $importing) { AgentImport(store: store) }
        .sheet(isPresented: $meeting) { FirstAgentFlow(done: { meeting = false }).environment(store) }
    }

    private var part: Int { picked == 2 && !store.has(.wiki) ? 0 : picked }
    private var parts: [String] { [String(localized: "Agentes"), String(localized: "Pessoas")] + (store.has(.wiki) ? [String(localized: "Wiki")] : []) }

    /// Agentes · Pessoas · Wiki: a track, the chosen one a light capsule.
    private var picker: some View {
        HStack(spacing: 0) {
            ForEach(Array(parts.enumerated()), id: \.offset) { i, title in
                Button {
                    guard part != i else { return }
                    UISelectionFeedbackGenerator().selectionChanged()
                    withAnimation(.spring(duration: 0.3)) { picked = i }
                } label: {
                    Text(title).textStyle(.segment, part == i ? .bold : .semibold)
                        .foregroundStyle(part == i ? Theme.text : Theme.text2)
                        .frame(maxWidth: .infinity, minHeight: 38)
                        .background {
                            if part == i {
                                Capsule().fill(Theme.panel).shadow(color: .black.opacity(0.10), radius: 1.5, y: 1)
                                    .matchedGeometryEffect(id: "chosen", in: segment)
                            }
                        }
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(part == i ? .isSelected : [])
            }
        }
        .padding(4)
        .background(Theme.sunk, in: Capsule())
    }

    /// The round button by the title: what to add in the part you're in.
    @ViewBuilder private var action: some View {
        switch part {
        case 1:
            if store.startsInvites {
                Button { inviting = true } label: { round("person.badge.plus") }.accessibilityLabel("Convidar")
            }
        case 2:
            WikiAddMenu { round("plus") }.accessibilityLabel("Adicionar à wiki")
        default:
            if store.managesAgents {
                Menu {
                    Button("Novo agente com a Tuca", systemImage: "sparkles") { meeting = true }
                    Button("Criar do zero", systemImage: "square.and.pencil") { creating = true }
                    if store.importsAgents { Button("Importar de um arquivo", systemImage: "square.and.arrow.down") { importing = true } }
                } label: { round("plus") }
                .accessibilityLabel("Novo agente")
            }
        }
    }

    private func round(_ icon: String) -> some View {
        Image(systemName: icon).fixedSymbol(18, .bold).foregroundStyle(Theme.onInk)
            .frame(width: 44, height: 44).background(Theme.ink, in: Circle())
    }

    private var agents: some View {
        ScrollView {
            if store.team.isEmpty, !store.managesAgents { ContentUnavailableView("Nenhum agente ainda", systemImage: "person.2") }
            LazyVGrid(columns: columns, spacing: 12) {
                ForEach(store.team) { a in
                    NavigationLink(value: Route.agent(a.id)) { card(a) }.buttonStyle(.plain)
                }
                if store.managesAgents {
                    Button { meeting = true } label: { newAgent }.buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 20).padding(.top, 18).padding(.bottom, 20)
        }
        .refreshable { await store.reload() }
    }

    private func card(_ a: Agent) -> some View {
        let presence = store.presence(of: a.id)
        let working = presence.isWorking
        return VStack(alignment: .leading, spacing: 0) {
            SideOrStack(alignment: .top, stacked: 10, from: .xLarge) {
                AgentFace(agent: a, size: 64, working: working)
                SideOnly { Spacer(minLength: 0) }
                TestBadge(agent: a)
            }
            Text(a.name).titleStyle(.card).foregroundStyle(Theme.text).lines(1, shrink: 0.8).padding(.top, 14)
            Text(a.role).textStyle(.note, .semibold).foregroundStyle(Theme.agentText(a.color, custom: a.customColor)).lines(2)
            Spacer(minLength: 8)
            Text(presence.line).textStyle(.note, presence == .waiting ? .semibold : .regular)
                .foregroundStyle(presence == .waiting ? Theme.actionText : Theme.text2).lines(1)
        }
        .padding(16)
        .frame(maxWidth: .infinity, minHeight: 196, alignment: .topLeading)
        .background(Theme.agentSoft(a.color, custom: a.customColor), in: RoundedRectangle(cornerRadius: 28, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    /// A new one, made with the Tuca.
    private var newAgent: some View {
        VStack(spacing: 12) {
            Image("Toucan").resizable().scaledToFill().frame(width: 52, height: 52).clipShape(RoundedRectangle(cornerRadius: 17, style: .continuous))
            VStack(spacing: 4) {
                Text("Novo agente").textStyle(.body, .bold).foregroundStyle(Theme.text)
                Text("Você diz o que ele faz e como trabalha").textStyle(.note).foregroundStyle(Theme.text2).multilineTextAlignment(.center)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, minHeight: 196)
        .overlay(RoundedRectangle(cornerRadius: 28, style: .continuous).strokeBorder(Theme.track, style: StrokeStyle(lineWidth: 2, dash: [7, 5])))
        .contentShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

struct UsageBar: View {
    let used: Double
    let limit: Double
    var body: some View {
        let share = limit > 0 ? min(used / limit, 1) : 0
        VStack(alignment: .leading, spacing: 4) {
            GeometryReader { g in
                ZStack(alignment: .leading) {
                    Capsule().fill(Theme.border)
                    Capsule().fill(share > 0.85 ? Theme.danger : Theme.accent).frame(width: max(4, g.size.width * share))
                }
            }
            .frame(height: 5)
            Text("\(Self.tokens(used)) de \(Self.tokens(limit)) no mês").font(.caption2).foregroundStyle(Theme.text3)
        }
    }

    // 190k, 20,2 mi, 20 bi: the way the desktop says it (20.2M in English).
    static func tokens(_ n: Double) -> String {
        func one(_ v: Double) -> String { v.said(.number.precision(.fractionLength(0...1))) }
        if n >= 1_000_000_000 { return String(localized: "\(one(n / 1_000_000_000)) bi") }
        if n >= 1_000_000 { return String(localized: "\(one(n / 1_000_000)) mi") }
        if n >= 1000 { return "\(Int(n / 1000))k" }
        return "\(Int(n))"
    }
}

/// One agent: who it is and what it's doing, a conversation a tap away; what it did this month, what
/// it may use, what it does on its own.
struct AgentScreen: View {
    let agentId: String
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.tab) private var tab
    @State private var editing = false
    @State private var exporting = false
    @State private var restoring = false
    @State private var opening = false
    @State private var routine: Routine?

    var body: some View {
        if let a = store.agent(agentId) {
            ScrollView {
                VStack(spacing: 0) {
                    hero(a)
                    VStack(alignment: .leading, spacing: 22) {
                        if a.shownInTest { AgentInTestOnPage(agent: a) }
                        if let last = store.messages.values.filter({ $0.author.agentId == a.id && $0.isAnswer }).max(by: { $0.at < $1.at }) {
                            Button { store.openResult(last) } label: {
                                VStack(alignment: .leading, spacing: 8) {
                                    HStack {
                                        Text("Última entrega").font(.subheadline.bold())
                                        Spacer()
                                        Text(When.ago(last.at)).font(.caption)
                                        Image(systemName: "chevron.right").font(.caption)
                                    }.foregroundStyle(Theme.actionText)
                                    Text(last.text).multilineTextAlignment(.leading).lines(3, large: 6).font(.callout).foregroundStyle(Theme.text2)
                                }.card()
                            }.buttonStyle(.plain)
                        }
                        if a.limit > 0 && a.used >= a.limit && store.isAdmin {
                            Button("Limite mensal atingido. Ver uso") { store.go(.usage) }
                        }
                        month(a)
                        AgentAiLimit(agent: a).id(a.id)
                        tools(a)
                        routines(a)
                        AgentMemoriesOf(agent: a).id(a.id)
                        details(a)
                    }
                    .padding(.horizontal, 20).padding(.top, 20).padding(.bottom, 28)
                }
            }
            .background(Theme.bg)
            .navigationBarTitleDisplayMode(.inline)
            // Archived or brought back, who may use a computer is another list.
            .task(id: a.archived) { await store.computers.read() }
            .toolbar {
                if store.exportsAgents && !a.archived && !a.deleted {
                    ToolbarItem(placement: .primaryAction) { Button { exporting = true } label: { Image(systemName: "square.and.arrow.up") }.accessibilityLabel("Exportar") }
                }
                if let change = store.offers(a) {
                    ToolbarItem(placement: .primaryAction) {
                        if change == .edit {
                            Button { editing = true } label: { Image(systemName: "pencil") }.accessibilityLabel(String(localized: "Editar \(a.name)"))
                        } else if store.serves("archiveAgent") {
                            // Archiving is in the editor.
                            Button { restoring = true } label: { Image(systemName: "arrow.uturn.backward") }.accessibilityLabel("Trazer de volta pro time")
                        }
                    }
                }
            }
            .toolbarBackground(.hidden, for: .navigationBar)
            .sheet(isPresented: $editing) { AgentEditor(existing: a) }
            .sheet(isPresented: $exporting) { AgentExport(store: store, agent: a) }
            .confirmationDialog("Trazer de volta pro time", isPresented: $restoring, titleVisibility: .visible) {
                Button("Trazer de volta") { Task { do { try await store.archiveAgent(a.id, false) } catch { store.problem = error.localizedDescription } } }
            }
            .sheet(item: $routine) { OpenRoutine(routine: $0) }
            #if DEBUG
            .onAppear { if ProcessInfo.processInfo.environment["TUCANO_EDIT"] != nil, store.offers(a) == .edit { editing = true } }
            #endif
        } else {
            // Removed while its page was open: said, and back.
            ContentUnavailableView("Esse agente não está mais no time", systemImage: "person.crop.circle.badge.xmark")
                .background(Theme.bg)
                .task { try? await Task.sleep(nanoseconds: 1_200_000_000); dismiss() }
        }
    }

    /// The agent, big, on a light of its color: alive (a drawn one follows your finger), what it's
    /// doing, and the conversation.
    private func hero(_ a: Agent) -> some View {
        let presence = store.presence(of: a.id)
        let working = presence.isWorking
        let tint = Theme.agent(a.color, custom: a.customColor)
        let status = presence == .free ? a.role : [a.role, presence.line.lowercased()].filter { !$0.isEmpty }.joined(separator: " · ")
        return VStack(spacing: 0) {
            Group {
                if a.avatar != nil && a.picture == nil && a.kind != "tuca" {
                    ZStack {
                        LinearGradient(colors: [tint.opacity(0.30), tint.opacity(0.12)], startPoint: .topLeading, endPoint: .bottomTrailing)
                        DrawnAgent(agent: a, live: true, mood: working ? "thinking" : "idle", follow: true).padding(9)
                    }
                    .frame(width: 100, height: 100)
                    .background(Theme.panel)
                    .clipShape(RoundedRectangle(cornerRadius: 34, style: .continuous))
                    .overlay { if working { WorkingRing(color: tint, corner: 40, width: 3).padding(-6) } }
                } else {
                    AgentFace(agent: a, size: 100)
                        .overlay { if working { WorkingRing(color: tint, corner: 40, width: 3).padding(-6) } }
                }
            }
            .shadow(color: tint.opacity(0.30), radius: 14, y: 12)
            Text(a.name).titleStyle(.page).foregroundStyle(Theme.text).padding(.top, 14)
            if !status.isEmpty {
                Text(status).textStyle(.body, .semibold).foregroundStyle(Theme.agentText(a.color, custom: a.customColor))
                    .multilineTextAlignment(.center).padding(.top, 2)
            }
            if a.shownInTest { TestBadge(agent: a).padding(.top, 8) }
            Button {
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                guard !opening else { return }
                opening = true
                Task {
                    if let c = await store.dm(with: a) { store.go(.chat(c), in: tab, behind: true) }
                    opening = false
                }
            } label: {
                Label("Conversar", systemImage: "bubble.left.fill").textStyle(.message, .bold).foregroundStyle(Theme.onInk).pillLabel()
                    .padding(.horizontal, 26).frame(minHeight: 50)
                    .background(Theme.ink, in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "Conversar com \(a.name)"))
            .padding(.top, 16)
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 20).padding(.top, 4).padding(.bottom, 22)
        .background {
            // Up past the top, so pulling the page down shows more of the color, not the paper.
            UnevenRoundedRectangle(bottomLeadingRadius: 36, bottomTrailingRadius: 36, style: .continuous)
                .fill(Theme.agentSoft(a.color, custom: a.customColor)).padding(.top, -600)
        }
    }

    /// Este mês: the requests it took, and how much of its limit it used. On PostgreSQL the agent itself comes with no count,
    /// and its limit has a card of its own (AgentAiLimit).
    private func month(_ a: Agent) -> some View {
        let start = Calendar.current.dateInterval(of: .month, for: .now)?.start ?? .distantPast
        let replies = store.messages.values.filter { $0.author.agentId == a.id && $0.isAnswer && $0.date >= start }.count
        return VStack(alignment: .leading, spacing: 10) {
            GroupLabel(text: String(localized: "Este mês"))
            SideOrStack(alignment: .top, spacing: 10, stacked: 10) {
                stat("\(replies)", replies == 1 ? String(localized: "pedido feito") : String(localized: "pedidos feitos"))
                    .frame(maxWidth: .infinity, alignment: .leading)
                if !store.onPostgres { spent(a) }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func spent(_ a: Agent) -> some View {
        let share = a.limit > 0 ? min(a.used / a.limit, 1) : 0
        return VStack(alignment: .leading, spacing: 0) {
            if a.limit > 0 {
                Text("\(Int((share * 100).rounded()))%").titleStyle(.figure).foregroundStyle(Theme.text)
                Text("do limite de \(UsageBar.tokens(a.limit))").textStyle(.note).foregroundStyle(Theme.text2).lines(1, shrink: 0.85)
                GeometryReader { g in
                    ZStack(alignment: .leading) {
                        Capsule().fill(Theme.sunk)
                        Capsule().fill(share > 0.85 ? Theme.danger : Theme.agent(a.color, custom: a.customColor)).frame(width: max(6, g.size.width * share))
                    }
                }
                .frame(height: 6).padding(.top, 8)
            } else {
                Text(UsageBar.tokens(a.used)).titleStyle(.figure).foregroundStyle(Theme.text)
                Text("tokens, sem limite").textStyle(.note).foregroundStyle(Theme.text2)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.panel, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private func stat(_ value: String, _ label: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(value).titleStyle(.figure).foregroundStyle(Theme.text)
            Text(label).textStyle(.note).foregroundStyle(Theme.text2)
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Theme.panel, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    /// Pode usar: the web, the computer, the connectors it was given and how.
    private func tools(_ a: Agent) -> some View {
        let web = a.raw["web"].map { $0 != .bool(false) } ?? true
        let grants: [(Connector, String)] = {
            guard case .object(let g)? = a.raw["grants"] else { return [] }
            return g.compactMap { id, level in
                guard let level = level.plain, level != "none", let c = store.connectors.first(where: { $0.id == id }) else { return nil }
                return (c, level)
            }
            .sorted { $0.0.name.localizedCompare($1.0.name) == .orderedAscending }
        }()
        let teal = Theme.agentText("teal"), tealSoft = Theme.agentSoft("teal")
        let computer = store.computers.standing(a)
        let wiki = a.wikiReading
        return VStack(alignment: .leading, spacing: 10) {
            GroupLabel(text: String(localized: "Pode usar"))
            VStack(spacing: 0) {
                if web { tool("globe", teal, tealSoft, String(localized: "Web"), String(localized: "Liberado"), teal) }
                if let computer {
                    tool("desktopcomputer", teal, tealSoft, String(localized: "Computador"), computer.word, computer == .ready ? teal : Theme.warn)
                }
                if let wiki {
                    tool("book.closed", teal, tealSoft, String(localized: "Wiki"), wiki == .read ? String(localized: "Só lê") : String(localized: "Acesso desconhecido"), wiki == .read ? teal : Theme.warn)
                }
                ForEach(grants, id: \.0.id) { c, level in
                    let writes = level == "read_write"
                    tool(Self.icon(c.name), Theme.actionText, Theme.accentSoft, c.name, writes ? String(localized: "Lê e escreve") : String(localized: "Só lê"), writes ? Theme.actionText : teal)
                }
                if !web && computer == nil && wiki == nil && grants.isEmpty {
                    Text("Só conversa: não usa ferramentas.").textStyle(.body).foregroundStyle(Theme.text3)
                        .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading)
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 4)
            .background(Theme.panel, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        }
    }

    private func tool(_ icon: String, _ tint: Color, _ fill: Color, _ name: String, _ access: String, _ accessColor: Color) -> some View {
        HStack(spacing: 12) {
            IconTile(systemImage: icon, tint: tint, fill: fill, size: 32)
            SideOrStack(spacing: 12, stacked: 2, margin: 8) {
                Text(name).textStyle(.body, .semibold).foregroundStyle(Theme.text).lines(1)
                SideOnly { Spacer(minLength: 8) }
                Text(access).textStyle(.detail, .semibold).foregroundStyle(accessColor).multilineTextAlignment(.trailing)
            }
        }
        .frame(minHeight: 54)
        .accessibilityElement(children: .combine)
    }

    /// A connector's picture, from its name: mail, calendar, files…
    static func icon(_ name: String) -> String {
        let n = name.lowercased()
        if n.contains("mail") { return "envelope" }
        if n.contains("calend") || n.contains("agenda") { return "calendar" }
        if n.contains("drive") || n.contains("doc") || n.contains("notion") { return "doc.text" }
        if n.contains("sheet") || n.contains("planilha") { return "tablecells" }
        if n.contains("github") || n.contains("gitlab") { return "chevron.left.forwardslash.chevron.right" }
        if n.contains("slack") || n.contains("discord") { return "number" }
        if n.contains("whatsapp") || n.contains("telegram") { return "bubble.left" }
        return "puzzlepiece.extension"
    }

    /// Faz sozinha: its routines, and when each runs next.
    @ViewBuilder private func routines(_ a: Agent) -> some View {
        let mine = store.routines.filter { $0.agentId == a.id }.sorted { ($0.nextAt ?? .infinity) < ($1.nextAt ?? .infinity) }
        if !mine.isEmpty, store.has(.routines) {
            VStack(alignment: .leading, spacing: 10) {
                GroupLabel(text: a.feminine ? String(localized: "Faz sozinha") : String(localized: "Faz sozinho"))
                VStack(spacing: 8) {
                    ForEach(mine) { r in
                        Button { if store.opens(r) { routine = r } } label: { routineRow(r, a) }
                            .buttonStyle(.plain)
                    }
                }
            }
        }
    }

    private func routineRow(_ r: Routine, _ a: Agent) -> some View {
        let when = !r.enabled ? String(localized: "Desligada") : r.nextAt.map { When.ahead($0) } ?? String(localized: "Quando acontecer")
        let place = store.conversation(r.conversationId).map { $0.isChannel ? String(localized: "\(when) · no #\($0.name)") : String(localized: "\(when) · na conversa") } ?? when
        return HStack(spacing: 12) {
            IconTile(systemImage: "clock", tint: Theme.agentText(a.color, custom: a.customColor), fill: Theme.agentSoft(a.color, custom: a.customColor), size: 32)
            VStack(alignment: .leading, spacing: 1) {
                Text(r.name).textStyle(.body, .semibold).foregroundStyle(r.enabled ? Theme.text : Theme.text3).lines(1)
                Text(place).textStyle(.note).foregroundStyle(Theme.text3).lines(1)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16).padding(.vertical, 14)
        .background(Theme.panel, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    /// The rest: how it's called, which model thinks for it (the server tells that only to who manages agents).
    private func details(_ a: Agent) -> some View {
        let ai = AiChoice(a.raw["ai"])
        return VStack(alignment: .leading, spacing: 10) {
            GroupLabel(text: String(localized: "Detalhes"))
            VStack(spacing: 0) {
                info(String(localized: "Nome pra chamar"), "@\(a.handle)")
                if store.managesAgents { info(String(localized: "Modelo"), ai.map { AiCatalog.shared.model($0)?.name ?? $0.model } ?? String(localized: "padrão")) }
            }
            .padding(.horizontal, 16).padding(.vertical, 4)
            .background(Theme.panel, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        }
    }

    private func info(_ k: String, _ v: String) -> some View {
        SideOrStack(margin: 8) { Text(k).foregroundStyle(Theme.text2); SideOnly { Spacer() }; Text(v).fontWeight(.semibold).foregroundStyle(Theme.text).lines(1) }
            .textStyle(.body)
            .frame(minHeight: 48)
            .accessibilityElement(children: .combine)
    }
}

/// The routines: on and off, and running one now.
struct RoutinesScreen: View {
    @Environment(Store.self) private var store
    @State private var editing: Routine?
    @State private var adding = false
    var body: some View {
        List {
            if let off = store.agentsOff { PausedNow(off: off).listRowBackground(Color.clear).listRowSeparator(.hidden) }
            FormRows(kind: .routine, resume: { adding = true }) { id in
                if let r = store.routines.first(where: { $0.id == id }), store.opens(r) { editing = r }
            }
            ForEach(store.routines.sorted { $0.name < $1.name }) { r in
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        AgentFace(agent: store.agent(r.agentId), size: 28, alone: true)
                        VStack(alignment: .leading, spacing: 0) {
                            if store.forms.pending(.routine, r.id) { Text("Continuar rascunho").font(.caption).foregroundStyle(Theme.tint) }
                            Text(r.name).font(.headline)
                            if store.isShared { Text(r.isTeams ? "do canal" : r.owner == nil || r.owner == store.you ? "sua" : "de \(store.name(ofPerson: r.owner))").font(.caption2).foregroundStyle(Theme.text3) }
                        }
                        Spacer()
                        if store.canEdit(r) {
                            Toggle("", isOn: Binding(get: { r.enabled }, set: { on in Task { await store.setEnabled(r, on) } })).labelsHidden().tint(Theme.tint)
                        }
                    }
                    Text(r.prompt).font(.subheadline).foregroundStyle(Theme.text2).lines(3, large: 6)
                    if let c = store.conversation(r.conversationId) {
                        Button {
                            if let message = store.timeline(c.id).last(where: { $0.author == .routine(r.id) }) {
                                store.openResult(message)
                            } else { store.go(.chat(c.id)) }
                        } label: {
                            Label([store.title(of: c), r.lastAt.map { String(localized: "Última execução · \(When.ago($0))") }].compactMap { $0 }.joined(separator: " · "), systemImage: "bubble.left")
                        }.buttonStyle(.bordered).font(.caption)
                    }
                    HStack {
                        Text(r.enabled ? (r.nextAt.map { String(localized: "Próxima: \(When.ahead($0))") } ?? String(localized: "Quando acontecer")) : String(localized: "Desligada")).font(.caption).foregroundStyle(Theme.text3)
                        Spacer()
                        if r.isTeams, let you = store.you {
                            let on = r.watchers.contains(you)
                            Button(on ? "Avisando você" : "Me avise", systemImage: on ? "bell.fill" : "bell") { Task { await store.watch(r, !on) } }.font(.caption.weight(.semibold)).buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.small).tint(on ? Theme.actionText : Theme.text2)
                        }
                        if store.runs(r) {
                            Button("Rodar agora", systemImage: "play.fill") { Task { await store.run(r) } }.font(.caption.weight(.semibold)).buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.small).tint(Theme.actionText).disabled(store.isAsking(r))
                        }
                    }
                }
                .padding(.vertical, 6)
                .contentShape(Rectangle())
                .onTapGesture {
                    guard !store.isAsking(r) else { return } // a tap on a button that is off lands here
                    if store.opens(r) { editing = r }
                }
                .listRowBackground(Theme.panel)
            }
            if store.routines.isEmpty {
                ContentUnavailableView("Nenhuma rotina", systemImage: "clock.arrow.circlepath", description: Text("Uma rotina pede algo a um agente em horários certos, ou quando algo novo aparece num conector.")).listRowBackground(Color.clear)
            }
        }
        .scrollContentBackground(.hidden).background(Theme.bg)
        .announces(store.agentsOff?.words)
        .navigationTitle("Rotinas")
        .toolbar { ToolbarItem(placement: .primaryAction) { Button("Nova", systemImage: "plus") { adding = true } } }
        .sheet(item: $editing) { OpenRoutine(routine: $0) }
        .sheet(isPresented: $adding) { RoutineEditor(existing: nil) }
    }
}

/// What agents propose and waits for a yes, then how the others this phone has seen ended, the newest first.
/// With `only`, what was asked for with that message: a tap there never leads to another one's card.
struct ApprovalsScreen: View {
    var only: (conversationId: String, requestId: String)?
    @Environment(Store.self) private var store
    var body: some View {
        let proposals = (store.proposals() + store.endedProposals).asked(with: only?.requestId)
        let among = proposals.map { $0.standsAs(paused: store.paused) }.joined(separator: ",")
        List {
            ForEach(proposals) { r in
                Section { ProposalView(reply: r, among: among).padding(.vertical, 6).listRowBackground(Theme.panel) }
            }
        }
        .overlay {
            if let only, proposals.isEmpty, store.knowsProposals(only.conversationId) {
                ContentUnavailableView("Este pedido não espera mais a sua decisão.", systemImage: "checkmark.shield")
            }
        }
        // Its conversation left the screen under this one, so nothing else reads it when the line comes back.
        .task(id: store.isLive) { if let only, store.isLive { await store.refreshReplies(only.conversationId) } }
        .scrollContentBackground(.hidden).background(Theme.bg)
        .navigationTitle("Aprovações")
    }
}

/// Where a tap goes, inside a tab.
enum Route: Hashable {
    case chat(String)
    case thread(String, String) // a channel's thread: the conversation, its first message
    case agent(String)
    case wiki(String)
    case wikiChange(String, waiting: Bool = false) // `waiting`: opened from what needs this person, so once it is decided the ones that still wait are shown
    case wikiHistory(String)
    case connector(String)
    case skill(String)
    case aiAccount(String)
    case approval(String, String) // what was asked for with one message, alone, from the step of a routine's run that waits: the conversation, the message
    case routines, memory, approvals, connectors, wikiChanges, skills, inbox, usage, wikiReview, wikiSources, wikiSchema, aiAccounts, people, computers

    /// The area the screen belongs to, which this server may not have. nil: every server has it, or it asks by itself.
    var area: Served.Area? {
        switch self {
        case .wiki, .wikiChange, .wikiChanges, .wikiHistory, .wikiReview, .wikiSources, .wikiSchema: .wiki
        case .memory: .memory
        case .skill, .skills: .skills
        case .routines: .routines
        case .chat, .thread, .agent, .connector, .connectors, .approvals, .approval, .inbox, .usage, .aiAccounts, .aiAccount, .people, .computers: nil
        }
    }

    /// A conversation or a thread: their own bottom (the composer), no tab bar.
    var isConversation: Bool { conversation != nil }

    /// Something of its own stays at its bottom, over the tab bar or in its place: it says how the line is by itself (LineNotice).
    var hasOwnBottom: Bool { if case .wikiChange = self { true } else { isConversation } }

    /// The conversation the screen is of, a thread's too.
    var conversation: String? {
        switch self {
        case .chat(let id), .thread(let id, _): id
        default: nil
        }
    }
}
