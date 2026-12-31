import Foundation
import Network
import Testing
@testable import TucanoCore

/// A server on this Mac that gives every request the same answer (nil: none, ever), and keeps what each one asked for.
final class Site: Sendable {
    private let listener: NWListener
    private let asked = Asked()
    let origin: URL

    actor Asked {
        private(set) var requests: [String] = []
        func add(_ request: String) { requests.append(request) }
    }

    /// `holds`: what it answers is never over, whatever it says of its size.
    init(holds: Bool = false, _ answer: @escaping @Sendable (_ path: String) -> String?) async throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let (listener, asked) = (try NWListener(using: parameters), asked)
        self.listener = listener
        listener.newConnectionHandler = { connection in
            connection.start(queue: .global())
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { data, _, _, _ in
                let request = String(decoding: data ?? Data(), as: UTF8.self)
                let path = request.prefix { $0 != "\r\n" }.split(separator: " ").dropFirst().first.map(String.init) ?? "/"
                Task {
                    await asked.add(request)
                    guard let said = answer(path) else { return }
                    connection.send(content: Data(said.utf8), completion: .contentProcessed { _ in if !holds { connection.cancel() } })
                }
            }
        }
        let port: UInt16 = await withCheckedContinuation { ready in
            listener.stateUpdateHandler = { if case .ready = $0 { ready.resume(returning: listener.port?.rawValue ?? 0) } }
            listener.start(queue: .global())
        }
        origin = URL(string: "http://127.0.0.1:\(port)")!
    }

    /// Each request, whole, and the first line of each.
    var requests: [String] { get async { await asked.requests } }
    var lines: [String] { get async { await requests.map { String($0.prefix { $0 != "\r\n" }) } } }
    func stop() { listener.cancel() }
}

@MainActor @Suite("The way in, at an address that sends the app somewhere else")
struct RedirectTests {
    private let flow = String(repeating: "s", count: 43)
    private let invite = "AbCdEfGhIjKlMnOpQrStUv"

    /// By the app's own session, over a socket.
    @Test("it doesn't go there, and says so", arguments: [301, 302, 303, 307, 308]) func stays(_ status: Int) async throws {
        // It would let anyone in: whatever gets here was followed.
        let key = #"{"key":"p_abcdefghijklmnopqrstuvwxyz","owner":"Eva","role":"member"}"#
        let other = try await Site { _ in "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: \(key.utf8.count)\r\nConnection: close\r\n\r\n\(key)" }
        let there = other.origin.absoluteString
        let link = try await Site { "HTTP/1.1 \(status) Moved\r\nLocation: \(there)\($0)\r\nContent-Length: \(key.utf8.count)\r\nConnection: close\r\n\r\n\(key)" }
        defer { link.stop(); other.stop() }
        let door = ServerJoinDoor(origin: link.origin, invite: invite, device: "iPhone", lang: { "en" })

        #expect(await door.read() == .moved)
        #expect(await door.ask("rui@example.com", flow: flow) == .moved)
        #expect(await door.ask(nil, flow: nil) == .moved)
        #expect(await door.askMember("rui@example.com", flow: flow) == .moved)
        #expect(await door.use(flow: flow, code: "123456") == .moved)
        #expect(await door.join(flow: flow, name: "Rui") == .moved)
        await #expect { _ = try await door.joinOne("Rui") } throws: { saysSo($0) }
        await #expect { _ = try await Pairing.redeem(origin: link.origin, code: invite, name: "iPhone") } throws: { saysSo($0) }
        #expect(await link.lines.count == 8)
        #expect(await other.lines == [])
    }

    private nonisolated func saysSo(_ error: any Error) -> Bool {
        if case .said(let why) = error as? Pairing.RedeemError { why.contains("leva a outro lugar") } else { false }
    }
}

@Suite("Someone signed in, at a server that sends the app somewhere else")
struct RedirectedKeyTests {
    /// Everything the app asks for with the person's key.
    enum Asks: String, CaseIterable { case line, call, viewing, fetch, bring, upload, uploadFile, finishSignIn }

    /// By the app's own sessions, over a socket.
    @Test("the key goes nowhere a redirect points to", arguments: Asks.allCases, [301, 302, 303, 307, 308])
    func stays(_ asks: Asks, _ status: Int) async throws {
        let hello = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\nevent: hello\ndata: c1\n\n"
        // It takes anything: whatever gets here was followed.
        let other = try await Site(holds: true) { $0 == "/events" ? hello : "HTTP/1.1 200 OK\r\nContent-Length: 12\r\nConnection: close\r\n\r\n{\"path\":\"x\"}" }
        let there = other.origin.absoluteString
        let server = try await Site(holds: true) { path in
            if path == "/events", asks != .line { return hello }
            return "HTTP/1.1 \(status) Moved\r\nLocation: \(there)\(path)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        }
        defer { server.stop(); other.stop() }
        let link = Link(origin: server.origin, token: "secret-token", answer: 5)
        var line = await link.incoming().makeAsyncIterator()
        switch await line.next() {
        case .hello: #expect(asks != .line)
        case .down: #expect(asks == .line)
        default: Issue.record("neither a line nor the lack of one")
        }

        switch asks {
        case .line: break
        case .call: await #expect(throws: Link.Failure.offline) { try await link.call("agents") }
        case .viewing: #expect(await link.viewing("a") == false)
        case .fetch:
            // The server's no: it isn't asked for again by itself, and it is said as of any picture that failed.
            let no = try #require(await #expect(throws: Link.Failure.self) { try await link.fetch("artifact/a1/plan.png") })
            #expect(no == .refused("HTTP \(status)", code: "\(status)") && NotSaved(no) == .failed)
        case .bring:
            let file = try #require(OpenFile(server.origin.appending(path: "artifact/a1/plan.csv"), server: server.origin))
            await #expect(throws: NotSaved.failed) { try await link.bring(file) }
        case .upload: await #expect(throws: Link.Failure.self) { try await link.upload(Data("a".utf8), name: "a.txt", forMessage: true) }
        case .uploadFile:
            let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
            try Data("a".utf8).write(to: file)
            defer { try? FileManager.default.removeItem(at: file) }
            await #expect(throws: Link.Failure.self) { try await link.upload(file: file, forMessage: true) }
        case .finishSignIn:
            let back = try #require(SignInReturn("popos://sign-in-return?url=\(server.origin.absoluteString)&code=c&state=s"))
            #expect(await link.finishSignIn(back, language: "en") == .inDoubt)
        }
        await link.stop()
        #expect(await other.requests == [])
    }
}
