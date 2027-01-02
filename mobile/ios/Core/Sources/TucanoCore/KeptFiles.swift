import Foundation

/// What was brought of the files on the screens, by path, while the app runs. Only of the ones there now: a file that
/// goes, with its conversation or without it, leaves nothing here, nor does one that ends coming after that.
public struct KeptFiles: Sendable {
    private var kept: [String: (data: Data, used: Int)] = [:]
    private var here: Set<String> = []
    private var uses = 0
    private var weight = 0
    private let most: Int

    /// With a `most`, in bytes, the ones used last are what stays within it.
    public init(most: Int = .max) { self.most = most }

    /// The files there are now.
    public mutating func only(_ paths: some Sequence<String>) {
        here = Set(paths)
        for path in kept.keys where !here.contains(path) { drop(path) }
    }

    public subscript(path: String) -> Data? { kept[path]?.data }

    /// The same, for who needs it: it counts as used now.
    public mutating func use(_ path: String) -> Data? {
        guard let file = kept[path] else { return nil }
        uses += 1
        kept[path]?.used = uses
        return file.data
    }

    public mutating func put(_ path: String, _ data: Data) {
        drop(path)
        guard here.contains(path) else { return }
        uses += 1
        kept[path] = (data, uses)
        weight += data.count
        while weight > most, let oldest = kept.filter({ $0.key != path }).min(by: { $0.value.used < $1.value.used })?.key { drop(oldest) }
    }

    public mutating func drop(_ path: String) {
        if let file = kept.removeValue(forKey: path) { weight -= file.data.count }
    }
}
