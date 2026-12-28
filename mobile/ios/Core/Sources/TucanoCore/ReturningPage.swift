import Foundation

/// The server's own page in the app (WebView.tsx). The system ends it to free memory, and it comes back by itself, where
/// it was. One that ends each time it comes stops after a few, and waits for the person to ask.
public struct ReturningPage: Sendable {
    /// How many can end one right after the other.
    static let most = 3
    /// A screen can stay open for days and lose its page many times: only one that ends this soon counts as its own doing.
    static let soon: Duration = .seconds(30)

    /// The app is in the background, where the system would end each page.
    public var away: Bool
    /// Where another opens: where the last one was when it ended, or where the first was going. Nil: a download took its
    /// place, and isn't asked for again by itself.
    public private(set) var address: URL?
    private let server: URL
    /// When it first showed something. Nil: it hasn't yet.
    private var since: ContinuousClock.Instant?
    /// How many in a row ended soon after they showed.
    private var early = 0
    /// The system ended it, and none has taken its place.
    private var gone = false

    public init(address: URL, server: URL, away: Bool) {
        (self.address, self.server, self.away) = (address, server, away)
    }

    /// It went to a page.
    public mutating func shows(at now: ContinuousClock.Instant) {
        since = since ?? now
    }

    /// What it was going to show first came as a file.
    public mutating func downloads() { address = nil }

    /// The system ended it. `last`: the address it had, which a page changes without loading another. Nil: it had none yet.
    /// False: there was no page to lose.
    public mutating func ended(on last: URL?, at now: ContinuousClock.Instant) -> Bool {
        guard address != nil, !gone else { return false }
        if let last, Navigation.decide(last, server: server) == .stay { address = last }
        gone = true
        // One that never showed anything ended soon, however long that took. In the background it isn't the page's doing.
        if !away { early = (since.map { now - $0 < Self.soon } ?? true) ? early + 1 : 0 }
        since = nil
        return true
    }

    /// As many as can ended one right after the other: none comes by itself.
    public var stopped: Bool { gone && early >= Self.most }

    /// Whether to open it again now. False: it's there, it `stopped`, or the app is in the background.
    public mutating func returns() -> Bool {
        guard gone, !away, !stopped else { return false }
        gone = false
        return true
    }
}
