import Foundation
import Testing
@testable import TucanoCore

/// A thread whose first message isn't on this phone. The Android app's tests (ThreadRoots.test.ts) go through the same cases.
@MainActor @Suite("The first message of a thread")
struct ThreadRootsTests {
    private struct Lost: Error {}
    private let roots = ThreadRoots()

    private func message(_ id: String, _ conversation: String = "c", at: Double = 1, thread: String? = nil) throws -> Message {
        let more = thread.map { #","threadId":"\#($0)""# } ?? ""
        return try JSONDecoder().decode(Message.self, from: Data(#"{"id":"\#(id)","conversationId":"\#(conversation)","text":"\#(id)","at":\#(at)\#(more)}"#.utf8))
    }
    private func standing(_ root: Message? = nil, online: Bool = true) -> ThreadStanding { roots.standing("r", in: "c", root: root, online: online) }

    @Test("is not known until the server says, and with no line stays in doubt")
    func notYet() { #expect(standing() == .looking && standing(online: false) == .unsure) }

    @Test("is here with the message, whatever was said before, and never for one of another conversation")
    func here() throws {
        roots.removed(["r"])
        #expect(try standing(message("r")) == .here && standing(message("r"), online: false) == .here)
        #expect(try standing(message("r", "other")) == .gone)
    }

    @Test("is gone when the server says so, until the next whole state")
    func gone() {
        roots.removed(["r", "x"])
        #expect(standing() == .gone && standing(online: false) == .gone)
        roots.opened()
        #expect(standing() == .looking)
    }

    @Test("ends as the server answered", arguments: [(ThreadLook.gone, ThreadStanding.gone), (.here, .looking), (.unsure, .unsure)])
    func answered(_ found: ThreadLook, _ left: ThreadStanding) async {
        await roots.look("r") { found }
        #expect(standing() == left)
    }

    @Test("a failure says nothing of it, and undoes nothing that the server said")
    func failed() async {
        await roots.look("r") { throw Lost() }
        #expect(standing() == .unsure)
        roots.opened()
        #expect(standing() == .looking)
        roots.removed(["r"])
        await roots.look("r") { throw Lost() }
        #expect(standing() == .gone)
    }

    @Test("one look serves everybody who waits, and another starts once it ended")
    func one() async {
        var asked = 0
        let (answers, bring) = AsyncStream.makeStream(of: ThreadLook.self)
        let ask: @MainActor () async throws -> ThreadLook = {
            asked += 1
            for await answer in answers { return answer }
            return .unsure
        }
        async let first: Void = roots.look("r", ask)
        async let second: Void = roots.look("r", ask)
        for _ in 0..<20 { await Task.yield() }
        #expect(asked == 1 && standing() == .looking)
        bring.yield(.unsure)
        _ = await (first, second)
        #expect(standing() == .unsure)
        await roots.look("r") { asked += 1; return .gone }
        #expect(asked == 2 && standing() == .gone)
    }

    @Test("asks again when the answer came too late, and not for ever")
    func late() async {
        var asked = 0
        await roots.look("r") { asked += 1; return asked == 1 ? .stale : .gone }
        #expect(asked == 2 && standing() == .gone)
        roots.opened()
        await roots.look("r") { asked += 1; return .stale }
        #expect(asked == 5 && standing() == .unsure)
    }

    @Test("without it a thread shows nothing, and never the conversation")
    func rows() throws {
        var index = MessageIndex()
        for m in try [message("a"), message("r", at: 2), message("r1", at: 3, thread: "r"), message("o", "other")] { index.put(m) }
        #expect(index.rows("c", thread: nil, flat: false).map(\.id) == ["a", "r"])
        #expect(index.rows("c", thread: "r", flat: false).map(\.id) == ["r", "r1"])
        #expect(index.rows("c", thread: "o", flat: false).isEmpty)
        index.remove(["r"])
        #expect(index.rows("c", thread: "r", flat: false).isEmpty)
        #expect(index.rows("c", thread: nil, flat: false).map(\.id) == ["a"])
    }

    private func opened() throws -> History {
        var h = History()
        let asked = h.asking()
        h.open(try whole(), asked: asked, keep: false)
        return h
    }
    private func whole() throws -> Snapshot {
        try JSONDecoder().decode(Snapshot.self, from: Data(#"{"conversations":[{"id":"c","kind":"channel"}],"since":{"c":10},"messages":[{"id":"last","conversationId":"c","at":11}]}"#.utf8))
    }
    private func join(_ h: inout History, asked: Int? = nil, _ thread: [Message]) -> Bool {
        let when = asked ?? h.asking()
        return h.joinThread("c", "r", asked: when, thread)
    }

    @Test("a thread read on its own comes with its replies, and is as the server has it")
    func reads() throws {
        var h = try opened()
        let came = join(&h, try [message("r"), message("r1", at: 2, thread: "r")])
        #expect(came && h.sure("r") && h.messages["r1"] != nil)
        let other = join(&h, try [message("r", "other")])
        #expect(other && h.messages["r"]?.conversationId == "c")
    }

    @Test("it brings back nothing deleted since, and takes what the server no longer has")
    func deleted() throws {
        var h = try opened()
        let before = h.asking()
        h.removed(["r"])
        let late = join(&h, asked: before, try [message("r")])
        #expect(!late && h.messages["r"] == nil)
        h.heard(try message("r"))
        let gone = join(&h, [])
        #expect(!gone && h.messages["r"] == nil)
        let asked = h.asking()
        h.heard(try message("r"))
        let back = join(&h, asked: asked, [])
        #expect(back && h.messages["r"] != nil)
    }

    @Test("from before a whole state, it is in doubt until it is read again")
    func doubt() throws {
        var h = try opened()
        _ = join(&h, try [message("r")])
        let asked = h.asking()
        h.open(try whole(), asked: asked, keep: true)
        #expect(h.messages["r"] != nil && !h.sure("r") && h.sure("last") && !h.sure("nowhere"))
        #expect(!h.counts("c", asked: asked))
        _ = join(&h, try [message("r")])
        #expect(h.sure("r"))
    }
}
