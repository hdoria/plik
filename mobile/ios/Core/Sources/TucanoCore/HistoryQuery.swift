/// One read for the phone. The server may divide it among several responses.
public enum HistoryQuery {
    case older(before: Double, through: String?)
    case thread(String)

    /// Only a complete read can move the boundary of a conversation or replace a thread.
    /// The limit allows a root and 100,000 replies, even when only one message fits per response.
    @MainActor
    public func read(in id: String, served: Served, current: () -> Bool, send: (ServerCall) async throws -> JSON?) async throws -> (messages: [Message], since: Double?) {
        let request: ServerCall = switch self {
        case .older(let before, let through): .olderMessages(id, before: before, through: through)
        case .thread(let root): .threadMessages(root)
        }
        var messages: [Message] = [], seen: Set<String> = []
        var params = request.params
        if served.historyPages { params["cursor"] = .string("") }
        for _ in 0..<100_001 {
            guard current(), !Task.isCancelled else { throw History.WrongPage() }
            let raw = try await send(ServerCall(request.method, params))
            guard current(), !Task.isCancelled, let raw else { throw History.WrongPage() }
            let page = try part(raw, in: id, paged: served.historyPages, first: seen.isEmpty)
            messages.append(contentsOf: page.messages)
            guard let next = page.next else { return (messages, page.since) }
            guard seen.insert(next).inserted else { throw History.WrongPage() }
            params["cursor"] = .string(next)
        }
        throw History.WrongPage()
    }

    private func part(_ raw: JSON, in id: String, paged: Bool, first: Bool) throws -> (messages: [Message], since: Double?, next: String?) {
        let rows: JSON
        var since: Double?
        if case .thread = self, first, case .array = raw {
            // An older server returns the entire thread as an array.
            rows = raw
        } else {
            guard let list = raw["messages"] else { throw History.WrongPage() }
            rows = list
            if case .older = self, paged || raw["since"] != nil {
                guard let at = Self.timestamp(raw["since"]) else { throw History.WrongPage() }
                since = at
            }
            if let far = raw["far"] {
                guard case .older(let before, _) = self, first, far == .bool(true), rows == .array([]), since == before else { throw History.WrongPage() }
            }
        }
        guard let items = rows.list, first || !items.isEmpty, !paged || items.allSatisfy(Self.validMessage) else { throw History.WrongPage() }
        let messages = try rows.decode([Message].self)
        guard messages.allSatisfy({ !$0.id.isEmpty && $0.conversationId == id }) else { throw History.WrongPage() }
        guard let cursor = raw["next"] else { return (messages, since, nil) }
        guard paged, !messages.isEmpty, let next = cursor.text, !next.isEmpty, next.utf16.count <= 1000 else { throw History.WrongPage() }
        return (messages, since, next)
    }

    private static func timestamp(_ raw: JSON?) -> Double? {
        guard case .number(let at) = raw, at.rounded() == at, abs(at) <= 9_007_199_254_740_991 else { return nil }
        return at
    }

    /// Message's legacy decoder supplies defaults for old servers. New pages need the fields the web page requires.
    private static func validMessage(_ row: JSON) -> Bool {
        guard let author = row["author"], row["text"]?.text != nil, timestamp(row["at"]) != nil else { return false }
        switch author["kind"]?.text {
        case "system": return true
        case "person", "agent", "routine": return author["id"]?.text != nil
        default: return false
        }
    }
}
