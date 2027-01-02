import Foundation
import Observation

// The team of agents that came with the installation, for its owner (docs/first-setup.md, "A team that came with the
// installation"). The server keeps the file, and the phone only its id: what goes back is what was seen. (ReadyTeam.ts)

/// The file that waits, by its `id`: what it brings, or why it can't come in now.
public struct ReadyTeam: Sendable, FileWords {
    public let id: String
    public let preview: FilePreview?
    /// The server's words, which may name what is in the file.
    public let refused: String?

    /// Nil when none waits. Bringing it takes all of the file, so a preview that doesn't say its routines and channels is no preview.
    init?(_ json: JSON?) throws {
        guard let json, json != .null else { return nil }
        guard let id = json["id"]?.string, !id.isEmpty else { throw Unreadable() }
        self.id = id
        guard let told = json["preview"], told != .null else {
            guard let why = json["refused"]?.string else { throw Unreadable() }
            (preview, refused) = (nil, why)
            return
        }
        let preview = try told.decode(FilePreview.self)
        guard preview.team != nil, !preview.agents.isEmpty else { throw Unreadable() }
        (self.preview, refused) = (preview, nil)
    }

    private struct Unreadable: Error {}
}

/// The first of the team, and how many came with it.
public struct Brought: Equatable, Sendable {
    public let agents: [Imported]
    public let channels, routines: Int

    private struct Answer: Decodable {
        let agents: [Imported]
        let channels, routines: Int?
    }

    /// Nil: nothing waited any more, as when another device chose first.
    init?(_ json: JSON?) throws {
        guard let json, json != .null else { return nil }
        let came = try json.decode(Answer.self)
        (agents, channels, routines) = (came.agents, came.channels ?? 0, came.routines ?? 0)
    }
}

/// The team that waits and what its owner does about it, once: what was seen comes in, all of it, or is turned down.
@MainActor @Observable
public final class ReadyTeamDesk {
    public enum Choice: Sendable { case bring, refuse }

    /// Nothing waits any more: what came in by this phone, or nil when it was turned down or chosen elsewhere.
    public struct Over: Equatable, Sendable { public let brought: Brought? }

    public private(set) var team: ReadyTeam?
    public private(set) var reading = false
    /// The choice on its way.
    public private(set) var choosing: Choice?
    /// The answer to this choice never came, nor what waits since: nothing else is asked until that is read (`read`).
    public private(set) var unsure: Choice?
    public private(set) var over: Over?

    /// Goes up at each reading, and as it closes: an answer to the one before is no one's.
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private var closed = false
    @ObservationIgnored private let line: any InviteLine

    public init(_ line: any InviteLine) { self.line = line }

    /// What waits now. Throws the server's reason, or that there was no answer.
    public func read() async throws {
        guard !closed, choosing == nil, over == nil else { return }
        turn += 1
        let asked = turn
        reading = true
        defer { if asked == turn { reading = false } }
        do {
            let team = try await waiting()
            if asked == turn { shows(team) }
        } catch {
            if asked == turn { throw error }
        }
    }

    /// Brings in the one that was read, by its `id`. Throws the server's no, or that there was no answer and it still waits.
    public func bring(_ id: String) async throws {
        guard team?.preview != nil else { return }
        try await choose(.bring, id) { [line] in try Brought(try await line.request("bringReadyTeam", ["id": .string(id)])) }
    }

    /// Turns down the one that was read: the server deletes the file. Throws as `bring` does.
    public func refuse(_ id: String) async throws {
        try await choose(.refuse, id) { [line] in
            _ = try await line.request("refuseReadyTeam", ["id": .string(id)])
            return nil
        }
    }

    /// Signed out, or no longer theirs to choose: nothing stays, and what is on its way comes to nothing.
    public func close() {
        closed = true
        turn += 1
        team = nil
        reading = false
        choosing = nil
        unsure = nil
    }

    private func waiting() async throws -> ReadyTeam? { try ReadyTeam(try await line.request("readyTeam", [:])) }

    private func shows(_ team: ReadyTeam?) {
        self.team = team
        unsure = nil
        if team == nil { over = Over(brought: nil) }
    }

    private func choose(_ what: Choice, _ id: String, _ send: @MainActor () async throws -> Brought?) async throws {
        // Another may have come by now that isn't drawn yet: it has to be read first.
        guard !closed, team?.id == id, !reading, choosing == nil, unsure == nil, over == nil else { return }
        let asked = turn
        choosing = what
        defer { if asked == turn { choosing = nil } }
        do {
            let came = try await send()
            if asked == turn { over = Over(brought: came) }
        } catch let no {
            guard asked == turn else { return }
            // A no or no answer, it may be another file by now, or nothing, when the choice did get there.
            do {
                let now = try await waiting()
                guard asked == turn else { return }
                shows(now)
            } catch {
                guard asked == turn else { return }
                guard refused(no) else {
                    unsure = what
                    return
                }
            }
            if over == nil { throw no }
        }
    }
}
