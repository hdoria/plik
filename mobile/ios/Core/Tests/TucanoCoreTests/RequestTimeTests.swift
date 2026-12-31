import Foundation
import Network
import Testing
@testable import TucanoCore

private let line = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\nevent: hello\ndata: c1\n\n"

/// A server on this Mac that hands each connection over as it comes.
private final class Door: Sendable {
    private let listener: NWListener
    let origin: URL

    init(_ came: @escaping @Sendable (NWConnection) -> Void) async throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let listener = try NWListener(using: parameters)
        self.listener = listener
        listener.newConnectionHandler = { $0.start(queue: .global()); came($0) }
        let port: UInt16 = await withCheckedContinuation { ready in
            listener.stateUpdateHandler = { if case .ready = $0 { ready.resume(returning: listener.port?.rawValue ?? 0) } }
            listener.start(queue: .global())
        }
        origin = URL(string: "http://127.0.0.1:\(port)")!
    }

    func stop() { listener.cancel() }
}

/// A file that goes up or comes down a piece at a time, and never faster than that.
private enum Slowly {
    static let piece = 256 * 1024, pause = 0.05, pieces = 120
    static let size = piece * pieces
    static let least = pause * Double(pieces - 1)

    @Sendable static func serve(_ connection: NWConnection) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { data, _, _, _ in
            let asked = data ?? Data()
            guard asked.starts(with: Data("POST".utf8)) else {
                connection.send(content: Data("HTTP/1.1 200 OK\r\nContent-Length: \(size)\r\nConnection: close\r\n\r\n".utf8), completion: .contentProcessed { _ in })
                return give(connection, pieces)
            }
            let head = asked.range(of: Data("\r\n\r\n".utf8))?.upperBound ?? asked.endIndex
            take(connection, size - (asked.endIndex - head))
        }
    }

    private static func take(_ connection: NWConnection, _ left: Int) {
        guard left > 0 else {
            let body = #"{"path":"~/Enviados/a.zip"}"#
            return connection.send(content: Data("HTTP/1.1 200 OK\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)".utf8), completion: .contentProcessed { _ in connection.cancel() })
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + pause) {
            connection.receive(minimumIncompleteLength: min(piece, left), maximumLength: piece) { data, _, _, error in
                if let data, error == nil { take(connection, left - data.count) }
            }
        }
    }

    private static func give(_ connection: NWConnection, _ left: Int) {
        guard left > 0 else { return connection.cancel() }
        DispatchQueue.global().asyncAfter(deadline: .now() + pause) {
            connection.send(content: Data(count: piece), completion: .contentProcessed { if $0 == nil { give(connection, left - 1) } })
        }
    }
}

/// A server that keeps its connections: which one each request came by.
private actor Kept {
    private(set) var ways: [String: Int] = [:], calls = 0
    private var connections = 0

    func serve(_ connection: NWConnection) {
        connections += 1
        take(connection, connections)
    }

    private nonisolated func take(_ connection: NWConnection, _ number: Int, _ before: Data = Data()) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { data, _, _, _ in
            guard let data else { return }
            let all = before + data, text = String(decoding: all, as: UTF8.self)
            guard let end = text.range(of: "\r\n\r\n") else { return self.take(connection, number, all) }
            let length = text.lowercased().firstMatch(of: /content-length: (\d+)/).flatMap { Int($0.1) } ?? 0
            guard text[end.upperBound...].utf8.count >= length else { return self.take(connection, number, all) }
            let path = text.split(separator: " ").dropFirst().first.map { String($0.prefix { $0 != "?" }) } ?? ""
            Task {
                await self.came(path, number)
                connection.send(content: Data((path == "/events" ? line : "HTTP/1.1 204 No Content\r\n\r\n").utf8), completion: .contentProcessed { _ in })
                if path != "/events" { self.take(connection, number) }
            }
        }
    }

    private func came(_ path: String, _ number: Int) {
        ways[path] = number
        if path == "/rpc" { calls += 1 }
    }
}

/// What came down a line, by its kind.
private actor Said {
    private(set) var hellos = 0, downs = 0
    func take(_ incoming: Incoming) {
        switch incoming {
        case .hello: hellos += 1
        case .down: downs += 1
        default: break
        }
    }
}

@Suite("How long a request waits", .timeLimit(.minutes(1)))
struct RequestTimeTests {
    /// What the app asks for, outside the line, on a limit of its own.
    enum Asks: String, CaseIterable { case viewing, bring, upload, uploadFile = "upload of a file", finishSignIn = "sign-in-return" }

