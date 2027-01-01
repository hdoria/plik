import SwiftUI
import TucanoCore

/// What its picker reads, kept by the form: a part of it that isn't there yet can't ask for anything.
struct RoutineModelRead {
    var options: AiOptions?
    var unread = false
}

extension Store {
    /// Whether this person picks the models here.
    var picksModels: Bool { managesAgents && serves("aiOptions") }
}

extension View {
    /// Reads what may be picked while the form shows. Without it the model stays as it is: the rest doesn't wait.
    func routineModels(_ read: Binding<RoutineModelRead>) -> some View { modifier(RoutineModelReader(read: read)) }
}

private struct RoutineModelReader: ViewModifier {
    @Binding var read: RoutineModelRead
    @Environment(Store.self) private var store

    func body(content: Content) -> some View {
        content.task(id: "\(store.aiRevision)\(store.phase == .live)\(store.picksModels)") {
            guard store.picksModels else { return }
            let options = try? await store.aiOptions()
            guard !Task.isCancelled else { return } // a newer one is on its way
            if let options { read.options = options }
            read.unread = options == nil
        }
    }
}

/// The model of a routine, in its form: its agent's, or another one of what its agent answers through. (RoutineModel.tsx)
struct RoutineModelSection: View {
    let read: RoutineModelRead
    let agentId: String
    @Binding var model: String? // nil for its agent's
    let busy: Bool
    @Environment(Store.self) private var store

    var body: some View {
        if store.picksModels, read.unread, read.options == nil {
            Section("Modelo") { Text("Não consegui carregar os modelos. A rotina continua com o que tem.").font(.callout).foregroundStyle(Theme.text2) }
        } else if let agent = store.agent(agentId),
                  let shown = RoutineModels(.shared, read.options, ai: AiChoice(agent.raw["ai"]), model: model, manages: store.picksModels) {
            Section {
                Picker("Modelo", selection: $model) {
                    ForEach(shown.entries) { e in Text(verbatim: Self.label(e)).tag(e.id) }
                }.disabled(busy)
            } header: {
                Text("Modelo")
            } footer: {
                if let note = shown.note { Text(verbatim: Self.said(note, agent.name)).foregroundStyle(note == .own ? Theme.text3 : Theme.warn) }
            }
        }
    }

    private static func label(_ e: RoutineModels.Entry) -> String {
        if e.id == nil { return e.name.isEmpty ? String(localized: "Herdar do agente") : String(localized: "Herdar do agente (\(e.name))") }
        return e.gone ? String(localized: "\(e.name) · indisponível") : e.name
    }

    private static func said(_ note: RoutineModelNote, _ agent: String) -> String {
        switch note {
        case .own: String(localized: "Usa a mesma conta ou chave do agente. Se este modelo não puder responder, nenhum outro entra no lugar.")
        case .gone(let name): String(localized: "\(agent) não pode usar \(name) agora, então esta rotina não roda. Escolha outro modelo ou volte ao do agente.")
        case .unknown(let name): String(localized: "O app não conhece o modelo \(name). Se \(agent) não puder usá-lo, esta rotina não roda.")
        case .notConnected: String(localized: "A IA pela qual \(agent) responde não está conectada aqui, então esta rotina não roda.")
        case .private(let name): String(localized: "A conta \(name), pela qual \(agent) responde, não atende você, então esta rotina não roda.")
        case .signedOut(let name): String(localized: "A conta \(name), pela qual \(agent) responde, precisa que alguém entre de novo, então esta rotina não roda.")
        case .notYours: String(localized: "Só quem gerencia agentes pode escolher um modelo. Volte ao do agente para esta rotina rodar.")
        }
    }
}

/// Under a routine's request: the models its run used, whatever the routine has by now.
struct RanWith: View {
    let ran: RunModels

    var body: some View { Text(verbatim: words).font(.footnote).foregroundStyle(Theme.text3).padding(.leading, 4) }

    private var words: String {
        // The same one through another provider is said once.
        let names = ran.models.map { AiCatalog.shared.name(of: $0) }.reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }.joined(separator: ", ")
        if !names.isEmpty { return String(localized: "Modelo usado: \(names)") }
        return ran.unknown ? String(localized: "Não há registro do modelo que esta execução usou.") : String(localized: "Nenhum modelo foi usado.")
    }
}
