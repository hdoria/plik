/// What this person gives the wiki to read: a note, a link or a file, each saved once (Unconfirmed.swift).
/// (WikiSourceDesk.ts)
@MainActor
public final class WikiSourceDesk {
    private let unconfirmed = Unconfirmed()
    private unowned let server: any WikiServer

    public init(_ server: any WikiServer) { self.server = server }

    /// `call`: `wikiAddNote`, `wikiAddLink` or `wikiAddFile`. Throws what the server refused, or that no answer came.
    public func add(_ call: ServerCall) async throws { try await unconfirmed.send(call, to: server) }

    /// Signed out: nothing of what was sent stays.
    public func left() { unconfirmed.left() }
}
