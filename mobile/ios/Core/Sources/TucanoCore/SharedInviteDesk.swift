import Foundation
import Observation

/// The link that lets several people in: what became of the last one, making another and turning it off. The owner's and
/// administrators' alone. The screens draw what it says.
@MainActor @Observable
public final class SharedInviteDesk {
    /// Why a link can't be made now: what the person may do changed, what they picked is gone, this server sends no email,
    /// or no one knows yet what link is there.
    public enum Block: Sendable { case choices, mail, rights, unread }
    /// How turning it off ended. `unsure`: the answer never came, and what is there now doesn't show it off, or can't be read.
    public enum TurnedOff: Sendable { case done, unsure }

    /// As the server last said it; nil until it does, and when it says no.
    public private(set) var state: SharedInviteState?
    /// The last reading failed.
    public private(set) var lost = false
    /// One is on its way.
    public private(set) var sending = false
    /// The answer to the last one never came: it may have been made, and the link of now may be it.
    public private(set) var unsure = false
    /// The link is being turned off.
    public private(set) var closing = false

    private var ready: MadeInvite?
    /// The link made went with the right to make it.
    private var taken = false
    private var rights: InviteRights?
    /// Goes up when the person signs out: an answer asked before is no one's.
    @ObservationIgnored private var session = 0
    @ObservationIgnored private var reads = Reread()
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private let line: any InviteLine
    @ObservationIgnored private let origin: URL

    public init(_ line: any InviteLine, origin: URL) {
        self.line = line
        self.origin = origin
    }

    /// What the sheet shows, as of an invite for one person.
    public var face: InviteDesk.Face {
        if taken { return .taken }
        guard let ready else { return .form }
        return rights == nil ? .waiting : .link(ready)
    }

    /// What the person may do now; nil while no one knows. Who may no longer know of the link is left with nothing of it.
    public func follow(_ now: InviteRights?) {
        rights = now
        if now?.shares == false {
            state = nil
            lost = false
        }
        loseLink()
    }

    /// The link just made, once they could no longer make it: the server turned it off.
    private func loseLink() {
        guard ready != nil, let rights, !makes(rights) else { return }
        ready = nil
        taken = true
    }

    private func makes(_ r: InviteRights) -> Bool { r.shares && r.issues }

    public func blocked(_ draft: InviteDraft, opened: InviteRights, now: InviteRights?, here: InviteChoices) -> Block? {
        guard let now, now.role == opened.role, makes(now) else { return .rights }
        guard let state else { return .unread }
        guard state.available else { return .mail }
        return draft.forSeveral.stale(here) ? .choices : nil
    }

    /// The link, now in `face`, or nil when nothing was sent or no one knows if it was made (`unsure`). `seen`: the one on
    /// the person's screen, the only one this may take the place of. Throws the server's no, with the link of now read.
    @discardableResult
    public func make(_ draft: InviteDraft, opened: InviteRights, now: InviteRights?, here: InviteChoices, seen: SharedInvite?) async throws -> MadeInvite? {
        guard !sending, case .form = face, blocked(draft, opened: opened, now: now, here: here) == nil else { return nil }
        let asked = session
        let choices = draft.forSeveral
        var params = choices.params(opened).filter { $0.key == "access" || $0.key == "teams" }
        if let seen { params["replaces"] = .string(seen.id) }
        sending = true
        unsure = false
        do {
            guard let answer = try await line.request("createSharedInvite", params)?.decode(NewInvite.self),
                  let link = inviteLink(origin: origin, code: answer.code) else { throw URLError(.badServerResponse) }
            guard asked == session else { return nil }
            ready = MadeInvite(invite: answer.id, link: link, name: "", email: "", mail: nil, summary: choices.summary(opened, teams: here.teams))
            loseLink()
            sending = false
            return ready
        } catch {
            guard asked == session else { return nil }
            unsure = !refused(error)
            // Another may be there now: someone else's, or this one with its answer lost.
            await read()
            guard asked == session else { return nil }
            sending = false
            if refused(error) { throw error }
            return nil
        }
    }

    /// Turns off the link on screen, and reads what became of it. A no, or an answer that never came, says nothing by itself:
    /// with no link there any more it is off. Otherwise it throws the no, and a lost answer leaves it in doubt. nil when one
    /// is on its way.
    @discardableResult
    public func turnOff(_ link: SharedInvite) async throws -> TurnedOff? {
        guard !closing else { return nil }
        let asked = session
        var failure: (any Error)?
        closing = true
        do { _ = try await line.request("closeSharedInvite", ["id": .string(link.id)]) } catch { failure = error }
        guard asked == session else { return nil }
        if failure == nil, state?.link?.id == link.id { state = state?.off }
        await read()
        guard asked == session else { return nil }
        closing = false
        guard let failure, state == nil || state?.link != nil else { return .done }
        if refused(failure) { throw failure }
        return .unsure
    }

    /// What became of the link, one reading at a time: an answer from before the latest news is not shown.
    /// It goes on when the screen that asked is gone.
    public func read() async {
        guard rights?.shares == true else { return }
        if reads.ask() { reading = Task { await readOnce() } } else { reads.told() }
        await reading?.value
    }

    /// Signed out: nothing of the link stays, and what is on its way comes to nothing.
    public func close() {
        session += 1
        state = nil
        ready = nil
        rights = nil
        lost = false
        sending = false
        unsure = false
        closing = false
        taken = false
        reads = Reread()
    }

    private func readOnce() async {
        let asked = session
        var said: SharedInviteState?
        var kept = false
        do { said = try await line.request("sharedInvite", [:])?.decode(SharedInviteState.self) } catch { kept = !refused(error) }
        guard asked == session else { return }
        let (keep, again) = reads.ended()
        if keep, rights?.shares != false {
            lost = said == nil
            state = said ?? (kept ? state : nil)
        }
        if again, reads.ask() { await readOnce() }
    }
}
