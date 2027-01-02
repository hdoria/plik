import Foundation
import Testing
@testable import TucanoCore

private func read<T: Decodable>(_ json: String, as type: T.Type = T.self) throws -> T { try JSONDecoder().decode(T.self, from: Data(json.utf8)) }

private func work(_ id: String, state: String = "working") -> String {
    #"{"id":"\#(id)","kind":"request","title":"\#(id)","state":"\#(state)","agents":["cedar"],"at":1,"conversationId":"garden","messageId":"\#(id)"}"#
}
private func card(_ id: String) -> String { #"{"id":"\#(id)","kind":"card","team":{"id":"t","name":"Team"},"title":"\#(id)"}"# }
private let wholeDay = 86_400_000
/// A day with one line in each group, or none where `without` names it. `more`: each group has others.
private func day(_ title: String, missing: [String] = [], without: [String] = [], more: Bool = false, refreshInMs: Int = wholeDay) -> String {
    func group(_ name: String, _ item: String) -> String { #""\#(name)":{"items":[\#(without.contains(name) ? "" : item)],"more":\#(more)}"# }
    let parts = [group("underway", work(title)), group("cards", card(title)), group("today", work(title)), group("earlier", work(title))]
    return "{\(parts.joined(separator: ",")),\"missing\":[\(missing.map { "\"\($0)\"" }.joined(separator: ","))],\"refreshInMs\":\(refreshInMs)}"
}

