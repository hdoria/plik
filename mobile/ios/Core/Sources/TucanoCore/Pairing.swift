import Foundation

/// A Tucano on a server, as a link gives it: where it is, and how to sign in there.
///
///     tucano://connect?url=https://ana.example.com&code=…    (a one-time code: Settings › Phone, `server.js pair`)
///     tucano://connect?url=https://ana.example.com&token=…   (the server's own token)
///     https://ana.example.com/?code=… or ?token=…             (the links that sign a browser in)
///     https://ana.example.com/?invite=…                       (an invite: someone new joins with their name, or, by a
///                                                              link for several people, with their email first: JoinDesk)
///     popos://connect?url=https://ana.example.com&invite=…    (the same invite, by the button on its page)
///
/// A code is good once, for minutes: the app trades it at the server (`redeem`) for a key of this
/// phone's own, which is what it keeps. The server lists its devices and can take any one off.
public struct Pairing: Equatable, Sendable {
    public let origin: URL // https://ana.example.com, nothing after it
    public let token: String? // a key to keep as is
    public let code: String? // a one-time code, to trade for a key
    public let pin: String? // a computer at home: its certificate's fingerprint (Pin)
    public let invite: String? // an invite's code, to trade with a name for a key of one's own (join)

    public init(origin: URL, token: String, pin: String? = nil) {
        self.origin = origin
        self.token = token
        self.code = nil
        self.pin = pin
        self.invite = nil
    }

    public init(origin: URL, code: String, pin: String? = nil) {
        self.origin = origin
        self.token = nil
        self.code = code
        self.pin = pin
        self.invite = nil
    }

    public init(origin: URL, invite: String) {
        self.origin = origin
        self.token = nil
        self.code = nil
        self.pin = nil
        self.invite = invite
    }

    /// What the person sees for it: the address, without the scheme.
    public var name: String { Self.name(of: origin) }

