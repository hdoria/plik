import Foundation
import Network
import Testing
@testable import TucanoCore

/// A server on this Mac that answers each request with the next of its answers (the last one again), and keeps what was asked.
private final class Shelf: @unchecked Sendable {
    struct Answer {
        var status = 200
        var body = Data()
        var headers = ""
        /// What it says the body has, when that isn't what it sends.
        var length: Int?
    }

    private let listener: NWListener
    private let lock = NSLock()
    private var answers: [Answer]
    private var heads: [String] = []
    let origin: URL

    /// The head of each request, with its lines.
    var asked: [String] { lock.withLock { heads } }

    init(_ answers: Answer...) async throws {
        self.answers = answers
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let listener = try NWListener(using: parameters)
        self.listener = listener
        let (heard, hear) = AsyncStream<NWConnection>.makeStream()
        listener.newConnectionHandler = { hear.yield($0) }
        let port: UInt16 = await withCheckedContinuation { ready in
            listener.stateUpdateHandler = { if case .ready = $0 { ready.resume(returning: listener.port?.rawValue ?? 0) } }
            listener.start(queue: .global())
        }
        origin = URL(string: "http://127.0.0.1:\(port)")!
        Task { [weak self] in for await connection in heard { self?.take(connection) } }
    }

    private func take(_ connection: NWConnection) {
        connection.start(queue: .global())
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { data, _, _, _ in
            let answer = self.lock.withLock {
                self.heads.append(String(decoding: data ?? Data(), as: UTF8.self))
                return self.answers.count > 1 ? self.answers.removeFirst() : self.answers[0]
            }
            let head = "HTTP/1.1 \(answer.status) Said\r\nContent-Length: \(answer.length ?? answer.body.count)\r\n\(answer.headers)Connection: close\r\n\r\n"
            connection.send(content: Data(head.utf8) + answer.body, completion: .contentProcessed { _ in connection.cancel() })
        }
    }

    func stop() { listener.cancel() }
}

@Suite("A file of a conversation, open on its page")
struct OpenFileTests {
    private let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    private var left: [String] { (try? FileManager.default.subpathsOfDirectory(atPath: folder.path)) ?? [] }

    private func link(_ origin: URL) -> Link { Link(origin: origin, token: "secret-token") }
    private func file(_ origin: URL, _ name: String = "plan.csv") throws -> OpenFile {
        try #require(OpenFile(origin.appending(path: "artifact/a1").appending(component: name), server: origin))
    }

    @Test("it goes by the name it was sent with", arguments: [
        ("plan.csv", "plan.csv"),
        ("Pre%C3%A7os%20de%20mar%C3%A7o.csv", "Preços de março.csv"),
        ("caf%65%CC%81.txt", "cafe\u{301}.txt"),
        ("notes%20(2).txt", "notes (2).txt"),
        ("notes%20%282%29.txt", "notes (2).txt"),
        ("100%25.csv", "100%.csv"),
        ("a%2520b.txt", "a%20b.txt"),
        ("a+b.csv", "a+b.csv"),
        ("report.v2.final.pdf", "report.v2.final.pdf"),
        ("LICENSE", "LICENSE"),
        ("what%3F%23.txt", "what?#.txt"),
        ("up%2F..%2Fout.txt", "up_.._out.txt"),
        ("plan.csv?v=2#page=3", "plan.csv"),
    ]) func name(_ written: String, _ name: String) throws {
        let server = URL(string: "https://ana.example.com")!
        let file = try #require(OpenFile(URL(string: "https://ana.example.com/artifact/0b9c-1_x/\(written)")!, server: server))
        #expect(file.name == name)
        #expect(file.path == "artifact/0b9c-1_x/\(written.prefix { $0 != "?" })?download=1")
    }

    @Test("a name too long for a folder keeps its end") func longName() throws {
        let file = try file(URL(string: "https://ana.example.com")!, String(repeating: "表", count: 116) + ".csv")
        #expect(file.name == String(repeating: "表", count: 83) + ".csv")
    }

    @Test("nothing else has the button", arguments: [
        "https://ana.example.com/",
        "https://ana.example.com/doc/a1",
        "https://ana.example.com/artifact/a1",
        "https://ana.example.com/artifact/a1/",
        "https://ana.example.com/artifact/a1/b/plan.csv",
        "https://ana.example.com/x/artifact/a1/plan.csv",
        "https://ana.example.com/artifact/a1/%2E%2E",
        "https://ana.example.com/artifact/a1/%FF.csv",
        "https://ana.example.com//artifact/a1/plan.csv",
        "http://ana.example.com/artifact/a1/plan.csv",
        "https://ana.example.com:8443/artifact/a1/plan.csv",
        "https://5173-ana.example.com/artifact/a1/plan.csv",
        "https://evil.example.com/artifact/a1/plan.csv",
        "https://ana.example.com.evil.com/artifact/a1/plan.csv",
        "https://ana.example.com@evil.com/artifact/a1/plan.csv",
        "about:blank",
    ]) func noFile(_ page: String) throws {
        #expect(OpenFile(try #require(URL(string: page)), server: URL(string: "https://ana.example.com")!) == nil)
    }

