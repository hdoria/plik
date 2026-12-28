import Foundation
import Observation

/// Coming in by an invite's link: what is asked, in which order, and what each answer means. The screen draws what it
/// says. One thing is asked at a time, and a lost answer is never taken for a no.
@MainActor @Observable
public final class JoinDesk: CustomReflectable {
    /// Where the person is. A link for several people asks for their email, the code sent to it, and a name when they
    /// are new. An invite made for an address says where the code goes instead of asking (`confirm`), and one that needs
    /// no code asks only for a name (`one`). `noCode`: it asks for a code, and its server sends no email now. `stopped`:
    /// it lets no one in anymore.
    public enum Step: Sendable { case reading, one, confirm, email, code, name, noCode, stopped }

    /// What went wrong, for the screen to say.
    public enum Problem: Equatable, Sendable {
        case badEmail, noEmail, noAnswer, tooMany
        case moved // the link's address leads to another one, where the app doesn't go
        case late // the code is past its time, or was used
        case noTries
        case maybeIn // nobody knows if they came in: another code tells
        case used // an invite for one that lets no one in anymore
        case limited(minutes: Int)
        case wrong(left: Int)
        case said(String)
    }

    /// A field of the screen.
    public enum Field: Sendable { case email, code, name }

    /// They are in: the key of this phone's own. `joined`: they came in now, and not to an account they had.
    public struct CameIn: Equatable, Sendable {
        public let key: String
        public let joined: Bool
    }

    public nonisolated static let codeLength = 6
    /// What is typed for a code, as it goes: a space or a dash pasted with it isn't part of it.
    public nonisolated static func digits(_ typed: String) -> String { String(typed.filter { $0.isASCII && $0.isNumber }.prefix(codeLength)) }

    public private(set) var step = Step.reading
    /// Something is on its way: nothing else goes.
    public private(set) var busy = false
    public private(set) var problem: Problem?
    /// The field to go to: what the person did led to its step. nil when they are already there, or when there is
    /// something to read first.
    public private(set) var next: Field?
    /// The invite is another one by now, and waits for another yes.
    public private(set) var changed = false
    /// Whose Tucano it is; nil until the server says.
    public private(set) var owner: String?
    /// What the invite says, when it asks for a code.
    public private(set) var invited: Pairing.Invited?
    /// The address an invite for one was made for, in part: the code goes only there.
    public private(set) var codeTo: String?
    /// It is a link for several people, and not an invite for one: each ends in its own way.
    public private(set) var several = false
    /// The name already filled in (someone invited back).
    public private(set) var suggested: String?
    /// The address the code went to.
    public private(set) var email = ""
    /// When another code may be asked for, in this phone's time.
    public private(set) var resendAt = Date.distantPast

    /// What the link itself says: an address may have an invite of its own.
    @ObservationIgnored private var link: Pairing.Invited?
    /// The secret of this request. It goes back as it came, and nowhere else.
    @ObservationIgnored private var flow: String?
    /// The address a yes went for, whose answer never came: it may have an account here by now.
    @ObservationIgnored private var unsure: String?
    /// The invite is spent, maybe by them: a code goes to the email they type, without it.
    @ObservationIgnored private var member = false
    @ObservationIgnored private var closed = false
    @ObservationIgnored private let door: any JoinDoor
    @ObservationIgnored private let now: @MainActor () -> Date

    init(_ door: any JoinDoor, now: @escaping @MainActor () -> Date = { Date() }) {
        self.door = door
        self.now = now
    }

    /// `device`: this phone, for the server's list. `lang`: the app's, as it is when something is asked.
    public convenience init(_ pairing: Pairing, device: String, lang: @escaping @MainActor () -> String) {
        self.init(ServerJoinDoor(origin: pairing.origin, invite: pairing.invite ?? "", device: device, lang: lang))
    }

    // The request's secret is in it: never in a log.
    public nonisolated var customMirror: Mirror { Mirror(self, children: [:]) }

    /// Nothing is asked by this invite now: the screen says why, and is left.
    public var over: Bool { step == .noCode || step == .stopped }

