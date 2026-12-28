import Foundation
import Testing
@testable import TucanoCore

/// Something to give the wiki.
enum Given: Sendable {
    case source(ServerCall)
    case message(String, String)
    var call: ServerCall {
        switch self {
        case .source(let call): call
        case .message(let id, _): .wikiKeepMessage(id)
        }
    }
}

/// One to give the wiki, and another that isn't it.
struct WikiSourcePair: Sendable {
    let one: Given
    let other: Given
    static let all = [
        WikiSourcePair(one: .source(.wikiAddNote("Closed", title: "Hours")), other: .source(.wikiAddNote("Closed today", title: "Hours"))),
        WikiSourcePair(one: .source(.wikiAddNote("Closed", title: "Hours")), other: .source(.wikiAddNote("Closed", title: "Days"))),
        WikiSourcePair(one: .source(.wikiAddLink("https://example.com/a")), other: .source(.wikiAddLink("https://example.com/b"))),
        WikiSourcePair(one: .source(.wikiAddFile("a.txt", Data("Hi".utf8))), other: .source(.wikiAddFile("a.txt", Data("Ho".utf8)))),
        WikiSourcePair(one: .source(.wikiAddFile("a.txt", Data("Hi".utf8))), other: .source(.wikiAddFile("b.txt", Data("Hi".utf8)))),
        WikiSourcePair(one: .message("m1", "Closed"), other: .message("m2", "Closed")),
        // Edited since.
        WikiSourcePair(one: .message("m1", "Closed"), other: .message("m1", "Closed today")),
    ]
}

@MainActor
struct WikiSourceDeskTests {
    private let wiki = ReceiptServer()
    private let desk: WikiSourceDesk

    init() { desk = WikiSourceDesk(wiki) }

