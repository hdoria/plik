import Foundation
import Observation

/// How a piece of work is going. One a newer server adds is left out, and never shown as another.
public enum DayState: String, Decodable, Sendable { case done, failed, queued, stopped, working }
public enum DayPart: String, CaseIterable, Sendable { case asked, ended, cards }

/// One piece of work (src/shared/day-work.ts): the message that asked for it, however many agents and attempts it took.
public struct DayRequest: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let state: DayState
    public let agents: [String]
    public let at: Double
    public let conversationId: String
    public let messageId: String // where it opens: the answer, once there is one, or what was asked
    public let routine: Bool

    enum K: String, CodingKey { case id, title, state, agents, at, conversationId, messageId, kind }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        id = try c.decode(String.self, forKey: .id)
        title = c.value(.title, "")
        state = try c.decode(DayState.self, forKey: .state)
        agents = c.value(.agents, [])
        at = c.value(.at, 0)
        conversationId = try c.decode(String.self, forKey: .conversationId)
        messageId = c.maybe(.messageId) ?? id
        routine = c.value(.kind, "") == "routine"
    }
}

/// A card on a team's board that is on this person and being done.
public struct DayCard: Decodable, Identifiable, Equatable, Sendable {
    public struct Team: Decodable, Equatable, Sendable { public let id, name: String }
    public let id: String
    public let title: String
    public let team: Team
}

public struct DayGroup<Item: Decodable & Equatable & Sendable>: Decodable, Equatable, Sendable {
    public var items: [Item]
    public var more: Bool // there are others past these

    enum K: String, CodingKey { case items, more }
    /// Without the lines that can't be read: those count as others, and never as nothing.
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        let all = try c.decode([JSON].self, forKey: .items)
        items = all.compactMap { try? $0.decode(Item.self) }
        more = c.value(.more, false) || items.count < all.count
    }
}

public struct DayWork: Decodable, Equatable, Sendable {
    public var underway: DayGroup<DayRequest>
    public var cards: DayGroup<DayCard>
    public var today: DayGroup<DayRequest>
    public var earlier: DayGroup<DayRequest> // of the days before today, newest first
    public let missing: Set<DayPart> // what the server couldn't read
    public let refreshInMs: Double // how long until today is over, by the server's clock

    enum K: String, CodingKey { case underway, cards, today, earlier, missing, refreshInMs }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        underway = try c.decode(DayGroup<DayRequest>.self, forKey: .underway)
        cards = try c.decode(DayGroup<DayCard>.self, forKey: .cards)
        today = try c.decode(DayGroup<DayRequest>.self, forKey: .today)
        earlier = try c.decode(DayGroup<DayRequest>.self, forKey: .earlier)
        missing = Set(c.value(.missing, [String]()).compactMap(DayPart.init))
        refreshInMs = c.value(.refreshInMs, 0)
    }

    /// What only the server can say is still theirs goes: the cards of a team's board, and that a group has others. This
    /// phone knows by itself which conversations and agents are theirs, and lets go of the lines of the others (TodayDay.swift).
    func withoutTeams() -> DayWork {
        var day = self
        day.cards.items = []
        (day.cards.more, day.underway.more, day.today.more, day.earlier.more) = (false, false, false, false)
        return day
    }

    /// The parts a read missed stay as they were last read, still named as missing.
    func keeping(_ had: DayWork?) -> DayWork {
        guard let had else { return self }
        var day = self
        if missing.contains(.asked) { day.underway = had.underway }
        if missing.contains(.cards) { day.cards = had.cards }
        if missing.contains(.ended) { (day.today, day.earlier) = (had.today, had.earlier) }
        return day
    }
}

@MainActor
public protocol DayServer: AnyObject {
    var servesDay: Bool { get }
    /// The line is open. When it opens again, the Store has the shelf `load`.
    var isLive: Bool { get }
    @discardableResult
    func request(_ method: String, _ params: [String: JSON]) async throws -> JSON?
}

/// This person's day, read while a screen shows it and never kept on the phone's disk. One read at a time, and never two
/// closer than `apart` unless they ask. After a change of access the cards go at once, and the rest goes too unless the
/// next read says it again.
/// (DayWork.ts)
@MainActor @Observable
public final class DayShelf {
    public private(set) var day: DayWork? // nil until an answer comes
    public private(set) var lost = 0 // how many reads failed since one came whole
    /// What they may see changed since `day` was read: the cards are out of it until the next one comes.
    public private(set) var unsure = false

    /// Work changes at every step of an agent: this long between two reads.
    static let apart = Duration.seconds(3)
    /// A read that failed is made again after this, twice as long each time.
    static let again = Duration.seconds(5)
    static let againMost = Duration.seconds(60)

    private enum News { case access, changed }