    @Test("it comes as it was sent, byte by byte", arguments: [
        ("Preços.csv", Data([0x50, 0x72, 0x65, 0xE7, 0x6F, 0x3B, 0x80, 0x0D, 0x0A])), // the letters of Windows
        ("contract.pdf", Data("%PDF-1.7\n".utf8) + Data([0xE2, 0xE3, 0xCF, 0xD3, 0x0A]) + Data("%%EOF".utf8)),
        ("mark.txt", Data([0xEF, 0xBB, 0xBF, 0x61, 0x0D, 0x0A, 0x62, 0x0A])),
        ("any", Data((0 ... 255).map { UInt8($0) })),
        ("empty.txt", Data()),
    ]) func bytes(_ name: String, _ sent: Data) async throws {
        let shelf = try await Shelf(.init(body: sent, headers: "Content-Type: application/octet-stream\r\n"))
        defer { shelf.stop(); try? FileManager.default.removeItem(at: folder) }
        let file = try file(shelf.origin, name)
        let copy = try await link(shelf.origin).bring(file, in: folder)
        #expect(copy.lastPathComponent == name)
        #expect(try Data(contentsOf: copy) == sent)
        let asked = try #require(shelf.asked.first)
        #expect(asked.hasPrefix("GET /\(file.path) HTTP/1.1\r\n") && asked.contains("Cookie: tucano=secret-token\r\n"))
    }

    @Test("two of the same name are two files") func sameName() async throws {
        let shelf = try await Shelf(.init(body: Data("one".utf8)), .init(body: Data("two".utf8)))
        defer { shelf.stop(); try? FileManager.default.removeItem(at: folder) }
        let (link, file) = (link(shelf.origin), try file(shelf.origin))
        let copies = [try await link.bring(file, in: folder), try await link.bring(file, in: folder)]
        #expect(try copies.map { try String(contentsOf: $0, encoding: .utf8) } == ["one", "two"])
        #expect(copies.map(\.lastPathComponent) == ["plan.csv", "plan.csv"])
    }

    @Test("who lost the access gets nothing, whatever the app has of the file", arguments: [
        (401, NotSaved.signedOut), (403, .unavailable), (404, .unavailable), (410, .unavailable), (429, .failed), (500, .failed), (503, .failed), (204, .failed), (206, .failed),
    ]) func lost(_ status: Int, _ why: NotSaved) async throws {
        // What came before could be kept by who asks: only what the server says now counts.
        let had = Shelf.Answer(body: Data("secret".utf8), headers: "Cache-Control: max-age=3600\r\n")
        let shelf = try await Shelf(had, had, .init(status: status, body: Data("not a file".utf8)))
        defer { shelf.stop(); try? FileManager.default.removeItem(at: folder) }
        let (link, file) = (link(shelf.origin), try file(shelf.origin))
        #expect(try await link.fetch(file.path) == Data("secret".utf8))
        ExportFile.erase(try await link.bring(file, in: folder).deletingLastPathComponent())
        await #expect(throws: why) { try await link.bring(file, in: folder) }
        #expect(shelf.asked.count == 3)
        #expect(left == [])
    }

    @Test("the sign-in goes nowhere a redirect points to", arguments: [301, 302, 303, 307, 308]) func redirect(_ status: Int) async throws {
        let other = try await Shelf(.init(body: Data("a page".utf8)))
        let shelf = try await Shelf(.init(status: status, headers: "Location: \(other.origin.absoluteString)/artifact/a1/plan.csv\r\n"))
        defer { shelf.stop(); other.stop() }
        await #expect(throws: NotSaved.failed) { try await link(shelf.origin).bring(file(shelf.origin), in: folder) }
        #expect(other.asked == [] && left == [])
    }

    @Test("half a file is none, and neither is a server that isn't there") func half() async throws {
        let shelf = try await Shelf(.init(body: Data("half".utf8), length: 4000))
        await #expect(throws: NotSaved.offline) { try await link(shelf.origin).bring(file(shelf.origin), in: folder) }
        shelf.stop()
        let nobody = URL(string: "http://127.0.0.1:9")!
        await #expect(throws: NotSaved.offline) { try await link(nobody).bring(file(nobody), in: folder) }
        #expect(left == [])
    }

    @Test("what is shown and the server can't give just now was no refusal", arguments: [
        (500, Link.Failure.offline), (502, .offline), (503, .offline), (504, .offline), (408, .offline), (425, .offline), (429, .offline),
        (400, .refused("HTTP 400", code: "400")), (403, .refused("HTTP 403", code: "403")), (404, .refused("HTTP 404", code: "404")),
        (410, .refused("HTTP 410", code: "410")), (401, .signedOut),
    ]) func passing(_ status: Int, _ why: Link.Failure) async throws {
        let shelf = try await Shelf(.init(status: status, body: Data("no".utf8)))
        defer { shelf.stop() }
        await #expect(throws: why) { try await link(shelf.origin).fetch(file(shelf.origin).path) }
    }

