import SwiftUI
import TucanoCore

private enum WorkState: String, Identifiable, CaseIterable {
    case all, active, blocked, done, failed
    var id: String { rawValue }
    var label: String {
        switch self {
        case .all: String(localized: "Tudo")
        case .active: String(localized: "Em andamento")
        case .blocked: String(localized: "Aguardando")
        case .done: String(localized: "Concluído")
        case .failed: String(localized: "Interrompido")
        }
    }
    var tint: Color {
        switch self {
        case .all: Theme.text
        case .active: Theme.accent
        case .blocked: Theme.warn
        case .done: Theme.good
        case .failed: Theme.danger
        }
    }
}

/// Work under way, which has no message yet, or what an agent wrote.
private enum Entry: Identifiable {
    case work(AtWork, Int), message(Message)
    var id: String { switch self { case .work(_, let i): "work|\(i)"; case .message(let m): m.id } }
    /// When it was written; what is under way is now.
    var at: Double { switch self { case .work: .infinity; case .message(let m): m.at } }
}

struct WorkSummary: View {
    @Environment(Store.self) private var store
    @State private var filter: WorkState?
    var body: some View {
        let start = Calendar.current.startOfDay(for: .now).timeIntervalSince1970 * 1000
        let delivered = store.recentWork.filter { $0.at >= start && store.state(of: $0) == .done }.count
        SummaryStrip(metrics: [
            .init(value: String(store.waitingCount), title: "Pendências", icon: "tray.fill", tint: Theme.actionText) { store.go(.inbox) },
            .init(value: String(store.working.count), title: "Em curso", icon: "waveform", tint: Theme.text) { filter = .active },
            .init(value: String(delivered), title: "Feitas hoje", icon: "checkmark.circle.fill", tint: Theme.good) { filter = .done },
        ])
        .sheet(item: $filter) { ActivityList(initial: $0) }
    }
}

/// The numbers on the first screen, each one opening what it counts.
struct SummaryStrip: View {
    struct Metric {
        let value: String
        let title: LocalizedStringKey
        let icon: String
        let tint: Color
        let open: () -> Void
    }
    let metrics: [Metric]

    var body: some View {
        SideOrStack(spacing: 0, stacked: 14) {
            ForEach(metrics.indices, id: \.self) { i in
                if i > 0 { SideOnly { Divider().frame(height: 34) } }
                button(metrics[i])
            }
        }
        .padding(.vertical, 14).background(Theme.panel, in: RoundedRectangle(cornerRadius: 22))
    }