    private let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)

    /// How long `work` takes, in seconds. One that goes on past `most` is ended: it would hold the whole run.
    private func took(most: TimeInterval = 12, _ work: @escaping @Sendable () async throws -> Void) async throws -> TimeInterval {
        let began = ContinuousClock.now
        let going = Task { try await work() }
        let end = Task { try await Task.sleep(for: .seconds(most)); going.cancel() }
        defer { end.cancel() }
        try await going.value
        return began.duration(to: .now) / .seconds(1)
    }

    private func until(_ done: () async -> Bool) async throws {
        for _ in 0..<1000 where await !done() { try await Task.sleep(for: .milliseconds(10)) }
    }

    /// The link, with its line open, and what comes down it.
    private func opened(_ origin: URL, opening: TimeInterval = Link.OPENING) async throws -> (Link, Said, Task<Void, Never>) {
        let link = Link(origin: origin, token: "k", opening: opening), said = Said()
        let incoming = await link.incoming()
        let reading = Task { for await i in incoming { await said.take(i) } }
        try await until { await said.hellos == 1 }
        return (link, said, reading)
    }

    @Test("a server that takes it and says nothing is given up on in its time, and asked once", arguments: Asks.allCases)
    func silent(_ asks: Asks) async throws {
        let server = try await Site(holds: true) { $0 == "/events" ? line : nil }
        defer { server.stop() }
        let (link, _, reading) = try await opened(server.origin)
        let origin = server.origin, limit = 1.0
        let time = try await took {
            switch asks {
            case .viewing: #expect(await !link.viewing("c1", timeout: limit))
            case .bring:
                let file = try #require(OpenFile(origin.appending(path: "artifact/a1/plan.csv"), server: origin))
                await #expect(throws: NotSaved.offline) { try await link.bring(file, timeout: limit) }
            case .upload: await #expect(throws: URLError.self) { try await link.upload(Data("a".utf8), name: "a.zip", forMessage: true, timeout: limit) }
            case .uploadFile:
                let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
                try Data("a".utf8).write(to: file)
                defer { try? FileManager.default.removeItem(at: file) }
                await #expect(throws: URLError.self) { try await link.upload(file: file, forMessage: true, timeout: limit) }
            case .finishSignIn:
                let back = try #require(SignInReturn("popos://sign-in-return?url=\(origin.absoluteString)&code=c&state=s"))
                #expect(await link.finishSignIn(back, language: "en", timeout: limit) == .inDoubt)
            }
        }
        #expect(time > 0.9 && time < 10)
        #expect(await server.lines.filter { !$0.contains("/events") }.count == 1)
        reading.cancel()
        await link.stop()
    }

    @Test("a file that goes on moving is waited for, however long the whole of it takes", arguments: [Asks.upload, .bring])
    func moving(_ asks: Asks) async throws {
        let server = try await Door(Slowly.serve)
        defer { server.stop(); try? FileManager.default.removeItem(at: folder) }
        let link = Link(origin: server.origin, token: "k"), origin = server.origin, folder = folder, limit = 3.0
        let time = try await took(most: 45) {
            if asks == .upload {
                #expect(try await link.upload(Data(count: Slowly.size), name: "a.zip", forMessage: true, timeout: limit) == "~/Enviados/a.zip")
            } else {
                let file = try #require(OpenFile(origin.appending(path: "artifact/a1/a.zip"), server: origin))
                let copy = try await link.bring(file, in: folder, timeout: limit)
                #expect(try FileManager.default.attributesOfItem(atPath: copy.path)[.size] as? Int == Slowly.size)
            }
        }
        #expect(time >= Slowly.least && Slowly.least > limit * 1.5)
    }

    @Test("with no way to the server, a file says so at once, and the line waits for one")
    func noWay() async throws {
        let link = Link(origin: URL(string: "http://127.0.0.1:1")!, token: "k", opening: 6), said = Said()
        let incoming = await link.incoming()
        let reading = Task { for await i in incoming { await said.take(i) } }
        let time = try await took { await #expect(throws: URLError.self) { try await link.upload(Data("a".utf8), name: "a.zip", forMessage: true) } }
        #expect(time < 3)
        try await Task.sleep(for: .seconds(1))
        #expect(await said.downs == 0) // the system still looks for a way
        try await until { await said.downs == 1 } // in its own time
        #expect(await said.downs == 1)
        reading.cancel()
        await link.stop()
    }

    @Test("a line that died is found out by the person who comes back, and another opens")
    func deadLine() async throws {
        let server = try await Site(holds: true) { $0 == "/events" ? line : nil }
        defer { server.stop() }
        let (link, said, reading) = try await opened(server.origin)
        #expect(await link.quiet() < 25) // nothing else says it
        let time = try await took { if await !link.viewing("c1", timeout: 1) { await link.reconnect() } }
        #expect(time < 10)
        try await until { await said.hellos == 2 }
        #expect(await said.hellos == 2)
        reading.cancel()
        await link.stop()
    }

    /// By another session's connection, the server would answer for a line that is dead to this phone.
    @Test("which conversation is open is said by the connections of the line")
    func sameWay() async throws {
        let kept = Kept()
        let server = try await Door { connection in Task { await kept.serve(connection) } }
        defer { server.stop() }
        let (link, _, reading) = try await opened(server.origin)
        // A connection comes free a moment after its answer, so they are asked by turns until one takes the other's.
        var ways: [String: Int] = [:]
        for _ in 0..<40 where ways["/rpc"] == nil || ways["/viewing"] != ways["/rpc"] {
            let before = await kept.calls
            let call = Task { try await link.call("agents") } // it goes, and its answer never comes
            try await until { await kept.calls > before }
            call.cancel()
            try await Task.sleep(for: .milliseconds(50))
            #expect(await link.viewing("c1", timeout: 10))
            ways = await kept.ways
        }
        #expect(ways["/rpc"] != nil && ways["/viewing"] == ways["/rpc"])
        reading.cancel()
        await link.stop()
    }

    @Test("files on their way up hold no picture back")
    func pictures() async throws {
        let server = try await Site(holds: true) { $0.hasPrefix("/upload") ? nil : "HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\npng" }
        defer { server.stop() }
        let link = Link(origin: server.origin, token: "k", opening: 5)
        let most = await link.session.configuration.httpMaximumConnectionsPerHost
        let going = (0..<most).map { n in Task { try await link.upload(Data("a".utf8), name: "\(n).zip", forMessage: true) } }
        try await until { await server.requests.count == most }
        #expect(await server.requests.count == most)
        #expect(try await link.fetch("artifact/a1/a.png") == Data("png".utf8))
        for file in going { file.cancel() }
    }
}
