import Foundation
import Testing
@testable import TucanoCore

/// The same cases as Android's (ConversationFiles.test.ts).
@Suite("The files of the conversations")
struct ConversationFilesTests {
    private func file(_ id: String, _ messageId: String?, in conversation: String? = "c", title: String? = nil, at: Double? = nil) -> Artifact {
        Artifact(id: id, agentId: nil, conversationId: conversation, messageId: messageId, kind: nil, name: "\(id).pdf", title: title, size: nil, createdAt: at)
    }
    private func message(_ id: String, _ at: Double, _ files: [String] = [], _ more: String = "") throws -> Message {
        let attached = files.map { #"{"id":"\#($0)","conversationId":"c","messageId":"\#(id)","name":"\#($0).pdf"}"# }.joined(separator: ",")
        return try JSONDecoder().decode(Message.self, from: Data(#"{"id":"\#(id)","conversationId":"c","author":{"kind":"person","id":"p"},"at":\#(at),"attachments":[\#(attached)]\#(more)}"#.utf8))
    }

    @Test("each comes once, the list's first and as its message says")
    func once() {
        let all = ConversationFiles.every([file("a", "m1", in: nil), file("b", nil)], [file("c", "m2"), file("a", "m1")])
        #expect(all.map(\.id) == ["a", "b", "c"])
        #expect(all.first?.conversationId == "c")
        let listed = [file("b", nil), file("a", "m1")]
        #expect(ConversationFiles.every(listed, MessageIndex().files) == listed)
    }

    @Test("they are put together again only when one of them comes, changes or goes")
    func shelf() throws {
        var index = MessageIndex()
        var shelf = FileShelf()
        func changed() -> Bool { shelf.put([], index) }
        var ids: [String] { shelf.files.map(\.id) }
        try index.put(message("m1", 1, ["a", "b"]))
        var did = changed()
        #expect(did && ids == ["a", "b"])
        try index.put(message("m2", 2))
        try index.put(message("m1", 1, ["a", "b"], #","text":"better""#))
        index.remove(["m2"])
        did = changed()
        #expect(!did && ids == ["a", "b"])
        try index.put(message("m3", 3, ["z"]))
        did = changed()
        #expect(did && ids == ["z", "a", "b"])
        try index.put(message("m1", 4, ["a", "b"]))
        did = changed()
        #expect(did && ids == ["a", "b", "z"])
        try index.put(message("m1", 1, ["b"], #","filesRemoved":1"#))
        did = changed()
        #expect(did && ids == ["z", "b"])
        try index.put(message("m3", 3, ["z"], #","deletedAt":5"#))
        did = changed()
        #expect(did && ids == ["b"])
        index.remove(["m1"])
        did = changed()
        #expect(did && ids.isEmpty)
        // And an older server's list, by itself.
        did = shelf.put([file("f", "m9")], index)
        #expect(did && ids == ["f"])
    }

    @Test("the ones of the messages that were already here are there too, the last one first")
    func already() throws {
        let here = try [message("m1", 1, ["a"]), message("m3", 3, ["c"]), message("m2", 2)]
        #expect(MessageIndex(Dictionary(uniqueKeysWithValues: here.map { ($0.id, $0) })).files.map(\.id) == ["c", "a"])
    }

    @Test("a conversation's are only its own, the last first")
    func ofOne() throws {
        let files = [
            file("old", "m1", at: 1), file("other", "m2", in: "d", at: 5), file("new", "m1", at: 3),
            // An older server may not say the conversation: its message does.
            file("its", "m1", in: nil, at: 2), file("lost", "gone", in: nil), file("none", nil, in: nil),
        ]
        let here = try ["m1": message("m1", 1)]
        let found = ["c", "d"].map { id in ConversationFiles.of(id, files) { here[$0] }.map(\.id) }
        #expect(found == [["new", "its", "old"], ["other"]])
    }

    @Test("where only a line fits, a message is its words, or its first file")
    func line() throws {
        let files = [file("plan_1", "m", title: " "), file("b", "m")]
        func line(_ text: String, _ of: [Artifact]) throws -> String { try ConversationFiles.inALine(message("m", 1, [], #","text":"\#(text)""#), of) }
        #expect(try line(#"**Here**\nit is"#, files) == "Here it is")
        #expect(try line(#" \n "#, files) == "plan_1.pdf")
        #expect(try line("", []) == "")
        #expect(try line("", [file("b", "m", title: "The plan")]) == "The plan")
    }

    @Test("a conversation lost, and a message that changes or goes, take theirs along")
    func lost() throws {
        var history = History()
        var shelf = FileShelf()
        func files() -> [String] { _ = shelf.put([], history.index); return shelf.files.map(\.id) }
        for (id, at) in [("m1", 1.0), ("m2", 2), ("m3", 3)] { try history.heard(message(id, at, [id + "a", id + "b"])) }
        #expect(files() == ["m3a", "m3b", "m2a", "m2b", "m1a", "m1b"])
        _ = try history.changed(message("m1", 1, ["m1b"], #","filesRemoved":1"#))
        #expect(files() == ["m3a", "m3b", "m2a", "m2b", "m1b"])
        _ = try history.changed(message("m2", 2, ["m2a"], #","deletedAt":5"#))
        #expect(files() == ["m3a", "m3b", "m1b"])
        history.removed(["m3"])
        #expect(files() == ["m1b"])
        _ = history.leave("c")
        #expect(files().isEmpty)
        try history.heard(message("m1", 1, ["m1a"]))
        #expect(files().isEmpty)
    }
}
