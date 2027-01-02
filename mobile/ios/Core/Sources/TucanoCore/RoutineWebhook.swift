import Foundation
import Observation

public struct RoutineWebhookView: Decodable, Equatable, Sendable {
    public struct Hook: Decodable, Equatable, Sendable {
        public let id: String
        public let repository: String
        public let url: String
    }

    public struct Delivery: Decodable, Equatable, Identifiable, Sendable {
        public enum Status: String, Decodable, Sendable { case accepted, ignored }
        public enum Execution: String, Decodable, Sendable { case pending, running, done, failed, refused, cancelled }

        public let id: String
        public let at: Double
        public let status: Status
        public let execution: Execution?
    }

    public let manageable: Bool
    public let hook: Hook?
    public let deliveries: [Delivery]
}

@MainActor public protocol RoutineWebhookServer: InviteLine {
    var servesRoutineWebhooks: Bool { get }
    var routines: [Routine] { get }
    var isLive: Bool { get }
}

@MainActor @Observable
public final class RoutineWebhookShelf {
    public enum Notice: Equatable { case unavailable, refused, unconfirmed }

    public struct EditTarget: Equatable, Sendable {
        fileprivate let generation: Int
        fileprivate let hookID: String?
    }

    private enum Edit { case configure(String), remove }

    private struct Configured: Decodable {
        let view: RoutineWebhookView
        let secret: String
    }

    private struct InvalidAcknowledgement: Error {}

    private weak var server: (any RoutineWebhookServer)?
    private let original: Routine
    private var generation = 0
    private var needsRead = false
    private var mutating = false
    private var hookHint = 0
    private var checkedHint = 0
    private var issuedSecret: (hookID: String, value: String, copied: Bool)?
    private var pendingEdit: (edit: Edit, target: EditTarget)?

    public private(set) var view: RoutineWebhookView?
    public private(set) var notice: Notice?
    /// A feed hint can arrive before the configuration reply. Wait for a view that checks the latest hint and confirms access.
    public var secret: String? {
        guard liveServer != nil, hookHint == checkedHint, let issuedSecret,
              view?.manageable == true, view?.hook?.id == issuedSecret.hookID else { return nil }
        return issuedSecret.value
    }
    public private(set) var busy = false
    /// A change is on its way, or goes as soon as a read ends. Its answer may bring a secret that is shown only once.
    public var waiting: Bool { liveServer != nil && (mutating || pendingEdit != nil) }
    /// Closing now loses a secret that nobody copied. It counts also while a read hides it.
    public var uncopied: Bool { issuedSecret?.copied == false }

    public init(_ server: any RoutineWebhookServer, _ routine: Routine) {
        self.server = server
        original = routine
    }

    public func load() async {
        guard let server = liveServer else { return }
        guard !busy else { needsRead = true; return }
        let current = generation
        busy = true
        if notice == .unavailable { notice = nil }
        await read(server, current: current)
        await finish(current)
    }

    /// Capture which hook the person saw before they confirm an edit.
    public func editTarget(for hookID: String?) -> EditTarget? {
        guard liveServer != nil, let view, view.manageable, view.hook?.id == hookID,
              hookHint == checkedHint, !busy else { return nil }
        return EditTarget(generation: generation, hookID: hookID)
    }

    public func configure(_ repository: String, targeting target: EditTarget) async {
        let repository = repository.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !repository.isEmpty else { return }
        await change(.configure(repository), targeting: target)
    }

    public func remove(targeting target: EditTarget) async {
        guard target.hookID != nil else { return }
        await change(.remove, targeting: target)
    }

    /// This secret is on the clipboard. A newer one still has to be copied.
    public func copied(_ secret: String) {
        if issuedSecret?.value == secret { issuedSecret?.copied = true }
    }

    public func dismissSecret() { issuedSecret = nil }

    public func forget() {
        issuedSecret = nil
        hide()
    }

    /// The line closed. A change that got no answer is checked when it opens again. An issued secret can't be asked for twice:
    /// it stays, out of sight, until a read says whether this is still its hook and this person may still manage it.
    public func disconnected() {
        let unconfirmed = mutating || notice == .unconfirmed
        hide()
        if unconfirmed { notice = .unconfirmed }
    }

    private func hide() {
        generation += 1
        hookHint = 0
        checkedHint = 0
        needsRead = false
        mutating = false
        busy = false
        view = nil
        notice = nil
        pendingEdit = nil
    }

