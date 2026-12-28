import Foundation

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

    /// New ones sent and never answered: each may be there.
    private var unanswered: [Sent] = []
    /// The server has the routine, which is still to go once more by this clock.
    private var partial: ServerClock?
    /// Of one asked for again: as it was sent, and as it came back.
    private var found: (sent: [String: JSON], now: [String: JSON])?
    private let line: any InviteLine

    public init(_ line: any InviteLine) { self.line = line }

    /// The routine is there, and only its time is still to be put right.
    public var saved: Bool { partial != nil }

    /// Throws what the server refused, or that no answer came.
    public func save(_ form: RoutineForm, _ f: RoutineFields, in conversationId: String, _ routines: [Routine]) async throws {
        let sent = partial == nil && form.existing == nil ? sending(form, f, conversationId, routines) : nil
        let again = sent.map { s in unanswered.contains { $0.clientId == s.clientId } } ?? false
        let clock = partial ?? sent?.clock ?? form.clock(routines)
        let answer: JSON?
        if let sent {
            answer = try await create(sent)
        } else {
            answer = try await change(form.routine(f, in: conversationId, by: clock))
        }
        if let sent, again {
            var now: [String: JSON] = [:]
            if case .object(let back)? = answer { now = back }
            // Someone picked another time meanwhile, on the server's own clock: it stays.
            if retimed(sent.routine["schedule"], now["schedule"]) { return }
            found = (sent.routine, now)
        }
        guard let next = form.moved(answer, by: clock, f) else { return }
        partial = next
        try await change(form.routine(f, in: conversationId, by: next))
    }

    /// The same new routine, sent and never answered, or this one, never sent. With other words it is another routine.
    private func sending(_ form: RoutineForm, _ f: RoutineFields, _ conversationId: String, _ routines: [Routine]) -> Sent {
        if let before = unanswered.first(where: { $0.conversationId == conversationId && tidy($0.fields) == tidy(f) }) { return before }
        let clock = form.clock(routines)
        return Sent(fields: f, conversationId: conversationId, clock: clock, routine: form.routine(f, in: conversationId, by: clock), clientId: UUID().uuidString)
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

    /// Over what someone else changed in the one found, only what this person wrote since goes.
    @discardableResult
    private func change(_ routine: [String: JSON]) async throws -> JSON? {
        var mine = routine
        if let found {
            for key in ["name", "agentId", "conversationId", "prompt", "enabled"] where bare(mine[key]) == bare(found.sent[key]) {
                mine[key] = found.now[key] ?? mine[key]
            }
        }
        return try await line.request("saveRoutine", ["routine": .object(mine)])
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
