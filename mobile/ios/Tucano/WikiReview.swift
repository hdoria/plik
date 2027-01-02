import SwiftUI
import TucanoCore
import UIKit

extension Store {
    /// Why this person decides none of the wiki's changes now. nil: they do.
    fileprivate var keptFromDeciding: LocalizedStringKey? {
        phase == .signedOut ? "O acesso a este servidor não vale mais" : !isAdmin ? "Só quem administra decide as mudanças da wiki." : nil
    }
}

/// What the curator wants to put in the wiki, waiting for a yes: swipe right to apply, left to discard. Who doesn't
/// administer reads it.
struct WikiChangesScreen: View {
    /// It is here in place of a change that somebody decided before this person got to it.
    var decided = false
    @Environment(Store.self) private var store
    @State private var changes: [WikiChange]?
    @State private var failed: String?
    @State private var state = "pending"
    @State private var loads = 0

    var body: some View {
        List {
            if decided { Text("Essa mudança já foi decidida.").foregroundStyle(Theme.text2).listRowBackground(Color.clear) }
            if let out { Text(out).foregroundStyle(Theme.text2).listRowBackground(Color.clear) }
            Picker("", selection: $state) {
                Text("Esperando").tag("pending"); Text("Aplicadas").tag("applied"); Text("Em conflito").tag("conflict")
            }
            .pickerStyle(.segmented).listRowBackground(Color.clear).listRowInsets(EdgeInsets())
            if store.phase == .signedOut {
                EmptyView()
            } else if state != "pending", let changes {
                ForEach(changes) { line($0) }
                if changes.isEmpty { Text("Nada aqui.").foregroundStyle(Theme.text3).listRowBackground(Color.clear) }
            } else if let changes {
                waiting(changes)
            } else if let failed {
                ContentUnavailableView("Não consegui abrir", systemImage: "wifi.exclamationmark", description: Text(failed)).listRowBackground(Color.clear)
            } else {
                ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
            }
        }
        .scrollContentBackground(.hidden).background(Theme.bg)
        .navigationTitle("Mudanças na wiki")
        .onChange(of: state) { changes = nil; failed = nil; Task { await load() } }
        .onChange(of: store.sessionVisit) { changes = nil; failed = nil }
        .task(id: "\(store.sessionVisit)\(store.wikiRevision)\(store.phase == .live)") {
            let visit = store.sessionVisit
            await load()
            #if DEBUG
            if store.phase != .signedOut, visit == store.sessionVisit,
               ProcessInfo.processInfo.environment["TUCANO_OPEN_FIRST"] != nil, let c = changes?.first { store.go(.wikiChange(c.id)) }
            #endif
        }
        .refreshable { await load() }
        .animation(.spring(duration: 0.3), value: changes)
    }

    private var out: LocalizedStringKey? { store.keptFromDeciding }

    @ViewBuilder private func waiting(_ changes: [WikiChange]) -> some View {
        if changes.isEmpty {
            ContentUnavailableView(
                "Nada esperando", systemImage: "checkmark.seal",
                description: out == nil
                    ? Text("Quando o curador quiser guardar algo novo na wiki, aparece aqui pra você aprovar.")
                    : Text("Quando o curador quiser guardar algo novo na wiki, aparece aqui.")
            ).listRowBackground(Color.clear)
        } else {
            Section {
                ForEach(changes) { line($0) }
            } footer: {
                if out == nil { Text("Arraste pra direita pra aplicar, pra esquerda pra descartar. Toque pra ver o que muda.") }
            }
        }
    }

    /// The change's line. Without a swipe, it neither moves nor offers one to VoiceOver.
    private func line(_ c: WikiChange) -> some View {
        let may = c.decisions(admin: out == nil, in: state)
        return NavigationLink(value: Route.wikiChange(c.id)) { WikiChangeRow(change: c) }
            .listRowBackground(Theme.panel)
            .swipeActions(edge: .leading) {
                if may.contains(.apply) { Button("Aplicar", systemImage: "checkmark") { decide { await apply(c, current: $0) } }.tint(Theme.goodFill) }
            }
            .swipeActions(edge: .trailing) { ending(c, may) }
    }

    @ViewBuilder private func ending(_ c: WikiChange, _ may: [WikiDecision]) -> some View {
        // Without the destructive role, which takes the line away at the touch, before the server says that it was discarded.
        if may.contains(.refuse) { Button("Descartar", systemImage: "xmark") { decide { await refuse(c, current: $0) } }.tint(Theme.dangerFill) }
        if may.contains(.undo) { Button("Desfazer", systemImage: "arrow.uturn.backward") { decide { await undo(c, current: $0) } }.tint(Theme.warnFill) }
        if may.contains(.redo) { Button("Refazer", systemImage: "arrow.clockwise") { decide { await redo(c, current: $0) } }.tint(Theme.againFill) }
    }

