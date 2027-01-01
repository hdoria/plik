import Foundation
import Observation

/// The name of the product as the company of each server set it (GET /brand.json, docs/branding.md), for the app's words
/// to say, and who answers the people of that server (Contact.swift). A name comes from outside: only what the page of the
/// server takes is taken here (src/shared/product.ts), and it is only ever drawn as text. Android's core does the same
/// (Brand.ts).
public enum Brand {
    /// What a server says of itself.
    public struct Said: Equatable, Sendable {
        public let name: String
        public let contact: Contact
        public init(name: String, contact: Contact = .nobody) {
            self.name = name
            self.contact = contact
        }
    }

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

    /// What this server says. Nil: nothing that can be used, or nothing came in time. An answer with no name that can be used
    /// isn't a brand, whatever else it has, as for the page. It goes without this phone's key, and stays at the server's
    /// address.
    public static func read(origin: URL, pin: String? = nil, patience: TimeInterval = 10) async -> Said? {
        let settings = URLSessionConfiguration.ephemeral
        settings.timeoutIntervalForRequest = patience
        settings.timeoutIntervalForResource = patience // one that drips would go on past the other
        let session = URLSession(configuration: settings, delegate: Pinned(pin), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        var req = URLRequest(url: origin.appendingPathComponent("brand.json"))
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (data, response) = try? await session.data(for: req, delegate: StaysPut()),
              (response as? HTTPURLResponse)?.statusCode == 200, data.count <= most else { return nil }
        let said = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        return name(said?["name"]).map { Said(name: $0, contact: Contact(said: said)) }
    }
}

/// The name the app's words say: that of the server that is open, and the product's with none open or with none known. And
/// who answers on that server, which is never said of another. What says them is drawn again when they change.
@MainActor @Observable
public final class BrandNames {
    /// What is known of a server here: its name may be missing, or not be one. A nil contact: it never answered.
    public struct Known {
        let name: String?
        let contact: Contact?
        public init(name: String? = nil, contact: Contact? = nil) {
            self.name = name
            self.contact = contact
        }
    }

    /// Where the last answer of each server is written on this phone. A nil takes it out.
    public struct Kept {
        let read: (_ server: UUID) -> Known
        let write: (_ server: UUID, _ said: Brand.Said?) -> Void
        public init(read: @escaping (UUID) -> Known, write: @escaping (UUID, Brand.Said?) -> Void) {
            self.read = read
            self.write = write
        }
    }

    public let product: String
    private var known: String?
    private var contact: Contact?
    private var open: UUID?
    @ObservationIgnored private let kept: Kept
    /// Goes up when a server opens or closes: what was asked before then no longer counts.
    @ObservationIgnored private var turn = 0

    public init(product: String, kept: Kept) {
        self.product = product
        self.kept = kept
    }

    public var name: String { known ?? product }

    /// By the last answer of this server, while it is the one open. Nil: it never answered, or it isn't.
    public func contact(of server: UUID) -> Contact? { open == server ? contact : nil }

    private func say(_ name: String?, _ contact: Contact?) {
        known = name
        self.contact = contact
    }

    /// From now on it is this server's, by the last answer it gave here.
    public func opened(_ server: UUID) {
        turn += 1
        open = server
        let last = kept.read(server)
        say(Brand.name(last.name), last.contact)
    }

    /// Out of that server, unless another one already opened.
    public func left(_ server: UUID) {
        guard open == server else { return }
        turn += 1
        open = nil
        say(nil, nil)
    }

    /// This phone's access to it ended: nothing of it stays, nor comes back with an answer on its way.
    public func erase(_ server: UUID) {
        kept.write(server, nil)
        guard open == server else { return }
        turn += 1
        say(nil, nil)
    }

    /// Asks the server that just came up what it is called and who answers there. Without an answer the last one stays, and an
    /// answer takes its place whole: a contact it no longer gives goes.
    public func renew(_ server: UUID, asking: () async -> Brand.Said?) async {
        opened(server)
        let mine = turn
        guard let said = await asking(), mine == turn else { return }
        kept.write(server, said)
        say(said.name, said.contact)
    }
}
