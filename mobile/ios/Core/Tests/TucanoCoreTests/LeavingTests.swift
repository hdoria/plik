import Foundation
import Testing
@testable import TucanoCore

/// What is on the phone, and what is left of it, as Store.lose, clearPhone and takeSnapshot take it out. The same cases as
/// Leaving.test.ts, in the Android app.
@MainActor @Suite struct LeavingTests {
    private func make<T: Decodable>(_ type: T.Type, _ json: String) throws -> T { try JSONDecoder().decode(type, from: Data(json.utf8)) }
    private func snapshot(_ chats: [String] = ["c", "d"]) throws -> Snapshot {
        let conversations = chats.map { #"{"id":"\#($0)","kind":"channel","name":"\#($0)"}"# }.joined(separator: ",")
        let messages = [("c1", "c"), ("c2", "c"), ("d1", "d")].filter { chats.contains($0.1) }.map { #"{"id":"\#($0.0)","conversationId":"\#($0.1)","at":10}"# }.joined(separator: ",")
        return try make(Snapshot.self, #"{"conversations":[\#(conversations)],"messages":[\#(messages)]}"#)
    }
    private func opened() throws -> History {
        var h = History()
        h.open(try snapshot(), asked: h.asking(), keep: false)
        return h
    }
    private func send(_ conversation: String, _ state: PendingSend.State = .queued, thread: String? = nil) -> PendingSend {
        var item = PendingSend(ChatDraft(text: "words") { _ in }, to: conversation, thread: thread)
        item.state = state
        return item
    }
    private let typed = ["c|", "c|c1", "cc|", "d|"], open = ["c|c2", "d|d1"]

    @Test("a conversation takes its messages, its files and what was being written there, and only its own")
    func lost() throws {
        var h = try opened()
        let artifacts = try make([Artifact].self, #"[{"id":"a","name":"a","conversationId":"c"},{"id":"b","name":"b","conversationId":"d"},{"id":"e","name":"e","messageId":"c1"}]"#)
        let waiting = [send("c"), send("c", .failed, thread: "c1"), send("d")]
        let messages = h.leave("c")
        let left = Leaving("c", messages: messages, typed: typed, open: open, waiting: waiting)
        #expect(messages == ["c1", "c2"] && h.messages.keys.sorted() == ["d1"] && h.gone("c") && !h.gone("d"))
        #expect(Access.files(artifacts, without: "c", messages).map(\.id) == ["b"])
        #expect(left.typed == ["c|", "c|c1"] && left.open == ["c|c2"])
        #expect(left.sends.map(\.id) == waiting.prefix(2).map(\.id))
        #expect(left.files.sorted() == ["c|", "c|c1", "c|c2"])
    }

    @Test("one on its way out ends where it is, and does not stop the others")
    func sending() {
        let waiting = [send("c", .sending), send("c"), send("d", .sending)]
        #expect(Leaving("c", messages: [], typed: [String](), open: [String](), waiting: waiting).sends.map(\.id) == [waiting[1].id])
    }

    @Test("the files of a draft with no words, in a thread no screen has open, are looked for by its messages")
    func threads() {
        let left = Leaving("c", messages: ["c1"], typed: [String](), open: [String](), waiting: [])
        #expect(left.typed.isEmpty && left.open.isEmpty && Set(left.files) == ["c|", "c|c1"])
    }

    @Test("a whole state takes what went while there was no line, two at once too")
    func whole() throws {
        var h = try opened()
        let before = (conversations: try snapshot().conversations, messages: h.messages)
        h.open(try snapshot([]), asked: h.asking(), keep: true)
        let gone = Leaving.lost(having: [], before: before.conversations, drafts: [String](), waiting: [])
        #expect(gone == ["c", "d"] && h.messages.isEmpty)
        // The messages are the ones from before: with the state here, no one says any more that they were of it.
        #expect(Leaving.messages(of: "c", in: before.messages.values) == ["c1", "c2"])
        #expect(Leaving.messages(of: "d", in: before.messages.values) == ["d1"])
    }

    @Test("with the app closed, or dead before it was all gone, what is left of one says that it went")
    func leftovers() {
        #expect(Leaving.lost(having: ["d"], before: [], drafts: ["c|c1", "d|"], waiting: []) == ["c"])
        #expect(Leaving.lost(having: ["d"], before: [], drafts: [String](), waiting: [send("c"), send("d")]) == ["c"])
        #expect(Leaving.lost(having: ["d"], before: [], drafts: [String](), waiting: []).isEmpty)
    }

    @Test("one this person has again keeps what is written there since")
    func back() throws {
        var h = try opened()
        h.leave("c")
        h.told(try make(Conversation.self, #"{"id":"c","kind":"channel"}"#))
        #expect(!h.gone("c"))
        #expect(Leaving.lost(having: ["c", "d"], before: [], drafts: typed.filter { $0 != "cc|" }, waiting: [send("c")]).isEmpty)
    }

    @Test("a state on its way from before does not bring it back, and it says so")
    func late() throws {
        var h = try opened()
        let asked = h.asking(), before = try snapshot()
        h.leave("c")
        h.open(before, asked: asked, keep: true)
        let here = Set(before.conversations.map(\.id).filter { !h.gone($0) })
        #expect(here == ["d"] && h.messages.keys.sorted() == ["d1"])
        #expect(Leaving.lost(having: here, before: [], drafts: typed.filter { $0 != "cc|" }, waiting: []) == ["c"])
    }

    @Test("without managing agents, the direct conversations of the ones in test go the same way")
    func managing() throws {
        let agents = try make([Agent].self, #"[{"id":"t","name":"Test","testing":true},{"id":"a","name":"Ana"}]"#)
        let chats = try make([Conversation].self, #"[{"id":"x","kind":"dm","name":"t"},{"id":"y","kind":"dm","name":"a"}]"#)
        let gone = Access.withoutManaging(agents, chats).lost
        #expect(gone == ["x"])
        #expect(Leaving("x", messages: [], typed: ["x|", "y|"], open: ["y|"], waiting: []).typed == ["x|"])
    }
}
