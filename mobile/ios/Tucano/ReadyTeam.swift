import SwiftUI
import TucanoCore
import UIKit

// The team of agents that came with the installation, as the page shows it to its owner
// (src/renderer/src/components/ReadyTeam.tsx): a step of the first minutes, and over Hoje for who already has an agent
// or left it for later. Only the button under all of it brings it in. The rules are in TucanoCore's ReadyTeamDesk. (ReadyTeam.tsx)

/// The team, or why it can't come in, and under all of it what to do. `then`: once nothing waits and the app knows what
/// there is now, with the first agent this phone brought.
private struct WaitingTeam<Head: View>: View {
    private struct Wrong: Equatable {
        let text: String
        /// It is about another team than the one now on the screen, which has to be read first.
        let moved: Bool
    }

    let store: Store
    let desk: ReadyTeamDesk
    @ViewBuilder let head: Head
    let then: (Imported?) -> Void
    @State private var wrong: Wrong?
    @State private var asking: String? // which team to leave out
    @State private var standing = Standing()

    var body: some View {
        Form {
            head
            if let team = desk.team { waiting(team) } else { opening }
        }
        .id(desk.team?.id ?? "") // another file is another team: from its start
        .scrollContentBackground(.hidden).background(Theme.bg)
        .stands($standing, among: desk.team?.id ?? "")
        // As it opens, and when it is chosen on another device meanwhile. The news of a choice made here changes nothing: its answer does.
        .onChange(of: store.readyTeam, initial: true) { read() }
        .onChange(of: desk.over) { if let over = $1 { chosen(over) } }
        .announces(wrong?.text ?? doubt, first: true)
        .confirmationDialog("Deixar este time de fora?", isPresented: asks, titleVisibility: .visible, presenting: asking) { id in
            Button("Deixar de fora", role: .destructive) { run { try await desk.refuse(id) } }
        } message: { _ in
            Text("O arquivo dele sai desta instalação e nenhum agente entra. Para usar depois, importe o arquivo.")
        }
    }

    @ViewBuilder private var opening: some View {
        if let wrong {
            Section { Text(verbatim: wrong.text).foregroundStyle(Theme.danger) }
            Section { Button("Tentar de novo") { read() }.disabled(desk.reading) }
        } else {
            Section { Text("Abrindo o time…").foregroundStyle(Theme.text2) }
        }
    }

    @ViewBuilder private func waiting(_ team: ReadyTeam) -> some View {
        if let wrong, wrong.moved { Section { Text(verbatim: wrong.text).foregroundStyle(Theme.danger) } }
        if let preview = team.preview {
            Section {
                Text("Os agentes entram em teste e sem nenhum acesso. Até você liberar, só quem gerencia agentes os vê, e eles não leem as pastas e skills abertas a todos os agentes.").font(.footnote).foregroundStyle(Theme.text2)
            }
            ComingIn(preview: preview, zone: store.serverZone ?? "UTC")
        } else if let why = team.refused {
            Section { Text(verbatim: why) }
        }
        if let doubt {
            Section {
                Text(verbatim: doubt).textStyle(.body, .semibold)
                if let wrong, !wrong.moved { Text(verbatim: wrong.text).font(.footnote).foregroundStyle(Theme.danger) }
                Button("Conferir de novo") { read() }.disabled(desk.reading)
            }
        } else {
            if let wrong, !wrong.moved { Section { Text(verbatim: wrong.text).foregroundStyle(Theme.danger) } }
            choices(team).disabled(desk.busy || desk.reading).listRowBackground(Color.clear).listRowSeparator(.hidden)
        }
    }

    private func choices(_ team: ReadyTeam) -> some View {
        Section {
            if let preview = team.preview {
                Button { bring(team.id) } label: {
                    if desk.busy { ProgressView().tint(.white) } else { Text("Importar \(preview.agents.count) agentes") }
                }
                .buttonStyle(.big)
                Button("Não quero este time") { asking = team.id }.buttonStyle(.quiet)
            } else {
                Button { asking = team.id } label: {
                    if desk.busy { ProgressView().tint(.white) } else { Text("Seguir sem este time") }
                }
                .buttonStyle(.big)
            }
        }
    }

    /// The question is about the team that was there as it came up, and goes with it.
    private var asks: Binding<Bool> {
        Binding(get: { asking != nil && asking == desk.team?.id && !desk.busy && desk.unsure == nil }, set: { if !$0 { asking = nil } })
    }

    private var doubt: String? {
        switch desk.unsure {
        case .bring: String(localized: "Não deu para confirmar a importação, e os agentes podem ter entrado.")
        case .refuse: String(localized: "Não deu para confirmar se o time ficou de fora.")
        case nil: nil
        }
    }

