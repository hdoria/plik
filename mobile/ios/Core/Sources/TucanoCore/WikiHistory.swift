public enum WikiHistory: Equatable, Sendable {
    case loading
    case failed
    case loaded([WikiVersion])

    @MainActor public static func load(_ read: () async throws -> [WikiVersion]) async -> WikiHistory {
        do {
            return .loaded(try await read().sorted { $0.at > $1.at })
        } catch {
            return .failed
        }
    }
}
