import Foundation
import Testing
@testable import TucanoCore

/// A wiki that keeps a receipt of what each id saved, as PostgreSQL's does, or one from before them.
@MainActor
private final class Wiki: WikiServer {
    struct Failure: CodedFailure, Equatable {
        let why: String
        var code: String?
        var offline: Bool { why == "offline" }
    }
    enum Fate { case lost, refused, failed }
    private(set) var calls: [ServerCall] = []
    var sources: [String] = []
    var knowsIds = true
    /// What becomes of the next ones, in order: saved with the answer lost, or refused with nothing saved.
    var next: [Fate] = []
    private var receipts: [JSON: (content: ServerCall, made: String)] = [:]
    private var made = 0

    var ids: [JSON?] { calls.map { $0.params["clientId"] } }

    func request(_ call: ServerCall) async throws -> JSON? {
        calls.append(call)
        await Task.yield()
        let fate = next.isEmpty ? nil : next.removeFirst()
        if fate == .refused { throw Failure(why: "no room") }
        let id = call.params["clientId"] ?? .null
        let content = ServerCall(call.method, call.params.filter { $0.key != "clientId" })
        if knowsIds, let before = receipts[id] {
            if before.content != content { throw Failure(why: "another content", code: "conflict") }
            if !sources.contains(before.made) { throw Failure(why: "gone", code: "not-found") }
        } else {
            made += 1
            sources.append("source-\(made)")
            receipts[id] = (content, "source-\(made)")
        }
        if fate == .lost { throw Failure(why: "offline") }
        if fate == .failed { throw Failure(why: "it broke", code: "failed") }
        return .object([:])
    }
}

/// One to give the wiki, and another that isn't it.
struct WikiSourcePair: Sendable {
    let one: ServerCall
    let other: ServerCall
    static let all = [
        WikiSourcePair(one: .wikiAddNote("Closed", title: "Hours"), other: .wikiAddNote("Closed today", title: "Hours")),
        WikiSourcePair(one: .wikiAddNote("Closed", title: "Hours"), other: .wikiAddNote("Closed", title: "Days")),
        WikiSourcePair(one: .wikiAddLink("https://example.com/a"), other: .wikiAddLink("https://example.com/b")),
        WikiSourcePair(one: .wikiAddFile("a.txt", Data("Hi".utf8)), other: .wikiAddFile("a.txt", Data("Ho".utf8))),
        WikiSourcePair(one: .wikiAddFile("a.txt", Data("Hi".utf8)), other: .wikiAddFile("b.txt", Data("Hi".utf8))),
    ]
}

@MainActor
struct WikiSourceDeskTests {
    private let wiki = Wiki()
    private let desk: WikiSourceDesk

    init() { desk = WikiSourceDesk(wiki) }

    private func fails(_ call: ServerCall) async { await #expect(throws: Wiki.Failure.self) { try await desk.add(call) } }

    @Test func eachGoesWithWhatItIsAndAnIdOfItsOwn() async throws {
        let calls: [ServerCall] = [.wikiAddNote("Closed", title: ""), .wikiAddNote("Closed", title: "Hours"), .wikiAddLink("https://example.com"), .wikiAddFile("a.txt", Data("Hi".utf8))]
        for call in calls { try await desk.add(call) }
        #expect(wiki.calls.map(\.method) == calls.map(\.method))
        #expect(wiki.calls.map { $0.params.filter { $0.key != "clientId" } } == calls.map(\.params))
        #expect(Set(wiki.ids).count == 4 && !wiki.ids.contains(nil))
    }

    @Test(arguments: WikiSourcePair.all) func isOneSourceWhenItIsSentAgainAfterALostAnswer(_ pair: WikiSourcePair) async throws {
        for fate in [Wiki.Fate.lost, .failed] {
            wiki.sources = []
            // A no to the second try says nothing of the first.
            wiki.next = [fate, .refused, .lost]
            for _ in 0..<3 { await fails(pair.one) }
            try await desk.add(pair.one)
            #expect(wiki.sources.count == 1)
            #expect(Set(wiki.ids.suffix(4)).count == 1)
        }
    }

    @Test(arguments: WikiSourcePair.all) func isOneSourceWhenItIsSentTwiceAtTheSameTime(_ pair: WikiSourcePair) async throws {
        async let first: Void = desk.add(pair.one)
        async let second: Void = desk.add(pair.one)
        _ = try await (first, second)
        #expect(wiki.sources == ["source-1"])
    }

    @Test(arguments: WikiSourcePair.all) func isAnotherWithOtherContentAndTheFirstAgainWhenItIsPutBack(_ pair: WikiSourcePair) async throws {
        wiki.next = [.lost, .lost]
        await fails(pair.one)
        await fails(pair.other)
        try await desk.add(pair.one)
        try await desk.add(pair.other)
        #expect(wiki.ids[0] != wiki.ids[1])
        #expect(wiki.ids[0] == wiki.ids[2] && wiki.ids[1] == wiki.ids[3])
        #expect(wiki.sources == ["source-1", "source-2"])
    }

    @Test(arguments: WikiSourcePair.all) func isAnotherWhenItIsSavedAgainOnPurpose(_ pair: WikiSourcePair) async throws {
        try await desk.add(pair.one)
        try await desk.add(pair.one)
        #expect(wiki.sources == ["source-1", "source-2"])
    }

    @Test(arguments: WikiSourcePair.all) func isNotSavedAgainOnceItWasRemovedUntilItIsSentOnceMore(_ pair: WikiSourcePair) async throws {
        wiki.next = [.lost]
        await fails(pair.one)
        wiki.sources = []
        await #expect(throws: Wiki.Failure(why: "gone", code: "not-found")) { try await desk.add(pair.one) }
        #expect(wiki.sources.isEmpty)
        try await desk.add(pair.one)
        #expect(wiki.sources == ["source-2"])
    }

    @Test(arguments: WikiSourcePair.all) func isSavedByAServerThatDoesNotKnowTheId(_ pair: WikiSourcePair) async throws {
        wiki.knowsIds = false
        wiki.next = [.lost]
        await fails(pair.one)
        try await desk.add(pair.one)
        #expect(wiki.sources == ["source-1", "source-2"])
    }

    @Test(arguments: WikiSourcePair.all) func leavesNothingWithWhoSignedOut(_ pair: WikiSourcePair) async throws {
        wiki.next = [.lost]
        await fails(pair.one)
        desk.left()
        try await desk.add(pair.one)
        #expect(Set(wiki.ids).count == 2)
    }
}
