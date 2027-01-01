import SwiftUI
import TucanoCore

// The month's limit on AI use, as the page has it (AiLimitOf.tsx, AiLimit.tsx, LimitsNear.tsx): an agent's on its page and a
// person's over the people, for who runs the installation; each person's own, to read; and the ones that are near.

private extension MonthlyLimit {
    /// What comes after how much was used.
    @MainActor var ofHowMuch: String {
        limit.map { String(localized: "de \(UsageBar.tokens($0)) tokens neste mês") } ?? String(localized: "tokens neste mês, sem limite")
    }
}

/// How much of it is gone, and how much is left.
private struct LimitUse: View {
    let month: MonthlyLimit
    /// Said once no other call fits.
    let reached: String

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            SideOrStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(UsageBar.tokens(month.used)).titleStyle(.figure).foregroundStyle(Theme.text)
                Text(month.ofHowMuch).textStyle(.note).foregroundStyle(Theme.text2)
            }
            .accessibilityElement(children: .combine)
            if let percent = month.percent, let left = month.left {
                UseBar(share: Double(percent) / 100, over: month.full)
                Text(month.full ? reached : String(localized: "\(percent)% usado, faltam \(UsageBar.tokens(left)). Cada chamada precisa de espaço para tudo o que pode gastar, então elas podem parar um pouco antes do limite."))
                    .textStyle(.note, month.full ? .semibold : .regular).foregroundStyle(month.full ? Theme.danger : Theme.text2)
            }
            if month.held > 0 {
                Text("Desse total, \(UsageBar.tokens(month.held)) estão reservados para chamadas em andamento ou que terminaram sem a contagem final, como as que alguém interrompeu. O serviço de IA pode ter cobrado por elas.")
                    .textStyle(.note).foregroundStyle(Theme.text3)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// How much of something is gone. What it draws is written under it.
struct UseBar: View {
    let share: Double
    let over: Bool

    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.sunk)
                Capsule().fill(over ? Theme.danger : Theme.accent).frame(width: g.size.width * share)
            }
        }
        .frame(height: 6)
        .accessibilityHidden(true)
    }
}

/// The field that sets it or takes it away. While it is saved nothing in it moves, and what was written stays when it didn't go through.
private struct LimitForm: View {
    let whose: LimitWhose
    let limit: Double?
    @Environment(Store.self) private var store
    /// nil: nothing written here yet, and it shows the one the server has, also when it changes.
    @State private var written: String?
    @State private var problem: String?
    /// From the tap on: the request goes a moment later.
    @State private var going = false
    @State private var here = false
    @FocusState private var focused: Bool

    private var busy: Bool { going || store.aiLimits.holds(whose) }
    private var text: String { written ?? limit.map { String(Int64($0)) } ?? "" }

    var body: some View {
        let next = MonthlyLimit.written(text)
        VStack(alignment: .leading, spacing: 10) {
            field(next)
            if let problem { Text(problem).textStyle(.note).foregroundStyle(Theme.danger).fixedSize(horizontal: false, vertical: true) }
            Button("Salvar limite") { save(next) }
                .buttonStyle(SoftButtonStyle(color: Theme.accentSoft, text: next == nil || next == limit || busy ? Theme.text3 : Theme.actionText))
                .disabled(next == nil || next == limit || busy)
            if limit != nil { Button("Tirar limite") { save(nil) }.buttonStyle(SoftButtonStyle(text: busy ? Theme.text3 : Theme.text)).disabled(busy) }
        }
        .onAppear { here = true }
        .onDisappear { here = false }
        .onChange(of: problem) { if let problem { AccessibilityNotification.Announcement(problem).post() } }
    }

