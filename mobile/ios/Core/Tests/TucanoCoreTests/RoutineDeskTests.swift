import Foundation
import Testing
@testable import TucanoCore

private typealias Kept = [String: JSON]

private func there(_ time: String, _ days: [Double] = [1, 2, 3, 4, 5]) -> Kept { ["days": .array(days.map(JSON.number)), "time": .string(time)] }
private func plus(_ one: Kept, _ other: Kept) -> Kept { one.merging(other) { $1 } }

/// A server on UTC, with the receipts of saveRoutine (src/core/postgres/made-once.ts), whom it leaves off (saveRoutine in
/// src/core/postgres/routines.ts), and what the phone's list then has.
@MainActor
private final class Server: RoutineServer {
    private(set) var kept: [String: Kept] = [:]
    private(set) var calls: [Kept] = []
    /// Of the next calls, in order: what comes in place of the answer.
    var next: [No?] = []
    /// What happens once the next call is done there, before its answer.
    var meanwhile: (() -> Void)?
    /// The next call never gets there.
    var unreached = false
    var showReceipt = false
    var onRead: (() -> Void)?
    /// The next call is refused, with nothing done.
    var refusing = false
    /// What asking for the list ends in, when it isn't the list.
    var unread: No?
    private let knowsIds: Bool
    private var receipts: [JSON: (said: JSON, id: String)] = [:]
    init(knowsIds: Bool = true) { self.knowsIds = knowsIds }

    var list: [Routine] { get throws { try kept.values.map { try JSON.object($0).decode(Routine.self) } } }
    var ids: [JSON?] { calls.map { $0["clientId"] } }
    func routine(_ n: Int) -> Kept { if case .object(let r)? = calls[n]["routine"] { r } else { [:] } }
    func empty() { kept = [:] }
    func delete(_ id: String) { kept[id] = nil }

    func request(_ method: String, _ params: [String: JSON]) async throws -> JSON? {
        if method == "beginFormSave" {
            #expect(params.isEmpty)
            return .string("form1:1800000000000:" + UUID().uuidString.lowercased())
        }
        if method == "routineMade" {
            guard showReceipt, let key = params["clientId"], let id = receipts[key]?.id else { return .null }
            return .string(id)
        }
        #expect(method == "saveRoutine")
        calls.append(params)
        if unreached {
            unreached = false
            throw No(offline: true)
        }
        if refusing {
            refusing = false
            throw No(offline: false)
        }
        let answer = try keep(routine(calls.count - 1), params["clientId"])
        meanwhile?()
        meanwhile = nil
        if !next.isEmpty, let no = next.removeFirst() { throw no }
        return .object(answer)
    }

    func routinesNow() async throws -> [Routine] {
        onRead?()
        if let unread { throw unread }
        return try list
    }

    private func change(_ id: String, _ routine: Kept) throws -> Kept {
        guard let prev = kept[id], case .object(let was)? = prev["schedule"] else { throw No(offline: false) }
        var r = routine
        let (wasEnabled, wasSchedule) = (r.removeValue(forKey: "wasEnabled"), r.removeValue(forKey: "wasSchedule"))
        let again = r["enabled"] == .bool(true) && was["once"] == .bool(true) && (wasSchedule ?? .object(was)) != r["schedule"]
        if wasEnabled == r["enabled"], !again { r["enabled"] = prev["enabled"] }
        return put(id, r)
    }

    private func keep(_ routine: Kept, _ clientId: JSON?) throws -> Kept {
        if let id = routine["id"]?.plain { return try change(id, routine) }
        if knowsIds, let clientId, let before = receipts[clientId] {
            if before.said != .object(routine) { throw No(offline: false) }
            guard let now = kept[before.id] else { throw No(offline: false, code: "not-found") }
            return now
        }
        let id = "made-\(kept.count + 1)"
        if let clientId { receipts[clientId] = (.object(routine), id) }
        return put(id, routine)
    }

