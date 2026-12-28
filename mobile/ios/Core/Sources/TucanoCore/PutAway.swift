import Foundation

/// The lines over the field that this person put away for now. With one gone another takes its place at once, and a
/// second quick tap would put it away unread: only a tap that was meant for a line does.
public struct PutAway: Sendable {
    private var ids: Set<String> = []
    private var standing = Standing()
    public init() {}

    public func left(of replies: [AgentReply]) -> [AgentReply] { replies.filter { !ids.contains($0.id) } }

    /// These are the lines on screen now.
    public mutating func seen(_ lines: [String], at now: TimeInterval) {
        standing.seen(lines.joined(separator: ","), at: now)
    }

    /// False when the tap was not meant for this line, which stays.
    public mutating func put(_ id: String, at now: TimeInterval) -> Bool {
        guard standing.takes(at: now) else { return false }
        ids.insert(id)
        return true
    }
}
