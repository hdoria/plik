import Foundation
import Testing
@testable import TucanoCore

@MainActor
struct AgentDeskTests {
    private let server: ReceiptServer
    private let desk: AgentDesk
    private let asked: [String: JSON]

    init() {
        let server = ReceiptServer()
        self.server = server
        desk = AgentDesk { try await server.request(ServerCall("createAgent", $0))?["id"]?.text ?? "" }
        var f = AgentFields()
        f.name = "Ana"; f.instructions = "Escreva."
        asked = f.creation(handleTyped: false)
    }

    private func loses() async {
        server.next = [.lost]
        await #expect(throws: ReceiptServer.Failure(why: "offline")) { try await desk.make(asked, first: false) }
    }

    @Test func goesAsTheFormHasItWithAnIdOfItsOwn() async throws {
        #expect(try await desk.make(asked, first: false) == "item-1")
        #expect(try await desk.make(asked, first: false) == "item-2")
        #expect(server.calls.map(\.method) == ["createAgent", "createAgent"])
        #expect(server.calls.map { $0.params.filter { $0.key != "clientId" } } == [asked, asked])
        #expect(Set(server.ids).count == 2 && !server.ids.contains(nil))
    }

    @Test func isOneWhenItIsAskedForAgainAfterALostAnswer() async throws {
        for fate in [ReceiptServer.Fate.lost, .failed] {
            // A no to the second try says nothing of the first.
            server.next = [fate, .refused, .lost]
            for _ in 0..<3 { await #expect(throws: ReceiptServer.Failure.self) { try await desk.make(asked, first: false) } }
            #expect(try await desk.make(asked, first: false) == server.made.last)
            #expect(Set(server.ids.suffix(4)).count == 1)
        }
        #expect(server.made.count == 2)
    }

    @Test func isAnotherWithOtherContentAndTheFirstAgainWithTheFormPutBack() async throws {
        await loses()
        #expect(try await desk.make(asked.merging(["role": .string("Redatora")]) { $1 }, first: false) == "item-2")
        #expect(try await desk.make(asked, first: false) == "item-1")
    }

    @Test func isAnotherOnceTheFirstWasFoundOrDeleted() async throws {
        await loses()
        desk.found(asked)
        await loses()
        #expect(Set(server.ids).count == 2)
        server.made = []
        await #expect(throws: ReceiptServer.Failure(why: "gone", code: "not-found")) { try await desk.make(asked, first: false) }
        #expect(try await desk.make(asked, first: false) == "item-3")
    }

    @Test func theFirstOfAllGoesWithoutAnId() async throws {
        _ = try await desk.make(asked, first: true)
        #expect(server.calls.map(\.params) == [asked.merging(["first": .bool(true)]) { $1 }])
    }

    @Test func leavesNothingWithWhoSignedOut() async throws {
        await loses()
        desk.left()
        _ = try await desk.make(asked, first: false)
        #expect(Set(server.ids).count == 2)
    }

    @Test func isOneRequestWhenItIsAskedForTwiceAtTheSameTimeAndBothHearItsId() async throws {
        async let first = desk.make(asked, first: false)
        async let second = desk.make(asked, first: false)
        #expect(try await [first, second] == ["item-1", "item-1"])
        #expect(server.calls.count == 1)
    }
}