    @discardableResult
    func put(_ id: String, _ change: Kept) -> Kept {
        var r = plus(kept[id] ?? [:], change)
        r["id"] = .string(id)
        r["nextAt"] = nil
        if r["enabled"] == .bool(true), case .object(let s)? = r["schedule"], let time = s["time"]?.plain, let minutes = RoutineClock.minutes(time) {
            r["nextAt"] = .number(Double(100 * 86_400_000 + minutes * 60_000))
        }
        kept[id] = r
        return r
    }
}

/// How a new routine goes to the server, and again after a lost answer. The same cases as in the Android app's
/// RoutineDesk.test.ts.
@MainActor
struct RoutineDeskTests {
    private let server = Server()
    private let desk: RoutineDesk
    private let drafts: FormDrafts
    init() {
        drafts = FormDrafts(request: server.request, persist: { _ in })
        drafts.open(server: UUID(), person: "me", served: Served(["beginFormSave", "routineMade"]), saved: nil)
        desk = RoutineDesk(server, drafts: drafts)
    }

    private func fields(_ change: (inout RoutineFields) -> Void = { _ in }) -> RoutineFields {
        var f = RoutineFields()
        (f.name, f.agentId, f.prompt) = ("Morning", "a", "Sum up")
        change(&f)
        return f
    }
    /// The phone is three hours behind UTC, where the server is: 9:00 here is 12:00 there.
    private func form(_ existing: Routine? = nil) -> RoutineForm {
        let start = existing.map { RoutineForm($0, start: nil, phoneOffset: -180).opened(firstAgent: "a", isChannel: { _ in false }, routines: []) }
        return RoutineForm(existing, start: start, phoneOffset: -180)
    }
    private func save(_ f: RoutineFields? = nil, _ existing: Routine? = nil, in place: String = "dm") async throws {
        let intent: FormIntent = desk.session.action == .retry ? .retry : .save
        try await desk.save(form(existing), f ?? fields(), in: place, try server.list, intent: intent)
    }
    /// Sent, done there, and its answer lost.
    private func lose(_ why: No = No(offline: true), _ f: RoutineFields? = nil, in place: String = "dm") async {
        server.next.append(why)
        if refused(why) || desk.saved {
            await #expect(throws: No.self) { try await save(f, in: place) }
        } else {
            do { try await save(f, in: place) } catch { Issue.record(error) }
            #expect(desk.session.pending)
        }
    }
    private func only() throws -> Kept {
        #expect(server.kept.count == 1)
        return try #require(server.kept.values.first)
    }

    @Test func aNewOneGoesWithAnIdOfItsOwnAndOnceMoreWithNoneByTheClockTheAnswerTold() async throws {
        try await save()
        let sent: Kept = ["name": .string("Morning"), "agentId": .string("a"), "conversationId": .string("dm"), "prompt": .string("Sum up"), "enabled": .bool(true)]
        #expect(server.calls.count == 2)
        #expect(server.routine(0) == plus(sent, ["schedule": .object(there("09:00"))]))
        #expect(server.routine(1) == plus(sent, ["id": .string("made-1"), "schedule": .object(there("12:00")), "wasEnabled": .bool(true), "wasSchedule": .object(there("12:00"))]))
        let id = try #require(server.ids[0]?.plain)
        #expect((1...100).contains(id.count) && id.utf8.allSatisfy { (0x21...0x7E).contains($0) })
        #expect(server.ids[1] == nil)
        try await RoutineDesk(server).save(form(), fields(), in: "dm", try server.list)
        #expect(server.ids[2] != nil && server.ids[2] != server.ids[0])
    }

    @Test(arguments: [No(offline: true), No(offline: false, code: "failed")])
    func askedForAgainItGoesAsItWasSentThoughTheListTellsAnotherClockAndIsThenPutRight(_ why: No) async throws {
        await lose(why)
        #expect(!desk.saved)
        // This very one is in the list, and tells the server's clock.
        #expect(form().clock(try server.list) == ServerClock(offset: 0))
        try await save()
        #expect(server.calls.count == 3)
        #expect(server.calls[1] == server.calls[0])
        #expect(server.ids[2] == nil)
        #expect(try only()["schedule"] == .object(there("12:00")))
    }

