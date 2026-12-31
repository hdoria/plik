public protocol WikiServer: AnyObject {
    @MainActor func request(_ call: ServerCall) async throws -> JSON?
}

/// How deleting a page, going back to one of its versions or writing the model ended.
public enum WikiEnd: Hashable, Sendable {
    case done
    /// The page changed after this person saw it, and nothing was done: how it is now, or nil when it is gone.
    case changed(WikiPage?)
    /// A change of this page is on its way already.
    case busy
    /// No answer came, and the page, or the model, doesn't tell: the server may still be at it.
    case unsure
}

/// A page and what happened to it, read together: nil when no page has that title any more.
public struct WikiHistory: Sendable {
    public let page: WikiPage?
    public let versions: [WikiVersion]
}

extension WikiDecision {
    /// The states a change is decided from: while it is in one of them, what was asked of it hasn't happened.
    fileprivate var before: [String] {
        switch self {
        case .apply: ["pending"]
        case .refuse: ["pending", "conflict"]
        case .undo: ["applied"]
        case .redo: ["conflict"]
        }
    }
}

/// Deleting a page and going back to one of its versions, over the copy this person saw: the server refuses either on a
/// page that moved on since. It says so in a sentence, and an answer that was lost says nothing, so after any failure the
/// page itself tells what became of it. (WikiDesk.ts)
@MainActor
public final class WikiDesk {
    private unowned let server: any WikiServer
    private let turns = Turns()

    public init(_ server: any WikiServer) { self.server = server }

    /// The page first: a change that lands between the two is in the history, and is asked about.
    public func history(_ title: String) async throws -> WikiHistory {
        let page = try await page(title)
        let answer = try await server.request(.wikiHistory(title)) ?? .null
        let versions = try answer.decode([WikiVersion].self)
        return WikiHistory(page: page, versions: versions.sorted { $0.at > $1.at })
    }

    /// Throws what the server refused.
    public func remove(_ seen: WikiPage) async throws -> WikiEnd {
        try await change(seen.title, seen, .wikiRemove(seen)) { $0 == nil }
    }

    /// The same for putting a version's text back. `seen`: nil when the page was gone, and it is made again.
    public func restore(_ title: String, _ version: WikiVersion, over seen: WikiPage?) async throws -> WikiEnd {
        try await change(title, seen, .wikiRestore(version, over: seen)) { $0 != nil && $0?.body == version.after }
    }

    /// Writes the wiki's model: `.done` once the server has `text`. A lost answer doesn't say, so the model is read again,
    /// and `.unsure` is when that doesn't tell either. Throws what the server refused.
    public func saveModel(_ text: String) async throws -> WikiEnd {
        do {
            _ = try await server.request(.wikiSaveSchema(text))
            return .done
        } catch let failed {
            if refused(failed) { throw failed }
            let now = try? await server.request(.wikiSchema)
            return now?.text == text ? .done : .unsure
        }
    }

    /// What a change is once `what` was asked of it: nil when it is gone. A lost answer doesn't say whether it was decided,
    /// and a refusal may be because somebody decided it first, so after any failure it is read before anything is said.
    /// Throws that failure while the change still waits for the decision, or when it can't be read either.
    public static func decided(
        _ what: WikiDecision,
        ask: @MainActor () async throws -> WikiChange?,
        read: @MainActor () async throws -> WikiChange?
    ) async throws -> WikiChange? {
        do { return try await ask() } catch let failed {
            // Redo creates a replacement. The old change alone cannot confirm that it did.
            if what == .redo { throw failed }
            let now: WikiChange?
            do { now = try await read() } catch { throw failed }
            if let now, what.before.contains(now.state) { throw failed }
            return now
        }
    }

    private func change(_ title: String, _ seen: WikiPage?, _ call: ServerCall, isDone: (WikiPage?) -> Bool) async throws -> WikiEnd {
        try await turns.run(title) {
            do {
                _ = try await server.request(call)
                return .done
            } catch let failed {
                let now: WikiPage?
                do { now = try await page(title) } catch {
                    if refused(failed) { throw failed }
                    return .unsure
                }
                // It may be this very change, whose answer was lost: what was asked for is so.
                if isDone(now) { return .done }
                if now?.hash == seen?.hash {
                    if refused(failed) { throw failed }
                    return .unsure
                }
                return .changed(now)
            }
        } ?? .busy
    }

    private func page(_ title: String) async throws -> WikiPage? {
        guard let page = try await server.request(.wikiPage(title)), page != .null else { return nil }
        return try page.decode(WikiPage.self)
    }
}
