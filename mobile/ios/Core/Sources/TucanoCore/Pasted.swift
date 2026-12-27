/// What was copied, when the person asks to paste it. The system tells that there is something without asking the
/// person; what it is, only if they allow it.
public enum Pasted: Equatable, Sendable {
    case nothing
    /// There is something, and the app may not read it.
    case unread
    case text(String)

    public init(holds: Bool, read: () -> String?) {
        self = holds ? read().map(Pasted.text) ?? .unread : .nothing
    }
}
