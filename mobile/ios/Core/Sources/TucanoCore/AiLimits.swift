import Foundation
import Observation

// The month's limit on AI use of one agent or of one person (docs/postgres-reports.md#monthly-limit), as the
// page shows it (AiLimitOf.tsx, AiLimit.tsx). The server decides again on every call. (AiLimits.ts on Android)

public struct LimitWhose: Hashable, Sendable {
    public enum Kind: String, Sendable { case agent, person }

    public let of: Kind
    public let id: String
    public init(_ of: Kind, _ id: String) { self.of = of; self.id = id }
}

/// An answer that doesn't say the limit can't be read: it isn't one that says there is none.
public struct MonthlyLimit: Decodable, Hashable, Sendable {
    /// The most a limit takes, and what the shortest call takes more than: with less left, none is sent (src/shared/ai-limit.ts).
    public static let most = 1_000_000_000_000.0, leastRoom = 5120.0

    /// In tokens. nil: no limit. Zero stops every call.
    public fileprivate(set) var limit: Double?
    /// What counts toward it so far this month, with or without a limit.
    public let used: Double
    /// The part of `used` that is only room: of calls in progress, and of those that ended without a count.
    public let held: Double

    enum K: String, CodingKey { case limit, used, held }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        limit = try c.decode(Double?.self, forKey: .limit)
        used = try c.decode(Double.self, forKey: .used)
        held = try c.decode(Double.self, forKey: .held)
    }
    public init(limit: Double?, used: Double, held: Double) { self.limit = limit; self.used = used; self.held = held }

    /// No other call fits.
    public var full: Bool { limit.map { $0 - used < Self.leastRoom } ?? false }

    /// How much of it is gone, never 100 while there is still some left. nil: there is no limit to be part of.
    public var percent: Int? { limit.map { used >= $0 || $0 <= 0 ? 100 : Int(max(0, used) / $0 * 100) } }

    public var left: Double? { limit.map { max(0, $0 - used) } }

    /// The number written in the field. nil: not one the server takes, which wants it whole and from zero to the most.
    public static func written(_ text: String) -> Double? {
        let digits = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !digits.isEmpty, digits.utf8.allSatisfy({ (48...57).contains($0) }), let asked = Double(digits), asked <= most else { return nil }
        return asked
    }
}

/// What came of a change, as a computer's (Computers.swift). Busy: it wasn't sent. Stale: the person signed out meanwhile, and there is no one to tell.
public enum LimitChange: Sendable { case done, busy, stale, failed(any Error) }

/// Who asks the server, and for whom (the Store).
@MainActor public protocol LimitLine: ComputerLine {
    var you: String? { get }
}

/// The limits on the screens now, as the server last said each, and the changes to them.
@MainActor @Observable
public final class AiLimitBook {
    /// One limit on some screen.
    @MainActor @Observable
    fileprivate final class Open {
        let whose: LimitWhose
        var said: MonthlyLimit?
        var lost = false
        @ObservationIgnored var screens = 0
        /// Which reading is here: each that comes has the next number.
        @ObservationIgnored var came = 0
        @ObservationIgnored var reads = Reread()
        @ObservationIgnored var reading: Task<Void, Never>?
        init(_ whose: LimitWhose) { self.whose = whose }
    }

    private var open: [LimitWhose: Open] = [:]
    /// The changes on their way, by whose limit it is.
    private var saving: Set<LimitWhose> = []
    /// Goes up when the person signs out: an answer asked before is no one's.
    @ObservationIgnored private var session = 0
    @ObservationIgnored private var readings = 0
    @ObservationIgnored private weak var line: (any LimitLine)?

    public init(_ line: any LimitLine) { self.line = line }

    /// Theirs, and anyone's for who runs the installation. The page of an older server has neither method.
    public func reads(_ whose: LimitWhose) -> Bool {
        guard let line, let you = line.you, line.serves("aiLimitOf") else { return false }
        return line.isAdmin || whose == LimitWhose(.person, you)
    }

    public var changes: Bool {
        guard let line, line.you != nil else { return false }
        return line.isAdmin && line.serves("aiLimitOf", "setAiLimitOf")
    }

    /// nil until the server says, and for whoever may not read it now.
    public func view(_ whose: LimitWhose) -> MonthlyLimit? { reads(whose) ? open[whose]?.said : nil }

