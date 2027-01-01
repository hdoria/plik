import Foundation
import Testing
@testable import TucanoCore

private let server = URL(string: "https://ana.example.com")!
private let plan = URL(string: "https://ana.example.com/artifact/a1/plan.pdf?download=1")!
private let notes = URL(string: "https://ana.example.com/artifact/b2/notes.txt?download=1")!
private let elsewhere = URL(string: "https://files.example.net/plan.pdf")!

/// What stands for the system's download.
private final class Coming { var stopped = false }

@Suite("What a page downloads, offered over it") @MainActor struct PageFilesTests {
    private let files = PageFiles()
    private let one = Coming()
    private let two = Coming()
    private let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    private var first: URL { folder.appending(path: "1/plan.pdf") }
    private var second: URL { folder.appending(path: "2/notes.txt") }

    private func asks(_ it: Coming, for address: URL? = plan) -> Bool { files.asks(it, for: address) { it.stopped = true } }

    /// What the person is told when it ends so.
    private func told(_ end: Result<URL, NotSaved>?, of it: Coming) -> [NotSaved] {
        var said: [NotSaved] = []
        files.ends(end, of: it) { said.append($0) }
        return said
    }

    /// As the system's sheet does: it lets go of the file, and says so once it is gone.
    private func putAway() -> URL? {
        files.offered = nil
        return files.next()
    }

    @Test("two that come together are offered one after the other") func line() {
        #expect(asks(one) && asks(two, for: notes))
        #expect(told(.success(first), of: one).isEmpty && told(.success(second), of: two).isEmpty)
        #expect(files.offered == first)
        #expect(putAway() == first && files.offered == second)
        #expect(putAway() == second && files.offered == nil)
        #expect(putAway() == nil && files.offered == nil)
    }

    @Test("tapped twice it is one, until it is put away") func twice() {
        #expect(asks(one) && !asks(two) && asks(two, for: notes))
        _ = told(.success(first), of: one)
        #expect(!asks(Coming()))
        _ = putAway()
        #expect(asks(Coming()))
    }

    @Test("two with no address are two") func unnamed() { #expect(asks(one, for: nil) && asks(two, for: nil)) }

    @Test("one that did not come is told of, and can be asked for again", arguments: [NotSaved.offline, .signedOut, .unavailable, .failed]) func lost(_ why: NotSaved) {
        #expect(asks(one))
        #expect(told(.failure(why), of: one) == [why] && files.offered == nil)
        #expect(asks(two))
    }

    @Test("one let go of says nothing, and can be asked for again") func letGo() {
        #expect(asks(one))
        #expect(told(nil, of: one).isEmpty && files.offered == nil && asks(two))
    }

    @Test("who answers for it stays until it ends: its page may go for another before") func held() {
        weak var page: Coming?
        do {
            let asking = Coming()
            page = asking
            #expect(files.asks(one, for: plan) { asking.stopped = true })
        }
        #expect(page != nil)
        #expect(told(.success(first), of: one).isEmpty && files.offered == first && page == nil)
    }

    @Test("what the button brought waits for its turn too") func button() {
        #expect(asks(one))
        _ = told(.success(first), of: one)
        files.offer(second)
        #expect(files.offered == first)
        #expect(putAway() == first && files.offered == second)
    }

    @Test("closed, or signed out, in the middle: it stops, nothing opens, nothing is said and nothing stays") func closed() throws {
        defer { ExportFile.erase(folder) }
        let late = folder.appending(path: "3/late.pdf")
        for file in [first, second, late] {
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data("a".utf8).write(to: file)
        }
        let coming = Coming()
        #expect(asks(one) && asks(two, for: notes) && asks(coming, for: elsewhere))
        _ = told(.success(first), of: one)
        _ = told(.success(second), of: two)
        files.close()
        #expect(coming.stopped && !one.stopped && !two.stopped)
        #expect(files.offered == nil && !asks(Coming()))
        #expect(told(.failure(.offline), of: coming).isEmpty && told(.success(late), of: coming).isEmpty)
        // The one that was being offered is not taken from the app that may be reading it.
        #expect(putAway() == first && files.offered == nil)
        #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path) == ["1"])
    }

    @Test("a download from before sign-out says nothing after sign-in, even when the new page asks for the same address")
    func signedInAgain() throws {
        defer { ExportFile.erase(folder) }
        try FileManager.default.createDirectory(at: first.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("old contents".utf8).write(to: first)

        #expect(asks(one))
        files.close()
        files.open()
        #expect(one.stopped && asks(two))

        #expect(told(.failure(.offline), of: one).isEmpty)
        #expect(told(.success(first), of: one).isEmpty && files.offered == nil)
        #expect(!FileManager.default.fileExists(atPath: first.deletingLastPathComponent().path))
        #expect(told(.success(second), of: two).isEmpty && files.offered == second)
    }

    @Test("signed in again with the page still there, the next is offered, also when the one before never was") func back() {
        #expect(asks(one))
        _ = told(.success(first), of: one)
        files.open() // the page came back from under something else: what it offers stays
        #expect(files.offered == first && !asks(Coming()))
        files.close()
        files.open()
        #expect(asks(two, for: notes))
        #expect(told(.success(second), of: two).isEmpty && files.offered == second)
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
