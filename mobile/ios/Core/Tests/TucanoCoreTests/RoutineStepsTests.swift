import Foundation
import Testing
@testable import TucanoCore

/// The server, answering each call only when the test says so.
@MainActor
private final class FakeServer: StepsServer {
    /// What the Store throws (Refusal).
    struct Failure: CodedFailure { let offline: Bool; var code: String? }
    var routines: [Routine] = []
    var servesSteps = true
    var isLive = true
    var inSight = true
    private(set) var calls: [(method: String, params: [String: JSON])] = []
    private var waiting: [Int: CheckedContinuation<JSON?, Error>] = [:]

    func request(_ method: String, _ params: [String: JSON]) async throws -> JSON? {
        calls.append((method, params))
        let n = calls.count - 1
        return try await withCheckedThrowingContinuation { waiting[n] = $0 }
    }
    private func call(_ n: Int) async throws -> CheckedContinuation<JSON?, Error> {
        for _ in 0..<1000 where waiting[n] == nil { await Task.yield() }
        let call = waiting.removeValue(forKey: n)
        return try #require(call)
    }
    func answer(_ n: Int, _ json: String) async throws {
        let value = try JSONDecoder().decode(JSON.self, from: Data(json.utf8))
        try await call(n).resume(returning: value)
        await settle()
    }
    func fail(_ n: Int, offline: Bool) async throws {
        try await call(n).resume(throwing: Failure(offline: offline))
        await settle()
    }
}

/// The waits, each over only when the test says so.
@MainActor private final class Rests {
    private(set) var asked: [Duration] = []
    private var waiting: [CheckedContinuation<Void, Never>] = []
    func rest(_ time: Duration) async throws {
        asked.append(time)
        await withCheckedContinuation { waiting.append($0) }
        try Task.checkCancellation()
    }
    /// Those under way are over.
    func over() async {
        for _ in 0..<1000 where waiting.isEmpty { await Task.yield() }
        let all = waiting
        waiting = []
        for one in all { one.resume() }
        await settle()
    }
}

/// Whatever had to run has run.
@MainActor private func settle() async { for _ in 0..<100 { await Task.yield() } }

private func read<T: Decodable>(_ json: String, as type: T.Type = T.self) throws -> T { try JSONDecoder().decode(T.self, from: Data(json.utf8)) }

private let over = #"{"going":false,"recorded":true,"steps":[{"at":1,"what":"start"},{"at":2,"what":"work","kinds":["wiki"],"state":"done"},{"at":3,"what":"end","state":"answered"}]}"#
private let going = #"{"going":true,"recorded":true,"steps":[{"at":1,"what":"start"}]}"#