    @Test("what the network doesn't bring whole is lost, and said at once with no way there") func lostOnTheWay() async throws {
        let shelf = try await Shelf(.init(body: Data("half".utf8), length: 4000))
        defer { shelf.stop() }
        await #expect(throws: Link.Failure.offline) { try await link(shelf.origin).fetch(file(shelf.origin).path) }
        // The system would keep these until there is a way, and say nothing meanwhile.
        for origin in ["http://127.0.0.1:9", "http://nowhere.invalid"].compactMap(URL.init(string:)) {
            let began = ContinuousClock.now
            await #expect(throws: Link.Failure.offline) { try await Link(origin: origin, token: "k", opening: 60).fetch("artifact/a1/x.png") }
            #expect(began.duration(to: .now) < .seconds(30))
        }
    }

    /// As a file on its page says, but for what the server can't give just now: that one is asked for again by itself.
    @Test("a picture that was refused says why in the words of a file", arguments: [
        (401, NotSaved.signedOut), (403, .unavailable), (404, .unavailable), (410, .unavailable), (400, .failed), (204, .failed), (429, .offline), (503, .offline),
    ]) func picture(_ status: Int, _ why: NotSaved) async throws {
        let shelf = try await Shelf(.init(status: status))
        defer { shelf.stop() }
        let no = try #require(await #expect(throws: Link.Failure.self) { try await link(shelf.origin).fetch(file(shelf.origin).path) })
        #expect(NotSaved(no) == why)
    }

    @Test("a picture the network loses is offline, and what is no picture failed") func lostPicture() async throws {
        let shelf = try await Shelf(.init(body: Data("half".utf8), length: 4000))
        defer { shelf.stop() }
        let no = try #require(await #expect(throws: Link.Failure.self) { try await link(shelf.origin).fetch(file(shelf.origin).path) })
        #expect(NotSaved(no) == .offline)
        #expect(NotSaved(CocoaError(.fileReadCorruptFile)) == .failed)
    }

    @Test("it goes by its title, or by the file's name with none", arguments: [
        (#""Sales of the month""#, "Sales of the month"), ("null", "chart.png"), (#""""#, "chart.png"), (#"" ""#, "chart.png"),
    ]) func called(_ title: String, _ called: String) throws {
        let artifact = try JSONDecoder().decode(Artifact.self, from: Data(#"{"id":"a","name":"chart.png","title":\#(title)}"#.utf8))
        #expect(artifact.called == called)
    }

    @Test("it says why, each in its own words") func words() {
        let said = [NotSaved.offline, .signedOut, .unavailable, .failed].map(\.why)
        #expect(Set(said).count == 4 && said[2] == "Este arquivo não está mais disponível para você.")
    }
}

@MainActor @Suite("The button of an open file")
struct FileSaverTests {
    /// What the server takes its time to bring.
    @MainActor private final class Coming {
        private(set) var asked = 0
        private var waiting: CheckedContinuation<URL, Error>?
        func bring() async throws -> URL {
            asked += 1
            return try await withCheckedThrowingContinuation { waiting = $0 }
        }
        func comes(_ result: Result<URL, Error>) { waiting?.resume(with: result); waiting = nil }
    }

    private func settle() async { for _ in 0 ..< 20 { await Task.yield() } }

    @Test("tapped twice, it brings one and says one end") func twice() async {
        let (coming, saver) = (Coming(), FileSaver())
        var ends: [Result<URL, NotSaved>] = []
        saver.save(coming.bring) { ends.append($0) }
        saver.save(coming.bring) { ends.append($0) }
        await settle()
        #expect(saver.saving && coming.asked == 1)
        coming.comes(.success(URL(filePath: "/plan.csv")))
        await settle()
        #expect(!saver.saving && ends == [.success(URL(filePath: "/plan.csv"))])

        saver.save(coming.bring) { ends.append($0) }
        await settle()
        coming.comes(.failure(NotSaved.unavailable))
        await settle()
        #expect(!saver.saving && ends.last == .failure(.unavailable))
    }

    @Test("closed in the middle, nothing opens after and nothing stays", arguments: [true, false]) func closed(_ comes: Bool) async throws {
        let own = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: own, withIntermediateDirectories: true)
        let copy = own.appending(path: "plan.csv")
        try Data("a".utf8).write(to: copy)
        defer { try? FileManager.default.removeItem(at: own) }
        let (coming, saver) = (Coming(), FileSaver())
        var ends = 0
        saver.save(coming.bring) { _ in ends += 1 }
        await settle()
        saver.close()
        #expect(!saver.saving)
        coming.comes(comes ? .success(copy) : .failure(NotSaved.offline))
        await settle()
        #expect(ends == 0 && !saver.saving)
        #expect(FileManager.default.fileExists(atPath: own.path) == !comes)
    }
}
