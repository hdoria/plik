import Foundation
import Observation

public enum SignInFailure: String, Sendable { case missing, refused, expired, managed, declined, unsure }

/// Where a sign-in stands on the server, by its attempt.
private struct SignIn {
    enum State {
        case preparing, done, failed(SignInFailure)
        /// checking: whether the page's code got there. Nil: this server doesn't say.
        case waiting(url: String, userCode: String?, checking: Bool?)
    }
    let attempt: String
    let state: State

    init(_ json: JSON?) throws {
        guard let attempt = json?["attempt"]?.text, !attempt.isEmpty else { throw CocoaError(.coderValueNotFound) }
        self.attempt = attempt
        switch json?["state"]?.text {
        case "preparing": state = .preparing
        case "done": state = .done
        case "waiting":
            guard let url = json?["url"]?.text else { throw CocoaError(.coderValueNotFound) }
            let checking: Bool? = if case .bool(let got)? = json?["checking"] { got } else { nil }
            state = .waiting(url: url, userCode: json?["userCode"]?.text, checking: checking)
        // A reason newer than this app still ended it.
        case "failed": state = .failed(json?["reason"]?.text.flatMap(SignInFailure.init(rawValue:)) ?? .unsure)
        default: throw CocoaError(.coderInvalidValue)
        }
    }
}

/// What the sheet shows. waiting: for the code the page gives or, with a `userCode`, for the person to
/// type that one there. refused: it didn't start. maybeStarted: nothing says whether it did. failed: it
/// started and ended, `said` in the server's words. inDoubt: nothing says how it ended, and the list is
/// who knows.
public enum SignInStep: Equatable, Sendable {
    case idle, preparing, maybeStarted, inDoubt
    case waiting(url: String, userCode: String?)
    case refused(String)
    case failed(SignInFailure, said: String?)
    case connected(plan: String?)
}

/// The refusal of a name in use, by the server's code: its words change with the language.
public func nameTaken(_ e: any Error) -> Bool { refused(e) && (e as? any CodedFailure)?.code == "name-taken" }
/// Only what the Store throws has words for the person.
private func words(_ e: any Error) -> String { e is any InviteFailure ? e.localizedDescription : String(localized: "Resposta inesperada do servidor.", bundle: Words.bundle) }

/// Signing in to a subscription (docs/adr/0012), new or again: what goes to the server, and when. The
/// sheet draws what it says. The code the person brings from the page goes by and is kept nowhere.
/// Leaving cancels it: one sign-in at a time is what the server takes.
@MainActor @Observable
public final class SignInDesk {
    public private(set) var step: SignInStep = .idle
    public private(set) var provider: PlanProvider = .anthropic
    /// What the account is called, or will be.
    public private(set) var name = ""
    /// The server is checking the code.
    public private(set) var finishing = false
    /// And its answer never came: the readings go on until they say.
    public private(set) var unanswered = false
    /// The last code never got to the server: it is asked for again.
    public private(set) var notArrived = false

    /// Goes up with each sign-in and each leaving: what an older one still hears is let go.
    @ObservationIgnored private var run = 0
    @ObservationIgnored private var busy = false
    /// The account being signed in to, once there is one, and the last attempt at it.
    @ObservationIgnored private var id: String?
    @ObservationIgnored private var attempt: String?
    /// The name of a new account whose answer never came: it may be there, until there is one to sign in to.
    @ObservationIgnored private var doubted: String?
    /// How many codes went up in this attempt, and whether one of them had no answer: it may still be the one being checked.
    @ObservationIgnored private var codes = 0
    @ObservationIgnored private var codeInDoubt = false
    /// Why the server refused the last one, when the one before was in doubt.
    @ObservationIgnored private var no: String?
    /// The start on its way, and the leaving.
    @ObservationIgnored private var starting: Task<Void, Never>?
    @ObservationIgnored private var leaving = Task<Void, Never> {}
    @ObservationIgnored private let line: any InviteLine
    @ObservationIgnored private let every: Duration

    /// `every`: how long between two readings of where it stands.
    public init(_ line: any InviteLine, every: Duration = .milliseconds(1500)) {
        self.line = line
        self.every = every
    }

    /// A new account, called `base` or the first of its names that no one has.
    public func connect(_ provider: PlanProvider, _ base: String) {
        guard !busy else { return }
        self.provider = provider
        let names = automaticNames(base), doubted = doubted
        start(nil) { desk, run in
            // One that may be there is looked for before another is asked for, and gone on with.
            var made: String?
            if let doubted { made = try await desk.madeBefore(provider, doubted) }
            for (i, name) in names.enumerated() where made == nil && desk.run == run {
                desk.name = name
                do {
                    let answer = try await desk.line.request("connectAiAccount", ["provider": .string(provider.rawValue), "name": .string(name)])
                    guard let id = answer?["id"]?.text else { throw CocoaError(.coderValueNotFound) }
                    desk.id = id
                    desk.doubted = nil
                    return try desk.opened(answer?["signIn"])
                } catch {
                    if desk.run == run, desk.maybe(error) { desk.doubted = name }
                    // It got there after it was looked for.
                    if nameTaken(error), name == doubted { made = try await desk.madeBefore(provider, name) }
                    if made == nil && (!nameTaken(error) || i == names.count - 1 || desk.run != run) { throw error }
                }
            }
            guard let made, let doubted, desk.run == run else { throw CocoaError(.coderValueNotFound) }
            desk.name = doubted
            desk.doubted = nil
            desk.id = made
            return try desk.opened(try await desk.line.request("signInAiAccount", ["id": .string(made)]))
        }
        name = names[0]
    }

