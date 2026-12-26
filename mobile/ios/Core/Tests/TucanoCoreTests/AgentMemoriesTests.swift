import Foundation
import Testing
@testable import TucanoCore

/// The server, answering each call only when the test says so.
@MainActor
private final class FakeServer: MemoryServer {
    struct Refused: Error, Equatable { let why: String }
    /// What the Store throws: the server's no with its code, or no answer at all.
    struct No: CodedFailure, Equatable { let offline: Bool; let code: String? }
    let you: String? = "me"
    private(set) var calls: [(method: String, params: [String: JSON])] = []
    private var waiting: [Int: CheckedContinuation<JSON, Error>] = [:]
    /// What this person sees no more: an agent, or a conversation.
    var hidden: Set<String> = []
    func agent(_ id: String?) -> Agent? { id.flatMap { hidden.contains($0) ? nil : made(#"{"id":"\#($0)"}"#) } }
    func conversation(_ id: String) -> Conversation? { hidden.contains(id) ? nil : made(#"{"id":"\#(id)"}"#) }
    private func made<T: Decodable>(_ json: String) -> T? { try? JSONDecoder().decode(T.self, from: Data(json.utf8)) }

    func request(_ method: String, _ params: [String: JSON]) async throws -> JSON? {
        calls.append((method, params))
        let n = calls.count - 1
        return try await withCheckedThrowingContinuation { waiting[n] = $0 }
    }
    var names: [String] { calls.map(\.method) }

    private func call(_ n: Int) async -> CheckedContinuation<JSON, Error>? {
        for _ in 0..<1000 where waiting[n] == nil { await Task.yield() }
        return waiting.removeValue(forKey: n)
    }
    func answer(_ n: Int, _ json: String = "null") async throws {
        let value = try JSONDecoder().decode(JSON.self, from: Data(json.utf8))
        try #require(await call(n)).resume(returning: value)
    }
    func refuse(_ n: Int, _ why: String) async throws {
        try #require(await call(n)).resume(throwing: Refused(why: why))
    }
    func no(_ n: Int, _ code: String) async throws {
        try #require(await call(n)).resume(throwing: No(offline: false, code: code))
    }
    func lose(_ n: Int) async throws {
        try #require(await call(n)).resume(throwing: No(offline: true, code: nil))
    }
    /// The nth call went out.
    func sent(_ n: Int) async { for _ in 0..<1000 where waiting[n] == nil { await Task.yield() } }
}

/// What agents keep (src/shared/agent-memories.ts), as a screen reads and changes it.
@MainActor
@Suite("What agents keep of the conversations")
struct AgentMemoriesTests {
    private func memory(_ id: String, _ more: String = #""used":true,"canEdit":true"#, in conversation: String = "c") -> String {
        #"{"id":"\#(id)","agentId":"a","conversationId":"\#(conversation)","text":"words of \#(id)","keptBy":"ana","keptAt":1,\#(more)}"#
    }
    private func list(_ memories: String...) -> String { #"{"memories":[\#(memories.joined(separator: ","))],"more":false}"# }
    private func ids(_ shelf: MemoryShelf) -> [String]? { shelf.list?.memories.map(\.id) }

    /// A shelf already read, with these on it: the next call to the server is the second, number 1.
    private func shelf(_ memories: String...) async throws -> (FakeServer, MemoryShelf) {
        let server = FakeServer()
        let shelf = MemoryShelf(server)
        let read = Task { await shelf.load() }
        try await server.answer(0, #"{"memories":[\#(memories.joined(separator: ","))],"more":false}"#)
        await read.value
        return (server, shelf)
    }
    private func one(_ shelf: MemoryShelf, _ id: String) throws -> AgentMemory { try #require(shelf.list?.memories.first { $0.id == id }) }

    @Test("all of them, or one agent's, as the server lists them")
    func lists() async throws {
        let server = FakeServer()
        let all = MemoryShelf(server)
        let reading = Task { await all.load() }
        await server.sent(0)
        #expect(all.list == nil)
        let vera = MemoryShelf(server, agentId: "vera")
        let other = Task { await vera.load() }
        await server.sent(1)
        #expect(server.names == ["agentMemories", "agentMemories"])
        #expect(server.calls.map(\.params) == [["agentId": .null], ["agentId": .string("vera")]])
        try await server.answer(0, #"{"more":true,"memories":[\#(memory("m2", #""editedBy":"bia","editedAt":9,"used":false,"canEdit":false"#)),\#(memory("m1"))]}"#)
        await reading.value
        let list = try #require(all.list)
        #expect(list.more)
        #expect(list.memories.map(\.id) == ["m2", "m1"])
        #expect(list.memories.map(\.edited) == [true, false])
        #expect(list.memories.map(\.by) == ["bia", "ana"])
        #expect(list.memories.map(\.at) == [9, 1])
        #expect(list.memories.map(\.used) == [false, true])
        #expect(list.memories.map(\.canEdit) == [false, true])
        try await server.answer(1, self.list())
        await other.value
    }

    @Test("nobody is offered a change the server did not say they may make")
    func mayChange() async throws {
        let (_, shelf) = try await shelf(#"{"id":"m","text":"x"}"#)
        #expect(try !one(shelf, "m").canEdit)
    }

    @Test("asked for again while a read is on its way, one more follows, and its answer stands for all")
    func order() async throws {
        let (server, shelf) = try await shelf()
        let first = Task { await shelf.load() }
        await server.sent(1)
        let others = [Task { await shelf.load() }, Task { await shelf.load() }]
        for _ in 0..<20 { await Task.yield() }
        #expect(server.calls.count == 2)
        // Its failure says nothing while another one follows it.
        try await server.refuse(1, "offline")
        await server.sent(2)
        #expect(!shelf.failed)
        try await server.answer(2, list(memory("new")))
        await first.value
        for other in others { await other.value }
        #expect(ids(shelf) == ["new"])
        #expect(!shelf.failed)
        #expect(server.calls.count == 3)
    }

    @Test("a screen that goes away doesn't stop a read, nor calls it a failure")
    func leaving() async throws {
        let (server, shelf) = try await shelf(memory("m"))
        let left = Task { await shelf.load() }
        await server.sent(1)
        left.cancel()
        try await server.answer(1, list())
        await left.value
        #expect(!shelf.failed)
        #expect(ids(shelf) == [])
    }

    @Test("a read that fails says so and keeps what was there; the next one clears it")
    func failing() async throws {
        let (server, shelf) = try await shelf(memory("m"))
        let failing = Task { await shelf.load() }
        try await server.refuse(1, "offline")
        await failing.value
        #expect(shelf.failed)
        #expect(ids(shelf) == ["m"])
        let again = Task { await shelf.load() }
        try await server.answer(2, list())
        await again.value
        #expect(!shelf.failed)
        #expect(ids(shelf) == [])
    }

    @Test("a read from before a change never brings the deleted one back")
    func deleting() async throws {
        let (server, shelf) = try await shelf(memory("m1"), memory("m2"))
        let before = Task { await shelf.load() }
        await server.sent(1)
        let m1 = try one(shelf, "m1")
        let removing = Task { try await shelf.remove(m1) }
        try await server.answer(2)
        #expect(server.names.last == "removeAgentMemory")
        #expect(server.calls[2].params == ["id": .string("m1"), "was": .string("words of m1")])
        for _ in 0..<1000 where ids(shelf) != ["m2"] { await Task.yield() }
        try await server.answer(1, list(memory("m1"), memory("m2")))
        await server.sent(3)
        #expect(server.names.last == "agentMemories")
        #expect(ids(shelf) == ["m2"])
        try await server.answer(3, list(memory("m2"), memory("m3")))
        #expect(try await removing.value)
        await before.value
        #expect(ids(shelf) == ["m2", "m3"])
    }

    @Test("new words go to the server, and show even when the list cannot be read again")
    func editing() async throws {
        let (server, shelf) = try await shelf(memory("m1", #""used":false,"canEdit":true"#))
        let m1 = try one(shelf, "m1")
        let editing = Task { try await shelf.edit(m1, "other words") }
        try await server.answer(1)
        try await server.refuse(2, "offline")
        _ = try await editing.value
        #expect(server.calls[1].method == "editAgentMemory")
        #expect(server.calls[1].params == ["id": .string("m1"), "text": .string("other words"), "was": .string("words of m1")])
        // As the server has it now: changed by this person, and in use again.
        let changed = try one(shelf, "m1")
        #expect(changed.text == "other words")
        #expect(changed.edited && changed.used)
        #expect(changed.by == "me")
        #expect(changed.at > 1)
    }

    @Test("only the one changed gets the new words")
    func editingOne() async throws {
        let (server, shelf) = try await shelf(memory("m1"), memory("m2"))
        let m2 = try one(shelf, "m2")
        let editing = Task { try await shelf.edit(m2, "other words") }
        try await server.answer(1)
        try await server.refuse(2, "offline")
        _ = try await editing.value
        #expect(shelf.list?.memories.map(\.text) == ["words of m1", "other words"])
        #expect(shelf.list?.memories.map(\.edited) == [false, true])
    }

    @Test("each is told from another by its words, on one line")
    func brief() async throws {
        let long = String(repeating: "x", count: 81)
        let (_, shelf) = try await shelf(#"{"id":"m1","text":"We open\n  at nine "}"#, #"{"id":"m2","text":"\#(long)"}"#)
        #expect(shelf.list?.memories.map(\.brief) == ["We open at nine", long.dropLast() + "…"])
    }

    @Test("what the server refuses is said, and the list goes back to what it has")
    func refused() async throws {
        let (server, shelf) = try await shelf(memory("m1"), memory("m2"))
        let m1 = try one(shelf, "m1")
        let removing = Task { try await shelf.remove(m1) }
        try await server.refuse(1, "not yours")
        try await server.answer(2, list(memory("m1", #""canEdit":false"#)))
        await #expect(throws: FakeServer.Refused(why: "not yours")) { try await removing.value }
        #expect(ids(shelf) == ["m1"])
        #expect(try !one(shelf, "m1").canEdit)
        #expect(!shelf.busy("m1"))
    }

    @Test("signed out, nothing read stays, and what was on its way brings nothing back")
    func forgetting() async throws {
        let (server, shelf) = try await shelf(memory("m1"), memory("m2"))
        let (m1, m2) = (try one(shelf, "m1"), try one(shelf, "m2"))
        shelf.editing = m1
        let removing = Task { try await shelf.remove(m2) }
        await server.sent(1)
        let reading = Task { await shelf.load() }
        await server.sent(2)
        shelf.forget()
        #expect(shelf.list == nil)
        #expect(shelf.editing == nil)
        try await server.answer(2, list(memory("m1"), memory("m2")))
        try await server.answer(1)
        await reading.value
        _ = try await removing.value
        #expect(shelf.list == nil)
        #expect(!shelf.failed)
        #expect(server.calls.count == 3)
    }

    @Test("out of a conversation, its memories go at once, with the one being changed, and the rest is read again")
    func leavingAConversation() async throws {
        let (server, shelf) = try await shelf(memory("m1", in: "closed"), memory("m2"))
        shelf.editing = try one(shelf, "m1")
        shelf.removing = try one(shelf, "m2")
        let before = Task { await shelf.load() }
        await server.sent(1)
        let leaving = Task { await shelf.left("closed") }
        for _ in 0..<1000 where ids(shelf) != ["m2"] { await Task.yield() }
        #expect(ids(shelf) == ["m2"])
        #expect(shelf.editing == nil)
        #expect(shelf.removing?.id == "m2")
        try await server.answer(1, list(memory("m1", in: "closed"), memory("m2")))
        await server.sent(2)
        #expect(ids(shelf) == ["m2"])
        try await server.answer(2, list(memory("m2"), memory("m3")))
        await before.value
        await leaving.value
        #expect(ids(shelf) == ["m2", "m3"])
    }

    @Test("two quick taps ask once, and one that fails lets go only of its own")
    func turns() async throws {
        let (server, shelf) = try await shelf(memory("m1"), memory("m2"))
        let (m1, m2) = (try one(shelf, "m1"), try one(shelf, "m2"))
        let first = Task { try await shelf.remove(m1) }
        await server.sent(1)
        let second = Task { try await shelf.remove(m2) }
        await server.sent(2)
        #expect(try await !shelf.remove(m1))
        #expect(try await !shelf.edit(m1, "x"))
        #expect(server.calls.count == 3)
        try await server.refuse(1, "no")
        try await server.answer(3, list(memory("m1"), memory("m2")))
        await #expect(throws: FakeServer.Refused.self) { try await first.value }
        #expect(!shelf.busy("m1"))
        #expect(shelf.busy("m2"))
        #expect(try await !shelf.remove(m2))
        try await server.answer(2)
        try await server.answer(4, list(memory("m1")))
        #expect(try await second.value)
        #expect(ids(shelf) == ["m1"])
    }

    // MARK: one that someone else changed meanwhile

    private static let changed = FakeServer.No(offline: false, code: "changed")
    private static let lost = FakeServer.No(offline: true, code: nil)
    private let theirs = #"{"id":"m1","agentId":"a","conversationId":"c","text":"theirs","keptBy":"ana","keptAt":1,"editedBy":"bia","editedAt":9,"canEdit":true}"#

    private var mine: String { theirs.replacingOccurrences(of: "theirs", with: "mine").replacingOccurrences(of: "bia", with: "me") }

    /// Asks to save "mine" over m1, open to be changed. The answer is call 1, and the list read after it is call 2.
    private func saveMine() async throws -> (FakeServer, MemoryShelf, Task<Bool, any Error>) {
        let (server, shelf) = try await shelf(memory("m1"), memory("m2"))
        let m1 = try one(shelf, "m1")
        shelf.editing = m1
        let saving = Task { try await shelf.edit(m1, "mine") }
        await server.sent(1)
        return (server, shelf, saving)
    }
    /// Deletes m1, as the question does: it closes, and then asks the server.
    private func deleteOne() async throws -> (FakeServer, MemoryShelf, Task<Bool, any Error>) {
        let (server, shelf) = try await shelf(memory("m1"), memory("m2"))
        let m1 = try one(shelf, "m1")
        let deleting = Task { try await shelf.remove(m1) }
        await server.sent(1)
        return (server, shelf, deleting)
    }

    @Test("is shown as it is now, with nothing saved, and the next save goes over those words")
    func overtaken() async throws {
        let (server, shelf, saving) = try await saveMine()
        try await server.no(1, "changed")
        try await server.answer(2, list(theirs, memory("m2")))
        #expect(try await !saving.value)
        #expect(shelf.changedSince && !shelf.busy("m1"))
        let now = try #require(shelf.editing)
        #expect(now.text == "theirs" && now.by == "bia")
        let again = Task { try await shelf.edit(now, "mine") }
        try await server.answer(3)
        #expect(server.calls[3].params == ["id": .string("m1"), "text": .string("mine"), "was": .string("theirs")])
        try await server.answer(4, list(memory("m1")))
        #expect(try await again.value)
    }

    @Test("takes no tap meant for the save before it: the form is held until its words had time to show")
    func secondTap() async throws {
        let (server, shelf, saving) = try await saveMine()
        try await server.no(1, "changed")
        try await server.answer(2, list(theirs))
        for _ in 0..<1000 where !shelf.changedSince { await Task.yield() }
        let shown = ContinuousClock.now
        let now = try #require(shelf.editing)
        #expect(now.text == "theirs" && shelf.changedSince && shelf.busy("m1"))
        #expect(try await !shelf.edit(now, "mine"))
        #expect(server.names == ["agentMemories", "editAgentMemory", "agentMemories"])
        #expect(try await !saving.value)
        #expect(shown.duration(to: .now) > MemoryShelf.beat / 2)
        #expect(shelf.changedSince && !shelf.busy("m1"))
    }

    @Test("any other no is said as it is, and never as a change of someone else, whatever the list says")
    func otherRefusal() async throws {
        let no = FakeServer.No(offline: false, code: "not-yours")
        let (server, shelf, saving) = try await saveMine()
        try await server.no(1, "not-yours")
        try await server.answer(2, list(theirs))
        await #expect(throws: no) { try await saving.value }
        #expect(!shelf.changedSince && shelf.editing?.text == "words of m1")
        let (other, asked, deleting) = try await deleteOne()
        try await other.no(1, "not-yours")
        try await other.answer(2, list(theirs))
        await #expect(throws: no) { try await deleting.value }
        #expect(!asked.changedSince && asked.removing == nil)
    }

    @Test("by this same person, whose answer was lost before, is told apart from someone else's")
    func overtakenByOneself() async throws {
        let (server, shelf, saving) = try await saveMine()
        try await server.no(1, "changed")
        try await server.answer(2, list(theirs.replacingOccurrences(of: "bia", with: "me")))
        #expect(try await !saving.value)
        #expect(shelf.changedSince && shelf.changedByYou)
        shelf.editing = nil
        #expect(!shelf.changedByYou)
        let (other, asked, deleting) = try await deleteOne()
        try await other.no(1, "changed")
        try await other.answer(2, list(theirs))
        #expect(try await !deleting.value)
        #expect(asked.changedSince && !asked.changedByYou)
    }

    @Test("is not gone over when its new words could not be read")
    func unread() async throws {
        let (server, shelf, saving) = try await saveMine()
        try await server.no(1, "changed")
        try await server.lose(2)
        await #expect(throws: Self.changed) { try await saving.value }
        #expect(!shelf.changedSince)
        #expect(shelf.editing?.text == "words of m1")
    }

    @Test("an empty text is sent as what was read, never left out")
    func emptyWords() async throws {
        let (server, shelf) = try await shelf(#"{"id":"m1","text":""}"#)
        let m1 = try one(shelf, "m1")
        let saving = Task { try await shelf.edit(m1, "mine") }
        await server.sent(1)
        #expect(server.calls[1].params == ["id": .string("m1"), "text": .string("mine"), "was": .string("")])
        try await server.answer(1)
        try await server.answer(2, list())
        _ = try await saving.value
    }

    @Test("a lost answer is neither a no nor a change of someone else, whatever the list says")
    func lostAnswer() async throws {
        let (server, shelf, saving) = try await saveMine()
        try await server.lose(1)
        try await server.answer(2, list(theirs))
        await #expect(throws: Self.lost) { try await saving.value }
        #expect(!shelf.changedSince)
        #expect(shelf.editing?.text == "words of m1")
        let (other, _, unheard) = try await saveMine()
        try await other.lose(1)
        try await other.lose(2)
        await #expect(throws: Self.lost) { try await unheard.value }
    }

    @Test("a lost answer whose words are there was kept")
    func landed() async throws {
        let (server, _, saving) = try await saveMine()
        try await server.lose(1)
        try await server.answer(2, list(mine))
        #expect(try await saving.value)
    }

    @Test("a lost answer whose words are there as the server tidies them was kept, and one of someone else with the same words was not")
    func landedTidied() async throws {
        func saved(_ text: String, _ by: String) async throws -> Bool {
            let (server, shelf) = try await shelf(memory("m1"))
            let m1 = try one(shelf, "m1")
            let saving = Task { try await shelf.edit(m1, " One\r\n\t\u{200B}two\n\n\n\nthree ") }
            try await server.lose(1)
            try await server.answer(2, list(#"{"id":"m1","text":"\#(text)","editedBy":"\#(by)","editedAt":9}"#))
            return try await saving.value
        }
        #expect(try await saved(#"One\n two\n\nthree"#, "me"))
        await #expect(throws: Self.lost) { try await saved(#"One\n two\n\nthree"#, "bia") }
        await #expect(throws: Self.lost) { try await saved(#"One\n two\nfour"#, "me") }
    }

    @Test("a lost answer is not taken for kept when only the space it puts right is still wrong, in words of this same person")
    func onlyASpace() async throws {
        let old = #"{"id":"m1","text":"On the7th","editedBy":"me","editedAt":5,"canEdit":true}"#
        let (server, shelf) = try await shelf(old)
        let m1 = try one(shelf, "m1")
        let saving = Task { try await shelf.edit(m1, "On the 7th") }
        try await server.lose(1)
        try await server.answer(2, list(old))
        await #expect(throws: Self.lost) { try await saving.value }
    }

    @Test("a server that failed midway may have done it: the list says so, as with a lost answer")
    func failedMidway() async throws {
        let (server, _, saving) = try await saveMine()
        try await server.no(1, "failed")
        try await server.answer(2, list(mine))
        #expect(try await saving.value)
        let (other, _, deleting) = try await deleteOne()
        try await other.no(1, "failed")
        try await other.answer(2, list(memory("m2")))
        #expect(try await deleting.value)
        let (last, shelf, unsaved) = try await saveMine()
        try await last.no(1, "failed")
        try await last.answer(2, list(theirs))
        await #expect(throws: FakeServer.No(offline: false, code: "failed")) { try await unsaved.value }
        #expect(!shelf.changedSince)
    }

    @Test("is asked about again before it is deleted, over the words there now")
    func askedAgain() async throws {
        let (server, shelf, deleting) = try await deleteOne()
        try await server.no(1, "changed")
        try await server.answer(2, list(theirs, memory("m2")))
        #expect(try await !deleting.value)
        #expect(shelf.changedSince)
        let now = try #require(shelf.removing)
        #expect(now.text == "theirs")
        shelf.removing = nil
        #expect(!shelf.changedSince)
        let again = Task { try await shelf.remove(now) }
        try await server.answer(3)
        #expect(server.calls[3].params == ["id": .string("m1"), "was": .string("theirs")])
        try await server.answer(4, list(memory("m2")))
        #expect(try await again.value)
    }

    @Test("does not take the place of what the person opened since")
    func somethingElseOpen() async throws {
        let (server, shelf, deleting) = try await deleteOne()
        shelf.editing = try one(shelf, "m2")
        try await server.no(1, "changed")
        try await server.answer(2, list(theirs, memory("m2")))
        await #expect(throws: Self.changed) { try await deleting.value }
        #expect(shelf.editing?.id == "m2")
        #expect(shelf.removing == nil && !shelf.changedSince)
    }

    @Test("already deleted by someone else, it is deleted")
    func alreadyGone() async throws {
        let (server, shelf, deleting) = try await deleteOne()
        try await server.no(1, "not-found")
        try await server.lose(2)
        #expect(try await deleting.value)
        #expect(ids(shelf) == ["m2"])
    }

    @Test("a deletion whose answer was lost is told by the whole list, and by nothing less")
    func lostDeletion() async throws {
        let (server, _, deleting) = try await deleteOne()
        try await server.lose(1)
        try await server.answer(2, list(memory("m2")))
        #expect(try await deleting.value)
        let (other, _, unsure) = try await deleteOne()
        try await other.lose(1)
        try await other.answer(2, #"{"memories":[\#(memory("m2"))],"more":true}"#)
        await #expect(throws: Self.lost) { try await unsure.value }
    }

    @Test("changed while this person was being taken out of the conversation, its words do not come")
    func overtakenOutside() async throws {
        let (server, shelf, deleting) = try await deleteOne()
        try await server.no(1, "changed")
        try await server.answer(2, list(theirs, memory("m2")))
        for _ in 0..<1000 where shelf.list?.memories.first?.text != "theirs" { await Task.yield() }
        let leaving = Task { await shelf.left("c") }
        await #expect(throws: Self.changed) { try await deleting.value }
        #expect(shelf.removing == nil && !shelf.changedSince)
        try await server.answer(3, list())
        await leaving.value
    }

    @Test("signed out before it is told, it says nothing to whoever comes after")
    func overtakenSignedOut() async throws {
        let (server, shelf, deleting) = try await deleteOne()
        try await server.no(1, "changed")
        try await server.answer(2, list(theirs))
        for _ in 0..<1000 where shelf.list?.memories.first?.text != "theirs" { await Task.yield() }
        shelf.forget()
        #expect(try await !deleting.value)
        #expect(shelf.removing == nil && !shelf.changedSince && shelf.list == nil)
    }

    @Test("the same words are told by what the server leaves alone", arguments: [
        ("On  the 7th", "On the 7th"), ("One\r\ntwo\n\n\n\nthree ", "One\ntwo\n\nthree"), ("On\u{00A0}the\t7th", "On the 7th"),
        ("👩\u{200D}👧 ❤\u{FE0F}\u{FE0F}\u{200D}\u{200D}🔥", "👩\u{200D}👧 ❤\u{FE0F}\u{200D}🔥"), ("On\u{200B} the\u{00AD} 7th", "On the 7th"), ("On\u{07}the 7th", "On the 7th"),
        ("a" + String(repeating: "\u{F8FF}", count: 90) + "b", "a b"),
    ])
    func same(typed: String, kept: String) {
        #expect(sameWords(typed, kept))
        #expect(!sameWords(typed + "8", kept))
    }

    // MARK: one that someone else deleted while its words were being changed

    /// The nth call is the read this asks for, and it ends as `json`, or never comes.
    private func reread(_ server: FakeServer, _ shelf: MemoryShelf, _ n: Int, _ json: String?) async throws {
        let reading = Task { await shelf.load() }
        if let json { try await server.answer(n, json) } else { try await server.lose(n) }
        await reading.value
    }

    @Test("stays open and says so once the list comes without it, and goes when the person gives up")
    func deletedMeanwhile() async throws {
        let (server, shelf) = try await shelf(memory("m1"), memory("m2"))
        shelf.editing = try one(shelf, "m1")
        #expect(!shelf.gone)
        try await reread(server, shelf, 1, nil)
        #expect(shelf.editing?.id == "m1" && !shelf.gone)
        try await reread(server, shelf, 2, list(theirs, memory("m2")))
        #expect(shelf.editing?.text == "words of m1" && !shelf.gone)
        // Past the end of a list cut short, it may still be there.
        try await reread(server, shelf, 3, #"{"memories":[\#(memory("m2"))],"more":true}"#)
        #expect(shelf.editing?.id == "m1" && !shelf.gone)
        try await reread(server, shelf, 4, list(memory("m2")))
        #expect(shelf.editing?.id == "m1" && shelf.gone)
        shelf.editing = nil
        #expect(shelf.editing == nil && !shelf.gone)
        #expect(ids(shelf) == ["m2"])
    }

    @Test("is said when it is saved, leaves the list at once, and nothing else does when the list cannot be read")
    func deletedBeforeSaving() async throws {
        let (server, shelf, saving) = try await saveMine()
        try await server.no(1, "not-found")
        await server.sent(2)
        #expect(ids(shelf) == ["m2"])
        try await server.lose(2)
        #expect(try await !saving.value)
        #expect(shelf.editing?.id == "m1" && shelf.gone && !shelf.changedSince && !shelf.busy("m1") && shelf.failed)
        shelf.editing = nil
        #expect(ids(shelf) == ["m2"])
    }

    @Test("is said when it is saved, even with a list cut short, and taken back when the list has it")
    func deletedByTheList() async throws {
        let (server, shelf, saving) = try await saveMine()
        try await server.no(1, "not-found")
        try await server.answer(2, #"{"memories":[],"more":true}"#)
        #expect(try await !saving.value)
        #expect(shelf.gone)
        let (other, back, unsaved) = try await saveMine()
        try await other.no(1, "not-found")
        try await other.answer(2, list(memory("m1")))
        await #expect(throws: FakeServer.No(offline: false, code: "not-found")) { try await unsaved.value }
        #expect(back.editing?.id == "m1" && !back.gone)
    }

    @Test("is said in place of a lost answer, or of the change someone made before it")
    func deletedAfterAll() async throws {
        for code in [nil, "changed"] {
            let (server, shelf, saving) = try await saveMine()
            if let code { try await server.no(1, code) } else { try await server.lose(1) }
            try await server.answer(2, list())
            #expect(try await !saving.value)
            #expect(shelf.gone && !shelf.changedSince)
        }
    }

    @Test("is not said to whoever sees its agent or its conversation no more: everything goes", arguments: ["a", "c"])
    func outOfSight(lost: String) async throws {
        let (server, shelf) = try await shelf(memory("m1"))
        shelf.editing = try one(shelf, "m1")
        shelf.removing = try one(shelf, "m1")
        server.hidden = [lost]
        try await reread(server, shelf, 1, #"{"memories":[],"more":true}"#)
        server.hidden = []
        #expect(shelf.editing == nil && shelf.removing == nil && !shelf.gone)
        // Heard only after the list came, or with a list that can't be read.
        let (later, open) = try await self.shelf(memory("m1"))
        open.editing = try one(open, "m1")
        try await reread(later, open, 1, list())
        #expect(open.gone)
        later.hidden = [lost]
        #expect(open.editing == nil && !open.gone)
        let (last, saved, saving) = try await saveMine()
        last.hidden = [lost]
        try await last.no(1, "not-found")
        try await last.lose(2)
        #expect(try await !saving.value)
        #expect(saved.editing == nil && ids(saved) == ["m2"])
    }

    @Test("leaves alone what else the person opened, and says nothing after signing out")
    func deletedBehind() async throws {
        let (server, shelf, saving) = try await saveMine()
        shelf.editing = try one(shelf, "m2")
        try await server.no(1, "not-found")
        try await server.answer(2, list(memory("m2")))
        await #expect(throws: FakeServer.No(offline: false, code: "not-found")) { try await saving.value }
        #expect(shelf.editing?.id == "m2" && !shelf.gone)
        let (other, out, unheard) = try await saveMine()
        out.forget()
        try await other.no(1, "not-found")
        #expect(try await !unheard.value)
        #expect(out.editing == nil && !out.gone && out.list == nil)
    }

    @Test("is said of no other one, whatever became of the list or of that other", arguments: [false, true])
    func deletedOther(both: Bool) async throws {
        let (server, shelf, saving) = try await saveMine()
        let m2 = try one(shelf, "m2")
        shelf.editing = m2
        try await server.no(1, "not-found")
        if both { try await server.answer(2, list()) } else { try await server.lose(2) }
        await #expect(throws: FakeServer.No(offline: false, code: "not-found")) { try await saving.value }
        #expect(shelf.editing?.id == "m2" && shelf.gone == both)
        // Another one opened from there is not gone.
        shelf.editing = m2
        #expect(!shelf.gone)
    }

    @Test("a conversation left behind takes the one that was deleted there with it, for good")
    func leftDeleted() async throws {
        let (server, shelf) = try await shelf(memory("m1"))
        shelf.editing = try one(shelf, "m1")
        try await reread(server, shelf, 1, list())
        server.hidden = ["c"]
        let leaving = Task { await shelf.left("c") }
        try await server.lose(2)
        await leaving.value
        server.hidden = []
        #expect(shelf.editing == nil && !shelf.gone)
    }
}