    public static func name(of origin: URL) -> String {
        origin.absoluteString.replacingOccurrences(of: #"^https?://"#, with: "", options: .regularExpression)
    }

    /// A link from anywhere (a QR code, a message, a web page that asks the system to open
    /// tucano:// or popos://) is read strictly, as the desktop app does (src/shared/servers.ts): https only, or
    /// http on this device's loopback (a server under test); no user or password in the address; a
    /// token of the shape the server makes. Anything else is not a pairing.
    ///
    /// Pasted text may be a whole message ("Seu link: https://…", `<…>`, a "." after it): the first
    /// link in it that is a pairing counts, the same rules applied.
    public static func parse(_ text: String) -> Pairing? {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return parseLink(text) ?? links(in: text).lazy.compactMap(parseLink).first
    }

    /// The tucano://, popos:// and http(s):// links in a text, without the punctuation that closes a sentence
    /// or wraps a link ("(…)", "<…>", "“…”").
    static func links(in text: String) -> [String] {
        var found: [String] = []
        var rest = text.startIndex..<text.endIndex
        while let r = text.range(of: #"(?i)\b(tucano|popos|https?)://[^\s<>"'“”‘’«»]+"#, options: .regularExpression, range: rest) {
            var link = Substring(text[r])
            while let last = link.last, ".,;:!?)]}*".contains(last) { link = link.dropLast() }
            found.append(String(link))
            rest = r.upperBound..<text.endIndex
        }
        return found
    }

    private static func parseLink(_ text: String) -> Pairing? {
        guard let link = URLComponents(string: text) else { return nil }
        let query = Dictionary((link.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { first, _ in first })
        let token = query["token"], code = query["code"]
        let scheme = link.scheme?.lowercased()
        // The server a connect link names.
        let named = link.host?.lowercased() == "connect" ? query["url"].flatMap { URLComponents(string: $0) } : nil
        // An invite: the page someone was sent (…/?invite=<code>), on the server's own address, or the
        // button there that opens the app, which names that address.
        if let invite = query["invite"], token == nil, code == nil, ["https", "http", "popos"].contains(scheme) {
            guard let page = scheme == "popos" ? named : link, page.path.isEmpty || page.path == "/",
                  invite.range(of: #"^[A-Za-z0-9_-]{16,200}$"#, options: .regularExpression) != nil else { return nil }
            return origin(of: page).map { Pairing(origin: $0, invite: invite) }
        }
        if let token, token.range(of: #"^[A-Za-z0-9_-]{16,256}$"#, options: .regularExpression) == nil { return nil }
        if let code, code.range(of: #"^[A-Za-z0-9_-]{16,64}$"#, options: .regularExpression) == nil { return nil }
        guard (token == nil) != (code == nil) else { return nil } // one or the other
        let pin = query["fp"]
        if let pin, pin.range(of: #"^[A-Za-z0-9_-]{43}$"#, options: .regularExpression) == nil { return nil }
        let make = { (o: URL) in token.map { Pairing(origin: o, token: $0, pin: pin) } ?? Pairing(origin: o, code: code!, pin: pin) }
        switch scheme {
        case "tucano":
            return named.flatMap(origin(of:)).map(make)
        case "https", "http":
            // The browser's link: on the server's own address, at its root.
            guard link.path.isEmpty || link.path == "/" else { return nil }
            return origin(of: link).map(make)
        default:
            return nil
        }
    }

    /// scheme://host[:port], lowercased, without a default port, or nil when it isn't a place this app may go.
    static func origin(of c: URLComponents) -> URL? {
        guard let scheme = c.scheme?.lowercased(), let host = c.host?.lowercased(), !host.isEmpty else { return nil }
        guard c.user == nil, c.password == nil else { return nil }
        let loopback = host == "127.0.0.1" || host == "localhost"
        guard scheme == "https" || (scheme == "http" && loopback) else { return nil }
        var o = URLComponents()
        o.scheme = scheme
        o.host = host
        if let port = c.port, !(scheme == "https" && port == 443), !(scheme == "http" && port == 80) { o.port = port }
        return o.url
    }

    public enum RedeemError: Error, Equatable {
        case refused // the code was used, is late, or never was
        case unreachable // no answer the app could read
        case said(String) // the server's own words (an invite: "that name is taken")
    }

    /// A key the server made for this phone: a person's (p_…), or a device's from an older pairing (d_…).
    static func isKey(_ key: String) -> Bool { key.range(of: #"^[pd]_[A-Za-z0-9_-]{20,}$"#, options: .regularExpression) != nil }

    /// What an invite says to whoever it lets in.
    public struct Invited: Equatable, Sendable {
        public let by: String? // who invited
        public let joinsAs: String? // what they come in as, in the server's words
        public let name: String? // already filled in (someone invited back)

        init(by: String?, joinsAs: String?, name: String?) {
            self.by = by
            self.joinsAs = joinsAs
            self.name = name
        }

        init(_ o: [String: Any]) {
            let text = { (key: String) in (o[key] as? String).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 } }
            self.init(by: text("by"), joinsAs: text("joinsAs"), name: text("name"))
        }
    }

    /// Whose Tucano an invite is for.
    public struct InviteInfo: Equatable, Sendable {
        /// A link for several people: what it says, that it lets no one in anymore, or that the server sends no email
        /// now, and so no code.
        public enum Shared: Equatable, Sendable { case open(Invited), noCode, stopped }
        /// An invite for one that asks for a code first: the address it goes to, in part, and what the invite says.
        /// Or that it lets no one in anymore, or that no code can go now.
        public enum Own: Equatable, Sendable { case asks(codeTo: String, invited: Invited), noCode, stopped }
        public let owner: String
        public let name: String? // already filled in (someone invited back)
        public let shared: Shared? // nil: an invite for one
        public let own: Own? // nil: it asks only for a name, or it is for several people

        init(owner: String, name: String? = nil, shared: Shared? = nil, own: Own? = nil) {
            self.owner = owner
            self.name = name
            self.shared = shared
            self.own = own
        }
    }

    /// What reading an invite came to. `tooMany`: the server stopped answering this phone for a while.
    /// `moved`: the address leads to another one. `unreachable`: no one knows, it didn't say. A page of anything
    /// else in its place (a hotel's Wi-Fi) says nothing either.
    public enum InviteRead: Equatable, Sendable { case told(InviteInfo), moved, tooMany, unreachable }

    /// A status, and the body as a JSON object (nil when it isn't one).
    typealias Answer = (status: Int, body: [String: Any]?)

    /// The address leads to another one, where the app doesn't go: what is said here lets someone in.
    static func moved(_ answer: Answer) -> Bool { (300..<400).contains(answer.status) }
    private static var elsewhere: RedeemError {
        .said(String(localized: "O endereço deste link leva a outro lugar, e o app não segue para lá. Peça um link com o endereço certo, ou tente em outra rede.", bundle: Words.bundle))
    }

    /// What the server answered, or nil when nothing came. It stays at the link's address, as the desktop app does
    /// (src/main/server-door.ts), and nothing a redirect says is read.
    private static func send(_ req: URLRequest, _ session: URLSession?) async -> Answer? {
        let session = session ?? URLSession(configuration: .ephemeral)
        guard let (data, response) = try? await session.data(for: req, delegate: StaysPut()), let http = response as? HTTPURLResponse else { return nil }
        if moved((http.statusCode, nil)) { return (http.statusCode, nil) }
        return (http.statusCode, (try? JSONSerialization.jsonObject(with: data)) as? [String: Any])
    }

    /// Whose Tucano an invite is for, and what it says before anyone joins. `lang`: the language of the server's words.
    public static func inviteInfo(origin: URL, invite: String, lang: String? = nil, session: URLSession? = nil) async -> InviteRead {
        var c = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
        c.path = "/"
        c.queryItems = [URLQueryItem(name: "invite", value: invite)] + (lang.map { [URLQueryItem(name: "lang", value: $0)] } ?? [])
        var req = URLRequest(url: c.url!)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.timeoutInterval = 15
        guard let answer = await send(req, session) else { return .unreachable }
        if moved(answer) { return .moved }
        if answer.status == 429 { return .tooMany }
        // A Tucano always says whose it is.
        guard answer.status == 200, let o = answer.body, let owner = o["owner"] as? String else { return .unreachable }
        let invited = Invited(o)
        let over = !(o["role"] is String) // what the invite gives is said only while it lets someone in
        let several = o["shared"] as? Bool == true
        let noCode = o["noCode"] as? Bool == true // an older server never says it
        let shared: InviteInfo.Shared? = !several ? nil : over ? .stopped : noCode ? .noCode : .open(invited)
        let codeTo = o["codeTo"] as? String ?? ""
        let own: InviteInfo.Own? = several ? nil : over ? .stopped : codeTo.isEmpty ? nil : noCode ? .noCode : .asks(codeTo: codeTo, invited: invited)
        return .told(InviteInfo(owner: owner, name: invited.name, shared: shared, own: own))
    }

    /// One step of coming in by email (POST /sign-in, as JSON): what the server answered, or nil when nothing came.
    static func signIn(origin: URL, _ step: [String: String], session: URLSession? = nil) async -> Answer? {
        var req = URLRequest(url: origin.appendingPathComponent("sign-in"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.httpBody = try? JSONSerialization.data(withJSONObject: step)
        req.timeoutInterval = 20
        return await send(req, session)
    }

    /// The invite and a name, traded at the server for a key of this person's own (POST /join, as JSON).
    public static func join(origin: URL, invite: String, name: String, session: URLSession? = nil) async throws -> String {
        var req = URLRequest(url: origin.appendingPathComponent("join"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.httpBody = try JSONSerialization.data(withJSONObject: ["code": invite, "name": name])
        req.timeoutInterval = 20
        guard let answer = await send(req, session) else { throw RedeemError.unreachable }
        if moved(answer) { throw elsewhere }
        let (status, o) = answer
        if status == 200, let key = o?["key"] as? String, isKey(key) { return key }
        if let why = o?["error"] as? String, !why.isEmpty { throw RedeemError.said(why) }
        if status == 429 { throw RedeemError.said(String(localized: "Tentativas demais. Espere uns minutos e tente de novo.", bundle: Words.bundle)) }
        // A page isn't the server's no.
        throw o != nil && (status == 400 || status == 410) ? RedeemError.refused : RedeemError.unreachable
    }

    /// The one-time code, traded at the server for this phone's own key (POST /pair).
    public static func redeem(origin: URL, code: String, name: String, platform: String = "ios", pin: String? = nil, session: URLSession? = nil) async throws -> String {
        let session = session ?? URLSession(configuration: .ephemeral, delegate: Pinned(pin), delegateQueue: nil)
        var req = URLRequest(url: origin.appendingPathComponent("pair"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: ["code": code, "name": name, "platform": platform])
        req.timeoutInterval = 20
        guard let answer = await send(req, session) else { throw RedeemError.unreachable }
        if moved(answer) { throw elsewhere }
        let (status, o) = answer
        if status == 401 || status == 410 { throw RedeemError.refused }
        // Too many wrong or late codes from here: the server stops answering them for ten minutes.
        if status == 429 { throw RedeemError.said(String(localized: "Tentativas demais. Espere uns minutos e tente de novo.", bundle: Words.bundle)) }
        guard status == 200, let key = o?["key"] as? String, isKey(key) else { throw RedeemError.unreachable }
        return key
    }
}

/// A server that sends the app somewhere else isn't followed there: its redirect is the answer.
final class StaysPut: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? { nil }

    /// Without a connection it ends now, for the person to be told, on a session that would wait for one (Link's).
    func urlSession(_ session: URLSession, taskIsWaitingForConnectivity task: URLSessionTask) { task.cancel() }
}
