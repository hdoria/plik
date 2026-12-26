/// What a button asked for that the whole state shows, for when its answer never comes. The memories are those a screen
/// showed from that state: one that is no longer in it is gone. (StateDoubt.ts)
public enum AskedOfState: Sendable {
    case routine(String, on: Bool)
    case watch(String, by: String?, on: Bool)
    case forget(String)
    case purge(String)
    case confirm(String, since: Double)

    /// Whether the state, read after it was asked for, has it. False says nothing: the server may still be at it.
    public func shown(routines: [Routine], memories: [Memory]) -> Bool {
        switch self {
        case .routine(let id, let on): return routines.first { $0.id == id }?.enabled == on
        case .watch(let id, let by, let on):
            guard let by else { return false }
            return routines.first { $0.id == id }?.watchers.contains(by) == on
        case .forget(let id): return memories.first { $0.id == id }?.state == "forgotten"
        case .purge(let id): return !memories.contains { $0.id == id }
        case .confirm(let id, let since): return memories.contains { $0.id == id && $0.confirmedAt > since }
        }
    }
}
