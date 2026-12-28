/// What this person gives the wiki to read: a note, a link, a file or a message, each saved once
/// (Unconfirmed.swift). (WikiSourceDesk.ts)
@MainActor
public final class WikiSourceDesk {
    private let unconfirmed = Unconfirmed<Void>()
    private unowned let server: any WikiServer

    public init(_ server: any WikiServer) { self.server = server }

    /// `call`: `wikiAddNote`, `wikiAddLink` or `wikiAddFile`. Throws what the server refused, or that no answer came.
    public func add(_ call: ServerCall) async throws { try await unconfirmed.send(call, to: server) }

    /// `text`: as the person sees it. One edited since is another: what they see now is what they ask to keep.
    public func keep(_ messageId: String, text: String) async throws {
        let call = ServerCall.wikiKeepMessage(messageId)
        try await unconfirmed.send(call, of: [.string(call.method), .string(messageId), .string(text)], to: server)
    }

    /// Signed out: nothing of what was sent stays.
    public func left() { unconfirmed.left() }
}