    @Test func changedWordsCannotUseTheOldIdEvenForAnExplicitRetry() async throws {
        await lose()
        try await save(fields { $0.prompt += " " })
        #expect(server.calls.count == 1)
        #expect(desk.session.action == .confirm)
    }

    @Test func changedMeanwhileItKeepsWhatWasChangedAndOnlyItsTimeIsPutRight() async throws {
        await lose()
        let theirs: Kept = ["name": .string("Theirs"), "prompt": .string("Another"), "conversationId": .string("c")]
        server.put("made-1", theirs)
        try await save()
        let now = try only()
        #expect(theirs.allSatisfy { now[$0.key] == $0.value })
        #expect(now["schedule"] == .object(there("12:00")) && now["enabled"] == .bool(true))
    }

    @Test func receiptBindsOnlyTheOriginalAndWaitsForAnEdit() async throws {
        await lose()
        server.showReceipt = true
        server.put("made-1", ["model": .string("terra"), "conversationId": .string("c"), "schedule": .object(there("17:00"))])
        try await save(fields { $0.prompt = "Local" })
        #expect(server.calls.count == 1)
        #expect(desk.session.action == .edit && desk.session.conflict)
        let original = try #require(desk.recovered)
        let editor = RoutineForm(original, start: nil, phoneOffset: -180)
        let start = editor.opened(firstAgent: nil, isChannel: { $0 == "c" }, routines: [])
        let local = desk.rebased(over: start)
        #expect(local.prompt == "Local" && local.model == "terra" && local.place == "c")
        let bound = RoutineForm(original, start: start, phoneOffset: -180)
        #expect(try await desk.save(bound, local, in: "c", try server.list))
        #expect(server.ids.last == .some(nil))
        #expect(server.routine(1)["id"] == .string("made-1"))
        #expect(server.routine(1)["schedule"] == .object(there("17:00")))
        #expect(server.routine(1)["model"] == nil)
    }

    @Test(arguments: [there("17:00"), there("09:00", [1]), plus(there("09:00"), ["monthDay": .number(5)])])
    func givenAnotherTimeMeanwhileItStaysWithIt(_ schedule: [String: JSON]) async throws {
        await lose()
        server.put("made-1", ["schedule": .object(schedule)])
        try await save()
        #expect(server.calls.count == 2)
        #expect(try only()["schedule"] == .object(schedule))
    }

    @Test(arguments: [false, true])
    func turnedOffMeanwhileOrOnceItRanItsOnlyTimeItIsNotTurnedOnAgain(_ once: Bool) async throws {
        let f = fields { $0.once = once }
        await lose(No(offline: true), f)
        server.put("made-1", ["enabled": .bool(false)])
        try await save(f)
        #expect(server.calls.count == 2)
        #expect(try only()["enabled"] == .bool(false))
        #expect(!desk.saved)
    }

    @Test func foundWithTheChangeOfItsTimeLostItStillKeepsWhatWasChangedThereButForWhatIsWrittenSince() async throws {
        await lose()
        server.put("made-1", ["name": .string("Theirs"), "prompt": .string("Another")])
        server.next = [nil, No(offline: true)]
        await #expect(throws: No.self) { try await save() }
        #expect(desk.saved)
        try await save()
        #expect(try only()["name"] == .string("Theirs"))
        #expect(try only()["prompt"] == .string("Another"))
        #expect(try only()["schedule"] == .object(there("12:00")))
        try await save(fields { $0.prompt = "Sum up again" })
        #expect(try only()["name"] == .string("Theirs"))
        #expect(try only()["prompt"] == .string("Sum up again"))
        #expect(server.ids[2...].allSatisfy { $0 == nil })
    }

