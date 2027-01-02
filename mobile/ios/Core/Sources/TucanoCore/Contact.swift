import Foundation

/// Who answers people on a server, by what that server says (GET /brand.json). A report carries what someone else wrote, so
/// an address is taken only as the server's page takes it (src/shared/product.ts). Android's core does the same
/// (Contact.ts), by the same cases (mobile/contact-cases.json).
public struct Contact: Equatable, Sendable {
    public var email: String?
    /// The help page, https.
    public var page: String?
    /// The privacy policy: a path of the server that said it, so it can be of no other.
    public var privacy: String?

    /// A server that answered, and gives no way to reach anyone. One that hasn't answered yet has no contact at all: nil.
    public static let nobody = Contact()

    public init(email: String? = nil, page: String? = nil, privacy: String? = nil) {
        self.email = email
        self.page = page
        self.privacy = privacy
    }

    static let longestEmail = 254
    private static let emailShape = #"\A[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\z"#
    static let longestPage = 300
    /// As a server writes one: in plain characters, with nothing before the host and none of the signs that end a link.
    private static let pageShape = #"\Ahttps://(?:[A-Za-z0-9._~-]+|\[[0-9A-Fa-f:.]+\])(?::[0-9]{1,5})?(?:[/?#][!#-&(-;=?-\[\]-_a-~]*)?\z"#
    /// At the root of the server or in a folder of it.
    private static let privacyShape = #"\A(?:/[A-Za-z0-9_-]+)*/brand/legal/privacy\z"#

    fileprivate static func taken(_ value: Any?, _ shape: String, _ longest: Int) -> String? {
        guard let text = value as? String, text.utf16.count <= longest,
              text.range(of: shape, options: .regularExpression) != nil else { return nil }
        return text
    }
    fileprivate static func email(_ value: Any?) -> String? { taken(value, emailShape, longestEmail) }
    fileprivate static func page(_ value: Any?) -> String? { taken(value, pageShape, longestPage).flatMap { URL(string: $0) == nil ? nil : $0 } }

    /// What a server's answer, or what was kept of it, says. Each part that can't be used counts as not said.
    public init(said: Any?) {
        let said = said as? [String: Any]
        let support = said?["support"] as? [String: Any], legal = said?["legal"] as? [String: Any]
        self.init(
            email: Self.email(support?["email"]), page: Self.page(support?["url"]),
            privacy: Self.taken(legal?["privacy"], Self.privacyShape, Self.longestPage)
        )
    }

    /// What was kept of it on this phone (`text`), checked again. Nil: that server never answered here, as far as it knows.
    public init?(kept: String?) {
        guard let kept, let said = (try? JSONSerialization.jsonObject(with: Data(kept.utf8))) as? [String: Any] else { return nil }
        self.init(said: said)
    }

    /// How it is written on this phone: as the server says it.
    public var text: String {
        struct Written: Encodable {
            struct Support: Encodable { let email, url: String? }
            struct Legal: Encodable { let privacy: String? }
            let support: Support
            let legal: Legal
        }
        let written = Written(support: .init(email: email, url: page), legal: .init(privacy: privacy))
        return (try? JSONEncoder().encode(written)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
    }
}

/// Who publishes the app, for where a server says nothing: `publisher` of config/product.json, where what is empty was not
/// given.
public struct Publisher: Equatable, Sendable {
    public var email: String?
    public var page: String?
    /// An address of its own, https.
    public var privacy: String?
    /// Within how many hours it promises an answer. Nil: it promises none.
    public var answerHours: Int?

    static let mostHours = 720

    public init(said: Any?) {
        let said = said as? [String: Any]
        email = Contact.email(said?["supportEmail"])
        page = Contact.page(said?["supportUrl"])
        privacy = Contact.page(said?["privacyUrl"])
        let hours = (said?["answerHours"] as? Double).flatMap(Int.init(exactly:)) ?? 0
        answerHours = (1...Self.mostHours).contains(hours) ? hours : nil
    }
}

/// Where the app sends people now. Nil: nowhere, and then nothing leaves the phone.
public struct Ways: Equatable, Sendable {
    public let email: String?
    public let page: URL?
    public let privacy: URL?
    public let answerHours: Int?

    /// The support of a server is whole: with an e-mail or a page of its own, nothing of the publisher's is used for it, so
    /// what is said in a company's conversations never goes to someone else. Nor is it used before the server has answered
    /// once (nil), when it may have its own. The company keeps no promise it didn't make. The policy is the server's when it
    /// has one.
    public init(_ contact: Contact?, at origin: URL, publisher: Publisher) {
        let givesNone = contact != nil && contact?.email == nil && contact?.page == nil
        email = givesNone ? publisher.email : contact?.email
        page = (givesNone ? publisher.page : contact?.page).flatMap { URL(string: $0) }
        answerHours = givesNone && (email != nil || page != nil) ? publisher.answerHours : nil
        privacy = contact?.privacy.map { origin.appendingPathComponent($0) } ?? publisher.privacy.flatMap { URL(string: $0) }
    }
}

/// An e-mail ready to be sent, to one person: what is before the @ goes as it is read, so a "%2C" in it is no comma, which
/// would add someone else.
public enum MailLink {
    static let longest = 4000

    public static func url(to email: String, subject: String, body: String) -> URL {
        var c = URLComponents()
        c.scheme = "mailto"
        c.path = email
        c.queryItems = [URLQueryItem(name: "subject", value: subject), URLQueryItem(name: "body", value: String(body.prefix(longest)))]
        return c.url!
    }
}
