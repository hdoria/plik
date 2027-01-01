import Foundation
import Testing
@testable import TucanoCore

/// A server that answers when the test says.
@MainActor private final class LimitServer: LimitLine {
    struct Asked { let method: String; let params: [String: JSON]; let answer: CheckedContinuation<JSON?, any Error> }
    var you: String? = "me"
    var isAdmin = true
    var methods: Set<String> = ["aiLimitOf", "setAiLimitOf"]
    private(set) var asked: [Asked] = []
    /// What was asked, in short: the method and whose.
    var sent: [String] { asked.map { a in ([a.method] + ["of", "id", "tokens"].compactMap { a.params[$0]?.plain ?? (a.params[$0] == .null ? "none" : nil) }).joined(separator: " ") } }

    func serves(_ need: String...) -> Bool { methods.isSuperset(of: need) }
    func request(_ method: String, _ params: [String: JSON]) async throws -> JSON? {
        try await withCheckedThrowingContinuation { asked.append(Asked(method: method, params: params, answer: $0)) }
    }
    /// The nth thing asked, once it was.
    func nth(_ n: Int) async throws -> Asked {
        for _ in 0..<2000 where asked.count < n { await Task.yield() }
        try #require(asked.count >= n)
        return asked[n - 1]
    }
    /// Time for whatever would still happen.
    func settle() async { for _ in 0..<200 { await Task.yield() } }
    func say(_ n: Int, _ json: String?) async throws {
        let answer = try json.map { try JSONDecoder().decode(JSON.self, from: Data($0.utf8)) }
        try await nth(n).answer.resume(returning: answer)
        await settle()
    }
    func fail(_ n: Int, _ why: No) async throws {
        try await nth(n).answer.resume(throwing: why)
        await settle()
    }
}

/// A no in the server's own words, and an answer that never came.
private let no = No(offline: false), silence = No(offline: true)
/// The server failed on the way: it answered, and that is no word on who may see them.
private let broken = No(offline: false, code: "failed")

private func month(_ limit: Double?, _ used: Double = 0, _ held: Double = 0) -> String {
    #"{"limit":\#(limit.map { "\($0)" } ?? "null"),"used":\#(used),"held":\#(held)}"#
}
private let vera = LimitWhose(.agent, "vera"), nico = LimitWhose(.agent, "nico"), me = LimitWhose(.person, "me"), ana = LimitWhose(.person, "ana")

/// Android's app has the same cases (AiLimits.test.ts).
@Suite("A month's limit on AI use, as the page says it")
struct MonthlyLimitTests {
    private func read(_ json: String) throws -> MonthlyLimit { try JSONDecoder().decode(MonthlyLimit.self, from: Data(json.utf8)) }

    @Test("says how much is gone and left, and when no other call fits", arguments: [
        (nil as Double?, 900.0, nil as Int?, nil as Double?, false),
        (100_000, 50_000, 50, 50_000, false),
        (1_000_000, 999_999, 99, 1, true),
        (10_000, 4880, 48, 5120, false),
        (10_000, 4881, 48, 5119, true),
        (1000, 4000, 100, 0, true),
        (0, 0, 100, 0, true),
    ])
    func amounts(_ limit: Double?, _ used: Double, _ percent: Int?, _ left: Double?, _ full: Bool) throws {
        let its = try read(month(limit, used))
        #expect(its.percent == percent && its.left == left && its.full == full)
    }

