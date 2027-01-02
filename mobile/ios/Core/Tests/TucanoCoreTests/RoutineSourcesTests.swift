import Foundation
import Testing
@testable import TucanoCore

/// The server, answering each call only when the test says so.
@MainActor
private final class FakeServer: SourcesServer {
    struct Lost: Error {}
    /// What the Store throws (Refusal).
    struct Failure: CodedFailure { let offline: Bool; var code: String? }
    var routines: [Routine] = []
    var served = true
    var isLive = true
    private(set) var calls: [(method: String, params: [String: JSON])] = []
    private var waiting: [Int: CheckedContinuation<JSON?, Error>] = [:]

    var servesSources: Bool { served }
    func request(_ method: String, _ params: [String: JSON]) async throws -> JSON? {
        calls.append((method, params))
        let n = calls.count - 1
        return try await withCheckedThrowingContinuation { waiting[n] = $0 }
    }
    /// The nth call went out.
    func sent(_ n: Int) async { for _ in 0..<1000 where waiting[n] == nil { await Task.yield() } }
    private func call(_ n: Int) async throws -> CheckedContinuation<JSON?, Error> {
        await sent(n)
        let call = waiting.removeValue(forKey: n)
        return try #require(call)
    }
    func answer(_ n: Int, _ json: String?) async throws {
        let value = try json.map { try JSONDecoder().decode(JSON.self, from: Data($0.utf8)) }
        try await call(n).resume(returning: value)
        await settle()
    }
    func lose(_ n: Int) async throws {
        try await call(n).resume(throwing: Failure(offline: true))
        await settle()
    }
    func refuse(_ n: Int, code: String? = nil) async throws {
        try await call(n).resume(throwing: Failure(offline: false, code: code))
        await settle()
    }
}

/// Whatever had to run has run.
@MainActor private func settle() async { for _ in 0..<100 { await Task.yield() } }

private func read<T: Decodable>(_ json: String, as type: T.Type = T.self) throws -> T { try JSONDecoder().decode(T.self, from: Data(json.utf8)) }

/// What a routine can look up by itself, as whoever opens it reads it (RoutineSources.test.ts).
@Suite("What a routine can look up, in words")
struct RoutineSourcesWordsTests {
    private let pt = Locale(identifier: "pt-BR")
    private func said(_ json: String, shared: Bool = false) throws -> RoutineSources.Said { try read(json, as: RoutineSources.self).said(shared: shared, locale: pt) }

