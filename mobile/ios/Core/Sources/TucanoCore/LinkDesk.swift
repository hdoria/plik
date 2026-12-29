import Foundation
import Observation

/// A connection link from outside, from the yes to its address on. Any page can have the phone open one, so nothing goes to
/// the address before that yes. After it, a server with a name of its own is asked about once more, with the name, and only
/// then is anything of the link used. (Android's LinkDesk.ts)
@MainActor @Observable
public final class LinkDesk {
    /// A link, and the name that its server gives itself.
    public struct Named: Identifiable, Sendable {
        public let id = UUID()
        public let link: Pairing
        public let name: String
    }

    /// No question with the name comes sooner than this after the yes. It has the same buttons in the same place as the one
    /// before, and the second tap of a double tap would answer it unread (as in Standing). That one is off the screen by
    /// then too: the iPhone may show nothing for one that comes while another goes.
    private static let settling: TimeInterval = 0.6

    /// The name is on its way.
    public private(set) var reading = false
    /// The question with the name, waiting for its answer. The screen takes it out when it closes, by either one.
    public var asking: Named?

    @ObservationIgnored private let says: @Sendable (URL) async -> String?

    public convenience init() { self.init { await SaidName.read(origin: $0) } }
    init(says: @escaping @Sendable (URL) async -> String?) { self.says = says }

    /// It has a link that is neither used nor let go yet: no other one from outside takes its place.
    public var busy: Bool { reading || asking != nil }

    /// The person's yes to the address of this link. `use` gets it when there is no name to ask about, as before there was
    /// this question.
    @discardableResult
    public func agreed(to link: Pairing, use: @escaping @MainActor (Pairing) -> Void) -> Task<Void, Never>? {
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
