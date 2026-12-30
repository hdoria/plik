import SwiftUI
import TucanoCore

// The replies this person asked for: what is being written, with Stop, at the end of the messages;
// what failed, was stopped or was cut short, with another go, over the field. Which of them shows,
// and what each one takes, is ReplyBook's to say (TucanoCore Replies.swift).

private extension Store {
    func name(of reply: AgentReply) -> String { agent(reply.agentId)?.name ?? String(localized: "O agente") }
}

/// The words so far: only this redraws as they arrive.
private struct ReplyWords: View {
    let live: LiveText

    var body: some View {
        if live.text.contains(where: { !$0.isWhitespace }) {
            MarkdownView(text: live.text).foregroundStyle(Theme.text)
                .padding(.horizontal, 16).padding(.vertical, 13)
                .background(Theme.panel, in: Bubble(mine: false))
        }
    }
}

/// What is waiting or being written, each with its Stop.
struct GoingReplies: View {
    let conversationId: String
    let thread: String?
    @Environment(Store.self) private var store
    @State private var stopping: Set<String> = []
    @State private var stops = Stops()

    var body: some View {
        let inChannel = thread == nil && store.conversation(conversationId)?.isChannel == true
        let going = store.goingReplies(conversationId, thread: thread)
        ForEach(going) { reply in
            HStack(alignment: .top, spacing: 10) {
                if !reply.choosing { AgentFace(agent: store.agent(reply.agentId), size: 32, working: true) }
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        WorkingDots()
                        Text(text(reply)).textStyle(.body).foregroundStyle(Theme.text2)
                    }
                    .frame(minHeight: 32)
                    // In a channel, an answer that goes to a thread is read there.
                    if !inChannel || reply.threadId == nil { ReplyWords(live: store.live(reply)) }
                    HStack(spacing: 8) {
                        if store.serves("cancelAgentReply") {
                            ReplyPill(title: "Parar", icon: "stop.fill", fill: Theme.chip, text: Theme.text) { stop(reply, of: going) }
                                .accessibilityLabel(reply.choosing ? String(localized: "Parar a escolha de quem responde") : String(localized: "Parar a resposta de \(store.name(of: reply))"))
                                .disabled(stopping.contains(reply.id))
                        }
                        if inChannel, let root = reply.threadId {
                            ReplyPill(title: "Abrir a thread", icon: "bubble.left.and.bubble.right", fill: Theme.accentSoft, text: Theme.actionText) { store.go(.thread(conversationId, root)) }
                        }
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16).padding(.top, 12)
        }
    }

    private func text(_ reply: AgentReply) -> String {
        if reply.choosing { return String(localized: "Escolhendo quem responde…") }
        if reply.considering { return String(localized: "\(store.name(of: reply)) está vendo se responde…") }
        if reply.status == "pending" { return String(localized: "\(store.name(of: reply)) vai responder em instantes: está na fila.") }
        if reply.runningCode { return String(localized: "\(store.name(of: reply)) está executando código…") }
        return String(localized: "\(store.name(of: reply)) está trabalhando…")
    }

    private func stop(_ reply: AgentReply, of going: [AgentReply]) {
        guard stops.takes(reply.id, among: going.map(\.id), at: ProcessInfo.processInfo.systemUptime) else { return store.tellIgnoredTap() }
        stopping.insert(reply.id)
        Task {
            await store.stop(reply)
            stopping.remove(reply.id)
        }
    }
}

/// What ended without a whole answer, each with another go when there is one, or put away for now.
struct ReplyAttempts: View {
    let conversationId: String
    let thread: String?
    @Environment(Store.self) private var store
    @State private var away = PutAway()
    @State private var trying: AgentReply?

