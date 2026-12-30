import Foundation

/// Why what waits can't be approved for now, only refused: something it depends on changed, or agents are paused. (Approvals.ts)
public enum Held: String, Sendable { case changed, paused }

extension Event {
    /// Whether something that approving a proposal may take changed, by the page's rule (store.ts mayMoveApprovals): what
    /// someone may do and who is here, an agent, a service, a computer or a folder, or who answers in a channel. The server
    /// says nothing of what waits then, so this phone asks. `agents` and `conversations`: as they were here.
    public func movesApprovals(_ agents: [Agent], _ conversations: [Conversation]) -> Bool {
        switch self {
        case .people, .connections, .agentComputers, .docs: return true
        // It comes with every message and every read.
        case .conversation(let c):
            guard let before = conversations.first(where: { $0.id == c.id }) else { return true }
            return !before.audienceLike(c) || !before.answersLike(c)
        // A role that changes brings every agent again. Of one, only what it may do with the wiki is in what it may propose.
        case .agent(let a):
            guard let before = agents.first(where: { $0.id == a.id }) else { return true }
            return before.raw["wiki"] != a.raw["wiki"]
        default: return false
        }
    }
}

/// The same words of many cards at once, as when a pause holds them all or one is in two places: only the first are said.
public struct Echo: Sendable {
    private var last: Held?
    private var at: TimeInterval = 0
    public init() {}

    /// Whether to say them.
    public mutating func first(_ held: Held, at now: TimeInterval) -> Bool {
        let echo = held == last && now - at < 1
        last = held
        at = now
        return !echo
    }
}
