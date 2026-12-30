import Foundation
import Observation

/// Only the directory at this address can offer a list of spaces. A pairing or an invite cannot choose its
/// address, supply one of its secrets or tell it where to redeem a ticket. See CloudSignIn.ts on Android.
@MainActor @Observable
public final class CloudSignIn: CustomReflectable {
    private static let host = URL(string: "https://plik.chat")!
    private static let tenMinutes: TimeInterval = 600
    public enum Step { case email, code, spaces }
    public enum Problem: Error, Equatable {
        case code(JoinDesk.Problem), expired, unknown, storage, empty
    }
    public struct Space: Identifiable, Sendable {
        public let id: String
        public let name: String
        public let origin: URL

        fileprivate init(_ item: JSON) throws {
            guard let id = item["id"]?.text,
                  id.range(of: #"\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\z"#, options: .regularExpression) != nil,
                  let name = Brand.name(item["name"]?.text), let role = item["role"]?.text,
                  ["member", "admin", "owner"].contains(role) else { throw Problem.unknown }
            // Make the address here and require an exact match, before URL parsing could normalize anything.
            let target = "https://\(id).plik.chat"
            guard item["origin"]?.text == target, let origin = URL(string: target),
                  origin.absoluteString == target else { throw Problem.unknown }
            self.id = id
            self.name = name
            self.origin = origin
        }
    }

    public private(set) var step = Step.email
    public private(set) var busy = false
    public private(set) var problem: Problem?
    public private(set) var email = ""
    public private(set) var resendAt = Date.distantPast
    public private(set) var expiresAt: Date?
    public private(set) var spaces: [Space] = []
    public private(set) var opened: URL?

    @ObservationIgnored private var flow: String?
    @ObservationIgnored private var selection: String?
    @ObservationIgnored private var closed = false
    @ObservationIgnored private var exchanging = false
    @ObservationIgnored private let device: String
    @ObservationIgnored private let lang: () -> String
    @ObservationIgnored private let saved: (URL) -> Bool
    @ObservationIgnored private let save: (Space, String) -> Bool
    @ObservationIgnored private let session: URLSession
    @ObservationIgnored private let now: () -> Date

    public convenience init(device: String, lang: @escaping () -> String,
                            saved: @escaping (URL) -> Bool, save: @escaping (Space, String) -> Bool) {
        self.init(device: device, lang: lang, saved: saved, save: save, settings: .ephemeral, now: { Date() })
    }

    init(device: String, lang: @escaping () -> String, saved: @escaping (URL) -> Bool,
         save: @escaping (Space, String) -> Bool, settings: URLSessionConfiguration, now: @escaping () -> Date) {
        settings.httpCookieStorage = nil
        settings.urlCredentialStorage = nil
        settings.urlCache = nil
        settings.timeoutIntervalForResource = 20
        self.session = URLSession(configuration: settings)
        self.device = device
        self.lang = lang
        self.saved = saved
        self.save = save
        self.now = now
    }

    public nonisolated var customMirror: Mirror { Mirror(self, children: [:]) }

