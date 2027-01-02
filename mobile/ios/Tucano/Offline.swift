import SwiftUI
import TucanoCore

/// Files are scoped to a paired device, excluded from backup and protected while locked.
/// A send interrupted after dispatch must never be replayed automatically.
@MainActor @Observable
final class Offline {
    private let server: UUID
    private let folder: URL
    private let removal: OfflineRemoval
    let draftFiles: DraftFiles
    private(set) var pending: [PendingSend] = []
    private static func path(_ id: UUID) -> URL {
        URL.applicationSupportDirectory.appending(path: "TucanoOffline").appending(path: id.uuidString)
    }
    static func forgetForms(_ id: UUID, retire: Bool = true) {
        FormDrafts.forget(server: id, retire: retire) {
            do { try FileManager.default.removeItem(at: path(id).appending(path: "form-drafts")) }
            catch CocoaError.fileNoSuchFile { }
        }
    }
    private static func removeCopy(_ id: UUID) {
        OfflineRemoval(server: id).erase { try FileManager.default.removeItem(at: path(id)) }
    }
    static func erase(_ id: UUID, scope: OfflineVisit.Erasure = .forget) {
        if scope == .forget { OfflineVisit.forget(id) }
        ReadingPlaces.erase(id.uuidString)
        forgetForms(id, retire: scope == .forget)
        removeCopy(id)
        PendingSend.forgetReviews(id)
        UserDefaults.standard.removeObject(forKey: "backup-" + id.uuidString)
        UserDefaults.standard.removeObject(forKey: "drafts-" + id.uuidString)
        UserDefaults.standard.removeObject(forKey: Spoken.key(id))
        BrandNames.shared.erase(id)
        // A late sign-out after switching servers must not reset the active server's phone-wide state.
        if scope == .previous { return }
        ExportFile.erase()
        // The look on this phone was that person's. One still signed in elsewhere brings theirs when it opens.
        UserDefaults.standard.set(Look.system.rawValue, forKey: "appearance")
    }
    init(_ id: UUID) {
        server = id
        folder = Self.path(id)
        draftFiles = DraftFiles(folder)
        removal = OfflineRemoval(server: id)
        retryRemoval()
        guard removal.available else { return }
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        pending = PendingSend.recover(files, server: id)
    }
    func retryRemoval() {
        removal.retry { try FileManager.default.removeItem(at: folder) }
    }
    private func write(_ data: Data, _ name: String) throws {
        guard removal.available else { throw CocoaError(.fileWriteNoPermission) }
        var dir = folder
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try dir.setResourceValues(values)
        try data.write(to: dir.appending(path: name), options: [.atomic, .completeFileProtection])
    }
    func formDrafts() throws -> Data? {
        guard removal.available else { throw CocoaError(.fileReadNoPermission) }
        do { return try Data(contentsOf: folder.appending(path: "form-drafts")) }
        catch CocoaError.fileReadNoSuchFile { return nil }
    }

    func saveFormDrafts(_ data: Data?) throws {
        if let data { try write(data, "form-drafts"); return }
        do { try FileManager.default.removeItem(at: folder.appending(path: "form-drafts")) }
        catch CocoaError.fileNoSuchFile { }
    }