    private typealias CurrentDecision = @MainActor () -> Bool

    /// A swipe belongs to the current visit and can only take effect while this person may decide.
    private func decide(_ work: @escaping @MainActor (CurrentDecision) async -> Void) {
        guard out == nil else { return }
        let visit = store.sessionVisit
        let current: CurrentDecision = { visit == store.sessionVisit && out == nil }
        Task {
            guard current() else { return }
            await work(current)
        }
    }

    /// A tab's list. Only the last load for the current tab and visit counts.
    private func load(current: CurrentDecision = { true }) async {
        guard store.phase != .signedOut, current() else { return }
        let visit = store.sessionVisit
        let asked = state
        loads += 1
        let mine = loads
        do {
            let list = asked == "pending" ? try await store.waitingWikiChanges() : try await store.wikiChanges(state: asked).sorted { $0.at > $1.at }
            guard visit == store.sessionVisit, mine == loads, asked == state, current() else { return }
            changes = list
            failed = nil
        } catch {
            guard visit == store.sessionVisit, mine == loads, asked == state, current() else { return }
            failed = error.localizedDescription
        }
    }

    /// Decided, it leaves the tab that is open by then, but for the one that lists what it is `now`.
    private func leaves(_ c: WikiChange, now: WikiChange?) {
        if state != now?.state { changes?.removeAll { $0.id == c.id } }
    }

    private func readDecision(_ c: WikiChange, current: CurrentDecision) async throws -> WikiChange? {
        return current() ? try await store.wikiChange(c.id) : nil
    }

    private func apply(_ c: WikiChange, current: CurrentDecision) async {
        do {
            let done = try await WikiDesk.decided(.apply, ask: { try await store.applyWikiChange(c.id) }, read: { try await readDecision(c, current: current) })
            guard current() else { return }
            if done?.state == "conflict" { store.problem = String(localized: "A página mudou desde que o curador escreveu essa mudança. Abra pra ver.") } else {
                if done?.state == "applied" { UINotificationFeedbackGenerator().notificationOccurred(.success) }
                else { store.problem = String(localized: "Essa mudança já foi decidida.") }
                leaves(c, now: done)
            }
        } catch { if current() { store.problem = error.localizedDescription } }
    }

    private func refuse(_ c: WikiChange, current: CurrentDecision) async {
        do {
            let done = try await WikiDesk.decided(.refuse, ask: { try await store.refuseWikiChange(c.id, current: current) }, read: { try await readDecision(c, current: current) })
            guard current() else { return }
            if done?.state != "refused" { store.problem = String(localized: "Essa mudança já foi decidida.") }
            leaves(c, now: done)
        } catch { if current() { store.problem = error.localizedDescription } }
    }

    private func undo(_ c: WikiChange, current: CurrentDecision) async {
        await store.undoWikiChange(c.id, current: current)
        await load(current: current)
    }

    private func redo(_ c: WikiChange, current: CurrentDecision) async {
        var problem: String?
        do {
            try await store.request(.wikiRedoChange(c.id))
        } catch {
            problem = refused(error) ? error.localizedDescription : String(localized: "Não deu para saber se deu certo. Confira a lista antes de tentar de novo.")
        }
        await load(current: current)
        if current(), let problem { store.problem = problem }
    }
}

struct WikiChangeRow: View {
    let change: WikiChange
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                ForEach(Array(Set(change.ops.map(\.op))).sorted(), id: \.self) { op in Pill(text: WikiChangeScreen.word(op), color: WikiChangeScreen.color(op)) }
                Spacer()
                Text(When.ago(change.at)).font(.caption).foregroundStyle(Theme.text3)
            }
            Text(change.pages.joined(separator: ", ")).font(.headline).lines(2)
            if change.state == "conflict" { Text("A página mudou depois").font(.footnote.weight(.semibold)).foregroundStyle(Theme.warn) }
            if let r = change.reason, !r.isEmpty { Text(r).font(.subheadline).foregroundStyle(Theme.text2).lines(3) }
            if let s = change.sourceTitle { Label(s, systemImage: "quote.bubble").font(.caption).foregroundStyle(Theme.text3).lines(1) }
        }
        .padding(.vertical, 4)
    }
}

