import SwiftUI
import TucanoCore
import UIKit
import UniformTypeIdentifiers

extension Store {
    /// Why the wiki's upkeep isn't this person's now. nil: it is.
    fileprivate var noWikiUpkeep: NoWikiUpkeep? { .of(signedOut: phase == .signedOut, admin: isAdmin) }

    /// Whether an answer still belongs to this server session.
    fileprivate func keepsWikiVisit(_ visit: Int) -> Bool { !stopped && phase != .signedOut && sessionVisit == visit }

    /// Says, wherever the person is, that the model they left being saved isn't, and keeps its text for them.
    fileprivate func keepWikiModel(_ save: Int, _ unsaved: UnsavedModel) {
        if modelSaves.keep(save, unsaved) { problem = unsaved.told }
    }

    /// What the model's screen opens with. It says itself what the banner was saying of it.
    fileprivate func openWikiModel(_ there: String) -> OpenedModel {
        if let told = modelSaves.unsaved?.told, problem == told { problem = nil }
        return modelSaves.open(there)
    }
}

/// Keeps in `here` whether this is the screen in sight, and not one under another or in a tab behind: what comes of a tap
/// after the person left would be said over something else.
struct InView: ViewModifier {
    @Binding var here: Bool
    @Environment(\.tabShown) private var tabShown // the tabs behind this one stay on screen, unseen (Root.swift)
    @State private var shown = false

    func body(content: Content) -> some View {
        content
            .onAppear { shown = true }
            .onDisappear { shown = false; here = false } // here too: a screen that left may not be drawn again
            .onChange(of: shown && tabShown, initial: true) { here = shown && tabShown }
    }
}

private struct WikiAccessGone: View {
    var body: some View {
        ContentUnavailableView("O acesso a este servidor não vale mais", systemImage: "wifi.exclamationmark")
    }
}

