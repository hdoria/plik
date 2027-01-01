import Foundation
import Testing
@testable import TucanoCore

private let server = URL(string: "https://ana.example.com")!
private let plan = URL(string: "https://ana.example.com/artifact/a1/plan.pdf?download=1")!
private let notes = URL(string: "https://ana.example.com/artifact/b2/notes.txt?download=1")!
private let elsewhere = URL(string: "https://files.example.net/plan.pdf")!

@Suite("What a page downloads, offered over it") @MainActor struct PageFilesTests {
    private let files = PageFiles()
    private let first = URL(filePath: "/1/plan.pdf")
    private let second = URL(filePath: "/2/notes.txt")

    /// What the person is told when it ends so.
    private func told(_ end: Result<URL, NotSaved>?, at address: URL? = plan) -> [NotSaved] {
        var said: [NotSaved] = []
        files.ends(end, at: address) { said.append($0) }
        return said
    }

    @Test("two that come together are offered one after the other") func line() {
        #expect(files.asks(for: plan) && files.asks(for: notes))
        #expect(told(.success(first)).isEmpty && told(.success(second), at: notes).isEmpty)
        #expect(files.offered == first)
        files.offered = nil // as the system's sheet does when it is put away
        #expect(files.next() == first && files.offered == second)
        files.offered = nil
        #expect(files.next() == second && files.offered == nil)
        #expect(files.next() == nil)
    }

    @Test("tapped twice it is one, until it is put away") func twice() {
        #expect(files.asks(for: plan) && !files.asks(for: plan))
        _ = told(.success(first))
        #expect(!files.asks(for: plan))
        files.next()
        #expect(files.asks(for: plan))
    }

    @Test("one that did not come is told of, and can be asked for again", arguments: [NotSaved.offline, .signedOut, .unavailable, .failed]) func lost(_ why: NotSaved) {
        #expect(files.asks(for: plan))
        #expect(told(.failure(why)) == [why] && files.offered == nil)
        #expect(files.asks(for: plan))
    }

    @Test("one let go of says nothing, and can be asked for again") func letGo() {
        #expect(files.asks(for: plan))
        #expect(told(nil).isEmpty && files.offered == nil && files.asks(for: plan))
    }

    @Test("another page in its place asks for what the first had on its way, and not for what is being offered") func another() {
        #expect(files.asks(for: plan) && files.asks(for: notes))
        _ = told(.success(first))
        files.leaves()
        #expect(files.asks(for: notes) && !files.asks(for: plan))
    }

    @Test("what the button brought waits for its turn too") func button() {
        _ = told(.success(first))
        files.offer(second)
        #expect(files.offered == first)
        files.next()
        #expect(files.offered == second)
    }

    @Test("closed in the middle, nothing opens, nothing is said and nothing stays") func closed() throws {
        let own = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: own, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: own) }
        let late = own.appending(path: "plan.pdf")
        try Data("a".utf8).write(to: late)
        _ = told(.success(first))
        _ = told(.success(second), at: notes)
        files.close()
        files.next()
        files.offered = nil
        #expect(told(.failure(.offline)).isEmpty && told(.success(late)).isEmpty && files.offered == nil)
        #expect(!FileManager.default.fileExists(atPath: own.path))
    }
}

@Suite("Why a file of a page did not come") struct PageDownloadEndsTests {
    private func answer(_ status: Int, from url: URL = plan) -> URLResponse { HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)! }

    @Test("what the server says in place of the file is never the file", arguments: [
        (401, NotSaved.signedOut), (403, .unavailable), (404, .unavailable), (410, .unavailable), (302, .failed), (429, .failed), (500, .failed), (503, .failed),
    ]) func refused(_ status: Int, _ why: NotSaved) {
        #expect(NotSaved(download: answer(status), server: server) == why)
        // Of any other address, that is not this server's word.
        #expect(NotSaved(download: answer(status, from: elsewhere), server: server) == .failed)
    }

    @Test("the file is the file: as it came, or made by the page itself, which has no status") func came() {
        for status in [200, 201, 206] { #expect(NotSaved(download: answer(status), server: server) == nil) }
        for made in ["blob:https://ana.example.com/5b0f", "data:text/plain,a"] {
            let answer = URLResponse(url: URL(string: made)!, mimeType: "text/plain", expectedContentLength: 1, textEncodingName: nil)
            #expect(NotSaved(download: answer, server: server) == nil)
        }
    }

    @Test("the connection is only of a file of the server's", arguments: [URLError.Code.notConnectedToInternet, .networkConnectionLost, .timedOut, .cannotConnectToHost])
    func offline(_ code: URLError.Code) {
        // As WebKit gives it.
        let error = NSError(domain: NSURLErrorDomain, code: code.rawValue)
        #expect(NotSaved(download: error, at: plan, server: server) == .offline)
        #expect(NotSaved(download: error, at: elsewhere, server: server) == .failed)
        #expect(NotSaved(download: error, at: URL(string: "blob:https://ana.example.com/5b0f"), server: server) == .failed)
        #expect(NotSaved(download: error, at: nil, server: server) == .failed)
    }

    @Test("a phone that could not keep it does not blame the connection") func disk() {
        for code in [URLError.Code.cannotCreateFile, .cannotWriteToFile, .cannotMoveFile, .downloadDecodingFailedToComplete] {
            #expect(NotSaved(download: URLError(code), at: plan, server: server) == .failed)
        }
        #expect(NotSaved(download: CocoaError(.fileWriteOutOfSpace), at: plan, server: server) == .failed)
    }

    @Test("one that was let go of has nothing to say") func cancelled() {
        #expect(NotSaved(download: NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled), at: plan, server: server) == nil)
    }
}
