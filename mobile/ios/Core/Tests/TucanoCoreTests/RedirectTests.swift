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