    private func field(_ next: Double?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Tokens por mês").textStyle(.note, .semibold).foregroundStyle(Theme.text2).accessibilityHidden(true)
            TextField(String(localized: "sem limite"), text: Binding(get: { text }, set: { if !busy, $0 != text { written = $0 } }))
                .keyboardType(.numberPad).autocorrectionDisabled()
                .textStyle(.message, .semibold).foregroundStyle(busy ? Theme.text3 : Theme.text)
                .focused($focused).disabled(busy)
                .accessibilityLabel("Tokens por mês")
                .padding(.horizontal, 14).frame(minHeight: 48)
                .background(Theme.sunk, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            Text(next.map { String(localized: "\(UsageBar.tokens($0)) tokens. Zero interrompe todas as chamadas.") } ?? String(localized: "Um número inteiro. Zero interrompe todas as chamadas."))
                .textStyle(.note).foregroundStyle(Theme.text3).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func save(_ tokens: Double?) {
        guard !busy else { return }
        going = true
        problem = nil
        focused = false
        Task {
            let why = await store.setAiLimit(whose, tokens)
            going = false
            if why == nil { written = nil } else if here { problem = why } else { store.problem = why } // the screen it was asked on is gone
        }
    }
}

/// One limit, while it is on the screen. `edits`: with the field, for who may change it.
private struct LimitOfOne: View {
    let whose: LimitWhose
    let reached: String
    var edits = false
    @Environment(Store.self) private var store

    var body: some View {
        let limits = store.aiLimits, month = limits.view(whose)
        VStack(alignment: .leading, spacing: 16) {
            if limits.lost(whose) {
                LoadFailed { Task { await limits.read(whose) } }
            } else if month == nil {
                ProgressView().frame(maxWidth: .infinity, minHeight: 44)
            }
            if let month {
                LimitUse(month: month, reached: reached)
                if edits && limits.changes {
                    LimitForm(whose: whose, limit: month.limit)
                        // Nothing else on the screen says that a change took.
                        .onChange(of: month.limit) { AccessibilityNotification.Announcement("\(UsageBar.tokens(month.used)) \(month.ofHowMuch)").post() }
                }
            }
        }
        .onAppear { limits.show(whose) }
        .onDisappear { limits.hide(whose) }
    }
}

/// Where a limit is changed, over the screen it is on. The one who opened it is an administrator while it is open.
struct AiLimitSheet: View {
    let whose: LimitWhose
    let name: String
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if store.aiLimits.changes {
                        Text(name).titleStyle(.card).foregroundStyle(Theme.text).accessibilityAddTraits(.isHeader)
                        Text(counts).textStyle(.note).foregroundStyle(Theme.text2)
                        LimitOfOne(whose: whose, reached: reached, edits: true)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
            }
            .background(Theme.bg)
            .navigationTitle("Limite de IA").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Fechar") { dismiss() } } }
        }
        .tint(Theme.tint)
        .presentationDetents([.medium, .large])
        .onChange(of: store.aiLimits.changes, initial: true) { if !$1 { dismiss() } }
    }

    private var counts: String {
        switch whose.of {
        case .agent: String(localized: "Conta o que este agente usa por mês, seja quem for que peça: respostas, rotinas, chamadas e os resumos das conversas com ele. O limite da instalação inteira, em Uso, continua valendo.")
        case .person: String(localized: "Conta o que é pedido à IA para esta pessoa por mês: respostas, chamadas, rotinas, resumos, wiki, documentos, rascunhos de agentes e a escolha de quem responde num canal. O limite da instalação inteira, em Uso, continua valendo.")
        }
    }
    private var reached: String {
        switch whose.of {
        case .agent: agentReached
        case .person: String(localized: "Não cabe mais nenhuma chamada: a IA para de responder a esta pessoa, e às rotinas dela, até o mês virar ou o limite subir.")
        }
    }
}

/// The sheet of a person's, from any screen. It goes with whoever left.
struct PersonLimitSheet: View {
    let person: Person
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let here = store.people.first { $0.id == person.id }
        AiLimitSheet(whose: LimitWhose(.person, person.id), name: here?.name ?? person.name)
            .onChange(of: here == nil, initial: true) { if $1 { dismiss() } }
    }
}

private var agentReached: String { String(localized: "Não cabe mais nenhuma chamada: este agente para de responder até o mês virar ou o limite subir.") }

