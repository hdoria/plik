import Testing
@testable import TucanoCore

@Suite("A notice about a conversation this person loses")
@MainActor
struct NoticeTests {
    enum Goes: CaseIterable { case before, given, shown, never }

    /// The phone shows a notice only a while after it was given one.
    @Test("is on show at no moment after it went, whenever that was", arguments: Goes.allCases)
    func goes(_ when: Goes) async {
        var did: [String] = [], onShow = false, lost = when == .before
        await Notice.give(lost: { lost }) {
            did.append("given")
            if when == .given { lost = true }
        } take: {
            did.append("taken")
            onShow = false
        } shown: {
            if when == .shown { lost = true }
            onShow = true
        }
        #expect(onShow == (when == .never))
        #expect(did == [.before: [], .given: ["given", "taken", "taken"], .shown: ["given", "taken"], .never: ["given"]][when])
    }
}
