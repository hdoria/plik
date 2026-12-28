import CryptoKit
import Foundation

/// What this person asked the server to make, and it didn't confirm. Each goes with an id of its own, and the same one
/// sent again before it was confirmed goes with the same id: the server makes it once. With other content it is another
/// one, and so is the same content once the first is known to be made. Asked for while the same one is on its way, it
/// doesn't go: both hear the one answer. (Unconfirmed.ts)
@MainActor
final class Unconfirmed<Answer: Sendable> {
    /// The id of each one sent and not confirmed, by the digest of what it is: a file has megabytes.
    private var ids: [SHA256.Digest: String] = [:]
    private var underWay: [SHA256.Digest: Task<Answer, any Error>] = [:]

    /// `content`: what tells it from another. `ask`: sends it with its id. Gives what `ask` does. Throws what the server
    /// refused, or that no answer came.
    func send(_ content: [JSON], _ ask: @escaping @MainActor (_ clientId: String) async throws -> Answer) async throws -> Answer {
        let sent = try digest(content)
        // Nothing waits between being asked for and this: the digest is worked out here, with no other answer coming in.
        if let same = underWay[sent] { return try await same.value }
        let clientId = ids[sent] ?? UUID().uuidString
        ids[sent] = clientId
        let going = Task { try await follow(sent, clientId, ask) }
        underWay[sent] = going
        defer { if underWay[sent] == going { underWay[sent] = nil } }
        return try await going.value
    }

    /// Known by another way to be made: the next one with this content is another.
    func confirmed(_ content: [JSON]) {
        if let sent = try? digest(content) { ids[sent] = nil }
    }

    /// Signed out: nothing of what was sent stays.
    func left() {
        ids = [:]
        underWay = [:]
    }

    private func digest(_ content: [JSON]) throws -> SHA256.Digest {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return try SHA256.hash(data: encoder.encode(content))
    }

    private func follow(_ sent: SHA256.Digest, _ clientId: String, _ ask: @MainActor (String) async throws -> Answer) async throws -> Answer {
        do {
            let answer = try await ask(clientId)
            confirmed(sent, clientId)
            return answer
        } catch {
            // Made then, and removed since: the server has said so, and the next one is another. After any other no, one
            // sent before, whose answer was lost, may still be there.
            if refusedAs(error, "not-found") { confirmed(sent, clientId) }
            throw error
        }
    }

    /// An answer that comes after the person left takes nothing of whoever came in since.
    private func confirmed(_ sent: SHA256.Digest, _ clientId: String) {
        if ids[sent] == clientId { ids[sent] = nil }
    }
}

extension Unconfirmed<Void> {
    /// `content`: what tells it from another, when that isn't what goes up.
    func send(_ call: ServerCall, of content: [JSON]? = nil, to server: any WikiServer) async throws {
        try await send(content ?? [.string(call.method), .object(call.params)]) {
            let call = call.known(by: $0)
            _ = try await server.request(call)
        }
    }
}
