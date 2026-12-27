import Foundation
import Testing
@testable import TucanoCore

@MainActor @Suite(.serialized) final class DraftFilesTests {
    private let folder = FileManager.default.temporaryDirectory.appending(path: "drafts-" + UUID().uuidString)
    private let files: DraftFiles
    private var here: Set<String>? = ["c", "d"]
    private var asked: [String] = []
    /// The messages of each conversation, a page of two at a time as the server has them, from the last.
    private var server: [String: [(String, Double)]] = ["c": [("c1", 10), ("c2", 20), ("c3", 30)], "d": [("d1", 10)]]
    private struct Gone: Error {}

    init() throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        files = DraftFiles(folder)
    }
    deinit { try? FileManager.default.removeItem(at: folder) }

    private func put(_ name: String, _ text: String) throws { try Data(text.utf8).write(to: folder.appending(path: name)) }
    private func before(_ keys: String...) throws { for key in keys { try put(DraftFiles.oldName(key), key) } }
    private func now(_ keys: String...) throws { for key in keys { try put(DraftFiles.name(key), key) } }
    private var names: Set<String> { Set((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []) }
    private func text(_ key: String) -> String? { files.read(key).map { String(decoding: $0, as: UTF8.self) } }
    private func page(_ id: String, _ before: Double) throws -> (messages: [Message], since: Double?) {
        asked.append(id)
        let rows = (server[id] ?? []).filter { $0.1 < before }.suffix(2)
        guard server[id] != nil else { throw Gone() }
        let messages = try rows.map { try JSONDecoder().decode(Message.self, from: Data(#"{"id":"\#($0.0)","conversationId":"\#(id)","at":\#($0.1)}"#.utf8)) }
        return (messages, rows.count < 2 ? 0 : rows.first?.1)
    }
    private func settle(_ known: String...) async {
        await files.settle(known: known, here: { self.here }) { id, before in try self.page(id, before) }
    }

    @Test("one with the old name gets the new one, from what is here or from any page of the server")
    func moved() async throws {
        try before("c|", "c|c1", "d|d1")
        await settle("c|", "d|", "d|d1")
        #expect(names == [DraftFiles.name("c|"), DraftFiles.name("c|c1"), DraftFiles.name("d|d1")])
        #expect(["c|", "c|c1", "d|d1"].map(text) == ["c|", "c|c1", "d|d1"])
        #expect(asked == ["c", "c"]) // it stops once each has a name
    }

    @Test("one of nothing this person has goes, once every message was looked at")
    func ended() async throws {
        try before("c|c1", "lost|x", "c|deleted")
        try now("c|c2")
        try put("send-1", "mine")
        await settle()
        #expect(names == [DraftFiles.name("c|c1"), DraftFiles.name("c|c2"), "send-1"])
        #expect(asked == ["c", "c", "d"])
        await settle()
        #expect(asked.count == 3) // with none left, nothing is asked
    }

    @Test("with a page that does not come, or does not say from when it is whole, nothing goes")
    func doubt() async throws {
        try before("d|d1", "c|c1", "lost|x")
        server["d"] = nil
        await settle()
        #expect(names == [DraftFiles.oldName("d|d1"), DraftFiles.name("c|c1"), DraftFiles.oldName("lost|x")])
        for since in [nil, 9_007_199_254_740_991] as [Double?] {
            await files.settle(known: [], here: { self.here }) { _, _ in ([], since) }
            #expect(names.count == 3)
        }
        server["d"] = [("d1", 10)]
        await settle()
        #expect(names == [DraftFiles.name("d|d1"), DraftFiles.name("c|c1")])
    }

    @Test("signed out or with the server changed on the way, nothing goes")
    func stopped() async throws {
        try before("lost|x")
        await files.settle(known: [], here: { self.here }) { id, before in
            self.here = nil
            return try self.page(id, before)
        }
        await settle()
        #expect(names == [DraftFiles.oldName("lost|x")] && asked == ["c"])
    }

    @Test("a conversation lost on the way is no doubt, and one that comes on the way is looked at too")
    func meanwhile() async throws {
        try before("d|d1", "e|e1")
        await files.settle(known: [], here: { self.here }) { id, before in
            if id == "d" {
                self.here = ["c", "e"]
                self.server["d"] = nil
                self.server["e"] = [("e1", 5)]
            }
            return try self.page(id, before)
        }
        #expect(names == [DraftFiles.name("e|e1")])
    }

    @Test("two at once ask once")
    func once() async throws {
        try before("lost|x")
        async let first: Void = settle()
        async let second: Void = settle()
        _ = await (first, second)
        #expect(names.isEmpty && asked == ["c", "c", "d"])
    }

    @Test("one that cannot be moved is still the person's, and is read as it is")
    func unmoved() async throws {
        try before("c|c1", "lost|x")
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: folder.path)
        #expect(text("c|c1") == "c|c1")
        await settle()
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder.path)
        #expect(names == [DraftFiles.oldName("c|c1"), DraftFiles.oldName("lost|x")])
        await settle()
        #expect(names == [DraftFiles.name("c|c1")])
    }

    @Test("one here that could not be moved stays, though no page has its message")
    func held() async throws {
        try before("c|here", "lost|x")
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: folder.path)
        await files.settle(known: ["c|here"], here: { self.here }) { id, before in
            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: self.folder.path)
            return try self.page(id, before)
        }
        #expect(names == [DraftFiles.oldName("c|here")])
    }

    @Test("opened, a draft gets its new name; with both, the new one is the latest")
    func opened() throws {
        try before("c|c1", "c|c2")
        try put(DraftFiles.name("c|c2"), "latest")
        #expect(text("c|c1") == "c|c1" && text("c|c2") == "latest" && text("c|") == nil)
        #expect(names == [DraftFiles.name("c|c1"), DraftFiles.name("c|c2")])
    }

    @Test("saved, the old one goes; emptied, both do")
    func saved() throws {
        try before("c|", "d|")
        try now("c|", "d|")
        try files.saved("c|", empty: false)
        try files.saved("d|", empty: true)
        #expect(names == [DraftFiles.name("c|")])
    }

    @Test("a conversation takes its own, whatever the name, and no other's")
    func left() throws {
        try before("c|", "c|c1", "d|")
        try now("c|c9", "cc|", "d|d1")
        files.leave("c", keys: ["c|", "c|c1"])
        #expect(names == [DraftFiles.oldName("d|"), DraftFiles.name("cc|"), DraftFiles.name("d|d1")])
    }

    @Test("only the conversations this person has keep any; an old name does not say, and waits")
    func kept() throws {
        try before("lost|x")
        try now("lost|", "c|", "d|d1")
        files.keep(of: ["c", "d"])
        #expect(names == [DraftFiles.oldName("lost|x"), DraftFiles.name("c|"), DraftFiles.name("d|d1")])
    }
}
