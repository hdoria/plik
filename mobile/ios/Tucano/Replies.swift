import SwiftUI
import TucanoCore

// The replies this person asked for: what is being written, with Stop, at the end of the messages;
// what failed, was stopped or was cut short, with another go, over the field. Which of them shows,
// and what each one takes, is ReplyBook's to say (TucanoCore Replies.swift).

private extension Store {
    func name(of reply: AgentReply) -> String { agent(reply.agentId)?.name ?? String(localized: "O agente") }

    /// Who didn't answer: the agent, or the AI while it chose one.
    func who(_ reply: AgentReply) -> String { reply.choosing ? String(localized: "A IA que escolhe quem responde") : name(of: reply) }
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

private func stageName(_ kind: String) -> String {
    switch kind {
    case "wiki": String(localized: "Lendo a wiki")
    case "file": String(localized: "Escrevendo o arquivo")
    case "computer": String(localized: "Executando código")
    case "documents": String(localized: "Lendo documentos")
    case "memories": String(localized: "Consultando memórias")
    case "search": String(localized: "Pesquisando na web")
    case "web": String(localized: "Lendo uma página")
    case "threads": String(localized: "Lendo threads anteriores")
    case "skills": String(localized: "Lendo uma skill")
    case "service": String(localized: "Usando um serviço conectado")
    default: String(localized: "Pensando…")
    }
}

private func stageTitle(_ stage: ReplyWork.Stage?) -> String {
    guard let kinds = stage?.kinds, !kinds.isEmpty else { return stageName("") }
    return kinds.map(stageName).joined(separator: " · ")
}

struct FinishedWork: View {
    let message: Message
    let thread: String?
    @Environment(Store.self) private var store

    var body: some View {
        let crew = store.replyWork(message.conversationId, requestId: message.id)
        let batch = crew.first?.work?.batch
        let covered = thread == nil || crew.allSatisfy { $0.threadId == thread }
        let active = covered && (batch.map { store.replyWork(message.conversationId, requestId: message.id, batch: $0, thread: thread).contains(where: \.going) } ?? false)
        // Of a routine's run, everyone who reads it has the steps, and that is the run's only card.
        if store.steps(of: message) != nil {
            RoutineStepsCard(message: message)
        } else if !active && !message.deleted && !crew.isEmpty && crew.allSatisfy({ !$0.going && $0.work?.end != nil }) {
            WorkCard(crew: crew, now: 0)
        }
    }
}

private struct Direction: View {
    let reply: AgentReply
    @Environment(Store.self) private var store
    @State private var open = false
    @State private var note = ""
    @State private var busy = false

    var body: some View {
        if reply.going && reply.steer?.available == true {
            ReplyPill(title: "Orientar", icon: "bubble.left", fill: Theme.chip, text: Theme.text) { open.toggle() }
            if open {
                TextField("Orientação para a resposta", text: $note, axis: .vertical)
                    .lineLimit(2...5).disabled(busy)
                    .onChange(of: note) { if $1.utf16.count > AgentReply.noteLimit { note = AgentReply.fit($1) } }
                let text = note.trimmingCharacters(in: .whitespacesAndNewlines)
                ReplyPill(title: "Enviar", icon: "arrow.up", fill: Theme.accentSoft, text: Theme.actionText) {
                    busy = true
                    Task {
                        if await store.directReply(reply, text: text) {
                            note = ""
                            open = false
                        }
                        busy = false
                    }
                }.disabled(busy || text.isEmpty)
            }
        }
    }
}

private struct WorkCard: View {
    let crew: [AgentReply]
    let now: Int64
    var inChannel = false
    var stopping: Set<String> = []
    var stop: ((AgentReply) -> Void)?
    @Environment(Store.self) private var store
    @State private var open = false

