import Foundation

/// The list is separate from the Keychain. A failed read must never turn the next addition
/// into a replacement for a list we could not fully access when the app started.
@MainActor
public final class ServerIndex<Record: Codable> {
    public private(set) var list: [Record] = []
    private let defaults: UserDefaults
    private let key = "servers"
    private var snapshot: Data?
    private var complete = false

    public init(defaults: UserDefaults, readable: (Record) -> Bool) {
        self.defaults = defaults
        guard let value = defaults.object(forKey: key) else {
            complete = true
            return
        }
        guard let data = value as? Data, let saved = try? JSONDecoder().decode([Record].self, from: data) else { return }
        list = saved.filter(readable)
        complete = list.count == saved.count
        snapshot = data
    }

    @discardableResult public func write(_ next: [Record]) -> Bool {
        guard complete, defaults.data(forKey: key) == snapshot,
              snapshot != nil || defaults.object(forKey: key) == nil,
              let data = try? JSONEncoder().encode(next) else { return false }
        defaults.set(data, forKey: key)
        guard defaults.data(forKey: key) == data else { return false }
        snapshot = data
        list = next
        return true
    }
}
