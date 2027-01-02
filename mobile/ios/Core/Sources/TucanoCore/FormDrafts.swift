import Foundation
import Observation

public enum FormKind: String, Codable, Sendable {
    case routine, skill
    var receipt: String { rawValue + "Made" }
}

public enum FormIntent { case save, check, retry, another }
public enum FormAction: String, Sendable { case clear, fresh, done, edit, retry, confirm, notify }
enum FormResult: String { case denied, refused, found, unknown, detached }

/// Only fields the editors own. In particular, never encode a Routine, its raw response, trigger or webhook.
struct SkillFields: Equatable, Codable {
    let name, description, body: String
    let agents: [String]
    init(_ form: SkillForm) {
        name = form.name
        description = form.description
        body = form.body
        agents = form.agents
    }
}

enum FormFields: Equatable, Codable {
    case skill(SkillFields)
    case routine(RoutineFields)
    var kind: FormKind {
        switch self { case .routine: .routine; case .skill: .skill }
    }
    var valid: Bool {
        switch self {
        case .skill: true
        case .routine(let f): (0..<1440).contains(f.time) && f.days.isSubset(of: 0...6)
        }
    }
}

struct RoutineDestination: Codable {
    let conversation: String
    let offset, phoneOffset: Int
}

struct FormAttempt: Codable {
    let key: FormKey
    var target: String?
    var revision: Double?
    var clientId: String?
    let started: Date
    var destination: RoutineDestination?
    let sent: FormFields
    var local: FormFields
    var receipt: String?
    var bound = false
    var expired = false
    var conflict = false

    var valid: Bool {
        guard sent.kind == key.kind, local.kind == key.kind, sent.valid, local.valid,
              key.id == nil || key.id == target, (target == nil) != (clientId == nil),
              !bound || target != nil, receipt?.isEmpty != true, receipt == nil || clientId != nil,
              target?.isEmpty != true, clientId.map({ UUID(uuidString: $0) != nil || FormDrafts.issued($0) != nil }) ?? true
        else { return false }
        switch key.kind {
        case .skill: return destination == nil && (target == nil || revision != nil)
        case .routine:
            guard let destination else { return false }
            return !destination.conversation.isEmpty && (-1440...1440).contains(destination.offset)
                && (-1440...1440).contains(destination.phoneOffset)
        }
    }
}

struct FormKey: Codable, Hashable {
    let kind: FormKind
    let id: String?
}

public struct FormNotice: Identifiable, Equatable {
    public let kind: FormKind
    public let item: String
    public let id = UUID()
}

private struct Reference: Codable, Equatable {
    let kind: FormKind
    let clientId: String
    let started: Date
}

/// The live snapshot, never the cached one, grants access to the journal.
@MainActor @Observable public final class FormDrafts {
    public typealias Request = SkillBook.Request
    private struct Journal: Codable {
        let server: UUID
        let person: String?
        var attempts: [FormAttempt] = []
        var watching: [Reference] = []
    }

    private var journal: Journal?
    private var methods = Served()
    private struct Access {
        let agents, conversations: Set<String>
        func permits(_ record: FormAttempt) -> Bool {
            if let destination = record.destination, !conversations.contains(destination.conversation) { return false }
            for fields in [record.sent, record.local] {
                switch fields {
                case .routine(let f):
                    if !agents.contains(f.agentId) || (f.place != "dm" && !conversations.contains(f.place)) { return false }
                case .skill(let f):
                    if !agents.isSuperset(of: f.agents) { return false }
                }
            }
            return true
        }
    }
    private var scope: [FormKind: Access] = [:]
    private var allowed: Set<FormKind> = []
    private var generations: [FormKind: Int] = [:]
    private var invalidated: [FormKey: Int] = [:]
    private var notices: [FormNotice] = []
    private let request: Request
    private let persist: @MainActor (Data?) throws -> Void
    public private(set) var storageProblem = false
    nonisolated static let week: Int64 = 604_800_000

    public init(request: @escaping Request, persist: @escaping @MainActor (Data?) throws -> Void) {
        self.request = request
        self.persist = persist
    }

    static func transient(_ request: @escaping Request) -> FormDrafts {
        let forms = FormDrafts(request: request, persist: { _ in })
        forms.open(server: UUID(), person: nil, served: Served(), saved: nil)
        return forms
    }

    nonisolated static func decision(_ result: FormResult, changed: Bool, protectedWindow: Bool) -> FormAction {
        switch result {
        case .denied: .clear
        case .refused: .fresh
        case .found: changed ? .edit : .done
        case .unknown: !changed && protectedWindow ? .retry : .confirm
        case .detached: .notify
        }
    }

    nonisolated static func issued(_ id: String) -> Int64? {
        guard id.utf8.count == 56,
              id.range(of: #"^form1:[0-9]{13}:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"#,
                       options: .regularExpression) != nil else { return nil }
        return Int64(id.dropFirst(6).prefix(13))
    }

