import Foundation
import Testing
@testable import TucanoCore

/// A server that answers when the test says.
@MainActor private final class RoomServer: LimitLine {
    struct Asked { let method: String; let params: [String: JSON]; let answer: CheckedContinuation<JSON?, any Error> }
    var you: String? = "me"
    var isAdmin = true
    var methods: Set<String> = ["attachmentRoom", "releaseAttachmentRoom", "myAttachmentRoom"]
    private(set) var asked: [Asked] = []
    var sent: [String] { asked.map(\.method) }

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
    func say(_ n: Int, _ json: String) async throws {
        try await nth(n).answer.resume(returning: try JSONDecoder().decode(JSON.self, from: Data(json.utf8)))
        await settle()
    }
    func fail(_ n: Int, _ why: No) async throws {
        try await nth(n).answer.resume(throwing: why)
        await settle()
    }
    /// What nobody waits for any more ends too.
    func close(_ numbers: Int...) { for n in numbers { asked[n - 1].answer.resume(returning: nil) } }
}

/// A no in the server's own words, and an answer that never came.
private let no = No(offline: false), silence = No(offline: true)
/// The server failed on the way: it answered, and that is no word on what went.
private let broken = No(offline: false, code: "failed")

private func part(_ files: Int, _ bytes: Int, _ mark: String) -> String { #"{"files":\#(files),"bytes":\#(bytes),"mark":"\#(mark)"}"# }
private func ana(_ part: String = part(2, 2000, "-17")) -> String { #"{"id":"ana","name":"Ana","used":3000,"unseen":2000,"part":\#(part)}"# }
private let bia = #"{"id":"bia","name":"Bia","used":900,"unseen":900,"suspended":true}"#
private let leo = #"{"id":"leo","name":"Leo","used":100}"#
/// Ana's with nothing out of sight, with all of it in sight, with some that isn't to be freed by whoever reads it, and with other files.
private let anaLeft = #"{"id":"ana","name":"Ana","used":1000}"#
private let anaSeen = #"{"id":"ana","name":"Ana","used":3000}"#
private let anaNotTheirs = #"{"id":"ana","name":"Ana","used":3000,"unseen":2000}"#
private let anaOthers = #"{"id":"ana","name":"Ana","used":1100,"unseen":100,"part":\#(part(1, 100, "5"))}"#
private let leoMore = #"{"id":"leo","name":"Leo","used":800}"#
private let leoMost = #"{"id":"leo","name":"Leo","used":6400}"#
private func report(used: String = "4700", limit: String = "10000", personLimit: String = "5000", until: String = "1798000000123", people: String? = nil, team: String? = nil) -> String {
    let everyone = people ?? "[\(ana()),\(bia),\(leo)]", nobody = team ?? #"{"used":700,"part":\#(part(5, 700, "99"))}"#
    return #"{"limit":\#(limit),"personLimit":\#(personLimit),"used":\#(used),"until":\#(until),"people":\#(everyone),"team":\#(nobody)}"#
}
private func own(_ used: Int, _ largest: String...) -> String { #"{"limit":5000,"used":\#(used),"largest":[\#(largest.joined(separator: ","))]}"# }
private func big(_ more: String = "") -> String { #"{"messageId":"m1","conversationId":"c1","at":5,"bytes":2000,"names":["plan.pdf","b.png"]\#(more)}"# }
private func read<T: Decodable>(_ type: T.Type, _ json: String) throws -> T { try JSONDecoder().decode(type, from: Data(json.utf8)) }

/// Android's app has the same cases (FileRoom.test.ts).
@Suite("What the server says of the room for files")
struct FileRoomReportTests {
    private struct Size: Decodable { let bytes: Double; let en: String; let pt: String }

    // The page and Android's app write these the same way: each has a test on the same file.
    @Test("so many bytes are written the way a person reads them, in each language")
    func size() throws {
        let mobile = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../").standardized
        let sizes = try JSONDecoder().decode([Size].self, from: Data(contentsOf: mobile.appending(path: "room-size-cases.json")))
        #expect(!sizes.isEmpty)
        for size in sizes {
            #expect(FileRoomSize.said(size.bytes, Locale(identifier: "en-US")) == size.en)
            #expect(FileRoomSize.said(size.bytes, Locale(identifier: "pt-BR")) == size.pt)
        }
    }

    @Test("how much is gone is never all of it while some is left", arguments: [(0, 100, 0), (799, 1000, 79), (999_999, 1_000_000, 99), (100, 100, 100), (400, 100, 100)] as [(Double, Double, Int)])
    func percent(_ used: Double, _ limit: Double, _ gone: Int) { #expect(FileRoomSize.percent(used, of: limit) == gone) }

    @Test("comes whole: who has how much, what isn't seen, and what may go")
    func whole() throws {
        let its = try read(FileRoomReport.self, report())
        #expect(its.people.map(\.name) == ["Ana", "Bia", "Leo"] && its.people.map(\.used) == [3000, 900, 100])
        #expect(its.people.map(\.suspended) == [false, true, false] && its.people.map(\.unseen) == [2000, 900, nil])
        #expect(its.people.map { $0.part?.mark } == ["-17", nil, nil] && its.people[0].part?.files == 2 && its.people[0].part?.bytes == 2000)
        #expect(its.team == 700 && its.teamPart?.mark == "99" && its.until == 1_798_000_000_123)
        #expect(its.limit == 10_000 && its.personLimit == 5000 && its.used == 4700)
    }

    @Test("a part that can't be read, or with no files, frees nothing, and who it is of stays",
          arguments: [#""x""#, "{}", part(0, 0, "1"), #"{"files":1,"bytes":2}"#, #"{"files":1,"bytes":2,"mark":7}"#])
    func unreadPart(_ wrong: String) throws {
        let its = try read(FileRoomReport.self, report(people: "[\(ana(wrong))]", team: #"{"used":700,"part":\#(wrong)}"#))
        #expect(its.people.map(\.name) == ["Ana"] && its.people[0].part == nil && its.teamPart == nil)
    }

    @Test("an answer that lacks something isn't one, nor is one with no room at all or added up at no real time", arguments: [
        report(used: "null"), report(limit: "null"), report(personLimit: "null"), report(people: "null"), report(team: "null"), report(until: "null"), report(limit: "0"), report(until: "1.5"),
    ])
    func unread(_ json: String) { #expect(throws: (any Error).self) { try read(FileRoomReport.self, json) } }

    @Test("nor is one of one's own", arguments: [#"{"used":1}"#, #"{"limit":0,"used":1}"#, #"{"limit":9}"#])
    func unreadOwn(_ json: String) { #expect(throws: (any Error).self) { try read(MyFileRoom.self, json) } }

    @Test("of one's own, a message that can't be read is left out, and the others stay")
    func largest() throws {
        let nameless = #"{"messageId":"m1","conversationId":"c1","at":5,"bytes":2000}"#
        let its = try read(MyFileRoom.self, own(7, nameless, #""x""#, big(#","agentId":"a""#), big()))
        #expect(its.largest.map(\.names) == [["plan.pdf", "b.png"], ["plan.pdf", "b.png"]] && its.largest.map(\.agentId) == ["a", nil])
    }
}

@MainActor @Suite("The room for files, kept as the server has it", .timeLimit(.minutes(1)))
struct FileRoomBookTests {
    private let server = RoomServer()
    private let book: FileRoomBook

    init() { book = FileRoomBook(server) }

    /// With everybody's on a screen.
    private func open() async throws {
        book.all.show()
        try await server.say(1, report())
    }
    /// What is confirmed of Ana's, or of the team's, from the report on the screen.
    private func asks(team: Bool = false) throws -> RoomAsked {
        let shown = try #require(book.all.view)
        return try #require(book.asks(shown, team ? nil : shown.people.first { $0.id == "ana" }))
    }
    /// Some, already on its way out.
    private func free(_ asked: RoomAsked) async throws -> Task<RoomFreed, Never> {
        let n = server.asked.count + 1
        let tap = Task { [book] in await book.free(asked) }
        _ = try await server.nth(n)
        return tap
    }
    private func isBusy(_ asked: RoomAsked) async -> Bool {
        let sent = server.asked.count
        let tap = Task { [book] in await book.free(asked) }
        await server.settle()
        guard server.asked.count == sent, case .busy = await tap.value else { return false }
        return true
    }
    /// Some whose answer never comes: how it ended is known once what is there now is, and not before.
    private func lose(_ asked: RoomAsked, _ why: No = silence) async throws -> Told {
        let n = server.asked.count + 1, told = Told()
        Task { [book] in told.end = await book.free(asked) }
        try await server.fail(n, why)
        return told
    }
    @MainActor private final class Told {
        var end: RoomFreed?
        var kind: String? {
            switch end {
            case nil: nil
            case .done(let bytes, let files): "done \(Int(bytes)) \(files)"
            case .busy: "busy"
            case .kept: "kept"
            case .stale: "stale"
            case .failed(let error): (error as? No)?.offline == true ? "failed" : "failed otherwise"
            }
        }
    }
    private func gone(_ end: RoomFreed) -> [Double]? { if case .done(let bytes, let files) = end { [bytes, Double(files)] } else { nil } }

    // Who sees it

    @Test("nothing is asked until a screen shows it")
    func unseen() async {
        book.doubt()
        book.all.read()
        await server.settle()
        #expect(server.asked.isEmpty)
    }

    @Test("everybody's, who runs the installation; one's own, anyone")
    func whose() async throws {
        server.isAdmin = false
        book.all.show()
        book.mine.show()
        _ = try await server.nth(1)
        await server.settle()
        #expect(server.sent == ["myAttachmentRoom"] && !book.all.there && book.mine.there)
        server.close(1)
    }

    @Test("a server that answers only some of it", arguments: [
        ([], [false, false, false]), (["myAttachmentRoom"], [false, false, true]), (["attachmentRoom"], [true, false, false]),
    ] as [([String], [Bool])])
    func older(_ methods: [String], _ there: [Bool]) async {
        server.methods = Set(methods)
        book.all.show()
        book.mine.show()
        await server.settle()
        #expect([book.all.there, book.frees, book.mine.there] == there && server.sent == methods)
        if !server.asked.isEmpty { server.close(1) }
    }

    @Test("out of every screen nothing of it stays, nor what was on its way")
    func hidden() async throws {
        book.mine.show()
        book.mine.show()
        try await server.say(1, own(6, big()))
        try await server.say(2, own(7, big()))
        book.mine.hide()
        #expect(book.mine.view?.used == 7)
        book.mine.read()
        _ = try await server.nth(3)
        book.mine.hide()
        try await server.say(3, own(8))
        book.mine.show()
        #expect(book.mine.view == nil)
        _ = try await server.nth(4)
        server.close(4)
    }

    @Test("without the role nothing of it is seen, before anyone says that it went")
    func unseenAtOnce() async throws {
        try await open()
        book.all.read()
        try await server.fail(2, silence)
        #expect(book.all.view?.used == 4700 && book.all.lost)
        server.isAdmin = false
        #expect(!book.all.there && book.all.view == nil && !book.all.lost)
    }

    @Test("with the role goes what was on the screen, and an answer that comes later")
    func role() async throws {
        try await open()
        book.all.read()
        _ = try await server.nth(2)
        server.isAdmin = false
        book.doubt()
        #expect(book.all.view == nil && !book.frees)
        try await server.say(2, report())
        server.isAdmin = true
        #expect(book.all.view == nil)
        book.doubt()
        _ = try await server.nth(3)
        server.close(3)
    }

    @Test("signing out leaves nothing, and no answer from before comes back")
    func signedOut() async throws {
        try await open()
        book.mine.show()
        _ = try await server.nth(2)
        book.left()
        try await server.say(2, own(7, big()))
        #expect(book.all.view == nil && book.mine.view == nil)
    }

    @Test("a reading that failed keeps what was there, and a no takes it away")
    func lost() async throws {
        try await open()
        book.all.read()
        try await server.fail(2, silence)
        #expect(book.all.view?.used == 4700 && book.all.lost)
        book.all.read()
        try await server.fail(3, no)
        #expect(book.all.view == nil && book.all.lost)
    }

    @Test("however much changes while it is read, it is asked once more")
    func once() async throws {
        book.mine.show()
        _ = try await server.nth(1)
        for _ in 0..<9 { book.mine.doubt() }
        try await server.say(1, own(7))
        #expect(book.mine.view == nil && server.asked.count == 2)
        try await server.say(2, own(8))
        #expect(book.mine.view?.used == 8 && server.asked.count == 2)
    }

    // What is taken away

    @Test("is exactly what was confirmed: whose, its mark, and until when it was added up; the team's goes with no one's name")
    func exactly() async throws {
        try await open()
        let tap = try await free(asks())
        #expect(server.asked[1].method == "releaseAttachmentRoom")
        #expect(server.asked[1].params == ["personId": .string("ana"), "mark": .string("-17"), "until": .number(1_798_000_000_123)])
        // A whole number, as the server takes it.
        #expect(String(decoding: try JSONEncoder().encode(server.asked[1].params["until"]), as: UTF8.self) == "1798000000123")
        try await server.say(2, #"{"bytes":2000,"files":2}"#)
        try await server.say(3, report())
        #expect(gone(await tap.value) == [2000, 2])
        let team = try await free(asks(team: true))
        #expect(server.asked[3].params == ["mark": .string("99"), "until": .number(1_798_000_000_123)])
        server.close(4)
        _ = try await server.nth(5)
        server.close(5)
        _ = await team.value
    }

    @Test("with a newer report under the question, it is still what was read")
    func newer() async throws {
        try await open()
        let before = try asks()
        book.all.read()
        try await server.say(2, report(until: "1798000999999", people: "[\(ana(part(40, 9000, "5")))]"))
        let tap = try await free(before)
        #expect(server.asked[2].params == ["personId": .string("ana"), "mark": .string("-17"), "until": .number(1_798_000_000_123)])
        server.close(3)
        _ = try await server.nth(4)
        server.close(4)
        _ = await tap.value
    }

    @Test("nobody is asked about what the server doesn't let them free")
    func notTheirs() async throws {
        try await open()
        let shown = try #require(book.all.view)
        #expect(shown.people.map { book.asks(shown, $0)?.person?.id } == ["ana", nil, nil])
        server.methods = ["attachmentRoom"]
        #expect(book.asks(shown, shown.people[0]) == nil)
    }

    @Test("two taps take it away once, and nothing else goes until what is left came")
    func twice() async throws {
        try await open()
        let one = try asks(), other = try asks(team: true)
        let first = try await free(one)
        #expect(await isBusy(one))
        try await server.say(2, #"{"bytes":2000,"files":2}"#)
        #expect(gone(await first.value) == [2000, 2])
        #expect(book.busy && server.sent == ["attachmentRoom", "releaseAttachmentRoom", "attachmentRoom"])
        #expect(await isBusy(other))
        #expect(book.asks(try #require(book.all.view), nil) == nil)
        try await server.say(3, report(people: "[\(leo)]"))
        #expect(!book.busy && book.all.view?.people.count == 1 && server.asked.count == 3)
    }

    @Test("what was read before it went doesn't come back")
    func olderAnswer() async throws {
        try await open()
        book.all.read()
        _ = try await server.nth(2)
        let tap = try await free(asks())
        try await server.say(3, #"{"bytes":2000,"files":2}"#)
        _ = await tap.value
        try await server.say(2, report())
        #expect(book.busy && server.asked.count == 4)
        try await server.say(4, report(used: "2700"))
        #expect(!book.busy && book.all.view?.used == 2700)
    }

    @Test("after a no, it says so at once, and what is there is read again")
    func refusal() async throws {
        try await open()
        let told = try await lose(asks(), no)
        guard case .failed(let error) = told.end, (error as? No)?.offline == false else { Issue.record("it didn't say no"); return }
        #expect(server.sent.count == 3 && server.sent[2] == "attachmentRoom" && book.busy)
        try await server.say(3, report(used: "2700"))
        #expect(book.all.view?.used == 2700 && !book.busy)
    }

    @Test("when what is left can't be read either, the report from before goes: it isn't so any more")
    func unreadable() async throws {
        try await open()
        let tap = try await free(asks())
        try await server.say(2, #"{"bytes":2000,"files":2}"#)
        #expect(gone(await tap.value) == [2000, 2])
        try await server.fail(3, silence)
        #expect(book.all.view == nil && book.all.lost && !book.busy)
    }

    // With the answer lost

    @Test("after silence, a server that failed or an answer that can't be read, nothing is said until what is there came", arguments: [silence, broken, nil])
    func unknown(_ why: No?) async throws {
        try await open()
        let told = Told(), asked = try asks()
        Task { [book] in told.end = await book.free(asked) }
        if let why { try await server.fail(2, why) } else { try await server.say(2, #""ok""#) }
        #expect(told.end == nil && server.sent.count == 3 && server.sent[2] == "attachmentRoom" && book.busy)
        try await server.say(3, report(used: "2700", people: "[\(leo)]"))
        #expect(told.kind == "done 2000 2" && book.all.view?.used == 2700 && !book.busy)
    }

    @Test("what is there says how it ended", arguments: [
        ("the person has nothing else there", false, report(used: "2700", people: "[\(anaLeft)]"), "done 2000 2"),
        ("nor anywhere", false, report(used: "2700", people: "[]"), "done 2000 2"),
        ("nothing else there, and others sent more", false, report(used: "9000", people: "[\(anaLeft),\(leoMost)]"), "done 2000 2"),
        ("the team has nothing", true, report(used: "4000", team: #"{"used":0}"#), "done 700 5"),
        ("the same files are there", false, report(used: "4600", until: "1798000999999"), "kept"),
        ("the team's are there", true, report(used: "4600"), "kept"),
        ("there are others, of before or not", false, report(used: "2800", people: "[\(anaOthers)]"), "failed"),
        ("there are some, and not theirs to free now", false, report(used: "4600", people: "[\(anaNotTheirs)]"), "failed"),
        ("they count for the team now", false, report(used: "4600", people: "[\(anaLeft)]", team: #"{"used":2700,"part":\#(part(7, 2700, "82"))}"#), "failed"),
        ("they are where whoever asked reads now", false, report(used: "4600", people: "[\(anaSeen)]"), "failed"),
        ("they count for someone now", true, report(people: "[\(ana()),\(bia),\(leoMore)]", team: #"{"used":0}"#), "failed"),
    ] as [(String, Bool, String, String)])
    func settled(_ what: String, _ team: Bool, _ now: String, _ kind: String) async throws {
        try await open()
        let told = try await lose(asks(team: team))
        try await server.say(3, now)
        #expect(told.kind == kind, "\(what)")
    }

    @Test("when that can't be read either, nobody knows")
    func unsettled() async throws {
        try await open()
        let told = try await lose(asks())
        try await server.fail(3, silence)
        #expect(told.kind == "failed" && book.all.view == nil && book.all.lost && !book.busy)
    }

    @Test("what was read before it was lost says nothing of it")
    func readBefore() async throws {
        try await open()
        book.all.read()
        _ = try await server.nth(2)
        let told = try await lose(asks())
        try await server.say(2, report())
        #expect(told.end == nil && server.asked.count == 4)
        try await server.say(4, report(used: "2700", people: "[\(leo)]"))
        #expect(told.kind == "done 2000 2")
    }

    @Test("it is read also with its screen closed, before or meanwhile, and nothing of it stays")
    func lostClosed() async throws {
        try await open()
        let before = try asks()
        book.all.hide()
        let first = try await lose(before)
        try await server.say(3, report())
        #expect(first.kind == "kept" && book.all.view == nil && !book.busy)
        book.all.show()
        try await server.say(4, report())
        let other = try await lose(asks())
        book.all.hide()
        try await server.say(6, report(used: "2700", people: "[\(leo)]"))
        #expect(other.kind == "done 2000 2" && book.all.view == nil && !book.busy)
    }

    @Test("with the role gone while it is read, nobody is told")
    func lostRole() async throws {
        try await open()
        let told = try await lose(asks())
        server.isAdmin = false
        book.doubt()
        try await server.say(3, report())
        #expect(told.kind == "stale" && book.all.view == nil && !book.busy)
    }

    @Test("signed out while it is read, nobody is told")
    func lostAndLeft() async throws {
        try await open()
        let told = try await lose(asks())
        book.left()
        try await server.say(3, report())
        #expect(told.kind == "stale" && book.all.view == nil && !book.busy)
    }

    @Test("a question open as the role goes frees nothing, also once it is back")
    func roleGone() async throws {
        try await open()
        let before = try asks()
        #expect(book.stands(before))
        server.isAdmin = false
        book.doubt()
        #expect(!book.stands(before))
        #expect(await isBusy(before))
        server.isAdmin = true
        book.doubt()
        _ = try await server.nth(2)
        #expect(!book.stands(before))
        #expect(await isBusy(before))
        #expect(!server.sent.contains("releaseAttachmentRoom"))
        server.close(2)
    }

    @Test("a question open as the person signs out is of no one who comes next")
    func nextPerson() async throws {
        try await open()
        let before = try asks()
        book.left()
        #expect(!book.stands(before))
        #expect(await isBusy(before))
    }

    @Test("signed out meanwhile, nobody is told, and who comes next may free")
    func stale() async throws {
        try await open()
        let tap = try await free(asks())
        book.left()
        book.doubt()
        try await server.say(3, report())
        #expect(!book.busy)
        let next = try await free(asks(team: true))
        try await server.say(2, #"{"bytes":2000,"files":2}"#)
        if case .stale = await tap.value {} else { Issue.record("someone was told") }
        #expect(book.busy)
        try await server.say(4, #"{"bytes":700,"files":5}"#)
        #expect(gone(await next.value) == [700, 5])
        _ = try await server.nth(5)
        server.close(5)
    }

    @Test("with its screen closed it still ends, and is told")
    func closed() async throws {
        try await open()
        let before = try asks()
        book.all.hide()
        let tap = try await free(before)
        try await server.say(2, #"{"bytes":0,"files":0}"#)
        #expect(gone(await tap.value) == [0, 0])
        await server.settle()
        #expect(!book.busy && server.asked.count == 2)
    }
}

/// The same cases as the last ones of Android's FileRoom.test.ts.
@Suite("That the team's room for files is nearly full")
struct NearRoomTests {
    static func near(_ since: Int, used: Int = 850, limit: Int = 1000) -> String { #"{"limit":\#(limit),"used":\#(used),"since":\#(since)}"# }
    static func inbox(_ room: String?, limits: String = "[]") throws -> Inbox {
        try read(Inbox.self, #"{"approvals":[],"questions":[{"id":"q1","agentId":"a","text":"Which?","state":"open"}],"limits":\#(limits)\#(room.map { #","fileRoom":\#($0)"# } ?? "")}"#)
    }
    private func open(_ since: Int) throws -> InboxBook {
        var b = InboxBook()
        b.asking()
        b.opened(try Self.inbox(Self.near(since)), now: 0)
        return b
    }
    private func dismiss(_ b: inout InboxBook) throws { b.dismissed(try #require(b.shown?.fileRoom)) }

    @Test("comes whole: how much there is, how much is gone, and since when")
    func whole() throws {
        let room = try #require(try Self.inbox(Self.near(5)).fileRoom)
        #expect(room.limit == 1000 && room.used == 850 && room.since == 5)
    }

    @Test("with none, or with what can't be read, it isn't near, and the questions stay",
          arguments: [nil, "null", #""full""#, #"{"used":1,"since":5}"#, NearRoomTests.near(5, limit: 0), #"{"limit":1000,"used":850}"#])
    func nothing(_ room: String?) throws {
        let its = try Self.inbox(room)
        #expect(its.fileRoom == nil && its.questions.map(\.id) == ["q1"])
    }

    @Test("among all that waits it is one card, the last, and counts as one")
    func card() throws {
        let its = try Self.inbox(Self.near(5), limits: #"[{"of":"installation","limit":9,"used":8}]"#)
        let needs = Need.all(asked: its.questions, proposals: [], documents: [], wiki: nil, limits: its.limits, room: its.fileRoom)
        #expect(needs.map(\.id) == ["kq1", "l", "r"] && Need.count(needs) == 3)
    }

    @Test("dismissed from here, it leaves at once, and no answer from before brings it back")
    func dismissed() throws {
        var b = try open(5)
        let old = b.ask() ?? -1
        try dismiss(&b)
        #expect(b.shown?.fileRoom == nil && b.shown?.questions.count == 1)
        _ = b.ended(old, try Self.inbox(Self.near(5)), now: 0, live: true)
        b.told(try Self.inbox(Self.near(5, used: 900)), now: 0)
        #expect(b.shown?.fileRoom == nil)
    }

    @Test("there is room again, and then there isn't: that is another one")
    func another() throws {
        var b = try open(5)
        try dismiss(&b)
        b.told(try Self.inbox(Self.near(6)), now: 0)
        #expect(b.shown?.fileRoom?.since == 6)
    }

    @Test("says nothing of the next session")
    func nextSession() throws {
        var b = try open(5)
        try dismiss(&b)
        b.left()
        b.asking()
        b.opened(try Self.inbox(Self.near(5)), now: 0)
        #expect(b.shown?.fileRoom?.since == 5)
    }
}
