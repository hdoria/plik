import Foundation

/// Who asks the server (the Store), and says how the routines are by now, or throws.
@MainActor public protocol RoutineServer: InviteLine {
    func routinesNow() async throws -> [Routine]
}

/// The way to the server of a routine being written, in one form. A new one whose answer was lost is asked for again as it
/// was sent, and only then put right on the server's clock (`RoutineForm.moved`). (RoutineDesk.ts)
@MainActor
public final class RoutineDesk {
    /// A new routine as it went up: asked again, it goes just as it was, whatever the list says of the server's clock by then.
    private struct Sent {
        let fields: RoutineFields
        let conversationId: String
        let clock: ServerClock
        let routine: [String: JSON]
        /// Its own: the server answers a second request that has it with the routine the first one made.
        let clientId: String
    }

    /// One the server has, whose time is still to be put right, by `clock`.
    private struct Made {
        let clock: ServerClock
        /// As it went up, by the clock taken for the server's.
        let sent: [String: JSON]
        /// All that this form may have given it since, by `clock`: as it was made, and as each save with no answer had it.
        var given: [[String: JSON]]
    }

    /// New ones sent and never answered: each may be there.
    private var unanswered: [Sent] = []
    private var made: Made?
    /// A change that took a model never got its answer: the routine may have it by now.
    private var modelInDoubt = false
    private let line: any RoutineServer

    public init(_ line: any RoutineServer) { self.line = line }

    /// The routine is there, and only its time is still to be put right.
    public var saved: Bool { made != nil }

    /// Throws what the server refused, or that no answer came.
    public func save(_ form: RoutineForm, _ f: RoutineFields, in conversationId: String, _ routines: [Routine]) async throws {
        if let made {
            let now = try await reread(made)
            return try await putRight(made, form.routine(f, in: conversationId, by: made.clock), over: now)
        }
        let sent = form.existing == nil ? sending(form, f, conversationId, routines) : nil
        let again = sent.map { s in unanswered.contains { $0.clientId == s.clientId } } ?? false
        let clock = sent?.clock ?? form.clock(routines)
        let first = sent?.routine ?? form.routine(f, in: conversationId, by: clock)
        let answer: JSON?
        if let sent {
            answer = try await create(sent)
        } else {
            answer = try await change(first, f)
        }
        var now: [String: JSON] = [:]
        if case .object(let back)? = answer { now = back }
        // Someone picked another time meanwhile, on the server's own clock: it stays.
        if again, retimed(first["schedule"], now["schedule"]) { return }
        guard let right = form.moved(answer, by: clock, f) else { return }
        let mine = form.routine(f, in: conversationId, by: right)
        let new = Made(clock: right, sent: first, given: [mine])
        made = new
        try await putRight(new, mine, over: now)
    }

    /// The same new routine, sent and never answered, or this one, never sent. With other words it is another routine.
    private func sending(_ form: RoutineForm, _ f: RoutineFields, _ conversationId: String, _ routines: [Routine]) -> Sent {
        if let before = unanswered.first(where: { $0.conversationId == conversationId && tidy($0.fields) == tidy(f) }) { return before }
        let clock = form.clock(routines)
        return Sent(fields: f, conversationId: conversationId, clock: clock, routine: form.routine(f, in: conversationId, by: clock), clientId: UUID().uuidString)
    }

    /// One the server has already. Its model is left out while it is the one the form opened with, but for that doubt.
    private func change(_ routine: [String: JSON], _ f: RoutineFields) async throws -> JSON? {
        var whole = routine
        if modelInDoubt { whole["model"] = f.model.map(JSON.string) ?? JSON.null }
        do {
            return try await line.request("saveRoutine", ["routine": .object(whole)])
        } catch {
            if !refused(error), whole["model"] != nil { modelInDoubt = true }
            throw error
        }
    }

    private func create(_ sent: Sent) async throws -> JSON? {
        do {
            return try await line.request("saveRoutine", ["routine": .object(sent.routine), "clientId": .string(sent.clientId)])
        } catch {
            if !refused(error) {
                if !unanswered.contains(where: { $0.clientId == sent.clientId }) { unanswered.append(sent) }
            } else if refusedAs(error, "not-found") {
                // Made then, and deleted since: the server has said so, and the next save is of another one.
                unanswered.removeAll { $0.clientId == sent.clientId }
            }
            throw error
        }
    }

    /// How it is by now, or nil when it isn't there: someone may have changed it since. With no answer, nothing is saved over it.
    private func reread(_ one: Made) async throws -> [String: JSON]? {
        try await line.routinesNow().first { $0.id == one.clock.savedID }?.raw
    }

    /// Its time on the server's clock. Over the routine as it was `read`, only what this person wrote since it was made goes.
    private func putRight(_ one: Made, _ mine: [String: JSON], over read: [String: JSON]?) async throws {
        let now = read ?? [:]
        // Against all it may have had from here: a word put back as it was is written too, once another one may have got there.
        func wrote(_ key: String) -> Bool { one.given.contains { bare($0[key]) != bare(mine[key]) } }
        var routine = mine
        for key in ["name", "agentId", "conversationId", "prompt"] where !wrote(key) { routine[key] = now[key] ?? mine[key] }
        if !wrote("model") { routine["model"] = nil }
        // Another time than the one it was made with is right by now, or someone picked it.
        if !wrote("schedule"), retimed(one.sent["schedule"], now["schedule"]) { routine["schedule"] = now["schedule"] ?? mine["schedule"] }
        if wrote("enabled") {
            routine["wasEnabled"] = nil
            routine["wasSchedule"] = nil
        } else {
            // To put its time right is not to pick another, which turns on again one that runs only once.
            var picked = false
            if wrote("schedule"), case .object(let was)? = now["schedule"] { picked = was["once"] == .bool(true) && retimed(.object(was), routine["schedule"]) }
            if !picked { routine["enabled"] = now["enabled"] ?? mine["enabled"] }
            routine["wasEnabled"] = routine["enabled"]
            routine["wasSchedule"] = picked ? now["schedule"] : routine["schedule"]
        }
        do {
            _ = try await line.request("saveRoutine", ["routine": .object(routine)])
        } catch {
            if !refused(error) {
                made?.given.append(mine)
            } else if read == nil {
                // Deleted since: the server has said so, and the next save is of another one.
                made = nil
                unanswered.removeAll { $0.routine == one.sent }
            }
            throw error
        }
    }
}

/// The schedule that came back isn't the one sent: someone picked another.
private func retimed(_ sent: JSON?, _ now: JSON?) -> Bool {
    func said(_ schedule: JSON?, _ key: String) -> JSON {
        if case .object(let s)? = schedule { s[key] ?? .null } else { .null }
    }
    return ["days", "time", "once", "date", "monthDay", "times"].contains { said(sent, $0) != said(now, $0) }
}

/// Without what the server takes off a text's ends, which changes nothing in it.
private func bare(_ value: JSON?) -> JSON? {
    if case .string(let text)? = value { .string(text.trimmingCharacters(in: .whitespacesAndNewlines)) } else { value }
}

/// Without what the server takes off, which makes it no other routine.
private func tidy(_ f: RoutineFields) -> RoutineFields {
    var f = f
    f.name = f.name.trimmingCharacters(in: .whitespacesAndNewlines)
    f.prompt = f.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
    return f
}
