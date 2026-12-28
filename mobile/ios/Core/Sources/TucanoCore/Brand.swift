import Foundation
import Observation

/// The name of the product as the company of each server set it (GET /brand.json, docs/branding.md), for the app's words
/// to say. A name comes from outside: only what the page of the server takes is taken here (src/shared/product.ts), and it
/// is only ever drawn as text. Android's core does the same (Brand.ts).
public enum Brand {
    static let longest = 40
    /// The whole answer of a server is about 1 KB. More than this isn't one.
    static let most = 64 * 1024
    /// Letters, digits, spaces and plain punctuation: nothing that turns a line around or hides itself. Unicode counts some
    /// of what is drawn as nothing as a letter or an accent (U+3164, U+034F), and an older server still takes it.
    private static let readable = #"\A(?!.*[\u2D7F\x{1107F}\x{16FE4}\p{Default_Ignorable_Code_Point}\x{13441}\x{13442}])[\p{L}\p{N}][\p{L}\p{M}\p{N} .,&'’()+!·_-]*\z"#

    /// This value as a name, or nil when the page wouldn't take it either.
    public static func name(_ value: Any?) -> String? {
        guard let text = value as? String, text.last != " ", text.unicodeScalars.count <= longest,
              // As NSString, sign by sign: a String goes letter by letter, and misses an accent that isn't drawn on one.
              (text as NSString).range(of: readable, options: .regularExpression).location != NSNotFound else { return nil }
        return text
    }

    /// The name this server says. Nil: it said none that can be used, or nothing came in time. It goes without this phone's
    /// key, and stays at the server's address.
    public static func read(origin: URL, pin: String? = nil, patience: TimeInterval = 10) async -> String? {
        let settings = URLSessionConfiguration.ephemeral
        settings.timeoutIntervalForRequest = patience
        settings.timeoutIntervalForResource = patience // one that drips would go on past the other
        let session = URLSession(configuration: settings, delegate: Pinned(pin), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        var req = URLRequest(url: origin.appendingPathComponent("brand.json"))
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (data, response) = try? await session.data(for: req, delegate: StaysPut()),
              (response as? HTTPURLResponse)?.statusCode == 200, data.count <= most else { return nil }
        return name(((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["name"])
    }
}

/// The name the app's words say: that of the server that is open, and the product's with none open or with none known.
/// What says it is drawn again when it changes.
@MainActor @Observable
public final class BrandNames {
    /// Where the last name of each server is written on this phone. A nil takes it out.
    public struct Kept {
        let read: (_ server: UUID) -> String?
        let write: (_ server: UUID, _ name: String?) -> Void
        public init(read: @escaping (UUID) -> String?, write: @escaping (UUID, String?) -> Void) {
            self.read = read
            self.write = write
        }
    }

    public let product: String
    private var known: String?
    @ObservationIgnored private let kept: Kept
    @ObservationIgnored private var open: UUID?
    /// Goes up when a server opens or closes: what was asked before then no longer counts.
    @ObservationIgnored private var turn = 0

    public init(product: String, kept: Kept) {
        self.product = product
        self.kept = kept
    }

    public var name: String { known ?? product }

    /// From now on it is this server's, by the last name it said here.
    public func opened(_ server: UUID) {
        turn += 1
        open = server
        known = Brand.name(kept.read(server))
    }

    /// Out of that server, unless another one already opened.
    public func left(_ server: UUID) {
        guard open == server else { return }
        turn += 1
        open = nil
        known = nil
    }

    /// This phone's access to it ended: nothing of it stays, nor comes back with an answer on its way.
    public func erase(_ server: UUID) {
        kept.write(server, nil)
        guard open == server else { return }
        turn += 1
        known = nil
    }

    /// Asks the server that just came up what it is called. Without an answer the last name stays.
    public func renew(_ server: UUID, asking: () async -> String?) async {
        opened(server)
        let mine = turn
        guard let name = await asking(), mine == turn else { return }
        kept.write(server, name)
        known = name
    }
}