    /// The last reading failed: what was said before stays, unless the server said no to it.
    public func lost(_ whose: LimitWhose) -> Bool { reads(whose) && open[whose]?.lost == true }

    /// A change to it is on its way.
    public func holds(_ whose: LimitWhose) -> Bool { saving.contains(whose) }

    /// A screen shows it, until it calls `hide`.
    public func show(_ whose: LimitWhose) {
        let its = open[whose] ?? Open(whose)
        open[whose] = its
        its.screens += 1
        ask(its)
    }

    /// Out of every screen, nothing of it stays.
    public func hide(_ whose: LimitWhose) {
        guard let its = open[whose] else { return }
        its.screens -= 1
        if its.screens <= 0 { open[whose] = nil }
    }

    /// Again, by hand. It ends when what is here is from after it was asked for.
    public func read(_ whose: LimitWhose) async {
        guard let its = open[whose] else { return }
        ask(its)
        await its.reading?.value
    }

    /// The server says that something changed, and no more than that.
    public func news() { for its in open.values { ask(its) } }

    /// Who may read them may have changed (a snapshot came, or the people did): an answer from before doesn't count.
    public func doubt() {
        for its in open.values {
            its.reads.told()
            if !reads(its.whose) { (its.said, its.lost) = (nil, false) }
        }
        news()
    }

    /// Signed out: nothing stays, nor what is still on its way.
    public func left() {
        session += 1
        saving = []
        for its in open.values {
            (its.said, its.lost) = (nil, false)
            its.reads = Reread()
            its.reading = nil
        }
    }

    /// nil takes the limit away. One change at a time for each.
    public func set(_ whose: LimitWhose, _ tokens: Double?) async -> LimitChange {
        guard let line, changes, !saving.contains(whose) else { return .busy }
        let asked = session, since = open[whose]?.came
        saving.insert(whose)
        var end = LimitChange.done
        do {
            _ = try await line.request("setAiLimitOf", ["of": .string(whose.of.rawValue), "id": .string(whose.id), "tokens": tokens.map(JSON.number) ?? .null])
            if asked == session, var now = open[whose]?.said {
                now.limit = tokens
                await settle(whose, since, now)
            }
        } catch {
            end = .failed(error)
            // It may have been done: what the server has now says so.
            if asked == session, !refused(error), await has(whose, tokens) { end = .done }
        }
        guard asked == session else { return .stale }
        saving.remove(whose)
        if case .failed = end, let its = open[whose] { ask(its) }
        return end
    }

    private func has(_ whose: LimitWhose, _ tokens: Double?) async -> Bool {
        let asked = session, since = open[whose]?.came
        guard let now = try? await fetch(whose), asked == session else { return false }
        await settle(whose, since, now)
        return now.limit == tokens
    }

    /// Known now, whatever a reading asked before it says. A reading that came `since` this was asked may be of a newer limit:
    /// it stays, and the server is asked again which one it has.
    private func settle(_ whose: LimitWhose, _ since: Int?, _ now: MonthlyLimit) async {
        guard let its = open[whose], its.said != nil else { return }
        its.reads.told()
        if its.came == since { its.said = now } else { await read(whose) }
    }

    private func ask(_ its: Open) {
        guard reads(its.whose), its.reads.ask() else { return }
        let asked = session
        its.reading = Task { await take(its, asked) }
    }

    private func take(_ its: Open, _ asked: Int) async {
        while asked == session {
            let answer: Result<MonthlyLimit, any Error>
            do { answer = .success(try await fetch(its.whose)) } catch { answer = .failure(error) }
            guard asked == session else { return }
            let (keep, again) = its.reads.ended()
            if keep {
                switch answer {
                case .success(let found):
                    (its.said, its.lost) = (found, false)
                    readings += 1
                    its.came = readings
                case .failure(let error):
                    if refused(error) { its.said = nil }
                    its.lost = true
                }
            }
            guard again, reads(its.whose), its.reads.ask() else { return }
        }
    }

    private func fetch(_ whose: LimitWhose) async throws -> MonthlyLimit {
        let answer = try await line?.request("aiLimitOf", ["of": .string(whose.of.rawValue), "id": .string(whose.id)])
        return try ((answer ?? nil) ?? .null).decode(MonthlyLimit.self)
    }
}