    private func current(_ reply: AgentReply) -> String {
        if reply.status == "pending" { return String(localized: "Na fila") }
        if reply.status == "done" { return String(localized: "Concluído") }
        if reply.status == "cancelled" || reply.reason == "interrupted" { return String(localized: "Interrompido") }
        if !reply.going { return String(localized: "Não terminou") }
        if reply.draft?.isEmpty == false { return String(localized: "Escrevendo…") }
        return stageName(reply.work?.current ?? "")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button { open.toggle() } label: {
                HStack {
                    Text("Trabalho").font(.headline).foregroundStyle(Theme.text)
                    Spacer()
                    Text(open ? String(localized: "Recolher") : String(localized: "Ver etapas")).font(.subheadline).foregroundStyle(Theme.actionText)
                }.frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(.plain)
            ForEach(crew) { reply in
                if let work = reply.work {
                    if let title = work.requestText, !title.isEmpty {
                        Text(verbatim: title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text)
                    }
                    HStack {
                        AgentFace(agent: store.agent(reply.agentId), size: 24, working: reply.going)
                        Text(verbatim: "\(store.name(of: reply)) · \(current(reply)) · \(work.elapsed(at: now))")
                            .font(.subheadline).foregroundStyle(Theme.text).frame(maxWidth: .infinity, alignment: .leading)
                        if reply.going, let stop, store.serves("cancelAgentReply") {
                            ReplyPill(title: "Parar", icon: "stop.fill", fill: Theme.chip, text: Theme.text) { stop(reply) }
                                .accessibilityLabel(String(localized: "Parar a resposta de \(store.name(of: reply))"))
                                .disabled(stopping.contains(reply.id))
                        }
                    }
                    Direction(reply: reply)
                    if inChannel, let root = reply.threadId {
                        ReplyPill(title: "Abrir a thread", icon: "bubble.left.and.bubble.right", fill: Theme.accentSoft, text: Theme.actionText) {
                            store.go(.thread(reply.conversationId, root))
                        }
                    }
                    if reply.going && (!inChannel || reply.threadId == nil) { ReplyWords(live: store.live(reply)) }
                    if open {
                        ForEach(work.stages.indices, id: \.self) { i in
                            Text(verbatim: "\(stageTitle(work.stages[i])) · \(work.elapsed(at: now, stage: i))")
                                .font(.footnote).foregroundStyle(Theme.text2)
                        }
                        if let answer = reply.answerId {
                            let files = store.artifacts(of: answer)
                            if !files.isEmpty { ArtifactStrip(artifacts: files) }
                        }
                    }
                }
            }
        }
        .padding(14).background(Theme.panel, in: RoundedRectangle(cornerRadius: 14))
        .padding(.horizontal, 16).padding(.top, 12)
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
        if !going.isEmpty {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let now = Int64(context.date.timeIntervalSince1970 * 1000)
                ForEach(going) { reply in
                    if reply.work?.visible(at: now) == true {
                        let key = reply.work?.batch ?? reply.requestId
                        if going.first(where: { ($0.work?.batch ?? $0.requestId) == key })?.id == reply.id {
                            WorkCard(crew: store.replyWork(conversationId, requestId: reply.requestId, batch: reply.work?.batch, thread: thread),
                                     now: now, inChannel: inChannel, stopping: stopping,
                                     stop: { stop($0, of: going) })
                        }
                    } else {
                        line(reply, going: going, inChannel: inChannel)
                    }
                }
            }
        }
    }