    func restore(_ draft: ChatDraft, key: String) {
        guard removal.available else { return }
        guard let data = draftFiles.read(key), let media = try? JSONDecoder().decode(LocalMedia.self, from: data) else { return }
        media.restore(draft)
    }
    func save(_ draft: ChatDraft, key: String) throws {
        let empty = draft.images.isEmpty && draft.docs.isEmpty
        if !empty { try write(JSONEncoder().encode(LocalMedia(draft)), DraftFiles.name(key)) }
        try draftFiles.saved(key, empty: empty)
    }
    @discardableResult func put(_ item: PendingSend, manualRetry: Bool = false) throws -> PendingSend {
        let saved = try item.persist(server: server, manualRetry: manualRetry, write: write)
        if let i = pending.firstIndex(where: { $0.id == saved.id }) { pending[i] = saved }
        else { pending.append(saved) }
        return saved
    }
    func discard(_ item: PendingSend) throws {
        try FileManager.default.removeItem(at: folder.appending(path: "send-" + item.id.uuidString))
        item.forgetReview(server)
        pending.removeAll { $0.id == item.id }
    }
    /// This person lost a conversation: nothing kept for it stays.
    func leave(_ conversation: String, _ left: Leaving) {
        draftFiles.leave(conversation, keys: left.files)
        for item in left.sends { try? discard(item) }
    }
    func reset() { pending = [] }
    func chatPins() -> Set<String> {
        guard removal.available else { return [] }
        return (try? JSONDecoder().decode(Set<String>.self, from: Data(contentsOf: folder.appending(path: "chat-pins")))) ?? []
    }
    func saveChatPins(_ ids: Set<String>) throws { try write(JSONEncoder().encode(ids), "chat-pins") }
    struct Favorite: Codable, Hashable {
        let chat: String
        let id: String
    }
    func favorites() -> [Favorite] {
        guard removal.available else { return [] }
        return (try? JSONDecoder().decode([Favorite].self, from: Data(contentsOf: folder.appending(path: "favorites")))) ?? []
    }
    func saveFavorites(_ values: [Favorite]) throws { try write(JSONEncoder().encode(values), "favorites") }
    func muted() -> [String] {
        guard removal.available else { return [] }
        return (try? JSONDecoder().decode([String].self, from: Data(contentsOf: folder.appending(path: "muted")))) ?? []
    }
    func saveMuted(_ ids: [String]) throws { try write(JSONEncoder().encode(ids), "muted") }
    /// Where the person stopped reading, as it was written: ReadingPlaces reads it.
    func places() -> Data? { removal.available ? try? Data(contentsOf: folder.appending(path: "places")) : nil }
    /// When they can't be written, the ones from before go: what the person lost since would still be in them.
    func savePlaces(_ kept: Data?) {
        if let kept, (try? write(kept, "places")) != nil { return }
        try? FileManager.default.removeItem(at: folder.appending(path: "places"))
    }
    var hasCopy: Bool { removal.available && FileManager.default.fileExists(atPath: folder.appending(path: "recent").path) }
    func recent() -> Snapshot? {
        guard removal.available else { return nil }
        return try? JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: folder.appending(path: "recent")))
    }
    /// What is here now, for the next time the app opens without a line. When it can't be written, the one from before
    /// goes: what left since would still be in it.
    func cache(you: String?, people: [Person], agents: [Agent], conversations: [Conversation], messages: [Message], served: Served) {
        do { try keep(you, people, agents, conversations, messages, served) }
        catch { try? FileManager.default.removeItem(at: folder.appending(path: "recent")) }
    }
    private func keep(_ you: String?, _ people: [Person], _ agents: [Agent], _ conversations: [Conversation], _ all: [Message], _ served: Served) throws {
        // Only the fields needed to read conversations. No credentials, settings or tool arguments.
        let messages = all.sorted { $0.at > $1.at }.prefix(300).map(\.kept)
        var data: [String: Any] = [
            "messages": messages, "you": you as Any,
            "people": people.map { ["id": $0.id, "name": $0.name, "role": $0.role] },
            "agents": agents.map { ["id": $0.id, "name": $0.name, "handle": $0.handle, "color": $0.color, "archived": $0.archived, "deleted": $0.deleted, "kind": $0.kind as Any] as [String: Any] },
            "conversations": conversations.map { ["id": $0.id, "name": $0.name, "kind": $0.kind, "members": $0.members] as [String: Any] }
        ]
        // What it answers: offline, the app offers what it did.
        if let methods = served.methods { data["postgres"] = ["methods": Array(methods)] }
        try write(JSONSerialization.data(withJSONObject: data), "recent")
    }
}

