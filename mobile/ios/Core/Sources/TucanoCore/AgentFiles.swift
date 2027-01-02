import Foundation

// A message's files sent to the agents it calls, only when the person says so on that message, as on the web page
// (Conversation.tsx, src/shared/agent-files.ts, docs/postgres-agents.md). The server decides again. In doubt, nothing
// is offered and nothing goes.

/// How far the files go (src/renderer/src/files-choice.ts): pictures and PDFs alone; the text of the documents too, which
/// the server reads; that for some of the agents, and any file to the computer of the others; or any file, to the computer
/// of each of them.
public enum FilesReach: Sendable { case seen, read, mixed, computers }

/// What the person allowed: which agents get the files, and whether any file they can open goes or only pictures and PDFs.
public struct FileLeave: Codable, Hashable, Sendable {
    public let any: Bool
    public let to: [String]

    public let zip: Bool?
    /// With `any`, which of them get the files on a computer. nil: every one, also in a message kept by the app of before.
    public let there: [String]?

    public init(any: Bool, to: [String], zip: Bool? = nil, there: [String]? = nil) {
        self.any = any
        self.to = to
        self.zip = zip
        self.there = there
    }

    /// One of them has a computer since the person chose, and could get there, whole, what they were told goes as text. The
    /// server keeps to the text. Here the person hears of it before it goes, and chooses again, as on the page.
    public func goesFurther(_ called: [Agent], computes: (Agent) -> Bool) -> Bool {
        guard let there else { return false }
        return called.contains { !there.contains($0.id) && computes($0) }
    }
}

/// The person's choice about the files in the field, for what the option said then.
public struct FilesChoice: Hashable, Sendable {
    /// false: it went by itself, and that is said.
    public private(set) var on: Bool
    private var now: FileLeave?
    private var text: String

    public init(_ leave: FileLeave, text: String) { on = true; now = leave; self.text = text }

    public var leave: FileLeave? { on ? now : nil }

    /// The choice, by what would go now (src/renderer/src/files-choice.ts): other agents or another reach take it back for
    /// good. The person who wrote for other agents knows why. With the same words someone else made the change, and they
    /// are told. nil: nothing chosen, nothing to say.
    public func followed(by text: String, now: FileLeave?) -> FilesChoice? {
        var next = self
        next.text = text
        if self.now == now { return next }
        let called = if let was = self.now, let now { was.to == now.to } else { false }
        guard called || self.text == text else { return nil }
        next.on = false
        next.now = now
        return next
    }
}

/// The option above the field. Over a limit there is no leave to give: the server would refuse the message.
public struct FileOffer: Sendable {
    public enum Limit: Sendable { case count, size, total }
    /// The pictures, PDFs and documents of one message that may go outside a computer.
    public static let count = 3, sizeMB = 5, totalMB = 8

    public let agents: [Agent]
    public let reach: FilesReach
    public let zip: Bool
    public let over: Limit?
    /// Which of them have a computer that opens any file.
    private let there: [String]
    /// A computer takes one agent at a time (src/core/postgres/computers.ts): of several, one runs code.
    public var takesTurns: Bool { reach != .seen && there.count > 1 }
    public var leave: FileLeave? {
        guard over == nil else { return nil }
        return FileLeave(any: reach != .seen, to: agents.map(\.id), zip: zip ? true : nil, there: reach == .read || reach == .mixed ? there : nil)
    }

    /// `computes`: this agent has a computer that opens any file. `reads`: the server reads documents for the ones without,
    /// and said which those are. Without that word only pictures and PDFs go to them, as an older server takes.
    public init?(_ text: String, files: [Data], names: [String] = [], called: [Agent], reads: Bool = false, computes: (Agent) -> Bool) {
        guard !called.isEmpty, !files.isEmpty, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        there = called.filter(computes).map(\.id)
        let every = there.count == called.count
        let archives = Set(names.indices.filter { names[$0].lowercased().hasSuffix(".zip") })
        zip = !archives.isEmpty
        let seen = Set(files.indices.filter { Self.pictureOrPdf(files[$0]) })
        let documents = Set(files.indices.filter { reads && !every && !seen.contains($0) && names.indices.contains($0) && Self.isDocument(names[$0]) })
        let going = files.indices.filter { archives.contains($0) || seen.contains($0) || documents.contains($0) }.map { files[$0] }
        guard every || !going.isEmpty else { return nil }
        agents = called
        reach = every ? .computers : documents.isEmpty ? .seen : there.isEmpty ? .read : .mixed
        over = every && !zip ? nil : Self.limit(going.map(\.count))
    }

