import Testing
@testable import TucanoCore

@MainActor
struct NavigationDrainTests {
    @Test("a screen queued during sheet dismissal opens after the one already waiting")
    func dismissalDoesNotReorder() async throws {
        let drain = NavigationDrain()
        var queue = ["first"]
        var opened: [String] = []
        var started: CheckedContinuation<Void, Never>?
        var dismiss: CheckedContinuation<Void, Never>?
        func take() -> [String] {
            let batch = queue
            queue.removeAll()
            return batch
        }
        func open(_ screen: String) async -> Bool {
            if screen == "first" {
                await withCheckedContinuation { pause in
                    dismiss = pause
                    started?.resume()
                }
            }
            opened.append(screen)
            return true
        }
        let first = Task { await drain.run(take: take, open: open) }
        await withCheckedContinuation { started = $0 }
        queue.append("second")
        await drain.run(take: take, open: open)
        #expect(opened.isEmpty)
        try #require(dismiss).resume()
        await first.value
        #expect(opened == ["first", "second"])
    }
}
