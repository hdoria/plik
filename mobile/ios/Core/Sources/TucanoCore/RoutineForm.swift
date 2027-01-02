import Foundation

/// What the form of a routine holds, with the days and the time on the phone's clock.
public struct RoutineFields: Hashable, Sendable, Codable {
    public var name = ""
    public var agentId = ""
    public var place = "dm" // a channel's id, or "dm"
    public var prompt = ""
    public var model: String? // nil: its agent's
    public var enabled = true
    public var once = false
    public var time = 9 * 60 // minutes since midnight
    public var days: Set<Int> = [1, 2, 3, 4, 5]
    public init() {}
}

/// What is picked in the form, of all that the routine's sources depend on: who does it, and where it posts.
public struct RoutineChoice: Equatable, Sendable {
    public let agentId: String
    public let conversationId: String? // nil: a direct conversation that isn't the saved one, known only when it is saved
}

/// In minutes from UTC. `savedID`: of the routine whose save told it, which the server has already.
public struct ServerClock: Hashable, Sendable {
    public let offset: Int
    public var savedID: String?
}

/// The form of a routine, new or `existing`, and all it sends up. The server keeps the days and the time on its own
/// clock and never says which: `phoneOffset` is this phone's, in minutes from UTC. `start`: the fields as it opened
/// (`opened`), nil until it did. (RoutineForm.ts)
public struct RoutineForm: Sendable {
    public let existing: Routine?
    private let start: RoutineFields?
    let phoneOffset: Int

    public init(_ existing: Routine?, start: RoutineFields?, phoneOffset: Int = TimeZone.current.secondsFromGMT() / 60) {
        self.existing = existing
        self.start = start
        self.phoneOffset = phoneOffset
    }

    /// As it opens. `routines`: any of them may tell the server's clock.
    public func opened(firstAgent: String?, isChannel: (String) -> Bool, routines: [Routine]) -> RoutineFields {
        var f = RoutineFields()
        f.agentId = firstAgent ?? ""
        guard let r = existing else { return f }
        (f.name, f.agentId, f.prompt, f.enabled) = (r.name, r.agentId, r.prompt, r.enabled)
        f.model = r.model
        if isChannel(r.conversationId) { f.place = r.conversationId }
        if let s = schedule {
            if case .array(let d)? = s["days"] { f.days = Set(d.compactMap { if case .number(let n) = $0 { Int(n) } else { nil } }) }
            if let t = s["time"]?.plain, let m = RoutineClock.minutes(t) {
                (f.days, f.time) = RoutineClock.shift(days: f.days, minutes: m, by: phoneOffset - (knownOffset(routines) ?? phoneOffset))
            }
            f.once = s["once"] == .bool(true)
        }
        return f
    }

    private var schedule: [String: JSON]? { if case .object(let s)? = existing?.schedule { s } else { nil } }

    /// A single weekly time can't stand for a calendar date, a monthly run or several times a day, nor for what isn't a time (a trigger): those stay as they are.
    public var keepsSchedule: Bool {
        existing?.trigger != nil || ["date", "monthDay", "times"].contains { schedule?[$0] != nil }
    }

    /// When a schedule that stays as it is runs next. Nil while the routine is off, and until one turned on here is saved: only the server says when.
    public func nextRun(_ f: RoutineFields) -> Double? {
        guard f.enabled, let r = existing, r.enabled else { return nil }
        return r.nextAt
    }

    /// The routine's own schedule goes back just as it came: the form doesn't change it, or nobody touched it there. Made
    /// again from the fields, it could come out another one, and another time turns on again a routine that ran its only one.
    private func keeps(_ f: RoutineFields) -> Bool {
        if keepsSchedule { return true }
        guard existing?.schedule != nil, let start else { return false }
        return (f.time, f.once, f.days) == (start.time, start.once, start.days)
    }

    public func canSave(_ f: RoutineFields) -> Bool {
        !f.name.trimmingCharacters(in: .whitespaces).isEmpty && !f.agentId.isEmpty && !f.prompt.trimmingCharacters(in: .whitespaces).isEmpty
            && (keepsSchedule || !f.days.isEmpty)
    }

