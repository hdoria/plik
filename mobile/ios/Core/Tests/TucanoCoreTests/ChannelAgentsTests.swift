import Foundation
import Testing
@testable import TucanoCore

/// What the Store throws: `offline` when no answer came.
private struct ServerNo: WordedFailure, Equatable {
    let why: String
    var offline = false
    init(_ why: String, offline: Bool = false) { self.why = why; self.offline = offline }
}

/// A server that says no to the first calls, one for each of these, and what it was asked.
@MainActor
private final class FakeServer: AgentServer {
    private let noes: [any Error]
    private(set) var asked: [ServerCall] = []
    /// Who is in the channel, when someone else changes it while the first call is on its way.
    var members = ["old", "stays"]
    init(_ noes: any Error...) { self.noes = noes }

    func request(_ method: String, _ params: [String: JSON]) async throws -> JSON? {
        asked.append(ServerCall(method, params))
        members = ["old", "stays", "later"]
        if asked.count <= noes.count { throw noes[asked.count - 1] }
        return nil
    }
}

/// Who a person puts in a channel and takes out of it. The same cases as in the Android app's ChannelAgents.test.ts.
@MainActor
struct ChannelAgentsTests {
    private let choice = Choice(add: ["new"], remove: ["old"])
    private let only = ServerCall("setChannelMembers", ["id": .string("c"), "add": .array([.string("new")]), "remove": .array([.string("old")])])
    /// Who is in the channel now: `later` came in after the screen opened.
    private let there = ["old", "stays", "later"]

