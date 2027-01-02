import SwiftUI
import TucanoCore

// How this person's day is going, as the page's "For you" says it (DayWork.tsx): on a server that tells it, in place of
// what this phone can work out by itself from the messages it has. (TodayDay.tsx)

extension Store: DayServer {}

/// How many lines of a group the first screen shows. The rest is a touch away.
private let firstLines = 3

private extension DayState {
    var word: String {
        switch self {
        case .done: String(localized: "terminou")
        case .failed: String(localized: "não terminou")
        case .queued: String(localized: "na fila")
        case .stopped: String(localized: "parou")
        case .working: String(localized: "trabalhando")
        }
    }
    var tint: Color {
        switch self {
        case .done: Theme.good
        case .failed: Theme.danger
        case .queued, .working: Theme.accent
        case .stopped: Theme.text3
        }
    }
}

private extension DayPart {
    var lost: String {
        switch self {
        case .asked: String(localized: "Não consegui carregar tudo o que está em andamento.")
        case .cards: String(localized: "Não consegui carregar os cartões dos quadros das suas equipes.")
        case .ended: String(localized: "Não consegui carregar o que terminou.")
        }
    }
}

/// "30+" when the server has others. Nothing here to count of them, not known yet, being read again after a change of
/// access, or not read and with nothing from before: "…", and never 0.
private func counted(_ count: Int, more: Bool, known: Bool = true) -> String {
    count == 0 && (more || !known) ? "…" : "\(count)\(more ? "+" : "")"
}

/// The day, without what this phone no longer has: a conversation or an agent taken away goes at once, before the next read.
private struct Lines {
    let underway, today, earlier: [DayRequest]
    let cards: [DayCard]
    var doing: Int { underway.count + cards.count }
    var isEmpty: Bool { doing + today.count + earlier.count == 0 }

    @MainActor init(_ day: DayWork, _ store: Store) {
        func here(_ group: DayGroup<DayRequest>) -> [DayRequest] {
            group.items.filter { work in
                store.conversation(work.conversationId)?.archived == false && work.agents.contains { store.agent($0) != nil }
            }
        }
        underway = here(day.underway)
        today = here(day.today)
        earlier = here(day.earlier)
        cards = day.cards.items
    }
}

struct TodaySummary: View {
    @Environment(Store.self) private var store
    var body: some View {
        if store.servesDay { DaySummary() } else { WorkSummary() }
    }
}

private struct DaySummary: View {
    @Environment(Store.self) private var store
    @State private var showing = false
    var body: some View {
        let day = store.day.day
        let lines = day.map { Lines($0, store) }
        let others = day.map { $0.underway.more || $0.cards.more } ?? false
        let unsure = store.day.unsure
        let known = day.map { !unsure && $0.missing.isDisjoint(with: [.asked, .cards]) } ?? false
        let doing = counted(lines?.doing ?? 0, more: others, known: known)
        let ended = counted(lines?.today.count ?? 0, more: day?.today.more ?? false, known: day.map { !unsure && !$0.missing.contains(.ended) } ?? false)
        SummaryStrip(metrics: [
            .init(value: String(store.waitingCount), title: "Pendências", icon: "tray.fill", tint: Theme.actionText) { store.go(.inbox) },
            .init(value: doing, title: "Em andamento", icon: "waveform", tint: Theme.text) { showing = true },
            .init(value: ended, title: "Terminou hoje", icon: "checkmark.circle.fill", tint: Theme.good) { showing = true },
        ])
        .sheet(isPresented: $showing) { DaySheet() }
    }
}

struct TodayFeed: View {
    @Environment(Store.self) private var store
    var body: some View {
        if store.servesDay { DayFeed() } else { ActivityFeed() }
    }
}

private struct DayFeed: View {
    @Environment(Store.self) private var store
    @Environment(\.tabShown) private var tabShown // the tabs behind this one stay on screen, unseen (Root.swift)
    @State private var here = false
    @State private var showing = false

    var body: some View {
        let day = store.day.day
        let lines = day.map { Lines($0, store) }
        let filled = lines?.isEmpty == false
        VStack(alignment: .leading, spacing: 12) {
            if filled || store.day.lost > 0 {
                SideOrStack {
                    Text("O seu dia").titleStyle(.card)
                    SideOnly { Spacer() }
                    if filled {
                        Button("Ver tudo") { showing = true }.font(.subheadline.weight(.semibold)).foregroundStyle(Theme.actionText)
                    }
                }
            }
            DayFailure()
            if let day, let lines, filled { DayGroups(day: day, lines: lines, first: firstLines) }
            NextRoutine()
        }
        .sheet(isPresented: $showing) { DaySheet() }
        .onAppear { here = true }
        .onDisappear { here = false; store.day.shown(false) } // here too: a screen that left may not be drawn again
        .onChange(of: here && tabShown, initial: true) { store.day.shown(here && tabShown) }
        .onChange(of: waiting, initial: true) { store.day.waits(waiting) }
    }

    /// What waits on a decision of theirs, by what it is of: once it no longer does, it is work of the day again.
    private var waiting: String { (store.asked.map(\.id) + store.proposals().map(\.id)).joined(separator: " ") }
}

/// What couldn't be read, by name, and never as if there were nothing.
private struct DayFailure: View {
    @Environment(Store.self) private var store
    var body: some View {
        if store.day.lost > 0 {
            VStack(alignment: .leading, spacing: 8) {
                Text(words).font(.subheadline).foregroundStyle(Theme.danger)
                Button("Tentar de novo") { store.day.retry() }.font(.subheadline.weight(.semibold)).foregroundStyle(Theme.actionText)
            }
        }
    }

