/// The lines over the field that this person put away for now. Whether a tap was meant for one is `Standing`'s to say.
public struct PutAway: Sendable {
    private var ids: Set<String> = []
    public init() {}

    public func left(of replies: [AgentReply]) -> [AgentReply] { replies.filter { !ids.contains($0.id) } }

    public mutating func put(_ id: String) { ids.insert(id) }
}
