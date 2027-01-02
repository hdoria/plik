import Foundation
import Testing
@testable import TucanoCore

struct OutgoingTests {
    @Test("only a new message in the same thread confirms a lost response")
    func repeated() throws {
        var old = try JSONDecoder().decode(Message.self, from: Data(#"{"id":"old","conversationId":"c","text":"ok","threadId":"a"}"#.utf8))
        old.at = Date().timeIntervalSince1970 * 1000
        let outgoing = Outgoing(conversation: "c", thread: "a", text: "ok", existing: [old])
        #expect(!outgoing.matches(old))
        var next = try JSONDecoder().decode(Message.self, from: Data(#"{"id":"new","conversationId":"c","text":"ok"}"#.utf8))
        next.at = old.at
        #expect(!outgoing.matches(next))
        next.threadId = "b"
        #expect(!outgoing.matches(next))
        next.threadId = "a"
        #expect(outgoing.matches(next))
        next.conversationId = "other"
        #expect(!outgoing.matches(next))
    }

    @MainActor private final class Phone {
        var history = History()
        var shown: [[String]] = []
        var left = false
        var mine = true
        var pause: @MainActor () -> Void = {}
        /// What the server says of the same send asked for again; nil for one that keeps no id. `asked`: how many times.
        var again: (@MainActor () -> Bool)?
        var asked = 0
        var ids: [String] { history.messages.keys.sorted() }
        init() throws { try open(#"{"id":"m1","conversationId":"c","text":"m1","at":11}"#, since: 10, asked: history.asking()) }
        func open(_ messages: String, since: Double, asked: Int) throws {
            let json = #"{"conversations":[{"id":"c","kind":"channel"}],"since":{"c":\#(since)},"messages":[\#(messages)]}"#
            history.open(try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8)), asked: asked, keep: true)
        }
        /// `reload`: whether the whole state came. `shown` has what was here as it was asked for.
        func look(_ read: @escaping @MainActor () async -> [Message], reload: @escaping @MainActor () -> Bool = { true }) async -> SendEnd {
            var ask: (@MainActor () async -> Bool)?
            if let again { ask = { self.asked += 1; await Task.yield(); return again() } }
            return await Outgoing(conversation: "c", thread: nil, text: "Hi", existing: history.messages.values).lookedFor(
                isMine: { _ in self.mine }, here: { Array(self.history.messages.values) }, read: read,
                again: ask,
                reload: {
                    self.shown.append(self.ids)
                    try? await Task.sleep(nanoseconds: 5_000_000) // it takes a while: the search waits for it
                    return reload()
                },
                left: { self.left }, pause: { self.pause(); await Task.yield() })
        }
    }
    private func said(_ id: String, _ text: String, at: Double) -> String { #"{"id":"\#(id)","conversationId":"c","text":"\#(text)","at":\#(at)}"# }
    private func message(_ json: String) throws -> Message { try JSONDecoder().decode(Message.self, from: Data(json.utf8)) }

    @MainActor @Test("one found before the whole state came leaves no hole: what is missing between is still asked for")
    func noHole() async throws {
        let phone = try Phone()
        let now = (Date().timeIntervalSince1970 * 1000).rounded()
        let last = [said("tip", "tip", at: now - 5), said("mine", "Hi", at: now)]
        let page = try last.map(message)
        // The line came back after more than a page of news, and its snapshot is on its way.
        let asked = phone.history.asking()
        let end = await phone.look({ page }, reload: { (try? phone.open(last.joined(separator: ","), since: now - 5, asked: asked)) != nil })
        #expect(end == .sent)
        #expect(phone.shown == [["m1"]])
        #expect(phone.ids == ["m1", "mine", "tip"])
        let older = phone.history.older("c")
        #expect(older?.before == now - 5)
    }

    @MainActor @Test("one found with no whole state to show it stays in doubt, and is still waited for: another may bring it")
    func notShown() async throws {
        let mine = try message(said("mine", "Hi", at: Date().timeIntervalSince1970 * 1000))
        let phone = try Phone()
        var end = await phone.look { [mine] } // too far back to be in the state that came
        #expect(end == .sent && phone.shown == [["m1"]])
        phone.shown = []
        end = await phone.look({ [mine] }, reload: { false })
        #expect(end == .unsure && phone.shown == [["m1"]])
        let later = try Phone()
        var pauses = 0
        later.pause = { pauses += 1; if pauses == 10 { later.history.heard(mine) } }
        end = await later.look({ [mine] }, reload: { false })
        #expect(end == .sent && pauses == 10 && later.shown == [["m1"]])
    }

    @MainActor @Test("one found says nothing sure to who signed out as the whole state came")
    func leftMeanwhile() async throws {
        let mine = try message(said("mine", "Hi", at: Date().timeIntervalSince1970 * 1000))
        let phone = try Phone()
        let end = await phone.look({ [mine] }, reload: { phone.left = true; return true })
        #expect(end == .unsure && phone.shown.count == 1)
    }

    @MainActor @Test("one looked for is found on this phone, stays in doubt when it isn't there, and asks nothing for the next session")
    func looked() async throws {
        let mine = try message(said("mine", "Hi", at: Date().timeIntervalSince1970 * 1000))
        let phone = try Phone()
        var end = await phone.look { [] }
        #expect(end == .unsure && phone.shown.isEmpty)
        end = await phone.look { phone.left = true; return [mine] }
        #expect(end == .unsure && phone.shown.isEmpty)
        phone.left = false
        end = await phone.look { phone.history.heard(mine); return [] }
        #expect(end == .sent && phone.shown.isEmpty)
    }

    @MainActor @Test("the same words of someone else aren't it, nor what comes in the next session")
    func notIt() async throws {
        let mine = try message(said("mine", "Hi", at: Date().timeIntervalSince1970 * 1000))
        let theirs = try Phone()
        theirs.mine = false
        var end = await theirs.look { theirs.history.heard(mine); return [mine] }
        #expect(end == .unsure && theirs.shown.isEmpty)
        let phone = try Phone()
        phone.pause = { phone.left = true; phone.history.heard(mine) }
        end = await phone.look { [] }
        #expect(end == .unsure)
    }

    @MainActor @Test("the same words may be another send's: a server that keeps its id is asked for it again, a single time")
    func askedAgain() async throws {
        let mine = try message(said("mine", "Hi", at: Date().timeIntervalSince1970 * 1000))
        func phone(_ again: @escaping @MainActor () -> Bool) throws -> Phone { let p = try Phone(); p.again = again; return p }
        let has = try phone { true }
        var end = await has.look { [mine] }
        #expect(end == .sent && has.asked == 1 && has.shown == [["m1"]])
        // What is on this phone may be the other one: the whole state still comes to show it.
        let here = try phone { true }
        end = await here.look { here.history.heard(mine); return [] }
        #expect(end == .sent && here.asked == 1 && here.shown == [["m1", "mine"]])
        let lost = try phone { false }
        end = await lost.look { [mine] }
        for _ in 0..<100 where lost.shown.isEmpty { try await Task.sleep(nanoseconds: 1_000_000) }
        #expect(end == .unsure && lost.asked == 1 && lost.shown == [["m1"]])
        let unseen = try phone { true }
        end = await unseen.look({ [mine] }, reload: { false })
        #expect(end == .unsure && unseen.asked == 1 && unseen.shown == [["m1"]])
        // Nor is the other one taken for it when that state didn't come: only one that gets here after.
        let other = try message(said("other", "Hi", at: Date().timeIntervalSince1970 * 1000))
        let hidden = try phone { true }
        end = await hidden.look({ hidden.history.heard(other); return [] }, reload: { false })
        #expect(end == .unsure && hidden.asked == 1)
        let after = try phone { true }
        var pauses = 0
        after.pause = { pauses += 1; if pauses == 10 { after.history.heard(mine) } }
        end = await after.look({ after.history.heard(other); return [] }, reload: { false })
        #expect(end == .sent && pauses == 10 && after.asked == 1)
        let none = try phone { true }
        end = await none.look { [] }
        #expect(end == .unsure && none.asked == 0)
        let out = try phone { true }
        out.again = { out.left = true; return true }
        end = await out.look { [mine] }
        #expect(end == .unsure && out.asked == 1 && out.shown.isEmpty)
    }

    @Test("the server knows the id of a send for a week, and the app counts on a little less")
    func receipt() {
        let week: TimeInterval = 7 * 24 * 3600
        #expect(receiptStands(since: Date()) && receiptStands(since: Date(timeIntervalSinceNow: 2 * 3600 - week)))
        #expect(!receiptStands(since: Date(timeIntervalSinceNow: 60 - week)) && !receiptStands(since: Date(timeIntervalSinceNow: -week)))
    }

    @MainActor @Test("one found late still shows, for the person who checks the conversation")
    func late() async throws {
        let mine = try message(said("mine", "Hi", at: Date().timeIntervalSince1970 * 1000))
        let phone = try Phone()
        let (gate, open) = AsyncStream.makeStream(of: Void.self)
        let end = await phone.look { for await _ in gate { break }; return [mine] }
        #expect(end == .unsure && phone.shown.isEmpty)
        open.yield()
        for _ in 0..<100 where phone.shown.isEmpty { await Task.yield(); try await Task.sleep(nanoseconds: 1_000_000) }
        #expect(phone.shown.count == 1)
    }

    @MainActor @Test("outside the queue, the same words to the same conversation keep their id until the server has them")
    func same() {
        let sends = SameSend()
        let first = sends.id("c", "Hi")
        #expect(sends.id("c", "Hi") == first)
        #expect(Set([first, sends.id("d", "Hi"), sends.id("c", "Hi!")]).count == 3)
        sends.went("d", "Hi")
        #expect(sends.id("c", "Hi") == first)
        sends.went("c", "Hi")
        let second = sends.id("c", "Hi")
        #expect(second != first)
        // And what was written is gone.
        sends.clear()
        #expect(sends.id("c", "Hi") != second)
    }

    @MainActor @Test("a discarded draft cannot save, send or show late edits over the next visit")
    func discardedDraft() {
        var saved = ""
        var attachment: String?
        func open() -> ChatDraft {
            let draft = ChatDraft(text: saved) { saved = $0 }
            draft.mediaChanged = { [weak draft] in attachment = draft?.docs.first?.name }
            return draft
        }
        let old = open()
        old.text = "old"
        old.docs = [("old.pdf", Data([1]))]
        saved = ""
        attachment = nil
        old.discard()
        #expect(!old.hasContent)
        let fresh = open()
        fresh.text = "new"
        fresh.docs = [("new.pdf", Data([2]))]
        old.text = "late"
        old.docs = [("late.pdf", Data([3]))]
        old.images.append(("photo", "image/jpeg", Data([4])))
        #expect(!old.hasContent)
        #expect(!old.beginSend())
        #expect(open().text == "new")
        #expect(attachment == "new.pdf")
        #expect(fresh.beginSend())
    }

    @MainActor @Test("a file read that outlives the draft cannot start an upload")
    func lateFile() async {
        var uploads = 0
        func upload() async -> String {
            uploads += 1
            return "path"
        }
        let old = ChatDraft(text: "old") { _ in }
        await old.attach("large", read: { old.discard(); return nil }, upload: upload)
        #expect(uploads == 0)
        #expect(!old.hasContent)
        let fresh = ChatDraft(text: " new  ") { _ in }
        await fresh.attach("small", read: { Data([1]) }, upload: upload)
        #expect(fresh.docs.first?.name == "small" && uploads == 0)
        await fresh.attach("large", read: { nil }, upload: upload)
        #expect(fresh.text == "new\npath" && uploads == 1)
    }

    @MainActor @Test("a draft waits for attachments, survives failure and clears once accepted")
    func draft() {
        var saved = "olá"
        let d = ChatDraft(text: saved) { saved = $0 }
        d.sending = "anexo"
        #expect(!d.beginSend())
        d.sending = nil
        d.loadingPhotos = 1
        #expect(!d.beginSend())
        d.loadingPhotos = 0
        d.docs = [("anexo", Data([1]))]
        d.images = [("foto", "image/jpeg", Data([2]))]
        #expect(d.beginSend())
        #expect(!d.beginSend())
        d.finishSend(accepted: false)
        #expect(d.text == saved && saved == "olá")
        #expect(d.images.count == 1 && d.docs.count == 1)
        #expect(d.beginSend())
        d.finishSend(accepted: true)
        #expect(saved.isEmpty && !d.hasContent && !d.busy)
        #expect(!d.beginSend())
    }

    @MainActor @Test("the leave to send the files is off, and goes with the message, other files or other agents")
    func leave() {
        let d = ChatDraft(text: "@lia") { _ in }
        let lia = FileLeave(any: false, to: ["lia"])
        func ticked() {
            d.docs = [("a", Data([1]))]
            d.leave = lia
        }
        d.docs = [("a", Data([1]))]
        #expect(d.leave == nil)
        ticked()
        d.offered(lia)
        #expect(d.leave == lia)
        // Another agent, or the computer that came: taken back, and it doesn't return with the first.
        for other in [FileLeave(any: false, to: ["lia", "bob"]), FileLeave(any: true, to: ["lia"]), nil] {
            ticked()
            d.offered(other)
            d.offered(lia)
            #expect(d.leave == nil)
        }
        ticked()
        d.docs.append(("b", Data([2])))
        #expect(d.leave == nil)
        ticked()
        d.images = [("p", "image/jpeg", Data([3]))]
        #expect(d.leave == nil)
        ticked()
        #expect(d.beginSend())
        d.finishSend(accepted: false)
        #expect(d.leave == lia)
        #expect(d.beginSend())
        d.finishSend(accepted: true)
        #expect(d.leave == nil)
    }

    @MainActor @Test("the leave that went is said when someone else changed what could go, and not when the person did")
    func cleared() {
        let lia = FileLeave(any: false, to: ["lia"])
        func ticked() -> ChatDraft {
            let d = ChatDraft(text: "@lia") { _ in }
            d.docs = [("a", Data([1]))]
            d.leave = lia
            return d
        }
        for other in [FileLeave(any: true, to: ["lia"]), FileLeave(any: false, to: ["bob"]), nil] {
            let d = ticked()
            d.offered(other)
            #expect(d.leave == nil && d.leaveCleared)
            // Until the person ticks it again, or changes something themself.
            d.text = "@lia read"
            d.offered(other)
            #expect(d.leaveCleared)
            d.leave = lia
            #expect(!d.leaveCleared && d.leave == lia)
        }
        let same = ticked()
        same.text = "@lia read"
        same.offered(lia)
        #expect(same.leave == lia && !same.leaveCleared)
        // What was written before the change counts, and not what was there when it was ticked.
        same.offered(FileLeave(any: false, to: ["bob"]))
        #expect(same.leaveCleared)
        let reach = ticked()
        reach.text = "@lia read"
        reach.offered(FileLeave(any: true, to: ["lia"]))
        #expect(reach.leaveCleared)

        for other in [FileLeave(any: false, to: ["lia", "bob"]), nil] {
            let d = ticked()
            d.text = other == nil ? "" : "@lia @bob"
            d.offered(other)
            #expect(d.leave == nil && !d.leaveCleared)
        }
        for change in [{ $0.docs = [] }, { $0.leave = nil }, { $0.clear() }] as [@MainActor (ChatDraft) -> Void] {
            let d = ticked()
            d.offered(nil)
            #expect(d.leaveCleared)
            change(d)
            #expect(!d.leaveCleared)
        }
    }

    @Test("uses the file upload instead of reading a document past the remaining budget")
    func read() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try Data([1, 2, 3]).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let fits = try await Attach.readForMessage(url, held: [Attach.maxTotal - 3])
        #expect(fits == Data([1, 2, 3]))
        let overflow = try await Attach.readForMessage(url, held: [Attach.maxTotal - 2])
        #expect(overflow == nil)
    }
}
