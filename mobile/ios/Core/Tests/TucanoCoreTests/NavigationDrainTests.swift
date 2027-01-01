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

    @Test("a new visit opens its screen when the old visit loses its sheet")
    func dismissalDoesNotStrandNewVisit() async throws {
        let drain = NavigationDrain()
        var visit = 0
        var queue = ["old", "also old"]
        var began: [String] = []
        var opened: [String] = []
        var started: CheckedContinuation<Void, Never>?
        var dismiss: CheckedContinuation<Void, Never>?
        func take() -> [(screen: String, visit: Int)] {
            let batch = queue.map { ($0, visit) }
            queue.removeAll()
            return batch
        }
        func open(_ item: (screen: String, visit: Int)) async -> Bool {
            began.append(item.screen)
            if item.screen == "old" {
                await withCheckedContinuation { pause in
                    dismiss = pause
                    started?.resume()
                }
            }
            guard item.visit == visit else { return false }
            opened.append(item.screen)
            return true
        }

        let first = Task { await drain.run(take: take, open: open) }
        await withCheckedContinuation { started = $0 }
        visit += 1
        queue.append("new")
        await drain.run(take: take, open: open)

        try #require(dismiss).resume()
        await first.value
        #expect(began == ["old", "new"])
        #expect(opened == ["new"])
        #expect(queue.isEmpty)
    }
}
