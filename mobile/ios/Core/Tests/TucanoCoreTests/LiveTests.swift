import Foundation
import Testing
@testable import TucanoCore

/// Against a real server, when TUCANO_TEST_LINK has its pairing link (never committed, never printed).
@Suite("A real server", .enabled(if: ProcessInfo.processInfo.environment["TUCANO_TEST_LINK"] != nil))
struct LiveTests {
    @Test("connects, reads the whole snapshot, and the wiki")
    func snapshot() async throws {
        let pairing = try #require(Pairing.parse(ProcessInfo.processInfo.environment["TUCANO_TEST_LINK"]!))
        let link = Link(origin: pairing.origin, token: try #require(pairing.token, "TUCANO_TEST_LINK: a link with a token or a device key, not a one-time code"), pin: pairing.pin)
        let events = await link.incoming()
        var iterator = events.makeAsyncIterator()
        let first = await iterator.next()
        guard case .hello = first else { Issue.record("no hello: \(String(describing: first))"); return }
        let started = Date()
        let snap = try await link.call("snapshot", as: Snapshot.self)
        print("snapshot in \(Int(Date().timeIntervalSince(started) * 1000)) ms: \(snap.agents.count) agents, \(snap.conversations.count) conversations, \(snap.messages.count) messages, \(snap.routines.count) routines, \(snap.memories.count) memories")
        #expect(!snap.agents.isEmpty && !snap.messages.isEmpty)
        #expect(snap.messages.allSatisfy { !$0.id.isEmpty })
        let wiki = try await link.call("wiki", as: WikiIndex.self)
        print("wiki: \(wiki.pages.count) pages, kinds: \(wiki.kinds.joined(separator: ", "))")
        if let first = wiki.pages.first {
            let page = try await link.call("wikiPage", ["title": .string(first.title)], as: WikiPage.self)
            #expect(page.title == first.title)
            print("page '\(page.title)': \(Markdown.blocks(page.body).count) blocks")
        }
        await link.stop()
    }
}

/// Sends a message and follows the reply live, as the chat does. Only with TUCANO_TEST_SEND (it spends a reply).
@Suite("A real reply", .enabled(if: ProcessInfo.processInfo.environment["TUCANO_TEST_SEND"] != nil))
struct LiveReplyTests {
    @Test("a message goes up and the reply comes down, live")
    func reply() async throws {
        let pairing = try #require(Pairing.parse(ProcessInfo.processInfo.environment["TUCANO_TEST_LINK"] ?? ""))
        let link = Link(origin: pairing.origin, token: try #require(pairing.token, "TUCANO_TEST_LINK: a link with a token or a device key, not a one-time code"), pin: pairing.pin)
        var events = await link.incoming().makeAsyncIterator()
        guard case .hello = await events.next() else { Issue.record("no hello"); return }
        let snap = try await link.call("snapshot", as: Snapshot.self)
        let vera = try #require(snap.agents.first { $0.name == ProcessInfo.processInfo.environment["TUCANO_TEST_SEND"] })
        let dm = try #require(try await link.call("openDm", ["agentId": .string(vera.id)])?.plain)
        let sentAt = Date()
        try await link.call("sendMessage", ["conversationId": .string(dm), "text": .string("[teste do app iOS] Responda só: ok")])
        var mine = false, working = false, drafts = 0, final: Message?
        while final == nil, Date().timeIntervalSince(sentAt) < 120, let next = await events.next() {
            guard case .event(let e) = next else { continue }
            switch e {
            case .message(let m) where m.conversationId == dm:
                if m.author == .me || (snap.you != nil && m.author.personId == snap.you) { mine = true }
                if m.author.agentId == vera.id, m.isAnswer { final = m }
            case .agentReplies(dm, let list): if list.contains(where: { $0.agentId == vera.id && $0.going }) { working = true }
            case .agentDraft(dm, _, _): drafts += 1
            default: break
            }
        }
        print("my message: \(mine) | working seen: \(working) | drafts live: \(drafts) | reply in \(Int(Date().timeIntervalSince(sentAt))) s: \(final?.text.prefix(60) ?? "none")")
        #expect(mine && working && final != nil)
        await link.stop()
    }
}

/// Runs a routine twice and follows both, as the chat does. Only with TUCANO_TEST_QUIET, the id of a routine whose next run
/// answers and whose one after that finds nothing new: test/postgres-phone-routine-runs.test.ts has the server for it.
@Suite("A real routine", .enabled(if: ProcessInfo.processInfo.environment["TUCANO_TEST_QUIET"] != nil))
struct LiveQuietRunTests {
    @Test("a run with nothing new marks its request, live and when the app opens again; an answered one doesn't", .timeLimit(.minutes(1)))
    func quiet() async throws {
        let pairing = try #require(Pairing.parse(ProcessInfo.processInfo.environment["TUCANO_TEST_LINK"] ?? ""))
        let token = try #require(pairing.token, "TUCANO_TEST_LINK: a link with a token or a device key, not a one-time code")
        let id = try #require(ProcessInfo.processInfo.environment["TUCANO_TEST_QUIET"])
        let link = Link(origin: pairing.origin, token: token, pin: pairing.pin)
        var events = await link.incoming().makeAsyncIterator()
        guard case .hello = await events.next() else { Issue.record("no hello"); return }
        var history = History()
        let asked = history.asking()
        let snap = try await link.call("snapshot", as: Snapshot.self)
        history.open(snap, asked: asked, keep: false)
        let chat = try #require(snap.routines.first { $0.id == id }).conversationId

        try await link.call("runRoutine", ["id": .string(id)])
        var answered = false
        while !answered, let next = await events.next() {
            switch next {
            case .event(.message(let m)):
                history.heard(m)
                answered = m.conversationId == chat && m.isAnswer
            case .event(.messageChanged(let m)): history.changed(m)
            default: break
            }
        }
        #expect(marks(history, chat) == [false])

        try await link.call("runRoutine", ["id": .string(id)])
        var before: [Bool] = [], marked = false
        while !marked, let next = await events.next() {
            switch next {
            case .event(.message(let m)):
                history.heard(m)
                before = marks(history, chat)
            case .event(.messageChanged(let m)):
                history.changed(m)
                marked = m.conversationId == chat && m.noNews
            default: break
            }
        }
        #expect(before == [false, false])
        #expect(marks(history, chat) == [false, true])
        await link.stop()

        // The app opens again: first with the copy on the phone, then with what the server says.
        var again = History()
        again.restore(try history.messages.values.map { try JSONDecoder().decode(Message.self, from: JSONSerialization.data(withJSONObject: $0.kept)) })
        #expect(marks(again, chat) == [false, true])
        let anew = Link(origin: pairing.origin, token: token, pin: pairing.pin)
        var more = await anew.incoming().makeAsyncIterator()
        guard case .hello = await more.next() else { Issue.record("no hello again"); return }
        var fresh = History()
        let then = fresh.asking()
        fresh.open(try await anew.call("snapshot", as: Snapshot.self), asked: then, keep: false)
        #expect(marks(fresh, chat) == [false, true])
        await anew.stop()
    }