    /// For what is written and attached now, by what the server said. `replies`: nil before it said whether agents answer.
    /// `reads`: it reads documents for an agent without a computer.
    @MainActor public init?(_ draft: ChatDraft, in c: Conversation?, agents: [Agent], people: [Person], replies: ReplyAccess?, reads: Bool = false, computers: ComputerBook) {
        guard let replies, replies.available, !replies.paused else { return nil }
        self.init(draft.text, files: draft.images.map(\.data) + draft.docs.map(\.data),
                  names: draft.images.map(\.name) + draft.docs.map(\.name),
                  called: Mentions.called(by: draft.text, in: c, agents: agents, shared: people.count > 1),
                  reads: reads && computers.stands, computes: computers.stillOpens)
    }

    /// The documents whose text the server reads, by the end of their names (src/shared/agent-files.ts DOCUMENT_ENDS).
    private static let documentEnds: Set<String> = ["docx", "xlsx", "csv", "txt", "md", "log", "json", "tsv", "yml", "yaml"]
    private static func isDocument(_ name: String) -> Bool {
        name.lastIndex(of: ".").map { documentEnds.contains(name[name.index(after: $0)...].lowercased()) } ?? false
    }

    private static func limit(_ sizes: [Int]) -> Limit? {
        let mb = 1024 * 1024
        if sizes.count > count { return .count }
        if sizes.contains(where: { $0 > sizeMB * mb }) { return .size }
        return sizes.reduce(0, +) > totalMB * mb ? .total : nil
    }

    /// By its first bytes, as the server tells (attachments.ts `kept`).
    private static func pictureOrPdf(_ file: Data) -> Bool {
        let head = [UInt8](file.prefix(12))
        let starts: [[UInt8]] = [[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], [0xFF, 0xD8, 0xFF], Array("GIF8".utf8), Array("%PDF-".utf8)]
        return starts.contains { head.starts(with: $0) } || (head.starts(with: "RIFF".utf8) && head.dropFirst(8).elementsEqual("WEBP".utf8))
    }
}

/// Who a message calls, found as the server does.
public enum Mentions {
    private static let channelHandles = ["everyone", "all"]

    public static func isChannelMention(_ handle: String) -> Bool { channelHandles.contains(handle.lowercased()) }

    public static func channel(_ query: String, in c: Conversation?) -> String? {
        guard let c, c.isChannel, !c.pair, !c.archived else { return nil }
        return channelHandles.first { $0.hasPrefix(query.lowercased()) }
    }

    private static let code = try! NSRegularExpression(pattern: #"(`{3,}|~{3,})[\s\S]*?(?:\1|\z)|`[^`\n]*`"#)
    // The page's own (src/shared/agents.ts), with its \w and \b spelled out: here they would take letters with accents.
    private static let mention = try! NSRegularExpression(
        pattern: "(?<![A-Za-z0-9_@])@([A-Za-z0-9][A-Za-z0-9_-]{1,59})(?:(?<=[A-Za-z0-9_])(?![A-Za-z0-9_])|(?<=-)(?=[A-Za-z0-9_]))")

    /// The @handles of a message, once each, outside code.
    public static func handles(_ text: String) -> [String] {
        let plain = code.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: " ")
        var found: [String] = []
        for m in mention.matches(in: plain, range: NSRange(plain.startIndex..., in: plain)) {
            guard let r = Range(m.range(at: 1), in: plain) else { continue }
            let handle = plain[r].lowercased()
            if !found.contains(handle) { found.append(handle) }
        }
        return found
    }

    /// The agents a message calls, as the server finds them (agent-replies.ts `called`): whoever isn't set aside and, in a
    /// channel, isn't in test. No other is left out here, or its files would go to one nobody named. `shared`: other
    /// people are here.
    public static func called(by text: String, in c: Conversation?, agents: [Agent], shared: Bool) -> [Agent] {
        guard let c, !c.archived, !c.pair else { return [] }
        if !c.isChannel { return agents.filter { $0.id == c.name && !$0.archived } }
        let callable = agents.filter { !$0.archived && $0.raw["testing"] != .bool(true) }
        let named = handles(text)
        if !named.isEmpty { return named.filter { !isChannelMention($0) }.compactMap { h in callable.first { $0.handle.lowercased() == h } } }
        guard !shared, c.answers == nil, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return [] }
        // One that isn't among the agents here counts: this person may not see it, and the server does.
        let pinned = c.members.filter { id in agents.first { $0.id == id }?.archived != true }
        return pinned.count == 1 ? callable.filter { $0.id == pinned[0] } : []
    }
}
