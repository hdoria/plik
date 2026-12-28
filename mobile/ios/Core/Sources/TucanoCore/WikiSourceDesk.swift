import CryptoKit
import Foundation

/// What this person gives the wiki to read: a note, a link or a file. Each goes with an id of its own, and the same one
/// sent again before it was confirmed goes with the same id: the server saves it once. With other content it is another
/// one, and so is the same content once the first is known to be saved. (WikiSourceDesk.ts)
@MainActor
public final class WikiSourceDesk {
    /// The id of each one sent and not confirmed, by the digest of what it is: a file has megabytes.
    private var unconfirmed: [SHA256.Digest: String] = [:]
    private unowned let server: any WikiServer

    public init(_ server: any WikiServer) { self.server = server }

    /// `call`: `wikiAddNote`, `wikiAddLink` or `wikiAddFile`. Throws what the server refused, or that no answer came.
    public func add(_ call: ServerCall) async throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        let sent = try SHA256.hash(data: encoder.encode([.string(call.method), .object(call.params)] as [JSON]))
        let clientId = unconfirmed[sent] ?? UUID().uuidString
        unconfirmed[sent] = clientId
        let call = call.known(by: clientId)
        do {
            _ = try await server.request(call)
        } catch {
            // Saved then, and removed since: the server has said so, and the next one is another. After any other no, one
            // sent before, whose answer was lost, may still be there.
            if refusedAs(error, "not-found") { confirmed(sent, clientId) }
            throw error
        }
        confirmed(sent, clientId)
    }

    /// Signed out: nothing of what was sent stays.
    public func left() { unconfirmed = [:] }

    /// An answer that comes after the person left takes nothing of whoever came in since.
    private func confirmed(_ sent: SHA256.Digest, _ clientId: String) {
        if unconfirmed[sent] == clientId { unconfirmed[sent] = nil }
    }
}
