import Testing
@testable import TucanoCore

@Suite("What is asked to be written")
@MainActor
struct OneWriteTests {
    /// The waits under way, each ended by the test.
    @MainActor final class Clock {
        private var waits: [CheckedContinuation<Void, Never>] = []
        func wait() async { await withCheckedContinuation { waits.append($0) } }
        func ends() async {
            await settle()
            for wait in waits { wait.resume() }
            waits = []
            await settle()
        }
        private func settle() async { for _ in 0..<20 { await Task.yield() } }
    }
    @MainActor final class Counter { var writes = 0 }

    @Test("several times in a row is written once, and what is asked for later once more")
    func gathers() async {
        let clock = Clock(), counter = Counter()
        let copy = OneWrite(wait: { await clock.wait() }) { counter.writes += 1 }
        for _ in 0..<4 { copy.soon() }
        #expect(counter.writes == 0)
        await clock.ends()
        #expect(counter.writes == 1)
        copy.soon()
        await clock.ends()
        #expect(counter.writes == 2)
    }

    @Test("is written at once as the app goes, and not again; with nothing asked, nothing is")
    func goes() async {
        let clock = Clock(), counter = Counter()
        let copy = OneWrite(wait: { await clock.wait() }) { counter.writes += 1 }
        copy.now()
        #expect(counter.writes == 0)
        copy.soon()
        copy.now()
        #expect(counter.writes == 1)
        await clock.ends()
        #expect(counter.writes == 1)
    }

    @Test("asked for again after another write took its place, waits its own time")
    func waitsAgain() async {
        var waits = 0
        let counter = Counter(), first = Clock(), second = Clock()
        let copy = OneWrite(wait: {
            waits += 1
            await (waits == 1 ? first : second).wait()
        }) { counter.writes += 1 }
        copy.soon()
        for _ in 0..<20 { await Task.yield() }
        copy.drop()
        copy.soon()
        await first.ends()
        #expect(counter.writes == 0)
        await second.ends()
        #expect(counter.writes == 1)
    }

    @Test("is not written when another write took its place, and may be asked for again")
    func drops() async {
        let clock = Clock(), counter = Counter()
        let copy = OneWrite(wait: { await clock.wait() }) { counter.writes += 1 }
        copy.soon()
        copy.drop()
        await clock.ends()
        #expect(counter.writes == 0)
        copy.soon()
        await clock.ends()
        #expect(counter.writes == 1)
    }
}