    @Test("each kind in the order the server gives, and the services apart: a run reads one or the other")
    func words() throws {
        let all = try said(#"{"kinds":["wiki","documents","skills","threads","services"],"services":["Agenda","Tracker"]}"#)
        #expect(all.text == "Sozinha, ela pode consultar a wiki, documentos, skills e threads anteriores daqui ou um dos serviços Agenda e Tracker.")
        #expect(all.note == "Só lê, e o acesso é conferido a cada execução.")
        #expect(all.whole == "\(all.text) \(all.note ?? "")")
        #expect(try said(#"{"kinds":["services"],"services":["Agenda"]}"#).text == "Sozinha, ela pode consultar o serviço Agenda.")
        #expect(try said(#"{"kinds":["wiki","services"]}"#).text == "Sozinha, ela pode consultar a wiki ou um serviço conectado.")
        #expect(try said(#"{"kinds":["services"],"services":[]}"#).text == "Sozinha, ela pode consultar um serviço conectado.")
    }

    @Test("none, a review of the team's and a review of their own are three texts")
    func three() throws {
        let none = try said(#"{"kinds":[]}"#), teams = try said(#"{"kinds":[],"review":true}"#, shared: true), own = try said(#"{"kinds":[],"review":true}"#)
        #expect(none == .init(text: "Ela não tem nenhuma fonte para consultar sozinha."))
        #expect(teams == .init(text: "Quem salvou esta rotina por último não pode mais rodá-la. Um administrador precisa revisar e salvar."))
        #expect(own == .init(text: "Você não tem mais permissão para chamar este agente aqui, e a rotina não roda sem ela."))
    }

    @Test("one that may ask for a change in a service says who approves it, whether or not it looks anything up")
    func asks() throws {
        let asks = "Para criar ou mudar algo, ela pede a aprovação de quem a salvou por último. O acesso é conferido a cada execução e na hora da aprovação."
        #expect(try said(#"{"kinds":["services"],"changes":true}"#).note == asks)
        #expect(try said(#"{"kinds":[],"changes":true}"#) == .init(text: "Ela não tem nenhuma fonte para consultar sozinha.", note: asks))
        #expect(try said(#"{"kinds":[],"review":true,"changes":true}"#).note == nil)
    }

    @Test("a kind this app doesn't know is said, once, and hides none of the others")
    func unknown() throws {
        #expect(try said(#"{"kinds":["wiki","calendar","weather","services"]}"#).text == "Sozinha, ela pode consultar a wiki e outra fonte que este app ainda não conhece ou um serviço conectado.")
    }
}

@MainActor
@Suite("What a routine can look up, read from the server")
struct RoutineSourcesTests {
    private let wiki = #"{"kinds":["wiki"]}"#
    private let documents = #"{"kinds":["documents"]}"#

    private func routine(_ more: String = #""agentId":"cedar","conversationId":"garden","scope":"channel""#) throws -> Routine { try read(#"{"id":"weekly",\#(more)}"#) }
    private func event(_ json: String) throws -> Event {
        guard case .event(let e)? = Incoming.parse(event: "message", data: #"{"event":\#(json)}"#) else { throw FakeServer.Lost() }
        return e
    }
    private func garden(_ more: String = "") throws -> Conversation { try read(#"{"id":"garden","kind":"channel","name":"garden","members":["cedar"]\#(more)}"#) }

    /// Open, with its first read on the way.
    private func opened() async throws -> (FakeServer, SourcesShelf) {
        let server = FakeServer()
        server.routines = [try routine()]
        let shelf = SourcesShelf(server, server.routines[0])
        Task { await shelf.load() }
        await server.sent(0)
        return (server, shelf)
    }
    private func shelf(with answer: String) async throws -> (FakeServer, SourcesShelf) {
        let (server, shelf) = try await opened()
        try await server.answer(0, answer)
        return (server, shelf)
    }

    @Test("by the routine's id, and waits until it answers")
    func reads() async throws {
        let (server, shelf) = try await opened()
        #expect(server.calls.map(\.method) == ["routineSources"] && server.calls[0].params == ["id": .string("weekly")])
        #expect(shelf.sources == nil && !shelf.failed)
        try await server.answer(0, #"{"kinds":["wiki","services"],"services":["Agenda"]}"#)
        #expect(shelf.sources?.kinds == ["wiki", "services"] && shelf.sources?.services == ["Agenda"] && shelf.sources?.review == false)
    }

    @Test("nothing is asked of a server that doesn't answer it")
    func unserved() async throws {
        let server = FakeServer()
        server.served = false
        let shelf = SourcesShelf(server, try routine())
        await shelf.load()
        shelf.heard(.routinesChanged, before: nil)
        await settle()
        #expect(server.calls.isEmpty && shelf.sources == nil && !shelf.failed)
    }

    @Test("an answer that says nothing isn't none", arguments: [nil, "{}", #"{"kinds":"wiki"}"#, "[]"])
    func unreadable(_ answer: String?) async throws {
        let (server, shelf) = try await opened()
        try await server.answer(0, answer)
        #expect(shelf.sources == nil && shelf.failed)
    }

    @Test("a failure takes away what was said before, and trying again brings it")
    func fails() async throws {
        let (server, shelf) = try await shelf(with: wiki)
        shelf.heard(.routinesChanged, before: nil)
        await server.sent(1)
        #expect(shelf.sources?.kinds == ["wiki"]) // the last answer stays while the next one is on its way
        try await server.refuse(1)
        #expect(shelf.sources == nil && shelf.failed)
        Task { await shelf.load() }
        try await server.answer(2, #"{"kinds":[]}"#)
        #expect(shelf.sources?.kinds == [] && !shelf.failed)
    }

    @Test("news while a read is on its way: its answer is old, and one more read brings the last")
    func overlapping() async throws {
        let (server, shelf) = try await opened()
        for _ in 0..<5 { shelf.heard(.routinesChanged, before: nil) }
        try await server.answer(0, wiki)
        #expect(shelf.sources == nil && server.calls.count == 2)
        try await server.answer(1, documents)
        #expect(shelf.sources?.kinds == ["documents"] && server.calls.count == 2)
    }

    @Test("a new line reads at once, whatever a read from before does")
    func reconnected() async throws {
        let (server, shelf) = try await opened()
        Task { await shelf.load() }
        try await server.answer(1, documents)
        try await server.answer(0, wiki)
        #expect(shelf.sources?.kinds == ["documents"])
    }

    @Test("the line comes back without the routine: what was read goes before the server answers")
    func lostMeanwhile() async throws {
        let (server, shelf) = try await shelf(with: wiki)
        Task { await shelf.load() }
        await server.sent(1)
        #expect(shelf.sources?.kinds == ["wiki"])
        server.routines = []
        Task { await shelf.load() }
        await server.sent(2)
        #expect(shelf.sources == nil && !shelf.failed)
    }

    @Test("signed out, nothing stays, nor comes with an answer still on its way")
    func signedOut() async throws {
        let (server, shelf) = try await shelf(with: wiki)
        shelf.heard(.docs, before: nil)
        await server.sent(1)
        shelf.forget()
        #expect(shelf.sources == nil && !shelf.failed)
        try await server.answer(1, documents)
        #expect(shelf.sources == nil && !shelf.failed)
        // A read asked just before the sign-out, and not sent yet, doesn't go.
        shelf.heard(.docs, before: nil)
        shelf.forget()
        await settle()
        #expect(server.calls.count == 2)
        // Nor does a read that never ended keep the next session from reading.
        Task { await shelf.load() }
        try await server.answer(2, wiki)
        #expect(shelf.sources?.kinds == ["wiki"])
    }

    @Test("the review is of the team's or of their own, as the list has the routine now")
    func shared() async throws {
        let (server, shelf) = try await shelf(with: #"{"kinds":[],"review":true}"#)
        #expect(shelf.shared)
        server.routines = [try routine(#""agentId":"cedar","conversationId":"garden","scope":"me""#)]
        #expect(!shelf.shared)
        server.routines = []
        #expect(!shelf.shared)
    }

    @Test("a routine, a service, a folder, the skills or its agent changed: read again, with the last answer in view",
          arguments: [#"{"type":"routines_changed"}"#, #"{"type":"connections"}"#, #"{"type":"docs"}"#, #"{"type":"skills_changed"}"#, #"{"type":"agent","agent":{"id":"cedar","name":"cedar"}}"#,
                      #"{"type":"routine","routine":{"id":"weekly","agentId":"cedar","conversationId":"garden","scope":"channel"}}"#])
    func again(_ news: String) async throws {
        let (server, shelf) = try await shelf(with: wiki)
        shelf.heard(try event(news), before: nil)
        await settle()
        #expect(shelf.sources?.kinds == ["wiki"] && server.calls.count == 2)
    }

    @Test("their access may have changed: what was read goes at once, and the server says what is left",
          arguments: [#"{"type":"people","people":[]}"#, #"{"type":"agent_access","access":{}}"#, #"{"type":"conversation_removed","id":"garden"}"#,
                      #"{"type":"conversation","conversation":{"id":"garden","kind":"channel","name":"garden","members":["cedar"],"people":[{"id":"a","since":2}]}}"#,
                      #"{"type":"agent","agent":{"id":"cedar","name":"cedar","archived":true}}"#, #"{"type":"agent","agent":{"id":"cedar","name":"cedar","deleted":true}}"#, #"{"type":"routine_removed","id":"weekly"}"#])
    func withdrawn(_ news: String) async throws {
        let (server, shelf) = try await shelf(with: wiki)
        shelf.heard(try event(news), before: try garden(#","people":[{"id":"a","since":1}]"#))
        #expect(shelf.sources == nil && !shelf.failed)
        try await server.refuse(1) // whoever lost it gets the refusal of the page: not "none"
        #expect(shelf.sources == nil && shelf.failed && server.calls.count == 2)
    }

    @Test("another reader of its channel is any change of these",
          arguments: [#""kind":"dm""#, #""name":"orchard""#, #""owner":"ana""#, #""archived":true"#, #""pair":true"#, #""createdBy":"ana""#, #""members":["cedar","fern"]"#, #""people":[{"id":"a","since":1}]"#])
    func audience(_ change: String) async throws {
        let key = change.prefix { $0 != ":" }
        let same = [#""kind":"channel""#, #""name":"garden""#, #""members":["cedar"]"#].filter { !$0.hasPrefix(key) }
        let changed = #"{"type":"conversation","conversation":{"id":"garden",\#((same + [change]).joined(separator: ","))}}"#
        let (server, shelf) = try await shelf(with: wiki)
        shelf.heard(try event(changed), before: try garden())
        await settle()
        #expect(shelf.sources == nil && server.calls.count == 2)
    }

    @Test("an answer from before the access changed doesn't come back")
    func stale() async throws {
        let (server, shelf) = try await shelf(with: wiki)
        shelf.heard(.routinesChanged, before: nil)
        await server.sent(1)
        shelf.heard(try event(#"{"type":"people","people":[]}"#), before: nil)
        try await server.answer(1, wiki)
        #expect(shelf.sources == nil && server.calls.count == 3)
    }

    @Test("a message counted in its channel, and what is of others: nothing is asked",
          arguments: [#"{"type":"conversation","conversation":{"id":"garden","kind":"channel","name":"garden","members":["cedar"],"unread":3}}"#,
                      #"{"type":"agent","agent":{"id":"fern","name":"fern"}}"#, #"{"type":"conversation_removed","id":"other"}"#, #"{"type":"routine_removed","id":"later"}"#])
    func others(_ news: String) async throws {
        let (server, shelf) = try await shelf(with: wiki)
        shelf.heard(try event(news), before: try garden())
        await settle()
        #expect(shelf.sources?.kinds == ["wiki"] && server.calls.count == 1)
    }
}

/// The waits before a lost read goes again, each over only when the test says so.
@MainActor private final class Rests {
    private(set) var asked: [Duration] = []
    private var waiting: [CheckedContinuation<Void, Never>] = []
    func rest(_ time: Duration) async throws {
        asked.append(time)
        await withCheckedContinuation { waiting.append($0) }
        try Task.checkCancellation()
    }
    /// The one under way is over.
    func over() async {
        for _ in 0..<1000 where waiting.isEmpty { await Task.yield() }
        let all = waiting
        waiting = []
        for one in all { one.resume() }
        await settle()
    }
}

@MainActor
@Suite("A read of what a routine can look up that the network loses")
struct RoutineSourcesLostTests {
    private let wiki = #"{"kinds":["wiki"]}"#

    private func opened() async throws -> (FakeServer, SourcesShelf, Rests) {
        let server = FakeServer(), rests = Rests()
        server.routines = [try read(#"{"id":"weekly","agentId":"cedar","conversationId":"garden","scope":"channel"}"#)]
        let shelf = SourcesShelf(server, server.routines[0]) { try await rests.rest($0) }
        Task { await shelf.load() }
        await server.sent(0)
        return (server, shelf, rests)
    }

    @Test("goes again before anything is said, and its answer is the one shown")
    func again() async throws {
        let (server, shelf, rests) = try await opened()
        try await server.lose(0)
        #expect(shelf.shown(nil) == .waiting && server.calls.count == 1 && rests.asked == [.seconds(1)])
        await rests.over()
        #expect(shelf.shown(nil) == .waiting && server.calls.count == 2)
        try await server.answer(1, wiki)
        #expect(shelf.sources?.kinds == ["wiki"] && server.calls.count == 2 && rests.asked.count == 1)
    }

    @Test("goes three more times, further apart, and only then it failed")
    func limit() async throws {
        let (server, shelf, rests) = try await opened()
        for n in 0..<3 {
            try await server.lose(n)
            #expect(shelf.shown(nil) == .waiting && server.calls.count == n + 1)
            await rests.over()
            #expect(server.calls.count == n + 2)
        }
        try await server.lose(3)
        #expect(shelf.shown(nil) == .failed && server.calls.count == 4)
        #expect(rests.asked == [.seconds(1), .seconds(3), .seconds(9)])
    }

    @Test("a refusal, or a server that failed, is said at once, and nothing goes again", arguments: [nil, "failed"])
    func refusal(_ code: String?) async throws {
        let (server, shelf, rests) = try await opened()
        try await server.refuse(0, code: code)
        #expect(shelf.shown(nil) == .failed && server.calls.count == 1 && rests.asked.isEmpty)
    }

    @Test("a refusal after one lost is said at once too")
    func refusedLater() async throws {
        let (server, shelf, rests) = try await opened()
        try await server.lose(0)
        await rests.over()
        try await server.refuse(1)
        #expect(shelf.shown(nil) == .failed && server.calls.count == 2 && rests.asked.count == 1)
    }

    @Test("what was read before stays while another goes, and goes when the last one is lost")
    func stays() async throws {
        let (server, shelf, rests) = try await opened()
        try await server.answer(0, wiki)
        shelf.heard(.docs, before: nil)
        for n in 1...3 {
            try await server.lose(n)
            #expect(shelf.sources?.kinds == ["wiki"] && !shelf.failed)
            await rests.over()
        }
        try await server.lose(4)
        #expect(shelf.sources == nil && shelf.failed)
    }

    @Test("with no line, nothing goes nor is said until it is back")
    func offline() async throws {
        let (server, shelf, rests) = try await opened()
        server.isLive = false
        try await server.lose(0)
        #expect(shelf.shown(nil) == .waiting && rests.asked.isEmpty)
        // It falls between one and the other.
        server.isLive = true
        Task { await shelf.load() }
        try await server.lose(1)
        server.isLive = false
        await rests.over()
        #expect(shelf.shown(nil) == .waiting && server.calls.count == 2)
        server.isLive = true
        Task { await shelf.load() }
        try await server.answer(2, wiki)
        #expect(shelf.sources?.kinds == ["wiki"])
    }

    @Test("nothing goes again once the screen closed, or this phone was signed out", arguments: [false, true])
    func ended(_ signedOut: Bool) async throws {
        let (server, shelf, rests) = try await opened()
        try await server.lose(0)
        if signedOut { shelf.forget() } else { shelf.stop() }
        await rests.over()
        #expect(server.calls.count == 1 && shelf.shown(nil) == .waiting)
        // Nor with the read still on its way when it ended.
        Task { await shelf.load() }
        await server.sent(1)
        if signedOut { shelf.forget() } else { shelf.stop() }
        try await server.lose(1)
        #expect(server.calls.count == 2 && shelf.shown(nil) == .waiting && rests.asked.count == 1)
    }

    @Test("a shelf that no one holds any more asks nothing")
    func gone() async throws {
        let server = FakeServer(), rests = Rests()
        server.routines = [try read(#"{"id":"weekly","agentId":"cedar","conversationId":"garden","scope":"channel"}"#)]
        var shelf: SourcesShelf? = SourcesShelf(server, server.routines[0]) { try await rests.rest($0) }
        weak let left = shelf
        Task { [shelf] in await shelf?.load() }
        try await server.lose(0)
        shelf = nil
        await rests.over()
        #expect(server.calls.count == 1 && left == nil)
    }

    @Test("nor once the routine is no longer this person's")
    func unlisted() async throws {
        let (server, shelf, rests) = try await opened()
        try await server.lose(0)
        let had = server.routines
        server.routines = []
        await rests.over()
        #expect(shelf.shown(nil) == .failed && server.calls.count == 1)
        server.routines = had
        Task { await shelf.load() }
        await server.sent(1)
        server.routines = []
        try await server.lose(1)
        #expect(shelf.shown(nil) == .failed && rests.asked.count == 1)
    }

    @Test("news in the wait reads at once, in its place")
    func news() async throws {
        let (server, shelf, rests) = try await opened()
        try await server.lose(0)
        shelf.heard(.conversationRemoved("garden"), before: nil)
        try await server.answer(1, #"{"kinds":["documents"]}"#)
        await rests.over()
        #expect(shelf.sources?.kinds == ["documents"] && server.calls.count == 2)
    }

    @Test("someone tries again after the failure: it is loading at once, with its own tries before it failed again")
    func retried() async throws {
        let (server, shelf, rests) = try await opened()
        for n in 0..<3 {
            try await server.lose(n)
            await rests.over()
        }
        try await server.lose(3)
        #expect(shelf.shown(nil) == .failed)
        Task { await shelf.load() }
        for n in 4..<7 {
            try await server.lose(n)
            #expect(shelf.shown(nil) == .waiting)
            await rests.over()
        }
        try await server.lose(7)
        #expect(shelf.shown(nil) == .failed)
        Task { await shelf.load() }
        try await server.answer(8, wiki)
        #expect(shelf.sources?.kinds == ["wiki"])
    }
}

@MainActor
@Suite("What a routine can look up, with something else picked in its form")
struct RoutineSourcesChoiceTests {
    private func saved(_ more: String = #""agentId":"cedar","conversationId":"garden","scope":"channel""#) throws -> Routine { try read(#"{"id":"weekly","name":"Calls",\#(more)}"#) }

    @MainActor private struct Opened {
        let server: FakeServer
        let shelf: SourcesShelf
        let form: RoutineForm
        let fields: RoutineFields
        /// What its screen says, with the form as it opened and what `pick` changes in it.
        func says(_ pick: (inout RoutineFields) -> Void = { _ in }) -> SourcesShown {
            var f = fields
            pick(&f)
            return shelf.shown(form.chosen(f, isChannel: Self.isChannel))
        }
        static func isChannel(_ id: String) -> Bool { ["garden", "shed"].contains(id) }
    }
    private func opened(_ routine: Routine, _ answer: String = #"{"kinds":["wiki"]}"#) async throws -> Opened {
        let server = FakeServer(), form = RoutineForm(routine, start: nil, phoneOffset: 0)
        server.routines = [routine]
        let shelf = SourcesShelf(server, routine)
        Task { await shelf.load() }
        try await server.answer(0, answer)
        return Opened(server: server, shelf: shelf, form: form, fields: form.opened(firstAgent: "fern", isChannel: Opened.isChannel, routines: [routine]))
    }

    @Test("another agent, or another place: only that it has to be saved, until they go back to the saved one")
    func another() async throws {
        let open = try await opened(try saved())
        let sources = SourcesShown.sources(try read(#"{"kinds":["wiki"]}"#))
        #expect(open.says() == sources)
        #expect(open.says { $0.agentId = "fern" } == .unsaved)
        #expect(open.says { $0.place = "shed" } == .unsaved)
        #expect(open.says { $0.place = "dm" } == .unsaved)
        await settle()
        #expect(open.says() == sources && open.server.calls.count == 1) // what was read is still there
        #expect(open.shelf.shown(nil) == sources)
    }

    @Test("the direct conversation with its agent is the saved one, and with another agent it isn't")
    func direct() async throws {
        let open = try await opened(try saved(#""agentId":"cedar","conversationId":"cedar-dm","scope":"me""#))
        #expect(open.says() != .unsaved && open.says { $0.place = "dm" } != .unsaved)
        #expect(open.says { $0.agentId = "fern" } == .unsaved && open.says { $0.place = "garden" } == .unsaved)
    }

    @Test("what changes nothing of its sources can be changed with them in view")
    func same() async throws {
        let open = try await opened(try saved())
        #expect(open.says { ($0.name, $0.prompt, $0.enabled, $0.once, $0.time, $0.days) = ("Later", "Sum up", false, true, 5, [6]) } == open.says())
        #expect(open.says() != .unsaved)
    }

    @Test("neither a failure nor a wait is said of what isn't saved")
    func failed() async throws {
        let open = try await opened(try saved(), "{}")
        #expect(open.says() == .failed && open.says { $0.agentId = "fern" } == .unsaved)
        open.shelf.heard(.connections, before: nil)
        open.shelf.heard(.conversationRemoved("garden"), before: nil)
        #expect(open.says() == .waiting && open.says { $0.agentId = "fern" } == .unsaved)
    }

    @Test("someone else saves it with another agent: the form still has the one from before, until they pick the new one")
    func elsewhere() async throws {
        let open = try await opened(try saved())
        open.server.routines = [try saved(#""agentId":"fern","conversationId":"garden","scope":"channel""#)]
        #expect(open.says() == .unsaved && open.says { $0.agentId = "fern" } != .unsaved)
    }
}

/// The app around it has no test of its own: these hold its source to what the shelf counts on.
@Suite("What a routine can look up, in the app")
struct RoutineSourcesAppTests {
    private func source(_ name: String) throws -> String {
        try String(contentsOf: URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../Tucano/\(name)").standardizedFileURL, encoding: .utf8)
    }
    /// These, one after the other.
    private func inOrder(_ text: String, _ parts: String...) -> Bool {
        var rest = text[...]
        for part in parts {
            guard let found = rest.range(of: part) else { return false }
            rest = rest[found.upperBound...]
        }
        return true
    }

    @Test("the Store asks only a server that lists it, and tells the shelf of the sign-out, the line and the news")
    func store() throws {
        let store = try source("Store.swift")
        #expect(store.contains("var onPostgres: Bool { served.methods != nil }"))
        #expect(store.contains(#"var servesSources: Bool { onPostgres && serves("routineSources") }"#))
        #expect(inOrder(store, "var phase", "didSet", "for shelf in sources.allObjects { shelf.forget() }", "conversations = []"))
        #expect(inOrder(store, "phase = .live", "for shelf in sources.allObjects { Task { await shelf.load() } }", "keepCopy()"))
        #expect(inOrder(store, "private func apply(_ e: Event) {", "if case .conversation(let c) = e { conversation(c.id) } else { nil }", "for shelf in sources.allObjects { shelf.heard(e, before: priorConversation) }", "switch e {"))
        #expect(inOrder(store, "func sourcesShelf(", "sources.add(shelf)", "if phase == .live { Task { await shelf.load() } }", "return shelf"))
    }

    @Test("the screen says a failure before anything else, and only whoever may change a routine gets its form")
    func screens() throws {
        let part = try source("RoutineSources.swift")
        #expect(part.contains("func opens(_ r: Routine) -> Bool { canEdit(r) || servesSources || servesRoutineWebhooks }"))
        #expect(inOrder(part, "if let shelf, store.servesSources {", "switch shelf.shown(choice) {", "case .unsaved:", "Text(unsavedWords)", "case .failed:", "Não consegui carregar esta parte.", "case .sources(let sources):"))
        #expect(part.contains("if edits ?? store.canEdit(routine) { RoutineEditor(existing: routine) } else { RoutineSourcesSheet(routine: routine) }"))
        #expect(part.contains("shelf = store.sourcesShelf(routine)"))
        let lists = try source("Screens.swift")
        #expect(!lists.contains("RoutineEditor(existing: $0)"))
        #expect(lists.components(separatedBy: "OpenRoutine(routine: $0)").count == 3 && lists.components(separatedBy: "if store.opens(r) {").count == 3)
        #expect(try source("RoutineEditor.swift").contains(".routineSources($sources, of: existing, choice: choice)"))
    }

    @Test("a form that opened with no routine, and finds it on the server, reads its sources and its webhook then, and not again under another name",
          arguments: [("RoutineSources.swift", "sourcesShelf"), ("RoutineWebhook.swift", "webhookShelf")])
    func found(_ file: String, _ shelf: String) throws {
        let part = try source(file)
        // By its id: another name, or anything else that changes in it, isn't another routine.
        #expect(inOrder(part, ".onAppear(perform: open)", ".onChange(of: routine?.id) { open() }", ".onDisappear {", "store.hides(shelf)", "shelf = nil",
                        "private func open() { if shelf == nil, let routine { shelf = store.\(shelf)(routine) } }"))
        #expect(part.components(separatedBy: "store.\(shelf)(").count == 2)
        let editor = try source("RoutineEditor.swift")
        #expect(inOrder(editor, "private var existing: Routine? { bound ?? original }", ".routineSources($sources, of: existing,", ".routineWebhook($webhook, of: existing)",
                        "bound = sending.recovered", "} else if sending.session.action == .edit {", "refresh(sending)"))
    }
}