    @Test("an answer that does not say the limit is not one that says there is none",
          arguments: ["null", "{}", #"{"used":1,"held":0}"#, #"{"limit":"9","used":1,"held":0}"#, #"{"limit":null,"held":0}"#, #"{"limit":5,"used":1}"#])
    func unread(_ json: String) throws {
        #expect(throws: (any Error).self) { try read(json) }
        #expect(try read(month(nil, 1)).limit == nil)
    }

    @Test("the number written in the field is whole, from zero to the most", arguments: [
        ("0", 0 as Double?), ("250000", 250_000), (" 7 ", 7), ("1000000000000", 1_000_000_000_000),
        ("", nil), (" ", nil), ("-1", nil), ("1.5", nil), ("1,5", nil), ("1.000", nil), ("1e3", nil), ("0x10", nil), ("mil", nil), ("٣", nil),
        ("1000000000001", nil), (String(repeating: "9", count: 400), nil),
    ])
    func written(_ text: String, _ number: Double?) { #expect(MonthlyLimit.written(text) == number) }
}

@MainActor @Suite("The month's limits on AI use, kept as the server has them", .timeLimit(.minutes(1)))
struct AiLimitBookTests {
    private let server = LimitServer()
    private let book: AiLimitBook

    init() { book = AiLimitBook(server) }

    private func limits(_ whose: LimitWhose...) -> [Double?] { whose.map { book.view($0)?.limit } }
    /// With vera's on a screen: 10, 4 used, 1 of it only set aside.
    private func open() async throws {
        book.show(vera)
        try await server.say(1, month(10, 4, 1))
    }
    /// A change, already on its way.
    private func change(_ whose: LimitWhose, _ tokens: Double?) async throws -> Task<LimitChange, Never> {
        let n = server.asked.count + 1
        let tap = Task { [book] in await book.set(whose, tokens) }
        _ = try await server.nth(n)
        return tap
    }
    private func isBusy(_ whose: LimitWhose, _ tokens: Double?) async throws -> Bool {
        let sent = server.asked.count
        let tap = Task { [book] in await book.set(whose, tokens) }
        await server.settle()
        try #require(server.asked.count == sent)
        if case .busy = await tap.value { return true }
        return false
    }

    // Who sees them

    @Test("nothing is asked until a screen shows one")
    func idle() async {
        book.news()
        book.doubt()
        await server.settle()
        #expect(server.asked.isEmpty)
    }

    @Test("an administrator sees anyone's, each with its own")
    func admin() async throws {
        book.show(vera)
        _ = try await server.nth(1)
        book.show(ana)
        _ = try await server.nth(2)
        #expect(server.sent == ["aiLimitOf agent vera", "aiLimitOf person ana"])
        try await server.say(2, month(20))
        try await server.say(1, month(10))
        #expect(limits(vera, ana) == [10, 20] && book.changes)
    }

    @Test("anyone else sees only their own, and has nothing to change")
    func member() async throws {
        server.isAdmin = false
        for whose in [vera, ana, LimitWhose(.agent, "me"), me] { book.show(whose) }
        await server.settle()
        #expect(server.sent == ["aiLimitOf person me"])
        try await server.say(1, month(10, 4))
        #expect(limits(vera, ana, me) == [nil, nil, 10])
        #expect(!book.changes && !book.reads(ana) && book.reads(me))
        let refused = try await isBusy(me, 99)
        #expect(refused)
    }

    @Test("no longer an administrator, others' go at once, and so does the answer on its way")
    func demoted() async throws {
        book.show(vera)
        try await server.say(1, month(10))
        book.show(me)
        try await server.say(2, month(20))
        book.news()
        _ = try await server.nth(4)
        server.isAdmin = false
        #expect(limits(vera, me) == [nil, 20])
        book.doubt()
        try await server.say(3, month(11))
        try await server.say(4, month(21))
        await server.settle()
        server.isAdmin = true
        #expect(book.view(vera) == nil)
        #expect(server.sent.dropFirst(4) == ["aiLimitOf person me"])
    }

    @Test("an administrator from now on, what is on the screen is read")
    func promoted() async throws {
        server.isAdmin = false
        book.show(vera)
        await server.settle()
        #expect(server.asked.isEmpty)
        server.isAdmin = true
        book.doubt()
        try await server.say(1, month(10))
        #expect(limits(vera) == [10])
    }

    @Test("an older server is not asked what it doesn't have", arguments: [([], false), (["aiLimitOf"], true), (["setAiLimitOf"], false)] as [(Set<String>, Bool)])
    func unserved(_ methods: Set<String>, _ reads: Bool) async throws {
        server.methods = methods
        book.show(vera)
        await server.settle()
        #expect(server.asked.count == (reads ? 1 : 0) && book.reads(vera) == reads && !book.changes)
        let refused = try await isBusy(vera, 1)
        #expect(refused)
    }

    // What is on the screens

    @Test("one is read again with the news, until the last screen of it is gone")
    func screens() async throws {
        book.show(vera)
        try await server.say(1, month(10))
        book.show(vera)
        try await server.say(2, month(10))
        book.hide(vera)
        #expect(limits(vera) == [10])
        book.news()
        try await server.say(3, month(30))
        #expect(limits(vera) == [30])
        book.hide(vera)
        book.hide(vera)
        #expect(limits(vera) == [nil])
        book.news()
        await server.settle()
        #expect(server.asked.count == 3)
    }

    @Test("an answer to a screen already gone is not on the next one")
    func gone() async throws {
        book.show(vera)
        _ = try await server.nth(1)
        book.hide(vera)
        book.show(nico)
        book.show(vera)
        _ = try await server.nth(3)
        try await server.say(1, month(10))
        #expect(limits(vera, nico) == [nil, nil])
        #expect(server.sent == ["aiLimitOf agent vera", "aiLimitOf agent nico", "aiLimitOf agent vera"])
        try await server.say(2, month(20))
        try await server.say(3, month(30))
        #expect(limits(vera, nico) == [30, 20])
    }

    @Test("news during a reading brings one more, and the last answer stands")
    func overlap() async throws {
        book.show(vera)
        _ = try await server.nth(1)
        book.news()
        book.news()
        try await server.say(1, month(10))
        try await server.say(2, month(20))
        #expect(limits(vera) == [20] && server.asked.count == 2)
    }

    @Test("after another snapshot, a reading from before it does not count")
    func reopened() async throws {
        book.show(vera)
        _ = try await server.nth(1)
        book.doubt()
        try await server.say(1, month(10))
        #expect(limits(vera) == [nil])
        try await server.say(2, month(20))
        #expect(limits(vera) == [20])
    }

    @Test("a reading that failed keeps the last one and says so; the next one clears it", arguments: [silence, broken])
    private func failed(_ why: No) async throws {
        book.show(vera)
        try await server.fail(1, why)
        #expect(book.view(vera) == nil && book.lost(vera))
        Task { [book] in await book.read(vera) }
        try await server.say(2, month(10))
        #expect(limits(vera) == [10] && !book.lost(vera))
        book.news()
        try await server.fail(3, why)
        #expect(limits(vera) == [10] && book.lost(vera))
    }

    @Test("refused, nothing stays")
    func refused() async throws {
        try await open()
        book.news()
        try await server.fail(2, no)
        #expect(book.view(vera) == nil && book.lost(vera))
    }

    @Test("an answer that cannot be read is a failure, not “no limit”", arguments: [nil, #"{"used":3,"held":0}"#])
    func unread(_ json: String?) async throws {
        try await open()
        book.news()
        try await server.say(2, json)
        #expect(limits(vera) == [10] && book.lost(vera))
    }

    // A change

    @Test("stands once the server takes it, with the month's count as it was; zero is not “no limit”", arguments: [50, 0, nil] as [Double?])
    func set(_ tokens: Double?) async throws {
        try await open()
        let tap = try await change(vera, tokens)
        #expect(server.asked[1].method == "setAiLimitOf")
        #expect(server.asked[1].params == ["of": .string("agent"), "id": .string("vera"), "tokens": tokens.map(JSON.number) ?? .null])
        #expect(limits(vera) == [10] && book.holds(vera))
        try await server.say(2, nil)
        guard case .done = await tap.value else { Issue.record("not done"); return }
        #expect(book.view(vera) == MonthlyLimit(limit: tokens, used: 4, held: 1) && !book.holds(vera))
    }

    @Test("is sent once, however many times it is asked; another's is not held")
    func once() async throws {
        try await open()
        let first = try await change(vera, 50)
        let again = try await isBusy(vera, 60)
        #expect(again)
        let other = try await change(nico, 70)
        #expect(book.holds(vera) && book.holds(nico) && !book.holds(ana))
        #expect(server.sent.dropFirst() == ["setAiLimitOf agent vera 50", "setAiLimitOf agent nico 70"])
        try await server.say(2, nil)
        try await server.say(3, nil)
        guard case .done = await first.value, case .done = await other.value else { Issue.record("not done"); return }
    }

    @Test("that took is not undone by a reading asked before it")
    func late() async throws {
        try await open()
        book.news()
        _ = try await server.nth(2)
        let tap = try await change(vera, 50)
        try await server.say(3, nil)
        _ = await tap.value
        try await server.say(2, month(10, 5))
        #expect(limits(vera) == [50])
        try await server.say(4, month(50, 6))
        #expect(book.view(vera)?.used == 6)
    }

    @Test("whose answer comes after a reading leaves there a newer one, and one from before it gives way", arguments: [(70, 70), (10, 50)] as [(Double, Double)])
    func overtaken(_ read: Double, _ has: Double) async throws {
        try await open()
        let tap = try await change(vera, 50)
        book.news()
        try await server.say(3, month(read, 5))
        try await server.say(2, nil)
        #expect(limits(vera) == [read] && book.holds(vera) && server.sent.dropFirst(3) == ["aiLimitOf agent vera"])
        try await server.say(4, month(has, 6))
        guard case .done = await tap.value else { Issue.record("not done"); return }
        #expect(book.view(vera) == MonthlyLimit(limit: has, used: 6, held: 0) && !book.holds(vera))
    }

    @Test("done after a newer reading, with no word on which is there, says it couldn't read and lets go of the field")
    func overtakenUnread() async throws {
        try await open()
        let tap = try await change(vera, 50)
        book.news()
        try await server.say(3, month(70))
        try await server.say(2, nil)
        try await server.fail(4, silence)
        guard case .done = await tap.value else { Issue.record("not done"); return }
        #expect(!book.holds(vera) && book.lost(vera) && limits(vera) == [70])
    }

    @Test("whose answer comes once its screen was closed and opened again leaves there what was read since")
    func reopenedMeanwhile() async throws {
        try await open()
        let tap = try await change(vera, 50)
        book.hide(vera)
        book.show(vera)
        try await server.say(3, month(70))
        try await server.say(2, nil)
        #expect(limits(vera) == [70])
        try await server.say(4, month(70))
        guard case .done = await tap.value else { Issue.record("not done"); return }
        #expect(limits(vera) == [70])
    }

    @Test("refused says why, stays as it was and is read again")
    func denied() async throws {
        try await open()
        let tap = try await change(vera, 50)
        try await server.fail(2, no)
        guard case .failed(let error) = await tap.value else { Issue.record("the refusal was lost"); return }
        #expect((error as? No)?.offline == false && limits(vera) == [10])
        #expect(server.sent.last == "aiLimitOf agent vera")
        try await server.fail(3, no)
        #expect(book.view(vera) == nil && !book.holds(vera))
    }

    @Test("with no answer is done when the server has it, and held until then", arguments: [silence, broken])
    private func doubted(_ why: No) async throws {
        try await open()
        let tap = try await change(vera, nil)
        try await server.fail(2, why)
        #expect(server.sent.last == "aiLimitOf agent vera" && book.holds(vera))
        try await server.say(3, month(nil, 9))
        guard case .done = await tap.value else { Issue.record("not done"); return }
        #expect(book.view(vera) == MonthlyLimit(limit: nil, used: 9, held: 0) && !book.holds(vera))
    }

    @Test("with no answer is not called done when the server has another, or still doesn't answer", arguments: [true, false])
    func unsure(_ answers: Bool) async throws {
        try await open()
        let tap = try await change(vera, 50)
        try await server.fail(2, silence)
        if answers { try await server.say(3, month(10, 9)) } else { try await server.fail(3, silence) }
        guard case .failed(let error) = await tap.value else { Issue.record("told without knowing"); return }
        #expect((error as? No)?.offline == true && limits(vera) == [10])
    }

    @Test("with no answer, what it then asks does not take the place of a newer one either")
    func doubtedLate() async throws {
        try await open()
        let tap = try await change(vera, 50)
        try await server.fail(2, silence)
        _ = try await server.nth(3)
        book.news()
        try await server.say(4, month(70))
        try await server.say(3, month(50))
        #expect(limits(vera) == [70])
        try await server.say(5, month(70, 8))
        guard case .done = await tap.value else { Issue.record("not done"); return }
        #expect(book.view(vera) == MonthlyLimit(limit: 70, used: 8, held: 0))
    }

    @Test("someone else signed in meanwhile: nothing is told, shown or held")
    func left() async throws {
        try await open()
        let tap = try await change(vera, 50)
        book.left()
        #expect(book.view(vera) == nil && !book.holds(vera))
        try await server.say(2, nil)
        guard case .stale = await tap.value else { Issue.record("told to someone else"); return }
        book.doubt()
        try await server.say(3, month(70))
        #expect(limits(vera) == [70])
    }

    @Test("that ended badly after they left says nothing either", arguments: [no, silence])
    private func leftAndFailed(_ why: No) async throws {
        try await open()
        let tap = try await change(vera, 50)
        book.left()
        try await server.fail(2, why)
        guard case .stale = await tap.value else { Issue.record("told to someone else"); return }
        #expect(server.asked.count == 2)
    }

    @Test("signed out, a reading on its way is no one's")
    func leftReading() async throws {
        book.show(vera)
        _ = try await server.nth(1)
        book.left()
        try await server.say(1, month(10))
        #expect(book.view(vera) == nil && !book.lost(vera) && server.asked.count == 1)
        book.show(vera)
        _ = try await server.nth(2)
        server.you = nil
        try await server.say(2, month(10))
        #expect(book.view(vera) == nil)
    }
}
