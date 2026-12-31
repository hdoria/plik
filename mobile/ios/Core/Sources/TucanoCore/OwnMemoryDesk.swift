import Foundation

/// What this person writes for the agents to remember about them, each saved once (Unconfirmed.swift). (OwnMemoryDesk.ts)
@MainActor
public final class OwnMemoryDesk {
    private let unconfirmed = Unconfirmed<Void>()
    private unowned let server: any WikiServer

    public init(_ server: any WikiServer) { self.server = server }

    /// Throws what the server refused, or that no answer came. The server drops the spaces around it: they make no other.
    public func add(_ text: String) async throws {
        try await unconfirmed.send(.addMemory(text), of: [.string(text.trimmingCharacters(in: .whitespacesAndNewlines))], to: server)
    }

    /// Signed out: nothing of what was sent stays.
    public func left() { unconfirmed.left() }
}
