import Foundation
import Testing
@testable import TucanoCore

@MainActor
private final class WebhookLine: RoutineWebhookServer {
    struct Failure: CodedFailure {
        let offline: Bool
        let code: String?
    }

    var servesRoutineWebhooks = true
    var isLive = true
    var routines: [Routine] = []
    private(set) var calls: [(method: String, params: [String: JSON])] = []
    private var pending: [Int: CheckedContinuation<JSON?, any Error>] = [:]

    func request(_ method: String, _ params: [String: JSON]) async throws -> JSON? {
        let index = calls.count
        calls.append((method, params))
        return try await withCheckedThrowingContinuation { pending[index] = $0 }
    }

    func sent(_ index: Int) async {
        for _ in 0..<1000 where pending[index] == nil { await Task.yield() }
    }

    func answer(_ index: Int, _ json: String) async throws {
        let value = try JSONDecoder().decode(JSON.self, from: Data(json.utf8))
        await sent(index)
        let waiting = pending.removeValue(forKey: index)
        let call = try #require(waiting)
        call.resume(returning: value)
    }

    func fail(_ index: Int, _ error: Failure) async throws {
        await sent(index)
        let waiting = pending.removeValue(forKey: index)
        let call = try #require(waiting)
        call.resume(throwing: error)
    }
}

@MainActor
@Suite("GitHub routine webhooks")
struct RoutineWebhookTests {
    private let empty = #"{"manageable":true,"deliveries":[]}"#