    @ObservationIgnored private weak var server: (any DayServer)?
    @ObservationIgnored private let clock: @MainActor () -> Duration // only goes forward
    @ObservationIgnored private let rest: @MainActor (Duration) async throws -> Void
    @ObservationIgnored private var inSight = false
    @ObservationIgnored private var waiting = ""
    @ObservationIgnored private var visit = 0 // the read on its way; another number when its answer says nothing any more
    @ObservationIgnored private var reading = false
    @ObservationIgnored private var newsMeanwhile = false
    @ObservationIgnored private var asked: Duration?
    @ObservationIgnored private var due: Duration?
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private var turn: Task<Void, Never>?

    public init(
        clock: @escaping @MainActor () -> Duration = DayShelf.uptime,
        rest: @escaping @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) {
        self.clock = clock
        self.rest = rest
    }

    private static let start = ContinuousClock.now
    public static func uptime() -> Duration { start.duration(to: .now) }

    public func serve(_ server: any DayServer) { self.server = server }

    /// Whether the screen that shows it is in sight. Said again, it changes nothing.
    public func shown(_ now: Bool) {
        guard now != inSight else { return }
        inSight = now
        // What was heard with no screen in sight has already counted.
        if now { take(.changed) } else { stop() }
    }

    /// The line opened: access may have changed while it was down.
    public func load() { take(.access) }

    /// They ask for it.
    public func retry() { read() }

    /// This phone was signed out: nothing read stays, nor comes in with an answer still on its way.
    public func forget() {
        stop()
        day = nil
        lost = 0
        waiting = ""
    }

    /// The server's news. `before`: the conversation it brings, as it was here. Goes before the Store takes it in.
    public func heard(_ e: Event, before: Conversation?) {
        if let news = Self.news(e, before) { take(news) }
    }

    /// What waits on a decision of theirs. Decided, here or elsewhere, or out of time, it is work of the day again.
    public func waits(_ waiting: String) {
        guard waiting != self.waiting else { return }
        self.waiting = waiting
        soon()
    }

    /// What an event is to the day, as on the page (heardForDay in src/renderer/src/day-work.ts). nil: nothing.
    private static func news(_ e: Event, _ before: Conversation?) -> News? {
        switch e {
        case .people, .agentAccess, .conversationRemoved: .access
        case .agent, .agentReplies, .messageChanged, .messagesRemoved, .routine, .routineRemoved, .routinesChanged: .changed
        // This comes with every message and every read: only a change of who reads it counts.
        case .conversation(let c): before?.audienceLike(c) == true ? nil : .changed
        // What a person says is no work of an agent's.
        case .message(let m): switch m.author { case .agent, .routine: .changed; default: nil }
        case .other("agent_removed"): .access
        case .other("team_board"): .changed
        default: nil
        }
    }

    private func take(_ news: News) {
        if news == .access {
            // What is on its way may be from before it, and is never shown.
            unsure = true
            visit += 1
            reading = false
            day = day?.withoutTeams()
        }
        soon()
    }

    /// Nothing more is asked, and an answer still on its way changes nothing.
    private func stop() {
        visit += 1
        reading = false
        newsMeanwhile = false
        due = nil
        timer?.cancel()
        turn?.cancel()
    }

    private func soon(_ at: Duration? = nil) {
        guard inSight, server?.servesDay == true else { return }
        if reading {
            newsMeanwhile = true
            return
        }
        let now = clock()
        let at = at ?? asked.map { $0 + Self.apart } ?? now
        // News comes before a later try of what failed.
        if let due, at >= due { return }
        due = at
        timer?.cancel()
        timer = Task { [weak self, rest] in
            if at > now { do { try await rest(at - now) } catch { return } }
            guard !Task.isCancelled else { return }
            self?.read()
        }
    }

    private func read() {
        timer?.cancel()
        due = nil
        // With the line down the Store says when it is back.
        guard inSight, let server, server.servesDay, server.isLive else { return }
        if reading {
            newsMeanwhile = true
            return
        }
        visit += 1
        reading = true
        newsMeanwhile = false
        asked = clock()
        let mine = visit
        Task { [weak self] in
            // What is here stays when it fails, and the screen says that it may be old.
            let found = try? await server.request("dayWork", [:])?.decode(DayWork.self)
            self?.ended(mine, found)
        }
    }

    private func ended(_ mine: Int, _ found: DayWork?) {
        guard mine == visit else { return }
        reading = false
        let had = unsure ? nil : day
        day = found?.keeping(had) ?? had
        unsure = false
        lost = found?.missing.isEmpty == true ? 0 : lost + 1
        if let found {
            // The day is over by the server's clock, whatever this phone's says.
            turn?.cancel()
            let left = Duration.milliseconds(Int64(min(max(0, found.refreshInMs), 86_400_000)))
            turn = Task { [weak self, rest] in
                do { try await rest(left) } catch { return }
                guard !Task.isCancelled else { return }
                self?.soon()
            }
        }
        if newsMeanwhile {
            soon()
        } else if lost > 0 {
            soon(clock() + min(Self.againMost, Self.again * (1 << min(lost - 1, 4))))
        }
    }
}