/// One change, in full: each page it writes, what it adds, what it swaps (before and after). Who doesn't administer reads
/// it, with that in the place of the buttons.
struct WikiChangeScreen: View {
    let id: String
    /// Opened from what needs this person: once it is decided, the ones that still wait take its place, on this same screen.
    var waiting = false
    @Environment(Store.self) private var store
    @Environment(\.closeRoute) private var closeRoute
    @State private var change: WikiChange?
    @State private var over = false
    @State private var busy = false
    @State private var waited = false
    @State private var late = false // it waited when it was opened, and somebody decided it
    @State private var failed: String? // couldn't read it: says nothing of whether it still waits
    @State private var error: String?
    @State private var standing = Standing()

    var body: some View {
        if waiting, let out {
            ContentUnavailableView(out, systemImage: "lock").frame(maxWidth: .infinity, maxHeight: .infinity).background(Theme.bg)
                .navigationTitle("Mudança").navigationBarTitleDisplayMode(.inline)
                .lineNotice(at: .bottom)
        } else if over { WikiChangesScreen(decided: true).lineNotice(at: .bottom) } else { one }
    }

    /// It was brought to who decides it: not to who no longer does.
    private var out: LocalizedStringKey? { store.keptFromDeciding }

    private var one: some View {
        ScrollView {
            if let c = change {
                VStack(alignment: .leading, spacing: 16) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(c.by == "me" ? "Você" : "O curador").font(.caption.weight(.semibold)).foregroundStyle(Theme.text3)
                        if let r = c.reason, !r.isEmpty { Text(r).font(.body) }
                        if let s = c.sourceTitle { Label("De: \(s)", systemImage: "quote.bubble").font(.footnote).foregroundStyle(Theme.text2) }
                    }
                    ForEach(Array(c.ops.enumerated()), id: \.offset) { _, op in opView(op) }
                    if let error { Text(error).font(.callout).foregroundStyle(Theme.danger) }
                    if late { Text("Essa mudança já foi decidida.").font(.callout).foregroundStyle(Theme.text2) }
                    if c.state == "conflict" {
                        Label("A página mudou desde que essa mudança foi escrita: ela não se aplica mais do jeito que está.", systemImage: "exclamationmark.triangle.fill").font(.callout).foregroundStyle(Theme.warn)
                    }
                }
                .padding(20)
            } else if let failed {
                ContentUnavailableView("Não consegui abrir", systemImage: "doc.questionmark", description: Text(failed))
            } else {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 80)
            }
        }
        .background(Theme.bg)
        .navigationTitle(change?.pages.first ?? String(localized: "Mudança"))
        .navigationBarTitleDisplayMode(.inline)
        .lineNotice(at: .bottom)
        .safeAreaInset(edge: .bottom) {
            if let c = WikiChange.stillWaiting(change) {
                foot(c.decisions(admin: out == nil))
                    .padding(.horizontal, 20).padding(.vertical, 12)
                    .background(.bar)
            }
        }
        // The second tap of a double one on the change's line falls here, before anything was read.
        .stands($standing, among: change.map { "\($0.id) \($0.state)" } ?? "")
        // Someone else may decide it while it is open here.
        .task(id: "\(store.wikiRevision)\(store.phase == .live)") {
            // Until the line is back, a decision that got no answer still has none.
            if store.phase == .live { error = nil }
            await read()
        }
    }

    @ViewBuilder private func foot(_ may: [WikiDecision]) -> some View {
        if let out {
            Text(out).font(.callout).foregroundStyle(Theme.text2).frame(maxWidth: .infinity, alignment: .leading)
        } else {
            HStack(spacing: 12) {
                if may.contains(.refuse) {
                    Button { Task { await decide(false) } } label: { Text("Descartar").frame(maxWidth: .infinity) }.buttonStyle(.bordered).controlSize(.large)
                }
                if may.contains(.apply) {
                    Button { Task { await decide(true) } } label: { Text("Aplicar").frame(maxWidth: .infinity) }.buttonStyle(.borderedProminent).tint(Theme.tintFill).controlSize(.large)
                }
            }
            .disabled(busy)
            .tint(Theme.tint)
        }
    }

    /// What it is now. While this person decides it, the answer to that is the one that counts.
    private func read(afterDeciding: Bool = false) async {
        do {
            let c = try await store.wikiChange(id)
            if !Task.isCancelled, afterDeciding || !busy { show(c) }
        } catch {
            if !Task.isCancelled { failed = error.localizedDescription }
        }
    }

    private func show(_ c: WikiChange?) {
        let waits = WikiChange.stillWaiting(c) != nil
        if waiting, !waits { over = true; return }
        if waits { waited = true }
        late = waited && !waits
        change = c
        if c == nil { failed = waited ? String(localized: "Essa mudança já foi decidida.") : String(localized: "Resposta vazia do servidor.") }
    }

    @ViewBuilder private func opView(_ op: WikiOp) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Pill(text: Self.word(op.op), color: Self.color(op.op))
                Text(op.page).font(.headline)
            }
            switch op.op {
            case "replace":
                Text("Sai").font(.caption.weight(.semibold)).foregroundStyle(Theme.danger)
                Text(op.old ?? "").font(.callout).strikethrough(color: Theme.danger.opacity(0.6)).padding(10).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.danger.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                Text("Entra").font(.caption.weight(.semibold)).foregroundStyle(Theme.good)
                added(op.new ?? "")
            case "append":
                if let s = op.section { Text("Em ## \(s)").font(.caption.weight(.semibold)).foregroundStyle(Theme.text2) }
                added(op.text ?? "")
            default:
                if let k = op.kind, !k.isEmpty { Text("Nova página · \(k)").font(.caption.weight(.semibold)).foregroundStyle(Theme.text2) }
                added(op.text ?? "")
            }
        }
        .card()
    }

    private func added(_ text: String) -> some View {
        MarkdownView(text: text, style: .body).padding(10).frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.good.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func decide(_ apply: Bool) async {
        // A tap that was on its way when this person stopped being an administrator: the buttons are gone, and say why.
        guard out == nil else { return }
        guard standing.takes(store) else { return }
        busy = true
        error = nil
        do {
            let done = apply ? try await store.applyWikiChange(id) : try await store.refuseWikiChange(id)
            if done?.state != (apply ? "applied" : "refused") { // in conflict, or somebody decided it first
                busy = false
                show(done)
                return
            }
            if apply { UINotificationFeedbackGenerator().notificationOccurred(.success) }
            // Still `busy`: while this screen goes away, what the wiki says of its own decision isn't news here.
            store.wikiRevision += 1
            closeRoute(.wikiChange(id, waiting: waiting))
        } catch {
            self.error = error.localizedDescription
            // Refused because it is over, or with no answer at all: what it is now says which.
            await read(afterDeciding: true)
            busy = false
        }
    }

    static func word(_ op: String) -> String { ["create": String(localized: "nova página"), "append": String(localized: "acrescenta"), "replace": String(localized: "troca")][op] ?? op }
    static func color(_ op: String) -> Color { op == "replace" ? Theme.warn : op == "create" ? Theme.good : Theme.actionText }
}

