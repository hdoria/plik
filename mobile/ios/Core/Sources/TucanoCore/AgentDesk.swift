import Foundation

/// The agents this person asks for, each made once (Unconfirmed.swift), also when they can't see the one that was made.
/// (AgentDesk.ts)
@MainActor
public final class AgentDesk {
    private let unconfirmed = Unconfirmed<String>()
    private let ask: @MainActor (_ params: [String: JSON]) async throws -> String

    /// `ask`: sends `createAgent`, and gives the id of the agent it made.
    public init(ask: @escaping @MainActor (_ params: [String: JSON]) async throws -> String) { self.ask = ask }

    /// The id of the agent `asked` for (`creation`): the one an earlier try made, when its answer was lost. Throws what the
    /// server refused, or that no answer came. `first`: the first of all, which the server itself makes once.
    public func make(_ asked: [String: JSON], first: Bool) async throws -> String {
        if first { return try await ask(asked.merging(["first": .bool(true)]) { $1 }) }
        return try await unconfirmed.send([.object(asked)]) { [ask] in
            try await ask(asked.merging(["clientId": .string($0)]) { $1 })
        }
    }

    /// The agent `asked` for was found among the others: the next one asked for the same way is another.
    public func found(_ asked: [String: JSON]) { unconfirmed.confirmed([.object(asked)]) }

    /// Signed out: nothing of what was sent stays.
    public func left() { unconfirmed.left() }
}
