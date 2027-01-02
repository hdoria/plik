import CryptoKit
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

// Only the names of fields edited before dispatch, never a second copy of the original text.
enum RoutineChange: String, Codable {
    case name, prompt, model, enabled, agent, place, days, once, time

    static func changes(from start: RoutineFields, to sent: RoutineFields) -> Set<Self> {
        var result = Set<Self>()
        if start.name != sent.name { result.insert(.name) }
        if start.prompt != sent.prompt { result.insert(.prompt) }
        if start.model != sent.model { result.insert(.model) }
        if start.enabled != sent.enabled { result.insert(.enabled) }
        if start.agentId != sent.agentId { result.insert(.agent) }
        if start.place != sent.place { result.insert(.place) }
        if start.time != sent.time { result.insert(.time) }
        if start.days != sent.days { result.insert(.days) }
        if start.once != sent.once { result.insert(.once) }
        return result
    }
}

struct FormAttempt: Codable {
    var localId = UUID()
    let key: FormKey
    var target: String?
    var revision: Double?
    var clientId: String?
    let started: Date
    var destination: RoutineDestination?
    var routineChanges: Set<RoutineChange>?
    let sent: FormFields
    var local: FormFields
    var receipt: String?
    var correctionOffset: Int?
    var bound = false
    var expired = false
    var conflict = false

