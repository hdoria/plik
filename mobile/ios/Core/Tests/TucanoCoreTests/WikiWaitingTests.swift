import Foundation
import Testing
@testable import TucanoCore

/// The changes proposed to the wiki, for whoever decides them. Android's app has the same cases (WikiWaiting.test.ts).
@Suite("The changes of the wiki that wait")
struct WikiWaitingTests {
    static let question = #"{"id":"q1","agentId":"a","text":"Which?","state":"open"}"#
    static let second = #"{"id":"w2","at":20,"pages":["Address"],"conflict":true}"#
    static let newest = #"[{"id":"w3","at":30,"pages":["Prices","Hours","Team"],"more":2,"source":"Minutes of May"},\#(second)]"#

    static func read<T: Decodable>(_ type: T.Type, _ text: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(text.utf8))
    }
    static func inbox(_ wiki: String? = nil) throws -> Inbox {
        try read(Inbox.self, #"{"approvals":[],"questions":[\#(question)]\#(wiki.map { #","wiki":\#($0)"# } ?? "")}"#)
    }
    static func change(_ id: String, _ state: String, _ at: Int = 1) throws -> WikiChange {
        try read(WikiChange.self, #"{"id":"\#(id)","state":"\#(state)","at":\#(at)}"#)
    }

    // What the server says of them

    @Test("comes whole: how many wait, the newest ones and how many are only in the wiki")
    func whole() throws {
        let wiki = try #require(Self.inbox(#"{"total":7,"newest":\#(Self.newest)}"#).wiki)
        #expect(wiki.total == 7 && wiki.others == 5)
        let (first, last) = (wiki.newest[0], wiki.newest[1])
        #expect(wiki.newest.map(\.id) == ["w3", "w2"] && wiki.newest.map(\.at) == [30, 20])
        #expect(first.pages == ["Prices", "Hours", "Team"] && first.more == 2 && first.source == "Minutes of May" && !first.conflict)
        #expect(last.pages == ["Address"] && last.more == 0 && last.source == nil && last.conflict)
    }

    @Test("with none, or with what can’t be read, nothing of the wiki waits, and the questions stay",
          arguments: [nil, #"{"total":0,"newest":[]}"#, "{}", #""many""#, "[1]", "null"])
    func nothing(wiki: String?) throws {
        let read = try Self.inbox(wiki)
        #expect(read.wiki == nil && read.questions.map(\.id) == ["q1"])
    }

    @Test("one that can’t be read is left out of the list and stays in the number")
    func unreadable() throws {
        let wiki = try #require(Self.inbox(#"{"total":3,"newest":[{"at":5},"w9",\#(Self.second)]}"#).wiki)
        #expect(wiki.newest.map(\.id) == ["w2"] && wiki.total == 3 && wiki.others == 2)
    }

    @Test("a number smaller than the list, or none, is the list’s", arguments: [#""total":1,"#, ""])
    func smaller(total: String) throws {
        let wiki = try #require(Self.inbox(#"{\#(total)"newest":\#(Self.newest)}"#).wiki)
        #expect(wiki.total == 2 && wiki.others == 0)
    }

    // Among all that waits

    static func needs(_ wiki: WaitingWiki?) throws -> [Need] {
        let asked = try [read(Question.self, question), read(Question.self, question.replacingOccurrences(of: "q1", with: "q2"))]
        let reply = #"{"id":"r","agentId":"a","conversationId":"c","status":"done","proposal":{"id":"p","tool":"remember","status":"pending","createdAt":1,"expiresAt":9,"text":"x"}}"#
        let document = #"{"doc":{"id":"d1","name":"Plan","version":1},"folderPath":[]}"#
        return try Need.all(asked: asked, proposals: [read(AgentReply.self, reply)], documents: [read(WaitingDocument.self, document)], wiki: wiki, limits: [], room: nil)
    }

    @Test("they are one card, after every question, however many they are, and each one counts")
    func one() throws {
        let needs = try Self.needs(Self.inbox(#"{"total":20,"newest":\#(Self.newest)}"#).wiki)
        #expect(needs.map(\.id) == ["kq1", "kq2", "mr", "dd1", "w"])
        #expect(Need.count(needs) == 24)
    }

    @Test("without them, nothing is added")
    func without() throws {
        let needs = try Self.needs(nil)
        #expect(needs.map(\.id) == ["kq1", "kq2", "mr", "dd1"] && Need.count(needs) == 4)
    }

    // Who may no longer decide them

    static func two() throws -> Inbox { try inbox(#"{"total":2,"newest":\#(newest)}"#) }

    @Test("sees none from when the access changed, not even with an answer from before")
    func withdrawn() throws {
        var b = try InboxBookTests.open(Self.two())
        let old = try InboxBookTests.ask(&b)
        b.withdraw()
        #expect(b.shown != nil && b.shown?.wiki == nil)
        _ = try b.ended(old, Self.two(), now: 0, live: true)
        #expect(b.shown != nil && b.shown?.wiki == nil)
        _ = try InboxBookTests.read(&b, Self.inbox())
        #expect(b.shown?.wiki == nil && b.shown?.questions.count == 1)
    }

    @Test("sees none after signing out, not even with an answer from before")
    func left() throws {
        var b = try InboxBookTests.open(Self.two())
        let old = try InboxBookTests.ask(&b)
        b.left()
        _ = try b.ended(old, Self.two(), now: 0, live: true)
        #expect(b.shown == nil)
    }

    @Test("still sees them when a question leaves")
    func dismissed() throws {
        var b = try InboxBookTests.open(Self.two())
        b.dismissed("q1")
        #expect(b.shown?.questions == [] && b.shown?.wiki?.total == 2)
    }

    // A change

    @Test("waits until somebody decides it, also when a page changed since")
    func waits() throws {
        for state in ["pending", "conflict"] { #expect(try WikiChange.stillWaiting(Self.change("w1", state))?.id == "w1") }
        for state in ["applied", "refused", "undone"] { #expect(try WikiChange.stillWaiting(Self.change("w1", state)) == nil) }
        #expect(WikiChange.stillWaiting(nil) == nil)
    }

    @Test("is listed with all that wait, the newest first, and once when it went from a list to the other")
    func listed() throws {
        let all = try WikiChange.waiting(
            [Self.change("a", "pending", 1), Self.change("b", "pending", 3)],
            [Self.change("c", "conflict", 2), Self.change("b", "conflict", 3)]
        )
        #expect(all.map(\.id) == ["b", "c", "a"] && all.map(\.state) == ["conflict", "conflict", "pending"])
    }

    static let decided: [(String, String, [WikiDecision])] = [
        ("pending", "pending", [.apply, .refuse]),
        ("conflict", "pending", [.refuse]),
        ("conflict", "conflict", [.redo]),
        ("applied", "applied", [.undo]),
        ("applied", "pending", []),
        ("refused", "pending", []),
        ("undone", "pending", []),
    ]

    @Test("is for who administers to decide, by the list it is in, and for nobody else", arguments: decided)
    func decisions(state: String, list: String, may: [WikiDecision]) throws {
        let change = try Self.change("w1", state)
        #expect(change.decisions(admin: true, in: list) == may)
        #expect(change.decisions(admin: false, in: list) == [])
    }

    @Test("on its own screen, is decided as among the ones that wait", arguments: ["pending", "conflict", "applied"])
    func alone(state: String) throws {
        let change = try Self.change("w1", state)
        #expect(change.decisions(admin: true) == change.decisions(admin: true, in: "pending"))
    }
}
