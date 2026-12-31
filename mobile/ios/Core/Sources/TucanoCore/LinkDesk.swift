import Foundation
import Observation

/// A connection link from outside. Any page can have the phone open one, so it is asked about first, by its address, and
/// nothing goes there before the yes. After it, a server with a name of its own is asked about once more, with the name, and
/// only then is anything of the link used. (Android's LinkDesk.ts)
///
/// The questions are the system's here. A tap on one can't be refused, only what comes of it, and one that comes while
/// something else goes may not show: that is what is timed below, and Android has none of it.
@MainActor @Observable
public final class LinkDesk {
    /// The question about a link by its address. Each one is another, also about the same address.
    public struct Asked: Identifiable, Sendable {
        public let id = UUID()
        public let link: Pairing
        fileprivate var returns = 0 // the times it came back, after a yes too soon
    }

    /// A link, and the name that its server gives itself.
    public struct Named: Identifiable, Sendable {
        public let id = UUID()
        public let link: Pairing
        public let name: String
    }

    /// The clock, and waiting by it. The tests have their own.
    struct Time {
        var now: @MainActor () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
        var sleep: @MainActor (TimeInterval) async -> Void = { try? await Task.sleep(for: .seconds($0)) }
    }

    /// No question with the name comes sooner than this after the yes. It has the same buttons in the same place as the one
    /// before, and the second tap of a double tap would answer it unread (as in Standing). That one is off the screen by
    /// then too: the iPhone may show nothing for one that comes while another goes.
    private static let settling: TimeInterval = 0.6
    /// A yes sooner than this after the question about the address was asked for doesn't count. The app is told neither when
    /// the system has brought it up nor when it was tapped, only what was: so there is more than `settling` here.
    private static let unread: TimeInterval = settling + 0.4

    /// The question on the screen. It never comes to be about another link: the one that comes meanwhile waits.
    public private(set) var question: Asked?
    /// The name is on its way.
    public private(set) var reading = false
    /// The question with the name, waiting for its answer. The screen takes it out when it closes, by either one.
    public var asking: Named?

    @ObservationIgnored private let says: @Sendable (URL) async -> String?
    @ObservationIgnored private let time: Time
    @ObservationIgnored private var asked: TimeInterval = 0 // when the question was asked for
    @ObservationIgnored private var since: TimeInterval = 0 // from when a yes to it is timed
    @ObservationIgnored private var again: Asked? // answered too soon: it comes back
    @ObservationIgnored private var next: URL? // the link that came with a question open: only the last
    @ObservationIgnored private var clearSince: TimeInterval? = -.infinity // nil: something is over the screen
    @ObservationIgnored private var read: @MainActor (URL) -> Void = { _ in }
    @ObservationIgnored private var turning: Task<Void, Never>?

    public convenience init() { self.init { await SaidName.read(origin: $0) } }
    init(time: Time = Time(), says: @escaping @Sendable (URL) async -> String?) {
        self.time = time
        self.says = says
    }

    /// The person agreed to its address, and it is neither used nor let go yet: no other one from outside takes its place.
    public var busy: Bool { reading || asking != nil }

    /// Asks about this link, by its address.
    public func asks(about link: Pairing) { ask(Asked(link: link)) }

    private func ask(_ it: Asked) {
        question = it
        asked = time.now()
        since = asked
    }

    /// The app is at the front now. A question asked for on the way there was not seen before.
    public func seen() { since = time.now() }

    /// The question is off the screen, by either answer.
    public func closed() { question = nil }

    /// The person's yes to this question, and to no other. One that comes just as it opens was on its way to something else:
    /// nothing of the link is used, and the question comes back. The third time any yes counts, for whoever is that quick.
    @discardableResult
    public func yes(to it: Asked, use: @escaping @MainActor (Pairing) -> Void) -> Task<Void, Never>? {
        guard question == nil || question?.id == it.id else { return nil }
        question = nil
        guard time.now() - since < Self.unread, it.returns < 2 else { return agreed(to: it.link, use: use) }
        again = Asked(link: it.link, returns: it.returns + 1)
        return turn()
    }

    /// Whether one more link has to wait: for the answer to the question, or for the system to put away what just closed.
    /// `shown`: it has a question up. One that it never brought up, as over a sheet, holds back nothing, or no link would
    /// ever be asked about again.
    public func holds(shown: Bool) -> Bool {
        if question != nil { return shown || time.now() - asked < Self.unread }
        return clearSince.map { time.now() - $0 < Self.settling } ?? false
    }

    /// It is read once nothing is over the screen. The same link once more is no news: its question is there, or comes back.
    public func waits(_ link: URL) {
        if let it = question ?? again, Pairing.parse(link.absoluteString) == it.link { return }
        next = link
        turn()
    }

    /// This phone is in the server at that address now: the link that waits has nothing to add if it goes there too.
    public func connected(to origin: URL) {
        if let next, Pairing.parse(next.absoluteString)?.origin == origin { self.next = nil }
    }

    /// Whether nothing is over the screen, of this or of anything else, each time that changes. Once it has been so for
    /// `settling`, the question that a yes too soon closed comes back, or else `read` gets the link that waits.
    @discardableResult
    public func screen(clear: Bool, read: @escaping @MainActor (URL) -> Void) -> Task<Void, Never>? {
        clearSince = clear ? time.now() : nil
        self.read = read
        return turn()
    }

    @discardableResult
    private func turn() -> Task<Void, Never>? {
        turning?.cancel()
        turning = nil
        guard let clearSince, again != nil || next != nil else { return nil }
        let left = clearSince + Self.settling - time.now()
        turning = Task {
            if left > 0 { await time.sleep(left) }
            guard !Task.isCancelled, question == nil, !busy else { return }
            if let again {
                self.again = nil
                ask(again)
            } else if let next {
                self.next = nil
                read(next)
            }
        }
        return turning
    }

    /// The person's yes to the address of this link. `use` gets it when there is no name to ask about, as before there was
    /// this question.
    @discardableResult
    func agreed(to link: Pairing, use: @escaping @MainActor (Pairing) -> Void) -> Task<Void, Never>? {
        guard !busy else { return nil }
        let began = ContinuousClock.now
        reading = true
        return Task {
            // A computer at home (its link has a `pin`) has no brand, and takes a request with no key for a wrong one.
            let name = link.pin == nil ? await says(link.origin) : nil
            if name != nil { try? await Task.sleep(until: began + .seconds(Self.settling), clock: .continuous) }
            reading = false
            if let name { asking = Named(link: link, name: name) } else { use(link) }
        }
    }
}