    private func line(_ reply: AgentReply, going: [AgentReply], inChannel: Bool) -> some View {
        HStack(alignment: .top, spacing: 10) {
            if !reply.choosing { AgentFace(agent: store.agent(reply.agentId), size: 32, working: true) }
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    WorkingDots()
                    Text(text(reply)).textStyle(.body).foregroundStyle(Theme.text2)
                }
                .frame(minHeight: 32)
                Direction(reply: reply)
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

    private func text(_ reply: AgentReply) -> String {
        if reply.choosing { return String(localized: "Escolhendo quem responde…") }
        if reply.considering { return String(localized: "\(store.name(of: reply)) está vendo se responde…") }
        if reply.status == "pending" { return String(localized: "\(store.name(of: reply)) vai responder em instantes: está na fila.") }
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
    @State private var standing = Standing()
    @State private var trying: AgentReply?

    var body: some View {
        let over = store.replyOver(conversationId, thread: thread)
        let lines = away.left(of: store.replyAttempts(conversationId, thread: thread) + [over].compactMap { $0 })
        let out = away.left(out: store.leadOut(conversationId, thread: thread))
        let why = out.flatMap(outText)
        let standsOn = lines.map(\.id) + (out.map { [$0.outAbout] } ?? [])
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
                    LineClose { dismiss { $0.put(reply.id) } }
                }
                .overField()
            }
            if let out, let why { LeadOut(why: why) { dismiss { $0.put(out: out) } } }
        }
        // With one gone another takes its place at once, and a second quick tap would put it away unread.
        .stands($standing, among: standsOn.joined(separator: ","))
        .announces(why)
        .sheet(item: $trying) { AttemptSheet(reply: $0) }
    }

    private func dismiss(_ put: (inout PutAway) -> Void) {
        guard standing.takes(store) else { return }
        put(&away)
    }

    private func text(_ reply: AgentReply, over: Bool) -> String {
        if reply.refusal == .routine { return String(localized: "A resposta de \(store.name(of: reply)) foi cancelada porque a rotina mudou, foi desligada ou foi apagada.") }
        if reply.refusal == .access { return String(localized: "A resposta de \(store.name(of: reply)) foi cancelada porque o acesso ou as informações consultadas mudaram.") }
        if reply.attempt == .goOn { return String(localized: "A resposta de \(store.name(of: reply)) ficou incompleta.") }
        if reply.status == "cancelled" { return reply.choosing ? String(localized: "Você interrompeu a escolha de quem responde.") : String(localized: "Você interrompeu a resposta de \(store.name(of: reply)).") }
        if let spent = reply.spent { return spentText(spent, store.who(reply)) }
        if reply.choosing && reply.lasting { return String(localized: "\(store.who(reply)) não conseguiu responder.") }
        if reply.choosing && over { return String(localized: "Não deu para escolher quem responde. Marque um agente com @.") }
        return reply.choosing ? String(localized: "Não deu para escolher quem responde. Marque um agente com @ ou tente de novo.") : String(localized: "\(store.name(of: reply)) não conseguiu responder.")
    }

    /// Why messages that mention no one go unanswered in this channel, and where that is chosen. These apps don't choose it
    /// yet: the page does.
    private func outText(_ reply: AgentReply) -> String? {
        reply.out.map { outReason($0, store.who(reply)) + " " + String(localized: "Ninguém é avisado quando isso acontece com uma mensagem sem @. Quem responde a essas mensagens se escolhe nas configurações do canal, pelo navegador.") }
    }

    /// The page's words (LeadOut.tsx), to whoever chooses who answers in the channel and not to who asked.
    private func outReason(_ out: AgentReply.Out, _ name: String) -> String {
        switch out {
        case .noService: String(localized: "\(name) não conseguiu responder: este servidor não tem serviço de IA.")
        case .rejected: String(localized: "\(name) não conseguiu responder: o serviço de IA recusou o pedido. Peça para quem cuida do servidor verificar.")
        case .provider: String(localized: "\(name) não conseguiu responder: o provedor de IA não está conectado ou a chave precisa de atenção. Peça a um administrador para conferir.")
        case .signedOut: String(localized: "\(name) não respondeu: a assinatura que usa precisa que alguém entre de novo.")
        case .planLimit: String(localized: "\(name) não respondeu: a assinatura que usa chegou ao limite do plano.")
        case .program: String(localized: "\(name) não respondeu: o programa da assinatura que usa não consegue rodar neste servidor.")
        case .managed: String(localized: "\(name) não respondeu: o workspace da assinatura que usa impõe configurações próprias, e por isso ela não pode ser usada aqui.")
        case .personal: String(localized: "\(name) não respondeu a alguém daqui: a assinatura que usa não atende todo mundo.")
        case .model: String(localized: "\(name) não conseguiu responder: o modelo escolhido para esta rotina não está disponível agora.")
        case .limit(let spent): spentText(spent, name)
        }
    }

    /// The month's limit on AI use had no room for it: whose it was.
    private func spentText(_ spent: AgentReply.Spent, _ name: String) -> String {
        switch spent {
        case .agent: String(localized: "\(name) não respondeu: o limite de IA dele no mês não tem mais espaço para isso.")
        case .person: String(localized: "\(name) não respondeu: o seu limite de IA no mês não tem mais espaço para isso.")
        case .installation: String(localized: "\(name) não respondeu: o limite de IA deste mês não tem mais espaço para isso.")
        }
    }
}

/// The ✕ of a line over the field.
private struct LineClose: View {
    let close: () -> Void

    var body: some View {
        Button(action: close) {
            Image(systemName: "xmark").fixedSymbol(13, .semibold).foregroundStyle(Theme.text3).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityLabel("Dispensar")
    }
}

private extension View {
    /// A line over the field: what it says, and its buttons beside it.
    func overField() -> some View {
        padding(.leading, 14).padding(.vertical, 6)
            .background(Theme.panel, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .padding(.horizontal, 12)
    }
}

/// What `outText` says, with nothing to try again.
private struct LeadOut: View {
    let why: String
    let close: () -> Void
    @State private var height: CGFloat = 0

    var body: some View {
        HStack(spacing: 8) {
            // With larger letters it scrolls: the field and the last messages stay on screen.
            ScrollView {
                Text(why).textStyle(.detail).foregroundStyle(Theme.text2)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(height: min(height, 140))
            LineClose(close: close)
        }
        .overField()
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
        .tint(Theme.tint)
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
