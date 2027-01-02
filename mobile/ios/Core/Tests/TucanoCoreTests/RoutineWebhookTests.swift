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
        let createTarget = try #require(shelf.editTarget(for: nil))
        let create = Task { await shelf.configure(" team/project ", targeting: createTarget) }
        try await line.answer(1, configured("first"))
        await create.value
        #expect(line.calls[0].method == "routineWebhook")
        #expect(line.calls[1].params == ["id": .string("routine"), "repository": .string("team/project")])
        #expect(shelf.secret == "generated-first")
        #expect(shelf.view?.deliveries.first?.status == .accepted)
        #expect(shelf.view?.deliveries.first?.execution == .running)

        let rotateTarget = try #require(shelf.editTarget(for: shelf.view?.hook?.id))
        let rotate = Task { await shelf.configure("team/project", targeting: rotateTarget) }
        await line.sent(2)
        #expect(shelf.secret == nil)
        try await line.answer(2, configured("second"))
        await rotate.value
        #expect(line.calls[2].method == "configureRoutineWebhook")
        #expect(line.calls[2].params["expected"] == .string("first"))
        #expect(shelf.view?.hook?.id == "second")
        #expect(shelf.secret == "generated-second")

        let removeTarget = try #require(shelf.editTarget(for: shelf.view?.hook?.id))
        let remove = Task { await shelf.remove(targeting: removeTarget) }
        try await line.answer(3, empty)
        await remove.value
        #expect(line.calls[3].method == "removeRoutineWebhook")
        #expect(line.calls[3].params == ["id": .string("routine"), "expected": .string("second")])
        #expect(shelf.view?.hook == nil)
        #expect(shelf.secret == nil)
    }

    @Test("an edit confirmed during a refresh sends once after the same hook is verified", arguments: [false, true])
    func confirmsDuringRefresh(_ removing: Bool) async throws {
        let (line, shelf) = try await loaded(view("old"))
        let target = try #require(shelf.editTarget(for: "old"))
        let refresh = Task { await shelf.load() }
        await line.sent(1)
        if removing { shelf.heard(.routinesChanged, before: nil) }

        if removing { await shelf.remove(targeting: target) }
        else { await shelf.configure("team/project", targeting: target) }
        await shelf.configure("team/second", targeting: target)
        #expect(line.calls.map(\.method) == ["routineWebhook", "routineWebhook"])

        try await line.answer(1, view("old"))
        if removing { try await line.answer(2, view("old")) }
        let mutation = removing ? 3 : 2
        await line.sent(mutation)
        if line.calls.count > mutation {
            try await line.answer(mutation, removing ? empty : configured("new"))
        }
        await refresh.value

        let reads = removing ? ["routineWebhook", "routineWebhook", "routineWebhook"] : ["routineWebhook", "routineWebhook"]
        #expect(line.calls.map(\.method) == reads + [removing ? "removeRoutineWebhook" : "configureRoutineWebhook"])
        #expect(line.calls.last?.params["expected"] == .string("old"))
        #expect(line.calls.last?.params["repository"] == (removing ? nil : .string("team/project")))
        #expect(shelf.view?.hook?.id == (removing ? nil : "new"))
    }

    enum PendingEditCheck: CaseIterable { case replaced, unmanageable, failed, withdrawn }

    @Test("a confirmed edit is discarded when a refresh cannot verify its original access and hook", arguments: PendingEditCheck.allCases)
    func declinesUnsafeConfirmation(_ check: PendingEditCheck) async throws {
        let (line, shelf) = try await loaded(view("old"))
        let target = try #require(shelf.editTarget(for: "old"))
        let refresh = Task { await shelf.load() }
        await line.sent(1)
        await shelf.remove(targeting: target)
        switch check {
        case .replaced: try await line.answer(1, view("new"))
        case .unmanageable: try await line.answer(1, view("old", manageable: false))
        case .failed: try await line.fail(1, .init(offline: true, code: nil))
        case .withdrawn:
            shelf.forget()
            try await line.answer(1, view("old"))
        }
        await line.sent(2)
        if line.calls.count > 2 { try await line.answer(2, empty) }
        await refresh.value

        if check == .withdrawn {
            let reopened = Task { await shelf.load() }
            try await line.answer(2, view("old"))
            await reopened.value
            #expect(shelf.view?.hook?.id == "old")
        }
        #expect(line.calls.allSatisfy { $0.method == "routineWebhook" })
        if check == .replaced { #expect(shelf.notice == .refused) }
        if check == .failed { #expect(shelf.notice == .unavailable) }
    }

    enum MutationIntent: CaseIterable { case create, rotate, remove, afterAccessReset }

    @Test("a queued webhook action expires before RPC when the hook or access generation changes", arguments: MutationIntent.allCases)
    func staleConfirmation(_ intent: MutationIntent) async throws {
        let hookID = intent == .create ? nil : "old"
        let (line, shelf) = try await loaded(hookID.map { view($0) } ?? empty)
        let target = try #require(shelf.editTarget(for: hookID))
        if intent == .afterAccessReset { shelf.forget() }
        let currentHook = intent == .afterAccessReset ? "old" : "current"
        let refresh = Task { await shelf.load() }
        let confirmed = Task {
            await refresh.value
            switch intent {
            case .create, .rotate: await shelf.configure("team/project", targeting: target)
            case .remove, .afterAccessReset: await shelf.remove(targeting: target)
            }
        }
        try await line.answer(1, view(currentHook))
        await line.sent(2)
        if line.calls.count > 2 {
            try await line.answer(2, configured("unexpected"))
        }
        await confirmed.value

        #expect(line.calls.map(\.method) == ["routineWebhook", "routineWebhook"])
        #expect(shelf.view?.hook?.id == currentHook)
    }

    @Test("a lost or unreadable rotation answer reads once and never sends the change again", arguments: [false, true])
    func lostRotation(_ unreadable: Bool) async throws {
        let (line, shelf) = try await loaded(view("old"))
        let rotateTarget = try #require(shelf.editTarget(for: shelf.view?.hook?.id))
        let rotate = Task { await shelf.configure("team/project", targeting: rotateTarget) }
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

    enum InvalidAcknowledgement: CaseIterable { case missingHook, emptySecret, configureWithoutAccess, retainedHook, removeWithoutAccess }

    @Test("an invalid mutation acknowledgement is inconclusive and reads the current hook", arguments: InvalidAcknowledgement.allCases)
    func invalidAcknowledgement(_ invalid: InvalidAcknowledgement) async throws {
        let (response, isRemoval): (String, Bool) = switch invalid {
        case .missingHook: (#"{"view":\#(empty),"secret":"issued"}"#, false)
        case .emptySecret: (#"{"view":\#(view("new")),"secret":""}"#, false)
        case .configureWithoutAccess: (#"{"view":\#(view("new", manageable: false)),"secret":"issued"}"#, false)
        case .retainedHook: (view("old"), true)
        case .removeWithoutAccess: (view("old", manageable: false), true)
        }
        let (line, shelf) = try await loaded(view("old"))
        let target = try #require(shelf.editTarget(for: "old"))
        let change = Task {
            if isRemoval { await shelf.remove(targeting: target) }
            else { await shelf.configure("team/project", targeting: target) }
        }
        try await line.answer(1, response)
        await line.sent(2)
        if line.calls.count > 2 { try await line.answer(2, view("checked")) }
        await change.value

        let mutation = isRemoval ? "removeRoutineWebhook" : "configureRoutineWebhook"
        #expect(line.calls.map(\.method) == ["routineWebhook", mutation, "routineWebhook"])
        #expect(shelf.notice == .unconfirmed)
        #expect(shelf.view?.hook?.id == "checked")
        #expect(shelf.secret == nil)
    }

    @Test("an access event immediately hides earlier data and discards a late mutation answer")
    func accessChanges() async throws {
        let (line, shelf) = try await loaded(view("old"))
        let rotateTarget = try #require(shelf.editTarget(for: shelf.view?.hook?.id))
        let rotate = Task { await shelf.configure("team/project", targeting: rotateTarget) }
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
        #expect(shelf.editTarget(for: nil) == nil)
        await shelf.configure("team/project", targeting: rotateTarget)
        await shelf.remove(targeting: rotateTarget)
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
        let rotateTarget = try #require(shelf.editTarget(for: shelf.view?.hook?.id))
        let rotate = Task { await shelf.configure("team/project", targeting: rotateTarget) }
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
        let removeTarget = try #require(shelf.editTarget(for: shelf.view?.hook?.id))
        let remove = Task { await shelf.remove(targeting: removeTarget) }
        try await line.fail(1, .init(offline: false, code: "forbidden"))
        try await line.fail(2, .init(offline: false, code: "forbidden"))
        await remove.value
        #expect(shelf.notice == .refused)
        #expect(shelf.view == nil && shelf.secret == nil)
    }

    @Test("a disconnect during rotation waits for the reconnect read")
    func disconnect() async throws {
        let (line, shelf) = try await loaded(view("old"))
        let rotateTarget = try #require(shelf.editTarget(for: shelf.view?.hook?.id))
        let rotate = Task { await shelf.configure("team/project", targeting: rotateTarget) }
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
        let createTarget = try #require(shelf.editTarget(for: nil))
        let create = Task { await shelf.configure("team/project", targeting: createTarget) }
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

    enum SecretRecheck: CaseIterable { case sameHook, changedHook, unmanageable, refused, accessChanged }

    @Test("a failed follow-up hides the issued secret until the same manageable hook is confirmed", arguments: SecretRecheck.allCases)
    func secretAfterFailedRecheck(_ outcome: SecretRecheck) async throws {
        let (line, shelf) = try await loaded(empty)
        let createTarget = try #require(shelf.editTarget(for: nil))
        let create = Task { await shelf.configure("team/project", targeting: createTarget) }
        await line.sent(1)
        shelf.heard(.routinesChanged, before: nil)
        try await line.answer(1, configured("first"))
        await line.sent(2)
        #expect(shelf.secret == nil)
        try await line.fail(2, .init(offline: outcome != .refused, code: nil))
        await create.value
        #expect(shelf.secret == nil)
        #expect(shelf.view == nil)
        #expect(shelf.notice == .unavailable)

        let current = view(outcome == .changedHook ? "other" : "first", manageable: outcome != .unmanageable)
        if outcome == .accessChanged {
            shelf.heard(.people([], former: []), before: nil)
            try await line.answer(3, current)
            for _ in 0..<1000 where shelf.busy { await Task.yield() }
        } else {
            let retry = Task { await shelf.load() }
            await line.sent(3)
            #expect(shelf.secret == nil)
            try await line.answer(3, current)
            await retry.value
        }
        #expect(shelf.view?.manageable == (outcome != .unmanageable))
        #expect(shelf.secret == (outcome == .sameHook ? "generated-first" : nil))

        if outcome == .changedHook || outcome == .unmanageable {
            let checkAgain = Task { await shelf.load() }
            try await line.answer(4, view("first"))
            await checkAgain.value
            #expect(shelf.secret == nil)
        }
        #expect(line.calls.filter { $0.method == "configureRoutineWebhook" }.count == 1)
    }

    @Test("a routine event hides a shown secret until a read started after the event confirms the hook", arguments: [true, false])
    func changeWhileReading(_ sameHook: Bool) async throws {
        let (line, shelf) = try await loaded(empty)
        let createTarget = try #require(shelf.editTarget(for: nil))
        let create = Task { await shelf.configure("team/project", targeting: createTarget) }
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
        let createTarget = try #require(shelf.editTarget(for: nil))
        let create = Task { await shelf.configure("team/project", targeting: createTarget) }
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

    @Test("a new secret counts as not copied until that same one is, also while a read hides it")
    func copying() async throws {
        let (line, shelf) = try await loaded(empty)
        #expect(!shelf.uncopied)
        let createTarget = try #require(shelf.editTarget(for: nil))
        let create = Task { await shelf.configure("team/project", targeting: createTarget) }
        await line.sent(1)
        #expect(!shelf.uncopied)
        try await line.answer(1, configured("first"))
        await create.value
        #expect(shelf.uncopied)

        let refresh = Task { await shelf.load() }
        await line.sent(2)
        shelf.heard(.routinesChanged, before: nil)
        #expect(shelf.secret == nil)
        #expect(shelf.uncopied)
        shelf.copied("generated-first")
        #expect(!shelf.uncopied)
        try await line.answer(2, view("first"))
        try await line.answer(3, view("first"))
        await refresh.value
        #expect(shelf.secret == "generated-first")
        #expect(!shelf.uncopied)

        let rotateTarget = try #require(shelf.editTarget(for: "first"))
        let rotate = Task { await shelf.configure("team/project", targeting: rotateTarget) }
        try await line.answer(4, configured("second"))
        await rotate.value
        #expect(shelf.uncopied)
        shelf.copied("generated-first")
        #expect(shelf.uncopied)
        shelf.copied("generated-second")
        #expect(!shelf.uncopied)
    }

    enum SecretEnd: CaseIterable { case closed, signedOut, deleted, dismissed }

    @Test("a secret the sheet no longer has is not one to lose", arguments: SecretEnd.allCases)
    func secretGone(_ end: SecretEnd) async throws {
        let (line, shelf) = try await loaded(empty)
        let createTarget = try #require(shelf.editTarget(for: nil))
        let create = Task { await shelf.configure("team/project", targeting: createTarget) }
        try await line.answer(1, configured("first"))
        await create.value
        #expect(shelf.uncopied)
        switch end {
        case .closed: shelf.stop()
        case .signedOut: shelf.forget()
        case .deleted: shelf.heard(.routineRemoved("routine"), before: nil)
        case .dismissed: shelf.dismissSecret()
        }
        #expect(!shelf.uncopied)
    }

    /// Going to GitHub to paste the address is enough to lose the line: it closes behind an app that is away.
    private func away() async throws -> (WebhookLine, RoutineWebhookShelf, asked: Task<Void, Never>) {
        let (line, shelf) = try await loaded(empty)
        let createTarget = try #require(shelf.editTarget(for: nil))
        let create = Task { await shelf.configure("team/project", targeting: createTarget) }
        try await line.answer(1, configured("first"))
        await create.value
        #expect(shelf.secret == "generated-first")
        let asked = Task { await shelf.load() }
        await line.sent(2)
        line.isLive = false
        shelf.disconnected() // connecting, then offline
        shelf.disconnected()
        await shelf.load()
        #expect(shelf.view == nil && shelf.secret == nil)
        #expect(line.calls.count == 3)
        return (line, shelf, asked)
    }

    @Test("a secret nobody copied comes back after the line does, once a read finds the same hook")
    func secretAfterReconnect() async throws {
        let (line, shelf, asked) = try await away()
        #expect(shelf.uncopied)
        line.isLive = true
        // What was asked before the line went says nothing of what happened since.
        try await line.answer(2, view("first"))
        await asked.value
        #expect(shelf.view == nil && shelf.secret == nil)
        let lost = Task { await shelf.load() }
        await line.sent(3)
        #expect(shelf.secret == nil)
        try await line.fail(3, .init(offline: true, code: nil))
        await lost.value
        #expect(shelf.secret == nil && shelf.uncopied)

        let read = Task { await shelf.load() }
        try await line.answer(4, view("first"))
        await read.value
        #expect(shelf.notice == nil)
        #expect(shelf.secret == "generated-first" && shelf.uncopied)
        shelf.copied("generated-first")
        #expect(!shelf.uncopied)
    }

    enum AwayEnd: CaseIterable { case rotated, turnedOff, unmanageable, refused, signedOut, accessChanged, deleted }

    @Test("a secret is gone for good when the line comes back to another hook or to no access", arguments: AwayEnd.allCases)
    func secretLostWhileAway(_ end: AwayEnd) async throws {
        let (line, shelf, asked) = try await away()
        try await line.answer(2, view("first"))
        await asked.value
        switch end {
        case .signedOut: shelf.forget()
        case .accessChanged: shelf.heard(.people([], former: []), before: nil)
        case .deleted: shelf.heard(.routineRemoved("routine"), before: nil)
        case .rotated, .turnedOff, .unmanageable, .refused: break
        }
        line.isLive = true
        let read = Task { await shelf.load() }
        switch end {
        case .rotated: try await line.answer(3, view("other"))
        case .turnedOff: try await line.answer(3, empty)
        case .unmanageable:
            try await line.answer(3, view("first").replacingOccurrences(of: #""manageable":true"#, with: #""manageable":false"#))
        case .refused: try await line.fail(3, .init(offline: false, code: "forbidden"))
        case .signedOut, .accessChanged, .deleted: try await line.answer(3, view("first"))
        }
        await read.value
        #expect(shelf.secret == nil && !shelf.uncopied)

        let again = Task { await shelf.load() }
        try await line.answer(4, view("first"))
        await again.value
        #expect(shelf.view?.hook?.id == "first")
        #expect(shelf.secret == nil && !shelf.uncopied)
    }

    enum ChangeEnd: CaseIterable { case answered, refused, lost, disconnected, signedOut, lineGone }

    @Test("a change is waited for, and a read is not, until it ends in any way", arguments: ChangeEnd.allCases)
    func waiting(_ end: ChangeEnd) async throws {
        let (line, shelf) = try await loaded(view("old"))
        let target = try #require(shelf.editTarget(for: "old"))
        let refresh = Task { await shelf.load() }
        await line.sent(1)
        #expect(shelf.busy)
        #expect(!shelf.waiting)
        // Confirmed while the read goes: it is sent when that ends.
        await shelf.remove(targeting: target)
        #expect(shelf.waiting)
        try await line.answer(1, view("old"))
        await line.sent(2)
        #expect(line.calls.last?.method == "removeRoutineWebhook")
        #expect(shelf.waiting)

        switch end {
        case .answered:
            try await line.answer(2, empty)
            await refresh.value
        case .refused, .lost:
            try await line.fail(2, .init(offline: end == .lost, code: nil))
            try await line.answer(3, view("old"))
            await refresh.value
        case .disconnected: shelf.disconnected()
        case .signedOut: shelf.forget()
        case .lineGone: line.isLive = false
        }
        #expect(!shelf.waiting)
        if line.calls.count == 3, end != .answered {
            try await line.answer(2, empty) // too late for anyone
            await refresh.value
            #expect(!shelf.waiting)
        }
    }

    @Test("the read that follows a change the server took is not waited for")
    func answeredChange() async throws {
        let (line, shelf) = try await loaded(view("old"))
        let target = try #require(shelf.editTarget(for: "old"))
        let rotate = Task { await shelf.configure("team/project", targeting: target) }
        await line.sent(1)
        // The server tells every screen before it answers this one.
        shelf.heard(.routinesChanged, before: nil)
        #expect(shelf.waiting)
        try await line.answer(1, configured("first"))
        await line.sent(2)
        #expect(line.calls.last?.method == "routineWebhook")
        #expect(shelf.busy)
        #expect(!shelf.waiting)
        #expect(shelf.uncopied)
        try await line.answer(2, view("first"))
        await rotate.value
        #expect(shelf.secret == "generated-first")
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
        #expect(editor.contains("RoutineWebhookSection(shelf: webhook, held: $busy)"))
        #expect(readOnly.contains("RoutineWebhookSection(shelf: webhook)"))
        #expect(editor.contains(".routineWebhook($webhook, of: existing)"))
        #expect(readOnly.contains(".routineWebhook($webhook, of: routine)"))
        #expect(form.contains("if let shelf, store.servesRoutineWebhooks"))
        #expect(form.contains("if view.manageable { RoutineWebhookSettings"))
        #expect(form.contains("if let shelf { store.hides(shelf) }"))
        #expect(form.contains("shelf = nil"))
    }

    @Test("the confirmation dialogs present captured intents and dismiss when the hook changes")
    func confirmations() throws {
        let form = try source("RoutineWebhook.swift")
        #expect(form.contains("rotation = Rotation(target: target, repository: repository)"))
        #expect(form.contains("presenting: rotation) { intent in"))
        #expect(form.contains("removing = shelf.editTarget(for: hook.id)"))
        #expect(form.contains("presenting: removing) { target in"))
        let hookChanged = try #require(form.range(of: ".onChange(of: hook?.id, initial: true)"))
        #expect(form[hookChanged.upperBound...].prefix(135).contains("rotation = nil\n            removing = nil"))
    }

    @Test("saving holds the webhook before work is queued and old callbacks read the current hold")
    func holdWhileSaving() throws {
        let editor = try source("RoutineEditor.swift")
        let webhook = try source("RoutineWebhook.swift")
        let save = try #require(editor.range(of: "private func save() {"))
        let task = try #require(editor[save.upperBound...].range(of: "Task {"))
        #expect(editor[save.upperBound..<task.lowerBound].contains("busy = true"))
        #expect(webhook.contains("let held: Binding<Bool>"))
        #expect(webhook.contains("set: { if !held.wrappedValue { repository = $0 } }"))
        #expect(webhook.contains("edit { await shelf.configure(repository, targeting: target) }"))
        #expect(webhook.contains("edit { await shelf.remove(targeting: target) }"))
        #expect(webhook.contains("Task {\n            guard !held.wrappedValue else { return }\n            await change()"))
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