    /// Whether each request of a routine there is marked, the oldest first.
    private func marks(_ history: History, _ conversationId: String) -> [Bool] {
        history.messages.values
            .filter { if case .routine = $0.author { $0.conversationId == conversationId } else { false } }
            .sorted { $0.at < $1.at }
            .map(\.noNews)
    }
}

/// Invites that ask for a code, on a server that stops sending email while they are open. Only with TUCANO_TEST_NO_CODE, a
/// folder where this test and test/postgres-phone-own-invites.test.ts, which has the server for it, take turns by files.
@Suite("Invites on a real server that stopped sending email", .enabled(if: ProcessInfo.processInfo.environment["TUCANO_TEST_NO_CODE"] != nil))
@MainActor struct LiveNoCodeTests {
    private let turns = URL(fileURLWithPath: ProcessInfo.processInfo.environment["TUCANO_TEST_NO_CODE"] ?? "")

    /// What the other side wrote, once it is whole.
    private func told(_ name: String) async throws -> [String: String] {
        while true {
            if let data = try? Data(contentsOf: turns.appendingPathComponent(name)) {
                if data.isEmpty, name == "quiet" { return [:] }
                if let said = try? JSONDecoder().decode([String: String].self, from: data) { return said }
            }
            try await Task.sleep(for: .milliseconds(50))
        }
    }

