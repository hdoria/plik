import Testing
@testable import TucanoCore

/// What was asked before signing out says nothing to the next session. The Android's core has the same cases.
@MainActor struct InSessionTests {
    private struct Late: Error {}

    @Test("ends well for who is still here, and a refusal is theirs to hear")
    func here() async throws {
        let taken = try await inSession({ 1 }, {})
        #expect(taken)
        await #expect(throws: Late.self) { try await inSession({ 1 }, { throw Late() }) }
    }

    @Test("ended after signing out, taken or refused, it says nothing", arguments: [false, true])
    func signedOut(refused: Bool) async throws {
        var visit = 1
        let heard = try await inSession({ visit }, {
            visit += 1
            if refused { throw Late() }
        })
        #expect(!heard)
    }

    @Test("each goes once the one before ended, also when that one failed")
    func order() async throws {
        let calls = InOrder()
        var went: [String] = []
        let first = calls.run {
            await Task.yield()
            went.append("first")
            throw Late()
        }
        let second = calls.run {
            went.append("second")
            return true
        }
        let ended = try await second.value
        #expect(ended && went == ["first", "second"])
        await #expect(throws: Late.self) { try await first.value }
    }

    @Test("none goes after one that ended signed out")
    func last() async throws {
        let calls = InOrder()
        var went = 0
        _ = calls.run { false }
        let next = [1, 2].map { _ in
            calls.run {
                went += 1
                return true
            }
        }
        for call in next {
            let ended = try await call.value
            #expect(!ended)
        }
        #expect(went == 0)
    }
}
