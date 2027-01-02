/// Keep ids, not copies of the text: a change replaces a message in one place.
public struct MessageIndex: Sendable {
    private struct Group {
        var ids: [String] = []
        var latest: String?
        var at = -Double.infinity

        mutating func append(_ m: Message) {
            ids.append(m.id)
            if m.at > at { latest = m.id; at = m.at }
        }
    }

    public private(set) var messages: [String: Message]
    private var conversations: [String: Group] = [:]
    private var threads: [String: Group] = [:]
    /// The files of a message that brings some, and when it is from, which is their place among the others.
    public struct Brought: Equatable, Sendable {
        let at: Double
        let files: [Artifact]
        init?(_ m: Message) {
            if m.attachments.isEmpty { return nil }
            (at, files) = (m.at, m.attachments)
        }
    }
    public private(set) var attached: [String: Brought] = [:]

    public init(_ messages: [String: Message] = [:]) {
        self.messages = messages
        for m in messages.values {
            append(m)
            attached[m.id] = Brought(m)
        }
    }

    /// The files of the messages here, the last message first.
    public var files: [Artifact] {
        attached.sorted { ($1.value.at, $0.key) < ($0.value.at, $1.key) }.flatMap(\.value.files)
    }

    private mutating func append(_ m: Message) {
        conversations[m.conversationId, default: Group()].append(m)
        if let root = m.threadId { threads[root, default: Group()].append(m) }
    }

    public mutating func put(_ m: Message) {
        let brought = Brought(m)
        if attached[m.id] != brought { attached[m.id] = brought }
        guard let old = messages.updateValue(m, forKey: m.id) else { append(m); return }
        // A correction can move a reply or change which message is newest.
        if old.conversationId != m.conversationId || old.threadId != m.threadId || old.at != m.at {
            self = MessageIndex(messages)
        }
    }

    /// Deleted for good, with whatever else went with them.
    public mutating func remove(_ ids: [String]) {
        let gone = Set(ids)
        guard messages.keys.contains(where: gone.contains) else { return }
        self = MessageIndex(messages.filter { !gone.contains($0.key) })
    }

    public func last(in id: String) -> Message? { conversations[id]?.latest.flatMap { messages[$0] } }
    public func lastAt(_ id: String) -> Double { conversations[id]?.at ?? 0 }
    public func replies(to root: String) -> Int { threads[root]?.ids.count ?? 0 }
    public func lastReply(to root: String) -> Message? { threads[root]?.latest.flatMap { messages[$0] } }

    public func timeline(_ id: String, flat: Bool) -> [Message] {
        (conversations[id]?.ids ?? []).compactMap { key in
            guard let m = messages[key], flat || m.threadId == nil else { return nil }
            return m
        }.sorted { $0.at < $1.at }
    }

    public func thread(_ root: String) -> [Message] {
        (threads[root]?.ids ?? []).compactMap { messages[$0] }.sorted { $0.at < $1.at }
    }

    /// What the screen of a conversation shows, or of one of its threads: the first message and its replies. Without that
    /// message there is nothing to show, and the conversation never takes the thread's place.
    public func rows(_ id: String, thread rootId: String?, flat: Bool) -> [Message] {
        guard let rootId else {
            let rows = timeline(id, flat: flat)
            return flat ? rows.filter { row in row.threadId.flatMap { messages[$0]?.threadArchivedAt } == nil } : rows
        }
        guard let root = messages[rootId], root.conversationId == id else { return [] }
        return [root] + thread(rootId)
    }
}