/// Giving the curator something to read: a note, a link, a file. It turns them into changes to approve.
struct WikiAddSheet: View {
    enum Kind: String, Identifiable { case note, link; var id: String { rawValue } }
    let kind: Kind
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var text = ""
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                if kind == .note {
                    TextField("Título (opcional)", text: $title)
                    TextField("O que vale guardar", text: $text, axis: .vertical).lineLimit(5...14)
                } else {
                    TextField("https://", text: $text).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                if let error { Text(error).foregroundStyle(Theme.danger) }
            }
            .scrollContentBackground(.hidden).background(Theme.bg)
            .sheetTitle(kind == .note ? String(localized: "Nota pra wiki") : String(localized: "Link pra wiki"))
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Mandar") { Task { await send() } }.disabled(busy || text.trimmingCharacters(in: .whitespaces).isEmpty).fontWeight(.semibold)
                }
            }
        }
        .tint(Theme.tint)
        .presentationDetents([.medium, .large])
    }

    private func send() async {
        busy = true
        defer { busy = false }
        do {
            try await store.wikiSourceDesk.add(kind == .note ? .wikiAddNote(text, title: title) : .wikiAddLink(text))
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            store.problem = nil
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

/// What the curator read: conversations, notes, links, files, and how many changes each became.
struct WikiSourcesScreen: View {
    @Environment(Store.self) private var store
    @State private var sources: [WikiSource]?
    @State private var failed: String?
    @State private var attempt = 0
    @State private var reading: (title: String, text: String)?
    @State private var taps = 0
    @State private var unopened: String? // what the last tap said when it didn't open
    @State private var here = false

    var body: some View {
        List {
            ForEach(store.phase == .signedOut ? [] : sources ?? []) { s in
                Button { Task { await open(s) } } label: {
                    HStack(spacing: 12) {
                        Image(systemName: ["conversation": "bubble.left.and.bubble.right", "message": "text.bubble", "note": "note.text", "file": "doc", "link": "link"][s.kind ?? ""] ?? "doc")
                            .foregroundStyle(Theme.accent).frame(minWidth: 28)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(s.title ?? String(localized: "Fonte")).font(.subheadline.weight(.medium)).foregroundStyle(Theme.text).lines(2)
                            Text(status(s)).font(.caption).foregroundStyle(s.status == "failed" ? Theme.danger : Theme.text3)
                        }
                    }
                }
                .swipeActions {
                    if store.noWikiUpkeep == nil { Button("Ler de novo", systemImage: "arrow.clockwise") { Task { await readAgain(s) } }.tint(Theme.againFill) }
                }
                .listRowBackground(Theme.panel)
            }
            if store.phase != .signedOut, sources?.isEmpty == true { ContentUnavailableView("Nenhuma fonte ainda", systemImage: "tray").listRowBackground(Color.clear) }
        }
        .scrollContentBackground(.hidden).background(Theme.bg)
        .overlay {
            if store.phase == .signedOut { WikiAccessGone() }
            else if sources == nil { unread }
        }
        .navigationTitle("Fontes")
        .announces(sources == nil ? failed.map { String(localized: "Não consegui abrir") + ". " + $0 } : nil)
        .onChange(of: store.sessionVisit) { sources = nil; failed = nil; reading = nil }
        .task(id: "\(store.sessionVisit)\(store.wikiRevision)\(store.phase == .live)\(store.phase == .signedOut)\(attempt)") { await load() }
        .modifier(InView(here: $here))
        // A sheet goes over every tab: one that comes after the person left waits for them here.
        .sheet(isPresented: Binding(get: { store.phase != .signedOut && reading != nil && here }, set: { if !$0 { reading = nil } })) {
            NavigationStack {
                ScrollView {
                    if store.phase != .signedOut, let reading {
                        VStack(alignment: .leading, spacing: 12) {
                            WholeTitle()
                            MarkdownView(text: reading.text, style: .body)
                        }.padding(20).frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                    .background(Theme.bg)
                    .formTitle(store.phase == .signedOut ? "" : reading?.title ?? "")
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Fechar") { reading = nil } } }
            }
        }
    }

    @ViewBuilder private var unread: some View {
        if let failed {
            ContentUnavailableView {
                Label("Não consegui abrir", systemImage: "wifi.exclamationmark")
            } description: { Text(failed) } actions: {
                Button("Tentar de novo") { attempt += 1 }.buttonStyle(.borderedProminent).tint(Theme.tintFill)
            }
        } else {
            ProgressView()
        }
    }

    private func status(_ s: WikiSource) -> String {
        switch s.status {
        case "reading": return String(localized: "Lendo…")
        case "failed": return s.error ?? String(localized: "Falhou")
        default: return [s.addedAt.map { When.ago($0) }, s.changes.map { $0 == 1 ? String(localized: "\($0) mudança") : String(localized: "\($0) mudanças") }].compactMap { $0 }.joined(separator: " · ")
        }
    }

    /// A swipe that was on its way when the upkeep stopped being this person's asks nothing of the server.
    private func readAgain(_ s: WikiSource) async {
        guard store.noWikiUpkeep == nil else { return }
        await store.perform(.wikiIngestAgain(s.id), failed: String(localized: "Não consegui."))
    }

    /// Tried when offline too while there is nothing to show: the screen then says why. What was read stays when another
    /// reading doesn't come.
    private func load() async {
        let visit = store.sessionVisit
        guard store.keepsWikiVisit(visit), !Task.isCancelled, store.phase == .live || sources == nil else { return }
        failed = nil
        do {
            let read = try await store.request(.wikiSources, as: [WikiSource].self)
            guard store.keepsWikiVisit(visit), !Task.isCancelled else { return }
            sources = read.sorted { ($0.addedAt ?? 0) > ($1.addedAt ?? 0) }
        } catch {
            guard store.keepsWikiVisit(visit), !Task.isCancelled else { return }
            failed = error.localizedDescription
        }
    }

    /// Only the last one tapped opens, or says why it doesn't, and says it only to who is still on this screen.
    private func open(_ s: WikiSource) async {
        let visit = store.sessionVisit
        guard store.keepsWikiVisit(visit) else { return }
        taps += 1
        let mine = taps
        if store.problem == unopened { store.problem = nil } // the last tap's, not this one's
        do {
            let read = try await store.request(.wikiSource(s.id), as: [String: JSON].self)
            guard store.keepsWikiVisit(visit), mine == taps else { return }
            reading = (s.title ?? "", read["text"]?.plain ?? "")
        } catch {
            guard store.keepsWikiVisit(visit), mine == taps, here else { return }
            unopened = String(localized: "Não consegui abrir") + ". " + error.localizedDescription
            store.problem = unopened
        }
    }
}

/// The wiki's review: what it found broken, missing or not adding up, each with a fix to approve.
struct WikiReviewScreen: View {
    @Environment(Store.self) private var store
    @State private var review: WikiReview?
    @State private var failed: String?
    @State private var loads = 0

    var body: some View {
        List {
            if store.phase != .signedOut {
                if store.noWikiUpkeep == nil || review?.at != nil || review?.error != nil { last }
                Section(review?.findings?.isEmpty == false ? "O que achou" : "") {
                    ForEach(review?.findings ?? []) { line($0) }
                    if review?.findings?.isEmpty == true { Text("Nada pendente.").foregroundStyle(Theme.text3).listRowBackground(Color.clear) }
                }
            }
        }
        .scrollContentBackground(.hidden).background(Theme.bg)
        .tint(Theme.tint)
        .overlay {
            if store.phase == .signedOut { WikiAccessGone() }
            else if review == nil { unread }
        }
        .navigationTitle("Revisão da wiki")
        .onChange(of: store.sessionVisit) { review = nil; failed = nil }
        // Try when offline too, and read again when the connection returns.
        .task(id: "\(store.sessionVisit)\(store.wikiRevision)\(store.phase == .live)") { await load() }
        .refreshable { await load() }
    }

    @ViewBuilder private var unread: some View {
        if let failed {
            ContentUnavailableView {
                Label("Não consegui abrir", systemImage: "wifi.exclamationmark")
            } description: { Text(failed) } actions: {
                Button("Tentar de novo") { Task { await load() } }.buttonStyle(.borderedProminent).tint(Theme.tintFill)
            }
        } else {
            ProgressView()
        }
    }

    /// The last review, and another one for who runs it.
    private var last: some View {
        Section {
            if store.noWikiUpkeep == nil {
                Button(review?.running == true ? "Revisando…" : "Revisar agora", systemImage: "sparkle.magnifyingglass") {
                    tend { await store.perform(.wikiRunReview, failed: String(localized: "Não consegui começar a revisão.")) }
                }
                .disabled(review?.running == true)
            }
            if let at = review?.at { Text("Última revisão: \(When.ago(at))").font(.caption).foregroundStyle(Theme.text3) }
            if let e = review?.error { Text(e).font(.caption).foregroundStyle(Theme.danger) }
        }
        .listRowBackground(Theme.panel)
    }

    private func line(_ f: WikiFinding) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Pill(text: word(f.kind), color: Theme.warn)
            MarkdownView(text: f.text ?? "", style: .body)
            if store.noWikiUpkeep == nil || f.change != nil { actions(f) }
        }
        .padding(.vertical, 4)
        .listRowBackground(Theme.panel)
    }

    private func actions(_ f: WikiFinding) -> some View {
        HStack {
            if store.noWikiUpkeep == nil {
                Button("Ignorar") { tend { await store.perform(.wikiDismissFinding(f.id), failed: String(localized: "Não consegui.")) } }.buttonStyle(.bordered)
            }
            if let c = f.change {
                NavigationLink(value: Route.wikiChange(c.id)) { Text("Ver o conserto") }.buttonStyle(.borderedProminent).tint(Theme.tintFill)
            }
        }
        .controlSize(.small)
    }

    /// A tap that was on its way when the upkeep stopped being this person's asks nothing of the server.
    private func tend(_ work: @escaping @MainActor () async -> Void) {
        let visit = store.sessionVisit
        Task {
            guard store.keepsWikiVisit(visit), store.noWikiUpkeep == nil else { return }
            await work()
            guard store.keepsWikiVisit(visit) else { return }
            await load()
        }
    }

    /// Only the latest reading in this visit counts. What was read stays when another reading doesn't come.
    private func load() async {
        let visit = store.sessionVisit
        guard store.keepsWikiVisit(visit), !Task.isCancelled else { return }
        loads += 1
        let mine = loads
        failed = nil
        do {
            let read = try await store.request(.wikiReview, as: WikiReview.self)
            guard store.keepsWikiVisit(visit), mine == loads, !Task.isCancelled else { return }
            review = read
        } catch {
            guard store.keepsWikiVisit(visit), mine == loads, !Task.isCancelled else { return }
            failed = error.localizedDescription
        }
    }

    private func word(_ k: String?) -> String {
        ["broken": String(localized: "link quebrado"), "missing": String(localized: "página faltando"), "orphan": String(localized: "página solta"), "contradiction": String(localized: "contradição"), "stale": String(localized: "desatualizada"), "duplicate": String(localized: "repetida"), "link": String(localized: "falta um link"), "log": String(localized: "parece um registro")][k ?? ""] ?? (k ?? "")
    }
}

/// The wiki's model: the rules the curator follows (what each kind of page has, how it's named). Only who administers
/// writes it.
struct WikiSchemaScreen: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var original: String? // nil until it loaded: an editor over nothing would save nothing over the model
    @State private var failed: String?
    @State private var busy = false
    @State private var error: String?
    @State private var unsure = false // a save got no answer: the server may have that text or the one before
    @State private var moved = false // what wasn't saved was written over a model that somebody changed since
    @State private var copied: String?
    @State private var here = false
    @Environment(\.tab) private var tab
    @Environment(\.closeRoute) private var closeRoute

    private var changed: Bool { text != original || unsure }
    private var shown: WikiModelShown { WikiModelShown(store.noWikiUpkeep, changed: changed, moved: moved) }
    /// In sight, and not on its way out: the tab's stack knows that the person went back before the screen is gone.
    private var stays: Bool {
        guard here, let tab, let paths = closeRoute.paths?.wrappedValue else { return here }
        return paths[tab].last == .wikiSchema
    }
    /// What wasn't saved while the person was elsewhere, once they are here.
    private var waits: UnsavedModel? { stays && !busy ? store.modelSaves.unsaved : nil }
    /// What the person writes. While it is saved nothing moves: what isn't sent would be lost when the screen closes.
    private var written: Binding<String> { Binding(get: { text }, set: { if !busy { text = $0 } }) }

    var body: some View {
        Group {
            if shown == .unavailable {
                WikiAccessGone()
            } else if original != nil, shown != .write {
                toRead
            } else if original != nil {
                TextEditor(text: written).textStyle(.body, design: .monospaced).scrollContentBackground(.hidden).padding(.horizontal, 12)
                    .disabled(busy)
                    .safeAreaInset(edge: .top) { if let said { Text(said).font(.footnote).foregroundStyle(Theme.danger).padding(8) } }
            } else if let failed {
                ContentUnavailableView {
                    Label("Não consegui abrir", systemImage: "wifi.exclamationmark")
                } description: { Text(failed) } actions: {
                    Button("Tentar de novo") { Task { await load() } }.buttonStyle(.borderedProminent).tint(Theme.tintFill)
                }
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bg)
        .tint(Theme.tint)
        .navigationTitle("Modelo da wiki").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let original, shown != .read, shown != .unavailable {
                ToolbarItem(placement: .confirmationAction) {
                    if shown == .unsaved {
                        Button(copied == text ? "Copiado" : "Copiar") {
                            guard shown == .unsaved else { return }
                            UIPasteboard.general.string = text
                            copied = text
                        }
                    } else {
                        SavingButton("Salvar", busy: busy, disabled: !changed, action: save)
                    }
                }
            }
        }
        .announces(heard, first: true)
        .modifier(InView(here: $here))
        .onChange(of: waits) { takeBack() }
        .onChange(of: store.sessionVisit) {
            original = nil
            text = ""
            failed = nil
            error = nil
            unsure = false
            moved = false
            copied = nil
            busy = false
        }
        .task(id: "\(store.sessionVisit)\(store.phase == .signedOut)") { await load() }
    }

    /// The model for who doesn't write it, and why they don't. What they were writing when that changed is here until they
    /// leave. It takes the field's place from the top, so what it says is seen wherever they were in the text.
    private var toRead: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let said { Text(said).textStyle(.note).foregroundStyle(Theme.danger) }
                Text(why).foregroundStyle(Theme.text2)
                if shown == .unsaved { Text(unsaved).foregroundStyle(Theme.text2) }
                Text(verbatim: text).textStyle(.body, design: .monospaced).foregroundStyle(Theme.text).textSelection(.enabled)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16).padding(.vertical, 8)
        }
    }

    /// What came of the last save, when it didn't go or nobody knows. Saving again is offered only to who still can.
    private var said: String? {
        if busy { return nil }
        if error != nil || !unsure { return error }
        let doubt = String(localized: "Não deu para saber se o modelo foi salvo.")
        return shown == .write ? doubt + " " + String(localized: "Pode salvar de novo: o mesmo texto não entra duas vezes.") : doubt
    }

    /// Said aloud when it changes: what came of a save, or why there is no field any more.
    private var heard: String? {
        guard original != nil else { return nil }
        return switch shown {
        case .write: said
        case .read: why
        case .unsaved: why + " " + unsaved
        case .unavailable: nil
        }
    }

    private var why: String {
        store.noWikiUpkeep == nil ? String(localized: "Alguém mudou o modelo da wiki desde que você o abriu.") : String(localized: "Só quem administra muda o modelo da wiki.")
    }

    private var unsaved: String { String(localized: "Não dá mais para salvar o que você escreveu. O texto fica aqui até você sair: copie se quiser guardar.") }

    private func load() async {
        let visit = store.sessionVisit
        guard store.keepsWikiVisit(visit), !Task.isCancelled else { return }
        failed = nil
        do {
            let read = try await store.request(.wikiSchema)?.plain ?? ""
            guard store.keepsWikiVisit(visit), !Task.isCancelled else { return }
            show(read)
        } catch {
            guard store.keepsWikiVisit(visit), !Task.isCancelled else { return }
            failed = error.localizedDescription
        }
    }

    /// The model the server has or, over it, what wasn't saved when the person was no longer here.
    private func show(_ there: String) {
        let opened = store.openWikiModel(there)
        original = there
        text = opened.text
        error = opened.why.map { String(localized: "Não consegui salvar. \($0)") }
        unsure = unsure || opened.unsure
        moved = opened.moved
    }

    /// Back in sight, or opened again before the answer came. What is being written here meanwhile stays.
    private func takeBack() {
        guard let waits, let original, !changed || text == waits.text else { return }
        show(original)
    }

    /// Not waited for on the way out, which may take a minute: who left is told where they are, and finds the text here.
    private func tell(_ save: Int, _ text: String, over: String, why: String?) {
        let what = why.map { String(localized: "Não consegui salvar o modelo da wiki. \($0)") } ?? String(localized: "Não deu para saber se o modelo foi salvo.")
        let told = what + " " + String(localized: "Abra o modelo de novo para ver o que você escreveu.")
        store.keepWikiModel(save, UnsavedModel(text: text, over: over, why: why, told: told))
    }

    /// Back to the wiki once the server kept it; a refusal, or not knowing, shows here, with the text still there, or
    /// wherever the person went. A tap that was on its way when the upkeep stopped being this person's asks nothing of the
    /// server.
    private func save() {
        let visit = store.sessionVisit
        guard store.keepsWikiVisit(visit), store.noWikiUpkeep == nil, !busy else { return }
        busy = true
        error = nil
        let sent = text
        let over = original ?? ""
        Task {
            defer { if store.keepsWikiVisit(visit) { busy = false } }
            guard store.keepsWikiVisit(visit), store.noWikiUpkeep == nil else { return }
            let save = store.modelSaves.send(sent)
            do {
                let end = try await store.wikiDesk.saveModel(sent)
                guard store.keepsWikiVisit(visit), store.noWikiUpkeep == nil else { return }
                if end == .unsure, !stays { return tell(save, sent, over: over, why: nil) }
                unsure = end == .unsure
                if unsure { return }
                original = sent
                dismiss()
            } catch {
                guard store.keepsWikiVisit(visit), store.noWikiUpkeep == nil else { return }
                guard stays else { return tell(save, sent, over: over, why: error.localizedDescription) }
                self.error = String(localized: "Não consegui salvar. \(error.localizedDescription)")
            }
        }
    }
}

