import Foundation
import Testing
@testable import TucanoCore

@MainActor private final class FormsServer {
    let server = UUID()
    var saved: Data?
    var now: Int64 = 1_800_000_000_000
    var calls: [String] = []
    var writes: [[String: JSON]] = []
    var receipts: [String: String] = [:]
    var failure: No? = No(offline: true)
    var failRead = false
    var empty = false
    var failBegin = false
    var onRead: (() -> Void)?
    var onSave: (() -> Void)?
    var onBegin: (() -> Void)?
    var intercept: (method: String, answer: @MainActor () async throws -> JSON?)?
    var body = "First"
    lazy var book = SkillBook(request)
    var skill: JSON {
        .object(["id": .string("mine"), "name": .string("test"), "description": .string("When"),
                 "body": .string(body), "updatedAt": .number(42)])
    }

    func open(person: String = "person", methods: Set<String> = ["beginFormSave", "skillMade"]) -> FormDrafts {
        let drafts = FormDrafts(request: request) { self.saved = $0 }
        drafts.open(server: server, person: person, served: Served(methods), saved: saved)
        return drafts
    }

    func editor(_ drafts: FormDrafts) -> SkillDesk {
        let desk = SkillDesk(book, nil, drafts: drafts)
        desk.form.name = "test"
        desk.form.description = "When"
        desk.form.body = "First"
        return desk
    }

    func request(_ method: String, _ params: [String: JSON]) async throws -> JSON? {
        calls.append(method)
        if let intercept, intercept.method == method {
            self.intercept = nil
            return try await intercept.answer()
        }
        switch method {
        case "beginFormSave":
            #expect(params.isEmpty)
            onBegin?()
            if failBegin { return .string("invalid") }
            return .string("form1:\(now):" + UUID().uuidString.lowercased())
        case "skillMade":
            let id = try #require(params["clientId"]?.plain)
            #expect(params.count == 1)
            return receipts[id].map(JSON.string) ?? .null
        case "listSkills":
            onRead?()
            if failRead { throw No(offline: true) }
            return .array(empty ? [] : [skill])
        case "saveSkill":
            writes.append(params)
            onSave?()
            if let failure { throw failure }
            return skill
        default: Issue.record("Unexpected method: \(method)"); return nil
        }
    }
}

@MainActor struct FormDraftsTests {
    private let server = FormsServer()

    @Test func sharedCasesExerciseTheEditorsDecision() throws {
        struct Example: Decodable {
            let result, action, name: String
            let changed, protectedWindow: Bool
        }
        let path = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../form-draft-cases.json")
        let cases = try JSONDecoder().decode([Example].self, from: Data(contentsOf: path.standardizedFileURL))
        try #require(!cases.isEmpty)
        for example in cases {
            let result = try #require(FormResult(rawValue: example.result))
            let action = FormDrafts.decision(result, changed: example.changed, protectedWindow: example.protectedWindow)
            #expect(action.rawValue == example.action, "\(example.name)")
        }
    }

    @Test func onlyAnExplicitRetryUsesTheSameReceiptAfterCheckingAgain() async throws {
        let desk = server.editor(server.open())
        #expect(await desk.save() == false)
        #expect(server.calls == ["beginFormSave", "saveSkill", "skillMade", "listSkills", "beginFormSave"])
        #expect(desk.session.action == .retry && desk.new)
        #expect(await desk.save() == false)
        #expect(server.writes.count == 1)
        server.failure = nil
        server.now += FormDrafts.week - 1
        #expect(await desk.save(.retry))
        try #require(server.writes.count == 2)
        #expect(server.writes[1] == server.writes[0] && server.saved == nil)
    }

