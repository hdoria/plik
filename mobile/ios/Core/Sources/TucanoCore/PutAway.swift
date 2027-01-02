/// The lines over the field that this person put away for now. Whether a tap was meant for one is `Standing`'s to say.
public struct PutAway: Sendable {
    private var ids: Set<String> = []
    private var about: String?
    public init() {}

    public func left(of replies: [AgentReply]) -> [AgentReply] { replies.filter { !ids.contains($0.id) } }

    public mutating func put(_ id: String) { ids.insert(id) }

    /// Why messages go unanswered in a channel comes back only for another reason or another agent, by the page's rule
    /// (LeadOut.tsx): each message left out for the same one is another reply.
    public func left(out: AgentReply?) -> AgentReply? { out?.outAbout == about ? nil : out }

    public mutating func put(out: AgentReply) { about = out.outAbout }
}
