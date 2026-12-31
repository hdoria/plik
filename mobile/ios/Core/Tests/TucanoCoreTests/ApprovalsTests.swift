import Foundation
import Testing
@testable import TucanoCore

/// Whether what an agent proposed can be approved for now (src/shared/agents.ts AgentReplyView.approvalUnavailable).
@Suite("A proposal that can only be refused for now")
struct ApprovalsTests {
    private func read<T: Decodable>(_ text: String) throws -> T { try JSONDecoder().decode(T.self, from: Data(text.utf8)) }
    /// `more`: beside the proposal, as the server sends it. `inside`: in it.
    private func reply(_ more: String = "", inside: String = "", status: String = "pending", in conversation: String = "c") throws -> AgentReply {
        try read(#"{"id":"r","agentId":"a","conversationId":"\#(conversation)","requestId":"m","status":"done",\#(more)"createdAt":1,"proposal":{"id":"p","tool":"remember","status":"\#(status)","text":"Closed on Monday",\#(inside)"createdAt":1,"expiresAt":9}}"#)
    }
    private static let unavailable = #""approvalUnavailable":true,"#

    @Test("can be approved, also on a server that says nothing of it")
    func free() throws {
        #expect(try reply().held(paused: false) == nil)
        #expect(try reply(#""approvalUnavailable":null,"#).held(paused: false) == nil)
    }

    @Test("something it depends on is other than it was, paused or not")
    func changed() throws {
        let held = try reply(Self.unavailable)
        #expect(held.held(paused: false) == .changed && held.held(paused: true) == .changed)
        // All it would do is still here to be read, and refused.
        #expect(held.proposal?.decidable == true)
    }

    @Test("agents are paused")
    func paused() throws { #expect(try reply().held(paused: true) == .paused) }

    @Test("nothing holds one that ended, or that this phone doesn't show whole")
    func over() throws {
        #expect(try reply(Self.unavailable, status: "done").held(paused: true) == nil)
        #expect(try reply(Self.unavailable, inside: #""alsoTells":"everyone","#).held(paused: true) == nil)
    }

    @Test("is another to the ones around it as it is held and as it is free again")
    func around() throws {
        let (free, held) = (try reply(), try reply(Self.unavailable))
        #expect(Set([free.standsAs(paused: false), free.standsAs(paused: true), held.standsAs(paused: false)]).count == 3)
        #expect(try reply(#""draft":"So far","#).standsAs(paused: false) == free.standsAs(paused: false))
    }

    @Test("the book says how the one on an older card is by now, held or free again")
    func book() throws {
        let free = try reply()
        let held = try reply(Self.unavailable)
        var b = ReplyBook()
        b.open(ReplyAccess(available: true, paused: false))
        b.heard("c", [held])
        #expect(b.held(free, paused: false) == .changed)
        b.heard("c", [free])
        #expect(b.held(held, paused: false) == nil && b.held(free, paused: true) == .paused)
    }

    @Test("the book knows where one waits, held or not, and forgets it once it ends")
    func waitingIn() throws {
        var b = ReplyBook()
        b.open(ReplyAccess(available: true, paused: false))
        b.heard("c", [try reply(Self.unavailable)])
        b.heard("d", [try reply(status: "done", in: "d")])
        b.heard("e", [])
        #expect(b.waitingIn == ["c"])
        b.heard("c", [try reply(status: "refused")])
        #expect(b.waitingIn.isEmpty)
    }

    private static let agent = #"{"id":"a","name":"Ana"}"#
    private static func channel(_ more: String = "", members: String = #"["a"]"#, since: Int = 1) -> String {
        #"{"id":"c","kind":"channel","name":"team",\#(more)"members":\#(members),"people":[{"id":"me","since":\#(since)}]}"#
    }
    private func moves(_ event: String, agents: [String] = [Self.agent], conversations: [String] = [Self.channel()]) throws -> Bool {
        let told: JSON = try read(event)
        let e = try #require(Event.decode(told))
        return e.movesApprovals(try agents.map { try read($0) }, try conversations.map { try read($0) })
    }

    @Test("may have changed with who is here, a service, a computer or a folder", arguments: [
        #"{"type":"people","people":[]}"#, #"{"type":"connections"}"#, #"{"type":"agent_computers"}"#, #"{"type":"docs"}"#,
    ])
    func moved(_ event: String) throws { #expect(try moves(event)) }

    @Test("may have changed with who answers in a channel, or reads it", arguments: [
        ApprovalsTests.channel(#""answers":"auto","#), ApprovalsTests.channel(#""lead":"a","#), ApprovalsTests.channel(members: "[]"),
        ApprovalsTests.channel(since: 2), ApprovalsTests.channel(#""archived":true,"#),
    ])
    func movedThere(_ channel: String) throws { #expect(try moves(#"{"type":"conversation","conversation":\#(channel)}"#)) }

    @Test("may have changed with what an agent may do with the wiki, and with one that was not here")
    func movedAgent() throws {
        #expect(try moves(#"{"type":"agent","agent":{"id":"a","name":"Ana","wiki":"none"}}"#))
        #expect(try moves(#"{"type":"agent","agent":\#(Self.agent)}"#, agents: []))
        #expect(try moves(#"{"type":"conversation","conversation":\#(Self.channel())}"#, conversations: []))
    }

    @Test("not with a message, another name, a reply's news or a pause, which this phone hears by itself", arguments: [
        #"{"type":"conversation","conversation":\#(ApprovalsTests.channel(#""unread":3,"#))}"#,
        #"{"type":"agent","agent":{"id":"a","name":"Bia","used":4}}"#,
        #"{"type":"agent_draft","conversationId":"c","replyId":"r","draft":"So far"}"#,
        #"{"type":"agent_replies","conversationId":"c","replies":[]}"#,
        #"{"type":"agents_paused","paused":true}"#,
    ])
    func still(_ event: String) throws { #expect(try !moves(event)) }

    @Test("said once for many cards at once, and again when it comes back")
    func echo() {
        var said = Echo()
        let at: [(Held, TimeInterval)] = [(.paused, 0), (.paused, 0), (.paused, 0.9), (.changed, 1), (.paused, 1.1), (.paused, 2.2)]
        let heard = at.map { said.first($0.0, at: $0.1) }
        #expect(heard == [true, false, false, true, true, true])
    }
}