    /// The account of that name this person made and never signed in to, if it is there. Throws when nobody can tell.
    private func madeBefore(_ provider: PlanProvider, _ name: String) async throws -> String? {
        let here = try AiHere(installation: try await line.request("aiSettings", [:]) ?? .null)
        return here.accounts.first { $0.mine && $0.provider == provider && $0.name == name.asServerKeeps && $0.signedInAt == nil }?.id
    }

    /// Whether the start may have happened all the same: no answer came, or none that says which account it made.
    private func maybe(_ e: any Error) -> Bool { !refused(e) && (id == nil || e is any InviteFailure) }

    /// An account there is, signed out.
    public func again(id: String, _ provider: PlanProvider, name: String) {
        guard !busy else { return }
        self.provider = provider
        self.name = name
        startAgain(id)
    }

    /// From the beginning, after one that didn't start, ended, or can't tell how it ended.
    public func retry() {
        guard !busy else { return }
        if let id { startAgain(id) } else { connect(provider, name.replacingOccurrences(of: " [2-9]$", with: "", options: .regularExpression)) }
    }

    private func startAgain(_ id: String) {
        start(id) { desk, _ in try desk.opened(try await desk.line.request("signInAiAccount", ["id": .string(id)])) }
    }

    /// The attempt is kept before the rest is read: one this app can't follow is still there to cancel.
    private func opened(_ json: JSON?) throws -> SignIn {
        attempt = json?["attempt"]?.text ?? attempt
        return try SignIn(json)
    }

    private func start(_ id: String?, _ ask: @escaping @MainActor (SignInDesk, Int) async throws -> SignIn) {
        run += 1
        let run = run, left = leaving
        busy = true
        show(.preparing)
        starting = Task {
            // One left behind is cancelled first: the server would refuse this one, or end it with the other.
            await left.value
            guard self.run == run else { return }
            // The attempt before this one stays until there is another: leaving still has it to cancel.
            if id != self.id { attempt = nil }
            self.id = id
            codeInDoubt = false
            no = nil
            do {
                let signIn = try await ask(self, run)
                guard self.run == run else { return }
                busy = false
                take(signIn)
                Task { await follow(run, signIn.attempt) }
            } catch {
                guard self.run == run else { return }
                busy = false
                show(maybe(error) ? .maybeStarted : .refused(words(error)))
            }
        }
    }

    /// The code the page gave. Once, unless it never got there: the attempt ends with it.
    public func finish(_ typed: String) {
        let code = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !finishing, let id, let attempt, case .waiting(_, userCode: nil) = step, !code.isEmpty, code.utf16.count <= SIGN_IN_CODE else { return }
        let run = run
        finishing = true
        notArrived = false
        codes += 1
        no = nil
        Task {
            do {
                let signed = try await line.request("finishAiAccount", ["id": .string(id), "attempt": .string(attempt), "code": .string(code)])
                if self.run == run { show(.connected(plan: signed?["plan"]?.text)) }
            } catch {
                guard self.run == run else { return }
                // A second one is refused while the first is being checked: the readings say which it was.
                if refused(error) { no = words(error) }
                if refused(error), !codeInDoubt { return show(.failed(.refused, said: no)) }
                unanswered = true
                codeInDoubt = true
            }
        }
    }

    /// The person closed it, or went back. Its task ends when the server has let it go.
    @discardableResult
    public func leave() -> Task<Void, Never> {
        let over = step == .idle || { if case .connected = step { true } else { false } }()
        let starting = starting
        run += 1
        busy = false
        doubted = nil
        show(.idle)
        guard !over else { return leaving }
        leaving = Task {
            await starting?.value
            guard let id, let attempt else { return self.id = nil }
            self.id = nil
            self.attempt = nil
            // Without an answer, the server ends it by itself after ten minutes.
            _ = try? await line.request("cancelAiAccount", ["id": .string(id), "attempt": .string(attempt)])
        }
        return leaving
    }

    private func show(_ step: SignInStep) {
        self.step = step
        finishing = false
        unanswered = false
        notArrived = false
    }

    private func take(_ s: SignIn) {
        switch s.state {
        case .preparing: show(.preparing)
        case .done: show(.connected(plan: nil))
        case .failed(let reason): show(.failed(reason, said: reason == .refused ? no : nil))
        case .waiting(let url, let userCode, let checking):
            // With no word of it, still being checked and never got there read the same.
            if unanswered && checking != false { return }
            if unanswered, let no { return show(.failed(.refused, said: no)) }
            let again = unanswered || notArrived
            show(.waiting(url: url, userCode: userCode))
            // One that got there after all is waited for, as if it had never been asked for again.
            if checking == true { (finishing, unanswered, codeInDoubt) = (true, true, true) } else { notArrived = again }
        }
    }

    private func open(_ run: Int) -> Bool {
        guard self.run == run else { return false }
        if case .waiting = step { return true }
        return step == .preparing
    }

    /// Where it stands, read again while it can change on its own.
    private func follow(_ run: Int, _ attempt: String) async {
        while open(run) {
            try? await Task.sleep(for: every)
            // While a code is being checked, its own answer says how it ended.
            guard open(run), let id, !finishing || unanswered else { continue }
            let now: SignIn?, sent = codes
            do {
                let said = try await line.request("aiAccountSignIn", ["id": .string(id), "attempt": .string(attempt)])
                now = said == nil || said == .null ? nil : try SignIn(said)
            } catch { continue } // The next reading may get there: the page is open in the browser, and the app was asleep.
            // One asked for before the last code went up says nothing of it.
            guard open(run), sent == codes, !finishing || unanswered else { continue }
            if let now { take(now) } else { show(codeInDoubt ? .inDoubt : .failed(.expired, said: nil)) }
        }
    }
}
