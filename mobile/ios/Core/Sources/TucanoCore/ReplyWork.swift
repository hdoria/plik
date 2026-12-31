import Foundation

/// Part of the authorized reply snapshot. No independent cache or execution state.
public struct ReplyWork: Decodable, Hashable, Sendable {
    public struct Stage: Decodable, Hashable, Sendable {
        public let at: Int64
        public let kinds: [String]
    }

    private struct History: Decodable {
        let showAt: Int64
        let stages: [Stage]
        let requestText: String?
        let batch: String?
    }

    private struct Step: Decodable { let kind: String }
    public let current: String?
    public let start: Int64
    public let end: Int64?
    public let showAt: Int64
    public let stages: [Stage]
    public let requestText: String?
    public let batch: String?

    private enum Key: String, CodingKey { case createdAt, finishedAt, work, step }

    public init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: Key.self)
        current = try? fields.decode(Step.self, forKey: .step).kind
        start = try fields.decode(Int64.self, forKey: .createdAt)
        end = try fields.decodeIfPresent(Int64.self, forKey: .finishedAt)
        let history = try fields.decode(History.self, forKey: .work)
        showAt = history.showAt
        requestText = history.requestText
        batch = history.batch
        stages = [Stage(at: start, kinds: [])] + history.stages
    }

    public func visible(at now: Int64) -> Bool { (end ?? now) >= showAt }

    public func elapsed(at now: Int64, stage index: Int? = nil) -> String {
        let next = index.flatMap { stages.indices.contains($0 + 1) ? stages[$0 + 1].at : nil }
        let from = index.map { stages[$0].at } ?? start
        let to = next ?? end ?? now
        let seconds = max(0, max(0, to) - max(0, from)) / 1000
        return String(format: "%lld:%02lld", seconds / 60, seconds % 60)
    }
}