    public func sendCode(_ typed: String) async {
        guard step == .email else { return }
        await run {
            let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
            guard text.utf8.count <= 254, text.range(of: #"\A[!-?A-~]{1,64}@[!-?A-~]+\.[!-?A-~]+\z"#, options: .regularExpression) != nil
            else { throw Problem.code(.badEmail) }
            let info = try await ask()
            guard info["server"]?.text == "popos", info["cloud"] == .bool(true), info["email"] == .bool(true),
                  Brand.name(info["name"]?.text) != nil else { throw Problem.unknown }
            try await send(text.lowercased())
        }
    }

    public var mayResend: Bool { step == .code && now() >= resendAt }

    public func resend() async {
        guard mayResend else { return }
        await run { try await send(email) }
    }

    private func send(_ address: String) async throws {
        var body = ["do": "email", "email": address, "lang": lang(), "platform": "ios"]
        body["flow"] = flow
        let start = now()
        let answer = try await ask(body)
        try check()
        guard let flow = Self.secret(answer["flow"]), answer["email"]?.text == address,
              let resend = Self.count(answer["resendIn"], max: 600),
              let expires = Self.count(answer["expiresIn"], max: 600) else { throw Problem.unknown }
        self.flow = flow
        email = address
        resendAt = start.addingTimeInterval(Double(resend))
        expiresAt = start.addingTimeInterval(Double(expires))
        step = .code
        try check()
    }

    public func enter(_ typed: String) async {
        let code = JoinDesk.digits(typed)
        guard step == .code, let flow, code.count == JoinDesk.codeLength else { return }
        await run {
            let start = now()
            let answer = try await ask(["do": "code", "code": code, "flow": flow, "lang": lang(), "platform": "ios"])
            try check()
            guard let selection = Self.secret(answer["selection"]), let items = answer["spaces"]?.list else { throw Problem.unknown }
            let spaces = try items.map(Space.init)
            guard Set(spaces.map(\.id)).count == spaces.count else { throw Problem.unknown }
            guard let first = spaces.first else { throw Problem.empty }
            self.flow = nil
            email = ""
            self.selection = selection
            self.spaces = spaces
            expiresAt = start.addingTimeInterval(Self.tenMinutes)
            step = .spaces
            // A previously saved session might be someone else's. Opening it is always explicit.
            if spaces.count == 1, !saved(first.origin) { try await add(first, open: true) }
        }
    }

    public func choose(_ id: String, open: Bool = true) async {
        guard let space = spaces.first(where: { $0.id == id }) else { return }
        await run {
            if !saved(space.origin) { try await add(space, open: open) }
            else if open { opened = space.origin }
        }
    }

    private func add(_ space: Space, open: Bool) async throws {
        do {
            try await redeem(space)
        } catch {
            try check()
            // Only this choice may have spent its ticket. Keep the original deadline.
            spaces.removeAll { $0.id == space.id }
            if spaces.isEmpty { reset() }
            throw error
        }
        try check()
        if open { opened = space.origin }
    }

    private func redeem(_ space: Space) async throws {
        guard let selection else { throw Problem.expired }
        let issued = try await ask(["do": "space", "id": space.id, "selection": selection])
        guard let ticket = Self.secret(issued["ticket"]), !saved(space.origin) else { throw Problem.unknown }
        exchanging = true
        defer {
            exchanging = false
            if closed { session.invalidateAndCancel() }
        }
        let answer = try await ask(["ticket": ticket, "name": device, "platform": "ios"], space: space)
        guard let key = answer["key"]?.text,
              key.range(of: #"\Ap_[a-zA-Z0-9_-]{43}\z"#, options: .regularExpression) != nil else { throw Problem.unknown }
        guard !closed, problem != .expired, let expiresAt, now() < expiresAt, !saved(space.origin), save(space, key) else {
            await discard(space, key: key)
            throw Problem.storage
        }
    }

    private func discard(_ space: Space, key: String) async {
        var request = URLRequest(url: space.origin.appendingPathComponent("sign-out"), timeoutInterval: 5)
        request.httpShouldHandleCookies = false
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("tucano=\(key)", forHTTPHeaderField: "Cookie")
        // A lost network cannot confirm revocation. Never retry or store the key.
        _ = try? await session.data(for: request, delegate: StaysPut())
    }

    public func change() {
        guard !busy, !closed else { return }
        reset()
        problem = nil
    }

    public func expire() {
        if let expiresAt, now() >= expiresAt {
            reset()
            problem = .expired
        }
    }

    public func close() {
        closed = true
        // Let a submitted exchange return its key so leaving can revoke it.
        if !exchanging { session.invalidateAndCancel() }
        reset()
        problem = nil
    }

    private func reset() {
        email = ""
        flow = nil
        selection = nil
        spaces = []
        opened = nil
        resendAt = .distantPast
        expiresAt = nil
        step = .email
    }

    private func check() throws {
        if closed || problem == .expired || expiresAt.map({ now() >= $0 }) == true { throw Problem.expired }
    }

    private func run(_ work: () async throws -> Void) async {
        guard !busy, !closed, opened == nil else { return }
        busy = true
        problem = nil
        defer { busy = false }
        do {
            try check()
            try await work()
        } catch {
            guard !closed else { return }
            let issue = (error as? Problem) ?? .unknown
            switch issue {
            case .expired: reset()
            case .code(.noTries), .unknown, .storage, .empty:
                if step != .spaces { reset() }
            case .code: break
            }
            problem = issue
        }
    }

    private static func secret(_ value: JSON?) -> String? {
        guard let text = value?.text, text.range(of: #"\A[a-zA-Z0-9_-]{43}\z"#, options: .regularExpression) != nil else { return nil }
        return text
    }

    private static func count(_ value: JSON?, max: Int) -> Int? {
        guard case .number(let number)? = value, let integer = Int(exactly: number), (0...max).contains(integer) else { return nil }
        return integer
    }

    private func ask(_ payload: [String: String]? = nil, space: Space? = nil) async throws -> JSON {
        try check()
        let url = space?.origin.appendingPathComponent("cloud/enter") ?? Self.host.appendingPathComponent("sign-in")
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let payload {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(payload)
        }
        let (data, response) = try await session.data(for: request, delegate: StaysPut())
        if space == nil { try check() }
        guard let http = response as? HTTPURLResponse, http.url == url else { throw Problem.unknown }
        if http.statusCode == 410 { throw Problem.expired }
        guard http.mimeType?.lowercased() == "application/json",
              data.count <= 256 * 1024 else { throw Problem.unknown }
        let answer = try JSONDecoder().decode(JSON.self, from: data)
        switch http.statusCode {
        case 200: return answer
        case 400 where answer["error"]?.text == "email": throw Problem.code(.badEmail)
        case 400 where answer["error"]?.text == "code":
            guard let left = Self.count(answer["left"], max: 100) else { throw Problem.unknown }
            throw Problem.code(left > 0 ? .wrong(left: left) : .noTries)
        case 429:
            guard let retry = Self.count(answer["retryIn"], max: 86400) else { throw Problem.code(.tooMany) }
            throw Problem.code(.limited(minutes: max(1, (retry + 59) / 60)))
        default: throw Problem.unknown
        }
    }
}
