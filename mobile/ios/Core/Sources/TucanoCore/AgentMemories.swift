import Foundation
import Observation

/// What an agent keeps of a conversation this person reads (src/shared/agent-memories.ts AgentMemoryView).
public struct AgentMemory: Decodable, Identifiable, Hashable, Sendable {
    /// What the server takes of its words (AGENT_MEMORY_LIMITS.text), counted as it counts them: in UTF-16.
    public static let limit = 500

    public let id: String
    public let agentId: String
    public let conversationId: String // where it was said, and the only place where it is used
    public private(set) var text: String
    public private(set) var edited: Bool // someone changed it since it was approved
    public private(set) var by: String // who changed it last, or who approved it
    public private(set) var at: Double // …and when
    public private(set) var used: Bool // the agent goes by it: everyone who reads the conversation now could read it then
    public let canEdit: Bool // this person may change it or delete it: the server says so of each one

    enum K: String, CodingKey { case id, agentId, conversationId, text, keptBy, keptAt, editedBy, editedAt, used, canEdit }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        id = try c.decode(String.self, forKey: .id)
        agentId = c.value(.agentId, "")
        conversationId = c.value(.conversationId, "")
        text = c.value(.text, "")
        let editedBy: String? = c.maybe(.editedBy)
        edited = editedBy != nil
        by = editedBy ?? c.value(.keptBy, "")
        at = c.maybe(.editedAt) ?? c.value(.keptAt, 0)
        used = c.value(.used, true)
        canEdit = c.value(.canEdit, false)
    }

    /// Its words on one line, to tell it from another by ear.
    public var brief: String { text.brief }

    /// As the server has it once this person saved these words: in use again, for whoever reads the conversation now.
    mutating func saved(_ words: String, by you: String?) {
        text = words
        edited = true
        by = you ?? by
        at = Date().timeIntervalSince1970 * 1000
        used = true
    }
}

public struct AgentMemoryList: Decodable, Sendable {
    public internal(set) var memories: [AgentMemory]
    public let more: Bool // there are older ones than these

    enum K: String, CodingKey { case memories, more }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        memories = try c.decode([AgentMemory].self, forKey: .memories)
        more = c.value(.more, false)
    }
}

@MainActor
public protocol MemoryServer: AnyObject {
    var you: String? { get } // the person this phone is
    @discardableResult
    func request(_ method: String, _ params: [String: JSON]) async throws -> JSON?
    func agent(_ id: String?) -> Agent?
    func conversation(_ id: String) -> Conversation?
}

/// Which refusal of the server's it is, by its code: its words change with the language.
private func refusedAs(_ e: any Error, _ code: String) -> Bool { refused(e) && (e as? any CodedFailure)?.code == code }

/// The memories a screen shows, of every agent or of one: read from the server, changed there and read again. Kept only
/// while the screen is open, never on the phone's disk.
@MainActor @Observable
public final class MemoryShelf {
    /// How long a change that someone else got ahead of holds its turn: a second tap isn't for words nobody read.
    static let beat = Duration.milliseconds(500)

    /// Nil until the first read.
    public private(set) var list: AgentMemoryList?
    /// The last read didn't come: what shows may be old.
    public private(set) var failed = false
    private let server: any MemoryServer
    private let agentId: String?
    private let turns = Turns()
    /// The one whose words are being changed, and the one asked about before it goes for good.
    public var editing: AgentMemory? {
        get { edited.flatMap { deleted && !sees($0) ? nil : $0 } }
        set { (edited, changedSince, deleted) = (newValue, false, false) }
    }
    public var removing: AgentMemory? { didSet { changedSince = false } }
    /// The one open was changed since this person read it, and nothing was done: `editing`, or `removing`, is
    /// how it is now, and what is asked of it next goes over those words.
    public private(set) var changedSince = false
    /// …by this same person: here, in a change whose answer was lost, or on another device.
    public var changedByYou: Bool { changedSince && (editing ?? removing)?.by == server.you }
    private var edited: AgentMemory?
    private var deleted = false
    /// The one being changed was deleted: what was typed is only there to be copied. The server says the same of what this
    /// person may not see any more, so it stays open only while they see its agent and its conversation.
    public var gone: Bool { deleted && editing != nil }
    private func sees(_ m: AgentMemory) -> Bool { server.agent(m.agentId) != nil && server.conversation(m.conversationId) != nil }
    @ObservationIgnored private var reads = Reread()
    @ObservationIgnored private var forgotten = 0
    @ObservationIgnored private var reading: Task<Void, Never>?

    public init(_ server: any MemoryServer, agentId: String? = nil) {
        self.server = server
        self.agentId = agentId
    }

    /// That one has a change on its way.
    public func busy(_ id: String) -> Bool { turns.has(id) }

    /// This phone was signed out: nothing read stays, nor comes in with an answer still on its way.
    public func forget() {
        forgotten += 1
        reads = Reread()
        list = nil
        failed = false
        editing = nil
        removing = nil
    }

    /// This person reads that conversation no more: what is from there goes at once, and the server says what is left.
    public func left(_ conversationId: String) async {
        if edited?.conversationId == conversationId { editing = nil }
        if removing?.conversationId == conversationId { removing = nil }
        if var now = list {
            now.memories.removeAll { $0.conversationId == conversationId }
            list = now
        }
        reads.told()
        await load()
    }

    /// Read from the server: over when nothing is left to read, for everyone who asked meanwhile. A read is shared, so
    /// a screen that goes away doesn't stop it.
    public func load() async {
        if reads.ask() { reading = Task { await read() } }
        await reading?.value
    }

