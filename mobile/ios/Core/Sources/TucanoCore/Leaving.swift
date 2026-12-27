import Foundation

/// What goes from this phone with a conversation this person lost, of what they were writing there. The Store only takes
/// it out (Store.clearPhone); its messages go by History, and its files by Access.files.
public struct Leaving: Sendable {
    /// The keys of the words kept, and of the drafts a screen may have open.
    public let typed: [String]
    public let open: [String]
    /// The keys its drafts' files may have, for the ones from before each said whose it is (DraftFiles.leave).
    public let files: [String]
    /// What waited to be sent there. One on its way ends where it is (Store.flushQueue).
    public let sends: [PendingSend]

    /// `messages`: the ones that went with it.
    public init(_ conversation: String, messages: Set<String>, typed: some Sequence<String>, open: some Sequence<String>, waiting: [PendingSend]) {
        self.typed = Access.drafts(typed, of: conversation)
        self.open = Access.drafts(open, of: conversation)
        files = Array(Set(self.typed + self.open + [conversation + "|"] + messages.map { conversation + "|" + $0 }))
        sends = waiting.filter { $0.conversation == conversation && $0.state != .sending }
    }

    /// The whole state came: the conversations something here is still of, and this person doesn't have. They were lost
    /// while it was on its way, while there was no line, or with the app closed, when all that says so is what was left.
    public static func lost(having here: Set<String>, before: [Conversation], drafts: some Sequence<String>, waiting: [PendingSend]) -> Set<String> {
        Set(before.map(\.id)).union(drafts.map(Access.conversation(ofDraft:))).union(waiting.map(\.conversation)).subtracting(here)
    }

    /// The messages here of a conversation.
    public static func messages(of conversation: String, in all: some Sequence<Message>) -> Set<String> {
        Set(all.filter { $0.conversationId == conversation }.map(\.id))
    }
}