extension Store {
    func queue(_ draft: ChatDraft, to conversation: String, thread: String?) -> Bool {
        guard !stopped, !draft.discarded, canCompose(conversation) else { return false }
        do {
            try offline.put(PendingSend(draft, to: conversation, thread: thread))
            flushQueue()
            return true
        } catch { problem = error.localizedDescription; return false }
    }
    func flushQueue() {
        guard phase == .live, !flushingQueue, !stopped else { return }
        flushingQueue = true
        Task {
            defer { flushingQueue = false }
            var checked: UUID?
            do {
                while phase == .live, !stopped, var item = offline.pending.first(where: { $0.state == .queued }) {
                    guard conversations.contains(where: { $0.id == item.conversation }) else {
                        item.state = .failed
                        try offline.put(item)
                        continue
                    }
                    // While it waited, the server may have forgotten it: only the person sends it then.
                    guard !item.held else {
                        item.state = .failed
                        try offline.put(item)
                        problem = String(localized: "Envio sem confirmação. Confira a conversa antes de repetir.")
                        continue
                    }
                    // While it waited, a channel's agents or its people may have changed: its files go to no one else.
                    guard item.reaches(called(by: item.text, in: item.conversation)) else {
                        item.state = .failed
                        try offline.put(item)
                        problem = String(localized: "A mensagem agora chama outros agentes. Confira se ela já está na conversa. Se não estiver, edite-a para escolher de novo se eles recebem os arquivos.")
                        continue
                    }
                    // While it waited, the thread's first message may have been deleted: without it, an older server would write the reply in the channel.
                    let standing = await threadForReply(item)
                    guard !stopped else { return }
                    guard phase == .live, offline.pending.contains(where: { $0.id == item.id && $0.state == .queued }) else { continue }
                    guard standing == .here else {
                        item.state = .failed
                        try offline.put(item)
                        problem = standing == .gone ? String(localized: "A thread não está mais aqui, e a resposta não foi enviada.") : String(localized: "Não consegui enviar a mensagem.")
                        continue
                    }
                    // What the option said changes once an agent has a computer: who has one now is asked last, with nothing left to wait for.
                    if let leave = item.leave, leave.there != nil {
                        await computers.read()
                        guard !stopped else { return }
                        guard phase == .live, offline.pending.contains(where: { $0.id == item.id && $0.state == .queued }), threadStands(item) else { continue }
                        let known = computers.known
                        guard known, !leave.goesFurther(called(by: item.text, in: item.conversation), computes: computers.opens) else {
                            item.state = .failed
                            try offline.put(item)
                            problem = known ? String(localized: "Um agente desta mensagem agora tem computador e pode receber os arquivos inteiros. Confira se ela já está na conversa. Se não estiver, edite-a para escolher de novo se ele recebe os arquivos.") : String(localized: "Não consegui enviar a mensagem.")
                            continue
                        }
                    }
                    item.state = .sending
                    guard try offline.put(item).state == .sending else { continue }
                    let end = await send(item)
                    // Signed out meanwhile, it isn't here: the next session gets nothing of it.
                    guard !stopped, offline.pending.contains(where: { $0.id == item.id }) else { return }
                    switch item.ended(end, lost: lost(item.conversation), checked: checked == item.id) {
                    case .over: try offline.discard(item)
                    case .again:
                        checked = item.id
                        try offline.put(item)
                        await reload()
                    case .failed:
                        if end == .unsent { problem = String(localized: "Não consegui enviar a mensagem.") }
                        try offline.put(item)
                    }
                }
            } catch { problem = error.localizedDescription }
        }
    }
}

