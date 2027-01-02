import Foundation

/// The photos and files of a draft or of a message on its way, as this device keeps them.
public struct LocalMedia: Codable, Sendable {
    struct Part: Codable, Sendable {
        let name: String
        let mime: String?
        let data: Data
    }
    let images: [Part]
    let docs: [Part]

    @MainActor public init(_ draft: ChatDraft) {
        images = draft.images.map { Part(name: $0.name, mime: $0.mime, data: $0.data) }
        docs = draft.docs.map { Part(name: $0.name, mime: nil, data: $0.data) }
    }

    @MainActor public func restore(_ draft: ChatDraft) {
        draft.images = images.map { ($0.name, $0.mime ?? "image/jpeg", $0.data) }
        draft.docs = docs.map { ($0.name, $0.data) }
    }

    /// What its row says of one without words.
    public var name: String? { docs.first?.name ?? images.first?.name }
}

/// How a send ended. `unsure`: its answer was lost or the server failed, and it may be in the conversation. `unsent`: its
/// line went before it did, and nothing was written.
public enum SendEnd: Sendable { case sent, refused, unsure, unsent }

/// A message waiting for the line, or that didn't go.
public struct PendingSend: Identifiable, Codable, Sendable {
    public enum State: String, Codable, Sendable { case queued, sending, failed }
    public var state = State.queued
    public var id = UUID()
    public var created = Date()
    public let conversation: String
    public let thread: String?
    public let text: String
    public let media: LocalMedia
    public let leave: FileLeave? // for the agents it calls to have the files
    private var inDoubt: Bool? // nil in one kept by the app of before
    /// It may be in the conversation already. It stays so until it goes: a refusal is only about the last try.
    public var doubt: Bool { inDoubt == true }
    private var sure: Bool? // the person said to send it even so
    /// Sent again, it may be there twice: it may have arrived, and the server knows its id no more.
    public var mayRepeat: Bool { doubt && !receiptStands(since: created) }
    /// Then only the person says to send it, and it doesn't go by itself.
    public var held: Bool { mayRepeat && sure != true }

    /// To the queue once more. `sure`: the person was told that it may be there twice, and said to send it.
    public mutating func retry(sure: Bool) {
        state = .queued
        self.sure = sure
    }

    /// What the person sends, with the leave they gave.
    @MainActor public init(_ draft: ChatDraft, to conversation: String, thread: String?) {
        self.conversation = conversation
        self.thread = thread
        text = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
        media = LocalMedia(draft)
        leave = draft.leave
    }

    /// Back to the field, to change it. It is another message then: the leave is asked again.
    @MainActor public func edit(_ draft: ChatDraft) {
        draft.text = text
        media.restore(draft)
    }

    /// Whether the agents it calls now are the ones the person let have its files.
    public func reaches(_ called: [Agent]) -> Bool { leave.map { $0.to.sorted() == called.map(\.id).sorted() } ?? true }

    public enum ComputerCheck: Sendable { case unchecked, known, unknown }
    public enum Step: Equatable, Sendable {
        case checkThread, checkComputers, send
        case hold, duplicate, recipients, exposure, deleted, unknown
    }

    /// Ask again after each lookup, with the current recipients. A decision to
    /// send is good only until the next suspension.
    @MainActor public func nextStep(server: UUID, conversation: Bool, called: [Agent],
                                    thread standing: ThreadStanding?, computers: ComputerCheck, refreshed: Bool = false,
                                    opens: (Agent) -> Bool) -> Step {
        guard conversation, !Self.requiresReview(id.uuidString, server: server) else { return .hold }
        guard !held else { return .duplicate }
        guard reaches(called) else { return .recipients }
        if thread != nil {
            guard let standing else { return .checkThread }
            // A snapshot invalidated the root during the computer lookup. Recheck
            // it once. A failed lookup still waits for a manual retry.
            if standing == .looking, computers == .known, !refreshed { return .checkThread }
            guard standing == .here else { return standing == .gone ? .deleted : .unknown }
        }
        if let leave, leave.there != nil {
            switch computers {
            case .unchecked: return .checkComputers
            case .unknown: return .unknown
            case .known:
                if leave.goesFurther(called, computes: opens) { return .exposure }
            }
        }
        return .send
    }

    /// What becomes of it once it was sent.
    public enum After: Sendable { case over, again, failed }

    /// `lost`: the person lost the conversation meanwhile, and nothing for it stays here. `checked`: it was already checked
    /// again. Its state is the one to keep.
    public mutating func ended(_ end: SendEnd, lost: Bool, checked: Bool) -> After {
        if end == .sent || lost { return .over }
        if end == .unsure { inDoubt = true }
        let again = end == .unsent && !checked
        state = again ? .queued : .failed
        return again ? .again : .failed
    }

