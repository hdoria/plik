import Foundation
import Testing
@testable import TucanoCore

@MainActor
struct HistoryQueryTests {
    private let older = HistoryQuery.older(before: 10, through: "reply")
    private let thread = HistoryQuery.thread("root")
    private let paged = Served(.object(["methods": .array([]), "historyPages": .bool(true)]))
    private let root = JSON.object(["id": .string("root"), "conversationId": .string("c"), "text": .string("one"), "at": .number(1), "author": .object(["kind": .string("system")])])
    private let reply = JSON.object(["id": .string("reply"), "conversationId": .string("c"), "text": .string("two"), "at": .number(1), "author": .object(["kind": .string("system")]), "threadId": .string("root")])

    private func page(_ messages: [JSON], since: Double? = nil, next: JSON? = nil) -> JSON {
        var fields: [String: JSON] = ["messages": .array(messages)]
        fields["since"] = since.map(JSON.number)
        fields["next"] = next
        return .object(fields)
    }

    @Test func olderWaitsForTheLastPageAndKeepsTheJumpAndTheOrder() async throws {
        let snapshot = try JSONDecoder().decode(Snapshot.self, from: Data(#"{"postgres":{"methods":["olderMessages"],"historyPages":true}}"#.utf8))
        var calls: [ServerCall] = []
        let result = try await older.read(in: "c", served: snapshot.served, current: { true }) { call in
            calls.append(call)
            return calls.count == 1 ? page([root], since: 1, next: .string("a")) : page([reply], since: 0)
        }
        #expect(result.messages.map(\.id) == ["root", "reply"])
        #expect(result.since == 0)
        #expect(calls == ["", "a"].map { ServerCall("olderMessages", ["conversationId": .string("c"), "before": .number(10), "through": .string("reply"), "cursor": .string($0)]) })
    }

    @Test func anEmptyLastPageKeepsTheEarlierMessagesAndAdvancesTheBoundary() async throws {
        let result = try await older.read(in: "c", served: paged, current: { true }) { call in
            if call.params["cursor"] == .string("") { return page([root], since: 1, next: .string("a")) }
            #expect(call.params["cursor"] == .string("a"))
            return page([], since: 0)
        }
        #expect(result.messages.map(\.id) == ["root"])
        #expect(result.since == 0)
    }

    @Test func aThreadKeepsItsRootFirstAcrossPages() async throws {
        var calls: [ServerCall] = []
        let result = try await thread.read(in: "c", served: paged, current: { true }) { call in
            calls.append(call)
            return calls.count == 1 ? page([root], next: .string("a")) : page([reply])
        }
        #expect(result.messages.map(\.id) == ["root", "reply"])
        #expect(calls == ["", "a"].map { ServerCall("threadMessages", ["rootId": .string("root"), "cursor": .string($0)]) })
    }

    @Test func oldServersAndSQLiteKeepTheirRequestsAndAnswers() async throws {
        for server in [Served(), Served(["olderMessages"]), Served(.object(["methods": .array([]), "historyPages": .string("true")]))] {
            let last = try await older.read(in: "c", served: server, current: { true }) { call in
                #expect(call == .olderMessages("c", before: 10, through: "reply"))
                return page([root])
            }
            #expect(last.since == nil && last.messages.count == 1)
            let whole = try await thread.read(in: "c", served: server, current: { true }) { call in
                #expect(call == .threadMessages("root"))
                return .array([root, reply])
            }
            #expect(whole.messages.count == 2)
        }
    }

    @Test func aLegacyThreadIsStillACompleteAnswerAndAFarJumpStaysPut() async throws {
        let result = try await thread.read(in: "c", served: paged, current: { true }) { _ in .array([root, reply]) }
        #expect(result.messages.map(\.id) == ["root", "reply"])
        let jump = try await older.read(in: "c", served: paged, current: { true }) { _ in
            .object(["messages": .array([]), "far": .bool(true), "since": .number(10)])
        }
        #expect(jump.messages.isEmpty && jump.since == 10)
    }

    @Test func anInvalidContinuationInvalidatesTheWholeRead() async {
        for bad in [page([reply], since: 0, next: .string("")), page([reply], since: 0, next: .number(1)),
                    page([], since: 0, next: .string("b")), page([reply]),
                    page([reply], since: 0, next: .string(String(repeating: "x", count: 1001))),
                    page([reply], since: 1.5), page([.null], since: 0),
                    page([.object(["id": .string("broken"), "conversationId": .string("c")])], since: 0)] {
            var calls = 0
            await #expect(throws: (any Error).self) {
                try await older.read(in: "c", served: paged, current: { true }) { _ in
                    calls += 1
                    return calls == 1 ? page([root], since: 1, next: .string("a")) : bad
                }
            }
            #expect(calls == 2)
        }
    }

    @Test func aRefusalOrTimeoutAfterTheRootNeverReturnsAPartialThread() async {
        for reason in [Link.Failure.refused("no"), .timeout] {
            var calls = 0
            await #expect(throws: reason) {
                try await thread.read(in: "c", served: paged, current: { true }) { _ in
                    calls += 1
                    if calls == 1 { return page([root], next: .string("a")) }
                    throw reason
                }
            }
            #expect(calls == 2)
        }
    }

    @Test func aThreadCannotContinueWithAnArrayAnotherConversationOrARepeatedCursor() async {
        var other = root
        if case .object(var fields) = other { fields["conversationId"] = .string("d"); other = .object(fields) }
        for bad in [JSON.array([reply]), page([other]), page([reply], next: .string("a"))] {
            var calls = 0
            await #expect(throws: (any Error).self) {
                try await thread.read(in: "c", served: paged, current: { true }) { _ in
                    calls += 1
                    if calls == 1 { return page([root], next: .string("a")) }
                    if calls == 2 { return page([reply], next: .string("b")) }
                    return bad
                }
            }
            #expect(calls == 3)
        }
    }

    @Test func anUnexpectedCursorOrAStaleLastPageCannotBeUsed() async {
        await #expect(throws: History.WrongPage.self) {
            try await older.read(in: "c", served: Served(), current: { true }) { _ in
                page([root], since: 1, next: .string("a"))
            }
        }
        var current = true
        await #expect(throws: History.WrongPage.self) {
            try await thread.read(in: "c", served: paged, current: { current }) { call in
                if call.params["cursor"] == .string("") { return page([root], next: .string("a")) }
                current = false
                return page([reply])
            }
        }
        #expect(!current)
    }

    @Test func losingAccessEvenBrieflyStopsTheReadBeforeAnotherCall() async throws {
        var history = History()
        let asked = history.asking()
        let room = try JSONDecoder().decode(Conversation.self, from: Data(#"{"id":"c"}"#.utf8))
        var calls = 0
        await #expect(throws: (any Error).self) {
            try await older.read(in: "c", served: paged, current: { history.counts("c", asked: asked) }) { _ in
                calls += 1
                history.leave("c")
                history.told(room)
                return page([root], since: 1, next: .string("a"))
            }
        }
        #expect(calls == 1)
    }
}