    @Test func receiptWithoutLocalChangesFinishesWithoutWriting() async throws {
        server.showReceipt = true
        server.next = [No(offline: true)]
        let sameClock = RoutineForm(nil, start: nil, phoneOffset: 0)
        #expect(try await desk.save(sameClock, fields(), in: "dm", []))
        #expect(server.calls.count == 1 && !desk.session.pending)
    }

    @Test(arguments: [false, true])
    func aNewChangeAfterReviewNeedsAnotherLook(_ correction: Bool) async throws {
        if correction {
            await lose()
            server.showReceipt = true
            server.put("made-1", ["name": .string("First")])
            try await desk.save(form(), fields(), in: "dm", try server.list, intent: .check)
        } else {
            let original = try changed(from: nil)
            server.next = [No(offline: true)]
            server.unread = No(offline: true)
            try await save(fields { $0.prompt = "Submitted" }, original)
            server.unread = nil
            try await save(fields { $0.prompt = "Later" }, original)
            #expect(!desk.session.conflict)
        }
        let shown = try #require(desk.recovered)
        let editor = form(shown)
        let local = desk.rebased(over: editor.opened(firstAgent: "a", isChannel: { _ in false }, routines: []))
        server.put(shown.id, ["name": .string("Second")])
        #expect(try await desk.save(editor, local, in: "dm", try server.list) == false)
        #expect(server.calls.count == 1 && desk.session.conflict)
        let latest = try #require(desk.recovered)
        let next = desk.rebased(over: form(latest).opened(firstAgent: "a", isChannel: { _ in false }, routines: []))
        #expect(next.name == "Second" && next.prompt == local.prompt)
        #expect(try await desk.save(form(latest), next, in: "dm", try server.list))
        #expect(try only()["name"] == .string("Second"))
    }