    /// Where it posts, or nil for this person's direct conversation with its agent. Its own direct conversation stays: an
    /// admin who changes someone else's routine doesn't move it to theirs.
    public func conversation(_ f: RoutineFields, isChannel: (String) -> Bool) -> String? {
        guard f.place == "dm" else { return f.place }
        guard let r = existing, r.agentId == f.agentId, !isChannel(r.conversationId) else { return nil }
        return r.conversationId
    }

    public func chosen(_ f: RoutineFields, isChannel: (String) -> Bool) -> RoutineChoice {
        RoutineChoice(agentId: f.agentId, conversationId: conversation(f, isChannel: isChannel))
    }

    /// The server's clock, for a save to go by, taken before it goes. With no routine to say it, it is taken for the
    /// phone's, and `moved` tells from the answer when it isn't.
    public func clock(_ routines: [Routine]) -> ServerClock { ServerClock(offset: knownOffset(routines) ?? phoneOffset) }

    /// Read from a routine's next run: this one's, else any other's. Nil when none says.
    private func knownOffset(_ routines: [Routine]) -> Int? {
        for r in [existing].compactMap({ $0 }) + routines where r.enabled && r.trigger == nil {
            if case .object(let s)? = r.schedule, s["times"] == nil, let t = s["time"]?.plain, let at = r.nextAt,
               let offset = RoutineClock.serverOffset(time: t, nextAt: at) { return offset }
        }
        return nil
    }

    /// The routine that saveRoutine takes. A change also says whether it was on, and its times, as the form opened, on the
    /// server's own clock: one that ran its only time since, or that someone turned off, then stays off.
    public func routine(_ f: RoutineFields, in conversationId: String, by clock: ServerClock) -> [String: JSON] {
        var r: [String: JSON] = [
            "name": .string(f.name.trimmingCharacters(in: .whitespaces)), "agentId": .string(f.agentId), "conversationId": .string(conversationId),
            "prompt": .string(f.prompt), "enabled": .bool(f.enabled),
        ]
        r["id"] = (clock.savedID ?? existing?.id).map(JSON.string)
        // Left out while it is the one it opened with, so that another one saved meanwhile stays. Of a routine this form
        // already made it always goes, and RoutineDesk takes out what didn't change since.
        if f.model != existing?.model || clock.savedID != nil { r["model"] = f.model.map(JSON.string) ?? JSON.null }
        r["trigger"] = existing?.trigger
        r["wasEnabled"] = (existing?.enabled).map(JSON.bool)
        r["wasSchedule"] = existing?.schedule
        if keeps(f) {
            r["schedule"] = existing?.schedule
        } else {
            // The days and the time as they were picked, on the server's clock.
            let there = RoutineClock.shift(days: f.days, minutes: f.time, by: clock.offset - phoneOffset)
            var s: [String: JSON] = ["days": .array(there.days.sorted().map { .number(Double($0)) }), "time": .string(RoutineClock.time(there.minutes))]
            if f.once { s["once"] = .bool(true) }
            r["schedule"] = .object(s)
        }
        return r
    }

    /// The answer of a save tells another clock than the one its time went by: it goes once more by this one, for it to run
    /// when it was picked here.
    public func moved(_ answer: JSON?, by clock: ServerClock, _ f: RoutineFields) -> ServerClock? {
        guard !keeps(f), case .object(let back)? = answer, let id = back["id"]?.plain,
              case .object(let s)? = back["schedule"], let time = s["time"]?.plain, case .number(let at)? = back["nextAt"],
              let offset = RoutineClock.serverOffset(time: time, nextAt: at), offset != clock.offset else { return nil }
        return ServerClock(offset: offset, savedID: id)
    }
}

extension Routine {
    /// Turned on or off, as saveRoutine takes it: whole.
    public func turned(_ on: Bool) -> [String: JSON] {
        var r: [String: JSON] = [
            "id": .string(id), "name": .string(name), "agentId": .string(agentId),
            "conversationId": .string(conversationId), "prompt": .string(prompt), "enabled": .bool(on),
        ]
        r["schedule"] = schedule
        r["trigger"] = trigger
        return r
    }
}