/// A page's history: who changed it when, and going back to a version.
struct WikiHistoryScreen: View {
    let title: String
    @Environment(Store.self) private var store
    @Environment(\.closeRoute) private var closeRoute
    @State private var history: WikiHistory?
    @State private var failed: String?
    @State private var attempt = 0
    @State private var open: WikiVersion?

    var body: some View {
        List(versions) { v in
            Button { open = v } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(["create": String(localized: "Criada"), "edit": String(localized: "Editada"), "delete": String(localized: "Apagada")][v.action ?? ""] ?? String(localized: "Mudou")) \(When.ago(v.at))").font(.subheadline.weight(.medium)).foregroundStyle(Theme.text)
                    Text(by(v.by) + (v.reason.map { " · \($0)" } ?? "")).font(.caption).foregroundStyle(Theme.text3).lines(2)
                }
            }
            .listRowBackground(Theme.panel)
        }
        .scrollContentBackground(.hidden).background(Theme.bg)
        .overlay {
            if store.phase == .signedOut { WikiAccessGone() }
            else if history == nil { unread }
        }
        .navigationTitle("Histórico")
        .announces(history == nil ? failed.map { String(localized: "Não consegui abrir") + ". " + $0 } : nil)
        .onChange(of: store.sessionVisit) { history = nil; failed = nil; open = nil }
        .task(id: "\(store.sessionVisit)\(store.phase == .live)\(store.phase == .signedOut)\(attempt)") { await load() }
        .sheet(item: Binding(get: { store.phase == .signedOut ? nil : open }, set: { open = $0 })) { v in
            WikiVersionSheet(title: title, version: v, seen: history?.page, changed: { attempt += 1 }) {
                store.wikiRevision += 1
                open = nil
                closeRoute(.wikiHistory(title))
            }
        }
    }

    private var versions: [WikiVersion] {
        guard store.phase != .signedOut, let history else { return [] }
        return history.versions
    }

    @ViewBuilder private var unread: some View {
        if let failed {
            ContentUnavailableView {
                Label("Não consegui abrir", systemImage: "wifi.exclamationmark")
            } description: { Text(failed) } actions: {
                Button("Tentar de novo") { attempt += 1 }.buttonStyle(.borderedProminent).tint(Theme.tintFill)
            }
        } else {
            ProgressView()
        }
    }

    /// Tried when offline too while there is nothing to show: the screen then says why. What was read stays when another
    /// reading doesn't come.
    private func load() async {
        let visit = store.sessionVisit
        guard store.keepsWikiVisit(visit), !Task.isCancelled, store.phase == .live || history == nil else { return }
        failed = nil
        do {
            let read = try await store.wikiDesk.history(title)
            guard store.keepsWikiVisit(visit), !Task.isCancelled else { return }
            history = read
        } catch {
            guard store.keepsWikiVisit(visit), !Task.isCancelled else { return }
            failed = (error as? Refusal)?.why ?? String(localized: "Resposta inesperada do servidor.")
        }
    }

    private func by(_ who: String?) -> String {
        switch who { case "me": String(localized: "Você"); case "outside": String(localized: "Em outro app"); case "auto": String(localized: "O curador"); case "review": String(localized: "A revisão"); case "import": String(localized: "Veio do Obsidian"); case let id? where store.person(id) != nil: store.name(ofPerson: id); case let id?: store.agent(id)?.name ?? String(localized: "Um agente"); default: "" }
    }
}