    private func button(_ metric: Metric) -> some View {
        Button(action: metric.open) {
            VStack(spacing: 4) {
                HStack(spacing: 6) {
                    Image(systemName: metric.icon).font(.subheadline).foregroundStyle(metric.tint)
                    Text(verbatim: metric.value).titleStyle(.count).foregroundStyle(Theme.text)
                }
                Text(metric.title).font(.caption.weight(.semibold)).foregroundStyle(Theme.text2).multilineTextAlignment(.center)
            }.frame(maxWidth: .infinity).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}

struct ActivityFeed: View {
    @Environment(Store.self) private var store
    @State private var showing = false
    var body: some View {
        let latest = store.recentWork
        if !latest.isEmpty {
            VStack(spacing: 12) {
                SideOrStack {
                    Text("Atividade").titleStyle(.card)
                    SideOnly { Spacer() }
                    Button("Ver tudo") { showing = true }.font(.subheadline.weight(.semibold)).foregroundStyle(Theme.actionText)
                }
                VStack(spacing: 0) {
                    ForEach(latest.prefix(3)) { e in
                        if e.id != latest.first?.id { Divider() }
                        ActivityRow(entry: e)
                    }
                }.padding(.horizontal, 15).background(Theme.panel, in: RoundedRectangle(cornerRadius: 22))
            }
            .sheet(isPresented: $showing) { ActivityList(initial: .all) }
        }
        NextRoutine()
    }
}

/// The next routine to run, under either list.
struct NextRoutine: View {
    @Environment(Store.self) private var store
    var body: some View {
        if let r = store.upcomingRoutines.first, let next = r.nextAt {
            Button { store.go(.routines) } label: {
                HStack {
                    Image(systemName: "clock.arrow.circlepath").foregroundStyle(Theme.accent)
                    SideOrStack {
                        Text(r.name).lines(1)
                        SideOnly { Spacer() }
                        Text(Date(timeIntervalSince1970: next/1000).said(.dateTime.day().month().hour().minute())).foregroundStyle(Theme.text2)
                    }
                }.font(.subheadline.weight(.semibold))
            }.buttonStyle(.plain)
        }
    }
}

private extension Store {
    /// What is under way first, then what was written, the newest first.
    var recentWork: [Entry] {
        working.enumerated().map { Entry.work($1, $0) }
            + messages.values.filter { $0.author.agentId != nil && ($0.failed || $0.asked || $0.isAnswer) }.sorted { $0.at > $1.at }.map(Entry.message)
    }

    func state(of e: Entry) -> WorkState {
        guard case .message(let m) = e else { return .active }
        if m.failed { return .failed }
        return (m.asked && asked(by: m.id) != nil) || waitsOver(m.id) ? .blocked : .done
    }
}

private struct ActivityList: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var selected: WorkState
    let today: Bool
    init(initial: WorkState) { _selected = State(initialValue: initial); today = initial == .done }
    var body: some View {
        let start = Calendar.current.startOfDay(for: .now).timeIntervalSince1970 * 1000
        let rows = store.recentWork.filter {
            (selected == .all || store.state(of: $0) == selected) && (!today || $0.at >= start)
        }
        NavigationStack {
            ScrollView {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(WorkState.allCases) { f in
                            Chip(title: f.label, selected: f == selected) { selected = f }
                        }
                    }.padding(.horizontal,20)
                }
                LazyVStack(spacing: 0) {
                    ForEach(rows) { e in
                        ActivityRow(entry: e) { dismiss() }
                        Divider()
                    }
                    if rows.isEmpty { Text("Nenhuma atividade nesse filtro.").foregroundStyle(Theme.text2).padding(.top,40) }
                }.padding(20)
            }.background(Theme.bg)
                .navigationTitle(today ? "Atividade de hoje" : "Atividade")
                .toolbar { Button("Fechar") { dismiss() } }
        }
    }
}

private struct ActivityRow: View {
    @Environment(Store.self) private var store
    let entry: Entry
    var close: (() -> Void)? = nil
    var body: some View {
        let state = store.state(of: entry)
        let agent = store.agent(agentId)
        Button {
            close?()
            switch entry {
            case .work(let w, _): store.openWork(w)
            case .message(let m): store.openResult(m)
            }
        } label: {
            HStack(spacing: 11) {
                AgentFace(agent: agent, size: 36, working: state == .active)
                VStack(alignment: .leading, spacing: 4) {
                    SideOrStack(spacing: 5) {
                        Text(agent?.name ?? BrandNames.shared.name).font(.subheadline.weight(.bold))
                        SideOnly { Circle().fill(state.tint).frame(width: 6,height: 6) }
                        Text(state.label).font(.caption.weight(.medium)).foregroundStyle(Theme.text2)
                        SideOnly { Spacer() }
                        if case .message(let m) = entry {
                            Text(Date(timeIntervalSince1970: m.at / 1000), style: .relative).font(.caption2).foregroundStyle(Theme.text3)
                        }
                    }.lines(1)
                    Text(line(state)).font(.subheadline).foregroundStyle(Theme.text2).lines(2, large: 4).multilineTextAlignment(.leading)
                }
            }.padding(.vertical,14).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    private var agentId: String? {
        switch entry {
        case .work(let w, _): w.agentId
        case .message(let m): m.author.agentId
        }
    }

    private func line(_ state: WorkState) -> String {
        switch entry {
        case .work(let w, _): Activity.word(w)
        case .message(let m): m.text.isEmpty ? state.label : m.text
        }
    }
}
