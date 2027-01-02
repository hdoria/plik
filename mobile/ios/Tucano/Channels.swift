import SwiftUI
import TucanoCore
import UIKit

extension Refusal: WordedFailure {}

/// A new channel: a name and who's in it.
struct NewChannelSheet: View {
    var created: (String) -> Void
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var members = Choice()
    @State private var error: String?
    @State private var busy = false
    @State private var made: String? // the channel, once created: a retry only sets who's in it

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 4) {
                        Text("#").font(.title3.weight(.bold)).foregroundStyle(Theme.text3)
                        TextField("nome-do-canal", text: $name).font(.title3).textInputAutocapitalization(.never).autocorrectionDisabled()
                    }
                    .disabled(made != nil)
                } footer: { Text("Um lugar pra um assunto, com quem do time trabalha nele.") }
                MemberPicker(turned: $members)
                if let error { Section { Text(error).foregroundStyle(Theme.danger) } }
            }
            .scrollContentBackground(.hidden).background(Theme.bg)
            .sheetTitle(String(localized: "Novo canal"))
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) { SavingButton("Criar", busy: busy, disabled: name.trimmingCharacters(in: .whitespaces).isEmpty) { Task { await create() } } }
            }
            .interactiveDismissDisabled(busy)
        }
        .tint(Theme.tint)
    }

    private func create() async {
        busy = true
        defer { busy = false }
        error = nil
        do {
            if made == nil { made = try await store.createChannel(name.trimmingCharacters(in: .whitespaces)) }
            guard let id = made else { return }
            if !members.add.isEmpty { try await store.setMembers(id, members.add) }
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            dismiss()
            created(id)
        } catch {
            self.error = made == nil ? error.localizedDescription : String(localized: "O canal foi criado, mas não consegui pôr quem participa. \(error.localizedDescription)")
        }
    }
}

/// Who's in a channel: the team, each with a toggle. `members`: who is in it now; what the person turned stays over them.
struct MemberPicker: View {
    @Binding var turned: Choice
    var members: [String] = []
    @Environment(Store.self) private var store
    var body: some View {
        // One in test isn't offered: the server would leave it out, and say nothing.
        let team = store.agents.filter(\.isReleased)
        if !team.isEmpty { Section("Quem participa") { ForEach(team, content: row) } }
    }

    private func row(_ a: Agent) -> some View {
        let now = members.contains(a.id), on = turned.isOn(a.id, now: now)
        return Button {
            UISelectionFeedbackGenerator().selectionChanged()
            turned.turn(a.id, !on, now: now)
        } label: {
            HStack(spacing: 12) {
                AgentFace(agent: a, size: 34)
                VStack(alignment: .leading, spacing: 1) {
                    Text(a.name).font(.body.weight(.medium)).foregroundStyle(Theme.text)
                    Text(a.role).font(.caption).foregroundStyle(Theme.text3).lines(1)
                }
                Spacer()
                Image(systemName: on ? "checkmark.circle.fill" : "circle").font(.title3)
                    .foregroundStyle(on ? Theme.accent : Theme.text3)
                    .contentTransition(.symbolEffect(.replace))
            }
        }
    }
}

extension Store {
    func answerWarning(_ channel: Conversation, after change: Choice, rename: TextEdit = TextEdit()) -> String? {
        guard served.methods != nil, channel.losesAnswer(after: change, agents: agents, people: people, you: you) else { return nil }
        let name = "#\(channel.nameAfterSaving(rename))"
        return String(localized: "Depois de salvar, nenhum agente responde em \(name) sem um @.")
    }
}

struct AnswerWarning: View {
    let words: String

    var body: some View {
        Label {
            Text(words).textStyle(.detail).foregroundStyle(Theme.text)
        } icon: {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Theme.warn)
        }
    }
}

/// A channel's settings: its name, its topic, who's in it; deleting it.
struct ChannelSettings: View {
    let id: String
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var lastName = "" // still said once someone else deletes it
    @State private var name = TextEdit() // over the name and the topic it has now
    @State private var topic = TextEdit()
    @State private var turned = Choice() // of its agents, over whoever is in it now
    @State private var error: String?
    @State private var deleting = false
    @State private var busy = false