    var valid: Bool {
        guard sent.kind == key.kind, local.kind == key.kind, sent.valid, local.valid,
              key.id == nil || key.id == target, (target == nil) != (clientId == nil),
              !bound || target != nil, receipt?.isEmpty != true, receipt == nil || clientId != nil,
              target?.isEmpty != true, clientId.map({ UUID(uuidString: $0) != nil || FormDrafts.issued($0) != nil }) ?? true
        else { return false }
        if let correctionOffset, !bound || key.kind != .routine || !(-1440...1440).contains(correctionOffset) { return false }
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

    // A notification can switch servers before SwiftUI takes the old view off screen.
    private static let live = NSHashTable<FormDrafts>.weakObjects()
    public private(set) var retired = false
    public var discardUnverifiedCache: (@MainActor () -> Void)?
    private var superseded = false

    // A locked file may reject an erase. Keep only opaque markers outside it.
    // If we cannot even read the pending destinations, intersect the grants seen
    // while locked so a later restoration of access cannot revive an old draft.
    private var removalKey: String?
    private func fingerprint(_ value: String) -> String {
        Data(SHA256.hash(data: Data(((removalKey ?? "") + "/" + value).utf8))).base64EncodedString()
    }
    private func rememberAccess(_ kind: FormKind, items: Set<String>?, agents: Set<String>, conversations: Set<String>) {
        guard let removalKey else { return }
        let prefix = removalKey + "." + kind.rawValue
        func narrow(_ name: String, _ ids: Set<String>) {
            let key = prefix + name
            let current = Set(ids.map(fingerprint))
            let before = UserDefaults.standard.stringArray(forKey: key)
            UserDefaults.standard.set(Array(before.map { current.intersection($0) } ?? current), forKey: key)
        }
        narrow(".agents", agents)
        if kind == .routine { narrow(".conversations", conversations) }
        if let items { narrow(".items", items) }
    }
    private func lostWhileLocked(_ record: FormAttempt) -> Bool {
        guard let removalKey else { return false }
        let prefix = removalKey + "." + record.key.kind.rawValue
        guard let agents = UserDefaults.standard.stringArray(forKey: prefix + ".agents") else { return false }
        if let id = record.target, let items = UserDefaults.standard.stringArray(forKey: prefix + ".items"),
           !items.contains(fingerprint(id)) { return true }
        let rooms = UserDefaults.standard.stringArray(forKey: prefix + ".conversations") ?? []
        return !Access(agents: Set(agents), conversations: Set(rooms)).permits(record, identify: fingerprint)
    }
    private var removals: Set<String> {
        guard let removalKey else { return [] }
        return Set(UserDefaults.standard.stringArray(forKey: removalKey) ?? [])
    }
    private func rememberRemoval(_ ids: Set<String>) {
        guard let removalKey, !ids.isEmpty else { return }
        UserDefaults.standard.set(Array(removals.union(ids)), forKey: removalKey)
    }
    private func finishRemoval() {
        guard let removalKey else { return }
        let defaults = UserDefaults.standard
        defaults.removeObject(forKey: removalKey)
        for kind in [FormKind.skill, .routine] {
            for name in [".agents", ".conversations", ".items"] {
                let key = removalKey + "." + kind.rawValue + name
                if defaults.object(forKey: key) != nil { defaults.removeObject(forKey: key) }
            }
        }
    }

    private var journal: Journal?
    private var methods = Served()
    private struct Access {
        let agents, conversations: Set<String>
        func permits(_ record: FormAttempt, identify: (String) -> String = { $0 }) -> Bool {
            if let destination = record.destination, !conversations.contains(identify(destination.conversation)) { return false }
            for fields in [record.sent, record.local] {
                switch fields {
                case .routine(let f):
                    if !agents.contains(identify(f.agentId)) || (f.place != "dm" && !conversations.contains(identify(f.place))) { return false }
                case .skill(let f):
                    if !agents.isSuperset(of: f.agents.map(identify)) { return false }
                }
            }
            return true
        }
    }
    private var scope: [FormKind: Access] = [:]
    private var allowed: Set<FormKind> = []
    fileprivate struct Stamp: Equatable {
        let scope, version: Int
    }
    private var generations: [FormKind: Int] = [:]
    private var versions: [FormKey: Int] = [:]
    private var notices: [FormNotice] = []
    private let request: Request
    private let persist: @MainActor (Data?) throws -> Void
    public private(set) var storageProblem = false
    nonisolated static let week: Int64 = 604_800_000

    public init(request: @escaping Request, server: UUID? = nil, persist: @escaping @MainActor (Data?) throws -> Void) {
        self.request = request
        self.persist = persist
        // A server switch can retire this editor immediately. Only a live
        // snapshot in open() can take ownership from an earlier visit.
        if let server { removalKey = "revoked-form-drafts-" + server.uuidString }
        Self.live.add(self)
    }

    private func register(_ server: UUID) {
        let key = "revoked-form-drafts-" + server.uuidString
        removalKey = key
        for old in Self.live.allObjects where old.retired && old.removalKey == key {
            old.superseded = true
        }
    }

    /// A switch retires the editor, but sign-out still owns this server's files
    /// until a new visit to the same server takes them over.
    public func signOut(stopped: Bool = false, erase: () -> Void) {
        guard !superseded, !stopped || retired else { return }
        clear()
        erase()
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

    public func open(server: UUID, person: String?, served: Served, saved: @autoclosure () throws -> Data?) {
        guard !retired else { return }
        methods = served
        if let current = journal, current.person == person, current.server == server {
            if storageProblem { save() }
            return
        }
        if journal != nil { clear() }
        register(server)
        // A locked or damaged file is not an empty journal. Keep writes disabled until a live snapshot can read it.
        do {
            var pruned = false
            let revoked = removals
            if revoked.contains("all") {
                try persist(nil)
                finishRemoval()
            }
            let data = revoked.contains("all") ? nil : try saved()
            if let data {
                let old = try JSONDecoder().decode(Journal.self, from: data)
                if old.server == server && old.person == person {
                    guard old.attempts.allSatisfy(\.valid) else { throw FormError.storage }
                    var restored = old
                    restored.attempts.removeAll {
                        revoked.contains($0.localId.uuidString) || revoked.contains($0.key.kind.rawValue) || lostWhileLocked($0)
                    }
                    journal = restored
                    journal?.watching.removeAll { revoked.contains($0.kind.rawValue) }
                    prune()
                    pruned = !revoked.isEmpty || restored.attempts.count != old.attempts.count || journal?.watching.count != old.watching.count
                } else {
                    rememberRemoval(["all"])
                    try persist(nil)
                    finishRemoval()
                }
            }
            if journal == nil { journal = Journal(server: server, person: person) }
            storageProblem = false
            allowed = [.skill, .routine]
            if pruned { save() } else { finishRemoval() }
        } catch {
            storageProblem = true
        }
    }

    public static func forget(server: UUID, reconnecting: FormDrafts? = nil, erase: () throws -> Void) {
        let key = "revoked-form-drafts-" + server.uuidString
        for drafts in live.allObjects where drafts.removalKey == key {
            // A signed-out store can authenticate again. Only its future sessions can reopen.
            if reconnecting?.retired == true {
                // A later visit may already be showing the revoked offline copy.
                if !drafts.retired { drafts.discardUnverifiedCache?() }
            } else if drafts !== reconnecting {
                drafts.retired = true
            }
            drafts.suspend()
        }
        UserDefaults.standard.set(["all"], forKey: key)
        do {
            try erase()
            UserDefaults.standard.removeObject(forKey: key)
        } catch {
            // The protected file may be locked. Its next open must finish the removal.
        }
    }

    public func clear() {
        guard !retired else { return }
        rememberRemoval(["all"])
        suspend()
        save()
    }

    public func suspend() {
        journal = nil
        allowed = []
        scope = [:]
        versions = [:]
        for kind in [FormKind.skill, .routine] { generations[kind, default: 0] += 1 }
        notices = []
    }

    public func access(_ kind: FormKind, allowed canWrite: Bool, items: Set<String>?, agents: Set<String>, conversations: Set<String>) {
        guard !retired else { return }
        // A failed edit can leave a different destination in the protected copy.
        if storageProblem && canWrite {
            rememberAccess(kind, items: items, agents: agents, conversations: conversations)
        }
        guard journal != nil else {
            if !canWrite { rememberRemoval([kind.rawValue]) }
            return
        }
        if canWrite { allowed.insert(kind) }
        else if allowed.remove(kind) != nil { generations[kind, default: 0] += 1 }
        let latest = Access(agents: agents, conversations: conversations)
        scope[kind] = latest
        func mayKeep(_ record: FormAttempt) -> Bool {
            if let id = record.target, let items, !items.contains(id) { return false }
            return canWrite && latest.permits(record)
        }
        let removed = journal?.attempts.filter { $0.key.kind == kind && !mayKeep($0) } ?? []
        rememberRemoval(canWrite ? Set(removed.map { $0.localId.uuidString }) : [kind.rawValue])
        for record in removed { versions[record.key, default: 0] += 1 }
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
            finishRemoval()
            storageProblem = false
        } catch { storageProblem = true }
    }

    public func pending(_ kind: FormKind, _ id: String? = nil) -> Bool {
        entry(key(kind, id)) != nil
    }

    fileprivate func key(_ kind: FormKind, _ id: String?) -> FormKey {
        let direct = FormKey(kind: kind, id: id)
        let creation = FormKey(kind: kind, id: nil)
        // The original can already have a separate pending edit. Keep both entry points reachable.
        if let id, entry(direct) == nil, entry(creation)?.target == id { return creation }
        return direct
    }

    fileprivate func entry(_ key: FormKey) -> FormAttempt? { journal?.attempts.first { $0.key == key } }
    fileprivate func generation(_ key: FormKey) -> Stamp {
        Stamp(scope: generations[key.kind, default: 0], version: versions[key, default: 0])
    }
    fileprivate func advance(_ key: FormKey) -> Stamp {
        versions[key, default: 0] += 1
        return generation(key)
    }
    fileprivate func active(_ key: FormKey, _ generation: Stamp) -> Bool {
        allowed.contains(key.kind) && self.generation(key) == generation
    }

    /// An agent or conversation can disappear while beginFormSave is still in flight.
    fileprivate func stage(_ record: FormAttempt, detach: Bool) throws {
        let key = record.key
        guard scope[key.kind]?.permits(record) != false else {
            versions[key, default: 0] += 1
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
        if attempt == nil, let old = entry(key) { rememberRemoval([old.localId.uuidString]) }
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
    // A write or edit in another instance retires this editor. The operation also changes on
    // discard and dispatch here, but stays the same when this editor receives a final keystroke.
    private var generation: FormDrafts.Stamp
    private(set) var operation = UUID()
    func owns(_ id: UUID) -> Bool { current && operation == id }
    private var resolved: FormAction?
    public var action: FormAction? {
        current ? resolved : FormDrafts.decision(.denied, changed: false, protectedWindow: false)
    }
    public var current: Bool { forms.active(key, generation) }
    public var pending: Bool { attempt != nil }
    var attempt: FormAttempt? { current ? forms.entry(key) : nil }
    public var creating: Bool { pending && attempt?.clientId != nil }
    public var waitingForList: Bool { attempt?.receipt != nil }
    public var needsClockCorrection: Bool { attempt?.correctionOffset != nil }
    public var conflict: Bool { attempt?.conflict == true }

    init(_ forms: FormDrafts, _ kind: FormKind, _ id: String?) {
        self.forms = forms
        key = forms.key(kind, id)
        generation = forms.generation(key)
        if let attempt, attempt.bound { resolved = .edit }
    }

    private func replace(_ record: FormAttempt?) {
        guard current else { return }
        generation = forms.advance(key)
        forms.put(key, record)
    }

    public func discard() {
        guard current else { return }
        operation = UUID()
        replace(nil)
        resolved = nil
    }

    func update(_ fields: FormFields, displayed: RoutineFields? = nil) {
        guard var old = attempt else { return }
        if old.bound, let displayed, case .routine(let latest) = fields {
            let changes = RoutineChange.changes(from: displayed, to: latest)
            if changes.isEmpty && fields == old.local { return }
            old.routineChanges = (old.routineChanges ?? []).union(changes)
        } else if fields == old.local { return }
        old.local = fields
        replace(old)
        if creating, old.receipt == nil, fields != old.sent { resolved = .confirm }
    }

    func permitsCreation(_ intent: FormIntent) -> Bool {
        guard current, creating, !waitingForList else { return false }
        return (intent == .retry && action == .retry) || (intent == .another && action == .confirm)
    }

    func stage(_ fields: FormFields, id: String?, revision: Double? = nil, destination: RoutineDestination? = nil,
               changes: Set<RoutineChange>? = nil, intent: FormIntent) async throws -> FormAttempt {
        guard current else { throw FormError.invalidated }
        if let old = attempt {
            guard old.target == id, old.local == fields else { throw FormError.invalidated }
            if old.clientId != nil {
                guard permitsCreation(intent) else { throw FormError.unavailable }
                if intent == .retry {
                    guard fields == old.sent else { throw FormError.unavailable }
                    generation = forms.advance(key)
                    operation = UUID()
                    resolved = nil
                    return old
                }
            }
        } else if intent != .save { throw FormError.unavailable }
        let before = generation
        let clientId = id == nil ? try await forms.begin() : nil
        guard current, before == generation, fields.kind == key.kind, fields.valid else { throw FormError.invalidated }
        let record = FormAttempt(key: key, target: id, revision: revision, clientId: clientId, started: Date(),
                                 destination: destination, routineChanges: changes, sent: fields, local: fields)
        guard record.valid else { throw FormError.invalidated }
        try forms.stage(record, detach: intent == .another)
        generation = forms.advance(key)
        operation = UUID()
        resolved = nil
        return record
    }

    func refusedSave(_ error: any Error) -> Bool {
        guard current, refused(error) else { return false }
        if refusedAs(error, "form-expired"), var old = attempt, old.clientId != nil {
            old.expired = true
            replace(old)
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
        replace(record)
    }

    func resolve(id: String, revision: Double? = nil, external: Bool = false, correctionOffset: Int? = nil) {
        guard var record = attempt else { return }
        let review = record.key.kind == .routine && record.clientId == nil && external
        let next = FormDrafts.decision(.found, changed: review || record.local != record.sent || record.bound || correctionOffset != nil, protectedWindow: false)
        if next == .done { discard() }
        else {
            if !record.bound, case .routine(let sent) = record.sent, case .routine(let local) = record.local {
                let originalEdits = review ? (record.routineChanges ?? []) : []
                record.routineChanges = originalEdits.union(RoutineChange.changes(from: sent, to: local))
            }
            record.target = id
            record.receipt = nil
            record.clientId = nil
            record.revision = revision
            record.bound = true
            record.conflict = external
            record.correctionOffset = correctionOffset
            replace(record)
        }
        resolved = next
    }

    /// A failed lookup still waits for the list. Only its id identifies a creation.
    func check<Item>(_ read: (String?) async -> Item?) async -> Item? {
        guard let old = attempt else { return nil }
        let checking = operation
        var id = old.target ?? old.receipt
        var answered = true
        if let clientId = old.clientId, id == nil {
            do {
                id = try await forms.lookup(key.kind, clientId)
                guard owns(checking) else { return nil }
                if let id, var latest = attempt {
                    latest.receipt = id
                    replace(latest)
                }
            } catch { answered = false }
        }
        guard owns(checking) else { return nil }
        let item = await read(id)
        guard owns(checking) else { return nil }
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
        guard owns(checking), let latest = attempt else { return nil }
        resolved = FormDrafts.decision(.unknown, changed: latest.sent != latest.local, protectedWindow: safe)
        return nil
    }
}
