import Foundation

// The files of the conversations here, for what lists them and for the search. PostgreSQL sends each on its message, and
// an older server all of them in a list: the page reads both (src/renderer/src/store.ts withAttached). Android has the
// same (ConversationFiles.ts).
public enum ConversationFiles {
    /// Each file once: the ones of the list as they come, then the ones only a message brings. One in both is as its
    /// message says.
    public static func every(_ listed: [Artifact], _ attached: [Artifact]) -> [Artifact] {
        if attached.isEmpty { return listed }
        var all: [Artifact] = []
        var place: [String: Int] = [:]
        for file in listed + attached {
            if let i = place[file.id] { all[i] = file } else {
                place[file.id] = all.count
                all.append(file)
            }
        }
        return all
    }

    /// The ones of a conversation, the last first. An older server may say only the message of one.
    public static func of(_ conversationId: String, _ files: [Artifact], message: (String) -> Message?) -> [Artifact] {
        files.filter { ($0.conversationId ?? $0.messageId.flatMap(message)?.conversationId) == conversationId }
            .enumerated().sorted { ($1.element.createdAt ?? 0, $0.offset) < ($0.element.createdAt ?? 0, $1.offset) }.map(\.element)
    }

    /// A message where only a line of it fits: its words, or what its first file goes by. Empty: it has neither.
    public static func inALine(_ message: Message, _ files: [Artifact]) -> String {
        let words = message.text.replacingOccurrences(of: #"[*_`#>]"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespacesAndNewlines)
        return words.isEmpty ? files.first?.called ?? "" : words
    }
}

/// Every file there is now, put together again only when the list or the files of the messages are others.
public struct FileShelf: Sendable {
    private var listed: [Artifact] = []
    private var attached: [String: MessageIndex.Brought] = [:]
    public private(set) var files: [Artifact] = []
    public init() {}

    /// True when they are not the ones that were here. Nothing is compared while neither was touched: a collection that
    /// is the same one is known to be equal.
    public mutating func put(_ listed: [Artifact], _ messages: MessageIndex) -> Bool {
        if listed == self.listed, messages.attached == attached { return false }
        self.listed = listed
        attached = messages.attached
        files = ConversationFiles.every(listed, messages.files)
        return true
    }
}
