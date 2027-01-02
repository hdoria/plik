import Foundation

public struct LocalMedia: Codable {
    public struct Part: Codable {
        public let name: String
        public let mime: String?
        public let data: Data
    }
    public let images: [Part]
    public let docs: [Part]

    @MainActor public init(_ draft: ChatDraft) {
        images = draft.images.map { Part(name: $0.name, mime: $0.mime, data: $0.data) }
        docs = draft.docs.map { Part(name: $0.name, mime: nil, data: $0.data) }
    }

    @MainActor public func restore(_ draft: ChatDraft) {
        draft.images = images.map { ($0.name, $0.mime ?? "image/jpeg", $0.data) }
        draft.docs = docs.map { ($0.name, $0.data) }
    }
}

public struct PendingSend: Identifiable, Codable {
    public enum State: String, Codable { case queued, sending, failed }
    public var state = State.queued
    public private(set) var id = UUID()
    public private(set) var created = Date()
    public let conversation: String
    public let thread: String?
    public let text: String
    public let media: LocalMedia

    public init(conversation: String, thread: String?, text: String, media: LocalMedia) {
        self.conversation = conversation
        self.thread = thread
        self.text = text
        self.media = media
    }

    public var fileName: String { "send-" + id.uuidString }

    public static func recover(_ files: [URL]) -> [PendingSend] {
        var pending: [PendingSend] = []
        for file in files where file.lastPathComponent.hasPrefix("send-") {
            // Discard removes only the file we would write. A copy would come back on every launch.
            guard var item = try? JSONDecoder().decode(PendingSend.self, from: Data(contentsOf: file)),
                  item.fileName == file.lastPathComponent else { continue }
            if item.state == .sending { item.state = .failed }
            pending.append(item)
        }
        pending.sort { $0.created < $1.created }
        return pending
    }
}