    private func shelf(_ line: WebhookLine) throws -> RoutineWebhookShelf {
        let routine = try JSONDecoder().decode(Routine.self, from: Data(#"{"id":"routine","agentId":"agent","conversationId":"chat"}"#.utf8))
        return RoutineWebhookShelf(line, routine)
    }

    private func view(_ id: String, manageable: Bool = true) -> String {
        let hook = manageable ? #""hook":{"id":"\#(id)","repository":"team/project","url":"https://popos.test/github/\#(id)"},"# : ""
        return #"{"manageable":\#(manageable),\#(hook)"deliveries":[{"id":"delivery","at":1730000000000,"status":"accepted","execution":"running"}]}"#
    }

    private func configured(_ id: String) -> String {
        #"{"view":\#(view(id)),"secret":"generated-\#(id)"}"#
    }

    private func loaded(_ json: String) async throws -> (WebhookLine, RoutineWebhookShelf) {
        let line = WebhookLine()
        let shelf = try shelf(line)
        let load = Task { await shelf.load() }
        try await line.answer(0, json)
        await load.value
        return (line, shelf)
    }

    @Test("older servers receive no webhook requests")
    func unsupported() async throws {
        let line = WebhookLine()
        line.servesRoutineWebhooks = false
        let shelf = try shelf(line)
        await shelf.load()
        #expect(line.calls.isEmpty)
        #expect(shelf.view == nil)
    }

    @Test("creation shows the one-time secret while rotation and removal name the current hook")
    func lifecycle() async throws {
        let (line, shelf) = try await loaded(empty)
        let create = Task { await shelf.configure(" team/project ") }
        try await line.answer(1, configured("first"))
        await create.value
        #expect(line.calls[0].method == "routineWebhook")
        #expect(line.calls[1].params == ["id": .string("routine"), "repository": .string("team/project")])
        #expect(shelf.secret == "generated-first")
        #expect(shelf.view?.deliveries.first?.status == .accepted)
        #expect(shelf.view?.deliveries.first?.execution == .running)

        let rotate = Task { await shelf.configure("team/project") }
        await line.sent(2)
        #expect(shelf.secret == nil)
        try await line.answer(2, configured("second"))
        await rotate.value
        #expect(line.calls[2].method == "configureRoutineWebhook")
        #expect(line.calls[2].params["expected"] == .string("first"))
        #expect(shelf.view?.hook?.id == "second")
        #expect(shelf.secret == "generated-second")

        let remove = Task { await shelf.remove() }
        try await line.answer(3, empty)
        await remove.value
        #expect(line.calls[3].method == "removeRoutineWebhook")
        #expect(line.calls[3].params == ["id": .string("routine"), "expected": .string("second")])
        #expect(shelf.view?.hook == nil)
        #expect(shelf.secret == nil)
    }

    @Test("a lost or unreadable rotation answer reads once and never sends the change again", arguments: [false, true])
    func lostRotation(_ unreadable: Bool) async throws {
        let (line, shelf) = try await loaded(view("old"))
        let rotate = Task { await shelf.configure("team/project") }
        if unreadable {
            try await line.answer(1, #"{"view":{}}"#)
        } else {
            try await line.fail(1, .init(offline: true, code: nil))
        }
        try await line.answer(2, view("new"))
        await rotate.value
        #expect(line.calls.map(\.method) == ["routineWebhook", "configureRoutineWebhook", "routineWebhook"])
        #expect(shelf.view?.hook?.id == "new")
        #expect(shelf.notice == .unconfirmed)
        #expect(shelf.secret == nil)
    }

    @Test("an access event immediately hides earlier data and discards a late mutation answer")
    func accessChanges() async throws {
        let (line, shelf) = try await loaded(view("old"))
        let rotate = Task { await shelf.configure("team/project") }
        await line.sent(1)
        shelf.heard(.people([], former: []), before: nil)
        #expect(shelf.view == nil)
        try await line.answer(2, view("new", manageable: false))
        for _ in 0..<1000 where shelf.view?.manageable == nil { await Task.yield() }
        #expect(shelf.view?.manageable == false)
        try await line.answer(1, configured("old-private"))
        await rotate.value
        try #require(shelf.view?.manageable == false)
        #expect(shelf.view?.hook == nil)
        #expect(shelf.secret == nil)
        await shelf.configure("team/project")
        await shelf.remove()
        #expect(line.calls.count == 3)
    }

    @Test("a routine follows access changes to its current destination")
    func currentDestination() async throws {
        let (line, shelf) = try await loaded(view("old"))
        let moved = try JSONDecoder().decode(Routine.self, from: Data(#"{"id":"routine","agentId":"agent","conversationId":"new-chat"}"#.utf8))
        line.routines = [moved]
        shelf.heard(.conversationRemoved("chat"), before: nil)
        #expect(shelf.view?.hook?.id == "old")
        shelf.heard(.conversationRemoved("new-chat"), before: nil)
        #expect(shelf.view == nil && shelf.secret == nil)
        #expect(shelf.notice == .unavailable)
    }

    @Test("a closed screen discards a late answer and stops making calls")
    func close() async throws {
        let (line, shelf) = try await loaded(view("old"))
        let rotate = Task { await shelf.configure("team/project") }
        await line.sent(1)
        shelf.stop()
        try await line.answer(1, configured("new"))
        await rotate.value
        await shelf.load()
        #expect(line.calls.count == 2)
        #expect(shelf.view == nil && shelf.secret == nil)
    }

    @Test("a permission refusal leaves no stale URL, and a failed read clears previous history")
    func refused() async throws {
        let (line, shelf) = try await loaded(view("old"))
        let remove = Task { await shelf.remove() }
        try await line.fail(1, .init(offline: false, code: "forbidden"))
        try await line.fail(2, .init(offline: false, code: "forbidden"))
        await remove.value
        #expect(shelf.notice == .refused)
        #expect(shelf.view == nil && shelf.secret == nil)
    }

    @Test("a disconnect during rotation waits for the reconnect read")
    func disconnect() async throws {
        let (line, shelf) = try await loaded(view("old"))
        let rotate = Task { await shelf.configure("team/project") }
        await line.sent(1)
        line.isLive = false
        shelf.disconnected()
        try await line.answer(1, configured("new"))
        await rotate.value
        #expect(shelf.view == nil && shelf.secret == nil)
        #expect(shelf.notice == .unconfirmed)
        await shelf.load()
        #expect(line.calls.count == 2)

        line.isLive = true
        let reconnect = Task { await shelf.load() }
        try await line.answer(2, view("new"))
        await reconnect.value
        #expect(line.calls.map(\.method) == ["routineWebhook", "configureRoutineWebhook", "routineWebhook"])
        #expect(shelf.view?.hook?.id == "new")
        #expect(shelf.secret == nil)
    }

    @Test("a routine event during configuration hides the new secret until the current hook is confirmed", arguments: [true, false])
    func changeWhileWaiting(_ sameHook: Bool) async throws {
        let (line, shelf) = try await loaded(empty)
        let create = Task { await shelf.configure("team/project") }
        await line.sent(1)
        shelf.heard(.routinesChanged, before: nil)
        #expect(line.calls.count == 2)

        try await line.answer(1, configured("first"))
        await line.sent(2)
        #expect(shelf.secret == nil)
        try await line.answer(2, view(sameHook ? "first" : "other"))
        await create.value

        #expect(line.calls.map(\.method) == ["routineWebhook", "configureRoutineWebhook", "routineWebhook"])
        #expect(shelf.secret == (sameHook ? "generated-first" : nil))
    }

    @Test("a routine event hides a shown secret until a read started after the event confirms the hook", arguments: [true, false])
    func changeWhileReading(_ sameHook: Bool) async throws {
        let (line, shelf) = try await loaded(empty)
        let create = Task { await shelf.configure("team/project") }
        try await line.answer(1, configured("first"))
        await create.value
        #expect(shelf.secret == "generated-first")

        let refreshed = Task { await shelf.load() }
        await line.sent(2)
        shelf.heard(.routinesChanged, before: nil)
        #expect(shelf.secret == nil)
        try await line.answer(2, view("first"))
        await line.sent(3)
        #expect(shelf.secret == nil)
        try await line.answer(3, view(sameHook ? "first" : "other"))
        await refreshed.value

        #expect(line.calls.map(\.method) == ["routineWebhook", "configureRoutineWebhook", "routineWebhook", "routineWebhook"])
        #expect(shelf.secret == (sameHook ? "generated-first" : nil))
    }

    @Test("history refresh keeps the shown secret only for the same accessible hook")
    func refresh() async throws {
        let (line, shelf) = try await loaded(empty)
        let create = Task { await shelf.configure("team/project") }
        try await line.answer(1, configured("first"))
        await create.value

        let same = Task { await shelf.load() }
        try await line.answer(2, view("first"))
        await same.value
        #expect(shelf.secret == "generated-first")

        let changed = Task { await shelf.load() }
        try await line.answer(3, view("other"))
        await changed.value
        #expect(shelf.view?.hook?.id == "other")
        #expect(shelf.secret == nil)
    }
}

@Suite("Routine webhooks in the iPhone app")
struct RoutineWebhookAppTests {
    private func source(_ name: String) throws -> String {
        let app = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../Tucano")
        return try String(contentsOf: app.appending(path: name).standardizedFileURL, encoding: .utf8)
    }

    @Test("both routine screens attach the same shelf, and closing either discards it")
    func screens() throws {
        let editor = try source("RoutineEditor.swift")
        let readOnly = try source("RoutineSources.swift")
        let form = try source("RoutineWebhook.swift")
        for screen in [editor, readOnly] { #expect(screen.contains("RoutineWebhookSection(shelf: webhook)")) }
        #expect(editor.contains(".routineWebhook($webhook, of: existing)"))
        #expect(readOnly.contains(".routineWebhook($webhook, of: routine)"))
        #expect(form.contains("if let shelf, store.servesRoutineWebhooks"))
        #expect(form.contains("if view.manageable { RoutineWebhookSettings"))
        #expect(form.contains("if let shelf { store.hides(shelf) }"))
        #expect(form.contains("shelf = nil"))
    }

    @Test("the Store clears the shelf on sign-out or server change and refreshes it on reconnect")
    func store() throws {
        let store = try source("Store.swift")
        #expect(store.contains(#"onPostgres && serves("routineWebhook", "configureRoutineWebhook", "removeRoutineWebhook")"#))
        let stop = try #require(store.range(of: "func stop() {"))
        #expect(store[stop.upperBound...].prefix(160).contains("shelf.forget()"))
        #expect(store.contains("if phase == .signedOut { shelf.forget() } else { shelf.disconnected() }"))
        #expect(store.contains("for shelf in webhooks.allObjects { Task { await shelf.load() } }"))
    }
}
