import Foundation

/// The package of another app is bytes, and only the server opens it. It goes where the text of a file does, as
/// base64 after `start` (the server's AGENT_FILE_PACKED). `bytes`: the most it takes, as it comes.
public enum AgentPackage {
    public static let bytes = 1_048_576
    static let start = "data:application/gzip;base64,"

    /// A package, as a call takes it. Nil for anything else: its first two bytes say so.
    static func text(_ data: Data) throws -> String? {
        guard data.starts(with: [0x1F, 0x8B]) else { return nil }
        guard data.count <= bytes else { throw FileProblem.packed }
        return start + data.base64EncodedString()
    }
}

/// The other app whose package it is, and what of it stays there.
public struct FileOrigin: Sendable, FileWords {
    /// All of one kind. `more`: how many there are besides.
    public struct Out: Decodable, Sendable, FileWords {
        public let what: String
        public let names: [String]
        public let more: Int?
    }

    public let from: String
    public let out: [Out]

    private struct Answer: Decodable { let from: String?; let out: [Out]? }

    /// Nil for a file of agents, and from a server that reads no other.
    init?(_ json: JSON) throws {
        let a = try json.decode(Answer.self)
        guard let from = a.from else { return nil }
        self.from = from
        out = a.out ?? []
    }
}
