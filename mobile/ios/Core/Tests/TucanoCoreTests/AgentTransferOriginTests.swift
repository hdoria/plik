import Foundation
import Testing
@testable import TucanoCore

/// The line of the invites' tests, with a team of no one.
@MainActor private final class PackageServer: TransferLine {
    let line = InviteServer()
    var agents: [Agent] = []
    func request(_ method: String, _ params: [String: JSON]) async throws -> JSON? { try await line.request(method, params) }
    func reload() async -> Bool { true }
}

private func preview(_ over: String = "") -> String {
    #"{"once":true,"agents":[{"effort":"low","handle":"faro","instructions":"Responda.","look":{},"name":"Faro","role":"","skills":[]}],"left":[],"skills":[]\#(over)}"#
}

private func package(_ count: Int) -> Data { Data([0x1F, 0x8B]) + Data(count: count - 2) }

@MainActor @Suite("The package of another app")
struct AgentTransferOriginTests {
    private func picked(_ data: Data, _ answer: String) async throws -> (PackageServer, ImportDesk) {
        let server = PackageServer()
        let desk = ImportDesk(server)
        async let reading: Void = desk.pick(size: nil) { data }
        _ = try await server.line.call(0)
        try await server.line.ok(0, answer)
        try await reading
        return (server, desk)
    }

    @Test("goes whole, as it is, and the import sends what was shown") func whole() async throws {
        let data = Data([0x1F, 0x8B, 0xFF, 0xFB, 0xF0])
        let (server, desk) = try await picked(data, preview(#","from":"openclaw","out":[]"#))
        let text = JSON.string("data:application/gzip;base64,H4v/+/A=")
        #expect(server.line.asked[0].params["text"] == text)
        async let sent: Void = desk.confirm()
        #expect(try await server.line.call(1).params["text"] == text)
        try await server.line.ok(1, #"{"agents":[{"id":"n1","name":"Faro"}],"skills":0}"#)
        try await sent
        #expect(desk.done?.map(\.id) == ["n1"])
    }

    @Test("over its size it is not sent, and is told from a long text") func tooBig() async throws {
        let server = PackageServer()
        let desk = ImportDesk(server)
        await #expect(throws: FileProblem.packed) { try await desk.pick(size: nil) { package(AgentPackage.bytes + 1) } }
        // One that stopped at the most the phone reads is a package all the same.
        await #expect(throws: FileProblem.packed) { try await desk.pick(size: nil) { package(AgentFileLimits.bytes + 1) } }
        #expect(server.line.asked.isEmpty && !desk.reading)
        _ = try await picked(package(AgentPackage.bytes), preview())
    }

    @Test("says which app it is from and what stays there, and tells no log the names") func origin() async throws {
        let out = #","from":"openclaw","out":[{"names":["statuspage","tracker"],"what":"connections"},{"more":11,"names":["a.md"],"what":"files"}]"#
        let (_, desk) = try await picked(package(9), preview(out))
        let origin = try #require(desk.origin)
        #expect(origin.from == "openclaw" && origin.out.map(\.what) == ["connections", "files"])
        #expect(origin.out.map(\.names) == [["statuspage", "tracker"], ["a.md"]] && origin.out.map(\.more) == [nil, 11])
        #expect(!String(reflecting: origin).contains("statuspage") && !"\(origin.out[1])".contains("a.md"))
    }

    @Test("a file of agents, and a server from before, have none; another file, or the end, takes it out") func none() async throws {
        #expect(try await picked(Data("{}".utf8), preview()).1.origin == nil)
        let (server, desk) = try await picked(package(9), preview(#","from":"openclaw""#))
        #expect(desk.origin?.out.isEmpty == true)
        async let other: Void = desk.pick(size: nil) { Data("{}".utf8) }
        _ = try await server.line.call(1)
        #expect(desk.origin == nil)
        try await server.line.ok(1, preview(#","from":"openclaw""#))
        try await other
        #expect(desk.origin != nil)
        desk.close()
        #expect(desk.origin == nil)
    }
}
