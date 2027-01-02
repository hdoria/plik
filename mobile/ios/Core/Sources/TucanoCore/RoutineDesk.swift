import Foundation

/// Who asks the server (the Store), and says how the routines are by now, or throws.
@MainActor public protocol RoutineServer: InviteLine {
    func routinesNow() async throws -> [Routine]
}

/// One routine editor, including any correction from the phone's clock to the server's.
@MainActor
public final class RoutineDesk {
    /// One the server has, whose time is still to be put right, by `clock`.
    private struct Made {
        let clock: ServerClock
        /// As it went up, by the clock taken for the server's.
        let sent: [String: JSON]
        /// All that this form may have given it since, by `clock`: as it was made, and as each save with no answer had it.
        var given: [[String: JSON]]
    }

    public struct MissingRoutine: Error {}

    private var made: Made?
    private var busy = false
    private var modelInDoubt = false
    private let line: any RoutineServer
    public let session: FormSession
    public private(set) var recovered: Routine?
    public var local: RoutineFields? {
        if case .routine(let fields) = session.attempt?.local { return fields }
        return nil
    }
    public var destination: String? { session.attempt?.destination?.conversation }
    public var saved: Bool { made != nil }
    private var displayed: RoutineFields?
    public func edited(_ fields: RoutineFields) {
        session.update(.routine(fields), displayed: displayed)
        displayed = fields
    }

    public init(_ line: any RoutineServer, drafts: FormDrafts? = nil, existing: Routine? = nil, routines: [Routine] = []) {
        self.line = line
        let forms = drafts ?? .transient { method, params in try await line.request(method, params) }
        session = FormSession(forms, .routine, existing?.id)
        if let old = session.attempt, let id = old.target {
            recovered = routines.first { $0.id == id } ?? (existing?.id == id ? existing : nil)
            if case .routine(let f) = old.sent { modelInDoubt = !old.bound && f.model != recovered?.model }
            restoreCorrection()
            if old.bound, let recovered { review(recovered, for: old, shown: nil) }
        }
    }

    /// A receipt can be the first answer that tells the server's clock. Keep the original time until Save.
    private func restoreCorrection() {
        guard let old = session.attempt, let offset = old.correctionOffset, let id = old.target,
              let place = old.destination, case .routine(let fields) = old.sent else { return }
        let original = RoutineForm(nil, start: nil, phoneOffset: place.phoneOffset)
        let clock = ServerClock(offset: offset, savedID: id)
        made = Made(clock: clock,
                    sent: original.routine(fields, in: place.conversation, by: ServerClock(offset: place.offset)),
                    given: [original.routine(fields, in: place.conversation, by: clock)])
    }

    @discardableResult
    public func save(_ form: RoutineForm, _ f: RoutineFields, in conversationId: String, _ routines: [Routine],
                     intent: FormIntent = .save) async throws -> Bool {
        guard !busy, session.current else { return false }
        busy = true
        defer { busy = false }
        if intent != .check { edited(f) }
        var reviewed: Routine?
        if let bound = session.attempt, bound.bound, intent == .save {
            let operation = session.operation
            let list = try await line.routinesNow()
            guard session.owns(operation), local == f else { return false }
            guard let latest = list.first(where: { $0.id == bound.target }) else { throw MissingRoutine() }
            let shown = recovered ?? form.existing
            if ["name", "prompt", "agentId", "conversationId", "enabled", "model", "schedule", "trigger"].contains(where: {
                shown?.raw[$0] != latest.raw[$0]
            }) {
                recovered = latest
                review(latest, for: bound, shown: shown)
                return false
            }
            reviewed = latest
        }
        if let made {
            guard intent == .save else { return false }
            let operation = session.operation
            let now: [String: JSON]?
            if let reviewed { now = reviewed.raw }
            else { now = try await reread(made) }
            guard session.owns(operation), local == nil || local == f else { return false }
            // A disabled routine has no next run to reveal the server's offset.
            // Its unchanged picker value still needs the correction learned from the receipt.
            let writing: RoutineForm
            if let bound = session.attempt, bound.correctionOffset != nil, let place = bound.destination {
                writing = RoutineForm(form.existing, start: nil, phoneOffset: place.phoneOffset)
            } else { writing = form }
            try await putRight(made, writing.routine(f, in: conversationId, by: made.clock), over: now)
            guard session.owns(operation), local == nil || local == f else { return false }
            session.discard()
            return session.current
        }
        if let old = session.attempt, !old.bound {
            let done = await recover(form)
            guard session.current else { return false }
            guard !done, session.action != .edit, intent != .check else { return done }
            guard local == f else { return false }
            if old.clientId != nil {
                guard session.permitsCreation(intent), intent != .retry || old.destination?.conversation == conversationId else { return false }
            } else { return false }
        } else if intent == .check { return false }
        guard session.attempt?.target == nil || session.attempt?.target == form.existing?.id else { return false }
        let destination = RoutineDestination(conversation: conversationId, offset: form.clock(routines).offset,
                                             phoneOffset: form.phoneOffset)
        let changes = form.existing == nil ? nil : form.start.map { RoutineChange.changes(from: $0, to: f) }
        let sent = try await session.stage(.routine(f), id: form.existing?.id, destination: destination, changes: changes, intent: intent)
        guard session.pending, let place = sent.destination else { return false }
        let operation = session.operation
        let clock = ServerClock(offset: place.offset)
        let writing = sent.clientId == nil ? form : RoutineForm(nil, start: nil, phoneOffset: place.phoneOffset)
        let first = writing.routine(f, in: place.conversation, by: clock)
        let answer: JSON?
        do {
            if let clientId = sent.clientId {
                answer = try await line.request("saveRoutine", ["routine": .object(first), "clientId": .string(clientId)])
            } else {
                answer = try await change(first, f)
            }
        } catch {
            guard session.owns(operation) else { return false }
            if session.refusedSave(error) { throw error }
            return await recover(form)
        }
        guard session.owns(operation) else { return false }
        guard case .object(let now)? = answer, case .string(let id)? = now["id"], !id.isEmpty,
              sent.target == nil || sent.target == id else { return await recover(form) }
        if local != f {
            guard let found = try? JSON.object(now).decode(Routine.self) else { return await recover(form) }
            bind(found, sent, form)
            return false
        }
        if !retimed(first["schedule"], now["schedule"]), let right = writing.moved(answer, by: clock, f) {
            let mine = writing.routine(f, in: place.conversation, by: right)
            let new = Made(clock: right, sent: first, given: [mine])
            made = new
            // A lost correction is an edit, including when the process is killed while waiting for it.
            let corrected = RoutineDestination(conversation: place.conversation, offset: right.offset, phoneOffset: place.phoneOffset)
            session.bindCorrection(id, corrected)
            do { try await putRight(new, mine, over: now) }
            catch {
                if session.owns(operation), !refused(error) { _ = try? await reread(new) }
                throw error
            }
            guard session.owns(operation), local == f else { return false }
        }
        session.discard()
        return session.current
    }

