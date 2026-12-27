import Foundation
import Testing
@testable import TucanoCore

/// The link that lets several people in: what became of it, making another and turning it off.
@MainActor @Suite("The desk of the link for several people")
struct SharedInviteDeskTests {
    private let code = "AbCdEfGhIjKlMnOpQrStUv"
    private let owner = InviteRights(role: "owner", permissions: ["invite_members"])
    private let admin = InviteRights(role: "admin", permissions: ["invite_members"])
    private let member = InviteRights(role: "member", permissions: ["invite_members"])
    private let server = InviteServer()
    private let desk: SharedInviteDesk
    private let none = #"{"available":true}"#
    private var made: String { #"{"id":"l2","code":"\#(code)","expiresAt":9}"# }

    init() { desk = SharedInviteDesk(server, origin: URL(string: "https://ana.example.com")!) }

    private func here(_ teams: String = "[]") throws -> InviteChoices {
        InviteChoices(agents: [], conversations: [], teams: try JSONDecoder().decode([InviteTeam].self, from: Data(teams.utf8)))
    }

    private func has(_ id: String, status: String = "open") -> String {
        #"{"available":true,"link":{"id":"\#(id)","createdBy":"p1","createdAt":1,"expiresAt":9,"joined":2,"picked":true,"status":"\#(status)","teams":["Vendas"]}}"#
    }

    /// The desk of someone who read this, as the first call.
    private func opened(_ state: String, _ rights: InviteRights? = nil) async throws {
        desk.follow(rights ?? owner)
        async let reading: Void = desk.read()
        try await server.ok(0, state)
        await reading
    }

    private func make(_ draft: InviteDraft = InviteDraft(), _ now: InviteRights? = nil) async throws -> MadeInvite? {
        try await desk.make(draft, opened: now ?? owner, now: now ?? owner, here: try here(), seen: desk.state?.link)
    }

    private func isForm() -> Bool { if case .form = desk.face { true } else { false } }
    private func isTaken() -> Bool { if case .taken = desk.face { true } else { false } }
    private func isWaiting() -> Bool { if case .waiting = desk.face { true } else { false } }

    @Test("who made it, until when and how many came in; an unknown status lets no one in") func reads() async throws {
        try await opened(has("l1"), admin)
        let link = try #require(desk.state?.link)
        #expect(link.createdBy == "p1" && link.expiresAt == 9 && link.joined == 2 && link.picked && link.status == .open && link.teams == ["Vendas"])
        async let reading: Void = desk.read()
        try await server.ok(1, has("l1", status: "paused"))
        await reading
        #expect(desk.state?.link?.status == .stale)
    }

    @Test("why one stopped by itself, and never what someone asked for", arguments: [
        ("maker", SharedInviteState.Stop.maker), ("person-gone", .personGone), ("restored", .restored), ("off", nil), ("replaced", nil),
    ] as [(String, SharedInviteState.Stop?)])
    func ends(_ why: String, _ told: SharedInviteState.Stop?) async throws {
        try await opened(#"{"available":true,"ended":{"at":1,"why":"\#(why)"}}"#)
        #expect(desk.state?.available == true && desk.state?.ended == told)
    }

    @Test("nobody but the owner and administrators asks") func askers() async throws {
        await desk.read()
        for rights in [nil, member, InviteRights(role: "admin", permissions: [])] {
            desk.follow(rights)
            await desk.read()
        }
        #expect(server.asked.isEmpty)
    }

    @Test("of two readings, the one from before the news is left") func older() async throws {
        desk.follow(owner)
        async let first: Void = desk.read()
        _ = try await server.call(0)
        async let second: Void = desk.read()
        for _ in 0..<20 { await Task.yield() }
        try await server.ok(0, has("old"))
        _ = try await server.call(1)
        #expect(desk.state == nil)
        try await server.ok(1, has("new"))
        await first
        await second
        #expect(desk.state?.link?.id == "new")
    }

    @Test("an answer that never came keeps what was read, and the server's no doesn't") func lost() async throws {
        try await opened(has("l1"))
        async let one: Void = desk.read()
        try await server.fail(1, offline: true)
        await one
        #expect(desk.lost && desk.state?.link?.id == "l1")
        async let failed: Void = desk.read()
        try await server.fail(2, offline: false, code: "failed")
        await failed
        #expect(desk.lost && desk.state?.link?.id == "l1")
        async let two: Void = desk.read()
        try await server.fail(3, offline: false)
        await two
        #expect(desk.lost && desk.state == nil)
    }

    @Test("only members come by it, with the choices and the link on screen, and two taps make one") func once() async throws {
        try await opened(has("l1"))
        var draft = InviteDraft()
        (draft.role, draft.name, draft.about, draft.email, draft.teams) = (.admin, "Lia", "Vende", "lia@example.com", ["t1"])
        let here = try here(#"[{"id":"t1","name":"Vendas","right":"edit"}]"#)
        let (asked, link) = (draft, desk.state?.link)
        async let making = desk.make(asked, opened: owner, now: owner, here: here, seen: link)
        let call = try await server.call(1)
        #expect(desk.sending)
        #expect(try await make() == nil)
        #expect(call.method == "createSharedInvite")
        #expect(call.params == [
            "access": .object(["mode": .string("picked"), "sectors": .array([]), "agents": .array([]), "channels": .array([])]),
            "teams": .array([.string("t1")]), "replaces": .string("l1"),
        ])
        try await server.ok(1, made)
        let end = try await making
        let ready = try #require(end)
        #expect(ready.link.absoluteString == "https://ana.example.com/?invite=\(code)")
        #expect(ready.summary == InviteSummary(role: .member, about: "", sees: .picked, teams: ["Vendas"]))
        #expect(try await make() == nil)
        #expect(server.asked.count == 2)
    }

    @Test("nothing goes up on a guess") func guesses() async throws {
        let here = try here()
        func why(_ now: InviteRights?, _ draft: InviteDraft = InviteDraft(), was: InviteRights? = nil) -> SharedInviteDesk.Block? {
            desk.blocked(draft, opened: was ?? owner, now: now, here: here)
        }
        desk.follow(owner)
        #expect(why(owner) == .unread)
        #expect(try await make() == nil)
        try await opened(#"{"available":false}"#)
        #expect(why(owner) == .mail)
        #expect(try await make() == nil)
        async let reading: Void = desk.read()
        try await server.ok(1, none)
        await reading
        #expect(why(owner) == nil)
        for now in [nil, admin, member, owner.within(true)] { #expect(why(now) == .rights) }
        #expect(why(member, was: member) == .rights)
        var gone = InviteDraft()
        (gone.role, gone.agents) = (.admin, ["gone"])
        #expect(why(owner, gone) == .choices)
        #expect(try await make(gone) == nil)
        #expect(server.methods == ["sharedInvite", "sharedInvite"])
    }

    @Test("another link by now is shown before a yes replaces it") func changed() async throws {
        try await opened(has("l1"))
        async let making = make()
        try await server.fail(1, offline: false, code: "changed")
        _ = try await server.call(2)
        #expect(desk.sending) // until the one of now is on screen, nothing else goes
        try await server.ok(2, has("l2"))
        do {
            _ = try await making
            Issue.record("the server's no was not told")
        } catch { #expect(error is No) }
        #expect(!desk.sending && !desk.unsure && desk.state?.link?.id == "l2")
        async let again = make()
        #expect(try await server.call(3).params["replaces"] == .string("l2"))
        try await server.ok(3, made)
        let end1 = try await again
        #expect(end1 != nil)
    }

    @Test("no answer, or a server that failed, is not a no: the link may be there", arguments: [nil, "failed"])
    func doubt(_ code: String?) async throws {
        try await opened(none)
        async let making = make()
        try await server.fail(1, offline: code == nil, code: code)
        try await server.ok(2, has("l2"))
        let end2 = try await making
        #expect(end2 == nil)
        #expect(!desk.sending && desk.unsure && desk.state?.link?.id == "l2")
        async let again = make()
        try await server.ok(3, made)
        let end3 = try await again
        #expect(end3 != nil)
        #expect(!desk.unsure)
    }

    @Test("out of the right to make it, the link goes and doesn't come back") func taken() async throws {
        try await opened(none)
        async let making = make()
        try await server.ok(1, made)
        let end4 = try await making
        #expect(end4 != nil)
        desk.follow(nil)
        #expect(isWaiting())
        desk.follow(owner)
        #expect(!isTaken() && !isForm() && !isWaiting())
        desk.follow(member)
        #expect(isTaken() && desk.state == nil)
        desk.follow(owner)
        #expect(isTaken())
    }

    @Test("a link that comes when the right is gone is never shown") func late() async throws {
        try await opened(none)
        async let making = make()
        _ = try await server.call(1)
        desk.follow(member)
        try await server.ok(1, made)
        let end5 = try await making
        #expect(end5 == nil)
        #expect(isTaken())
    }

    @Test("signed out, nothing stays, and what was on its way is no one's") func signedOut() async throws {
        try await opened(has("l1"))
        async let making = make()
        _ = try await server.call(1)
        async let reading: Void = desk.read()
        _ = try await server.call(2)
        desk.close()
        try await server.ok(1, made)
        try await server.ok(2, has("l2"))
        let end6 = try await making
        #expect(end6 == nil)
        await reading
        #expect(desk.state == nil && isForm() && !desk.sending && !desk.unsure)
    }

    /// Turns off the one on screen: `answer` to it, and what is read after.
    @discardableResult
    private func off(_ answer: @MainActor () async throws -> Void, then after: @MainActor () async throws -> Void) async throws -> SharedInviteDesk.TurnedOff? {
        let link = try #require(desk.state?.link)
        async let turning = desk.turnOff(link)
        let call = try await server.call(1)
        #expect(call.method == "closeSharedInvite" && call.params == ["id": .string("l1")] && desk.closing)
        let second = try await desk.turnOff(link)
        #expect(second == nil) // a second tap
        try await answer()
        try await after()
        return try await turning
    }

    @Test("turning it off goes once, and it is read again") func turnedOff() async throws {
        try await opened(has("l1"))
        try await off({ try await server.ok(1, "null") }, then: { try await server.ok(2, none) })
        #expect(server.methods == ["sharedInvite", "closeSharedInvite", "sharedInvite"])
        #expect(desk.state?.link == nil && desk.state != nil && !desk.closing)
    }

    @Test("turned off is off, even when it can't be read again") func offUnread() async throws {
        try await opened(has("l1"))
        try await off({ try await server.ok(1, "null") }, then: { try await server.fail(2, offline: true) })
        #expect(desk.state?.link == nil && desk.lost)
    }

    @Test("already stopped, or a lost answer: with no link there it is off", arguments: [true, false]) func stopped(_ offline: Bool) async throws {
        try await opened(has("l1"))
        let end = try await off({ try await server.fail(1, offline: offline, code: offline ? nil : "not-found") }, then: { try await server.ok(2, none) })
        #expect(end == .done && desk.state?.link == nil)
    }

    @Test("with another in its place, or still there, that is said", arguments: ["l1", "l2"]) func replaced(_ id: String) async throws {
        try await opened(has("l1"))
        await #expect(throws: No.self) {
            try await off({ try await server.fail(1, offline: false, code: "not-found") }, then: { try await server.ok(2, has(id)) })
        }
        #expect(desk.state?.link?.id == id && !desk.closing)
    }

    @Test("its answer lost, and the list too or refused: no one knows, and it is no refusal", arguments: doubts, [No(offline: true), No(offline: false, code: "not-allowed")])
    func offLost(_ why: No, _ read: No) async throws {
        try await opened(has("l1"))
        let end = try await off({ try await server.fail(1, why) }, then: { try await server.fail(2, read) })
        #expect(end == .unsure && !desk.closing)
    }

    @Test("its answer lost, with the link still there or another in its place: no one knows", arguments: doubts, ["l1", "l2"])
    func offDoubt(_ why: No, _ id: String) async throws {
        try await opened(has("l1"))
        let end = try await off({ try await server.fail(1, why) }, then: { try await server.ok(2, has(id)) })
        #expect(end == .unsure && desk.state?.link?.id == id)
    }
}
