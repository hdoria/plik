import Foundation
import Testing
@testable import TucanoCore

/// The month's limits on AI use that are near, for whoever runs the installation. Android's app has the same cases (NearLimits.test.ts).
@Suite("The limits on AI use that are near")
struct NearLimitsTests {
    static let ofAgent = #"{"of":"agent","id":"a","name":"Ana","limit":1000,"used":850}"#
    static let ofPerson = #"{"of":"person","id":"p","name":"Bia","limit":1000,"used":300,"short":true}"#
    static let ofAll = #"{"of":"installation","limit":9000000,"used":12000000}"#

    static func inbox(_ limits: String?) throws -> Inbox {
        let json = #"{"approvals":[],"questions":[{"id":"q1","agentId":"a","text":"Which?","state":"open"}]\#(limits.map { #","limits":\#($0)"# } ?? "")}"#
        return try JSONDecoder().decode(Inbox.self, from: Data(json.utf8))
    }
    static func near(_ limits: String...) throws -> Inbox { try inbox("[\(limits.joined(separator: ","))]") }
    static func names(_ b: InboxBook) -> [String]? { b.shown?.limits.map { $0.name.isEmpty ? "all" : $0.name } }

    @Test("come whole: whose, how much is gone, and whether a call didn't fit")
    func whole() throws {
        let all = try Self.near(Self.ofAgent, Self.ofPerson, Self.ofAll).limits
        #expect(all.map(\.of) == [.agent, .person, .installation] && all.map(\.owner) == ["a", "p", ""] && all.map(\.name) == ["Ana", "Bia", ""])
        #expect(all.map(\.limit) == [1000, 1000, 9_000_000] && all.map(\.used) == [850, 300, 12_000_000])
        #expect(all.map(\.short) == [false, true, false] && all.map(\.percent) == [85, 30, 100])
    }