/// One version of a page, to read and go back to, over the page as it was `seen` with it. A refusal shows here: the app's
/// alert can't come over a sheet. `changed`: someone changed the page first, and the history has more now.
struct WikiVersionSheet: View {
    let title: String
    let version: WikiVersion
    @State var seen: WikiPage?
    let changed: () -> Void
    let restored: () -> Void
    @Environment(Store.self) private var store
    @State private var busy = false
    @State private var error: String?
    @State private var now: WikiPage? // as someone left it meanwhile, nil when they deleted it
    @State private var asking = false

    var body: some View {
        NavigationStack {
            ScrollView { MarkdownView(text: version.after ?? String(localized: "(apagada)"), style: .body).padding(20).frame(maxWidth: .infinity, alignment: .leading) }.background(Theme.bg)
                .safeAreaInset(edge: .top) { if let error { Text(error).font(.footnote).foregroundStyle(Theme.danger).padding(8).frame(maxWidth: .infinity).background(Theme.bg) } }
                .sheetTitle(When.ago(version.at))
                .toolbar {
                    if version.after != nil {
                        ToolbarItem(placement: .confirmationAction) {
                            SavingButton("Voltar a esta", busy: busy) { Task { await restore(over: seen) } }
                        }
                    }
                }
                .interactiveDismissDisabled(busy)
        }
        .tint(Theme.tint)
        .alert(now == nil ? "A página foi apagada" : "A página mudou", isPresented: $asking) {
            Button("Voltar mesmo assim", role: now == nil ? nil : .destructive) { Task { await restore(over: now) } }
            Button("Cancelar", role: .cancel) {}
        } message: {
            Text(now == nil
                ? "Ela foi apagada depois que você abriu o histórico. Se voltar a esta versão, a página é criada de novo."
                : "Esta página recebeu uma mudança depois que você abriu o histórico. Se voltar a esta versão, o texto de agora sai da página e fica no histórico.")
        }
    }

    /// Another screen of the same page asked for a change that has no answer yet.
    static var onItsWay: String { String(localized: "Já há outra mudança desta página a caminho. Espere ela terminar e tente de novo.") }

    private func restore(over page: WikiPage?) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        error = nil
        do {
            let end = try await store.wikiDesk.restore(title, version, over: page)
            if end == .busy { return error = Self.onItsWay }
            if store.problem == Self.onItsWay { store.problem = nil }
            if end == .unsure {
                error = String(localized: "Não deu para saber se a versão voltou. Confira a página antes de tentar de novo.")
                return changed()
            }
            guard case .changed(let left) = end else { return restored() }
            now = left
            asking = true
            changed()
        } catch {
            self.error = String(localized: "Não consegui voltar a esta versão. \(error.localizedDescription)")
        }
    }
}
