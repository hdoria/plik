import Foundation
import Testing
@testable import TucanoCore

@MainActor
struct OwnMemoryDeskTests {
    private let server = ReceiptServer()
    private let desk: OwnMemoryDesk

    init() { desk = OwnMemoryDesk(server) }

    private func fails(_ text: String) async { await #expect(throws: ReceiptServer.Failure.self) { try await desk.add(text) } }

    @Test func goesAsItWasWrittenWithAnIdOfItsOwn() async throws {
        try await desk.add(" Prefers short answers ")
        try await desk.add("Works in the mornings")
        #expect(server.calls.map(\.method) == ["addMemory", "addMemory"])
        #expect(server.calls.map { $0.params.filter { $0.key != "clientId" } } == [
            ["scope": .string("me"), "text": .string(" Prefers short answers ")], ["scope": .string("me"), "text": .string("Works in the mornings")],
        ])
        #expect(Set(server.ids).count == 2 && !server.ids.contains(nil))
    }

    @Test func isOneWhenItIsSentAgainAfterALostAnswer() async throws {
        for fate in [ReceiptServer.Fate.lost, .failed] {
            server.made = []
            // A no to the second try says nothing of the first.
            server.next = [fate, .refused, .lost]
            for _ in 0..<3 { await fails("Short") }
            try await desk.add("Short")
            #expect(server.made.count == 1)
            #expect(Set(server.ids.suffix(4)).count == 1)
        }
    }

    @Test func isTheSameWithOtherSpacesAroundItAndAnotherWithOtherWords() async {
        server.next = [.lost, .lost, .lost]
        for text in ["Short", "Short \n", "Long"] { await fails(text) }
        #expect(server.ids[0] == server.ids[1] && server.ids[0] != server.ids[2])
    }

    @Test func isAnotherWhenItIsWrittenAgainOnPurpose() async throws {
        try await desk.add("Short")
        try await desk.add("Short")
        #expect(server.made == ["item-1", "item-2"])
    }

    @Test func isNotMadeAgainOnceItWasDeletedUntilItIsSentOnceMore() async throws {
        server.next = [.lost]
        await fails("Short")
        server.made = []
        await #expect(throws: ReceiptServer.Failure(why: "gone", code: "not-found")) { try await desk.add("Short") }
        #expect(server.made.isEmpty)
        try await desk.add("Short")
        #expect(server.made == ["item-2"])
    }

    @Test func isMadeByAServerThatDoesNotKnowTheId() async throws {
        server.knowsIds = false
        server.next = [.lost]
        await fails("Short")
        try await desk.add("Short")
        #expect(server.made == ["item-1", "item-2"])
    }

    @Test func leavesNothingWithWhoSignedOut() async throws {
        server.next = [.lost]
        await fails("Short")
        desk.left()
        try await desk.add("Short")
        #expect(Set(server.ids).count == 2)
    }

    @Test func isOneRequestWhenItIsSentTwiceAtTheSameTime() async throws {
        async let first: Void = desk.add("Short")
        async let second: Void = desk.add("Short")
        _ = try await (first, second)
        #expect(server.calls.count == 1)
        try await desk.add("Short")
        #expect(server.made == ["item-1", "item-2"])
    }
}