    @Test func aMissingBoundRoutineReportsTheProblemWithoutCreatingAnother() async throws {
        await lose()
        server.showReceipt = true
        try await desk.save(form(), fields(), in: "dm", try server.list, intent: .check)
        let original = try #require(desk.recovered)
        let local = fields { $0.prompt = "Latest" }
        server.empty()
        await #expect(throws: RoutineDesk.MissingRoutine.self) {
            try await desk.save(form(original), local, in: "dm", [])
        }
        #expect(desk.session.pending && desk.local == local && !desk.session.creating)
        #expect(server.calls.count == 1 && server.kept.isEmpty)
    }

    @Test(arguments: [false, true], [false, true])
    func reopenedCreationReviewsNewTextEvenWithTheOriginalSchedule(_ listed: Bool, _ enabled: Bool) async throws {
        await lose()
        server.showReceipt = true
        try await desk.save(form(), fields(), in: "dm", try server.list, intent: .check)
        let mine = fields { $0.prompt = "My later text" }
        desk.edited(mine)
        server.put("made-1", ["prompt": .string("Their later text"), "name": .string("Their title"), "enabled": .bool(enabled)])
        let reopened = RoutineDesk(server, drafts: drafts, routines: listed ? try server.list : [])
        if !listed {
            let local = reopened.rebased(over: fields())
            #expect(try await reopened.save(form(), local, in: "dm", []) == false)
        }
        #expect(reopened.session.conflict && reopened.session.needsClockCorrection)
        #expect(server.calls.count == 1)
        let row = try #require(reopened.recovered)
        let editor = form(row)
        let reviewed = reopened.rebased(over: editor.opened(firstAgent: "a", isChannel: { _ in false }, routines: try server.list))
        #expect(reviewed.name == "Their title" && reviewed.prompt == mine.prompt)
        #expect(try await reopened.save(editor, reviewed, in: "dm", try server.list))
        #expect(try only()["prompt"] == .string(mine.prompt) && time() == "12:00")
        #expect(try only()["enabled"] == .bool(enabled))
    }

    @Test(arguments: [false, true])
    func reopeningBeforeTheListArrivesPreservesTheClockUnlessTheScheduleChanged(_ changed: Bool) async throws {
        await lose()
        server.showReceipt = true
        try await desk.save(form(), fields(), in: "dm", try server.list, intent: .check)
        let reopened = RoutineDesk(server, drafts: drafts)
        var local = reopened.rebased(over: form().opened(firstAgent: "a", isChannel: { _ in false }, routines: []))
        #expect(local == fields())
        local.prompt = "Latest"
        if changed { server.put("made-1", ["schedule": .object(there("17:00"))]) }
        #expect(try await reopened.save(form(), local, in: "dm", []) == false)
        #expect(reopened.session.needsClockCorrection == !changed && server.calls.count == 1)
        #expect(reopened.session.conflict == changed)
        let found = try #require(reopened.recovered)
        let editor = form(found)
        let reviewed = reopened.rebased(over: editor.opened(firstAgent: "a", isChannel: { _ in false }, routines: try server.list))
        #expect(reviewed.time == (changed ? 840 : 540))
        #expect(reviewed.prompt == "Latest")
        #expect(try await reopened.save(editor, reviewed, in: "dm", try server.list))
        #expect(try time() == (changed ? "17:00" : "12:00"))
        #expect(server.calls.count == 2 && server.ids[1] == nil)
    }

    @Test func aReceiptOnAnotherClockWaitsForAnExplicitCorrection() async throws {
        await lose()
        server.showReceipt = true
        #expect(try await desk.save(form(), fields(), in: "dm", try server.list, intent: .check) == false)
        #expect(desk.session.action == .edit && server.calls.count == 1)
        let reopened = RoutineDesk(server, drafts: drafts, routines: try server.list)
        let original = try #require(reopened.recovered)
        let editing = form(original)
        let start = editing.opened(firstAgent: nil, isChannel: { _ in false }, routines: [])
        let local = reopened.rebased(over: start)
        #expect(start.time == 360 && local.time == 540)
        #expect(try await reopened.save(editing, local, in: "dm", try server.list, intent: .check) == false)
        #expect(server.calls.count == 1)
        #expect(try await reopened.save(editing, local, in: "dm", try server.list))
        try #require(server.calls.count == 2)
        #expect(server.ids[1] == nil && server.routine(1)["id"] == .string(original.id))
        #expect(try time() == "12:00")
    }

    @Test func anotherEditorCanChangeTheRoutineDuringTheRead() async throws {
        let original = try changed(from: nil)
        let first = RoutineDesk(server, drafts: drafts, existing: original)
        let f = fields { $0.prompt = "First" }
        server.unreached = true
        #expect(try await first.save(form(original), f, in: "dm", try server.list) == false)
        let newer = RoutineDesk(server, drafts: drafts, existing: original)
        var local = f
        local.prompt = "Later"
        server.onRead = { newer.edited(local) }
        #expect(try await first.save(form(original), f, in: "dm", try server.list) == false)
        #expect(newer.local == local && server.calls.count == 1)
    }

    @Test func explicitRefusalEndsTheAttempt() async throws {
        await lose()
        server.refusing = true
        await #expect(throws: No.self) { try await save() }
        #expect(!desk.session.pending)
        try await save()
        #expect(server.ids[1] == server.ids[0] && server.ids[2] != server.ids[0])
    }

    @Test func deletedSinceItIsSaidToBeGoneAndOnlyTheNextSaveMakesAnother() async throws {
        await lose()
        server.empty()
        do {
            try await save()
            Issue.record("it was made again, and no one was told")
        } catch let no as No { #expect(no.code == "not-found") }
        #expect(server.kept.isEmpty)
        try await save()
        #expect(server.ids[2] != nil && server.ids[2] != server.ids[0])
        #expect(try only()["schedule"] == .object(there("12:00")))
    }

    @Test func refusedAtOnceItIsAnotherRequestTheNextTimeByTheClockTheListTellsThen() async throws {
        await lose(No(offline: false))
        try await save()
        #expect(server.ids[1] != nil && server.ids[1] != server.ids[0])
        #expect(server.calls.count == 2)
        #expect(server.routine(1)["schedule"] == .object(there("12:00")))
    }

    @Test func aServerFromBeforeTheIdsNeverGetsAnImplicitRetry() async throws {
        let old = Server(knowsIds: false)
        let desk = RoutineDesk(old)
        old.next = [No(offline: true)]
        let done = try await desk.save(form(), fields(), in: "dm", [])
        #expect(!done && desk.session.action == .confirm)
        _ = try? await desk.save(form(), fields(), in: "dm", try old.list)
        #expect(old.kept["made-1"]?["schedule"] == .object(there("09:00")))
        #expect(old.calls.count == 1)
    }

    @Test func whenOnlyTheChangeOfItsTimeIsLostTheNextSaveIsThatChangeWithNoId() async throws {
        server.next = [nil, No(offline: true)]
        await #expect(throws: No.self) { try await save() }
        #expect(desk.saved)
        try await save(fields { $0.name = "Evening" })
        #expect(server.calls[2] == ["routine": .object(plus(server.routine(1), ["name": .string("Evening")]))])
        _ = try only()
    }

    // A routine whose time is still to be put right.

    /// It is there at nine on the server, or at noon with only the answer lost, which is nine here.
    private func half(_ f: RoutineFields? = nil, landed: Bool = true) async throws {
        server.meanwhile = { [server] in server.unreached = !landed }
        server.next = landed ? [nil, No(offline: true)] : []
        await #expect(throws: No.self) { try await save(f) }
        #expect(try time() == (landed ? "12:00" : "09:00"))
        #expect(desk.saved)
    }
    private func time() throws -> String? { if case .object(let s)? = try only()["schedule"] { s["time"]?.plain } else { nil } }
    private let theirs: Kept = ["name": .string("Theirs"), "prompt": .string("Another"), "agentId": .string("b"), "conversationId": .string("c")]
    private let ran: Kept = ["enabled": .bool(false), "lastAt": .number(5)]

    @Test(arguments: [true, false])
    func turnedOffOrRunBeforeItsTimeIsPutRightItStaysOff(_ once: Bool) async throws {
        server.meanwhile = { [server] in server.put("made-1", ["enabled": .bool(false)]) }
        try await save(fields { $0.once = once })
        #expect(try only()["enabled"] == .bool(false) && time() == "12:00")
    }

    @Test(arguments: [true, false])
    func itKeepsWhatSomeoneChangedSinceTheAnswerWasLost(_ landed: Bool) async throws {
        try await half(landed: landed)
        server.put("made-1", plus(theirs, ["enabled": .bool(false)]))
        try await save()
        let now = try only()
        #expect(theirs.allSatisfy { now[$0.key] == $0.value })
        #expect(try now["enabled"] == .bool(false) && time() == "12:00")
    }

    @Test(arguments: [there("17:00"), plus(there("12:00"), ["monthDay": .number(5)])])
    func givenAnotherTimeSinceItStaysWithIt(_ schedule: [String: JSON]) async throws {
        try await half()
        server.put("made-1", ["schedule": .object(schedule)])
        try await save(fields { $0.name = "Evening" })
        #expect(try only()["name"] == .string("Evening") && only()["schedule"] == .object(schedule))
    }

    @Test(arguments: [true, false])
    func oneThatRanItsOnlyTimeSinceStaysOffWithAnotherNameAndIsOnAgainWithAnotherTime(_ landed: Bool) async throws {
        var f = fields { $0.once = true }
        try await half(f, landed: landed)
        server.put("made-1", ran)
        f.name = "Evening"
        try await save(f)
        #expect(try only()["name"] == .string("Evening") && only()["enabled"] == .bool(false) && time() == "12:00")
        f.time = 10 * 60
        try await save(f)
        #expect(try only()["enabled"] == .bool(true) && time() == "13:00")
    }

    @Test func itKeepsTheModelSomeoneGaveItSinceAndTakesTheOnePickedHereAlsoTheAgentsAgain() async throws {
        let luna = fields { $0.model = "luna" }
        try await half(luna)
        server.put("made-1", ["model": .string("terra")])
        try await save(luna)
        #expect(try only()["model"] == .string("terra") && time() == "12:00")
    }

    @Test func itTakesTheAgentsModelAgainWhenThatIsPickedSince() async throws {
        try await half(fields { $0.model = "luna" })
        try await save()
        #expect(try only()["model"] == JSON.null && time() == "12:00")
    }

    @Test func oneThatRanAtTheTimePickedSinceWithThatAnswerLostTooDoesNotRunAgain() async throws {
        var f = fields { $0.once = true }
        try await half(f)
        f.time = 10 * 60
        await lose(No(offline: true), f)
        server.put("made-1", ran)
        try await save(f)
        #expect(try only()["enabled"] == .bool(false) && time() == "13:00")
    }

    @Test func itTakesWhatThisPersonWroteSinceAlsoWhatTheyPutBackOnceItMayHaveGotThere() async throws {
        try await half()
        await lose(No(offline: true), fields { ($0.name, $0.enabled, $0.time) = ("Evening", false, 10 * 60) })
        #expect(try only()["name"] == .string("Evening") && only()["enabled"] == .bool(false) && time() == "13:00")
        try await save()
        #expect(try only()["name"] == .string("Morning") && only()["enabled"] == .bool(true) && time() == "12:00")
    }

    @Test func itIsNotSavedOverWhatCannotBeReadAndIsOnceItCan() async throws {
        try await half()
        server.put("made-1", ["name": .string("Theirs")])
        server.unread = No(offline: true)
        let before = server.calls.count
        await #expect(throws: No.self) { try await save() }
        #expect(server.calls.count == before && desk.saved)
        server.unread = nil
        try await save()
        #expect(try only()["name"] == .string("Theirs") && time() == "12:00")
    }

    @Test func refusedWithTheRoutineStillThereItIsTheSameOneInTheNextSave() async throws {
        try await half(landed: false)
        server.refusing = true
        let f = fields { $0.name = "Evening" }
        await #expect(throws: No.self) { try await save(f) }
        #expect(!server.refusing && desk.saved)
        try await save(f)
        #expect(try only()["id"] == .string("made-1") && only()["name"] == .string("Evening") && time() == "12:00")
    }

    @Test func deletedSinceItIsSaidToBeGoneByTheServerAndOnlyTheNextSaveMakesAnother() async throws {
        await lose()
        try await half()
        server.empty()
        server.unreached = true
        await #expect(throws: No.self) { try await save() }
        #expect(desk.saved) // no one said that it is gone
        await #expect(throws: No.self) { try await save() }
        #expect(server.kept.isEmpty && !desk.saved)
        try await save()
        #expect(try only()["name"] == .string("Morning") && time() == "12:00")
    }

    @Test func oneThereWasTooTurnedOnWhereNothingToldTheClockAndWithAnotherTimePicked() async throws {
        server.put("r", [
            "name": .string("Morning"), "agentId": .string("a"), "conversationId": .string("dm"), "prompt": .string("Sum up"), "enabled": .bool(false),
            "schedule": .object(plus(there("12:00"), ["once": .bool(true)])),
        ])
        let existing = try #require(try server.list.first)
        let f = fields { $0.once = true }
        server.next = [nil, No(offline: true)]
        await #expect(throws: No.self) { try await save(f, existing) }
        server.put("r", plus(ran, ["name": .string("Theirs")]))
        try await save(f, existing)
        #expect(try only()["name"] == .string("Theirs") && only()["enabled"] == .bool(false) && time() == "12:00")
    }

    @Test(arguments: [false, true])
    func lostEditNeedsReviewWhenAnotherPersonChangesTheRoutine(_ edited: Bool) async throws {
        let existing = try changed(from: nil)
        server.next = [No(offline: true)]
        server.unread = No(offline: true)
        try await save(fields { $0.prompt = "Submitted" }, existing)
        server.unread = nil
        server.put("r", ["name": .string("Theirs"), "prompt": .string("Someone else")])
        let prompt = edited ? "My latest words" : "Submitted"
        try await save(fields { $0.prompt = prompt }, existing)
        #expect(server.calls.count == 1)
        #expect(desk.session.action == .edit && desk.session.conflict)
        let item = try #require(desk.recovered)
        let editor = form(item)
        let local = desk.rebased(over: editor.opened(firstAgent: "a", isChannel: { _ in false }, routines: []))
        #expect(local.name == "Theirs" && local.prompt == prompt)
        #expect(try await desk.save(editor, local, in: "dm", try server.list))
        #expect(server.calls.count == 2)
        #expect(try only()["name"] == .string("Theirs") && only()["prompt"] == .string(prompt))
    }

    @Test func aRestoredReviewKeepsOnlyTheFieldsEditedHere() async throws {
        let original = try changed(from: nil)
        let edit = RoutineDesk(server, drafts: drafts, existing: original)
        server.next = [No(offline: true)]
        server.meanwhile = { [server] in
            server.put("r", ["name": .string("First change"), "schedule": .object(there("13:00", [2, 4]))])
        }
        let f = fields { $0.prompt = "Local"; $0.time = 600 }
        try await edit.save(form(original), f, in: "dm", try server.list)
        let item = try #require(edit.recovered)
        var shown = edit.rebased(over: form(item).opened(firstAgent: "a", isChannel: { _ in false }, routines: []))
        #expect(shown.days == [2, 4] && shown.time == 600)
        edit.edited(shown)
        shown.prompt = "Later"
        edit.edited(shown)
        server.put("r", ["name": .string("Second change")])
        let latest = try #require(try server.list.first)
        let next = RoutineDesk(server, drafts: drafts, existing: latest, routines: [latest])
        let resumed = next.rebased(over: form(latest).opened(firstAgent: "a", isChannel: { _ in false }, routines: []))
        #expect(resumed.name == "Second change" && resumed.prompt == "Later")
    }

    @Test func aChangeToARoutineHasNoIdLostOrNot() async throws {
        server.put("r", ["name": .string("Morning"), "agentId": .string("a"), "conversationId": .string("dm"), "prompt": .string("Sum up"), "enabled": .bool(true), "schedule": .object(there("12:00"))])
        let existing = try #require(try server.list.first)
        let f = fields { $0.name = "Evening" }
        server.next = [No(offline: true)]
        try await save(f, existing)
        #expect(server.calls.count == 1 && server.ids == [nil] && !desk.session.pending)
        #expect(server.routine(0)["id"] == .string("r") && server.routine(0)["name"] == .string("Evening"))
        #expect(server.routine(0)["wasEnabled"] == .bool(true) && server.routine(0)["wasSchedule"] == .object(there("12:00")))
    }

    @Test(arguments: [(nil, "luna"), ("luna", nil)] as [(String?, String?)])
    func aChangeTakesTheModelItOpenedWithOnceAnotherOnesSaveGotNoAnswer(_ was: String?, _ picked: String?) async throws {
        let existing = try changed(from: was)
        server.next = [No(offline: true)]
        server.unreached = true
        try await save(fields { $0.model = picked }, existing)
        try await save(fields { $0.model = was }, existing)
        #expect(try only()["model"] == (was.map(JSON.string) ?? JSON.null))
    }

    @Test func aChangeOfAnythingElseInDoubtTakesNoModel() async throws {
        let existing = try changed(from: "luna")
        server.next = [No(offline: true)]
        for name in ["Evening", "Night"] {
            try? await save(fields { ($0.name, $0.model) = (name, "luna") }, existing)
        }
        #expect(server.calls.count == 2 && server.routine(0)["model"] == nil && server.routine(1)["model"] == nil)
    }

    private func changed(from model: String?) throws -> Routine {
        server.put("r", [
            "name": .string("Morning"), "agentId": .string("a"), "conversationId": .string("dm"), "prompt": .string("Sum up"), "enabled": .bool(true),
            "schedule": .object(there("12:00")), "model": model.map(JSON.string) ?? JSON.null,
        ])
        return try #require(try server.list.first)
    }
}
