import SwiftUI
import TucanoCore
import UIKit

/// The first tab, quiet on purpose (Hoje.dc.html): a greeting, the team at work in one line, the
/// first steps while they matter, what needs you one card at a time, and a field to ask the team.
struct TodayScreen: View {
    @Environment(Store.self) private var store
    @Binding var openConversation: String?
    @State private var answering: Question?
    @State private var limiting: Person? // whose limit is over the screen
    @State private var current: String? // the card on screen, by its need's id
    @State private var busy: String? // a question being answered with one tap
    @State private var standing = Standing() // of the questions answered here
    @State private var showingTeam = false // the one that came with the installation
    @State private var ask = ""
    @State private var selected: String?
    @State private var sending = false
    @State private var dictation = Dictation()
    @FocusState private var askFocused: Bool

    var body: some View {
        page.sheet(item: $limiting) { PersonLimitSheet(person: $0) }
    }

    private var page: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                VStack(alignment: .leading, spacing: 22) {
                    hello
                    if store.phase == .live && !store.team.isEmpty { teamLine }
                    AgentsPaused()
                    teamThatCame
                }
                if store.phase == .live { TodaySummary() }
                else if store.phase != .signedOut && !store.conversations.isEmpty {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("Conversas recentes").font(.headline)
                        Text("Dados salvos no aparelho. As pendências serão atualizadas quando a conexão voltar.").font(.callout).foregroundStyle(Theme.text2)
                        ForEach(Array(store.recentConversations.prefix(5))) { c in
                            Button { openConversation = c.id } label: {
                                HStack {
                                    Text(store.title(of: c)).font(.subheadline.bold())
                                    Spacer()
                                    Image(systemName: "chevron.right")
                                }.padding(.vertical, 8)
                            }
                        }
                    }.card()
                }
                if !needs.isEmpty {
                    needsYou.padding(.top, 8)
                } else if !anyoneWorking && store.phase == .live && store.inboxKnown {
                    allClear
                }
                if store.phase == .live { TodayFeed(); FirstSteps() }
            }
            .padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 24)
        }
        .stands($standing, among: among)
        // This screen outlives the session: a question on its way when it ended holds no button of the next one.
        .onChange(of: store.phase) { if $1 == .signedOut { busy = nil } }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.bg)
        .toolbar(.hidden, for: .navigationBar)
        .refreshable { await store.reload() }
        .lineNotice(at: .bottom)
        .safeAreaInset(edge: .bottom, spacing: 0) { if asks { askBar } }
        // Dictation that couldn't start says why (a permission, the microphone in a call).
        .onChange(of: dictation.problem) { if let p = dictation.problem { store.problem = p; dictation.problem = nil } }
        .onDisappear { dictation.stop() }
        .animation(.spring(duration: 0.4), value: needs.map(\.id))
        .onChange(of: needs.map(\.id)) { _, ids in if current.map({ !ids.contains($0) }) ?? true { current = ids.first } }
        .onAppear { if current == nil { current = needs.first?.id } }
        .sheet(item: $answering) { q in AnswerSheet(question: q) { openConversation = $0 } }
        #if DEBUG
        // Development only: the first question's sheet, to look at it in the simulator.
        .task(id: store.asked.first?.id) { if ProcessInfo.processInfo.environment["TUCANO_ANSWER"] != nil, answering == nil, let q = store.asked.first { answering = q } }
        #endif
    }

    /// The sheet stays up until its own answer, when nothing waits any more.
    @ViewBuilder private var teamThatCame: some View {
        if showingTeam || (store.readyTeam && store.phase == .live) { ReadyTeamNotice(open: $showingTeam) }
    }

    // MARK: the greeting

    private var hello: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(Date.now.said(.dateTime.weekday(.wide).day().month(.wide)).firstCapitalized)
                .textStyle(.detail, .semibold).foregroundStyle(Theme.text3)
            Text(greeting).titleStyle(.screen).foregroundStyle(Theme.text).fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
        }
    }

    private var greeting: String {
        let h = Calendar.current.component(.hour, from: .now)
        guard let name = store.me?.firstName, !name.isEmpty else {
            return h < 12 ? String(localized: "Bom dia") : h < 18 ? String(localized: "Boa tarde") : String(localized: "Boa noite")
        }
        return h < 12 ? String(localized: "Bom dia, \(name)") : h < 18 ? String(localized: "Boa tarde, \(name)") : String(localized: "Boa noite, \(name)")
    }

    // MARK: the team, in one line

    /// Who's working first: they're the news.
    private var team: [Agent] { store.team.sorted { store.isWorking($0.id) && !store.isWorking($1.id) } }
    private var busyAgents: [Agent] { store.team.filter { store.isWorking($0.id) } }
    private var anyoneWorking: Bool { !busyAgents.isEmpty }

    private var teamLine: some View {
        Button { openTeam() } label: {
            // Five squares leave the sentence a narrow column, where a larger word no longer fits.
            SideOrStack(spacing: 14, stacked: 10, from: team.count > 4 ? .xLarge : .accessibility1) {
                HStack(spacing: 8) {
                    ForEach(team.prefix(4)) { a in
                        let working = store.isWorking(a.id)
                        AgentFace(agent: a, size: 44, working: working).opacity(working ? 1 : 0.55)
                    }
                    if team.count > 4 {
                        Text("+\(team.count - 4)").fixedSymbol(14, .bold).foregroundStyle(Theme.text2)
                            .frame(width: 44, height: 44).background(Theme.chip, in: RoundedRectangle(cornerRadius: 15, style: .continuous))
                    }
                }
                .padding(.leading, 4) // the working ring
                Emphasized(text: teamSentence).textStyle(.detail).lineSpacing(2).multilineTextAlignment(.leading)
                    .contentTransition(.opacity)
                SideOnly { Spacer(minLength: 0) }
            }
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(Emphasized.attributed(teamSentence, strong: Theme.text)))
        .accessibilityAddTraits(.isButton)
    }

    /// One sentence: who's working on what, or that the team is free.
    private var teamSentence: String {
        let busy = busyAgents
        let names = busy.map { $0.name.markdownSafe }
        switch busy.count {
        case 0: return String(localized: "Seu time está livre")
        case 1:
            if store.working.contains(where: { $0.agentId == busy[0].id && $0.searching }) { return String(localized: "**\(names[0])** está pesquisando na web") }
            return String(localized: "**\(names[0])** está trabalhando")
        case 2: return String(localized: "**\(names[0])** e **\(names[1])** estão trabalhando")
        default: return String(localized: "**\(names[0])**, **\(names[1])** e mais \(busy.count - 2) estão trabalhando")
        }
    }

    /// Into whoever's working (where they're working), or the first one's conversation.
    private func openTeam() {
        if let a = busyAgents.first, let w = store.working.first(where: { $0.agentId == a.id }) { openConversation = w.conversationId; return }
        guard let a = team.first else { return }
        Task { if let id = await store.dm(with: a) { openConversation = id } }
    }

    // MARK: what needs you, one card at a time

    private var needs: [Need] { store.needs }

    /// What each card is in the list with.
    private var among: String { needs.map(\.id).joined(separator: ",") }

    private var index: Int { needs.firstIndex { $0.id == current } ?? 0 }

    private var needsYou: some View {
        let all = needs
        return VStack(alignment: .leading, spacing: 12) {
            SideOrStack(alignment: .firstTextBaseline) {
                Text("Precisa de você").titleStyle(.card).foregroundStyle(Theme.text).accessibilityAddTraits(.isHeader)
                SideOnly { Spacer() }
                if all.count > 1 {
                    Button { withAnimation(.spring(duration: 0.4)) { current = all[(index + 1) % all.count].id } } label: {
                        Text("\(index + 1) de \(all.count)").textStyle(.detail, .semibold).foregroundStyle(Theme.text3).monospacedDigit()
                            .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(String(localized: "\(index + 1) de \(all.count), ver a próxima"))
                }
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .top, spacing: 0) {
                    ForEach(all) { n in
                        card(n)
                            .frame(maxHeight: .infinity, alignment: .top)
                            .padding(.horizontal, 20)
                            .containerRelativeFrame(.horizontal)
                            .id(n.id)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.paging)
            .scrollPosition(id: $current)
            .scrollClipDisabled()
            .padding(.horizontal, -20)
            if all.count > 1 {
                Text("Arraste pro lado pra ver a próxima").textStyle(.note).foregroundStyle(Theme.text3)
                    .frame(maxWidth: .infinity).padding(.top, 2)
                    .accessibilityHidden(true)
            }
        }
    }

    @ViewBuilder private func card(_ n: Need) -> some View {
        switch n {
        case .document(let d): shell { DocumentReview(item: d, among: among) }
        case .ask(let q): questionCard(q)
        case .wiki(let w): shell { WikiWaitingCard(wiki: w) }
        case .limits(let all): shell { LimitsNearCard(limits: all, among: among) { limiting = $0 } }
        case .room(let near): shell { RoomNearCard(near: near, among: among) }
        case .proposal(let r):
            shell {
                ProposalView(reply: r, among: among)
                softButton(String(localized: "Abrir a conversa")) { openConversation = r.conversationId }.padding(.top, 8)
            }
        }
    }

    private func shell<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 0) { content() }
            .padding(20)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Theme.panel, in: RoundedRectangle(cornerRadius: 30, style: .continuous))
            .shadow(color: .black.opacity(0.04), radius: 1, y: 1)
            .shadow(color: .black.opacity(0.07), radius: 16, y: 10)
    }

    private func who(_ agentId: String?, _ sentence: String) -> some View {
        HStack(spacing: 10) {
            AgentFace(agent: store.agent(agentId), size: 34)
            Emphasized(text: sentence).textStyle(.detail).lines(2)
        }
    }

    private func agentName(_ id: String?) -> String { (store.agent(id)?.name ?? String(localized: "Um agente")).markdownSafe }

    private func big(_ text: String) -> some View {
        Text(text).titleStyle(.card, .heavy).foregroundStyle(Theme.text).lineSpacing(2).lines(7)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 14)
    }

    private func inkButton(_ title: String, disabled: Bool = false, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).textStyle(.body, .semibold).foregroundStyle(Theme.onInk).multilineTextAlignment(.center).pillLabel()
                .padding(.horizontal, 16).frame(maxWidth: .infinity, minHeight: 48).background(Theme.ink, in: Capsule())
        }
        .buttonStyle(.plain).disabled(disabled).opacity(disabled ? 0.6 : 1)
    }

    private func softButton(_ title: String, color: Color = Theme.text, disabled: Bool = false, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).textStyle(.body, .semibold).foregroundStyle(color).pillLabel()
                .padding(.horizontal, 16).frame(maxWidth: .infinity, minHeight: 48).background(Theme.chip, in: Capsule())
        }
        .buttonStyle(.plain).disabled(disabled)
    }

    private func questionCard(_ q: Question) -> some View {
        let name = agentName(q.agentId)
        let parts = q.decisions.isEmpty ? QuickAnswers.split(q.text) : (question: q.headline, options: [String]())
        // One choice asked with options: each one answers with a tap; anything more opens the card.
        let one = q.decisions.count == 1 && q.decisions[0].kind == .single ? q.decisions[0].options ?? [] : []
        return shell {
            who(q.agentId, String(localized: "**\(name)** pergunta"))
            big(plain(parts.question))
            VStack(spacing: 8) {
                if !one.isEmpty {
                    ForEach(Array(one.enumerated()), id: \.offset) { i, o in inkButton(o.label, disabled: busy == q.id) { choose(q, i) } }
                    softButton(String(localized: "Responder do meu jeito")) { answering = q }
                } else if !q.decisions.isEmpty {
                    inkButton(String(localized: "Responder")) { answering = q }
                } else if !parts.options.isEmpty {
                    ForEach(parts.options, id: \.self) { o in inkButton(o, disabled: busy == q.id) { answer(q, o) } }
                    softButton(String(localized: "Responder do meu jeito")) { answering = q }
                } else {
                    inkButton(String(localized: "Responder")) { answering = q }
                    if let c = q.conversationId, store.conversation(c) != nil {
                        softButton(String(localized: "Abrir a conversa")) { openConversation = c }
                    }
                }
                softButton(String(localized: "Dispensar"), disabled: busy == q.id) { dismiss(q) }
            }
            .padding(.top, 18)
        }
    }

    private func answer(_ q: Question, _ text: String) {
        guard standing.takes(store) else { return }
        busy = q.id
        Task {
            do {
                guard try await store.answer(q, text) else { return }
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            } catch { store.problem = error.localizedDescription }
            busy = nil
        }
    }

    /// The one decision's option, sent as the answer (the card's way: kept, then sent).
    private func choose(_ q: Question, _ option: Int) {
        guard standing.takes(store) else { return }
        busy = q.id
        Task {
            do {
                guard try await store.answerDecision(q.id, 0, Answer(chosen: [option])) else { return }
                guard try await store.submitDecisions(q.id) else { return }
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            } catch { store.problem = error.localizedDescription }
            busy = nil
        }
    }

    private func dismiss(_ q: Question) {
        guard standing.takes(store) else { return }
        busy = q.id
        Task {
            do { guard try await store.dismiss(q) else { return } } catch { store.problem = error.localizedDescription }
            busy = nil
        }
    }

    // MARK: nothing to do

    private var allClear: some View {
        HStack(spacing: 10) {
            Image(systemName: "checkmark").fixedSymbol(13, .heavy).foregroundStyle(Theme.good)
                .frame(width: 28, height: 28).background(Theme.good.opacity(0.14), in: Circle())
            Text("Nada precisa de você agora").textStyle(.body, .semibold).foregroundStyle(Theme.text2)
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 4)
    }

    // MARK: asking the team

    private var askBar: some View {
        let empty = ask.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return VStack(spacing: 2) {
            if askFocused || !empty {
                Menu {
                    ForEach(store.team) { a in Button(a.name) { choose("@" + a.id) } }
                    ForEach(channels) { c in Button("#" + c.name) { choose("#" + c.id) } }
                } label: {
                    Label(destinationLabel, systemImage: "chevron.down.circle").font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.actionText).frame(minHeight: 40).lines(2)
                }.disabled(sending)
            }
            HStack(spacing: 8) {
            TextField(dictation.listening ? String(localized: "Ouvindo…") : askPlaceholder, text: $ask)
                .textStyle(.field).foregroundStyle(Theme.text)
                .focused($askFocused)
                .submitLabel(.send)
                .onSubmit(send)
                .disabled(sending)
                .frame(minHeight: 40)
            if empty {
                Button { dictation.toggle { ask = $0 } } label: {
                    Image(systemName: dictation.listening ? "stop.fill" : "mic.fill").fixedSymbol(17, .semibold).foregroundStyle(.white)
                        .frame(width: 40, height: 40).background(dictation.listening ? Theme.dangerFill : Theme.actionFill, in: Circle())
                        .symbolEffect(.pulse, isActive: dictation.listening)
                }
                .accessibilityLabel(dictation.listening ? String(localized: "Parar de ditar") : String(localized: "Ditar"))
            } else {
                Button(action: send) {
                    Group {
                        if sending { ProgressView().tint(.white) } else { Image(systemName: "arrow.up").fixedSymbol(17, .bold) }
                    }
                    .foregroundStyle(.white).frame(width: 40, height: 40).background(Theme.actionFill, in: Circle())
                }
                .disabled(sending)
                .accessibilityLabel(String(localized: "Enviar"))
                .transition(.scale.combined(with: .opacity))
            }
        }
        .padding(.leading, 18).padding(.trailing, 7)
        .frame(minHeight: 54)
        .background(Theme.panel, in: Capsule())
        .shadow(color: .black.opacity(0.05), radius: 1, y: 1)
        .shadow(color: .black.opacity(0.11), radius: 14, y: 8)
        }
        .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, askFocused ? 8 : 0)
        .background(alignment: .bottom) {
            LinearGradient(colors: [Theme.bg.opacity(0), Theme.bg], startPoint: .top, endPoint: .center).padding(.top, -24).ignoresSafeArea(edges: .bottom)
        }
        .animation(.spring(duration: 0.25), value: empty)
        .onChange(of: empty) { if $1 { store.todaySends.clear() } } // written from the start, the same words are another message
    }

    private var askPlaceholder: String {
        store.team.count == 1 ? String(localized: "Peça algo pra \(store.team[0].name)…") : String(localized: "Peça algo ao time…")
    }

    private func send() {
        let text = ask.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !sending else { return }
        if dictation.listening { dictation.stop() }
        let target = requestTarget
        if case .invalid = target { store.problem = destinationLabel; return }
        sending = true
        Task {
            if let id = await destination(target) {
                if await store.send(text, to: id, same: store.todaySends) {
                    ask = ""
                    askFocused = false
                    openConversation = id
                }
            } else {
                store.problem = String(localized: "Não achei uma conversa pra mandar o pedido.")
            }
            sending = false
        }
    }

    private var channels: [Conversation] {
        store.conversations.filter { c in c.isChannel && c.members.contains { id in store.team.contains { $0.id == id } } }
    }
    /// With no agent and no channel there is no one to ask.
    private var asks: Bool { !store.team.isEmpty || !channels.isEmpty }
    private var requestTarget: RequestTarget {
        .resolve(ask, selected: selected, team: store.team, channels: channels)
    }
    private var destinationLabel: String {
        let name: String
        switch requestTarget {
        case .invalid: return String(localized: "Menção inválida. Escolha o destino")
        case .agent(let id): name = store.agent(id)?.name ?? ""
        case .channel(let id): name = "#" + (store.conversation(id)?.name ?? "")
        }
        return String(localized: "Enviar para \(name)")
    }
    private func choose(_ value: String) {
        selected = value
        let text = ask.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.hasPrefix("@") {
            ask = text.replacingOccurrences(of: #"^@[^\s,:;!?]*[,:;!?]?\s*"#, with: "", options: .regularExpression)
        }
    }
    private func destination(_ target: RequestTarget) async -> String? {
        switch target {
        case .channel(let id): return id
        case .agent(let id):
            guard let a = store.agent(id) else { return nil }
            return await store.dm(with: a)
        case .invalid: return nil
        }
    }

    private func plain(_ md: String) -> String {
        md.replacingOccurrences(of: #"[*_`#>\[\]]"#, with: "", options: .regularExpression).replacingOccurrences(of: #"\(https?://[^)]+\)"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\s*\n+\s*"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// A question that ends in a short list of choices ("- Lançar o app / - Contratar"): the choices
/// become one-tap answers, the rest is the question.
enum QuickAnswers {
    static func split(_ text: String) -> (question: String, options: [String]) {
        var lines = text.components(separatedBy: "\n")
        while let last = lines.last, last.trimmingCharacters(in: .whitespaces).isEmpty { lines.removeLast() }
        var options: [String] = []
        while let last = lines.last, let o = option(last) { options.insert(o, at: 0); lines.removeLast() }
        let question = lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        guard (2...4).contains(options.count), !question.isEmpty, options.allSatisfy({ $0.count <= 48 }) else { return (text, []) }
        return (question, options)
    }

    /// "- x", "* x", "• x", "1. x", "1) x", "a) x" → "x".
    private static func option(_ line: String) -> String? {
        let t = line.trimmingCharacters(in: .whitespaces)
        guard let r = t.range(of: #"^([-*•]|\d{1,2}[.)]|[a-dA-D]\))\s+"#, options: .regularExpression) else { return nil }
        let o = String(t[r.upperBound...]).replacingOccurrences(of: #"[*_`]"#, with: "", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        return o.isEmpty ? nil : o
    }
}

/// Everything that needs you, in full: each proposal and document to decide here, each question to answer in its conversation,
/// the changes of the wiki to open and decide, and the limits on AI use that are near.
struct InboxScreen: View {
    @Environment(Store.self) private var store
    @State private var answering: Question?
    @State private var limiting: Person? // whose limit is over the screen
    private var among: String {
        let proposals = store.proposals().map { $0.standsAs(paused: store.paused) }
        return (store.asked.map(\.id) + store.waitingDocuments.map(\.id) + proposals).joined(separator: ",")
    }
    private var overLimits: String { ([among] + (store.inbox?.wiki?.newest.map(\.id) ?? [])).joined(separator: " ") }
    private var overRoom: String { ([overLimits] + store.nearLimits.map(\.id)).joined(separator: ",") }
    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                ForEach(store.asked) { q in
                    Button { answering = q } label: { AskedRow(question: q).card() }.buttonStyle(.plain)
                }
                ForEach(store.waitingDocuments) { DocumentReview(item: $0, among: among).card() }
                ForEach(store.proposals()) { ProposalView(reply: $0, among: among).card() }
                if let wiki = store.inbox?.wiki { WikiWaitingCard(wiki: wiki).card() }
                if !store.nearLimits.isEmpty { LimitsNearCard(limits: store.nearLimits, among: overLimits) { limiting = $0 }.card() }
                if let near = store.nearRoom { RoomNearCard(near: near, among: overRoom).card() }
            }
            .padding(20)
            .animation(.spring(duration: 0.35), value: among)
        }
        .background(Theme.bg)
        .navigationTitle("Precisa de você")
        .sheet(item: $answering) { q in AnswerSheet(question: q) { store.go(.chat($0)) } }
        .sheet(item: $limiting) { PersonLimitSheet(person: $0) }
    }
}

struct RoutineLine: View {
    let routine: Routine
    @Environment(Store.self) private var store
    var body: some View {
        HStack(spacing: 12) {
            AgentFace(agent: store.agent(routine.agentId), size: 32, alone: true)
            VStack(alignment: .leading, spacing: 2) {
                Text(routine.name).font(.subheadline.weight(.semibold)).lines(1)
                Text(routine.nextAt.map { When.ahead($0) } ?? (routine.trigger != nil ? String(localized: "quando acontecer") : String(localized: "desligada"))).font(.caption).foregroundStyle(Theme.text3)
            }
            Spacer()
        }
        .padding(12)
    }
}

extension String {
    func ifEmpty(_ fallback: String) -> String { isEmpty ? fallback : self }
    var firstCapitalized: String { prefix(1).uppercased() + dropFirst() }
}
