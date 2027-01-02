import Observation

/// Where the first message of a thread is. `here`: on this phone. `gone`: the server said that it is no longer there.
/// `looking`: the server is still to say. `unsure`: it couldn't be asked, and nobody knows.
public enum ThreadStanding: Sendable { case gone, here, looking, unsure }

/// What one question to the server brought. `stale`: a whole state came meanwhile, and the answer is from before it.
public enum ThreadLook: Sendable { case gone, here, stale, unsure }

/// The first messages of threads that are not on this phone, and what the server said of them. A thread without its first
/// message shows nothing in its place, and takes no reply: an older server would write it in the channel. Only the server
/// says that one is gone. The Store asks, and the screens show it.
@MainActor @Observable
public final class ThreadRoots {
    /// How many times one look asks, when a whole state keeps coming first.
    private static let mostAsked = 3
    private enum Told { case gone, unsure }
    private var told: [String: Told] = [:]
    @ObservationIgnored private var looks: [String: Task<Void, Never>] = [:]
    /// How many times what was said stopped holding (opened). With each, a screen still looking asks again: what the last
    /// question brought may have gone before it was ever drawn.
    public private(set) var round = 0

    public init() {}

    /// `root`: the message with this id, if it is here. `online`: there is a line to ask through, or one is opening.
    public func standing(_ rootId: String, in conversationId: String, root: Message?, online: Bool) -> ThreadStanding {
        if let root { return root.conversationId == conversationId ? .here : .gone }
        switch told[rootId] {
        case .gone: return .gone
        case .unsure: return .unsure
        case nil: return online ? .looking : .unsure
        }
    }

    /// Where a reply that waited may go. `sure`: the first message is here as the server has it (History.sure). One from an
    /// older page may have been deleted since: the server is asked, and until it answers the reply stays, even with the
    /// thread on the screen.
    public static func forReply(sure: @MainActor () -> Bool, look: @MainActor () async -> ThreadStanding) async -> ThreadStanding {
        if sure() { return .here }
        let found = await look()
        return found == .here && !sure() ? .unsure : found
    }

    /// Deleted for good, the server said.
    public func removed(_ ids: [String]) {
        for id in ids { told[id] = .gone }
    }

    /// A whole state came, or this person left: what was said before may not hold any more.
    public func opened() {
        told = [:]
        round += 1
    }

    /// Asks for one, a single time for whoever waits for it. A question that fails leaves it in doubt.
    public func look(_ rootId: String, _ ask: @escaping @MainActor () async throws -> ThreadLook) async {
        if let going = looks[rootId] {
            await going.value
            return
        }
        if told[rootId] == .unsure { told[rootId] = nil }
        let going = Task { await self.finish(rootId, ask) }
        looks[rootId] = going
        await going.value
    }

    private func finish(_ rootId: String, _ ask: @MainActor () async throws -> ThreadLook) async {
        var found = ThreadLook.stale
        for _ in 0..<Self.mostAsked where found == .stale {
            do { found = try await ask() } catch { found = .unsure }
        }
        looks[rootId] = nil
        switch found {
        case .here: told[rootId] = nil
        case .gone: told[rootId] = .gone
        case .stale, .unsure: if told[rootId] != .gone { told[rootId] = .unsure }
        }
    }
}
