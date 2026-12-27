/// Several asks in a row become one write, a moment after the first: none waits for the others to end.
@MainActor
public final class OneWrite {
    private let wait: @MainActor () async throws -> Void
    private let write: @MainActor () -> Void
    private var task: Task<Void, Never>?

    public init(wait: @escaping @MainActor () async throws -> Void = { try await Task.sleep(for: .milliseconds(500)) }, write: @escaping @MainActor () -> Void) {
        self.wait = wait
        self.write = write
    }

    public func soon() {
        guard task == nil else { return }
        task = Task {
            try? await wait()
            if !Task.isCancelled { now() }
        }
    }

    /// The app is going: what was asked for is written before it does.
    public func now() {
        guard task != nil else { return }
        drop()
        write()
    }

    /// Another write took its place, or there is nothing to keep any more.
    public func drop() {
        task?.cancel()
        task = nil
    }
}