    private func reached(_ name: String) throws { try Data().write(to: turns.appendingPathComponent(name)) }

    private func opened(_ link: String?) async throws -> JoinDesk {
        let pairing = try #require(Pairing.parse(link ?? ""))
        let desk = JoinDesk(pairing, device: "iPhone", lang: { "pt" })
        await desk.open()
        return desk
    }

    @Test("an invite whose code can't go says so on opening, midway and in the list", .timeLimit(.minutes(2)))
    func noCode() async throws {
        let links = try await told("links")
        let asking = try await opened(links["asking"]), typing = try await opened(links["typing"]), naming = try await opened(links["naming"])
        #expect([asking.step, typing.step, naming.step] == [.confirm, .confirm, .confirm])
        await typing.confirm()
        await naming.confirm()
        try reached("asked")
        let codes = try await told("codes")
        _ = await naming.enter(codes["naming"] ?? "")
        #expect([asking.step, typing.step, naming.step] == [.confirm, .code, .name])
        try reached("midway")
        _ = try await told("quiet")

        await asking.confirm()
        let typed = await typing.enter(codes["typing"] ?? "")
        let named = await naming.join("Cora Luz")
        #expect(typed == nil && named == nil)
        for desk in [asking, typing, naming] { #expect(desk.step == .noCode && desk.problem == nil) }

        let one = try await opened(links["asking"]), several = try await opened(links["shared"])
        #expect(one.step == .noCode && !one.several && one.codeTo == nil && one.invited == nil)
        #expect(several.step == .noCode && several.several && several.invited == nil)

        let owner = try #require(Pairing.parse(links["owner"] ?? ""))
        let link = Link(origin: owner.origin, token: try #require(owner.token))
        var events = await link.incoming().makeAsyncIterator()
        guard case .hello = await events.next() else { Issue.record("no hello"); return }
        let list = try await link.call("openInvites", as: [OpenInvite].self)
        let waiting = try #require(list.first { $0.id == links["id"] })
        #expect(waiting.needsAnother && waiting.marks == [.needsAnother] && waiting.note(renews: true) == .makeAnother)
        await link.stop()
    }
}

/// Deletes the first message of a thread for good while the thread is open, on the desktop's Tucano. Only with
/// TUCANO_TEST_THREAD, which has its pairing link: it makes a channel there.
@Suite("A thread whose first message goes", .enabled(if: ProcessInfo.processInfo.environment["TUCANO_TEST_THREAD"] != nil))
struct LiveThreadTests {
    @Test("shows nothing in its place, and only the server says that it is gone")
    func gone() async throws {
        let pairing = try #require(Pairing.parse(ProcessInfo.processInfo.environment["TUCANO_TEST_THREAD"] ?? ""))
        let link = Link(origin: pairing.origin, token: try #require(pairing.token), pin: pairing.pin)
        var events = await link.incoming().makeAsyncIterator()
        guard case .hello = await events.next() else { Issue.record("no hello"); return }
        var history = History()
        let roots = await ThreadRoots()
        let asked = history.asking()
        history.open(try await link.call("snapshot", as: Snapshot.self), asked: asked, keep: false)
        let channel = try #require(try await link.call("createChannel", ["name": .string("iphone-thread")])?.plain)
        func say(_ text: String, thread: String? = nil) async throws -> String {
            var params: [String: JSON] = ["conversationId": .string(channel), "text": .string(text)]
            if let thread { params["threadId"] = .string(thread) }
            try await link.call("sendMessage", params)
            while let next = await events.next() {
                guard case .event(.message(let m)) = next, m.conversationId == channel, m.text == text else { continue }
                history.heard(m)
                return m.id
            }
            throw URLError(.networkConnectionLost)
        }
        let other = try await say("Another one")
        let root = try await say("The first one")
        let reply = try await say("Its reply", thread: root)
        // What the person said: the server says after each message when no agent is there to answer.
        func rows(_ thread: String?) -> [String] {
            history.index.rows(channel, thread: thread, flat: false).map(\.id).filter { [other, root, reply].contains($0) }
        }
        #expect(rows(root) == [root, reply] && rows(nil) == [other, root])

        try await link.call("deleteMessage", ["messageId": .string(root)])
        while let next = await events.next() {
            guard case .event(.messagesRemoved(let ids, _)) = next else { continue }
            #expect(Set(ids).isSuperset(of: [root, reply]))
            history.removed(ids)
            await roots.removed(ids)
            break
        }
        #expect(rows(root).isEmpty && rows(nil) == [other])
        let left = history.messages[root]
        #expect(await roots.standing(root, in: channel, root: left, online: true) == .gone)

        await roots.opened()
        #expect(await roots.standing(root, in: channel, root: nil, online: true) == .looking)
        let thread = try await link.call(.threadMessages(root), as: [Message].self)
        let when = history.asking()
        let there = history.joinThread(channel, root, asked: when, thread)
        #expect(thread.isEmpty && !there && rows(root).isEmpty)
        #expect(try await link.call(.threadMessages(other), as: [Message].self).first?.id == other)
        await link.stop()
    }
}

/// Reads again what is here from before a whole state, as the Store does. Only with TUCANO_TEST_AGAIN: the pairing link,
/// a long conversation, and a thread there from well before its last pages.
@Suite("What is read again from a real server", .enabled(if: ProcessInfo.processInfo.environment["TUCANO_TEST_AGAIN"] != nil))
struct LiveReadAgainTests {
    @Test("is the page and the thread that were here, and nothing between them")
    func again() async throws {
        let given = try JSONDecoder().decode([String: String].self, from: Data((ProcessInfo.processInfo.environment["TUCANO_TEST_AGAIN"] ?? "").utf8))
        let pairing = try #require(Pairing.parse(given["link"] ?? "")), chat = try #require(given["conversation"]), root = try #require(given["thread"])
        let link = Link(origin: pairing.origin, token: try #require(pairing.token))
        var events = await link.incoming().makeAsyncIterator()
        guard case .hello = await events.next() else { Issue.record("no hello"); return }
        func page(_ asked: History.Page) async throws -> (messages: [Message], since: Double?) {
            let answer = try await link.call(.olderMessages(asked.conversationId, before: asked.before, through: asked.through))
            guard case .object(let o)? = answer, case .number(let since)? = o["since"] else { throw URLError(.cannotParseResponse) }
            return (try o["messages"]?.decode([Message].self) ?? [], since)
        }

        var history = History()
        var asked = history.asking()
        history.open(try await link.call("snapshot", as: Snapshot.self), asked: asked, keep: false)
        let first = history.older(chat)
        let older = try #require(first)
        let brought = try await page(older)
        try history.join(older, brought.messages, since: brought.since)
        asked = history.asking()
        let thread = try await link.call(.threadMessages(root), as: [Message].self)
        #expect(history.messages[root] == nil && !brought.messages.isEmpty)
        let here = history.joinThread(chat, root, asked: asked, thread)
        #expect(here)

        try await link.call(.archiveThread(root, archived: true))
        let shelved = try await link.call(.threadMessages(root), as: [Message].self)
        #expect(shelved.first?.threadArchivedAt != nil)
        #expect(shelved.count == thread.count)
        try await link.call(.archiveThread(root, archived: false))
        let restored = try await link.call(.threadMessages(root), as: [Message].self)
        #expect(restored == thread)
        try await link.call("editMessage", ["messageId": .string(root), "text": .string("changed far back")])
        asked = history.asking()
        history.open(try await link.call("snapshot", as: Snapshot.self), asked: asked, keep: true, openInTabs: [chat])
        var read: [Int] = []
        while let next = history.again(chat) {
            let now = try await page(next)
            read.append(now.messages.count)
            try history.renew(next, now.messages, since: now.since)
        }
        for id in history.alone(chat) {
            asked = history.asking()
            let now = try await link.call(.threadMessages(id), as: [Message].self)
            read.append(now.count)
            _ = history.joinThread(chat, id, asked: asked, now)
        }
        #expect(read == [brought.messages.count, thread.count])
        #expect(history.stale.isEmpty && history.messages[root]?.text == "changed far back")
        await link.stop()
    }
}
