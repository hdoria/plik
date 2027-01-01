/// Keeps one consumer opening screens while a sheet is being dismissed. The
/// caller leaves later arrivals in its queue until that consumer asks again.
@MainActor
public final class NavigationDrain {
    private var running = false

    public init() {}

    /// If opening says its visit is over, leave the rest of that batch behind.
    /// A later visit may already have screens waiting.
    public func run<Screen>(take: () -> [Screen], open: (Screen) async -> Bool) async {
        guard !running else { return }
        running = true
        defer { running = false }
        while !Task.isCancelled {
            let batch = take()
            guard !batch.isEmpty else { return }
            for screen in batch {
                guard !Task.isCancelled else { return }
                guard await open(screen) else { break }
            }
        }
    }
}
