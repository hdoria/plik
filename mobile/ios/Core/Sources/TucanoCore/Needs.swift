/// Something that waits on this person, as a card on Hoje. (Needs.ts on Android)
public enum Need: Identifiable, Sendable {
    case ask(Question), proposal(AgentReply), document(WaitingDocument), wiki(WaitingWiki)

    /// All of it, in the order it is shown. Questions first: an agent is paused until someone answers. Documents and the wiki
    /// last: nothing waits on them to go on. The changes of the wiki are one card, however many they are.
    public static func all(asked: [Question], proposals: [AgentReply], documents: [WaitingDocument], wiki: WaitingWiki?) -> [Need] {
        asked.map(Need.ask) + proposals.map(Need.proposal) + documents.map(Need.document) + (wiki.map { [.wiki($0)] } ?? [])
    }

    /// The wiki's stays the same while its changes come and go, so the card on screen stays there.
    public var id: String {
        switch self {
        case .ask(let q): "k" + q.id
        case .proposal(let r): "m" + r.id
        case .document(let d): "d" + d.id
        case .wiki: "w"
        }
    }

    /// How many things wait, as the tab's number says: each change of the wiki's card is one.
    public static func count(_ needs: [Need]) -> Int {
        needs.reduce(0) { sum, need in if case .wiki(let w) = need { sum + w.total } else { sum + 1 } }
    }
}
