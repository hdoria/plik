/// What this person may do with agents, as the server says it (`postgres.agents`, and the
/// `agent_access` event when it changes). It isn't their role: a member may be let manage agents,
/// and the server is who decides. Unsaid, nothing is offered.
public struct AgentAccess: Equatable, Sendable {
    public let manage: Bool // may create agents and change them
    public let answers: Bool? // an AI service answers here: a draft can be asked for. Nil: the server didn't say

    public init(manage: Bool = false, answers: Bool? = nil) { self.manage = manage; self.answers = answers }

    public enum Change: Equatable, Sendable { case edit, restore }

    /// What this person may do to an agent from its page. The server doesn't edit an archived one: it
    /// only comes back, and one deleted for good doesn't even that.
    public func offers(_ a: Agent) -> Change? {
        guard manage, !a.deleted, a.kind != "tuca" else { return nil }
        return a.archived ? .restore : .edit
    }

    /// Whether a new agent may start in test: with someone here to keep it from, and for whoever sees every agent (no one
    /// could show the others this one before its release). Not before the app knows who this person is, and never
    /// the `first` agent of all: whoever is here already would find a team without one.
    public func testsFirst(_ me: Person?, among people: [Person], first: Bool = false) -> Bool {
        guard manage, !first, let me else { return false }
        return !me.limited && people.count > 1
    }

    /// May give this agent in test to the team.
    public func releases(_ a: Agent) -> Bool { manage && a.inTest && !a.archived && !a.deleted }

    /// Why no agent answers now: there is no AI service, or someone paused them all.
    public enum Off: Equatable, Sendable { case service, paused }

    /// The same rule as the page's (agents-off.ts). Without an AI service none would answer after the pause either. Nil
    /// while they answer, and where the server doesn't say: not knowing isn't that there is none.
    public func off(paused: Bool) -> Off? {
        switch answers {
        case true?: paused ? .paused : nil
        case false?: .service
        case nil: nil
        }
    }

    /// The one to say over the field (PostgresAgents.tsx ReplyLines). `alone`: with an agent, which is where the missing
    /// service is said. `paused`: the pause is said there (`ReplyBook.pausedOver`).
    public func offOver(alone: Bool, paused: Bool) -> Off? {
        if answers == false { return alone ? .service : nil }
        return paused ? .paused : nil
    }

    init(_ json: JSON?) {
        let answers: Bool? = switch json?["service"] {
        case .string("available")?: true
        case .string("unavailable")?: false
        default: nil
        }
        self.init(manage: json?["manage"] == .bool(true), answers: answers)
    }
}