struct OutboxRows: View {
    @Environment(Store.self) private var store
    let conversation: String
    let thread: String?
    let draft: ChatDraft
    var standing = ThreadStanding.here // where the thread's first message is: without it nothing is sent
    @State private var removing: PendingSend?
    @State private var repeating: PendingSend? // one that could be there twice, for the person to hear it first
    @State private var editing: PendingSend? // one that may be in the conversation already, for the person to hear it first
    @ScaledMetric(relativeTo: .footnote) private var one: CGFloat = 80 // as tall as one is, with what can be done with it
    @ScaledMetric(relativeTo: .footnote) private var line: CGFloat = 30 // one more, when it takes two to say what can be done
    @Environment(\.dynamicTypeSize) private var size
    var body: some View {
        let items = store.offline.pending.filter { $0.conversation == conversation && $0.thread == thread }
        if !items.isEmpty {
            ScrollView {
                ForEach(items) { item in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(item.text.isEmpty ? item.media.name ?? "" : item.text).lines(1, large: 2)
                        // Larger text has no room for all of it in one line.
                        ViewThatFits(in: .horizontal) {
                            HStack { state(item); Spacer(); actions(item) }
                            VStack(alignment: .leading, spacing: 6) { state(item); HStack { actions(item) } }
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }.font(.footnote.weight(.semibold))
                    }.font(.subheadline).padding(8).background(Theme.panel, in: RoundedRectangle(cornerRadius: 14))
                }
            }.frame(maxHeight: max(items.count == 1 ? 80 : 150, size.isAccessibilitySize ? one + line : one))
            .confirmationDialog("Descartar envio?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { item in
                Button("Descartar", role: .destructive) { remove(item) }
            }
            .confirmationDialog("Esta mensagem pode já estar na conversa", isPresented: Binding(get: { editing != nil }, set: { if !$0 { editing = nil } }), titleVisibility: .visible, presenting: editing) { item in
                Button("Editar") { edit(item) }
            } message: { _ in Text("Confira a conversa antes. Editada, ela vai como outra mensagem.") }
            .confirmationDialog("Esta mensagem pode já estar na conversa", isPresented: Binding(get: { repeating != nil }, set: { if !$0 { repeating = nil } }), titleVisibility: .visible, presenting: repeating) { item in
                Button("Tentar novamente") { retry(item, sure: true) }
            } message: { _ in Text("Confira a conversa antes. Enviada de novo agora, ela pode aparecer duas vezes.") }
        }
    }
    @ViewBuilder private func state(_ item: PendingSend) -> some View {
        switch item.state {
        case .sending: HStack { ProgressView(); Text("Enviando…") }
        case .queued: Text("Aguardando conexão")
        case .failed:
            Text(item.doubt ? "Sem confirmação" : "Não enviado").foregroundStyle(Theme.danger)
            if standing != .gone { Button("Tentar novamente") { if item.mayRepeat { repeating = item } else { retry(item, sure: false) } } }
        }
    }
    @ViewBuilder private func actions(_ item: PendingSend) -> some View {
        if item.state != .sending {
            if standing != .here {
                if !item.text.isEmpty { Button("Copiar") { UIPasteboard.general.string = item.text } }
            } else if !draft.hasContent && !draft.busy {
                Button("Editar") { if item.doubt { editing = item } else { edit(item) } }
            }
            Button(role: .destructive) { removing = item } label: { Image(systemName: "trash") }.accessibilityLabel("Descartar")
        }
    }
    private func edit(_ item: PendingSend) {
        guard !draft.hasContent, !draft.busy, current(item) else { return }
        item.edit(draft)
        remove(item)
    }
    private func retry(_ item: PendingSend, sure: Bool) {
        // While the person read, it may have gone.
        guard var item = store.offline.pending.first(where: { $0.id == item.id && $0.state == .failed }) else { return }
        item.retry(sure: sure)
        do { try store.offline.put(item, manualRetry: true); store.flushQueue() } catch { store.problem = error.localizedDescription }
    }
    private func current(_ item: PendingSend) -> Bool {
        store.offline.pending.contains { $0.id == item.id && $0.state != .sending }
    }
    private func remove(_ item: PendingSend) {
        guard current(item) else { return }
        do { try store.offline.discard(item) } catch { store.problem = error.localizedDescription }
    }
}