    var body: some View {
        let over = store.replyOver(conversationId, thread: thread)
        let lines = away.left(of: store.replyAttempts(conversationId, thread: thread) + [over].compactMap { $0 })
        VStack(spacing: 8) {
            ForEach(lines) { reply in
                HStack(spacing: 8) {
                    Text(text(reply, over: reply.id == over?.id)).textStyle(.detail).foregroundStyle(Theme.text2).frame(maxWidth: .infinity, alignment: .leading)
                    if reply.id == over?.id {
                        EmptyView()
                    } else if reply.attempt == .goOn {
                        ReplyPill(title: "Continuar", icon: "play.fill", fill: Theme.accentSoft, text: Theme.actionText) { trying = reply }
                    } else {
                        ReplyPill(title: "Tentar de novo", icon: "arrow.clockwise", fill: Theme.accentSoft, text: Theme.actionText) { trying = reply }
                    }
                    Button { dismiss(reply) } label: {
                        Image(systemName: "xmark").fixedSymbol(13, .semibold).foregroundStyle(Theme.text3).frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityLabel("Dispensar")
                }
                .padding(.leading, 14).padding(.vertical, 6)
                .background(Theme.panel, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .padding(.horizontal, 12)
            }
        }
        .onChange(of: lines.map(\.id), initial: true) { _, ids in away.seen(ids, at: ProcessInfo.processInfo.systemUptime) }
        .sheet(item: $trying) { AttemptSheet(reply: $0) }
    }

    private func dismiss(_ reply: AgentReply) {
        if !away.put(reply.id, at: ProcessInfo.processInfo.systemUptime) { store.tellIgnoredTap() }
    }

    private func text(_ reply: AgentReply, over: Bool) -> String {
        if reply.refusal == .routine { return String(localized: "A resposta de \(store.name(of: reply)) foi cancelada porque a rotina mudou, foi desligada ou foi apagada.") }
        if reply.refusal == .access { return String(localized: "A resposta de \(store.name(of: reply)) foi cancelada porque o acesso ou as informações consultadas mudaram.") }
        if reply.attempt == .goOn { return String(localized: "A resposta de \(store.name(of: reply)) ficou incompleta.") }
        if reply.status == "cancelled" { return reply.choosing ? String(localized: "Você interrompeu a escolha de quem responde.") : String(localized: "Você interrompeu a resposta de \(store.name(of: reply)).") }
        if reply.choosing && reply.lasting { return String(localized: "\(String(localized: "A IA que escolhe quem responde")) não conseguiu responder.") }
        if reply.choosing && over { return String(localized: "Não deu para escolher quem responde. Marque um agente com @.") }
        return reply.choosing ? String(localized: "Não deu para escolher quem responde. Marque um agente com @ ou tente de novo.") : String(localized: "\(store.name(of: reply)) não conseguiu responder.")
    }
}

/// Asking again, with a direction when it starts over, and what this go can and can't use.
private struct AttemptSheet: View {
    let reply: AgentReply
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var direction = ""
    @State private var busy = false
    @State private var problem: String?
    @FocusState private var focused: Bool

    var body: some View {
        let goesOn = reply.attempt == .goOn
        // Not while this one is on its way: the news of it comes before its answer.
        let gone = !busy && store.attemptGone(reply)
        let said = gone ? String(localized: "Esta resposta já foi repetida ou não aceita outra tentativa.") : problem
        let label = reply.choosing ? String(localized: "Orientação para quem responder (opcional)") : String(localized: "Orientação para \(store.name(of: reply)) (opcional)")
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if !goesOn {
                        Text(label).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text)
                        TextField("O que deve ser diferente nesta tentativa?", text: $direction, axis: .vertical).lineLimit(3...8).focused($focused).disabled(busy)
                            .padding(12).background(Theme.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.border))
                            .accessibilityLabel(label)
                            .onChange(of: direction) { if direction.utf16.count > AgentReply.noteLimit { direction = AgentReply.fit(direction) } }
                    }
                    Text("O serviço de IA recebe o texto da conversa e as novas orientações. Todos aqui podem ler a resposta. Esta tentativa não usa ferramentas, documentos nem anexos. Ela só lê a wiki se uma página que a resposta usava foi editada nesse meio tempo.")
                        .font(.footnote).foregroundStyle(Theme.text2)
                    if let said { Text(said).font(.footnote).foregroundStyle(Theme.danger) }
                }
                .padding(20)
            }
            .background(Theme.bg)
            .sheetTitle(goesOn ? String(localized: "Continuar") : String(localized: "Tentar de novo"))
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) { SavingButton(goesOn ? "Continuar" : "Tentar de novo", busy: busy, disabled: gone) { send() } }
            }
        }
        .tint(Theme.accent)
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(busy)
        .onAppear { focused = !goesOn }
        .onChange(of: said) { if let said { UIAccessibility.post(notification: .announcement, argument: said) } }
    }

    private func send() {
        busy = true
        problem = nil
        Task {
            do { try await store.attempt(reply, direction: direction); dismiss() } catch {
                problem = error.localizedDescription
                busy = false
            }
        }
    }
}

private struct ReplyPill: View {
    let title: LocalizedStringKey
    let icon: String
    let fill: Color
    let text: Color
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label(title, systemImage: icon).textStyle(.note, .semibold).foregroundStyle(text)
                .padding(.horizontal, 14).frame(minHeight: 34)
                .background(fill, in: Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }
}