    private func channel() throws -> Conversation {
        try JSONDecoder().decode(Conversation.self, from: Data(#"{"id":"c","members":["lia","vera"],"answers":"lead","lead":"lia"}"#.utf8))
    }

    private let team = [Agent(id: "lia", name: "Lia"), Agent(id: "vera", name: "Vera"), Agent(id: "bia", name: "Bia")]
    private let people = ["owner", "admin", "member"].map { Person(id: $0, name: $0, role: $0) }

    @Test func theWarningUsesTheNameBeingSavedWithTheAgents() throws {
        var c = try channel()
        c.name = "sales"
        var edit = TextEdit()
        edit.type("  team  ", now: c.name)
        #expect(c.nameAfterSaving(edit) == "team")
        edit.type("  ", now: c.name)
        #expect(c.nameAfterSaving(edit) == "sales")
        edit.type("sales", now: c.name)
        c.name = "orders"
        #expect(c.nameAfterSaving(edit) == "orders")
    }

    @Test func removingTheLeadWarnsEvenWithAnotherAgentAndUndoClearsIt() throws {
        var c = try channel()
        var choice = Choice(remove: ["vera"])
        func warns() -> Bool { c.losesAnswer(after: choice, agents: team, people: people, you: "member") }
        #expect(!warns())
        choice.turn("lia", false, now: true)
        choice.turn("vera", true, now: true)
        #expect(warns())
        choice.turn("lia", true, now: true)
        #expect(!warns())
        choice.turn("lia", false, now: true)
        var updated = team
        updated[0].archived = true
        #expect(!c.losesAnswer(after: choice, agents: updated, people: people, you: "member"))
        c.members = ["vera"] // another person already removed the lead
        #expect(!warns())
    }

    @Test func theAgentEditorWarnsOnlyForTheChannelLosingItsLead() throws {
        let c = try channel()
        var form = AgentFields()
        func warns() -> Bool {
            let change = form.channelChanges("lia", in: [c]).first?.choice ?? Choice()
            return c.losesAnswer(after: change, agents: team, people: people, you: "member")
        }
        form.channels.turn("another", false, now: true)
        #expect(!warns())
        form.channels.turn(c.id, false, now: true)
        #expect(warns())
        form.channels.turn(c.id, true, now: true)
        #expect(!warns())
    }

    @Test func automaticNeedsAnAdminAndTheLastEligibleAgentToLeave() throws {
        var c = try channel()
        c.answers = "auto"; c.lead = nil
        func warns(_ who: String?, _ change: Choice) -> Bool {
            c.losesAnswer(after: change, agents: team, people: people, you: who)
        }
        let both = Choice(remove: c.members)
        #expect(warns("owner", both))
        #expect(warns("admin", both))
        #expect(!warns("member", both))
        #expect(!warns(nil, both))
        #expect(!warns("owner", Choice(remove: ["lia"])))
        #expect(!warns("admin", Choice(add: ["bia"], remove: c.members)))
        c.members = []
        #expect(!warns("owner", both))
    }

    @Test func theUnchosenDefaultNeedsOnePersonAndOneReleasedAgent() throws {
        var c = try channel()
        c.answers = nil; c.lead = nil
        var agents = team
        func warns(_ change: Choice, shared: Bool = false) -> Bool {
            c.losesAnswer(after: change, agents: agents, people: shared ? people : [people[0]], you: "owner")
        }
        let remove = Choice(remove: ["lia"])
        #expect(!warns(Choice(remove: c.members)))
        agents[1].archived = true
        #expect(warns(remove))
        agents[1].archived = false
        agents[1].raw["testing"] = .bool(true)
        #expect(warns(remove))
        #expect(!warns(remove, shared: true))
        #expect(!warns(Choice(add: ["bia"], remove: ["lia"])))
        agents[1].raw["testing"] = .bool(false)
        c.members = ["lia"]
        #expect(warns(Choice(add: ["bia", "vera"], remove: ["lia"])))
        c.answers = "mention"
        #expect(!warns(remove))
    }

    @Test func whatThePersonTurnedStaysOverWhatSomeoneElseChangesAndThatShowsToo() {
        var mine = Choice()
        mine.turn("new", true, now: false)
        mine.turn("old", false, now: true)
        #expect(mine == choice)
        func on(_ members: [String]) -> [String] { ["new", "old", "stays", "later"].filter { mine.isOn($0, now: members.contains($0)) } }
        #expect(on(["old", "stays"]) == ["new", "stays"])
        // Someone puts `later` in and takes `stays` out, then does what this person did too.
        #expect(on(["old", "later"]) == ["new", "later"])
        #expect(on(["new", "later"]) == ["new", "later"])
    }

    @Test func turnedBackToWhatItIsNowThereIsNothingToSave() {
        func turned(_ on: Bool, _ was: Bool, then back: Bool, _ now: Bool) -> Choice {
            var c = Choice()
            c.turn("a", on, now: was)
            c.turn("a", back, now: now)
            return c
        }
        #expect(turned(true, false, then: false, false) == Choice())
        #expect(turned(false, true, then: true, true) == Choice())
        // Turned on here and then by someone else too: off is a change of its own.
        #expect(turned(true, false, then: false, true) == Choice(remove: ["a"]))
    }

    @Test func onlyWhoComesInAndWhoGoesOutIsSaidAndNothingWhenNothingWasTurned() async throws {
        let server = FakeServer()
        for c in [choice, Choice(add: ["new"]), Choice(remove: ["old"]), Choice()] { try await server.changeAgents(of: "c", c) { there } }
        #expect(server.asked == [only, .changeChannelMembers("c", Choice(add: ["new"])), .changeChannelMembers("c", Choice(remove: ["old"]))])
    }

    /// In each language of the server.
    @Test(arguments: ["Pedido inválido (agentIds).", "Invalid request (agentIds).", "Geçersiz istek (agentIds)."])
    func aServerFromBeforeItGetsTheWholeListOverWhoIsThereNow(_ why: String) async throws {
        let server = FakeServer(ServerNo(why))
        try await server.changeAgents(of: "c", choice) { there }
        #expect(server.asked == [only, .setChannelMembers("c", ["stays", "later", "new"])])
    }

    @Test func whoIsThereIsReadAfterTheNoAndNotBefore() async throws {
        let server = FakeServer(ServerNo("Pedido inválido (agentIds)."))
        try await server.changeAgents(of: "c", choice) { server.members }
        #expect(server.asked.last == .setChannelMembers("c", ["stays", "later", "new"]))
    }

    /// Not when this person may not change it, another field is wrong, or the network went, whatever it says.
    @Test(arguments: [("Só quem criou o canal ou um administrador pode mudar isso.", false), ("Pedido inválido (add).", false), ("Pedido inválido (agentIds).", true)])
    func theWholeListNeverGoesForAnyOtherReason(_ why: String, _ offline: Bool) async {
        let no = ServerNo(why, offline: offline), server = FakeServer(no)
        await #expect(throws: no) { try await server.changeAgents(of: "c", choice) { there } }
        #expect(server.asked == [only])
    }

    @Test func theWholeListNeverGoesWhenItIsNotKnownWhatWentWrong() async {
        struct Unknown: Error, Equatable { let why = "Pedido inválido (agentIds)." }
        let server = FakeServer(Unknown())
        await #expect(throws: Unknown()) { try await server.changeAgents(of: "c", choice) { there } }
        #expect(server.asked == [only])
    }

    @Test func theWholeListIsNotMadeUpWhenTheChannelIsNoLongerHereAndItsOwnRefusalIsTold() async {
        let old = ServerNo("Pedido inválido (agentIds)."), no = ServerNo("You may not do that.")
        let gone = FakeServer(old)
        await #expect(throws: old) { try await gone.changeAgents(of: "c", choice) { nil } }
        #expect(gone.asked == [only])
        let refuses = FakeServer(old, no)
        await #expect(throws: no) { try await refuses.changeAgents(of: "c", choice) { there } }
        #expect(refuses.asked.count == 2)
    }
}