    // Access may change while a send's conversation is unreadable. Keep just the send IDs,
    // outside the protected queue files, until the person discards them or saves a retry.
    private static func reviewKey(_ server: UUID) -> String { "review-sends-" + server.uuidString }

    @MainActor public static func forgetReviews(_ server: UUID) {
        UserDefaults.standard.removeObject(forKey: reviewKey(server))
    }

    @MainActor public static func recover(_ files: [URL], server: UUID, read: (URL) throws -> Data = { try Data(contentsOf: $0) }) -> [PendingSend] {
        let key = reviewKey(server)
        var review = Set(UserDefaults.standard.stringArray(forKey: key) ?? [])
        var pending: [PendingSend] = []
        for file in files where file.lastPathComponent.hasPrefix("send-") {
            guard let id = UUID(uuidString: String(file.lastPathComponent.dropFirst(5))) else { continue }
            guard var item = try? JSONDecoder().decode(PendingSend.self, from: read(file)), item.id == id else {
                if review.insert(id.uuidString).inserted { UserDefaults.standard.set(Array(review), forKey: key) }
                continue
            }
            item.reopened()
            if review.contains(id.uuidString) { item.state = .failed }
            pending.append(item)
        }
        return pending.sorted { $0.created < $1.created }
    }

    @MainActor private static func requiresReview(_ id: String, server: UUID) -> Bool {
        UserDefaults.standard.stringArray(forKey: reviewKey(server))?.contains(id) == true
    }

    /// A receipt lookup repeats the original send, so it needs the same permission.
    @MainActor public static func requiresReview(_ message: ServerCall, server: UUID) -> Bool {
        guard case .string(let id)? = message.params["clientId"] else { return true }
        return requiresReview(id, server: server)
    }

    /// Another visit can mark this send for review while a request is in flight.
    /// Only the person's retry can release it, and only after the write succeeds.
    @MainActor public func persist(server: UUID, manualRetry: Bool = false, write: (Data, String) throws -> Void) throws -> PendingSend {
        var saved = self
        let retry = manualRetry && state == .queued
        if !retry, Self.requiresReview(id.uuidString, server: server) {
            saved.state = .failed
        }
        try write(JSONEncoder().encode(saved), "send-" + id.uuidString)
        if retry { forgetReview(server) }
        return saved
    }

    @MainActor public func forgetReview(_ server: UUID) {
        let key = Self.reviewKey(server)
        guard let review = UserDefaults.standard.stringArray(forKey: key), review.contains(id.uuidString) else { return }
        UserDefaults.standard.set(review.filter { $0 != id.uuidString }, forKey: key)
    }

    /// The app closed as it went: no one knows whether it arrived, and the person looks before it goes again.
    public mutating func reopened() {
        guard state == .sending else { return }
        state = .failed
        inDoubt = true
    }

    /// The server's code for a message that calls an agent the person didn't allow (src/shared/agent-files.ts).
    static let otherAgents = "files-other-agents"

    /// That refusal says that this phone is behind on who answers: it reads the state again.
    public static func behind(_ code: String?) -> Bool { code == otherAgents }

    /// What the person hears when the server refuses a message. Back in the field, one with files asks again who gets them.
    public static func notSent(_ why: String, code: String?) -> String {
        behind(code)
            ? String(localized: "A mensagem agora chama outros agentes e não foi enviada. Edite-a para escolher de novo se eles recebem os arquivos.", bundle: Words.bundle)
            : String(localized: "Não consegui enviar a mensagem.", bundle: Words.bundle) + " " + why
    }

    /// What sendMessage takes. Its id goes along: asked again, the server writes the message once.
    public var params: [String: JSON] {
        var p: [String: JSON] = ["conversationId": .string(conversation), "text": .string(text), "clientId": .string(id.uuidString)]
        if let thread { p["threadId"] = .string(thread) }
        if !media.images.isEmpty {
            p["images"] = .array(media.images.map { .object(["name": .string($0.name), "mime": .string($0.mime ?? "image/jpeg"), "data": .string($0.data.base64EncodedString())]) })
        }
        // Files that aren't photos go with the message: the server keeps them with it and reads them for the agents.
        if !media.docs.isEmpty { p["files"] = .array(media.docs.map { .object(["name": .string($0.name), "data": .string($0.data.base64EncodedString())]) }) }
        if let leave {
            p["shareFiles"] = .bool(true)
            // The server writes no message that calls anyone else.
            p["shareFilesWith"] = .array(leave.to.map(JSON.string))
            if leave.zip == true { p["shareZip"] = .bool(true) }
            if leave.any {
                p["shareAnyFile"] = .bool(true)
                // And opens no computer for an agent that the person wasn't told has one.
                p["filesOnComputer"] = .array((leave.there ?? leave.to).map(JSON.string))
            }
        }
        return p
    }
}
