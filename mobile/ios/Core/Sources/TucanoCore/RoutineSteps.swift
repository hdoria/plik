import Foundation
import Observation

/// One thing a routine's run did (src/shared/routine-steps.ts): its kinds, when and how it went, never of what.
public struct RoutineStep: Decodable, Equatable, Sendable {
    public let at: Double
    public let what: String // start, work, approval or end
    public let kinds: [String]
    public let state: String? // how it went. Nil: the server doesn't know, or it isn't this person's to know

    enum K: String, CodingKey { case at, what, kinds, state }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        at = try c.decode(Double.self, forKey: .at)
        what = c.value(.what, "")
        kinds = c.value(.kinds, [])
        state = c.maybe(.state)
    }

    /// Something there went wrong.
    public var wentWrong: Bool { ["failed", "partly", "interrupted"].contains(state) }

    public struct Said: Equatable, Sendable {
        public let title: String
        public let went: String?
    }

    /// What happened, and how it went, in the page's words (RoutineSteps.tsx). A server newer than this app may say a word it
    /// doesn't know: it says what it knows, and no more.
    public var said: Said {
        let other = String(localized: "Outra etapa", bundle: Words.bundle)
        switch what {
        case "start":
            return Said(title: state == "waiting" ? String(localized: "Esperando a vez", bundle: Words.bundle) : String(localized: "Começou", bundle: Words.bundle), went: nil)
        case "work":
            return Said(title: kinds.isEmpty ? other : kinds.map { Self.kind($0) ?? other }.joined(separator: " · "), went: round)
        case "approval":
            return Said(title: String(localized: "Pedido de aprovação", bundle: Words.bundle), went: state == nil ? String(localized: "Para quem salvou a rotina", bundle: Words.bundle) : decision)
        case "end": return Said(title: end ?? other, went: nil)
        default: return Said(title: other, went: nil)
        }
    }

    private static func kind(_ kind: String) -> String? {
        switch kind {
        case "wiki": String(localized: "Wiki", bundle: Words.bundle)
        case "documents": String(localized: "Documentos", bundle: Words.bundle)
        case "skills": String(localized: "Skills", bundle: Words.bundle)
        case "memories": String(localized: "Memórias", bundle: Words.bundle)
        case "threads": String(localized: "Threads anteriores", bundle: Words.bundle)
        case "file": String(localized: "Arquivo", bundle: Words.bundle)
        case "computer": String(localized: "Código", bundle: Words.bundle)
        case "web": String(localized: "Página da web", bundle: Words.bundle)
        case "search": String(localized: "Pesquisa na web", bundle: Words.bundle)
        case "service": String(localized: "Serviço conectado", bundle: Words.bundle)
        default: nil
        }
    }

    private var round: String? {
        switch state {
        case "done": String(localized: "Concluída", bundle: Words.bundle)
        case "partly": String(localized: "Veio só uma parte", bundle: Words.bundle)
        case "failed": String(localized: "Não deu certo", bundle: Words.bundle)
        case "working": String(localized: "Em andamento", bundle: Words.bundle)
        case "stopped": String(localized: "Parada", bundle: Words.bundle)
        default: nil
        }
    }

    private var decision: String? {
        switch state {
        case "waiting": String(localized: "Esperando você", bundle: Words.bundle)
        case "approved": String(localized: "Aprovado", bundle: Words.bundle)
        case "refused": String(localized: "Recusado", bundle: Words.bundle)
        case "closed": String(localized: "Encerrado", bundle: Words.bundle)
        default: nil
        }
    }

    private var end: String? {
        switch state {
        case "answered": String(localized: "Respondeu", bundle: Words.bundle)
        case "quiet": String(localized: "Sem novidade", bundle: Words.bundle)
        case "failed": String(localized: "Não terminou", bundle: Words.bundle)
        case "interrupted": String(localized: "Interrompida", bundle: Words.bundle)
        case "stopped": String(localized: "Parada", bundle: Words.bundle)
        default: nil
        }
    }
}

/// What one run of a routine did, as whoever reads the conversation may follow it.
public struct RoutineSteps: Decodable, Equatable, Sendable {
    public let going: Bool // something may still come
    public let recorded: Bool // false: it ran before the server kept its steps, so that none is listed doesn't say that there was none
    public let steps: [RoutineStep]

    enum K: String, CodingKey { case going, recorded, steps }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        going = c.value(.going, false)
        recorded = c.value(.recorded, true)
        steps = try c.decode([RoutineStep].self, forKey: .steps)
    }

    /// What to say of a run over that lists nothing it looked up.
    public var empty: String? {
        if going || steps.contains(where: { $0.what == "work" }) { return nil }
        return recorded
            ? String(localized: "Esta execução não precisou consultar nada.", bundle: Words.bundle)
            : String(localized: "Sem etapas registradas: esta execução é de antes de elas serem guardadas.", bundle: Words.bundle)
    }
}

@MainActor
public protocol StepsServer: AnyObject {
    var routines: [Routine] { get }
    var servesSteps: Bool { get }
    /// The line is open. When it opens again, the Store has every shelf on screen `load`.
    var isLive: Bool { get }
    /// The app is in front of whoever uses it.
    var inSight: Bool { get }
    @discardableResult
    func request(_ method: String, _ params: [String: JSON]) async throws -> JSON?
}

public extension StepsServer {
    /// The routine whose run answers this message, where the server tells its steps and only while this person sees it.
    func steps(of message: Message) -> Routine? {
        guard servesSteps, !message.deleted, case .routine(let id) = message.author else { return nil }
        return routines.first { $0.id == id }
    }
}