    public func stop() {
        forget()
        server = nil
    }

    public func heard(_ event: Event, before: Conversation?) {
        let routine = server?.routines.first { $0.id == original.id } ?? original
        switch event {
        case .conversation(let conversation) where conversation.id == routine.conversationId && before?.audienceLike(conversation) != true:
            forget()
        case .people, .agentAccess:
            forget()
        case .conversationRemoved(let id) where id == routine.conversationId:
            unavailable()
            return
        case .routineRemoved(let id) where id == original.id:
            unavailable()
            return
        case .agent(let agent) where agent.id == routine.agentId:
            if agent.archived || agent.deleted {
                unavailable()
                return
            }
        case .routinesChanged:
            hookHint += 1
            if busy {
                needsRead = true
                return
            }
        case .agentReplies(let id, _) where id == routine.conversationId: break
        case .routine(let changed) where changed.id == original.id:
            forget()
        default: return
        }
        Task { await load() }
    }

    private func unavailable() {
        forget()
        notice = .unavailable
    }

    private var liveServer: (any RoutineWebhookServer)? {
        guard let server, server.isLive, server.servesRoutineWebhooks else { return nil }
        return server
    }

    private func accepts(_ current: Int) -> Bool { generation == current && liveServer != nil }

    private func read(_ server: any RoutineWebhookServer, current: Int) async {
        let hintAtRequest = hookHint
        do {
            let next = try decode(try await server.request("routineWebhook", ["id": .string(original.id)]), as: RoutineWebhookView.self)
            guard accepts(current), hintAtRequest == hookHint else { return }
            show(next)
            checkedHint = hintAtRequest
        } catch {
            guard accepts(current), hintAtRequest == hookHint else { return }
            view = nil
            pendingEdit = nil
            if refused(error) { issuedSecret = nil }
            if notice == nil { notice = .unavailable }
        }
    }

    private func change(_ edit: Edit, targeting target: EditTarget) async {
        guard let server = liveServer, generation == target.generation, !mutating else { return }
        // A background refresh may begin after a confirmation dialog opens.
        if busy || hookHint != checkedHint {
            if pendingEdit == nil { pendingEdit = (edit, target) }
            if !busy { await load() }
            return
        }
        guard editTarget(for: target.hookID) == target else {
            if view?.manageable == true { notice = .refused }
            return
        }
        var params = ["id": JSON.string(original.id)]
        if let hookID = target.hookID { params["expected"] = .string(hookID) }
        let current = generation
        issuedSecret = nil
        notice = nil
        mutating = true
        busy = true
        do {
            switch edit {
            case .configure(let repository):
                params["repository"] = .string(repository)
                let answer = try await server.request("configureRoutineWebhook", params)
                guard accepts(current) else { return }
                let configured = try decode(answer, as: Configured.self)
                guard configured.view.manageable, let hook = configured.view.hook, !configured.secret.isEmpty else {
                    throw InvalidAcknowledgement()
                }
                show(configured.view)
                issuedSecret = (hookID: hook.id, value: configured.secret, copied: false)
            case .remove:
                let answer = try await server.request("removeRoutineWebhook", params)
                guard accepts(current) else { return }
                let removed = try decode(answer, as: RoutineWebhookView.self)
                guard removed.manageable, removed.hook == nil else { throw InvalidAcknowledgement() }
                show(removed)
            }
        } catch {
            guard accepts(current) else { return }
            self.view = nil
            notice = refused(error) ? .refused : .unconfirmed
            // The server may have made the change. Only a read can follow a lost answer.
            await read(server, current: current)
        }
        await finish(current)
    }

    private func decode<T: Decodable>(_ answer: JSON?, as type: T.Type) throws -> T {
        guard let answer else { throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "Missing webhook response")) }
        return try answer.decode(type)
    }

    private func show(_ next: RoutineWebhookView) {
        if let pendingEdit, !next.manageable || next.hook?.id != pendingEdit.target.hookID {
            self.pendingEdit = nil
            if next.manageable { notice = .refused }
        }
        if !next.manageable || issuedSecret?.hookID != next.hook?.id { issuedSecret = nil }
        view = next
    }

    private func finish(_ current: Int) async {
        guard accepts(current) else { return }
        mutating = false
        busy = false
        if needsRead {
            needsRead = false
            await load()
        } else if let pendingEdit {
            self.pendingEdit = nil
            await change(pendingEdit.edit, targeting: pendingEdit.target)
        }
    }
}
