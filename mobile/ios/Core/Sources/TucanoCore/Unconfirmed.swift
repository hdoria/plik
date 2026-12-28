import CryptoKit
import Foundation

/// What this person asked the server to make, and it didn't confirm. Each goes with an id of its own, and the same one
/// sent again before it was confirmed goes with the same id: the server makes it once. With other content it is another
/// one, and so is the same content once the first is known to be made. (Unconfirmed.ts)
@MainActor
final class Unconfirmed {
    /// The id of each one sent and not confirmed, by the digest of what it is: a file has megabytes.
    private var ids: [SHA256.Digest: String] = [:]

    /// `content`: what tells it from another, when that isn't what goes up. Throws what the server refused, or that no
    /// answer came.
    func send(_ call: ServerCall, of content: [JSON]? = nil, to server: any WikiServer) async throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        let sent = try SHA256.hash(data: encoder.encode(content ?? [.string(call.method), .object(call.params)]))
        let clientId = ids[sent] ?? UUID().uuidString
        ids[sent] = clientId
        let call = call.known(by: clientId)
        do {
            _ = try await server.request(call)
        } catch {
            // Made then, and removed since: the server has said so, and the next one is another. After any other no, one
            // sent before, whose answer was lost, may still be there.
            if refusedAs(error, "not-found") { confirmed(sent, clientId) }
            throw error
        }
        confirmed(sent, clientId)
    }

    /// Signed out: nothing of what was sent stays.
    func left() { ids = [:] }

    /// An answer that comes after the person left takes nothing of whoever came in since.
    private func confirmed(_ sent: SHA256.Digest, _ clientId: String) {
        if ids[sent] == clientId { ids[sent] = nil }
    }
}