/// The steps of the run whose list is open: read when it opens, when the server says that something it depends on changed,
/// and now and then while the run goes on. Kept only while the list is open, never on the phone's disk.
@MainActor @Observable
public final class StepsShelf {
    /// Nil until an answer comes, and while what was read may no longer be this person's to see.
    public private(set) var told: RoutineSteps?
    /// The last read didn't come, or was refused: nothing is known of the run now.
    public private(set) var failed = false
    private let server: any StepsServer
    @ObservationIgnored private let run: Message
    @ObservationIgnored private var mine: [String] = [] // what whoever the run is for last heard of it
    @ObservationIgnored private var reads = Reread()
    @ObservationIgnored private var opening = 0 // the reads from before the last load or sign-out don't count
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private var resting: Task<Void, Never>? // until a lost read goes again, or a run that goes on is asked about again
    @ObservationIgnored private let rest: @MainActor (Duration) async throws -> Void

    /// What to wait before a read that the network lost goes again: the page's (read-again.ts). After the last one, it failed.
    static let again: [Duration] = [.seconds(1), .seconds(3), .seconds(9)]
    /// How often a run that goes on is asked about again. Only whoever it is for hears of each step as it comes.
    static let follow: Duration = .seconds(10)

    public init(_ server: any StepsServer, _ run: Message, rest: @escaping @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.server = server
        self.run = run
        self.rest = rest
    }

    /// In this person's list.
    private var routine: Routine? { server.steps(of: run) }

    /// Read from now on, without waiting for a read from before: it opened, the line came back, or someone tries again.
    /// A read is shared, so a list that goes away doesn't stop it.
    public func load() async {
        stop()
        // They may have lost it while the line was down.
        if failed || routine == nil { told = nil }
        failed = false
        again()
        await reading?.value
    }

    /// The list closed: nothing more is asked, and an answer still on its way changes nothing.
    public func stop() {
        opening += 1
        reads = Reread()
        resting?.cancel()
    }

    /// This phone was signed out: nothing read stays, nor comes in with an answer still on its way.
    public func forget() {
        stop()
        told = nil
        failed = false
    }

    /// The server's news. `before`: the conversation it brings, as it was here. Goes before the Store takes it in.
    public func heard(_ e: Event, before: Conversation?) {
        let routine = routine
        switch e {
        case .people, .agentAccess: withdraw()
        // This comes with every message and every read: only a change of who reads it counts.
        case .conversation(let c): if c.id == run.conversationId, before?.audienceLike(c) != true { withdraw() }
        case .conversationRemoved(let id): if id == run.conversationId { withdraw() }
        case .routineRemoved(let id): if id == routine?.id { withdraw() }
        case .agent(let a): if a.id == routine?.agentId { if a.archived || a.deleted { withdraw() } else { again() } }
        case .routine(let r): if r.id == routine?.id { again() }
        case .routinesChanged: again()
        // Its answer, or the word that it found nothing new.
        case .message(let m): if m.conversationId == run.conversationId, m.threadId == run.id { again() }
        case .messageChanged(let m): if m.id == run.id { again() }
        case .agentReplies(let conversationId, let replies):
            guard conversationId == run.conversationId else { return }
            let now = replies.filter { $0.requestId == run.id }.map { "\($0.id) \($0.status) \($0.work?.current ?? "") \($0.proposal?.status ?? "")" }
            if now != mine {
                mine = now
                again()
            }
        default: break
        }
    }

    /// This person may no longer see it: what was read goes at once, and the server says what is left.
    private func withdraw() {
        told = nil
        failed = false
        again()
    }

    private func again() {
        guard server.servesSteps, reads.ask() else { return }
        start(lost: 0)
    }

    /// `lost`: how many reads the network lost in a row before this one.
    private func start(lost: Int) {
        resting?.cancel()
        let opening = opening // taken now: the read starts later, and by then this may be over
        reading = Task { await read(opening, lost: lost) }
    }

    private func read(_ mine: Int, lost: Int) async {
        guard mine == opening else { return }
        var found: RoutineSteps?
        var silent = false
        do {
            let answer = try await server.request("routineSteps", ["requestId": .string(run.id)])
            found = try answer?.decode(RoutineSteps.self)
        } catch { silent = unanswered(error) }
        guard mine == opening else { return }
        // News came meanwhile: this answer may be from before it.
        if reads.ended().again {
            if reads.ask() { await read(mine, lost: 0) }
            return
        }
        if silent, goesAgain(lost) { return }
        told = found
        failed = found == nil
        if found?.going == true { wait(Self.follow) { $0.followed() } }
    }

    private func wait(_ time: Duration, then: @escaping @MainActor (StepsShelf) -> Void) {
        resting = Task { [weak self, rest] in
            do { try await rest(time) } catch { return }
            guard !Task.isCancelled, let self else { return }
            then(self)
        }
    }

    /// One question for each answer: the next waits for the last, and for the app to be in sight.
    private func followed() {
        guard server.isLive else { return }
        if server.inSight { again() } else { wait(Self.follow) { $0.followed() } }
    }

    /// After a read the network lost: whether another comes by itself. Meanwhile what was said stays, as on the page.
    private func goesAgain(_ lost: Int) -> Bool {
        guard server.isLive else { return true }
        guard lost < Self.again.count, routine != nil else { return false }
        wait(Self.again[lost]) { $0.askAgain(lost + 1) }
        return true
    }

    private func askAgain(_ lost: Int) {
        guard server.isLive else { return }
        guard routine != nil else {
            told = nil
            failed = true
            return
        }
        if reads.ask() { start(lost: lost) }
    }
}