/// A page, to write: the whole Markdown. A save on an older copy is refused (someone changed it meanwhile).
struct WikiEditor: View {
    let page: WikiPage
    var saved: (WikiPage) -> Void
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var body_ = ""
    @State private var error: String?
    @State private var busy = false
    @State private var visit = 0
    @FocusState private var writing: Bool

    /// What the person writes. While it is saved nothing moves: what isn't sent would be lost when the sheet closes.
    private var written: Binding<String> { Binding(get: { body_ }, set: { if !busy { body_ = $0 } }) }

    var body: some View {
        NavigationStack {
            TextEditor(text: written).focused($writing)
                .disabled(busy)
                .textStyle(.message, design: .monospaced)
                .scrollContentBackground(.hidden)
                .padding(.horizontal, 12)
                .background(Theme.bg)
                .safeAreaInset(edge: .top) {
                    VStack(spacing: 0) {
                        // The page scrolls under it, and beside the keyboard there is little room left: not while writing.
                        if !writing { WholeTitle().padding(.horizontal, 17) }
                        if let error { Text(error).font(.footnote).foregroundStyle(Theme.danger).padding(8) }
                    }
                }
                .formTitle(page.title)
                .discardGuard(dirty: body_ != page.body, busy: busy)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        SavingButton("Salvar", busy: busy, disabled: body_ == page.body) { Task { await save() } }
                    }
                }
        }
        .tint(Theme.tint)
        .onAppear { body_ = page.body }
        // A notification can close this sheet while the page behind it keeps receiving updates.
        .onDisappear { visit += 1 }
    }

    private func save() async {
        guard !busy else { return }
        let opened = visit
        busy = true
        defer { busy = false }
        do {
            let p = try await store.saveWikiPage(title: page.title, body: body_, kind: page.kind, expectedHash: page.hash)
            guard visit == opened else { return }
            saved(p)
            dismiss()
        } catch {
            guard visit == opened else { return }
            self.error = error.localizedDescription
        }
    }
}
