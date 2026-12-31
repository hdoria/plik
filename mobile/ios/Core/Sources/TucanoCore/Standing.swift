import Foundation

/// Whether a card has been where it is long enough to be the one a tap was meant for. When one is decided the next takes
/// its place at once, and a second quick tap would decide it unread.
public struct Standing: Sendable {
    /// How long a card stays as it is before it takes a decision.
    fileprivate static let settling: TimeInterval = 0.6
    private var among: String?
    private var since: TimeInterval = 0
    public init() {}

    /// It is on screen now, with these around it: any other than before may have moved it.
    public mutating func seen(_ among: String, at now: TimeInterval) {
        guard among != self.among else { return }
        self.among = among
        since = now
    }

    /// What was over it is gone, and it was there all along: whoever tapped may not have seen it.
    public mutating func uncovered(at now: TimeInterval) { since = now }

    public func takes(at now: TimeInterval) -> Bool { among != nil && now - since >= Self.settling }

    /// `place`: where it is on screen, when something else than the ones around it moves it. The tap is for both or for none.
    public func takes(at now: TimeInterval, place: Standing?) -> Bool { takes(at: now) && place?.takes(at: now) != false }
}

/// Whether a tap on Stop was meant for that reply. With one stopped another may come to its place at once, and the second
/// tap of a double one would stop that one too. Only a tap right after another Stop is held back: the list also changes by
/// itself, as when a reply begins, and whoever is in a hurry to stop it has to be heard.
public struct Stops: Sendable {
    private var last: (id: String, among: [String], at: TimeInterval)?
    public init() {}

    /// `among`: the ones on screen. With the same ones as at the last tap, each is where it was.
    public mutating func takes(_ id: String, among: [String], at now: TimeInterval) -> Bool {
        if let last, last.id != id, last.among != among, now - last.at < Standing.settling { return false }
        last = (id, among, now)
        return true
    }
}