    /// Reads the invite, which spends nothing. Until the server says what it is, nothing is asked, and it may be read again.
    public func open() async {
        guard step == .reading else { return }
        _ = await asking {
            switch await door.read() {
            case .told(let info): told(info)
            case .moved: problem = .moved
            case .tooMany: problem = .tooMany
            case .unreachable: problem = .noAnswer
            }
            return nil
        }
    }

    /// An invite for one person: their name, and in.
    public func joinOne(_ name: String) async -> CameIn? {
        let name = name.trimmed
        guard step == .one, !name.isEmpty else { return nil }
        return await asking {
            do {
                return CameIn(key: try await door.joinOne(name), joined: true)
            } catch {
                switch error as? Pairing.RedeemError {
                case .refused: problem = .used
                case .said(let why): problem = .said(why)
                case .unreachable, nil: problem = .noAnswer
                }
                return nil
            }
        }
    }

    /// Sends the code to the address the invite was made for.
    public func confirm() async {
        guard step == .confirm, let codeTo else { return }
        _ = await asking { await send(codeTo); return nil }
    }

    /// Sends a code to this address.
    public func sendCode(_ typed: String) async {
        let email = typed.trimmed
        guard step == .email, !email.isEmpty else { return }
        _ = await asking { await send(email); return nil }
    }

    /// Another code, to the same address: not before the server said.
    public func mayResend(_ at: Date) -> Bool { step == .code && at >= resendAt }

    public func resend() async {
        guard mayResend(now()) else { return }
        _ = await asking { await send(email); return nil }
    }

    /// Back to where the code is asked for: to correct the email, or to confirm it again.
    public func change() {
        guard step == .code || step == .name, !busy else { return }
        changed = false
        restart(nil)
        next = step == .email ? .email : nil
    }

    /// The code. Someone who has an account here is in with it.
    public func enter(_ typed: String) async -> CameIn? {
        let code = Self.digits(typed)
        // A short one would only spend a try.
        guard step == .code, code.count == Self.codeLength else { return nil }
        return await asking {
            guard let flow else { restart(.late); return nil }
            switch await door.use(flow: flow, code: code) {
            case .inside(let key): return CameIn(key: key, joined: false)
            case .join(let next, let said):
                self.flow = next
                invited = said
                suggested = said.name
                unsure = nil
                step = .name
                self.next = .name
            case .wrong(let left) where left > 0: problem = .wrong(left: left)
            case .wrong: restart(.noTries)
            case .gone: restart(.late)
            case .closed: end(.stopped)
            case .noEmail: withoutEmail()
            case .moved: problem = .moved
            case .tooMany: problem = .tooMany
            case .unreachable: problem = .noAnswer
            }
            return nil
        }
    }

    /// The yes of someone new, by the invite on screen.
    public func join(_ name: String) async -> CameIn? {
        let name = name.trimmed
        guard step == .name, let flow, !name.isEmpty else { return nil }
        return await asking {
            switch await door.join(flow: flow, name: name) {
            case .inside(let key): return CameIn(key: key, joined: true)
            case .changed(let next, let said):
                self.flow = next
                invited = said
                unsure = nil
                changed = true
            // The server takes the same yes again for a few seconds only (docs/adr/0013).
            // After that it refuses one that went through, and a new code opens the account.
            case .refused where unsure != nil: restart(.maybeIn)
            case .refused(let why): problem = .said(why)
            case .noEmail: withoutEmail()
            case .tooMany: problem = .tooMany
            case .moved:
                unsure = email.lowercased()
                problem = .moved
            case .unreachable:
                unsure = email.lowercased()
                problem = .noAnswer
            }
            return nil
        }
    }

    /// The person left: nothing else goes. A key that was on its way is still theirs.
    public func close() {
        closed = true
        flow = nil
    }

    private func asking(_ what: () async -> CameIn?) async -> CameIn? {
        guard !busy, !closed else { return nil }
        busy = true
        problem = nil
        changed = false
        next = nil
        defer { busy = false }
        return await what()
    }