    public func open(server: UUID, person: String?, served: Served, saved: Data?) {
        methods = served
        if let current = journal, current.person == person, current.server == server { return }
        if journal != nil { clear() }
        if let saved, let old = try? JSONDecoder().decode(Journal.self, from: saved),
           old.server == server, old.person == person {
            journal = old
            journal?.attempts.removeAll { !$0.valid }
            prune()
        } else {
            journal = Journal(server: server, person: person)
        }
        allowed = [.skill, .routine]
        if saved != nil { save() }
    }

    public func clear() {
        journal = nil
        allowed = []
        scope = [:]
        for kind in [FormKind.skill, .routine] { generations[kind, default: 0] += 1 }
        notices = []
        save()
    }

    public func access(_ kind: FormKind, allowed canWrite: Bool, items: Set<String>?, agents: Set<String>, conversations: Set<String>) {
        guard journal != nil else { return }
        if canWrite { allowed.insert(kind) }
        else if allowed.remove(kind) != nil { generations[kind, default: 0] += 1 }
        let latest = Access(agents: agents, conversations: conversations)
        scope[kind] = latest
        func mayKeep(_ record: FormAttempt) -> Bool {
            if let id = record.target, let items, !items.contains(id) { return false }
            return canWrite && latest.permits(record)
        }
        let removed = journal?.attempts.filter { $0.key.kind == kind && !mayKeep($0) } ?? []
        for record in removed { invalidated[record.key, default: 0] += 1 }
        journal?.attempts.removeAll { entry in removed.contains { $0.key == entry.key } }
        if let items { notices.removeAll { $0.kind == kind && !items.contains($0.item) } }
        if !canWrite {
            journal?.watching.removeAll { $0.kind == kind }
            notices.removeAll { $0.kind == kind }
        }
        if !removed.isEmpty || !canWrite { save() }
    }

    private func save() {
        do {
            if let journal, !journal.attempts.isEmpty || !journal.watching.isEmpty {
                try persist(JSONEncoder().encode(journal))
            } else { try persist(nil) }
            storageProblem = false
        } catch { storageProblem = true }
    }

    public func pending(_ kind: FormKind, _ id: String? = nil) -> Bool {
        entry(key(kind, id)) != nil
    }

    fileprivate func key(_ kind: FormKind, _ id: String?) -> FormKey {
        let creation = FormKey(kind: kind, id: nil)
        if let id, entry(creation)?.target == id { return creation }
        return FormKey(kind: kind, id: id)
    }

    fileprivate func entry(_ key: FormKey) -> FormAttempt? { journal?.attempts.first { $0.key == key } }
    fileprivate func generation(_ key: FormKey) -> Int { generations[key.kind, default: 0] + invalidated[key, default: 0] }
    fileprivate func active(_ key: FormKey, _ generation: Int) -> Bool {
        allowed.contains(key.kind) && self.generation(key) == generation
    }

    /// An agent or conversation can disappear while beginFormSave is still in flight.
    fileprivate func stage(_ record: FormAttempt, detach: Bool) throws {
        let key = record.key
        guard scope[key.kind]?.permits(record) != false else {
            invalidated[key, default: 0] += 1
            put(key, nil)
            throw FormError.invalidated
        }
        let previous = journal
        put(key, record, detach: detach)
        if storageProblem {
            journal = previous
            throw FormError.storage
        }
    }

    fileprivate func put(_ key: FormKey, _ attempt: FormAttempt?, detach: Bool = false) {
        if detach, let old = entry(key), let id = old.clientId {
            journal?.watching.append(Reference(kind: key.kind, clientId: id, started: old.started))
            prune()
        }
        journal?.attempts.removeAll { $0.key == key }
        if let attempt { journal?.attempts.append(attempt) }
        save()
    }

    private func prune() {
        journal?.watching.removeAll {
            let age = Date().timeIntervalSince($0.started)
            return age < 0 || age >= Double(Self.week) / 1000 || (UUID(uuidString: $0.clientId) == nil && Self.issued($0.clientId) == nil)
        }
    }

    fileprivate func begin() async throws -> String {
        guard methods.all(["beginFormSave"]) else { return UUID().uuidString }
        guard case .string(let id)? = try await request("beginFormSave", [:]), Self.issued(id) != nil else { throw FormError.unavailable }
        return id
    }

    fileprivate func lookup(_ kind: FormKind, _ id: String) async throws -> String? {
        guard methods.all([kind.receipt]) else { throw FormError.unavailable }
        switch try await request(kind.receipt, ["clientId": .string(id)]) {
        case .string(let value) where !value.isEmpty: return value
        case .null: return nil
        default: throw FormError.unavailable
        }
    }

    public func notice(_ kind: FormKind) -> FormNotice? { notices.first { $0.kind == kind } }
    public func dismiss(_ notice: FormNotice) { notices.removeAll { $0 == notice } }

    /// The detached creation has no words, and can never become the target of a later edit.
    public func checkDetached(_ kind: FormKind, visible: () -> Set<String>) async {
        guard allowed.contains(kind), journal?.watching.contains(where: { $0.kind == kind }) == true else { return }
        prune()
        save()
        for ref in journal?.watching ?? [] where ref.kind == kind {
            guard let item = try? await lookup(kind, ref.clientId), visible().contains(item),
                  journal?.watching.contains(ref) == true, allowed.contains(kind),
                  Self.decision(.detached, changed: true, protectedWindow: false) == .notify else { continue }
            journal?.watching.removeAll { $0 == ref }
            notices.append(FormNotice(kind: kind, item: item))
            save()
        }
    }
}