    var body: some View {
        let c = store.conversation(id), nameNow = c?.name ?? "", shownName = name.shown(now: nameNow)
        let warning = c.flatMap { store.answerWarning($0, after: turned, rename: name) }
        NavigationStack {
            Form {
                Section("Nome") {
                    HStack(spacing: 4) {
                        Text("#").foregroundStyle(Theme.text3)
                        TextField("nome", text: field($name, nameNow)).textInputAutocapitalization(.never).autocorrectionDisabled()
                    }
                }
                Section("Assunto") { TextField("Do que se fala aqui", text: field($topic, c?.topic ?? ""), axis: .vertical).lineLimit(1...4) }
                MemberPicker(turned: $turned, members: c?.members ?? [])
                if let error { Section { Text(error).foregroundStyle(Theme.danger) } }
                Section {
                    DangerButton("Apagar canal") { deleting = true }
                } footer: { Text("Apaga as mensagens e as rotinas que postam nele. Não dá pra desfazer.") }
            }
            .scrollContentBackground(.hidden).background(Theme.bg)
            .safeAreaInset(edge: .bottom) {
                if let warning { AnswerWarning(words: warning).padding().frame(maxWidth: .infinity).background(Theme.bg) }
            }
            .announces(warning)
            .sheetTitle(String(localized: "Canal"))
            .onChange(of: c?.name, initial: true) { _, name in if let name { lastName = name } }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) { SavingButton("Salvar", busy: busy, disabled: shownName.trimmingCharacters(in: .whitespaces).isEmpty) { Task { await save() } } }
            }
            .confirmationDialog("Apagar #\(c?.name ?? lastName)?", isPresented: $deleting, titleVisibility: .visible) {
                Button("Apagar", role: .destructive) {
                    Task {
                        do { try await store.deleteConversation(id); dismiss() } catch { self.error = error.localizedDescription }
                    }
                }
            }
        }
        .tint(Theme.tint)
    }

    private func field(_ edit: Binding<TextEdit>, _ now: String) -> Binding<String> {
        Binding(get: { edit.wrappedValue.shown(now: now) }, set: { edit.wrappedValue.type($0, now: now) })
    }

    private func save() async {
        guard let c = store.conversation(id) else { return }
        busy = true
        defer { busy = false }
        do {
            if let new = name.toSave(now: c.name) {
                try await store.renameChannel(id, new)
                name.saved(new)
            }
            if let new = topic.toSave(now: c.topic ?? "") {
                try await store.setTopic(id, new)
                topic.saved(new)
            }
            try await store.changeAgents(id, turned)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

/// Talking to someone new: pick from the team.
struct NewConversationSheet: View {
    var opened: (String) -> Void
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var opening: String? // the agent whose DM is opening: one tap, one DM
    @State private var error: String?
    var body: some View {
        NavigationStack {
            List {
                if let error { Section { Text(error).foregroundStyle(Theme.danger) }.listRowBackground(Theme.panel) }
                ForEach(store.team) { a in
                Button {
                    Task { await open(a) }
                } label: {
                    HStack(spacing: 12) {
                        AgentFace(agent: a, size: 40, working: store.isWorking(a.id))
                        VStack(alignment: .leading, spacing: 1) {
                            Text(a.name).font(.headline).foregroundStyle(Theme.text)
                            Text(a.role).font(.caption).foregroundStyle(Theme.text3).lines(1)
                        }
                        if opening == a.id { Spacer(); ProgressView() }
                    }
                }
                .disabled(opening != nil)
                .listRowBackground(Theme.panel)
                }
            }
            .scrollContentBackground(.hidden).background(Theme.bg)
            .sheetTitle(String(localized: "Conversar com"))
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { dismiss() } } }
        }
        .tint(Theme.tint)
        .presentationDetents([.medium, .large])
    }

    private func open(_ a: Agent) async {
        opening = a.id
        defer { opening = nil }
        error = nil
        if let c = store.conversations.first(where: { !$0.isChannel && $0.name == a.id }) { dismiss(); opened(c.id); return }
        do {
            guard let c = try await store.request(.openDm(a.id))?.plain else { throw Refusal(String(localized: "Resposta vazia do servidor.")) }
            dismiss()
            opened(c)
        } catch { self.error = String(localized: "Não consegui abrir a conversa com \(a.name). \(error.localizedDescription)") }
    }
}
