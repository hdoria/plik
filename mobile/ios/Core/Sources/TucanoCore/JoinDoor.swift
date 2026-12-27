import Foundation

// What the server's door says to someone coming in by an invite (src/server/sign-in-http.ts, docs/adr/0020).
// `unreachable`: no answer, or one that can't be read. Then what was asked may have been done. `moved`: the address
// leads to another one, where the app doesn't go.

enum Asked: Equatable, Sendable {
    /// `flow` is nil when it was asked too soon: the request there was still counts. `resendIn`: seconds until another code may be asked for.
    case sent(flow: String?, resendIn: Double)
    case limited(retryIn: Double)
    case badEmail, closed, moved, noEmail, tooMany, unreachable
}

enum Used: Equatable, Sendable {
    case inside(key: String)
    case join(flow: String, Pairing.Invited)
    case wrong(left: Int)
    case closed, gone, moved, noEmail, tooMany, unreachable
}

enum Joined: Equatable, Sendable {
    case inside(key: String)
    case changed(flow: String, Pairing.Invited)
    /// In the server's words: a name it doesn't take, or an invite that is gone.
    case refused(String)
    case moved, noEmail, tooMany, unreachable
}

/// The server, as the desk of an invite asks it.
@MainActor protocol JoinDoor: AnyObject {
    func read() async -> Pairing.InviteRead
    /// An invite for one person: a name, and in. Throws a Pairing.RedeemError.
    func joinOne(_ name: String) async throws -> String
    /// nil: to the address the invite was made for, which only the server knows.
    func ask(_ email: String?, flow: String?) async -> Asked
    /// The same without the invite: a code only opens an account there is.
    func askMember(_ email: String, flow: String?) async -> Asked
    func use(flow: String, code: String) async -> Used
    func join(flow: String, name: String) async -> Joined
}

/// The one at the link's own address. `device`: this phone, for the server's list.
@MainActor final class ServerJoinDoor: JoinDoor {
    private let origin: URL
    private let invite: String
    private let device: String
    private let lang: @MainActor () -> String
    private let session: URLSession?

    init(origin: URL, invite: String, device: String, lang: @escaping @MainActor () -> String, session: URLSession? = nil) {
        self.origin = origin
        self.invite = invite
        self.device = device
        self.lang = lang
        self.session = session
    }

    func read() async -> Pairing.InviteRead { await Pairing.inviteInfo(origin: origin, invite: invite, lang: lang(), session: session) }

    func joinOne(_ name: String) async throws -> String { try await Pairing.join(origin: origin, invite: invite, name: name, session: session) }

    func ask(_ email: String?, flow: String?) async -> Asked { await ask(email, flow: flow, by: invite) }
    func askMember(_ email: String, flow: String?) async -> Asked { await ask(email, flow: flow, by: nil) }

    private func ask(_ email: String?, flow: String?, by invite: String?) async -> Asked {
        var step = ["do": "email"]
        step["email"] = email
        step["invite"] = invite
        step["flow"] = flow
        guard let answer = await say(step) else { return .unreachable }
        if answer.status == 200, let resendIn = Self.number("resendIn", in: answer) { return .sent(flow: Self.flow(in: answer), resendIn: resendIn) }
        if answer.status == 429 { return Self.number("retryIn", in: answer).map(Asked.limited(retryIn:)) ?? .tooMany }
        switch Self.text("error", in: answer) {
        case "email": return .badEmail
        case "invite": return .closed
        case "no-email": return .noEmail
        default: return Pairing.moved(answer) ? .moved : .unreachable
        }
    }

    func use(flow: String, code: String) async -> Used {
        guard let answer = await say(["do": "code", "flow": flow, "code": code, "name": device]) else { return .unreachable }
        if let key = Self.key(in: answer) { return .inside(key: key) }
        if answer.status == 200, let invited = Self.invited(in: answer) { return .join(flow: Self.flow(in: answer) ?? flow, invited) }
        if answer.status == 429 { return .tooMany }
        switch Self.text("error", in: answer) {
        case "code": return .wrong(left: Int(Self.number("left", in: answer) ?? 0))
        case "invite": return .closed
        case "gone": return .gone
        case "no-email": return .noEmail
        default: return Pairing.moved(answer) ? .moved : .unreachable
        }
    }

    func join(flow: String, name: String) async -> Joined {
        guard let answer = await say(["do": "join", "flow": flow, "person": name, "name": device]) else { return .unreachable }
        if let key = Self.key(in: answer) { return .inside(key: key) }
        if answer.status == 429 { return .tooMany }
        let error = Self.text("error", in: answer)
        if error == "changed", let next = Self.flow(in: answer), let invited = Self.invited(in: answer) { return .changed(flow: next, invited) }
        if error == "join", let why = Self.text("message", in: answer) { return .refused(why) }
        if error == "no-email" { return .noEmail }
        return Pairing.moved(answer) ? .moved : .unreachable
    }

    private func say(_ step: [String: String]) async -> Pairing.Answer? {
        await Pairing.signIn(origin: origin, step.merging(["lang": lang(), "platform": "ios"]) { $1 }, session: session)
    }

    private static func text(_ field: String, in answer: Pairing.Answer) -> String? { (answer.body?[field] as? String).flatMap { $0.isEmpty ? nil : $0 } }
    private static func number(_ field: String, in answer: Pairing.Answer) -> Double? { (answer.body?[field] as? NSNumber).map { max(0, $0.doubleValue) } }
    private static func flow(in answer: Pairing.Answer) -> String? {
        text("flow", in: answer).flatMap { $0.range(of: #"^[A-Za-z0-9_-]{16,256}$"#, options: .regularExpression) == nil ? nil : $0 }
    }
    private static func key(in answer: Pairing.Answer) -> String? { answer.status == 200 ? text("key", in: answer).flatMap { Pairing.isKey($0) ? $0 : nil } : nil }
    private static func invited(in answer: Pairing.Answer) -> Pairing.Invited? { (answer.body?["join"] as? [String: Any]).map(Pairing.Invited.init) }
}
