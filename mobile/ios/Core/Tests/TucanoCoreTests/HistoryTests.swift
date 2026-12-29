import Foundation
import Testing
@testable import TucanoCore

/// What stays of a conversation or of a permission this person no longer has. The Android Store's tests
/// (Leaving.test.ts) go through the same cases with the whole Store.
@Suite("What leaves with an access")
struct HistoryTests {
    private func make<T: Decodable>(_ type: T.Type, _ json: String) throws -> T { try JSONDecoder().decode(type, from: Data(json.utf8)) }
    private func message(_ id: String, _ conversation: String = "c", at: Double, _ more: String = "") throws -> Message {
        try make(Message.self, #"{"id":"\#(id)","conversationId":"\#(conversation)","text":"\#(id)","at":\#(at)\#(more)}"#)
    }
    private func conversation(_ id: String, _ kind: String = "channel", _ more: String = "") throws -> Conversation {
        try make(Conversation.self, #"{"id":"\#(id)","kind":"\#(kind)","name":"\#(id)"\#(more)}"#)
    }
    @Test("Archiving folds a direct conversation and keeps the thread readable")
    func archive() throws {
        var history = History()
        let root = try message("root", at: 1)
        let reply = try message("reply", at: 2, #","threadId":"root""#)
        history.heard(root)
        history.heard(reply)
        let archived = try message("root", at: 1, #","threadArchivedAt":3"#)
        _ = history.changed(archived)
        #expect(history.index.rows("c", thread: nil, flat: true) == [archived])
        #expect(history.index.rows("c", thread: "root", flat: true) == [archived, reply])
        _ = history.changed(root)
        #expect(history.index.rows("c", thread: nil, flat: true) == [root, reply])
    }

    private let opening = #"{"conversations":[{"id":"c","kind":"channel"},{"id":"d","kind":"channel"}],"since":{"c":10,"d":10},"messages":[{"id":"c1","conversationId":"c","at":11},{"id":"c2","conversationId":"c","at":12,"threadId":"c1"},{"id":"d1","conversationId":"d","at":13}]}"#
    private func opened() throws -> History {
        var h = History()
        let asked = h.asking()
        h.open(try make(Snapshot.self, opening), asked: asked, keep: false)
        return h
    }
    private func older(_ h: inout History, _ id: String) throws -> History.Page {
        let page = h.older(id)
        return try #require(page)
    }
    private func ids(_ h: History) -> [String] { h.messages.keys.sorted() }

    @Test("a conversation takes its messages, and news of it that comes late brings nothing")
    func leaves() throws {
        var h = try opened()
        let left = h.leave("c")
        #expect(left == ["c1", "c2"])
        #expect(ids(h) == ["d1"] && h.index.thread("c1").isEmpty && h.gone("c") && !h.gone("d") && !h.gone(nil))
        h.heard(try message("c3", at: 14))
        let late = h.changed(try message("c1", at: 11))
        #expect(!late)
        #expect(ids(h) == ["d1"])
        h.told(try conversation("c"))
        h.heard(try message("c4", at: 15))
        #expect(ids(h) == ["c4", "d1"] && !h.gone("c"))
    }

    @Test("a conversation that comes back is read from its end, not from where it was before it went")
    func backFromTheEnd() throws {
        var h = try opened()
        let page = try older(&h, "c")
        try h.join(page, [], since: 5)
        for whole in [false, true] {
            if whole { try h.join(older(&h, "c"), [], since: 0) }
            #expect(h.whole.contains("c") == whole)
            h.leave("c")
            h.told(try conversation("c"))
            let again = try older(&h, "c")
            #expect(again.before == 9_007_199_254_740_991 && !h.whole.contains("c"))
        }
        #expect(String(decoding: try JSONEncoder().encode(JSON.number(older(&h, "c").before)), as: UTF8.self) == "9007199254740991")
        let last = try older(&h, "c")
        try h.join(last, [message("c1", at: 11)], since: 0)
        #expect(ids(h) == ["c1", "d1"] && h.whole.contains("c"))
    }

    @Test("a whole state from before does not undo what changed while it was on its way")
    func lateSnapshotAndChanges() throws {
        var h = try opened()
        let asked = h.asking()
        h.changed(try message("c1", at: 11))
        h.removed(["c2"])
        h.open(try make(Snapshot.self, opening), asked: asked, keep: true)
        #expect(h.messages["c1"]?.text == "c1" && ids(h) == ["c1", "d1"])
    }

    @Test("a page asked for before it went is dropped, also when it came back meanwhile")
    func latePage() throws {
        var h = try opened()
        let lost = try older(&h, "c"), kept = try older(&h, "d")
        #expect(lost.before == 10 && h.counts(lost))
        h.leave("c")
        #expect(!h.counts(lost) && h.counts(kept))
        h.told(try conversation("c"))
        #expect(!h.counts(lost))
        let again = try older(&h, "c")
        #expect(h.counts(again))
        // A new whole state, or another session: what was asked for before it is from before it.
        h.open(try make(Snapshot.self, opening), asked: h.asking(), keep: true)
        #expect(!h.counts(kept))
        let before = try older(&h, "d")
        h.clear()
        #expect(!h.counts(before) && h.messages.isEmpty)
    }

    @Test("a page does not undo what changed while it was on its way, and brings what changed before")
    func pageAndChanges() throws {
        var h = try opened()
        h.changed(try message("o0", at: 4, #","threadId":"x""#))
        let page = try older(&h, "c")
        var better = try message("o1", at: 5)
        better.text = "better"
        h.changed(better)
        h.changed(try message("o2", at: 6, #","deletedAt":9"#))
        h.removed(["o3"])
        let read = try [message("o0", at: 4), message("o1", at: 5), message("o2", at: 6), message("o3", at: 7), message("o4", at: 8)]
        try h.join(page, read, since: 0)
        #expect(ids(h) == ["c1", "c2", "d1", "o0", "o1", "o2", "o4"])
        #expect(h.messages["o1"]?.text == "better" && h.messages["o2"]?.deleted == true && h.messages["o0"]?.threadId == nil)
        let more = h.older("c")
        #expect(h.whole == ["c"] && more == nil)
        let stuck = try older(&h, "d")
        #expect(throws: History.WrongPage.self) { try h.join(stuck, [], since: 10) }
    }

    @Test("a page brings a thread's summary written while it was on its way, unless it was undone since")
    func pageAndSummaries() throws {
        func summary(_ text: String, _ at: Int) -> String { #","threadSummary":{"text":"\#(text)","until":1,"at":\#(at)}"# }
        var h = try opened()
        let page = try older(&h, "c")
        h.summed("o1", "new", at: 10)
        h.changed(try message("o2", at: 6, summary("old", 9)))
        h.summed("o2", "new", at: 10)
        h.summed("o3", "new", at: 10)
        h.changed(try message("o3", at: 7))
        h.summed("o4", "new", at: 10)
        try h.join(page, [message("o1", at: 5, summary("old", 9)), message("o2", at: 6), message("o3", at: 7), message("o4", at: 8, summary("newest", 11))], since: 4)
        #expect(["o1", "o2", "o3", "o4"].map { h.messages[$0]?.threadSummary } == ["new", "new", nil, "newest"])
    }

    @Test("a whole state from before a conversation went does not bring it back, and a later one does")
    func lateSnapshot() throws {
        var h = try opened()
        let asked = h.asking()
        h.leave("c")
        h.open(try make(Snapshot.self, opening), asked: asked, keep: true)
        #expect(ids(h) == ["d1"] && h.gone("c") && !h.whole.contains("c"))
        h.open(try make(Snapshot.self, opening), asked: h.asking(), keep: true)
        #expect(ids(h) == ["c1", "c2", "d1"] && !h.gone("c"))
    }

    @Test("a conversation that went stays out of a whole state that no longer has it, until news of it comes")
    func staysOut() throws {
        var h = try opened()
        h.leave("c")
        h.open(try make(Snapshot.self, #"{"conversations":[{"id":"d","kind":"channel"}],"since":{"d":10},"messages":[{"id":"d1","conversationId":"d","at":13}]}"#), asked: h.asking(), keep: true)
        #expect(h.gone("c") && !h.gone("d"))
        h.told(try conversation("c"))
        #expect(!h.gone("c"))
        h.leave("c")
        h.clear()
        #expect(!h.gone("c"))
    }

    @Test("pages read before a new whole state stay when the two meet")
    func pagesStay() throws {
        var h = try opened()
        let page = try older(&h, "c")
        try h.join(page, [try message("c0", at: 5)], since: 5)
        h.open(try make(Snapshot.self, opening), asked: h.asking(), keep: true)
        let next = try older(&h, "c")
        #expect(ids(h).contains("c0") && next.before == 5)
    }

    private func stayed(_ rows: [Message]) throws -> History {
        var h = try opened()
        try h.join(older(&h, "c"), rows, since: 1)
        h.open(try make(Snapshot.self, opening), asked: h.asking(), keep: true)
        return h
    }
    private func again(_ h: inout History) throws -> History.Page {
        let page = h.again("c")
        return try #require(page)
    }

    @Test("pages that stayed are read again: what was changed there with no line shows, and what was deleted goes")
    func pagesAgain() throws {
        var h = try stayed([message("o1", at: 3), message("o2", at: 5), message("o3", at: 6), message("r1", at: 9, #","threadId":"o1""#), message("r2", at: 8, #","threadId":"o1""#)])
        #expect(h.stale == ["c"])
        let page = try again(&h), other = h.again("d")
        #expect(page.before == 7 && page.through == "o1" && other == nil)
        var better = try message("o1", at: 3)
        better.text = "better"
        try h.renew(page, [better, message("o3", at: 6, #","deletedAt":9"#), message("r1", at: 9, #","threadId":"o1""#), message("new", at: 8, #","threadId":"o1""#)], since: 0)
        #expect(ids(h) == ["c1", "c2", "d1", "new", "o1", "o3", "r1"])
        #expect(h.messages["o1"]?.text == "better" && h.messages["o3"]?.deleted == true && h.stale.isEmpty)
        // Where the conversation starts here is as it was.
        let next = try older(&h, "c")
        #expect(!h.whole.contains("c") && next.before == 1)
    }

    @Test("pages go on from where the server stopped, when the message to go back to is gone")
    func pagesGoOn() throws {
        var h = try stayed([message("o1", at: 3), message("o2", at: 5), message("o3", at: 7)])
        try h.renew(again(&h), [message("o3", at: 7)], since: 7)
        #expect(ids(h) == ["c1", "c2", "d1", "o1", "o2", "o3"]) // from before it, nothing is known yet
        let rest = try again(&h)
        #expect(rest.before == 7)
        try h.renew(rest, [message("o2", at: 5)], since: 0)
        #expect(ids(h) == ["c1", "c2", "d1", "o2", "o3"] && h.stale.isEmpty)
    }

    @Test("pages read again lose the replies deleted in the thread they end at, and none of a thread that is not in them")
    func pagesEnd() throws {
        var h = try stayed([message("o1", at: 3), message("r1", at: 7, #","threadId":"o1""#), message("r2", at: 8, #","threadId":"o1""#), message("twin", at: 3), message("r3", at: 9, #","threadId":"twin""#)])
        try h.renew(again(&h), [message("o1", at: 3), message("r1", at: 7, #","threadId":"o1""#)], since: 3)
        #expect(ids(h) == ["c1", "c2", "d1", "o1", "r1", "r3", "twin"] && h.stale.isEmpty)
    }

    @Test("pages read again don't undo what changed since they were asked for")
    func pagesAndChanges() throws {
        var h = try stayed([message("o1", at: 3), message("o2", at: 5), message("o3", at: 6)])
        let page = try again(&h)
        var best = try message("o1", at: 3), said = try message("o3", at: 6)
        best.text = "best"
        said.text = "said again"
        h.changed(best)
        h.removed(["o2"])
        h.heard(try message("late", at: 4))
        h.heard(said)
        try h.renew(page, [message("o1", at: 3), message("o2", at: 5)], since: 0) // without o3, which the news since says is there
        #expect(ids(h) == ["c1", "c2", "d1", "late", "o1", "o3"])
        #expect(h.messages["o1"]?.text == "best" && h.messages["o3"]?.text == "said again")
    }

    @Test("pages lose nothing by an answer that says nothing sure, nor a reply whose thread starts out of what is here")
    func pagesInDoubt() throws {
        var h = try stayed([message("o1", at: 3), message("alone", at: 5, #","threadId":"far""#)])
        for since in [nil, 6, 9] as [Double?] {
            let page = try again(&h)
            #expect(throws: History.WrongPage.self) { try h.renew(page, [], since: since) }
        }
        #expect(ids(h) == ["alone", "c1", "c2", "d1", "o1"] && h.stale == ["c"])
        try h.renew(again(&h), [message("o1", at: 3)], since: 2)
        #expect(ids(h).contains("alone"))
    }

    @Test("pages go with their conversation, and one asked for before it went does not count")
    func pagesGo() throws {
        var h = try stayed([message("o1", at: 3)])
        let page = try again(&h)
        h.leave("c")
        #expect(h.stale.isEmpty && !h.counts(page))
    }

    /// `many` messages of c from before the state that comes, half of them in one thread. It meets the one before: with
    /// them, nothing would be missing.
    private func longer(_ many: Int, openInTabs: Set<String> = [], since: Double = 0) throws -> History {
        var h = try opened()
        var rows = [try message("root", at: 2)]
        for i in 0..<(many - 1) { rows.append(try message("o\(i)", at: 2 + Double(i + 1) / 2000, i % 2 == 1 ? #","threadId":"root""# : "")) }
        try h.join(older(&h, "c"), rows, since: since)
        try h.join(older(&h, "d"), [message("p1", "d", at: 3)], since: 0)
        h.open(try make(Snapshot.self, opening), asked: h.asking(), keep: true, openInTabs: openInTabs)
        return h
    }

    @Test("pages stay up to a thousand messages in a conversation not open in any tab, replies too")
    func pagesUpToTheMost() throws {
        let h = try longer(1000)
        #expect(h.messages.count == 1004 && h.stale.sorted() == ["c", "d"] && h.whole.contains("c"))
    }

    @Test("pages all go with one more, and come again from where the new state starts, with no hole")
    func pagesPastTheMost() throws {
        for since in [0, 1] as [Double] {
            var h = try longer(1001, since: since)
            #expect(ids(h) == ["c1", "c2", "d1", "p1"] && h.stale == ["d"]) // the other conversation keeps its own
            let none = h.again("c")
            #expect(!h.whole.contains("c") && h.whole.contains("d") && none == nil)
            let next = try older(&h, "c")
            #expect(next.before == 10)
            try h.join(next, [message("root", at: 2), message("o1", at: 3, #","threadId":"root""#)], since: 0)
            #expect(ids(h) == ["c1", "c2", "d1", "o1", "p1", "root"] && h.whole.contains("c"))
        }
    }

    @Test("pages of every conversation open in a tab all stay")
    func pagesOpenInTabs() throws {
        let h = try longer(1001, openInTabs: ["c", "d"])
        #expect(h.messages.count == 1005 && h.stale.sorted() == ["c", "d"] && h.whole.contains("c"))
    }

    @Test("a conversation is open in a tab with a screen of its own or of a thread, also under another screen")
    func openInTabs() {
        // As the app's routes: a conversation, a thread of one, and what is of none.
        let of = { (screen: String) in screen.hasPrefix("chat ") || screen.hasPrefix("thread ") ? String(screen.split(separator: " ")[1]) : nil }
        let tabs = [["today"], ["chat c", "agent a"], ["chat d", "thread e m0", "chat c"], []]
        #expect(tabs.conversations(of) == ["c", "d", "e"])
        #expect([["today"], []].conversations(of).isEmpty)
    }

    /// A whole state of c alone, that starts at `since`. A message is its id, when, and the first one of its thread.
    private func state(_ since: Double, _ rows: (String, Double, String?)...) throws -> Snapshot {
        let messages = rows.map { #"{"id":"\#($0.0)","conversationId":"c","at":\#($0.1)\#($0.2.map { #","threadId":"\#($0)""# } ?? "")}"# }
        return try make(Snapshot.self, #"{"conversations":[{"id":"c","kind":"channel"}],"since":{"c":\#(since)},"messages":[\#(messages.joined(separator: ","))]}"#)
    }
    private func whole(_ h: inout History, _ snap: Snapshot) { h.open(snap, asked: h.asking(), keep: true) }
    @discardableResult
    private func thread(_ h: inout History, _ id: String, _ rows: [Message]) -> Bool { h.joinThread("c", id, asked: h.asking(), rows) }
    private func reply(_ id: String, to root: String, at: Double, _ more: String = "") throws -> Message { try message(id, at: at, #","threadId":"\#(root)"\#(more)"#) }
    /// All that is asked for to read them again, as the Store does it, with no answer to any.
    private func asks(_ h: inout History) -> [String] {
        var all: [String] = []
        while let page = h.again("c") {
            all.append("\(Int(page.before.rounded())) \(page.through ?? "")")
            h.putOff(page)
        }
        return all + h.alone("c").sorted()
    }

    @Test("pages are read again apart from a thread that is here on its own, and nothing of what lies between")
    func pagesAndThread() throws {
        var h = try opened()
        try h.join(older(&h, "c"), [message("p1", at: 7), message("p2", at: 9)], since: 7)
        thread(&h, "t", try [message("t", at: 2), reply("t1", to: "t", at: 3)])
        whole(&h, try make(Snapshot.self, opening))
        var asked = asks(&h)
        #expect(asked == ["10 p1", "t"])
        // A thread that starts in the pages is of them.
        whole(&h, try make(Snapshot.self, opening))
        thread(&h, "p1", try [message("p1", at: 7), reply("p3", to: "p1", at: 8)])
        whole(&h, try make(Snapshot.self, opening))
        asked = asks(&h)
        #expect(asked == ["10 p1", "t"])
    }

    @Test("pages are apart from the threads that a whole state brought from further back, once one comes without them")
    func threadsOfTheState() throws {
        var h = try opened()
        whole(&h, try state(10, ("t", 2, nil), ("t1", 11, "t"), ("c1", 12, nil)))
        #expect(h.stale.isEmpty)
        whole(&h, try state(10, ("c1", 12, nil)))
        let asked = asks(&h)
        #expect(asked == ["t"])
    }

    @Test("pages are asked for one stretch at a time, when the states never met, and never what is missing between two")
    func pagesByStretches() throws {
        var h = try opened()
        try h.join(older(&h, "c"), [message("o1", at: 5)], since: 5)
        whole(&h, try state(40, ("m1", 41, nil), ("m2", 42, nil)))
        whole(&h, try state(80, ("n1", 81, nil)))
        thread(&h, "t", [try message("t", at: 60)])
        whole(&h, try state(90, ("n2", 91, nil)))
        var asked = asks(&h)
        #expect(asked == ["12 o1", "43 m1", "82 n1", "t"])
        // What is missing between them still comes when it is scrolled to, and makes them one.
        var next = try older(&h, "c")
        #expect(!h.whole.contains("c") && next.before == 90)
        try h.join(next, [message("m2", at: 42), message("new", at: 50), message("t", at: 60), message("n1", at: 81)], since: 42)
        asked = asks(&h)
        #expect(asked.isEmpty)
        whole(&h, try state(90, ("n2", 91, nil)))
        asked = asks(&h)
        #expect(asked == ["12 o1", "82 m1"])
        next = try older(&h, "c")
        #expect(next.before == 42)
    }

    @Test("pages are not asked for again when an older page brought them, nor is a thread in it")
    func pagesAlreadyBrought() throws {
        var h = try opened()
        try h.join(older(&h, "c"), [message("p1", at: 7)], since: 7)
        thread(&h, "t", try [message("t", at: 3), reply("t1", to: "t", at: 4), reply("t2", to: "t", at: 4)])
        whole(&h, try state(40, ("c9", 41, nil)))
        var better = try message("t", at: 3)
        better.text = "better"
        try h.join(older(&h, "c"), [better, reply("t2", to: "t", at: 4), message("p1", at: 7)], since: 2)
        // c1 and c2, from the first whole state, are in this page's reach too, and the server no longer has them.
        #expect(ids(h) == ["c9", "p1", "t", "t2"] && h.messages["t"]?.text == "better" && h.stale.isEmpty && h.sure("t"))
    }

    @Test("pages hold no other when the server does not say, and are all asked for again with the next whole state")
    func pagesPutOff() throws {
        var h = try opened()
        try h.join(older(&h, "c"), [message("o1", at: 5)], since: 5)
        whole(&h, try state(40, ("m1", 41, nil)))
        thread(&h, "t", [try message("t", at: 2)])
        whole(&h, try state(90, ("n1", 91, nil)))
        let page = try again(&h)
        h.putOff(page)
        let next = try again(&h)
        #expect(page.through == "o1" && next.through == "m1")
        var better = try message("m1", at: 41)
        better.text = "better"
        try h.renew(next, [better], since: 41)
        let none = h.again("c")
        #expect(none == nil && h.stale == ["c"] && h.alone("c") == ["t"])
        #expect(ids(h) == ["c1", "c2", "m1", "n1", "o1", "t"] && h.messages["m1"]?.text == "better")
        whole(&h, try state(90, ("n1", 91, nil)))
        let asked = asks(&h)
        #expect(asked == ["12 o1", "42 m1", "t"])
    }

    @Test("pages bring nothing from further back than they went, which would be here with a hole after it")
    func pagesNoFurther() throws {
        var h = try opened()
        try h.join(older(&h, "c"), [message("p1", at: 7), message("p2", at: 9)], since: 7)
        thread(&h, "t", [try message("t", at: 2)])
        whole(&h, try make(Snapshot.self, opening))
        var better = try message("t", at: 2)
        better.text = "better"
        // p1 was deleted, and the server brings a page from before it.
        try h.renew(again(&h), [better, message("x", at: 3), reply("x1", to: "x", at: 9), message("p2", at: 9)], since: 2)
        let none = h.again("c")
        #expect(ids(h) == ["c1", "c2", "d1", "p2", "t"] && h.messages["t"]?.text == "better" && none == nil)
        whole(&h, try make(Snapshot.self, opening))
        let asked = asks(&h)
        #expect(asked == ["10 p2", "t"])
    }

    @Test("pages say nothing of where they went once the conversation was lost, or nothing here counted", arguments: [true, false])
    func pagesForgotten(_ lost: Bool) throws {
        var h = try opened()
        try h.join(older(&h, "c"), [message("o1", at: 5), message("o2", at: 9)], since: 5)
        whole(&h, try state(40, ("c9", 41, nil)))
        if lost { h.leave("c") } else { h.clear() }
        h.told(try conversation("c"))
        try h.join(older(&h, "c"), [message("c9", at: 41)], since: 41)
        thread(&h, "t", [try message("t", at: 7)])
        whole(&h, try state(41, ("c9", 41, nil)))
        let asked = asks(&h)
        #expect(asked == ["t"])
    }

    @Test("pages count for the most a conversation keeps, with the threads on their own")
    func pagesAndThreadsUpToTheMost() throws {
        for (rows, here) in [(998, ["6 o0", "t"]), (999, [])] {
            var h = try opened()
            try h.join(older(&h, "c"), (0..<rows).map { try message("o\($0)", at: 5 + Double($0) / 10_000) }, since: 5)
            thread(&h, "t", try [message("t", at: 2), reply("t1", to: "t", at: 3)])
            whole(&h, try make(Snapshot.self, opening))
            let asked = asks(&h)
            #expect(asked == here)
        }
    }

    /// c with a thread here on its own, from before the whole state.
    private func alone() throws -> History {
        var h = try opened()
        thread(&h, "t", try [message("t", at: 2), reply("t1", to: "t", at: 3), reply("t2", to: "t", at: 4)])
        whole(&h, try make(Snapshot.self, opening))
        return h
    }

    @Test("a thread on its own shows what was changed in it, its first message too, and loses what was deleted, with no line")
    func threadAgain() throws {
        var h = try alone()
        #expect(h.alone("c") == ["t"] && !h.sure("t") && !h.sure("t1"))
        var better = try message("t", at: 2), too = try reply("t2", to: "t", at: 4)
        (better.text, too.text) = ("better", "better too")
        let here = thread(&h, "t", [better, too])
        #expect(here && ids(h) == ["c1", "c2", "d1", "t", "t2"] && h.stale.isEmpty && h.sure("t") && h.sure("t2"))
        #expect(h.messages["t"]?.text == "better" && h.messages["t2"]?.text == "better too")
    }

    @Test("a thread on its own goes whole with its first message")
    func threadGone() throws {
        var h = try alone()
        let here = thread(&h, "t", [])
        #expect(!here && ids(h) == ["c1", "c2", "d1"] && h.stale.isEmpty)
    }

    @Test("a thread on its own does not undo what changed since it was asked for")
    func threadAndChanges() throws {
        var h = try alone()
        let asked = h.asking()
        var best = try reply("t1", to: "t", at: 3)
        best.text = "best"
        h.changed(best)
        h.removed(["t2"])
        h.heard(try reply("t3", to: "t", at: 12))
        let here = h.joinThread("c", "t", asked: asked, try [message("t", at: 2), reply("t2", to: "t", at: 4)])
        #expect(here && ids(h) == ["c1", "c2", "d1", "t", "t1", "t3"] && h.messages["t1"]?.text == "best" && h.stale.isEmpty)
    }

    @Test("a thread on its own takes nothing of another, and that one is still to be read")
    func threadAndAnother() throws {
        var h = try alone()
        thread(&h, "u", try [message("u", at: 5), reply("u1", to: "u", at: 6)])
        whole(&h, try make(Snapshot.self, opening))
        thread(&h, "t", [try message("t", at: 2)])
        #expect(ids(h) == ["c1", "c2", "d1", "t", "u", "u1"] && h.alone("c") == ["u"])
    }

    @Test("a thread is asked for by a reply that is here without its first message")
    func threadOfAReply() throws {
        var h = History()
        h.open(try state(10, ("far1", 11, "far")), asked: h.asking(), keep: false)
        whole(&h, try state(20, ("c2", 21, nil)))
        let asked = asks(&h)
        #expect(asked == ["far"])
        thread(&h, "far", [])
        #expect(ids(h) == ["c2"] && h.stale.isEmpty)
    }

    @Test("older messages that are here already come as they are now")
    func pagesOverOnesHere() throws {
        // The windows don't meet: what is here from before is not where the next page starts.
        var h = try opened()
        try h.join(older(&h, "c"), [message("o1", at: 3), message("o2", at: 5)], since: 1)
        h.open(try make(Snapshot.self, #"{"conversations":[{"id":"c","kind":"channel"}],"since":{"c":40},"messages":[{"id":"c9","conversationId":"c","at":41}]}"#), asked: h.asking(), keep: true)
        var better = try message("o1", at: 3)
        better.text = "better"
        try h.join(older(&h, "c"), [better], since: 0)
        #expect(ids(h) == ["c9", "o1"] && h.messages["o1"]?.text == "better")
    }

    @Test("a thread's summary from before people came in shows only in a direct conversation")
    func summaries() throws {
        let said = #","threadSummary":{"text":"Said","until":1,"at":9}"#
        var h = History()
        let json = #"{"conversations":[{"id":"c","kind":"channel"},{"id":"dm","kind":"dm"}],"messages":[{"id":"early","conversationId":"c","at":6\#(said)},{"id":"later","conversationId":"c","at":30\#(said)},{"id":"ours","conversationId":"dm","at":6\#(said)}],"postgres":{"methods":[],"summaryFloor":20}}"#
        h.open(try make(Snapshot.self, json), asked: h.asking(), keep: false)
        #expect(["early", "later", "ours"].map { h.messages[$0]?.threadSummary } == [nil, "Said", "Said"])
        let summed = [h.summed("early", "Again", at: 10), h.summed("later", "Again", at: 10), h.summed("later", "Old", at: 9)]
        #expect(summed == [false, true, false])
        h.changed(try message("early", at: 6, said))
        #expect(h.messages["early"]?.threadSummary == nil)
        #expect(try h.hidesSummary(message("x", at: 1)))
        h.invited(40)
        #expect(h.messages["later"]?.threadSummary == nil && h.messages["ours"]?.threadSummary == "Said")
        if case .event(.invites(let floor))? = Incoming.parse(event: "message", data: #"{"event":{"type":"invites","summaryFloor":20}}"#) { #expect(floor == 20) } else { Issue.record("invites") }
    }

    @Test("a conversation's files and drafts go with it, and only its own")
    func filesAndDrafts() throws {
        let files = try make([Artifact].self, #"[{"id":"1","name":"a","conversationId":"c"},{"id":"2","name":"b","messageId":"c1"},{"id":"3","name":"c","conversationId":"d","messageId":"d1"},{"id":"4","name":"d"}]"#)
        #expect(Access.files(files, without: "c", ["c1"]).map(\.id) == ["3", "4"])
        #expect(Access.drafts(["c|", "c|c1", "cc|", "d|c"], of: "c") == ["c|", "c|c1"])
        #expect(["c|", "c|c1"].map(Access.conversation(ofDraft:)) == ["c", "c"])
    }

    @Test("what an open search found in a conversation goes with it, and only that")
    func found() throws {
        var h = try opened()
        let hits = try make([MessageHit].self, #"[{"messageId":"c1","conversationId":"c","snippet":"x","author":"Ana","at":1,"where":"c"},{"messageId":"d1","conversationId":"d","snippet":"x","author":"Ana","at":1,"where":"d"},{"messageId":"e1","conversationId":"e","snippet":"x","author":"Ana","at":1,"where":"e"}]"#)
        #expect(Access.found(hits, without: h.gone).map(\.id) == ["c1", "d1", "e1"])
        h.leave("c")
        // One the app doesn't know of may be this person's: only a loss takes it.
        #expect(Access.found(hits, without: h.gone).map(\.id) == ["d1", "e1"])
    }

    @Test("without managing agents, the ones in test go with their direct conversations, and the others lose their instructions")
    func withoutManaging() throws {
        let agents = try make([Agent].self, #"[{"id":"a","name":"Ana","instructions":"Be brief","ai":{"provider":"x"}},{"id":"t","name":"Teo","instructions":"Plan","testing":true}]"#)
        let conversations = try [make(Conversation.self, #"{"id":"dt","kind":"dm","name":"t"}"#), make(Conversation.self, #"{"id":"da","kind":"dm","name":"a"}"#), make(Conversation.self, #"{"id":"c","kind":"channel","name":"t"}"#)]
        let left = Access.withoutManaging(agents, conversations)
        #expect(left.lost == ["dt"] && left.agents.map(\.id) == ["a"])
        #expect(left.agents[0].raw["instructions"] == .string("") && left.agents[0].raw["ai"] == nil && left.agents[0].name == "Ana")
    }

    @Test("an agent deleted for good stays so, and a channel that is new or back is news for the inbox")
    func comesAndGoes() throws {
        let gone = try make(Agent.self, #"{"id":"a","name":"Ana","archived":true,"deleted":true}"#), here = Agent(id: "a", name: "Ana")
        #expect(Access.revives(gone, here) && !Access.revives(gone, gone) && !Access.revives(here, here) && !Access.revives(nil, here))
        let c = try conversation("c"), away = try conversation("c", "channel", #","archived":true"#)
        #expect(Access.comesBack(nil, c) && Access.comesBack(away, c))
        #expect(!Access.comesBack(c, c) && !Access.comesBack(c, away) && !Access.comesBack(nil, away))
        #expect(try !Access.comesBack(nil, conversation("d", "dm")))
    }

    @Test("news says whose content it brings")
    func content() {
        func of(_ json: String) -> String? { if case .event(let e)? = Incoming.parse(event: "message", data: #"{"event":\#(json)}"#) { e.content } else { "none" } }
        for type in ["message", "message_changed"] { #expect(of(#"{"type":"\#(type)","message":{"id":"m","conversationId":"c","at":1}}"#) == "c") }
        #expect(of(#"{"type":"artifact","artifact":{"id":"f","name":"f","conversationId":"c"}}"#) == "c")
        #expect(of(#"{"type":"agent_replies","conversationId":"c","replies":[]}"#) == "c")
        #expect(of(#"{"type":"agent_draft","conversationId":"c","replyId":"r","draft":""}"#) == "c")
        #expect(of(#"{"type":"conversation_removed","id":"c"}"#) == nil)
    }
}
