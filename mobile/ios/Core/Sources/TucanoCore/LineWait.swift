import Foundation

/// How long to wait before the next try, once a line ended (LineWait.ts). Each wait is twice the last one, up to the
/// longest, until a line lasts at least as long as that last wait: a server that takes the line only to end it again is
/// left alone, and one that fell once is not waited for because of what happened before.
public struct LineWait: Sendable {
    private let shortest: TimeInterval
    private let longest: TimeInterval
    private var last: TimeInterval = 0 // the last wait; none once a line lasted

    public init(shortest: TimeInterval = 1, longest: TimeInterval = 15) {
        self.shortest = shortest
        self.longest = longest
    }

    /// In seconds; 0: at once. `lasted`: how long the line was good for, since its hello, and nil when it never said one.
    /// `closed`: the server ended it, with no error.
    public mutating func after(lasted: TimeInterval?, closed: Bool) -> TimeInterval {
        if let lasted, lasted >= max(last, shortest) {
            last = 0
            if closed { return 0 }
        }
        last = min(max(last * 2, shortest), longest)
        return last
    }

    /// What is left of the wait, in seconds, once the person comes back to the app, or the network does. `tried`: how long
    /// ago the last try began. Only this wait is cut short: the ones after it go on growing, so a server that is not there
    /// is not tried from the start each time.
    public func cutShort(tried: TimeInterval) -> TimeInterval { min(max(shortest - tried, 0), shortest) }

    /// For a line opened for another reason than the end of the last one.
    public mutating func startOver() { last = 0 }
}