    private func recover(_ form: RoutineForm) async -> Bool {
        guard let old = session.attempt else { return false }
        let operation = session.operation
        let found: Routine? = await session.check { id in
            let list = try? await self.line.routinesNow()
            return list?.first { $0.id == id }
        }
        guard session.owns(operation) else { return false }
        guard let found else { return false }
        bind(found, old, form)
        return session.action == .done
    }

    private func matches(_ found: Routine, _ sent: RoutineFields, _ expected: [String: JSON]) -> Bool {
        ["name", "agentId", "conversationId", "prompt", "enabled"].allSatisfy { bare(found.raw[$0]) == bare(expected[$0]) }
            && found.model == sent.model && !retimed(expected["schedule"], found.schedule)
    }

    // Before the first list arrives the submitted fields are the only baseline.
    // A change to the text needs review but does not cancel a pending clock correction.
    private func review(_ latest: Routine, for bound: FormAttempt, shown: Routine?) {
        guard let place = bound.destination, case .routine(let sent) = bound.sent else { return }
        let original = RoutineForm(bound.key.id == nil ? nil : latest, start: nil, phoneOffset: place.phoneOffset)
        let expected = original.routine(sent, in: place.conversation, by: ServerClock(offset: place.offset))
        let changed = latest.trigger != nil || retimed(shown?.schedule ?? expected["schedule"], latest.schedule)
        let external = shown != nil || bound.conflict || !matches(latest, sent, expected)
            || (bound.key.id == nil && latest.trigger != nil)
        if changed { made = nil }
        let correction = changed ? nil : bound.correctionOffset
        if external != bound.conflict || correction != bound.correctionOffset {
            session.resolve(id: latest.id, external: external, correctionOffset: correction)
        }
    }

    private func bind(_ found: Routine, _ old: FormAttempt, _ form: RoutineForm) {
        guard let place = old.destination, case .routine(let sent) = old.sent else { return }
        let original = old.clientId == nil ? form : RoutineForm(nil, start: nil, phoneOffset: place.phoneOffset)
        let expected = original.routine(sent, in: place.conversation, by: ServerClock(offset: place.offset))
        let same = matches(found, sent, expected)
        let correction = retimed(expected["schedule"], found.schedule) ? nil :
            original.moved(.object(found.raw), by: ServerClock(offset: place.offset), sent)
        session.resolve(id: found.id, external: !same, correctionOffset: correction?.offset)
        if session.action == .edit {
            recovered = found
            restoreCorrection()
        }
    }

    /// Rebase only the fields changed here. A new schedule, destination or model on the server stays intact.
    public func rebased(over start: RoutineFields) -> RoutineFields {
        guard let old = session.attempt, case .routine(let sent) = old.sent, case .routine(var f) = old.local,
              old.bound else { return local ?? start }
        guard recovered != nil else {
            displayed = f
            return f
        }
        let edits = old.routineChanges ?? RoutineChange.changes(from: sent, to: f)
        if !edits.contains(.name) { f.name = start.name }
        if !edits.contains(.prompt) { f.prompt = start.prompt }
        if !edits.contains(.model) { f.model = start.model }
        if !edits.contains(.enabled) { f.enabled = start.enabled }
        if !edits.contains(.agent) { f.agentId = start.agentId }
        if !edits.contains(.place) { f.place = start.place }
        if !edits.contains(.once) { f.once = start.once }
        if !session.needsClockCorrection {
            if !edits.contains(.days) { f.days = start.days }
            if !edits.contains(.time) { f.time = start.time }
        }
        displayed = f
        return f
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
        let operation = session.operation
        do {
            _ = try await line.request("saveRoutine", ["routine": .object(routine)])
        } catch {
            guard session.owns(operation) else { return }
            if !refused(error) {
                made?.given.append(mine)
            } else if read == nil {
                // Deleted since: the server has said so, and the next save is of another one.
                made = nil
                session.discard()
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
