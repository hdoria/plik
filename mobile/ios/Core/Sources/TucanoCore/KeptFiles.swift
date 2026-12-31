import Foundation

/// What was brought of the files on the screens, by path, while the app runs. Only of the ones there now: a file that
/// goes, with its conversation or without it, leaves nothing here, nor does one that ends coming after that.
public struct KeptFiles: Sendable {
    private var kept: [String: Data] = [:]
    private var here: Set<String> = []
    public init() {}

    /// The files there are now.
    public mutating func only(_ paths: some Sequence<String>) {
        here = Set(paths)
        kept = kept.filter { here.contains($0.key) }
    }

    public subscript(path: String) -> Data? { kept[path] }

    public mutating func put(_ path: String, _ data: Data) {
        if here.contains(path) { kept[path] = data }
    }

    public mutating func drop(_ path: String) { kept[path] = nil }
}
