/// Asks the server something for who is signed in now. `visit` goes up when this phone is signed out. False when that
/// happened meanwhile: there is nothing to say then, not even what the server refused.
@MainActor
public func inSession<T>(_ visit: () -> Int, _ ask: () async throws -> T) async throws -> Bool {
    let mine = visit()
    do { _ = try await ask() } catch {
        guard mine == visit() else { return false }
        throw error
    }
    return mine == visit()
}

/// Requests of one session, each after the one before, for the server to get them in the order they were made. One that
/// failed doesn't hold the next. One that ended after this phone was signed out is the last: those behind it don't go.
@MainActor
public final class InOrder {
    private var last: Task<Bool, any Error>?
    public init() {}

    /// Its place is taken now, before the answer.
    public func run(_ ask: @escaping @MainActor () async throws -> Bool) -> Task<Bool, any Error> {
        let before = last
        let call = Task { () async throws -> Bool in
            if let before, case .success(false) = await before.result { return false }
            return try await ask()
        }
        last = call
        return call
    }
}