/// How much of it is gone, on a card of its own, with the way to change it for who may.
private struct LimitCard: View {
    let whose: LimitWhose
    var title: String?
    let name: String
    let reached: String
    @Environment(Store.self) private var store
    @State private var changing = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let title { Text(title).textStyle(.body, .bold).foregroundStyle(Theme.text).accessibilityAddTraits(.isHeader) }
            LimitOfOne(whose: whose, reached: reached)
            if store.aiLimits.changes {
                Button { changing = true } label: {
                    Text("Mudar limite").textStyle(.detail, .semibold).foregroundStyle(Theme.actionText).pillLabel()
                        .padding(.horizontal, 16).frame(minHeight: 44).background(Theme.accentSoft, in: Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
        .sheet(isPresented: $changing) { AiLimitSheet(whose: whose, name: name) }
    }
}

/// On an agent's page, for the owner and administrators. An archived one answers nobody.
struct AgentAiLimit: View {
    let agent: Agent
    @Environment(Store.self) private var store

    var body: some View {
        if store.aiLimits.changes && !agent.archived {
            VStack(alignment: .leading, spacing: 10) {
                GroupLabel(text: String(localized: "Limite de IA"))
                LimitCard(whose: LimitWhose(.agent, agent.id), name: agent.name, reached: agentReached)
            }
        }
    }
}

/// What this person used and their limit. Only an administrator changes it, their own as anyone's.
struct MyAiUse: View {
    let me: Person
    @Environment(Store.self) private var store

    var body: some View {
        let whose = LimitWhose(.person, me.id)
        if store.aiLimits.reads(whose) {
            LimitCard(whose: whose, title: String(localized: "O seu uso de IA no mês"), name: me.name,
                      reached: String(localized: "Não cabe mais nenhuma chamada: a IA para de responder a você, e às suas rotinas, até o mês virar ou um administrador subir o limite."))
        }
    }
}

/// One thing that is near: what, and how much of it. It opens what it is about, or is dismissed.
struct NearRow: View {
    let what: String
    let amount: String
    let busy: Bool
    let open: () -> Void
    let dismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button(action: open) {
                HStack(spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(what).textStyle(.body, .semibold).foregroundStyle(Theme.text)
                        Text(amount).textStyle(.note).foregroundStyle(Theme.text2)
                    }
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(Theme.text3).accessibilityHidden(true)
                }
                .frame(minHeight: 48)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            Button(action: dismiss) {
                Text("Dispensar").textStyle(.detail, .semibold).foregroundStyle(busy ? Theme.text3 : Theme.text).pillLabel()
                    .padding(.horizontal, 16).frame(minHeight: 44).background(Theme.chip, in: Capsule())
            }
            .buttonStyle(.plain).disabled(busy)
            .accessibilityLabel(String(localized: "Dispensar: \(what)"))
        }
        .padding(.vertical, 8)
    }
}

/// The limits that are near, for who runs the installation: each opens what it is about, or is dismissed by this person alone.
/// `among`: what is over the card in its list, so a tap meant for what was there dismisses nothing.
/// `openPerson`: the screen shows the PersonLimitSheet, which stays when the limit is raised there and the card goes.
struct LimitsNearCard: View {
    let limits: [NearLimit]
    let among: String
    let openPerson: (Person) -> Void
    @Environment(Store.self) private var store
    @State private var standing = Standing()
    @State private var busy = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                IconTile(systemImage: "chart.bar.fill", size: 34).accessibilityHidden(true)
                Text("Limites de IA · \(limits.count)").textStyle(.body, .bold).foregroundStyle(Theme.text)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.bottom, 6)
            ForEach(limits) { near in
                NearRow(what: what(near), amount: String(localized: "\(UsageBar.tokens(near.used)) de \(UsageBar.tokens(near.limit)) tokens. Sem espaço, a IA para até o mês virar ou o limite subir."),
                        busy: busy, open: { open(near) }, dismiss: { dismiss(near) })
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .stands($standing, among: ([among] + limits.map(\.id)).joined(separator: ","))
    }

    private func what(_ near: NearLimit) -> String {
        if near.of == .installation {
            return near.short ? String(localized: "Uma chamada não coube no limite de IA da instalação neste mês.") : String(localized: "\(near.percent)% do limite de IA da instalação neste mês já foi usado.")
        }
        return near.short ? String(localized: "Uma chamada não coube no limite de IA de \(near.name) neste mês.") : String(localized: "\(near.percent)% do limite de IA de \(near.name) neste mês já foi usado.")
    }

    private func open(_ near: NearLimit) {
        if near.of == .person, store.aiLimits.changes, let person = store.people.first(where: { $0.id == near.owner }) { openPerson(person) } else { store.go(place(near)) }
    }

    private func place(_ near: NearLimit) -> Route {
        switch near.of {
        case .agent: .agent(near.owner)
        case .person: .people
        case .installation: .usage
        }
    }

    private func dismiss(_ near: NearLimit) {
        guard !busy else { return }
        guard standing.takes(store) else { return }
        busy = true
        Task {
            defer { busy = false }
            do { _ = try await store.dismiss(near) } catch { store.problem = String(localized: "Não consegui dispensar. Tente de novo.") }
        }
    }
}