    @Test("with none, or with what can't be read, none is near, and the questions stay", arguments: [nil, "[]", #""many""#, "null"])
    func nothing(_ limits: String?) throws {
        let read = try Self.inbox(limits)
        #expect(read.limits.isEmpty && read.questions.map(\.id) == ["q1"])
    }

    @Test("one that can't be read is left out, and the others stay")
    func unreadable() throws {
        let read = try Self.near(
            #"{"of":"agent","id":"a","name":"Ana","limit":1000}"#, #"{"of":"person","id":"p","limit":1000,"used":1}"#,
            #"{"of":"team","id":"a","name":"Ana","limit":1000,"used":1}"#, #"{"of":"agent","id":"a","name":"Ana","limit":0,"used":1}"#,
            #"{"of":"agent","id":"a","name":"Ana","limit":"9","used":1}"#, #""x""#, Self.ofAll)
        #expect(read.limits.map(\.of) == [.installation])
    }

    @Test("another number is another limit, and so is another one's")
    func ids() throws {
        let of = { (kind: String, id: String, limit: Int, used: Int) in #"{"of":"\#(kind)","id":"\#(id)","name":"Ana","limit":\#(limit),"used":\#(used)}"# }
        let ids = try Self.near(of("agent", "a", 1000, 1), of("agent", "a", 2000, 1), of("agent", "b", 1000, 1), of("person", "a", 1000, 1), Self.ofAll).limits.map(\.id)
        #expect(Set(ids).count == 5)
        #expect(try Self.near(of("agent", "a", 1000, 990)).limits[0].id == ids[0])
    }

    @Test("among all that waits they are one card, after the rest, and each one counts")
    func card() throws {
        let read = try Self.near(Self.ofAgent, Self.ofPerson, Self.ofAll)
        let needs = Need.all(asked: read.questions, proposals: [], documents: [], wiki: nil, limits: read.limits, room: nil)
        #expect(needs.map(\.id) == ["kq1", "l"] && Need.count(needs) == 4)
        let without = Need.all(asked: read.questions, proposals: [], documents: [], wiki: nil, limits: [], room: nil)
        #expect(without.map(\.id) == ["kq1"] && Need.count(without) == 1)
    }

    // One dismissed from here

    private func open() throws -> InboxBook {
        var b = InboxBook()
        b.asking()
        b.opened(try Self.near(Self.ofAgent, Self.ofPerson), now: 0)
        return b
    }
    private func dismissFirst(_ b: inout InboxBook) throws { b.dismissed(try #require(b.shown?.limits.first)) }

    @Test("leaves at once, and no answer from before that brings it back, whatever way it comes")
    func dismissed() throws {
        var b = try open()
        let old = b.ask() ?? -1
        try dismissFirst(&b)
        #expect(Self.names(b) == ["Bia"])
        #expect(b.ended(old, try Self.near(Self.ofAgent, Self.ofPerson), now: 0, live: true) == .again)
        #expect(Self.names(b) == ["Bia"])
        b.told(try Self.near(Self.ofAgent, Self.ofPerson), now: 0)
        #expect(Self.names(b) == ["Bia"])
        b.asking()
        b.opened(try Self.near(Self.ofAgent, Self.ofPerson, Self.ofAll), now: 0)
        #expect(Self.names(b) == ["Bia", "all"])
    }

    @Test("the same limit is near again next month: a read asked for after it shows it")
    func nextMonth() throws {
        var b = try open()
        try dismissFirst(&b)
        let first = b.ask() ?? -1
        _ = b.ended(first, try Self.near(Self.ofPerson), now: 0, live: true)
        #expect(Self.names(b) == ["Bia"])
        let second = b.ask() ?? -1
        _ = b.ended(second, try Self.near(Self.ofAgent, Self.ofPerson), now: 0, live: true)
        #expect(Self.names(b) == ["Ana", "Bia"])
    }

    @Test("says nothing of the next session")
    func nextSession() throws {
        var b = try open()
        try dismissFirst(&b)
        b.left()
        b.asking()
        b.opened(try Self.near(Self.ofAgent), now: 0)
        #expect(Self.names(b) == ["Ana"])
    }
}

/// The app's own code has no tests here, so they read it: who sees a limit, and when what is here of one goes.
@Suite("The limits on AI use, in the app")
struct LimitsAppTests {
    private func source(_ name: String) throws -> String {
        try String(contentsOf: URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../Tucano/\(name)").standardizedFileURL, encoding: .utf8)
    }
    /// These, one after the other.
    private func inOrder(_ text: String, _ parts: String...) -> Bool {
        var rest = text[...]
        for part in parts {
            guard let found = rest.range(of: part) else { return false }
            rest = rest[found.upperBound...]
        }
        return true
    }

    @Test("the Store tells them of the sign-out, the line, the people and the news")
    func told() throws {
        let store = try source("Store.swift")
        #expect(inOrder(store, "var phase", "didSet", "aiLimits.left()", "conversations = []"))
        #expect(inOrder(store, "you = snap.you", "aiLimits.doubt()", "showInbox()"))
        #expect(inOrder(store, "case .people(", "aiLimits.doubt()", "case .personPicture("))
        #expect(inOrder(store, "case .ai:", "aiLimits.news()", "case .connections:"))
    }

    @Test("the ones that are near are for who runs the installation, and one is gone only once the server took it")
    func near() throws {
        let store = try source("Store.swift")
        #expect(store.contains(#"var nearLimits: [NearLimit] { isAdmin && serves("dismissAiLimit") ? inbox?.limits ?? [] : [] }"#))
        #expect(store.contains("wiki: inbox?.wiki, limits: nearLimits, room: nearRoom)"))
        #expect(inOrder(store, "func dismiss(_ near: NearLimit)", #"guard try await inSession({ visit }, { try await request("dismissAiLimit", params) }) else { return false }"#, "throw error", "inboxBook.dismissed(near)", "showInbox()"))
    }

    @Test("the way to a change is only on the screen of who may make one, and closes with the role")
    func screens() throws {
        let limits = try source("AiLimits.swift"), people = try source("People.swift")
        #expect(limits.contains("if store.aiLimits.changes && !agent.archived {"))
        #expect(limits.contains("if edits && limits.changes {"))
        #expect(inOrder(limits, "private struct LimitCard", "if store.aiLimits.changes {", "Mudar limite"))
        #expect(limits.contains(".onChange(of: store.aiLimits.changes, initial: true) { if !$1 { dismiss() } }"))
        #expect(people.contains(#"if store.aiLimits.changes { Button("Limite de IA", systemImage: "chart.bar") { limiting = true } }"#))
        #expect(people.contains("AiLimitSheet(whose: LimitWhose(.person, person.id), name: person.name)"))
    }

    @Test("a person's opens their limit over the screen it is on, which keeps it once the card is gone")
    func opensTheirs() throws {
        let limits = try source("AiLimits.swift"), today = try source("Today.swift")
        #expect(limits.contains("if near.of == .person, store.aiLimits.changes, let person = store.people.first(where: { $0.id == near.owner }) { openPerson(person) } else { store.go(place(near)) }"))
        #expect(inOrder(limits, "struct NearRow", "Button(action: open) {", "struct LimitsNearCard", "NearRow(", "open: { open(near) }"))
        #expect(inOrder(limits, "struct PersonLimitSheet", "let here = store.people.first { $0.id == person.id }", "AiLimitSheet(whose: LimitWhose(.person, person.id), name: here?.name ?? person.name)", ".onChange(of: here == nil, initial: true) { if $1 { dismiss() } }"))
        for (screen, card) in [("TodayScreen", "LimitsNearCard(limits: all, among: among) { limiting = $0 }"), ("InboxScreen", "LimitsNearCard(limits: store.nearLimits, among: overLimits) { limiting = $0 }")] {
            let body = try #require(today.components(separatedBy: "struct \(screen): View {").last?.components(separatedBy: "\n}\n").first)
            #expect(body.contains("@State private var limiting: Person?") && body.contains(card) && body.contains(".sheet(item: $limiting) { PersonLimitSheet(person: $0) }"), "\(screen)")
        }
    }
}
