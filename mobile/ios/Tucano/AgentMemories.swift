import SwiftUI
import TucanoCore
import UIKit

// What the agents keep of the conversations this person reads (AgentMemories.tsx): on the Memory page, of all of them; on
// an agent's page, its own. Who may change each one is the server's to say.

extension Store: MemoryServer {}

/// What a screen with agents' memories holds.
@MainActor @Observable
final class MemoryDesk {
    var shelf: MemoryShelf?
}

extension View {
    /// Reads the memories while the screen shows, and has its sheet and its question. Goes on the screen, not on a row.
    func agentMemories(_ desk: MemoryDesk, agentId: String? = nil) -> some View { modifier(MemoryDeskModifier(desk: desk, agentId: agentId)) }
}

private struct MemoryDeskModifier: ViewModifier {
    let desk: MemoryDesk
    let agentId: String?
    @Environment(Store.self) private var store

    func body(content: Content) -> some View {
        let live = store.phase == .live && store.serves("agentMemories")
        content
            .task(id: live) {
                guard live else { return }
                let shelf = desk.shelf ?? store.memoryShelf(agentId: agentId)
                desk.shelf = shelf
                await shelf.load()
            }
            .sheet(item: Binding(get: { desk.shelf?.editing }, set: { desk.shelf?.editing = $0 })) { m in if let shelf = desk.shelf { AgentMemoryEditor(memory: m, shelf: shelf) } }
            .confirmationDialog("Apagar esta memória?", isPresented: Binding(get: { desk.shelf?.removing != nil }, set: { if !$0 { desk.shelf?.removing = nil } }), titleVisibility: .visible, presenting: desk.shelf?.removing) { m in
                Button("Apagar de vez", role: .destructive) { Task { await remove(m) } }
            } message: { m in
                if desk.shelf?.changedByYou == true {
                    Text("Uma mudança que você fez antes nesta memória foi salva, e ela não foi apagada. Agora ela diz: “\(m.text)”. Não dá pra desfazer.")
                } else if desk.shelf?.changedSince == true {
                    Text("\(store.name(ofPerson: m.by)) mudou esta memória depois que você a abriu, e ela não foi apagada. Agora ela diz: “\(m.text)”. Não dá pra desfazer.")
                } else {
                    Text("Não dá pra desfazer.")
                }
            }
    }

    private func remove(_ m: AgentMemory) async {
        do {
            if try await desk.shelf?.remove(m) == true { UINotificationFeedbackGenerator().notificationOccurred(.success) }
        } catch { store.problem = error.localizedDescription }
    }
}

/// One agent's, on its page.
struct AgentMemoriesOf: View {
    let agent: Agent
    @Environment(Store.self) private var store
    @State private var desk = MemoryDesk()

    var body: some View {
        if store.serves("agentMemories") {
            VStack(alignment: .leading, spacing: 10) {
                GroupLabel(text: String(localized: "O que os agentes guardam"))
                Text("Cada memória foi aprovada por uma pessoa e só vale na conversa em que nasceu.").font(.footnote).foregroundStyle(Theme.text3)
                VStack(alignment: .leading, spacing: 18) { AgentMemoryRows(desk: desk, named: false) }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .card()
            }
            .agentMemories(desk, agentId: agent.id)
        }
    }
}

/// The memories, each with Edit and Delete for who may. `named` says whose each one is.
struct AgentMemoryRows: View {
    let desk: MemoryDesk
    let named: Bool
    @Environment(Store.self) private var store

    var body: some View {
        let list = desk.shelf?.list
        let failed = desk.shelf?.failed == true
        if failed {
            VStack(alignment: .leading, spacing: 8) {
                Text("Não consegui ler as memórias dos agentes.").font(.subheadline).foregroundStyle(Theme.danger)
                Button("Tentar de novo") { Task { await desk.shelf?.load() } }.buttonStyle(.bordered).controlSize(.small)
            }
        } else if list == nil, store.phase == .offline {
            Text("Sem conexão: tentando de novo").font(.subheadline).foregroundStyle(Theme.text2)
        } else if list == nil {
            ProgressView().frame(maxWidth: .infinity)
        } else if list?.memories.isEmpty == true {
            Text("Nenhuma memória ainda. Quando alguém conta uma decisão ou corrige o agente, ele pode propor guardar.").font(.subheadline).foregroundStyle(Theme.text2)
        }
        ForEach(list?.memories ?? []) { row($0) }
        if list?.more == true { Text("Há memórias mais antigas que não aparecem aqui.").font(.footnote).foregroundStyle(Theme.text3) }
    }

    /// Which one a button is for, to who hears it.
    private func named(_ title: String, _ m: AgentMemory) -> Text { Text(verbatim: "\(title). \(m.brief)") }

