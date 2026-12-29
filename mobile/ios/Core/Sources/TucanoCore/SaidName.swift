import Foundation

/// What a server calls itself, for the person to say whether to connect to it by a link that came from outside
/// (LinkDesk). It is anyone's server until then: the request says nothing but the address, and what comes back is only
/// ever a short name, shown as the server's own words. The desktop app (src/main/said-name.ts) and Android's core
/// (SaidName.ts) do the same, and the three are held to mobile/said-name-cases.json.
enum SaidName {
    /// The question waits for this. A server on the internet takes some 200 ms.
    static let limit: TimeInterval = 1
    /// The public brand (docs/branding.md) is some 500 bytes.
    static let most = 16 * 1024
    /// It would pass for the address that the question is about. U+A4F8 is a letter drawn as a dot.
    private static let likeAnAddress = #"[.,·\x{A4F8}]\p{L}{2,}|[0-9](?:\.[0-9]+){3}"#
    private struct Said: Decodable { let custom: Bool; let name: String }

    /// This value as a name to put in the question, or nil when it isn't one or reads like an address.
    static func toAsk(_ value: String) -> String? {
        guard let name = Brand.name(value) else { return nil }
        // A loose accent after a dot hides neither. Sign by sign: a String goes letter by letter, with their accents.
        let bare = String(String.UnicodeScalarView(name.unicodeScalars.filter {
            switch $0.properties.generalCategory {
            case .nonspacingMark, .spacingMark, .enclosingMark: false
            default: true
            }
        }))
        return (bare as NSString).range(of: likeAnAddress, options: .regularExpression).location == NSNotFound ? name : nil
    }

    /// The name of the company that this server says it is. Nil, whatever the reason: there is nothing to ask about it. The
    /// product's own name tells no server from another, so it isn't one.
    static func read(origin: URL, limit: TimeInterval = limit) async -> String? {
        let settings = URLSessionConfiguration.ephemeral // with no cookie of this phone's
        settings.timeoutIntervalForRequest = limit
        settings.timeoutIntervalForResource = limit // one that drips would go on past the other
        let session = URLSession(configuration: settings)
        defer { session.invalidateAndCancel() } // what is still coming is let go
        var req = URLRequest(url: origin.appendingPathComponent("brand.json"))
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (bytes, response) = try? await session.bytes(for: req, delegate: StaysPut()),
              let answer = response as? HTTPURLResponse, answer.statusCode == 200,
              answer.value(forHTTPHeaderField: "Content-Type")?.range(of: #"^application/json\s*(?:;|$)"#, options: [.regularExpression, .caseInsensitive]) != nil
        else { return nil }
        // Counted as it comes: a server can say one size and send another.
        var body = Data()
        do {
            for try await byte in bytes {
                guard body.count < most else { return nil }
                body.append(byte)
            }
        } catch { return nil }
        guard let said = try? JSONDecoder().decode(Said.self, from: body), said.custom else { return nil }
        return toAsk(said.name)
    }
}
