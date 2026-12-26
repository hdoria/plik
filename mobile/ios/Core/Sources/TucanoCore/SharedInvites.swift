import Foundation

// The link that lets several people in (docs/adr/0020-link-de-convite-geral.md), as Pessoas shows it to the owner and
// administrators. Never its code: that is only in the answer that made it.

public struct SharedInvite: Decodable, Identifiable, Equatable, Sendable {
    /// The most people one link lets in (src/shared/shared-invite.ts).
    public static let most = 100

    /// `stale`: something it gives is no longer here. One this app doesn't know lets nobody in, as far as it can tell.
    public enum Status: String, Sendable { case expired, full, open, stale }

    public let id: String
    public let createdBy: String
    public let expiresAt: Double
    public let joined: Int // how many people came in by it
    public let picked: Bool // whoever joins sees only what was picked
    public let status: Status
    public let teams: [String] // the names of the teams it puts whoever joins in

    enum K: String, CodingKey { case id, createdBy, expiresAt, joined, picked, status, teams }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        id = try c.decode(String.self, forKey: .id)
        createdBy = c.value(.createdBy, "")
        expiresAt = c.value(.expiresAt, 0)
        joined = c.value(.joined, 0)
        picked = c.value(.picked, false)
        status = Status(rawValue: c.value(.status, "")) ?? .stale
        teams = c.value(.teams, [])
    }
}

public struct SharedInviteState: Decodable, Equatable, Sendable {
    /// Why a link stopped by itself: the other ends are something someone asked for.
    public enum Stop: String, Sendable { case maker, personGone = "person-gone", restored }

    /// This server can let someone in by a link: it sends email.
    public let available: Bool
    /// Why the last one stopped by itself, while no other was made since.
    public private(set) var ended: Stop?
    public private(set) var link: SharedInvite?

    enum K: String, CodingKey { case available, ended, link }
    private struct End: Decodable { let why: String }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        available = try c.decode(Bool.self, forKey: .available)
        let end: End? = c.maybe(.ended)
        ended = end.flatMap { Stop(rawValue: $0.why) }
        link = try c.decodeIfPresent(SharedInvite.self, forKey: .link)
    }

    /// The same with its link turned off.
    var off: SharedInviteState {
        var s = self
        (s.ended, s.link) = (nil, nil)
        return s
    }
}