    private func row(_ m: AgentMemory) -> some View {
        let agent = store.agent(m.agentId)?.name ?? String(localized: "O agente")
        let place = store.conversation(m.conversationId).map { $0.isChannel ? String(localized: "em #\($0.name)") : String(localized: "na conversa privada com \(agent)") }
        let who = store.name(ofPerson: m.by)
        let origin = [named ? agent : nil, m.edited ? String(localized: "mudada por \(who)") : String(localized: "aprovada por \(who)"), When.ago(m.at)]
        return VStack(alignment: .leading, spacing: 6) {
            Text(m.text).font(.subheadline).foregroundStyle(Theme.text).textSelection(.enabled)
            if !m.used {
                Text("Fora de uso: nem todo mundo que lê a conversa hoje estava lá quando isto foi dito.").font(.footnote).foregroundStyle(Theme.text2)
                if m.canEdit { Text("Para usar de novo, edite e salve: quem lê a conversa agora poderá ler esta memória.").font(.footnote).foregroundStyle(Theme.text2) }
            }
            Text(origin.compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundStyle(Theme.text3)
            if let place {
                Button(place) { store.go(.chat(m.conversationId)) }.font(.caption.weight(.semibold)).foregroundStyle(Theme.actionText).buttonStyle(.borderless)
            }
            if m.canEdit {
                HStack(spacing: 8) {
                    Button("Editar") { desk.shelf?.editing = m }.accessibilityLabel(named(String(localized: "Editar"), m))
                    Button("Apagar", role: .destructive) { desk.shelf?.removing = m }.accessibilityLabel(named(String(localized: "Apagar"), m))
                }
                .buttonStyle(.bordered).controlSize(.small)
                .disabled(desk.shelf?.busy(m.id) == true)
            }
        }
        .padding(.vertical, 4)
    }
}

/// New words for a memory. Saved as it is, one out of use goes back to use.
private struct AgentMemoryEditor: View {
    let memory: AgentMemory
    let shelf: MemoryShelf
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var error: String?

    var body: some View {
        let busy = shelf.busy(memory.id)
        NavigationStack {
            Form {
                if shelf.gone { Section { Text(Self.gone).foregroundStyle(Theme.danger) } }
                if let changed, let now = shelf.editing {
                    Section {
                        Text(changed).foregroundStyle(Theme.danger)
                        Text(now.text).foregroundStyle(Theme.text).textSelection(.enabled)
                    }
                }
                Section {
                    TextField("Texto da memória", text: $text, axis: .vertical).lineLimit(3...10).disabled(busy)
                        .onChange(of: text) { while text.utf16.count > AgentMemory.limit { text.removeLast() } }
                } footer: {
                    if !memory.used, !shelf.gone { Text("Para usar de novo, edite e salve: quem lê a conversa agora poderá ler esta memória.") }
                }
                if let error { Section { Text(error).foregroundStyle(Theme.danger) } }
            }
            .scrollContentBackground(.hidden).background(Theme.bg)
            .navigationTitle("Editar memória").navigationBarTitleDisplayMode(.inline)
            .discardGuard(dirty: text != memory.text, busy: busy)
            .toolbar {
                if !shelf.gone {
                    ToolbarItem(placement: .confirmationAction) {
                        SavingButton("Salvar", busy: busy, disabled: trimmed.isEmpty) { Task { await save() } }
                    }
                }
            }
        }
        .tint(Theme.accent)
        .presentationDetents([.medium, .large])
        .onAppear { text = memory.text }
        .onChange(of: heard) { if let heard { UIAccessibility.post(notification: .announcement, argument: heard) } }
    }

    /// Nothing was saved: the memory was changed since it was opened.
    private var changed: String? {
        guard shelf.changedSince, let now = shelf.editing else { return nil }
        if shelf.changedByYou { return String(localized: "Uma mudança que você fez antes nesta memória foi salva. A de agora não foi, e o seu texto continua aqui. Salvar de novo troca o texto de agora pelo seu:") }
        return String(localized: "\(store.name(ofPerson: now.by)) mudou esta memória depois que você a abriu. Nada foi salvo, e o seu texto continua aqui. Salvar de novo troca o texto de agora pelo seu:")
    }
    /// It can't be saved: what was typed stays, to be copied.
    private static var gone: String { String(localized: "Esta memória foi apagada e não dá mais para mudá-la. O seu texto continua aqui para você copiar.") }
    /// …with the words it has now, for whoever hears the screen.
    private var heard: String? { shelf.gone ? Self.gone : changed.flatMap { said in shelf.editing.map { "\(said) \($0.text)" } } }

    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// Closes once the server kept it; a refusal, someone else's change or no connection shows here, with the text still typed.
    private func save() async {
        error = nil
        do {
            guard try await shelf.edit(shelf.editing ?? memory, trimmed) else { return }
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}
