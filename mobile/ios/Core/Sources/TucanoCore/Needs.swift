/// Something that waits on this person, as a card on Hoje. (Needs.ts on Android)
public enum Need: Identifiable, Sendable {
    case ask(Question), proposal(AgentReply), document(WaitingDocument), wiki(WaitingWiki), limits([NearLimit]), room(NearRoom)

    /// All of it, in the order it is shown. Questions first: an agent is paused until someone answers. Documents, the wiki,
    /// the limits on AI use and the room for files last: nothing waits on them to go on. The changes of the wiki are one card,
    /// however many they are, and so are the limits.
    public static func all(asked: [Question], proposals: [AgentReply], documents: [WaitingDocument], wiki: WaitingWiki?, limits: [NearLimit], room: NearRoom?) -> [Need] {
        var last: [Need] = []
        if let wiki { last.append(.wiki(wiki)) }
        if !limits.isEmpty { last.append(.limits(limits)) }
        if let room { last.append(.room(room)) }
        return asked.map(Need.ask) + proposals.map(Need.proposal) + documents.map(Need.document) + last
    }

    /// The wiki's stays the same while its changes come and go, and so do the limits', so the card on screen stays there.
    public var id: String {
        switch self {
        case .ask(let q): "k" + q.id
        case .proposal(let r): "m" + r.id
        case .document(let d): "d" + d.id
        case .wiki: "w"
        case .limits: "l"
        case .room: "r"
        }
    }

    /// How many things wait, as the tab's number says: each change of the wiki's card is one, and each limit of theirs.
    public static func count(_ needs: [Need]) -> Int {
        needs.reduce(0) { sum, need in
            switch need {
            case .wiki(let w): sum + w.total
            case .limits(let all): sum + all.count
            case .ask, .proposal, .document, .room: sum + 1
            }
        }
    }
}
