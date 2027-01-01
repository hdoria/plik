import SwiftUI
import TucanoCore

// The steps of one run of a routine, under its request in the conversation (RoutineSteps.tsx). Closed until someone opens
// them, and only then asked of the server, which answers for what this person may read now.

extension Store: StepsServer {}

struct RoutineStepsCard: View {
    let message: Message
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { open.toggle() } label: {
                HStack(spacing: 4) {
                    Text("Etapas").font(.subheadline.weight(.semibold))
                    Image(systemName: open ? "chevron.up" : "chevron.down").font(.caption.weight(.semibold))
                }
                .foregroundStyle(Theme.actionText).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "Etapas da execução das \(When.time(message.at))"))
            .accessibilityHint(open ? String(localized: "Recolher") : String(localized: "Ver etapas"))
            if open { OpenSteps(message: message) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16).padding(.top, 4)
    }
}

private struct OpenSteps: View {
    let message: Message
    @Environment(Store.self) private var store
    @State private var shelf: StepsShelf?

    /// What to say in place of the steps, or over them.
    private var note: String? {
        guard let shelf else { return nil }
        if shelf.failed { return String(localized: "Não consegui carregar esta parte.") }
        if let told = shelf.told { return told.empty }
        return store.phase == .offline ? String(localized: "Sem conexão: tentando de novo") : String(localized: "Carregando…")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let note { Text(verbatim: note).font(.subheadline).foregroundStyle(shelf?.failed == true ? Theme.danger : Theme.text2) }
            if let shelf, shelf.failed {
                Button("Tentar de novo") { Task { await shelf.load() } }.buttonStyle(.bordered).controlSize(.small)
            }
            if let steps = shelf?.told?.steps {
                ForEach(steps.indices, id: \.self) { i in
                    StepRow(message: message, step: steps[i], next: steps.indices.contains(i + 1) ? steps[i + 1].at : nil)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Theme.panel, in: RoundedRectangle(cornerRadius: 14))
        .announces(note)
        .onAppear { if shelf == nil { shelf = store.stepsShelf(message) } }
        .onDisappear {
            if let shelf { store.hides(shelf) }
            shelf = nil // back on screen, it is read anew
        }
    }
}

private struct StepRow: View {
    let message: Message
    let step: RoutineStep
    let next: Double?
    @Environment(Store.self) private var store

    var body: some View {
        let said = step.said
        // On one line, under what it was: beside it, the time it took left no room for the words in a large font.
        let lasted = step.what == "work" ? next.map { When.duration($0 - step.at) } : nil
        let how = [said.went, lasted].compactMap { $0 }.joined(separator: " · ")
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(verbatim: When.time(step.at)).font(.footnote).foregroundStyle(Theme.text3).monospacedDigit()
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: said.title).font(.subheadline).foregroundStyle(Theme.text)
                    if !how.isEmpty { Text(verbatim: how).font(.footnote).foregroundStyle(step.wentWrong ? Theme.danger : Theme.text2) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityElement(children: .combine)
            if step.what == "approval", step.state == "waiting", store.serves("decideApproval") {
                Button("Abrir o pedido") { store.go(.approval(message.conversationId, message.id)) }.buttonStyle(.bordered).controlSize(.small)
            }
        }
    }
}