/// What a routine's run did, as whoever reads the conversation follows it (RoutineSteps.test.ts).
@Suite("A step of a routine's run, in words")
struct RoutineStepsWordsTests {
    private func said(_ json: String) throws -> [String?] {
        let said = try read(#"{"at":1,\#(json)}"#, as: RoutineStep.self).said
        return [said.title, said.went]
    }

    @Test("each one by what it is and how it went", arguments: [
        (#""what":"start""#, ["Começou", nil]),
        (#""what":"start","state":"waiting""#, ["Esperando a vez", nil]),
        (#""what":"work","kinds":["wiki","service"],"state":"done""#, ["Wiki · Serviço conectado", "Concluída"]),
        (#""what":"work","kinds":["documents","skills","memories"],"state":"partly""#, ["Documentos · Skills · Memórias", "Veio só uma parte"]),
        (#""what":"work","kinds":["threads","file","computer"],"state":"failed""#, ["Threads anteriores · Arquivo · Código", "Não deu certo"]),
        (#""what":"work","kinds":["web","search"],"state":"working""#, ["Página da web · Pesquisa na web", "Em andamento"]),
        (#""what":"work","kinds":["wiki"],"state":"stopped""#, ["Wiki", "Parada"]),
        (#""what":"approval","state":"waiting""#, ["Pedido de aprovação", "Esperando você"]),
        (#""what":"approval","state":"approved""#, ["Pedido de aprovação", "Aprovado"]),
        (#""what":"approval","state":"refused""#, ["Pedido de aprovação", "Recusado"]),
        (#""what":"approval","state":"closed""#, ["Pedido de aprovação", "Encerrado"]),
        (#""what":"approval""#, ["Pedido de aprovação", "Para quem salvou a rotina"]),
        (#""what":"end","state":"answered""#, ["Respondeu", nil]),
        (#""what":"end","state":"quiet""#, ["Sem novidade", nil]),
        (#""what":"end","state":"failed""#, ["Não terminou", nil]),
        (#""what":"end","state":"interrupted""#, ["Interrompida", nil]),
        (#""what":"end","state":"stopped""#, ["Parada", nil]),
    ] as [(String, [String?])])
    func words(_ json: String, _ expected: [String?]) throws {
        #expect(try said(json) == expected)
    }

    @Test("a word this app doesn't know is another step, and says nothing of how it went")
    func unknown() throws {
        #expect(try said(#""what":"work","kinds":["wiki","telescope"],"state":"magic""#) == ["Wiki · Outra etapa", nil])
        // Of a run from before they came in, no round has its kinds.
        #expect(try said(#""what":"work","kinds":[],"state":"done""#) == ["Outra etapa", "Concluída"])
        #expect(try said(#""what":"nap","state":"answered""#) == ["Outra etapa", nil])
        #expect(try said(#""what":"end","state":"magic""#) == ["Outra etapa", nil])
    }

    @Test("says that none was kept, or that none was needed, only of a run over that lists none")
    func empty() throws {
        #expect(try read(going, as: RoutineSteps.self).empty == nil)
        #expect(try read(over, as: RoutineSteps.self).empty == nil)
        #expect(try read(#"{"recorded":true,"steps":[]}"#, as: RoutineSteps.self).empty == "Esta execução não precisou consultar nada.")
        #expect(try read(#"{"recorded":false,"steps":[]}"#, as: RoutineSteps.self).empty == "Sem etapas registradas: esta execução é de antes de elas serem guardadas.")
    }

    @Test("what didn't go well stands out, and nothing else")
    func bad() throws {
        let states = ["done", "failed", "partly", "stopped", "working", "interrupted", "answered", "quiet", "waiting"]
        #expect(try states.filter { try read(#"{"at":1,"what":"work","state":"\#($0)"}"#, as: RoutineStep.self).wentWrong } == ["failed", "partly", "interrupted"])
    }
}

@MainActor
@Suite("The steps of a run, read from the server")
struct RoutineStepsTests {
    private func run(_ more: String = #""author":{"kind":"routine","id":"weekly"}"#) throws -> Message { try read(#"{"id":"run","conversationId":"garden","at":5,\#(more)}"#) }
    private func event(_ json: String) throws -> Event { try #require(Event.decode(try read(json))) }
    private func garden() throws -> Conversation { try read(#"{"id":"garden","kind":"channel","name":"garden","members":["cedar"]}"#) }
    private func server() throws -> FakeServer {
        let server = FakeServer()
        server.routines = [try read(#"{"id":"weekly","agentId":"cedar","conversationId":"garden","scope":"channel"}"#)]
        return server
    }
    private func opened(_ answer: String) async throws -> (FakeServer, StepsShelf, Rests) {
        let server = try server(), rests = Rests()
        let shelf = StepsShelf(server, try run()) { try await rests.rest($0) }
        Task { await shelf.load() }
        try await server.answer(0, answer)
        return (server, shelf, rests)
    }

    @Test("only for the request of a routine this person sees, where the server tells them")
    func which() throws {
        let server = try server()
        #expect(server.steps(of: try run())?.id == "weekly")
        #expect(server.steps(of: try run(#""author":{"kind":"routine","id":"weekly"},"deletedAt":9"#)) == nil)
        #expect(server.steps(of: try run(#""author":{"kind":"person","id":"weekly"}"#)) == nil)
        server.servesSteps = false
        #expect(server.steps(of: try run()) == nil)
        server.servesSteps = true
        server.routines = []
        #expect(server.steps(of: try run()) == nil)
    }

    @Test("by the request's id")
    func reads() async throws {
        let (server, shelf, _) = try await opened(over)
        #expect(server.calls.map(\.method) == ["routineSteps"] && server.calls[0].params == ["requestId": .string("run")])
        #expect(shelf.told?.steps.count == 3 && !shelf.failed)
    }

    @Test("nothing is asked of a server that doesn't tell them")
    func unserved() async throws {
        let server = try server()
        server.servesSteps = false
        await StepsShelf(server, try run()).load()
        #expect(server.calls.isEmpty)
    }

    @Test("a refusal takes the list away, and trying again brings it")
    func refused() async throws {
        let (server, shelf, _) = try await opened(over)
        shelf.heard(try event(#"{"type":"routines_changed"}"#), before: nil)
        #expect(shelf.told != nil)
        try await server.fail(1, offline: false)
        #expect(shelf.told == nil && shelf.failed)
        Task { await shelf.load() }
        try await server.answer(2, over)
        #expect(shelf.told != nil && !shelf.failed)
    }

    @Test("the list goes at once when they may no longer see it, and the server says what is left", arguments: [
        #"{"type":"people","people":[]}"#,
        #"{"type":"agent_access","access":{"manage":false,"service":"available"}}"#,
        #"{"type":"conversation","conversation":{"id":"garden","kind":"channel","name":"garden","members":["cedar"],"people":["fern"]}}"#,
        #"{"type":"conversation_removed","id":"garden"}"#,
        #"{"type":"routine_removed","id":"weekly"}"#,
        #"{"type":"agent","agent":{"id":"cedar","name":"Cedar","archived":true}}"#,
    ])
    func withdrawn(_ news: String) async throws {
        let (server, shelf, _) = try await opened(over)
        shelf.heard(try event(news), before: try garden())
        #expect(shelf.told == nil)
        await settle()
        #expect(server.calls.count == 2)
    }

    @Test("an answer from before the access changed doesn't come back")
    func stale() async throws {
        let (server, shelf, _) = try await opened(over)
        shelf.heard(try event(#"{"type":"routines_changed"}"#), before: nil)
        await settle()
        shelf.heard(try event(#"{"type":"routine_removed","id":"weekly"}"#), before: nil)
        try await server.answer(1, over)
        #expect(shelf.told == nil)
        try await server.fail(2, offline: false)
        #expect(shelf.told == nil && shelf.failed)
    }

    @Test("is read again with its answer and with each step that whoever it is for hears of, and not with what is of others", arguments: [
        (#"{"type":"message","message":{"id":"a","conversationId":"garden","threadId":"run"}}"#, 2),
        (#"{"type":"message","message":{"id":"b","conversationId":"garden"}}"#, 1),
        (#"{"type":"message_changed","message":{"id":"run","conversationId":"garden"}}"#, 2),
        (#"{"type":"conversation","conversation":{"id":"garden","kind":"channel","name":"garden","members":["cedar"],"unread":3}}"#, 1),
        (#"{"type":"agent_replies","conversationId":"garden","replies":[{"id":"r","agentId":"cedar","conversationId":"garden","requestId":"run","status":"running"}]}"#, 2),
        (#"{"type":"agent_replies","conversationId":"garden","replies":[{"id":"r","agentId":"cedar","conversationId":"garden","requestId":"another","status":"running"}]}"#, 1),
    ])
    func again(_ news: String, _ calls: Int) async throws {
        let (server, shelf, _) = try await opened(over)
        shelf.heard(try event(news), before: try garden())
        await settle()
        #expect(server.calls.count == calls && shelf.told != nil)
    }

    @Test("asks about a run that goes on every 10 seconds, one question at a time, and stops once it is over")
    func follows() async throws {
        let (server, shelf, rests) = try await opened(going)
        #expect(rests.asked == [.seconds(10)] && server.calls.count == 1)
        await rests.over()
        #expect(server.calls.count == 2 && rests.asked.count == 1)
        try await server.answer(1, over)
        #expect(shelf.told?.steps.count == 3 && rests.asked.count == 1)
    }

    @Test("doesn't ask with the app out of sight, without a line, or with the list closed")
    func quiet() async throws {
        let (server, shelf, rests) = try await opened(going)
        server.inSight = false
        await rests.over()
        #expect(server.calls.count == 1 && rests.asked.count == 2)
        server.inSight = true
        await rests.over()
        #expect(server.calls.count == 2)
        try await server.answer(1, going)
        shelf.stop()
        await rests.over()
        #expect(server.calls.count == 2)
        Task { await shelf.load() }
        try await server.answer(2, going)
        server.isLive = false
        await rests.over()
        #expect(server.calls.count == 3)
    }

    @Test("a read the network lost goes again by itself three times, and only then it failed")
    func lost() async throws {
        let (server, shelf, rests) = try await opened(going)
        await rests.over()
        for n in 1...3 {
            try await server.fail(n, offline: true)
            #expect(shelf.told != nil && !shelf.failed)
            await rests.over()
        }
        try await server.fail(4, offline: true)
        #expect(shelf.told == nil && shelf.failed && server.calls.count == 5)
        #expect(rests.asked == [.seconds(10), .seconds(1), .seconds(3), .seconds(9)])
    }

    @Test("signed out, an answer still on its way changes nothing")
    func signedOut() async throws {
        let (server, shelf, _) = try await opened(over)
        Task { await shelf.load() }
        await settle()
        shelf.forget()
        try await server.answer(1, over)
        #expect(shelf.told == nil && !shelf.failed)
    }
}
