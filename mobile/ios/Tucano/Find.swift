import SwiftUI
import TucanoCore

struct FindResults: View {
    @Environment(Store.self) private var store
    @Environment(\.tab) private var tab
    let query: String
    @State private var hits: [MessageHit] = []
    @State private var wiki: [WikiHit] = []
    @State private var missing = false
    @State private var looking = false
    @State private var generation = 0

    var body: some View {
        let files = store.allFiles.filter { (($0.title ?? "") + " " + $0.name).localizedCaseInsensitiveContains(query) }
        let documents = store.waitingDocuments.filter { ($0.doc.name + " " + ($0.doc.summary ?? "")).localizedCaseInsensitiveContains(query) }
        let agents = store.team.filter { ($0.name + " " + $0.role + " " + $0.handle).localizedCaseInsensitiveContains(query) }
        let routines = !store.has(.routines) ? [] : store.routines.filter { $0.name.localizedCaseInsensitiveContains(query) }
        let shown = store.found(hits)
        LazyVStack(alignment: .leading, spacing: 14) {
            if looking { ProgressView().frame(maxWidth: .infinity) }
            if missing {
                Button { generation += 1 } label: { Label("Busca parcial. Tentar novamente", systemImage: "arrow.clockwise") }
            }
            ForEach(agents.prefix(6)) { a in result(a.name, a.role, "person.fill") { store.go(.agent(a.id)) } }
            ForEach(routines.prefix(5)) { r in result(r.name, String(localized: "Rotinas"), "clock") { store.go(.routines) } }
            ForEach(documents) { d in result(d.doc.name, d.doc.summary ?? String(localized: "Pendências"), "doc.badge.clock") { store.go(.inbox) } }
            ForEach(files.prefix(8)) { f in result(f.called, under(f), "doc.text") {
                store.page = URL(string: f.path, relativeTo: store.server.origin.appendingPathComponent(""))?.absoluteURL
            } }
            ForEach(wiki.prefix(6)) { hit in result(hit.title, hit.snippet, "book") { store.go(.wiki(hit.title)) } }
            ForEach(shown) { hit in result(hit.location + " · " + hit.author, hit.snippet, "bubble.left") {
                Task { await store.openHit(hit, in: tab) }
            } }
            if !looking && !missing && shown.isEmpty && wiki.isEmpty && documents.isEmpty && files.isEmpty && agents.isEmpty && routines.isEmpty {
                Text("Nenhum outro resultado.").foregroundStyle(Theme.text2)
            }
        }.padding(.vertical,14)
        .task(id: "\(query)|\(generation)|\(store.phase)") {
            looking = true
            hits = []; wiki = []; missing = false
            do { try await Task.sleep(for: .milliseconds(280)) } catch { return }
            let found = try? await store.request(.searchMessages(query), as: [MessageHit].self)
            guard !Task.isCancelled else { return }
            hits = found ?? []
            let pages = try? await store.wikiSearch(query)
            guard !Task.isCancelled else { return }
            wiki = pages ?? []
            missing = found == nil || pages == nil
            looking = false
        }
    }
    /// One that goes by its own name says the conversation it is in, and not its name again.
    private func under(_ file: Artifact) -> String {
        guard file.called == file.name, let chat = file.conversationId.flatMap({ store.conversation($0) }) else { return file.name }
        return store.title(of: chat)
    }
    private func result(_ name: String, _ detail: String, _ icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: icon).foregroundStyle(Theme.actionText).frame(minWidth: 28)
                VStack(alignment: .leading, spacing: 4) {
                    Text(name).font(.subheadline.bold()).lines(1)
                    Text(detail).font(.subheadline).foregroundStyle(Theme.text2).lines(2, large: 4)
                }
                Spacer()
            }.frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain).multilineTextAlignment(.leading)
    }
}