    private func read() async {
        let before = forgotten
        let answer = try? await server.request("agentMemories", ["agentId": agentId.map(JSON.string) ?? .null])
        let read = try? answer?.decode(AgentMemoryList.self)
        guard before == forgotten else { return }
        let (keep, again) = reads.ended()
        if keep, let read {
            list = read
            compare(read)
        }
        if !again { failed = read == nil }
        if again, reads.ask() { await self.read() }
    }

    /// Whether what is open is still in the list just read. Past the end of a list cut short, it may be.
    private func compare(_ list: AgentMemoryList) {
        if let removing, now(removing) == nil, !sees(removing) { self.removing = nil }
        guard let edited else { return }
        if now(edited) != nil {
            deleted = false
        } else if !sees(edited) {
            editing = nil
        } else if !list.more {
            (changedSince, deleted) = (false, true)
        }
    }

    /// The server has it no more, nor does the list, even if it can't be read again.
    private func lose(_ id: String) {
        list?.memories.removeAll { $0.id == id }
        if edited?.id == id { (changedSince, deleted) = (false, true) }
    }

    /// New words for it: from then on it is for whoever reads the conversation now.
    public func edit(_ memory: AgentMemory, _ text: String) async throws -> Bool {
        try await change(memory, .editing) {
            try await server.request("editAgentMemory", ["id": .string(memory.id), "text": .string(text), "was": .string(memory.text)])
        } done: { all in
            for i in all.indices where all[i].id == memory.id { all[i].saved(text, by: server.you) }
        } landed: { now, _ in
            // Someone else's change is never this one, even with the same words, nor is what was there before: only a
            // space may differ.
            guard let now else { return false }
            return now.at != memory.at && sameWords(now.text, text) && now.by == server.you && now.used
        }
    }

    /// Gone for good. One that was gone already is no refusal.
    public func remove(_ memory: AgentMemory) async throws -> Bool {
        try await change(memory, .removing) {
            do {
                try await server.request("removeAgentMemory", ["id": .string(memory.id), "was": .string(memory.text)])
            } catch let e where refusedAs(e, "not-found") {}
        } done: { all in all.removeAll { $0.id == memory.id } } landed: { now, list in now == nil && !list.more }
    }

    private enum Opened { case editing, removing }

    /// True once it is so. False when that one has a change on its way already, or when someone else changed it first
    /// (`changedSince`) or deleted the one being edited (`gone`). Throws what the server refused, or a lost answer.
    /// Whatever came of it, the list is read again before it lets go. `landed`: whether it went through when its answer
    /// never came.
    private func change(
        _ memory: AgentMemory, _ opened: Opened, _ ask: @MainActor () async throws -> Void,
        done: (inout [AgentMemory]) -> Void, landed: (AgentMemory?, AgentMemoryList) -> Bool
    ) async throws -> Bool {
        let went = try await turns.run(memory.id) {
            let before = forgotten
            var failed: Error?
            do {
                try await ask()
                if var now = list {
                    done(&now.memories)
                    list = now
                }
            } catch { failed = error }
            if before == forgotten {
                reads.told()
                if let failed, refusedAs(failed, "not-found") { lose(memory.id) }
                await load()
            }
            guard let failed else { return true }
            return try await ended(memory, opened, failed, before, landed)
        }
        return went == true
    }

    /// What came of a change that failed with `why`, by the list read after it.
    private func ended(
        _ memory: AgentMemory, _ opened: Opened, _ why: any Error, _ before: Int,
        _ landed: (AgentMemory?, AgentMemoryList) -> Bool
    ) async throws -> Bool {
        // Signed out meanwhile: whoever comes after hears nothing of it.
        guard before == forgotten else { return false }
        if opened == .editing, deleted, edited?.id == memory.id { return false }
        guard !self.failed, let list else { throw why }
        // No answer, or a server that failed midway: it may have been done, and the list says so.
        if !refused(why) || refusedAs(why, "failed") {
            if landed(now(memory), list) { return true }
            throw why
        }
        guard refusedAs(why, "changed") else { throw why }
        // The question holds nothing back once it is on screen: it comes only after the rest, and the form's words before it.
        if opened == .removing { try? await Task.sleep(for: Self.beat) }
        guard before == forgotten else { return false }
        // Read only now: this person may have lost the conversation, or opened something else.
        let mine = switch opened {
        case .editing: editing?.id == memory.id
        case .removing: editing == nil && removing == nil
        }
        guard mine, let theirs = now(memory) else { throw why }
        switch opened {
        case .editing: editing = theirs
        case .removing: removing = theirs
        }
        changedSince = true
        if opened == .editing { try? await Task.sleep(for: Self.beat) }
        return false
    }

    private func now(_ memory: AgentMemory) -> AgentMemory? { list?.memories.first { $0.id == memory.id } }
}

/// Whether these are the same words, whatever the server tidied in them: spaces, breaks and what nobody sees. The Android
/// app's sameWords, which test/mobile-memory-text.test.ts, at the root, holds to the server. Apple has signs of its own
/// (its logo) among those for private use, so that `\p{C}` lacks them.
func sameWords(_ one: String, _ other: String) -> Bool {
    let tidied = #"[\s\p{C}\p{Default_Ignorable_Code_Point}\uE000-\uF8FF\u2800\uFFFC\x{1D159}]"#
    let told = [one, other].map { $0.replacingOccurrences(of: tidied, with: "", options: .regularExpression) }
    return told[0] == told[1]
}
