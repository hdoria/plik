import Foundation
import Observation

/// A file of a conversation that is open on a page of its own (ServerPage), to be saved or sent on: only at the server's
/// own /artifact/<id>/<name>. A preview, a document, the server's other pages and any other site are none, and get no button.
public struct OpenFile: Equatable, Sendable {
    /// As it was sent: what the app that takes it shows.
    public let name: String
    /// On its server, with what has it answered as it was sent (src/server/postgres-attachments.ts).
    let path: String

    /// The most a phone's folder takes in a name, in bytes.
    private static let longest = 255

    public init?(_ page: URL, server: URL) {
        guard Navigation.sameOrigin(page, server),
              let at = URLComponents(url: page, resolvingAgainstBaseURL: true)?.percentEncodedPath.wholeMatch(of: /\/(artifact\/[A-Za-z0-9_-]+\/([^\/]+))/),
              var name = String(at.2).removingPercentEncoding?.replacing("/", with: "_"), name != ".", name != ".."
        else { return nil }
        // One too long for a folder keeps its end, with the extension.
        while name.utf8.count > Self.longest { name.removeFirst() }
        self.name = name
        path = "\(at.1)?download=1"
    }
}

/// Why an open file didn't come.
public enum NotSaved: Error, Equatable, Sendable {
    case offline, signedOut, unavailable, failed

    /// The server's answer to who asked for the file: nil when it is the file.
    init?(status: Int) {
        switch status {
        case 200: return nil
        case 401: self = .signedOut
        // The same for one that is gone and one this person may no longer read: the server doesn't tell them apart.
        case 403, 404, 410: self = .unavailable
        default: self = .failed
        }
    }

    public var why: String {
        switch self {
        case .offline: String(localized: "Sem conexão com o seu servidor.", bundle: Words.bundle)
        case .signedOut: String(localized: "Entre de novo para baixar este arquivo.", bundle: Words.bundle)
        case .unavailable: String(localized: "Este arquivo não está mais disponível para você.", bundle: Words.bundle)
        case .failed: String(localized: "Não consegui baixar o arquivo. Tente de novo.", bundle: Words.bundle)
        }
    }
}

/// The button of an open file: one at a time, and once the page is closed nothing opens after.
@MainActor @Observable public final class FileSaver {
    private var work: Task<Void, Never>?
    public var saving: Bool { work != nil }

    public init() {}

    public func save(_ bring: @escaping @MainActor () async throws -> URL, then: @escaping @MainActor (Result<URL, NotSaved>) -> Void) {
        guard work == nil else { return }
        work = Task {
            let end: Result<URL, NotSaved>
            do { end = .success(try await bring()) } catch { end = .failure(error as? NotSaved ?? .failed) }
            guard !Task.isCancelled else {
                if case .success(let file) = end { ExportFile.erase(file.deletingLastPathComponent()) }
                return
            }
            work = nil
            then(end)
        }
    }

    public func close() {
        work?.cancel()
        work = nil
    }
}
