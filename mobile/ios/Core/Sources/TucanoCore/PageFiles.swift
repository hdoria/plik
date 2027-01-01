import Foundation
import Observation

/// What a page of the server's downloads, for the system to share: one at a time, each once the one before was put away.
/// Once the page is closed nothing opens and nothing is said after.
@MainActor @Observable public final class PageFiles {
    /// The one being offered. The system's sheet lets go of it, and `next` comes once that sheet is gone.
    public var offered: URL?
    /// The one being offered and those after it, each with the address the page asked for.
    @ObservationIgnored private var line: [(address: URL?, file: URL)] = []
    /// Each on its way, with the address the page asked for and what stops it. `stop` also holds who answers for it, whose
    /// page may go for another in its place before it ends.
    @ObservationIgnored private var coming: [ObjectIdentifier: (address: URL?, stop: @MainActor () -> Void)] = [:]
    @ObservationIgnored private var closed = false

    public init() {}

    /// Whether `download` is to go on: another file, and not the one of a double tap, which the person isn't done with.
    public func asks(_ download: AnyObject, for address: URL?, stop: @escaping @MainActor () -> Void) -> Bool {
        guard !closed, address == nil || !(coming.values.map(\.address) + line.map(\.address)).contains(address) else { return false }
        coming[ObjectIdentifier(download)] = (address, stop)
        return true
    }

    /// What became of it. Nil: it was let go of, and there is nothing to tell.
    public func ends(_ end: Result<URL, NotSaved>?, of download: AnyObject, tell: (NotSaved) -> Void) {
        guard let asked = coming.removeValue(forKey: ObjectIdentifier(download)) else {
            if case .success(let file)? = end { ExportFile.erase(file.deletingLastPathComponent()) }
            return
        }
        switch end {
        case .success(let file)?: offer(file, from: asked.address)
        case .failure(let no)?: if !closed { tell(no) }
        case nil: break
        }
    }

    /// `address`: none when it wasn't the page that asked for it.
    public func offer(_ file: URL, from address: URL? = nil) {
        guard !closed else { return ExportFile.erase(file.deletingLastPathComponent()) }
        line.append((address, file))
        if line.count == 1 { offered = file }
    }

    /// The one offered was put away: the next takes its place. Returns the one that was.
    @discardableResult public func next() -> URL? {
        guard !line.isEmpty else { return nil }
        let file = line.removeFirst().file
        offered = line.first?.file
        return file
    }

    /// The page is there for the person, maybe again. One offered as it closed isn't waited for: its sheet may never have come up.
    public func open() { if closed { (closed, line) = (false, []) } }

    /// The person closed it all, or is signed out: what was on its way stops, and what waited for its turn doesn't stay.
    /// The one offered is for `next` to give back: the app that took it may still be reading.
    public func close() {
        closed = true
        let stopped = coming.values
        coming = [:]
        for one in stopped { one.stop() }
        for waiting in line.dropFirst() { ExportFile.erase(waiting.file.deletingLastPathComponent()) }
        line = Array(line.prefix(1))
        offered = nil
    }
}

/// Only of a file at the server's own address is there more to say than that it didn't come.
extension NotSaved {
    /// What a page's download was answered with: nil when that is the file. One the page made by itself (blob:, data:) has
    /// no status.
    public init?(download answer: URLResponse, server: URL) {
        guard let status = (answer as? HTTPURLResponse)?.statusCode, !(200 ..< 300).contains(status) else { return nil }
        self = Self.own(answer.url, server) ? NotSaved(status: status) ?? .failed : .failed
    }

    /// Why a page's download stopped on its way: nil when it was let go of.
    public init?(download error: any Error, at address: URL?, server: URL) {
        let error = error as? URLError
        if error?.code == .cancelled { return nil }
        // From `cannotCreateFile` to `downloadDecodingFailedToComplete`: this phone's doing, not the network's.
        let here = error.map { (-3007 ... -3000).contains($0.errorCode) } ?? true
        self = !here && Self.own(address, server) ? .offline : .failed
    }

    private static func own(_ address: URL?, _ server: URL) -> Bool { address.map { Navigation.sameOrigin($0, server) } ?? false }
}