    /// What the server said of the invite. Only here is it decided whether it asks for a code: the rest goes by `step`.
    private func told(_ info: Pairing.InviteInfo) {
        owner = info.owner
        suggested = info.name
        several = info.shared != nil
        switch (info.shared, info.own) {
        case (.stopped, _), (_, .stopped):
            end(.stopped)
            return
        case (.noCode, _), (_, .noCode):
            end(.noCode)
            return
        case (.open(let said), _): invited = said
        case (nil, .asks(let to, let said)):
            codeTo = to
            invited = said
        case (nil, nil): invited = nil
        }
        link = invited
        step = invited == nil ? .one : start
    }

    /// Where the code is asked for.
    private var start: Step { codeTo == nil ? .email : .confirm }

    private func send(_ to: String) async {
        let own = codeTo != nil
        var asked = member ? await door.askMember(to, flow: flow) : await door.ask(own ? nil : to, flow: flow)
        if asked == .closed, to.lowercased() == unsure, !closed {
            // The invite is over, but they may have joined by it before.
            if own {
                // This phone knows only part of their address.
                codeTo = nil
                member = true
                restart(.maybeIn)
                return
            }
            asked = await door.askMember(to, flow: flow)
        }
        switch asked {
        case .sent(let next, let resendIn):
            flow = next ?? flow
            email = to
            resendAt = now().addingTimeInterval(resendIn)
            self.next = step == .code ? nil : .code
            step = .code
        case .limited(let retryIn): problem = .limited(minutes: max(1, Int((retryIn / 60).rounded(.up))))
        case .closed: end(.stopped)
        case .badEmail: problem = .badEmail
        case .moved: problem = .moved
        case .noEmail: withoutEmail()
        case .tooMany: problem = .tooMany
        case .unreachable: problem = .noAnswer
        }
    }

    /// No code goes now, so the invite waits. Someone who may be in already needs the code, and not another invite.
    private func withoutEmail() {
        if unsure == nil { end(.noCode) } else { problem = .noEmail }
    }

    /// From the start again: this request is over.
    private func restart(_ why: Problem?) {
        flow = nil
        invited = link
        step = start
        problem = why
    }

    private func end(_ at: Step) {
        flow = nil
        invited = nil
        step = at
    }
}

public extension JoinDesk.Problem {
    /// For the person, in the app's language.
    var words: String {
        let bundle = Words.bundle
        return switch self {
        case .said(let why): why
        case .wrong(let left): String(localized: "Esse código não confere. Restam \(left) tentativas.", bundle: bundle)
        case .limited(let minutes): String(localized: "Muitos pedidos por agora. Tente de novo em \(minutes) minutos.", bundle: bundle)
        case .badEmail: String(localized: "Esse e-mail parece errado. Confira e tente de novo.", bundle: bundle)
        case .noEmail: String(localized: "Este servidor não está enviando e-mail agora. Fale com quem te chamou.", bundle: bundle)
        case .late: String(localized: "Esse código não vale mais. Peça outro.", bundle: bundle)
        case .noTries: String(localized: "Esse código não confere e não dá mais para tentar com ele. Peça outro.", bundle: bundle)
        case .maybeIn: String(localized: "Uma resposta se perdeu, e você pode já ter entrado. Peça outro código para o mesmo e-mail: se você já entrou, ele abre a sua conta.", bundle: bundle)
        case .used: String(localized: "Esse convite já foi usado ou passou do prazo. Peça um novo a quem te convidou.", bundle: bundle)
        case .tooMany: String(localized: "Tentativas demais. Espere uns minutos e tente de novo.", bundle: bundle)
        case .moved: String(localized: "O endereço deste link leva a outro lugar, e o app não segue para lá. Peça um link com o endereço certo, ou tente em outra rede.", bundle: bundle)
        case .noAnswer: String(localized: "Não consegui falar com o seu servidor. Confira a internet e tente de novo.", bundle: bundle)
        }
    }
}
