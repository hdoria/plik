import Foundation
import Testing
@testable import TucanoCore

private func json(_ text: String) throws -> JSON { try JSONDecoder().decode(JSON.self, from: Data(text.utf8)) }
private func agent(_ name: String) -> String { #"{"effort":"low","handle":"\#(name.lowercased())","instructions":"Responda como \#(name).","look":{"color":"teal"},"name":"\#(name)","role":"Pedidos","skills":[]}"# }
private func preview(_ names: [String]) -> String { #"{"agents":[\#(names.map(agent).joined(separator: ","))],"channels":[],"routines":[],"stays":[],"left":[],"skills":[],"plan":"p","once":true}"# }
private func waiting(_ id: String, _ names: [String] = ["Zoe", "Max"]) -> String { #"{"id":"\#(id)","preview":\#(preview(names))}"# }
private let came = #"{"agents":[{"id":"a1","name":"Zoe"},{"id":"a2","name":"Max"}],"channels":1,"routines":2,"skills":0}"#
private let both: [ReadyTeamDesk.Choice] = [.bring, .refuse]

@MainActor private func opened(_ answer: String = waiting("one")) async throws -> (InviteServer, ReadyTeamDesk) {
    let server = InviteServer()
    let desk = ReadyTeamDesk(server)
    async let reading: Void = desk.read()
    try await server.ok(0, answer)
    try await reading
    return (server, desk)
}
@MainActor private func choose(_ desk: ReadyTeamDesk, _ what: ReadyTeamDesk.Choice) async throws {
    switch what {
    case .bring: try await desk.bring("one")
    case .refuse: try await desk.refuse("one")
    }
}

@MainActor @Suite("The team that came with the installation")
struct ReadyTeamTests {
    @Test("is all of the file, or why it cannot come in, and none when none waits") func decoded() throws {
        #expect(try ReadyTeam(nil) == nil && ReadyTeam(.null) == nil)
        let team = try #require(try ReadyTeam(try json(waiting("one"))))
        #expect(team.id == "one" && team.preview?.agents.map(\.name) == ["Zoe", "Max"] && team.refused == nil)
        #expect(team.preview?.agents.first?.instructions == "Responda como Zoe.")
        let refused = try #require(try ReadyTeam(try json(#"{"id":"two","refused":"O arquivo é de uma versão mais nova."}"#)))
        #expect(refused.id == "two" && refused.preview == nil && refused.refused == "O arquivo é de uma versão mais nova.")
    }

    @Test("with no channel or routine is still whole, and a big one comes whole") func sizes() throws {
        let team = try #require(try ReadyTeam(try json(waiting("one")))?.preview?.team)
        #expect(team.channels.isEmpty && team.routines.isEmpty && team.stays.isEmpty)
        let many = (0..<AgentFileLimits.agents).map { "Agente \($0)" }
        #expect(try ReadyTeam(try json(waiting("one", many)))?.preview?.agents.count == AgentFileLimits.agents)
    }

    @Test("is not shown when the answer doesn't say all of it", arguments: [
        // Bringing it takes the routines and the channels too: one that doesn't say them hides something.
        #"{"id":"one","preview":{"agents":[\#(agent("Zoe"))],"left":[],"skills":[]}}"#,
        #"{"id":"one","preview":\#(preview([]))}"#,
        #"{"preview":\#(preview(["Zoe"]))}"#,
        #"{"id":"","preview":\#(preview(["Zoe"]))}"#,
        #"{"id":"one"}"#,
        #""one""#,
    ]) func unreadable(_ answer: String) throws {
        let answer = try json(answer)
        #expect(throws: (any Error).self) { try ReadyTeam(answer) }
    }

    @Test("keeps the words of the file out of a log") func quiet() async throws {
        for answer in [waiting("one"), #"{"id":"two","refused":"O agente Zoe não cabe."}"#] {
            let (_, desk) = try await opened(answer)
            var told = ""
            dump(desk.team, to: &told)
            #expect(!"\(told) \(String(reflecting: desk.team))".contains("Zoe"))
        }
    }

    @Test("sends the id of what is on the screen, and only after it is there") func brings() async throws {
        let server = InviteServer()
        let desk = ReadyTeamDesk(server)
        try await desk.bring("one")
        try await desk.refuse("one")
        #expect(server.methods.isEmpty)
        async let reading: Void = desk.read()
        _ = try await server.call(0)
        try await desk.bring("one")
        #expect(server.methods == ["readyTeam"])
        try await server.ok(0, waiting("one"))
        try await reading
        async let bringing: Void = desk.bring("one")
        let asked = try await server.call(1)
        #expect(asked.method == "bringReadyTeam" && asked.params == ["id": .string("one")] && desk.choosing == .bring)
        try await server.ok(1, came)
        try await bringing
        let brought = try #require(desk.over?.brought)
        #expect(brought.agents.map(\.id) == ["a1", "a2"] && brought.channels == 1 && brought.routines == 2 && desk.choosing == nil)
    }

    @Test("two taps, or a tap on the other choice, ask once") func once() async throws {
        let (server, desk) = try await opened()
        async let bringing: Void = desk.bring("one")
        _ = try await server.call(1)
        try await desk.bring("one")
        try await desk.refuse("one")
        try await desk.read()
        #expect(server.methods == ["readyTeam", "bringReadyTeam"])
        try await server.ok(1, came)
        try await bringing
        try await desk.bring("one")
        try await desk.refuse("one")
        try await desk.read()
        #expect(server.methods == ["readyTeam", "bringReadyTeam"])
    }

    @Test("one that cannot come in is never brought, and can be left out") func cant() async throws {
        let (server, desk) = try await opened(#"{"id":"two","refused":"Mais novo que este servidor."}"#)
        try await desk.bring("two")
        #expect(server.methods == ["readyTeam"])
        async let refusing: Void = desk.refuse("two")
        let asked = try await server.call(1)
        #expect(asked.method == "refuseReadyTeam" && asked.params == ["id": .string("two")])
        try await server.ok(1, "null")
        try await refusing
        #expect(desk.over == .init(brought: nil))
    }

    @Test("null is another device that chose first: nothing came by this phone, and it goes on") func elsewhere() async throws {
        let (server, desk) = try await opened()
        async let bringing: Void = desk.bring("one")
        try await server.ok(1, "null")
        try await bringing
        #expect(desk.over == .init(brought: nil))
        let (_, none) = try await opened("null")
        #expect(none.team == nil && none.over == .init(brought: nil))
    }

    @Test("another file left meanwhile is shown in place of the one that was read, and waits for its own yes") func another() async throws {
        let (server, desk) = try await opened()
        let bringing = Task { try await desk.bring("one") }
        try await server.fail(1, offline: false)
        #expect(try await server.call(2).method == "readyTeam")
        try await server.ok(2, waiting("two", ["Nina"]))
        await #expect(throws: No.self) { try await bringing.value }
        #expect(desk.team?.id == "two" && desk.team?.preview?.agents.map(\.name) == ["Nina"] && desk.over == nil && desk.choosing == nil)
        #expect(server.methods == ["readyTeam", "bringReadyTeam", "readyTeam"])
        // A tap given to the one before, which is still drawn.
        try await desk.bring("one")
        try await desk.refuse("one")
        #expect(server.asked.count == 3)
        async let again: Void = desk.bring("two")
        #expect(try await server.call(3).params == ["id": .string("two")])
        try await server.ok(3, came)
        try await again
    }

    @Test("the answer got lost, and it did get there: it goes on without asking again", arguments: both)
    func arrived(_ what: ReadyTeamDesk.Choice) async throws {
        let (server, desk) = try await opened()
        async let choosing: Void = choose(desk, what)
        try await server.fail(1, offline: true)
        try await server.ok(2, "null")
        try await choosing
        #expect(desk.over == .init(brought: nil) && desk.unsure == nil && server.asked.count == 3)
    }

    @Test("the answer got lost, and it still waits: it says so, and the same one can be chosen", arguments: both)
    func stillWaits(_ what: ReadyTeamDesk.Choice) async throws {
        let (server, desk) = try await opened()
        let choosing = Task { try await choose(desk, what) }
        try await server.fail(1, offline: true)
        try await server.ok(2, waiting("one"))
        await #expect(throws: No.self) { try await choosing.value }
        #expect(desk.team?.id == "one" && desk.over == nil && desk.unsure == nil && desk.choosing == nil)
        async let again: Void = choose(desk, what)
        #expect(try await server.call(3).params == ["id": .string("one")])
        try await server.ok(3, "null")
        try await again
    }

    @Test("with no answer to it nor to what waits, nothing more is chosen until that is read", arguments: both)
    func doubt(_ what: ReadyTeamDesk.Choice) async throws {
        let (server, desk) = try await opened()
        async let choosing: Void = choose(desk, what)
        try await server.fail(1, offline: true)
        try await server.fail(2, offline: true)
        try await choosing
        #expect(desk.unsure == what && desk.choosing == nil && desk.over == nil)
        try await desk.bring("one")
        try await desk.refuse("one")
        #expect(server.asked.count == 3)
        async let reading: Void = desk.read()
        try await server.ok(3, "null")
        try await reading
        #expect(desk.unsure == nil && desk.over == .init(brought: nil))
    }

    @Test("an answer that cannot be read is no no: what waits is read before anything is said") func garbled() async throws {
        let (server, desk) = try await opened()
        async let bringing: Void = desk.bring("one")
        try await server.ok(1, #"{"agents":"two"}"#)
        try await server.ok(2, "null")
        try await bringing
        #expect(desk.over == .init(brought: nil))
    }

    @Test("a no with no word of what waits is still a no") func refusal() async throws {
        let (server, desk) = try await opened()
        let bringing = Task { try await desk.bring("one") }
        try await server.fail(1, offline: false)
        try await server.fail(2, offline: true)
        let no = await #expect(throws: No.self) { try await bringing.value }
        #expect(no?.offline == false && desk.unsure == nil && desk.choosing == nil)
    }

    @Test("read again when the server says it was chosen, only the last answer counts") func last() async throws {
        let (server, desk) = try await opened()
        async let before: Void = desk.read()
        _ = try await server.call(1)
        async let now: Void = desk.read()
        try await server.ok(2, "null")
        try await now
        try await server.ok(1, waiting("one"))
        try await before
        #expect(desk.team == nil && desk.over == .init(brought: nil) && !desk.reading)
    }

    @Test("nothing is chosen of what is on the screen while it is read again") func rereading() async throws {
        let (server, desk) = try await opened()
        async let reading: Void = desk.read()
        _ = try await server.call(1)
        try await desk.bring("one")
        try await desk.refuse("one")
        #expect(server.methods == ["readyTeam", "readyTeam"] && desk.choosing == nil)
        try await server.ok(1, waiting("one"))
        try await reading
        async let bringing: Void = desk.bring("one")
        #expect(try await server.call(2).method == "bringReadyTeam")
        try await server.ok(2, came)
        try await bringing
    }

    @Test("a reading that failed says so, and may be asked again") func again() async throws {
        let server = InviteServer()
        let desk = ReadyTeamDesk(server)
        let reading = Task { try await desk.read() }
        try await server.fail(0, offline: true)
        await #expect(throws: No.self) { try await reading.value }
        #expect(desk.team == nil && !desk.reading && desk.over == nil)
        async let second: Void = desk.read()
        try await server.ok(1, waiting("one"))
        try await second
        #expect(desk.team?.id == "one")
    }

    @Test("signed out while it is on its way, the answer changes nothing", arguments: both)
    func closed(_ what: ReadyTeamDesk.Choice) async throws {
        for end in 0..<3 {
            let (server, desk) = try await opened()
            async let choosing: Void = choose(desk, what)
            _ = try await server.call(1)
            desk.close()
            if end == 0 { try await server.ok(1, came) } else { try await server.fail(1, offline: end == 1) }
            try await choosing
            try await desk.read()
            #expect(desk.team == nil && desk.over == nil && desk.unsure == nil && desk.choosing == nil && server.asked.count == 2)
        }
    }

    @Test("signed out while it reads what waits after a lost answer, nothing is shown") func closedLate() async throws {
        let (server, desk) = try await opened()
        async let choosing: Void = desk.bring("one")
        try await server.fail(1, offline: true)
        _ = try await server.call(2)
        desk.close()
        try await server.ok(2, waiting("two"))
        try await choosing
        #expect(desk.team == nil && desk.over == nil && desk.unsure == nil)
    }

    @Test("the news of the choice says only that it waits no more") func news() {
        guard case .event(.readyTeam)? = Incoming.parse(event: "message", data: #"{"event":{"type":"ready_team"}}"#) else { Issue.record("ready_team"); return }
    }
}
