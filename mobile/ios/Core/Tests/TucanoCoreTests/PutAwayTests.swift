import Foundation
import Testing
@testable import TucanoCore

/// The ✕ of the lines over the field, as the screen uses it: it draws what is left and says so, then come the taps.
@Suite("The lines of replies put away for now")
struct PutAwayTests {
    private final class Screen {
        var lines: [AgentReply]
        var away = PutAway()
        var standing = Standing()
        var sight = Sight()
        var left: [String] { away.left(of: lines).map(\.id) }

        init(_ ids: String...) throws {
            lines = try ids.map(PutAwayTests.reply)
            over([], at: 0)
        }
        func draw(at now: TimeInterval) { standing.seen(left.joined(separator: ","), at: now) }
        func over(_ windows: [Over.Window], at now: TimeInterval) { sight.seen(Over(app: 0, windows: windows), at: now) }
        func tap(_ place: Int, at now: TimeInterval) -> Bool {
            draw(at: now)
            guard standing.takes(at: now), sight.takes(at: now) else { return false }
            away.put(left[place])
            draw(at: now)
            return true
        }
    }
    private static func reply(_ id: String) throws -> AgentReply {
        try JSONDecoder().decode(AgentReply.self, from: Data(#"{"id":"\#(id)","agentId":"a","conversationId":"c","requestId":"m","status":"failed"}"#.utf8))
    }

    @Test("a second quick tap does not put away the line that took the place of the first", arguments: [(0, "r2"), (1, "r1")])
    func twice(first: Int, next: String) throws {
        let screen = try Screen("r1", "r2")
        screen.draw(at: 1)
        #expect(screen.tap(first, at: 2))
        #expect(!screen.tap(0, at: 2.1))
        #expect(screen.left == [next])
    }

    @Test("a tap of its own on each puts both away")
    func apart() throws {
        let screen = try Screen("r1", "r2")
        screen.draw(at: 1)
        #expect(screen.tap(1, at: 1.6))
        #expect(screen.tap(0, at: 2.2))
        #expect(screen.left.isEmpty)
    }

    @Test("why a channel's lead stays out comes back only for another reason, another agent or another channel, and not at each message")
    func leadOut() throws {
        func out(_ id: String, _ reason: String = "plan-limit", agent: String = "a", in channel: String = "c", _ more: String = "") throws -> AgentReply {
            try JSONDecoder().decode(AgentReply.self, from: Data(#"{"id":"\#(id)","agentId":"\#(agent)","conversationId":"\#(channel)","status":"failed","reason":"\#(reason)","leadOut":true\#(more)}"#.utf8))
        }
        var away = PutAway()
        #expect(away.left(out: nil) == nil)
        #expect(away.left(out: try out("o1"))?.id == "o1")
        away.put(out: try out("o1"))
        #expect(away.left(out: try out("o2")) == nil)
        #expect(away.left(out: nil) == nil)
        #expect(away.left(out: try out("o3")) == nil)
        #expect(away.left(out: try out("o4", "signed-out"))?.id == "o4")
        #expect(away.left(out: try out("o5", agent: "b"))?.id == "o5")
        #expect(away.left(out: try out("o6", in: "other"))?.id == "o6")
        away.put(out: try out("o7", "spending-limit"))
        #expect(away.left(out: try out("o8", "spending-limit")) == nil)
        #expect(away.left(out: try out("o9", "spending-limit", #","limitOf":"agent""#))?.id == "o9")
        // The lines of what this person asked for are put away apart.
        #expect(away.left(of: [try Self.reply("r1")]).map(\.id) == ["r1"])
    }

    @Test("one that has just failed is not put away by a tap that was meant for another")
    func arrived() throws {
        let screen = try Screen("r1")
        screen.draw(at: 1)
        screen.lines.append(try Self.reply("r2"))
        screen.draw(at: 5)
        #expect(!screen.tap(1, at: 5.1))
        #expect(screen.left == ["r1", "r2"])
    }

    @Test("nor is one that was there all along by the second tap of a double one that closed a window over it")
    func under() throws {
        final class Photos {}
        let photos = Photos()
        let screen = try Screen("r1")
        screen.draw(at: 1)
        screen.over([.init(photos, leaving: false)], at: 5)
        screen.over([.init(photos, leaving: true)], at: 9)
        screen.over([], at: 9.4)
        #expect(!screen.tap(0, at: 9.5))
        #expect(screen.left == ["r1"])
        #expect(screen.tap(0, at: 10.1))
        #expect(screen.left.isEmpty)
    }
}
