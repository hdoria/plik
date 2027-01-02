import Foundation
import Testing
@testable import TucanoCore

struct PendingSendTests {
    @MainActor @Test("a copy under another name cannot bring back a discarded send")
    func discard() throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let draft = ChatDraft(text: "Hello") { _ in }
        draft.docs = [("Note", Data([1]))]
        let item = PendingSend(conversation: "c", thread: nil, text: draft.text, media: LocalMedia(draft))
        let original = folder.appending(path: "send-" + item.id.uuidString)
        let copy = folder.appending(path: "send-" + UUID().uuidString)
        try JSONEncoder().encode(item).write(to: original)
        try FileManager.default.copyItem(at: original, to: copy)
        let restored = PendingSend.recover([copy, original])
        #expect(restored.map(\.id) == [item.id])
        #expect(restored.first?.media.docs.first?.data == Data([1]))
        try FileManager.default.removeItem(at: folder.appending(path: item.fileName))
        #expect(PendingSend.recover([copy]).isEmpty)
        #expect(FileManager.default.fileExists(atPath: copy.path))

        var interrupted = item
        interrupted.state = .sending
        try JSONEncoder().encode(interrupted).write(to: original)
        #expect(PendingSend.recover([copy, original]).map(\.state) == [.failed])
    }
}