/// This person's day, as the server tells it (DayWork.test.ts).
@Suite("The day as the server tells it")
struct DayWorkReadTests {
    @Test("each line with what it is, who does it and where it opens")
    func lines() throws {
        let day = try read(#"""
        {"underway":{"items":[{"id":"ask","kind":"request","title":"Plan","state":"queued","agents":["cedar","birch"],"at":5,"conversationId":"garden","messageId":"ask"}],"more":true},
         "cards":{"items":[\#(card("sign"))]},
         "today":{"items":[{"id":"run","kind":"routine","title":"Digest","state":"failed","agents":["cedar"],"at":6,"conversationId":"garden","messageId":"said"}]},
         "earlier":{"items":[]},"missing":["cards","weather"],"refreshInMs":9}
        """#, as: DayWork.self)
        let ask = try #require(day.underway.items.first), run = try #require(day.today.items.first)
        #expect(ask.title == "Plan" && ask.state == .queued && ask.agents == ["cedar", "birch"] && ask.at == 5 && ask.messageId == "ask" && !ask.routine)
        #expect(run.state == .failed && run.messageId == "said" && run.conversationId == "garden" && run.routine)
        #expect(day.cards.items.first?.team == .init(id: "t", name: "Team"))
        #expect(day.underway.more && !day.today.more && day.missing == [.cards] && day.refreshInMs == 9)
    }

    @Test("a line it can't read counts as another, and hides none of the rest")
    func unknown() throws {
        let day = try read(#"""
        {"underway":{"items":[\#(work("known")),\#(work("newer", state: "dreaming")),{"title":"no id"}]},"cards":{"items":[\#(card("known")),{"id":"alone"}]},"today":{"items":[]},"earlier":{"items":[]}}
        """#, as: DayWork.self)
        #expect(day.underway.items.map(\.id) == ["known"] && day.underway.more)
        #expect(day.cards.items.map(\.id) == ["known"] && day.cards.more)
        #expect(!day.today.more)
    }

    @Test("an answer that says nothing is a failure, and never an empty day", arguments: [
        "{}", #"{"underway":{"items":[]},"cards":{"items":[]},"today":{"items":[]}}"#,
        #"{"underway":{"items":[]},"cards":{"items":[]},"today":{"items":"none"},"earlier":{"items":[]}}"#,
    ])
    func nothing(_ answer: String) {
        #expect(throws: (any Error).self) { try read(answer, as: DayWork.self) }
    }
}

/// Whatever had to run has run.
@MainActor private func settle() async { for _ in 0..<100 { await Task.yield() } }

/// A clock that only the test moves.
@MainActor private final class HandClock {
    private(set) var now = Duration.zero
    private var waiting: [(until: Duration, over: CheckedContinuation<Void, Never>)] = []
    func rest(_ time: Duration) async throws {
        let until = now + time
        await withCheckedContinuation { waiting.append((until, $0)) }
        try Task.checkCancellation()
    }
    /// It stops at each wait that ends on the way, as what comes of one may wait again.
    func pass(_ seconds: Double) async {
        let end = now + .seconds(seconds)
        await settle()
        while let next = waiting.map(\.until).min(), next <= end {
            now = max(now, next)
            let ended = waiting.filter { $0.until <= now }
            waiting.removeAll { $0.until <= now }
            for one in ended { one.over.resume() }
            await settle()
        }
        now = end
    }
}

/// The server, answering each read as the test says: nil loses it.
@MainActor private final class FakeServer: DayServer {
    struct Lost: Error {}
    var servesDay = true
    var isLive = true
    var answer: String? = day("first")
    /// The next reads wait until `bring`.
    var holds = false
    private(set) var calls: [String] = []
    private var held: [CheckedContinuation<String?, Never>] = []
    func request(_ method: String, _ params: [String: JSON]) async throws -> JSON? {
        calls.append(method)
        var said = answer
        if holds { said = await withCheckedContinuation { held.append($0) } }
        guard let said else { throw Lost() }
        return try read(said, as: JSON.self)
    }
    /// Answers the reads that wait, and none that they bring about.
    func bring(_ answer: String) async {
        let waited = held
        held = []
        for one in waited { one.resume(returning: answer) }
        await settle()
    }
}

/// How a phone reads the day again (DayWork.test.ts).
@MainActor
@Suite("The day, read again")
struct DayShelfTests {
    private let server = FakeServer()
    private let clock = HandClock()
    private let shelf: DayShelf

    init() async {
        let clock = clock
        shelf = DayShelf(clock: { clock.now }, rest: { try await clock.rest($0) })
        shelf.serve(server)
        shelf.shown(true)
        await clock.pass(0)
    }

    private func event(_ json: String) throws -> Event { try #require(Event.decode(try read(json))) }
    private func changed() throws { shelf.heard(try event(#"{"type":"routines_changed"}"#), before: nil) }
    private func lostAccess() throws { shelf.heard(try event(#"{"type":"conversation_removed","id":"shed"}"#), before: nil) }
    private var underway: [String]? { shelf.day?.underway.items.map(\.title) }
    private var cards: [String]? { shelf.day?.cards.items.map(\.title) }
    private var today: [String]? { shelf.day?.today.items.map(\.title) }
    private var earlier: [String]? { shelf.day?.earlier.items.map(\.title) }

    @Test("makes one read of all that is heard at once, and none sooner than three seconds after")
    func together() async throws {
        #expect(server.calls == ["dayWork"] && underway == ["first"])
        server.answer = day("second")
        for _ in 0..<20 { try changed() }
        await clock.pass(2.999)
        #expect(server.calls.count == 1)
        await clock.pass(0.002)
        #expect(server.calls.count == 2 && underway == ["second"])
        await clock.pass(60)
        #expect(server.calls.count == 2)
    }

    @Test("has one read at a time, and reads once more for what it heard meanwhile")
    func meanwhile() async throws {
        server.holds = true
        try changed()
        await clock.pass(3)
        try changed()
        shelf.retry()
        await clock.pass(10)
        #expect(server.calls.count == 2)
        server.holds = false
        server.answer = day("third")
        await server.bring(day("second"))
        await clock.pass(0)
        #expect(server.calls.count == 3 && underway == ["third"])
    }

    @Test("reads again when the day is over by the server's clock")
    func midnight() async throws {
        server.answer = day("today", refreshInMs: 90_000)
        shelf.retry()
        await clock.pass(89.999)
        #expect(server.calls.count == 2)
        await clock.pass(0.002)
        #expect(server.calls.count == 3)
    }

    @Test("reads again once a decision no longer waits, which no event says when it runs out of time")
    func decided() async throws {
        shelf.waits("ask")
        await clock.pass(3)
        shelf.waits("ask")
        await clock.pass(60)
        #expect(server.calls.count == 2)
        shelf.waits("")
        await clock.pass(0)
        #expect(server.calls.count == 3)
    }

    @Test("only while a screen shows it, and at once when one does again")
    func screens() async throws {
        shelf.shown(true)
        try changed()
        await clock.pass(3)
        #expect(server.calls.count == 2)
        shelf.shown(false)
        try changed()
        shelf.load()
        await clock.pass(100_000)
        #expect(server.calls.count == 2)
        shelf.shown(true)
        await clock.pass(0)
        #expect(server.calls.count == 3)
    }

    @Test("not with the line down, nor of a server that doesn't tell it")
    func unserved() async throws {
        server.isLive = false
        shelf.retry()
        server.isLive = true
        server.servesDay = false
        shelf.load()
        shelf.retry()
        await clock.pass(60)
        #expect(server.calls.count == 1)
    }

    @Test("a read that fails leaves what was here, and is made again after longer and longer")
    func fails() async throws {
        server.answer = nil
        shelf.retry()
        var tries: [Int] = []
        for second in 0...200 {
            await clock.pass(second == 0 ? 0 : 1)
            if server.calls.count - 1 > tries.count { tries.append(second) }
        }
        #expect(tries == [0, 5, 15, 35, 75, 135, 195])
        #expect(underway == ["first"] && shelf.lost == 7)
        server.answer = day("back")
        shelf.retry()
        await clock.pass(0)
        #expect(underway == ["back"] && shelf.lost == 0)
    }

    @Test("with nothing from before, the day isn't known, which is no empty day")
    func unknown() async throws {
        shelf.forget()
        server.answer = nil
        shelf.load()
        await clock.pass(3)
        #expect(shelf.day == nil && shelf.lost == 1)
    }

    @Test("keeps only the part that is missing as it was")
    func parts() async throws {
        server.answer = day("second", missing: ["asked"], without: ["underway"])
        shelf.retry()
        await clock.pass(0)
        #expect(underway == ["first"] && cards == ["second"] && today == ["second"])
        #expect(shelf.lost == 1 && shelf.day?.missing == [.asked])
        server.answer = day("third", missing: ["cards", "ended"], without: ["cards", "today", "earlier"])
        shelf.retry()
        await clock.pass(0)
        #expect(underway == ["third"] && cards == ["second"] && today == ["second"] && earlier == ["second"])
    }

    @Test("a change of access drops the answer that was on its way, whenever it comes")
    func late() async throws {
        server.holds = true
        shelf.retry()
        await settle()
        server.holds = false
        server.answer = day("now")
        try lostAccess()
        await clock.pass(3)
        #expect(underway == ["now"])
        await server.bring(day("late", refreshInMs: 1))
        await clock.pass(10)
        #expect(underway == ["now"] && server.calls.count == 3)
    }

    @Test("a change of access keeps nothing of before when the next read fails, whole or in part")
    func access() async throws {
        server.answer = day("second", missing: ["asked"], without: ["underway"])
        try lostAccess()
        await clock.pass(3)
        #expect(underway == [] && today == ["second"])
        server.answer = nil
        try lostAccess()
        await clock.pass(3)
        #expect(shelf.day == nil && shelf.lost == 2)
    }

    private var others: [Bool] { shelf.day.map { [$0.underway.more, $0.cards.more, $0.today.more, $0.earlier.more] } ?? [] }

    @Test("a change of access takes away at once the cards of the teams, and that there are others, before the next answer")
    func cardsGo() async throws {
        server.answer = day("first", more: true)
        shelf.retry()
        await clock.pass(0)
        #expect(cards == ["first"] && others == [true, true, true, true] && !shelf.unsure)
        server.holds = true
        try lostAccess()
        #expect(server.calls.count == 2)
        #expect(cards == [] && others == [false, false, false, false] && underway == ["first"] && shelf.unsure)
        await clock.pass(10)
        #expect(server.calls.count == 3 && cards == [] && shelf.unsure)
        await server.bring(day("second", without: ["cards"]))
        #expect(cards == [] && underway == ["second"] && !shelf.unsure)
    }

    @Test("with no connection the cards stay away, whether the news came before it fell or access changed meanwhile")
    func cardsOffline() async throws {
        server.isLive = false
        try lostAccess()
        await clock.pass(60)
        #expect(server.calls.count == 1 && cards == [] && shelf.unsure)
        server.isLive = true
        shelf.load()
        await clock.pass(0)
        #expect(server.calls.count == 2 && cards == ["first"] && !shelf.unsure)
        // The line fell and came back, and nobody said what changed while it was down.
        server.answer = nil
        shelf.load()
        #expect(cards == [] && shelf.unsure)
        await clock.pass(3)
        #expect(shelf.day == nil && shelf.lost == 1)
    }

    @Test("with no screen in sight the cards go too, and one that comes back takes away nothing by itself")
    func cardsUnseen() async throws {
        shelf.shown(false)
        shelf.shown(true)
        #expect(cards == ["first"] && !shelf.unsure)
        shelf.shown(false)
        try lostAccess()
        #expect(cards == [] && shelf.unsure)
        server.holds = true
        shelf.shown(true)
        await clock.pass(3)
        #expect(cards == [] && shelf.unsure)
    }

    @Test("signing out leaves nothing of the day, nor lets in what was on its way")
    func signedOut() async throws {
        server.holds = true
        shelf.retry()
        await settle()
        shelf.forget()
        #expect(shelf.day == nil && shelf.lost == 0)
        await server.bring(day("of who was here"))
        await clock.pass(60)
        #expect(shelf.day == nil && server.calls.count == 2)
    }

    private enum Heard { case nothing, changed, access }
    /// What comes of it: a read, and whether what was here outlives one that fails. Only a change of access takes it away.
    private func heard(_ json: String) async throws -> Heard {
        server.answer = nil
        shelf.heard(try event(json), before: try read(#"{"id":"garden","kind":"channel","name":"garden","members":["cedar"]}"#))
        await clock.pass(3)
        return server.calls.count == 1 ? .nothing : shelf.day == nil ? .access : .changed
    }

    @Test("what changes their work is read", arguments: [
        #"{"type":"team_board","id":"t"}"#, #"{"type":"agent_replies","conversationId":"garden","replies":[]}"#, #"{"type":"routines_changed"}"#,
        #"{"type":"message","message":{"id":"m","conversationId":"garden","at":1,"text":"Hello","author":{"kind":"agent","id":"cedar"}}}"#,
        #"{"type":"message","message":{"id":"m","conversationId":"garden","at":1,"text":"Hello","author":{"kind":"routine","id":"weekly"}}}"#,
        #"{"type":"conversation","conversation":{"id":"garden","kind":"channel","name":"garden","members":["cedar","birch"]}}"#,
    ])
    func changes(_ json: String) async throws { #expect(try await heard(json) == .changed) }

    @Test("what may take some of it away is never outlived by it", arguments: [
        #"{"type":"conversation_removed","id":"shed"}"#, #"{"type":"agent_removed","id":"cedar"}"#, #"{"type":"people","people":[]}"#,
        #"{"type":"agent_access","access":{"service":"available","manage":false}}"#,
    ])
    func takesAway(_ json: String) async throws { #expect(try await heard(json) == .access) }

    @Test("what a person says, and what is only to be read, is nothing to it", arguments: [
        #"{"type":"message","message":{"id":"m","conversationId":"garden","at":1,"text":"Hello","author":{"kind":"person","id":"noa"}}}"#, #"{"type":"inbox"}"#,
        #"{"type":"conversation","conversation":{"id":"garden","kind":"channel","name":"garden","members":["cedar"],"unread":4}}"#,
    ])
    func others(_ json: String) async throws { #expect(try await heard(json) == .nothing) }
}
