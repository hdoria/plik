import Foundation
import Testing
@testable import TucanoCore

struct AgentAccessTests {
    private func access(_ json: String) throws -> AgentAccess { try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8)).agentAccess }

    @Test func theServerSaysWhoManagesAgents() throws {
        #expect(try access(#"{"postgres":{"agents":{"service":"available","manage":true}}}"#) == AgentAccess(manage: true, answers: true))
        #expect(try access(#"{"postgres":{"agents":{"service":"unavailable","manage":true}}}"#) == AgentAccess(manage: true, answers: false))
    }

    @Test func unsaidNothingIsOffered() throws {
        for json in ["{}", #"{"postgres":{}}"#, #"{"postgres":{"agents":3}}"#, #"{"postgres":{"agents":{"manage":"true"}}}"#] { #expect(try access(json) == AgentAccess()) }
    }

    @Test func itChangesWhileTheAppIsOpen() throws {
        let json = try JSONDecoder().decode(JSON.self, from: Data(#"{"type":"agent_access","access":{"service":"available","manage":true}}"#.utf8))
        guard case .agentAccess(let access)? = Event.decode(json) else { Issue.record("not read as agent access"); return }
        #expect(access == AgentAccess(manage: true, answers: true))
    }

    @Test func whatAgentsMayAnswerThroughChangesWhileTheAppIsOpen() throws {
        guard case .ai? = Event.decode(.object(["type": .string("ai")])) else { Issue.record("not read as a change of what is connected"); return }
    }

    @Test func anAgentIsEditedBroughtBackOrLeftAlone() throws {
        func offered(_ more: String, _ access: AgentAccess = AgentAccess(manage: true)) throws -> AgentAccess.Change? {
            access.offers(try JSONDecoder().decode(Agent.self, from: Data(#"{"id":"a"\#(more)}"#.utf8)))
        }
        #expect(try offered("") == .edit)
        #expect(try offered(#","archived":true"#) == .restore)
        #expect(try offered(#","archived":true,"deleted":true"#) == nil)
        #expect(try offered(#","kind":"tuca""#) == nil)
        #expect(try offered("", AgentAccess()) == nil)
        #expect(try offered(#","archived":true"#, AgentAccess()) == nil)
    }

    @Test func aNewAgentStartsInTestOnlyWithSomeoneToKeepItFrom() throws {
        func person(_ json: String) throws -> Person { try JSONDecoder().decode(Person.self, from: Data(json.utf8)) }
        let me = try person(#"{"id":"me","role":"member"}"#), other = try person(#"{"id":"ana","role":"member"}"#)
        let picked = try person(#"{"id":"me","role":"member","access":{"mode":"picked"}}"#)
        let access = AgentAccess(manage: true)
        #expect(access.testsFirst(me, among: [me, other]))
        #expect(!access.testsFirst(me, among: [me]))
        // The first of all is for whoever is here already.
        #expect(!access.testsFirst(me, among: [me, other], first: true))
        // It would not see the others of its own, so it could show them to no one.
        #expect(!access.testsFirst(picked, among: [picked, other]))
        #expect(!access.testsFirst(nil, among: [me, other]))
        #expect(!AgentAccess().testsFirst(me, among: [me, other]))
    }

    // Without an AI service none would answer after the pause either, so that is what stops them.
    @Test func noAgentAnswersWhileTheyArePausedOrWithoutAnAIService() throws {
        let here = try access(#"{"postgres":{"agents":{"service":"available"}}}"#), out = try access(#"{"postgres":{"agents":{"service":"unavailable"}}}"#)
        #expect(here.off(paused: false) == nil && here.off(paused: true) == .paused)
        #expect(out.off(paused: false) == .service && out.off(paused: true) == .service)
    }

    @Test func aServerThatDoesNotSayWhetherAnAIServiceIsHereDoesNotLackOne() throws {
        for json in ["{}", #"{"postgres":{}}"#, #"{"postgres":{"agents":{"manage":true}}}"#, #"{"postgres":{"agents":{"service":"starting"}}}"#, #"{"postgres":{"agents":{"service":false}}}"#] {
            let unsaid = try access(json)
            #expect(unsaid.answers == nil && unsaid.off(paused: false) == nil && unsaid.off(paused: true) == nil)
            // The pause is still said to who talks to an agent alone.
            #expect(unsaid.offOver(alone: true, paused: true) == .paused && unsaid.offOver(alone: true, paused: false) == nil)
        }
        let bare = try JSONDecoder().decode(JSON.self, from: Data(#"{"type":"agent_access"}"#.utf8))
        guard case .agentAccess(let access)? = Event.decode(bare) else { Issue.record("not read as agent access"); return }
        #expect(access == AgentAccess())
    }

    @Test func overTheFieldTheMissingServiceIsSaidOnlyToWhoTalksToAnAgentAlone() {
        let here = AgentAccess(answers: true), out = AgentAccess(answers: false)
        #expect(out.offOver(alone: true, paused: false) == .service && out.offOver(alone: true, paused: true) == .service)
        #expect(out.offOver(alone: false, paused: false) == nil && out.offOver(alone: false, paused: true) == nil)
        #expect(here.offOver(alone: false, paused: true) == .paused && here.offOver(alone: true, paused: true) == .paused)
        #expect(here.offOver(alone: true, paused: false) == nil)
    }

    @Test func onlyWhoManagesAgentsGivesOneInTestToTheTeam() throws {
        func releases(_ more: String, _ access: AgentAccess = AgentAccess(manage: true)) throws -> Bool {
            access.releases(try JSONDecoder().decode(Agent.self, from: Data(#"{"id":"a"\#(more)}"#.utf8)))
        }
        #expect(try releases(#","testing":true"#))
        #expect(try !releases(""))
        #expect(try !releases(#","testing":true,"archived":true"#))
        #expect(try !releases(#","testing":true"#, AgentAccess()))
    }
}
