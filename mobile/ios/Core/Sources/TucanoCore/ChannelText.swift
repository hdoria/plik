/// What a person typed in a field others change too, a channel's name or its topic, and what the field said before.
/// Nothing typed: the field shows the channel as it is now.
public struct TextEdit: Equatable, Sendable {
    private var text: String?
    private var from = ""

    public init() {}

    /// What the field shows: what the person typed, whatever someone else writes meanwhile, or else how it is now.
    public func shown(now: String) -> String { text ?? now }

    /// That text typed in the field. The same as it is now, nothing in it is the person's, and it follows the channel again.
    public mutating func type(_ new: String, now: String) {
        guard new != now else { return self = TextEdit() }
        if text == nil { from = now }
        text = new
    }

    /// What the server is told, or nil when the person changed nothing. Back to what the field said before they typed is no
    /// change either: what someone else wrote meanwhile stays. When both changed it, the last one to save stands.
    public func toSave(now: String) -> String? {
        guard let text = text?.trimmed, text != from.trimmed, text != now else { return nil }
        return text
    }

    /// The server took `sent`: saving again after a no to the rest doesn't send it over what someone else wrote since.
    public mutating func saved(_ sent: String) { if text != nil { from = sent } }
}
