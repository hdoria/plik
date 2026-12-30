import Foundation

/// Keep the saved metadata even when a token is temporarily unavailable.
@MainActor
public final class ServerIndex<Record: Codable & Identifiable> {
    public private(set) var list: [Record] = []
    private let defaults: UserDefaults
    private let key = "servers"
    private var snapshot: NSObject?
    private var hidden: [Record] = []
    private var damaged = false

    public init(defaults: UserDefaults, readable: (Record) -> Bool) {
        self.defaults = defaults
        snapshot = defaults.object(forKey: key) as? NSObject
        guard let snapshot else { return }
        let decoder = JSONDecoder()
        let records: [Record]
        if let data = snapshot as? Data, let decoded = try? decoder.decode([Record].self, from: data) {
            records = decoded
        } else {
            damaged = true
            records = Self.salvage(snapshot as? Data, with: decoder)
        }
        for record in records {
            if readable(record) { list.append(record) }
            else { hidden.append(record) }
        }
    }

    private static func salvage(_ data: Data?, with decoder: JSONDecoder) -> [Record] {
        guard let data,
              let rows = try? JSONSerialization.jsonObject(with: data) as? [Any] else { return [] }
        return rows.compactMap { row in
            guard let data = try? JSONSerialization.data(withJSONObject: row, options: .fragmentsAllowed) else { return nil }
            return try? decoder.decode(Record.self, from: data)
        }
    }

    /// Use the current records first and keep ids from the last save until a removal is persisted.
    public func accounts(including current: [Record]) -> [Record] {
        let ids = Set(current.map(\.id))
        return current + (list + hidden).filter { !ids.contains($0.id) }
    }

    private func retained(excluding current: [Record]) -> [Record] {
        let ids = Set(current.map(\.id))
        return hidden.filter { !ids.contains($0.id) }
    }

    @discardableResult public func write(_ next: [Record]) -> Bool {
        guard (defaults.object(forKey: key) as? NSObject) == snapshot else { return false }
        let retained = retained(excluding: next)
        guard let data = try? JSONEncoder().encode(retained + next) else { return false }
        if damaged, let snapshot {
            let archive = key + ".unreadable." + UUID().uuidString
            defaults.set(snapshot, forKey: archive)
            guard (defaults.object(forKey: archive) as? NSObject) == snapshot else { return false }
            damaged = false
        }
        defaults.set(data, forKey: key)
        guard defaults.data(forKey: key) == data else { return false }
        snapshot = data as NSData
        hidden = retained
        list = next
        return true
    }
}
