import Foundation
import Observation

/// What a page of the server's downloads, for the system to share: one at a time, each once the one before was put away.
/// Once the page is closed nothing opens and nothing is said after.
@MainActor @Observable public final class PageFiles {
    /// The one being offered. The system's sheet lets go of it, and `next` comes once that sheet is gone.
    public var offered: URL?
    /// The one being offered and those after it, each with the address the page asked for.
    @ObservationIgnored private var line: [(address: URL?, file: URL)] = []
    /// Each address the page asked for and the person isn't done with.
    @ObservationIgnored private var asked: Set<URL> = []
    @ObservationIgnored private var closed = false

    public init() {}

    /// Whether what the page asks for is another file, and not the one of a double tap.
    public func asks(for address: URL?) -> Bool {
        guard let address else { return true }
        return asked.insert(address).inserted
    }

    /// What became of one it asked for. Nil: it was let go of, and there is nothing to tell.
    public func ends(_ end: Result<URL, NotSaved>?, at address: URL?, tell: (NotSaved) -> Void) {
        if case .success(let file)? = end { return offer(file, from: address) }
        if let address { asked.remove(address) }
        if case .failure(let no)? = end, !closed { tell(no) }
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
        let (address, file) = line.removeFirst()
        if let address { asked.remove(address) }
        offered = line.first?.file
        return file
    }

    /// The page that asked went, for another in its place, and what it had on its way with it: that can be asked for again.
    public func leaves() { asked = Set(line.compactMap(\.address)) }

    /// The person closed it all.
    public func close() {
        closed = true
        line = []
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
