import Foundation

/// The id a message goes with when it isn't in the queue: the same words, sent again to the same conversation, keep it
/// until the server says that it has them. Asked again with it, the server writes the message once.
@MainActor
public final class SameSend {
    private struct Words: Hashable { let conversationId: String; let text: String }
    private var ids: [Words: String] = [:]
    public init() {}

    public func id(_ conversationId: String, _ text: String) -> String {
        let words = Words(conversationId: conversationId, text: text)
        let id = ids[words] ?? UUID().uuidString
        ids[words] = id
        return id
    }

    public func pending(_ conversationId: String, _ text: String) -> Bool {
        ids[Words(conversationId: conversationId, text: text)] != nil
    }

    /// The server has it: the same words are another message from here on.
    public func went(_ conversationId: String, _ text: String) { ids[Words(conversationId: conversationId, text: text)] = nil }

    /// What is sent next is written from the start, or by someone else.
    public func clear() { ids = [:] }
}