    private func read() { run { try await desk.read() } }

    /// A tap meant for the team that was here brings in none that nobody read.
    private func bring(_ id: String) {
        let now = ProcessInfo.processInfo.systemUptime
        guard standing.takes(at: now), InSight.shared.takes(at: now) else {
            wrong = Wrong(text: String(localized: "Toque ignorado: o cartão tinha acabado de aparecer ou de mudar de lugar. Confira e toque de novo."), moved: false)
            return
        }
        run { try await desk.bring(id) }
    }

    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        let before = desk.team?.id
        wrong = nil
        Task {
            do { try await work() } catch { wrong = Wrong(text: transferWords(error), moved: before != nil && before != desk.team?.id) }
        }
    }

    private func chosen(_ over: ReadyTeamDesk.Over) {
        if let brought = over.brought {
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            store.notice = cameIn(brought.agents.count, (brought.channels, brought.routines))
        }
        let first = over.brought?.agents.first
        Task {
            await store.readyTeamChosen(first?.id)
            // No longer theirs to choose, the screen went by itself.
            if store.choosesReadyTeam { then(first) }
        }
    }
}

private extension ReadyTeamDesk {
    /// Whether what there is to do waits for an answer.
    var busy: Bool { choosing != nil || over != nil }
}

private func cant() -> String { String(localized: "O time que veio com esta instalação não pode entrar agora.") }

/// In place of the jobs, while a team waits. `later`: it stays waiting. `gone`: it is no longer this person's to choose.
struct ReadyTeamStep: View {
    let store: Store
    let step: Int
    let of: Int
    let back, done, later, gone: () -> Void
    @State private var desk: ReadyTeamDesk

    init(store: Store, step: Int, of: Int, back: @escaping () -> Void, done: @escaping () -> Void, later: @escaping () -> Void, gone: @escaping () -> Void) {
        self.store = store
        (self.step, self.of) = (step, of)
        (self.back, self.done, self.later, self.gone) = (back, done, later, gone)
        _desk = State(initialValue: ReadyTeamDesk(store))
    }

    var body: some View {
        VStack(spacing: 0) {
            OnboardingBar(back: unlessBusy(back), step: step, of: of, skip: unlessBusy(later)).padding(.horizontal, 24).padding(.top, 8)
            WaitingTeam(store: store, desk: desk) {
                Section { Headline(title: title, subtitle: subtitle, style: .person).listRowBackground(Color.clear) }
            } then: { _ in done() }
        }
        .background(Theme.bg.ignoresSafeArea())
        .leaves(store, allowed: store.choosesReadyTeam) {
            desk.close()
            gone()
        }
    }

    private var title: String {
        let first = store.me?.firstName ?? ""
        return first.isEmpty ? String(localized: "Um time de agentes veio com esta instalação.") : String(localized: "Oi, \(first). Um time de agentes veio com esta instalação.")
    }

    private var subtitle: String {
        if let team = desk.team, team.preview == nil { return cant() }
        return String(localized: "Quem fez a instalação deixou o time para você. Veja o que cada agente faz e escolha se eles entram.")
    }

    /// The choice goes on by itself to the next step: until it ends, nothing else leaves this one.
    private func unlessBusy(_ does: @escaping () -> Void) -> () -> Void { { if !desk.busy { does() } } }
}

struct ReadyTeamSheet: View {
    let store: Store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.tab) private var tab
    @State private var desk: ReadyTeamDesk

    init(store: Store) {
        self.store = store
        _desk = State(initialValue: ReadyTeamDesk(store))
    }

    var body: some View {
        NavigationStack {
            WaitingTeam(store: store, desk: desk) {
                if let team = desk.team, team.preview == nil { Section { Text(verbatim: cant()) } }
            } then: { first in
                dismiss()
                openFirst(first, store, in: tab)
            }
            .sheetTitle(String(localized: "O time que veio com esta instalação"))
            .discardGuard(dirty: false, busy: desk.busy)
        }
        .tint(Theme.tint)
        .presentationDetents([.large])
        .leaves(store, allowed: store.choosesReadyTeam) {
            desk.close()
            dismiss()
        }
    }
}

/// Over Hoje, while a team waits for its owner: for who already has an agent, or left it for later. `open`: of its sheet,
/// which stays up until its own answer, when the card is gone.
struct ReadyTeamNotice: View {
    @Environment(Store.self) private var store
    @Binding var open: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Um time de agentes veio com esta instalação.").textStyle(.body, .semibold).foregroundStyle(Theme.text)
            Button("Ver o time") { open = true }.buttonStyle(.soft)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
        .sheet(isPresented: $open) { ReadyTeamSheet(store: store) }
    }
}