enum FormError: Error { case unavailable, invalidated, storage }

/// One editor. A write is journaled before dispatch. A check may bind an item, never send one.
@MainActor @Observable public final class FormSession {
    private let forms: FormDrafts
    private let key: FormKey
    private let generation: Int
    private var resolved: FormAction?
    public var action: FormAction? {
        current ? resolved : FormDrafts.decision(.denied, changed: false, protectedWindow: false)
    }
    public var current: Bool { forms.active(key, generation) }
    public var pending: Bool { attempt != nil }
    var attempt: FormAttempt? { current ? forms.entry(key) : nil }
    public var creating: Bool { pending && attempt?.clientId != nil }
    public var waitingForList: Bool { attempt?.receipt != nil }
    public var conflict: Bool { attempt?.conflict == true }

    init(_ forms: FormDrafts, _ kind: FormKind, _ id: String?) {
        self.forms = forms
        key = forms.key(kind, id)
        generation = forms.generation(key)
        if let attempt, attempt.bound { resolved = .edit }
    }

    public func discard() {
        guard current else { return }
        forms.put(key, nil)
        resolved = nil
    }

    func update(_ fields: FormFields) {
        guard var old = attempt, fields != old.local else { return }
        old.local = fields
        forms.put(key, old)
        if creating, old.receipt == nil, fields != old.sent { resolved = .confirm }
    }

    func permitsCreation(_ intent: FormIntent) -> Bool {
        guard current, creating, !waitingForList else { return false }
        return (intent == .retry && action == .retry) || (intent == .another && action == .confirm)
    }

    func stage(_ fields: FormFields, id: String?, revision: Double? = nil, destination: RoutineDestination? = nil,
               intent: FormIntent) async throws -> FormAttempt {
        guard current else { throw FormError.invalidated }
        if let old = attempt {
            guard old.target == id else { throw FormError.invalidated }
            if old.clientId != nil {
                guard permitsCreation(intent) else { throw FormError.unavailable }
                if intent == .retry {
                    guard fields == old.sent else { throw FormError.unavailable }
                    return old
                }
            }
        } else if intent != .save { throw FormError.unavailable }
        let clientId = id == nil ? try await forms.begin() : nil
        guard current, fields.kind == key.kind, fields.valid else { throw FormError.invalidated }
        let record = FormAttempt(key: key, target: id, revision: revision, clientId: clientId, started: Date(),
                                 destination: destination, sent: fields, local: fields)
        guard record.valid else { throw FormError.invalidated }
        try forms.stage(record, detach: intent == .another)
        resolved = nil
        return record
    }

    func refusedSave(_ error: any Error) -> Bool {
        guard current, refused(error) else { return false }
        if refusedAs(error, "form-expired"), var old = attempt, old.clientId != nil {
            old.expired = true
            forms.put(key, old)
            resolved = .confirm
            return false
        }
        discard()
        resolved = FormDrafts.decision(.refused, changed: false, protectedWindow: false)
        return true
    }

    func bindCorrection(_ id: String, _ destination: RoutineDestination) {
        guard var record = attempt else { return }
        record.clientId = nil
        record.target = id
        record.destination = destination
        forms.put(key, record)
    }

    func resolve(id: String, revision: Double? = nil, external: Bool = false) {
        guard var record = attempt else { return }
        let next = FormDrafts.decision(.found, changed: record.local != record.sent || record.bound, protectedWindow: false)
        if next == .done { discard() }
        else {
            record.target = id
            record.receipt = nil
            record.clientId = nil
            record.revision = revision
            record.bound = true
            record.conflict = external
            forms.put(key, record)
        }
        resolved = next
    }

    /// A failed lookup still waits for the list. Only its id identifies a creation.
    func check<Item>(_ read: (String?) async -> Item?) async -> Item? {
        guard let old = attempt else { return nil }
        var id = old.target ?? old.receipt
        var answered = true
        if let clientId = old.clientId, id == nil {
            do {
                id = try await forms.lookup(key.kind, clientId)
                if let id, var latest = attempt {
                    latest.receipt = id
                    forms.put(key, latest)
                }
            } catch { answered = false }
        }
        guard current else { return nil }
        let item = await read(id)
        guard current else { return nil }
        // Once a receipt exists, even a failed list or an expired receipt cannot authorize a second creation.
        if id != nil {
            resolved = nil
            return item
        }
        guard let clientId = old.clientId else { return nil }
        var safe = false
        if answered, !old.expired, let issued = FormDrafts.issued(clientId),
           let sample = try? await forms.begin(), let now = FormDrafts.issued(sample) {
            safe = now >= issued && now - issued < FormDrafts.week
        }
        guard let latest = attempt else { return nil }
        resolved = FormDrafts.decision(.unknown, changed: latest.sent != latest.local, protectedWindow: safe)
        return nil
    }
}