    @Test(arguments: [true, false])
    func reopenFindsOriginalAndWaitsForTheClick(_ conflict: Bool) async throws {
        let first = server.editor(server.open())
        #expect(await first.save() == false)
        first.form.body = "Local"
        let id = try #require(server.writes.first?["clientId"]?.plain)
        server.now += FormDrafts.week
        server.receipts[id] = "mine"
        if conflict { server.body = "External" }
        let desk = SkillDesk(server.book, nil, drafts: server.open())
        #expect(desk.form.body == "Local")
        #expect(await desk.save(.check) == false)
        #expect(!desk.new && desk.form.body == "Local" && desk.session.conflict == conflict)
        #expect(server.writes.count == 1)
        if conflict { #expect(await desk.save() == false) }
        server.failure = nil
        let clicked = conflict ? await desk.saveOver() : await desk.save()
        #expect(clicked)
        let edit = try #require(server.writes.last)
        #expect(edit["expectedAt"] == .number(42) && edit["clientId"] == nil)
        #expect(edit["skill"]?["id"] == .string("mine"))
    }

    @Test(arguments: [false, true])
    func knownReceiptBlocksAnotherCreationUntilTheListCatchesUp(_ failed: Bool) async throws {
        let desk = server.editor(server.open())
        #expect(await desk.save() == false)
        let id = try #require(server.writes.first?["clientId"]?.plain)
        server.receipts[id] = "mine"
        server.failRead = failed
        server.empty = true
        desk.form.body = "Local"
        #expect(await desk.save(.another) == false)
        #expect(desk.session.action == nil && server.writes.count == 1)
        server.receipts = [:]
        let reopened = SkillDesk(server.book, nil, drafts: server.open())
        #expect(await reopened.save(.another) == false)
        #expect(reopened.session.action == nil && server.writes.count == 1)
        server.empty = false
        server.failRead = false
        #expect(await reopened.save(.check) == false)
        #expect(reopened.session.action == .edit && reopened.form.body == "Local")
    }

    @Test func expirationAtWriteKeepsTheEarlierUncertainAttempt() async throws {
        let desk = server.editor(server.open())
        #expect(await desk.save() == false)
        server.failure = No(offline: false, code: "form-expired")
        #expect(await desk.save(.retry) == false)
        #expect(desk.session.action == .confirm)
        let reopened = SkillDesk(server.book, nil, drafts: server.open())
        #expect(await reopened.save(.retry) == false)
        #expect(reopened.form.body == "First" && server.writes.count == 2)
        let id = try #require(server.writes.first?["clientId"]?.plain)
        server.receipts[id] = "mine"
        #expect(await reopened.save(.check))
        #expect(server.saved == nil && server.writes.count == 2)
    }

    @Test(arguments: [Int64(-1), FormDrafts.week, FormDrafts.week + 1])
    func uncoveredTimeRequiresConfirmationAndRetainsText(_ delta: Int64) async {
        let desk = server.editor(server.open())
        #expect(await desk.save() == false)
        server.now += delta
        #expect(await desk.save(.retry) == false)
        #expect(desk.session.action == .confirm && server.writes.count == 1)
        #expect(SkillDesk(server.book, nil, drafts: server.open()).form.body == "First")
        desk.session.discard()
        #expect(server.saved == nil)
    }

    @Test func detachedReceiptHasNoWordsAndNotifiesOnlyOnce() async throws {
        let desk = server.editor(server.open())
        #expect(await desk.save() == false)
        let id = try #require(server.writes.first?["clientId"]?.plain)
        desk.form.body = "Second"
        #expect(await desk.save(.retry) == false)
        #expect(server.writes.count == 1 && desk.session.action == .confirm)
        server.failure = nil
        #expect(await desk.save(.another))
        #expect(server.writes.last?["clientId"] != .string(id))
        let bytes = try #require(server.saved)
        let data = String(decoding: bytes, as: UTF8.self)
        #expect(data.contains(id) && !data.contains("First") && !data.contains("Second"))
        let drafts = server.open()
        server.receipts[id] = "mine"
        await drafts.checkDetached(.skill) { [] }
        #expect(drafts.notice(.skill) == nil)
        await drafts.checkDetached(.skill) { ["mine"] }
        let notice = try #require(drafts.notice(.skill))
        #expect(notice.item == "mine" && !drafts.pending(.skill))
        drafts.dismiss(notice)
        await drafts.checkDetached(.skill) { ["mine"] }
        #expect(drafts.notice(.skill) == nil && server.saved == nil)
    }

    @Test(arguments: [false, true])
    func switchingServersRetiresLiveEditorsBeforeErasing(_ locked: Bool) async {
        let old = server.open()
        let editor = server.editor(old)
        #expect(await editor.save() == false)
        let other = FormsServer()
        let untouched = other.editor(other.open())
        #expect(await untouched.save() == false)
        FormDrafts.forget(server: server.server) {
            #expect(!editor.session.current)
            if locked { throw CocoaError(.fileWriteNoPermission) }
            server.saved = nil
        }
        editor.form.body = "Late edit"
        old.access(.skill, allowed: true, items: nil, agents: [], conversations: [])
        #expect(!old.pending(.skill))
        let fresh = server.open()
        #expect(!fresh.pending(.skill) && server.saved == nil)
        let next = server.editor(fresh)
        #expect(await next.save() == false)
        next.form.body = "New visit"
        old.open(server: server.server, person: "person", served: Served(), saved: server.saved)
        #expect(!old.pending(.skill))
        old.clear()
        old.access(.skill, allowed: false, items: [], agents: [], conversations: [])
        #expect(SkillDesk(server.book, nil, drafts: server.open()).form.body == "New visit")
        #expect(untouched.session.current && other.saved != nil)
    }

    @Test(arguments: [false, true], [false, true])
    func retiredSignOutErasesOnlyTheVisitThatStillOwnsTheFiles(_ returned: Bool, _ stopped: Bool) async throws {
        let old = OfflineVisit(server: server.server)
        #expect(old.confirm())
        let editor = server.editor(server.open())
        #expect(await editor.save() == false)
        OfflineVisit.leave(server.server)
        FormDrafts.forget(server: server.server) { server.saved = nil }
        let other = FormsServer()
        let active = other.editor(other.open())
        #expect(await active.save() == false)
        if returned { #expect(OfflineVisit(server: server.server).confirm()) }
        let next = returned ? server.open() : nil
        if let next { #expect(await server.editor(next).save() == false) }
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appending(path: "recent")
        try Data([1]).write(to: file)
        let id = server.server.uuidString
        var cleared = false
        let places = ReadingPlaces(server: id, kept: nil, person: "me") { cleared = $0 == nil }
        old.signOut(stopped: stopped) { scope in
            #expect(scope == .previous)
            ReadingPlaces.erase(id)
            FormDrafts.forget(server: server.server, retire: false) { server.saved = nil }
            try? FileManager.default.removeItem(at: folder)
            places.left()
        }
        #expect(cleared == !returned)
        #expect(FileManager.default.fileExists(atPath: file.path) == returned)
        #expect((server.saved != nil) == returned)
        #expect(!editor.session.current && active.session.current && other.saved != nil)
        if let next { #expect(next.pending(.skill)) }
    }

    @Test func anUnverifiedReturnDoesNotBlockLateSignOut() {
        let old = OfflineVisit(server: server.server)
        #expect(old.confirm())
        OfflineVisit.leave(server.server)
        let next = OfflineVisit(server: server.server)
        var pending = ["queued"]
        let id = server.server.uuidString
        var saved: Data?
        func reopen() -> ReadingPlaces {
            ReadingPlaces(server: id, kept: saved, person: "person") { saved = $0 }
        }
        let places = reopen()
        let previous = places.visit("chat/c")
        let row = ReadingPlace(at: 11, id: "c2", offset: -20)
        places.keep(previous, .at(row))
        #expect(reopen().of("chat/c") == row)
        next.discardCopy = {
            pending.removeAll()
            places.left()
        }
        var erased = false
        old.signOut(stopped: true) { scope in
            #expect(scope == .previous)
            erased = true
            ReadingPlaces.erase(id)
            FormDrafts.forget(server: server.server, retire: false) {}
        }
        #expect(erased)
        #expect(pending.isEmpty)
        places.keep(places.visit("chat/c"), .at(row))
        #expect(saved == nil)
        #expect(next.confirm())
        #expect(server.editor(server.open()).session.current)
        places.opened("person", ["c"])
        places.keep(previous, .at(row))
        #expect(saved == nil)
        places.keep(places.visit("chat/c"), .at(row))
        #expect(reopen().of("chat/c") == row)
    }

    @Test func aLiveSnapshotAfterSignOutCanStartANewEditorInTheSameStore() async {
        let forms = server.open()
        let previous = server.editor(forms)
        #expect(await previous.save() == false)
        let visit = OfflineVisit(server: server.server)
        #expect(visit.confirm())
        visit.signOut(stopped: false) { scope in
            #expect(scope == .current)
            FormDrafts.forget(server: server.server, retire: false) { server.saved = nil }
        }
        #expect(visit.confirm())
        forms.open(server: server.server, person: "person", served: Served(["beginFormSave", "skillMade"]), saved: server.saved)
        let newEditor = server.editor(forms)
        #expect(!previous.session.current && !forms.pending(.skill) && newEditor.session.current)
        #expect(await newEditor.save() == false)
        #expect(server.writes.count == 2 && forms.pending(.skill))
    }

    @Test func confirmedSignOutWithPickerOpenClearsTheCopy() {
        let old = OfflineVisit(server: server.server)
        #expect(old.confirm())
        var erased = false
        old.signOut(stopped: true) { scope in erased = scope == .previous }
        #expect(erased)
    }

    @Test func leavingThePickerWithoutSwitchingPreservesTheAttempt() async throws {
        let drafts = server.open()
        let desk = server.editor(drafts)
        #expect(await desk.save() == false)
        drafts.suspend()
        #expect(!desk.session.current && server.saved != nil)
        #expect(server.open().pending(.skill))
        FormDrafts.forget(server: server.server) { throw CocoaError(.fileWriteNoPermission) }
        #expect(!server.open().pending(.skill) && server.saved == nil)
    }

    @Test func closedOrRevokedEditorsIgnoreLateAnswers() async {
        let drafts = server.open()
        let desk = server.editor(drafts)
        server.onRead = { drafts.access(.skill, allowed: false, items: nil, agents: [], conversations: []) }
        #expect(await desk.save() == false)
        #expect(!desk.session.current && desk.notice == nil && server.saved == nil)
        server.onRead = nil
        let next = server.open()
        let another = server.editor(next)
        server.onSave = { next.clear() }
        server.failure = nil
        #expect(await another.save() == false)
        #expect(!another.session.current && another.notice == nil && server.saved == nil)
    }

    @Test func accountMismatchAndInvalidIssuanceNeverWrite() async {
        let desk = server.editor(server.open())
        #expect(await desk.save() == false)
        let other = server.open(person: "other")
        #expect(!other.pending(.skill) && server.saved == nil)
        server.failBegin = true
        #expect(await server.editor(other).save() == false)
        #expect(server.writes.count == 1 && server.saved == nil)
    }

    @Test func theStoreChecksOnSnapshotAndBothListUpdatesWithoutAnEditor() throws {
        let app = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../Tucano")
        let source = try String(contentsOf: app.appending(path: "Store.swift").standardizedFileURL, encoding: .utf8)
        let opening = try #require(source.range(of: "forms.open(server:"))
        let opened = source[opening.upperBound...].prefix(420)
        #expect(opened.contains("skillBook.listed ="))
        #expect(opened.contains("formAccess(.skill, listed: true)"))
        #expect(opened.contains("formAccess(.routine, listed: !withdrawn.contains(.routines))"))
        let list = try #require(source.range(of: "routines = read"))
        #expect(source[list.upperBound...].prefix(130).contains("formAccess(.routine, listed: true)"))
        #expect(source.contains("await forms.checkDetached(kind)"))
        #expect(source.contains("if phase == .signedOut {\n                eraseOffline()"))
        #expect(source.contains("offlineVisit.signOut(stopped: stopped)"))
        #expect(source.contains("catch Link.Failure.signedOut {\n            if owner == reader { signedOut() }"))
        #expect(source.contains("guard !stopped, owner == reader, phase != .signedOut else { return false }"))
        #expect(source.contains("await reloading?.value\n            guard !stopped, owner == reader else { return }"))
        #expect(source.contains("guard !stopped, owner == reader else { return }\n            tellViewing()"))
        #expect(source.contains("if stopped { eraseOffline() }"))
        let discard = try #require(source.range(of: "private func discardUnverifiedCache()"))
        let chats = try #require(source.range(of: "private func discardChatDrafts()"))
        let dropping = source[discard.upperBound..<chats.lowerBound]
        #expect(dropping.contains("discardChatDrafts()"))
        #expect(dropping.contains("copying.drop()"))
        #expect(dropping.contains("offline.reset()"))
        #expect(dropping.contains("places.left()"))
        #expect(source[chats.upperBound...].prefix(150).contains("for draft in openDrafts.values { draft.discard() }"))
        let stop = try #require(source.range(of: "func stop() {"))
        let erase = try #require(source.range(of: "private func eraseOffline()"))
        #expect(!source[stop.upperBound..<erase.lowerBound].contains("task?.cancel()"))
        let root = try String(contentsOf: app.appending(path: "Root.swift").standardizedFileURL, encoding: .utf8)
        let body = try #require(root.range(of: "var body: some View {"))
        let end = try #require(root.range(of: "private func finishSignIn()"))
        #expect(root[body.upperBound..<end.lowerBound].contains("store.stop()"))
        #expect(source.contains("Offline.erase(server.id, scope: scope)"))
        #expect(source.contains("forms.suspend()"))
        let home = try String(contentsOf: app.appending(path: "Home.swift").standardizedFileURL, encoding: .utf8)
        #expect(home.contains("OfflineVisit.leave(previous)"))
        #expect(home.contains("Offline.forgetForms(previous)"))
        #expect(source.contains("guard offlineVisit.confirm() else { return false }"))
        #expect(source.contains("offlineVisit.discardCopy = { [weak self] in self?.discardUnverifiedCache() }"))
        let offline = try String(contentsOf: app.appending(path: "Offline.swift").standardizedFileURL, encoding: .utf8)
        let queue = try #require(offline.range(of: "func queue(_ draft: ChatDraft"))
        let put = try #require(offline[queue.upperBound...].range(of: "try offline.put("))
        #expect(offline[queue.upperBound..<put.lowerBound].contains("guard !stopped, !draft.discarded, canCompose(conversation)"))
        let cleanup = try #require(offline.range(of: "static func erase("))
        let files = try #require(offline.range(of: "ReadingPlaces.erase("))
        let reset = try #require(offline[cleanup.upperBound...].range(of: "forgetForms(id, retire:"))
        // Both must run before returning for a previous visit.
        #expect(files.lowerBound < reset.lowerBound)
        let previous = try #require(offline[cleanup.upperBound...].range(of: "if scope == .previous"))
        #expect(reset.lowerBound < previous.lowerBound)
    }

    @Test func losingOneConversationPurgesOnlyItsDraft() async throws {
        let drafts = server.open()
        let routine = FormSession(drafts, .routine, "original")
        var fields = RoutineFields()
        fields.name = "Morning"
        fields.agentId = "agent"
        let destination = RoutineDestination(conversation: "dm", offset: 0, phoneOffset: -180)
        _ = try await routine.stage(.routine(fields), id: "original", destination: destination, intent: .save)
        let skill = server.editor(drafts)
        #expect(await skill.save() == false)
        drafts.access(.routine, allowed: true, items: ["original"], agents: ["agent"], conversations: [])
        #expect(!routine.current && routine.action == .clear)
        #expect(skill.session.current && skill.session.pending)
        let reopened = server.open()
        #expect(!reopened.pending(.routine, "original") && reopened.pending(.skill))
    }

    @Test(arguments: [true, false])
    func failedRemovalCannotRestoreRevokedTextAfterRestart(_ signOut: Bool) async throws {
        let seed = server.open()
        let routine = FormSession(seed, .routine, "original")
        var fields = RoutineFields()
        fields.agentId = "agent"
        let destination = RoutineDestination(conversation: "channel", offset: 0, phoneOffset: 0)
        _ = try await routine.stage(.routine(fields), id: "original", destination: destination, intent: .save)
        #expect(await server.editor(seed).save() == false)
        let old = try #require(server.saved)
        let locked = FormDrafts(request: server.request, server: server.server) { _ in throw CocoaError(.fileWriteNoPermission) }
        locked.open(server: server.server, person: "person", served: Served(), saved: old)
        if signOut { locked.clear() }
        else { locked.access(.routine, allowed: true, items: ["original"], agents: ["agent"], conversations: []) }
        #expect(locked.storageProblem && server.saved == old)
        let reopened = server.open()
        #expect(!reopened.pending(.routine, "original"))
        #expect(reopened.pending(.skill) == !signOut)
        #expect(server.saved != old)
        #expect(!server.open().pending(.routine, "original"))
    }

    @Test(arguments: ["before opening", "while locked", "after discard", "after a failed edit"])
    func revocationSurvivesAnUnavailableFile(_ when: String) async throws {
        let seed = server.open()
        let routine = FormSession(seed, .routine, "original")
        var fields = RoutineFields()
        fields.agentId = "agent"
        let destination = RoutineDestination(conversation: "channel", offset: 0, phoneOffset: 0)
        _ = try await routine.stage(.routine(fields), id: "original", destination: destination, intent: .save)
        if when == "after a failed edit" {
            fields.place = "revoked"
            routine.update(.routine(fields))
        }
        #expect(await server.editor(seed).save() == false)
        let locked = FormDrafts(request: server.request, server: server.server) { _ in throw CocoaError(.fileWriteNoPermission) }
        if when == "before opening" { locked.clear() }
        else {
            func read() throws -> Data? {
                if when == "while locked" { throw CocoaError(.fileReadNoPermission) }
                return server.saved
            }
            locked.open(server: server.server, person: "person", served: Served(), saved: try read())
            if when == "after discard" { FormSession(locked, .routine, "original").discard() }
            if when == "after a failed edit" {
                fields.place = "permitted"
                FormSession(locked, .routine, "original").update(.routine(fields))
                locked.access(.routine, allowed: true, items: ["original"], agents: ["agent"], conversations: ["channel", "permitted"])
            } else {
                locked.access(.routine, allowed: true, items: ["original"], agents: ["agent"], conversations: [])
            }
        }
        let reopened = server.open()
        #expect(!reopened.pending(.routine, "original"))
        #expect(reopened.pending(.skill) == (when != "before opening"))
    }

    @Test func missingReceiptMethodCannotAuthorizeAnOtherwiseDatedRetry() async {
        let desk = server.editor(server.open(methods: ["beginFormSave"]))
        #expect(await desk.save() == false)
        #expect(await desk.save(.retry) == false)
        #expect(server.writes.count == 1 && desk.session.action == .confirm)
    }

    @Test func losingTheDestinationDuringIssuanceStopsTheWrite() async {
        let drafts = server.open()
        let session = FormSession(drafts, .routine, nil)
        var fields = RoutineFields()
        fields.agentId = "agent"
        let destination = RoutineDestination(conversation: "dm", offset: 0, phoneOffset: 0)
        server.onBegin = {
            drafts.access(.routine, allowed: true, items: [], agents: ["agent"], conversations: [])
        }
        let staged = try? await session.stage(.routine(fields), id: nil, destination: destination, intent: .save)
        #expect(staged == nil && !session.current && server.saved == nil)
    }

    @Test func aFailedLocalWriteDoesNotDispatchOrInventAPendingSave() async {
        let drafts = FormDrafts(request: server.request) { _ in throw No(offline: true) }
        drafts.open(server: server.server, person: "person", served: Served(["beginFormSave"]), saved: nil)
        let desk = server.editor(drafts)
        #expect(await desk.save() == false)
        #expect(drafts.storageProblem && !desk.session.pending && server.writes.isEmpty)
    }

    @Test(arguments: ["beginFormSave", "skillMade", "saveSkill", "refusal"])
    func oldAnswerCannotReplaceANewerAttempt(_ method: String) async throws {
        let drafts = server.open()
        let first = server.editor(drafts)
        if method == "skillMade" { #expect(await first.save() == false) }
        var secondId: String?
        server.intercept = (method == "refusal" ? "saveSkill" : method, { [server] in
            let next = SkillDesk(server.book, nil, drafts: drafts)
            next.form.name = "next"
            next.form.description = "Next description"
            next.form.body = "Later"
            #expect(await next.save(method == "beginFormSave" ? .save : .another) == false)
            secondId = try #require(next.session.attempt?.clientId)
            switch method {
            case "beginFormSave": return .string("form1:1800000000000:" + UUID().uuidString.lowercased())
            case "skillMade": return .string("mine")
            case "refusal": throw No(offline: false, code: "not-found")
            default: return server.skill
            }
        })
        #expect(await first.save(method == "skillMade" ? .check : .save) == false)
        #expect(first.notice == nil || method == "skillMade")
        first.session.discard()
        let restored = SkillDesk(server.book, nil, drafts: server.open())
        #expect(secondId != nil && restored.session.attempt?.clientId == secondId)
        #expect(restored.new && restored.form.body == "Later" && !restored.session.waitingForList)
    }

    @Test func anotherEditorCanChangeTheSkillDuringTheRead() async throws {
        let drafts = server.open()
        let first = server.editor(drafts)
        #expect(await first.save() == false)
        let id = try #require(first.session.attempt?.clientId)
        server.receipts[id] = "mine"
        server.onRead = { [server] in
            let newer = SkillDesk(server.book, nil, drafts: drafts)
            newer.form.body = "Written while reading"
        }
        #expect(await first.save(.check) == false)
        let restored = SkillDesk(server.book, nil, drafts: server.open())
        #expect(restored.form.body == "Written while reading")
        #expect(server.writes.count == 1)
    }

    @Test func bindingACreationDoesNotHideAnIndependentEditOfItsTarget() async throws {
        let drafts = server.open()
        let first = server.editor(drafts)
        #expect(await first.save() == false)
        first.form.body = "Later"
        let id = try #require(first.session.attempt?.clientId)
        let existing = try server.skill.decode(Skill.self)
        let edit = SkillDesk(server.book, existing, drafts: drafts)
        edit.form.body = "Independent"
        #expect(await edit.save() == false)
        server.receipts[id] = existing.id
        #expect(await first.save(.check) == false)
        let reopened = server.open()
        let direct = SkillDesk(server.book, existing, drafts: reopened)
        #expect(direct.form.body == "Independent")
        direct.session.discard()
        let recovered = SkillDesk(server.book, nil, drafts: reopened)
        #expect(!recovered.new && recovered.form.body == "Later")
    }

    @Test(arguments: [true, false])
    func unreadableJournalBlocksWritesUntilItsProtectedDataReturns(_ locked: Bool) async throws {
        let first = server.editor(server.open())
        #expect(await first.save() == false)
        first.form.body = "Draft before locking"
        let saved = try #require(server.saved)
        let drafts = FormDrafts(request: server.request) { [server] in server.saved = $0 }
        let methods = Served(["beginFormSave", "skillMade"])
        func read() throws -> Data? {
            if locked { throw CocoaError(.fileReadNoPermission) }
            return Data("truncated".utf8)
        }
        drafts.open(server: server.server, person: "person", served: methods, saved: try read())
        #expect(drafts.storageProblem)
        #expect(await server.editor(drafts).save() == false)
        #expect(server.writes.count == 1 && server.saved == saved)
        drafts.open(server: server.server, person: "person", served: methods, saved: saved)
        let reopened = SkillDesk(server.book, nil, drafts: drafts)
        #expect(!drafts.storageProblem && reopened.form.body == "Draft before locking")
    }

    @Test func refusalStartsANewRequest() async {
        let desk = server.editor(server.open())
        server.failure = No(offline: false, code: "not-found")
        #expect(await desk.save() == false)
        #expect(desk.session.action == .fresh && !desk.session.pending)
        server.failure = nil
        #expect(await desk.save())
        #expect(server.writes.first?["clientId"] != server.writes.last?["clientId"])
    }
}