    private var words: String {
        guard let day = store.day.day else { return String(localized: "Não consegui carregar o seu dia.") }
        let missing = DayPart.allCases.filter(day.missing.contains).map(\.lost)
        return missing.isEmpty ? String(localized: "Não consegui atualizar o seu dia. Isto é o que já estava carregado.") : missing.joined(separator: " ")
    }
}

private struct DaySheet: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    DayFailure()
                    if store.day.unsure || (store.day.day == nil && store.day.lost == 0) {
                        Text("Carregando…").foregroundStyle(Theme.text2)
                    }
                    if let day = store.day.day { DayGroups(day: day, lines: Lines(day, store)) { dismiss() } }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
            }
            .background(Theme.bg)
            .navigationTitle("O seu dia")
            .toolbar { Button("Fechar") { dismiss() } }
        }
    }
}

private struct DayGroups: View {
    @Environment(Store.self) private var store
    let day: DayWork
    let lines: Lines
    var first: Int? // only so many lines of each, without the days before
    var close: (() -> Void)?

    var body: some View {
        let upTo = first ?? .max
        let silent = first != nil || store.day.unsure // no word of a group with nothing in it
        let others = day.underway.more || day.cards.more
        let doing = counted(lines.doing, more: others)
        let today = counted(lines.today.count, more: day.today.more)
        let earlier = counted(lines.earlier.count, more: day.earlier.more)
        group(String(localized: "Em andamento · \(doing)"), lines.doing, more: others, none: silent || !day.missing.isDisjoint(with: [.asked, .cards]) ? nil : String(localized: "Nada em andamento agora.")) {
            requests(lines.underway.prefix(upTo))
            ForEach(lines.cards.prefix(max(0, upTo - lines.underway.count))) { CardRow(card: $0, close: close) }
        }
        group(String(localized: "Terminou hoje · \(today)"), lines.today.count, more: day.today.more, none: silent || day.missing.contains(.ended) ? nil : String(localized: "Nada terminou hoje ainda.")) {
            requests(lines.today.prefix(upTo))
        }
        if first == nil {
            group(String(localized: "Últimos 7 dias · \(earlier)"), lines.earlier.count, more: day.earlier.more, none: nil) { requests(lines.earlier[...]) }
        }
    }

    private func requests(_ works: ArraySlice<DayRequest>) -> some View {
        ForEach(works) { WorkRow(work: $0, close: close) }
    }

    /// `more`: others that this phone can't show, which is never nothing.
    @ViewBuilder
    private func group(_ title: String, _ count: Int, more: Bool, none: String?, @ViewBuilder _ rows: () -> some View) -> some View {
        if count > 0 || more || none != nil {
            VStack(alignment: .leading, spacing: 6) {
                Text(title).font(.subheadline.weight(.bold)).foregroundStyle(Theme.text2).accessibilityAddTraits(.isHeader)
                if count > 0 {
                    VStack(spacing: 0) { rows() }.padding(.horizontal, 15).background(Theme.panel, in: RoundedRectangle(cornerRadius: 22))
                } else if !more, let none {
                    Text(none).font(.subheadline).foregroundStyle(Theme.text2)
                }
            }
        }
    }
}

private struct WorkRow: View {
    @Environment(Store.self) private var store
    let work: DayRequest
    let close: (() -> Void)?

    var body: some View {
        DayLine(title: work.title.isEmpty ? String(localized: "Só arquivos, sem texto.") : work.title, about: about, state: work.state, at: work.at) {
            close?()
            Task { await store.openWork(work, behind: close == nil) }
        } face: {
            AgentFace(agent: work.agents.compactMap { store.agent($0) }.first, size: 36, working: work.state == .working)
        }
    }

    /// Who and where, by the names this phone has now.
    private var about: String {
        let names = work.agents.compactMap { store.agent($0)?.name }.joined(separator: ", ")
        let place = store.conversation(work.conversationId).flatMap { $0.isChannel ? store.title(of: $0) : nil }
        return ([work.routine ? String(localized: "Rotina") : nil, names, place] as [String?]).compactMap { $0 }.joined(separator: " · ")
    }
}

/// The boards are on the page, which the app opens on the server's own screen.
private struct CardRow: View {
    @Environment(Store.self) private var store
    let card: DayCard
    let close: (() -> Void)?

    var body: some View {
        DayLine(title: card.title, about: String(localized: "No quadro da equipe \(card.team.name)"), state: nil, at: nil) {
            close?()
            store.openBoard(card.team.id, card: card.id)
        } face: {
            Image(systemName: "rectangle.split.3x1").foregroundStyle(Theme.accent).frame(minWidth: 36, minHeight: 36)
        }
    }
}

private struct DayLine<Face: View>: View {
    let title: String
    let about: String
    let state: DayState?
    let at: Double?
    let open: () -> Void
    @ViewBuilder let face: Face

    var body: some View {
        Button(action: open) {
            HStack(spacing: 11) {
                face
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text).lines(2, large: 4).multilineTextAlignment(.leading)
                    SideOrStack(spacing: 5) {
                        if let state {
                            SideOnly { Circle().fill(state.tint).frame(width: 6, height: 6) }
                            Text(state.word).font(.caption.weight(.medium)).foregroundStyle(Theme.text2)
                        }
                        Text(about).font(.caption.weight(.medium)).foregroundStyle(Theme.text2)
                        SideOnly { Spacer() }
                        if let at {
                            Text(Date(timeIntervalSince1970: at / 1000), style: .relative).font(.caption2).foregroundStyle(Theme.text3)
                        }
                    }.lines(1)
                }
            }.padding(.vertical, 14).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }
}