    private func give(_ given: Given) async throws {
        switch given {
        case .source(let call): try await desk.add(call)
        case .message(let id, let text): try await desk.keep(id, text: text)
        }
    }
    private func fails(_ given: Given) async { await #expect(throws: ReceiptServer.Failure.self) { try await give(given) } }

    @Test func eachGoesWithWhatItIsAndAnIdOfItsOwn() async throws {
        let given: [Given] = [
            .source(.wikiAddNote("Closed", title: "")), .source(.wikiAddNote("Closed", title: "Hours")), .source(.wikiAddLink("https://example.com")),
            .source(.wikiAddFile("a.txt", Data("Hi".utf8))), .message("m1", "Closed"),
        ]
        for one in given { try await give(one) }
        let calls = given.map(\.call)
        #expect(wiki.calls.map(\.method) == calls.map(\.method))
        #expect(wiki.calls.map { $0.params.filter { $0.key != "clientId" } } == calls.map(\.params))
        #expect(Set(wiki.ids).count == 5 && !wiki.ids.contains(nil))
    }

    @Test(arguments: WikiSourcePair.all) func isOneSourceWhenItIsSentAgainAfterALostAnswer(_ pair: WikiSourcePair) async throws {
        for fate in [ReceiptServer.Fate.lost, .failed] {
            wiki.made = []
            // A no to the second try says nothing of the first.
            wiki.next = [fate, .refused, .lost]
            for _ in 0..<3 { await fails(pair.one) }
            try await give(pair.one)
            #expect(wiki.made.count == 1)
            #expect(Set(wiki.ids.suffix(4)).count == 1)
        }
    }

    private func ended(_ given: Given) async -> ReceiptServer.Failure? {
        do { try await give(given) } catch { return error as? ReceiptServer.Failure }
        return nil
    }

    @Test(arguments: WikiSourcePair.all) func isOneRequestWhenItIsSentTwiceAtTheSameTime(_ pair: WikiSourcePair) async throws {
        async let first: Void = give(pair.one)
        async let second: Void = give(pair.one)
        _ = try await (first, second)
        #expect(wiki.calls.count == 1 && wiki.made == ["item-1"])
        // Once more after that, on purpose.
        try await give(pair.one)
        #expect(wiki.made == ["item-1", "item-2"])
    }

    @Test(arguments: WikiSourcePair.all) func bothHearTheAnswerThatWasLostAndTheNextOneHasItsId(_ pair: WikiSourcePair) async throws {
        for fate in [ReceiptServer.Fate.lost, .refused] {
            let before = wiki.calls.count
            wiki.next = [fate]
            async let first = ended(pair.one)
            async let second = ended(pair.one)
            let heard = await (first, second)
            #expect(heard.0 != nil && heard.0 == heard.1)
            #expect(wiki.calls.count == before + 1)
            try await give(pair.one)
            #expect(wiki.ids[before] == wiki.ids[before + 1])
        }
        #expect(wiki.made == ["item-1", "item-2"])
    }

    @Test(arguments: WikiSourcePair.all) func isNotKeptWaitingByAnotherOnItsWay(_ pair: WikiSourcePair) async throws {
        async let one: Void = give(pair.one)
        async let other: Void = give(pair.other)
        _ = try await (one, other)
        #expect(wiki.made == ["item-1", "item-2"])
    }

    @Test(arguments: WikiSourcePair.all) func theOneOfWhoSignedOutStillOnItsWayIsNotTheOneOfWhoCameIn(_ pair: WikiSourcePair) async throws {
        wiki.holds = true
        async let old = ended(pair.one)
        for _ in 0..<1000 where wiki.calls.count < 1 { await Task.yield() }
        desk.left()
        async let own = ended(pair.one)
        for _ in 0..<1000 where wiki.calls.count < 2 { await Task.yield() }
        wiki.holds = false
        let heard = await (old, own)
        #expect(heard.0 == nil && heard.1 == nil)
        #expect(wiki.made == ["item-1", "item-2"])
        #expect(Set(wiki.ids).count == 2)
    }

    @Test(arguments: WikiSourcePair.all) func isAnotherWithOtherContentAndTheFirstAgainWhenItIsPutBack(_ pair: WikiSourcePair) async throws {
        wiki.next = [.lost, .lost]
        await fails(pair.one)
        await fails(pair.other)
        try await give(pair.one)
        try await give(pair.other)
        #expect(wiki.ids[0] != wiki.ids[1])
        #expect(wiki.ids[0] == wiki.ids[2] && wiki.ids[1] == wiki.ids[3])
        #expect(wiki.made == ["item-1", "item-2"])
    }

    @Test(arguments: WikiSourcePair.all) func isAnotherWhenItIsSavedAgainOnPurpose(_ pair: WikiSourcePair) async throws {
        try await give(pair.one)
        try await give(pair.one)
        #expect(wiki.made == ["item-1", "item-2"])
    }

    @Test(arguments: WikiSourcePair.all) func isNotSavedAgainOnceItWasRemovedUntilItIsSentOnceMore(_ pair: WikiSourcePair) async throws {
        wiki.next = [.lost]
        await fails(pair.one)
        wiki.made = []
        await #expect(throws: ReceiptServer.Failure(why: "gone", code: "not-found")) { try await give(pair.one) }
        #expect(wiki.made.isEmpty)
        try await give(pair.one)
        #expect(wiki.made == ["item-2"])
    }

    @Test(arguments: WikiSourcePair.all) func isSavedByAServerThatDoesNotKnowTheId(_ pair: WikiSourcePair) async throws {
        wiki.knowsIds = false
        wiki.next = [.lost]
        await fails(pair.one)
        try await give(pair.one)
        #expect(wiki.made == ["item-1", "item-2"])
    }

    @Test(arguments: WikiSourcePair.all) func leavesNothingWithWhoSignedOut(_ pair: WikiSourcePair) async throws {
        wiki.next = [.lost]
        await fails(pair.one)
        desk.left()
        try await give(pair.one)
        #expect(Set(wiki.ids).count == 2)
    }
}
