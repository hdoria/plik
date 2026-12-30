/// What a person turned on (`add`) and off (`remove`) in a list others change too: the agents of a channel, or the
/// channels of an agent. Kept over the list as it is now, so what someone else changes meanwhile shows, and stays.
public struct Choice: Equatable, Sendable {
    public private(set) var add: [String]
    public private(set) var remove: [String]

    public init(add: [String] = [], remove: [String] = []) { self.add = add; self.remove = remove }

    /// Whether that one is on: as the person left it, or else as it is now.
    public func isOn(_ id: String, now: Bool) -> Bool { add.contains(id) || (now && !remove.contains(id)) }

    /// Turns that one on or off. Back to what it is now, there is nothing to save of it.
    public mutating func turn(_ id: String, _ on: Bool, now: Bool) {
        add.removeAll { $0 == id }
        remove.removeAll { $0 == id }
        guard on != now else { return }
        if on { add.append(id) } else { remove.append(id) }
    }

    /// Everyone who is in the channel once the choice is applied to who is there.
    func whole(over members: [String]) -> [String] {
        members.filter { !remove.contains($0) } + add.filter { !members.contains($0) }
    }
}

extension Conversation {
    public func nameAfterSaving(_ edit: TextEdit) -> String {
        guard let next = edit.toSave(now: name), !next.isEmpty else { return name }
        return next
    }

    /// The web page's answersAlone, over all pending changes. An explicit lead has no substitute.
    public func losesAnswer(after change: Choice, agents: [Agent], people: [Person], you: String?) -> Bool {
        guard !change.remove.isEmpty else { return false }
        let eligible = agents.filter(\.isReleased).map(\.id)
        let now = eligible.filter(members.contains)
        if answers == "lead" {
            guard let lead else { return false }
            return now.contains(lead) && change.remove.contains(lead)
        }
        let next = eligible.filter { change.isOn($0, now: members.contains($0)) }
        if answers == "auto" {
            // Only the owner and admins know that no other agent is there.
            return people.first { $0.id == you }?.isAdmin == true && !now.isEmpty && next.isEmpty
        }
        // With no choice yet, someone alone hears from a sole agent, including a replacement.
        guard answers == nil, people.count <= 1, now.count == 1, let only = now.first else { return false }
        return !next.contains(only) && next.count != 1
    }
}

/// A refusal with the server's own words.
public protocol WordedFailure: InviteFailure { var why: String { get } }

/// The no of a server from before it took who comes in and who goes out: it misses the whole list, and names its field
/// before looking at anything else. That is the only sign: such a server sends no version, and the method is in its
/// list all the same. A newer one never answers a choice so, and no other no names the field.
private func takesOnlyTheList(_ e: any Error) -> Bool { refused(e) && (e as? any WordedFailure)?.why.contains("(agentIds)") == true }

extension AgentServer {
    /// Puts agents in a channel and takes others out of it, and says of no one else. `members`: who is in it as this phone
    /// has it now, for a server that takes only the whole list, or nil when it is no longer here to say.
    public func changeAgents(of id: String, _ choice: Choice, members: () -> [String]?) async throws {
        guard choice != Choice() else { return }
        func send(_ call: ServerCall) async throws { try await request("setChannelMembers", call.params) }
        do { try await send(.changeChannelMembers(id, choice)) } catch where takesOnlyTheList(error) {
            guard let now = members() else { throw error }
            try await send(.setChannelMembers(id, choice.whole(over: now)))
        }
    }
}
