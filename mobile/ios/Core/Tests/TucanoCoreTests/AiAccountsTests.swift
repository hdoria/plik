import Foundation
import Testing
@testable import TucanoCore

/// What the server says of the accounts agents answer through, and what may be done with each.
struct AiAccountsTests {
    private static let catalog: AiCatalog = {
        let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../Tucano/Resources/ai-catalog.json").standardizedFileURL
        return (try? AiCatalog(Data(contentsOf: file))) ?? AiCatalog()
    }()

    private func json(_ s: String) throws -> JSON { try JSONDecoder().decode(JSON.self, from: Data(s.utf8)) }
    /// Ana's Claude, with these fields over its own.
    private func account(_ more: String = "{}") throws -> JSON {
        guard case .object(let base) = try json(#"{"id":"s1","provider":"anthropic","name":"Claude de Ana","state":"ready","mine":true,"owner":"Ana","answers":"owner","signingIn":false,"signedInAt":5,"agents":2}"#), case .object(let over) = try json(more) else { return .null }
        return .object(base.merging(over) { $1 })
    }
    private func here(account more: String = "{}", _ settings: String = "{}") throws -> AiHere {
        guard case .object(let over) = try json(settings) else { throw CocoaError(.coderInvalidValue) }
        let base: [String: JSON] = ["accounts": .array([try account(more)]), "connections": try json(#"[{"provider":"openai","source":"settings","state":"ready","last4":"ab12","checkedAt":7,"agents":1}]"#), "default": .null]
        return try AiHere(installation: .object(base.merging(over) { $1 }))
    }
    private func one(_ more: String = "{}") throws -> Subscription { try #require(try here(account: more).accounts.first) }

    @Test("is read whole") func whole() throws {
        let h = try here(#"{"default":{"provider":"anthropic","model":"claude-sonnet-5-6","account":"s1"},"serverModel":"gpt-6.2-sol"}"#)
        #expect(h.reach == .installation && h.serverModel == "gpt-6.2-sol")
        #expect(h.standard == AiChoice(provider: "anthropic", model: "claude-sonnet-5-6", account: "s1"))
        #expect(h.accounts.first?.provider == .anthropic && h.accounts.first?.until == nil && h.accounts.first?.agents == 2)
        #expect(h.keys.first?.last4 == "ab12" && h.keys.first?.source == .settings)
    }

    @Test("to who runs nothing is their own accounts, and no more") func own() throws {
        let h = try AiHere(own: .array([account()]))
        #expect(h.reach == .own && h.accounts.count == 1 && h.keys.isEmpty && h.standard == nil && h.serverModel == nil)
    }

    @Test("is refused without its lists: an empty one would say that nothing is connected") func lists() throws {
        for bad in ["null", "{}", #"{"accounts":[]}"#, #"{"connections":[]}"#, #"{"accounts":[],"connections":{}}"#, "[]"] {
            let answer = try json(bad)
            #expect(throws: (any Error).self, "\(bad)") { try AiHere(installation: answer) }
        }
        for bad in ["null", "{}", #"{"accounts":[]}"#] {
            let answer = try json(bad)
            #expect(throws: (any Error).self) { try AiHere(own: answer) }
        }
    }

    @Test("leaves out what a newer server has and this app cannot tell, and counts it, without losing the rest") func newer() throws {
        for newer in [#"{"state":"novo"}"#, #"{"answers":"amigos"}"#, #"{"provider":"outro"}"#, #"{"id":3}"#] {
            let h = try AiHere(own: .array([account(newer), account(#"{"id":"s2"}"#)]))
            #expect(h.accounts.map(\.id) == ["s2"] && h.leftOut == 1, "\(newer)")
        }
        let h = try here(#"{"connections":[{"provider":"gemini","source":"settings","state":"nova","agents":0}]}"#)
        #expect(h.keys.isEmpty && h.leftOut == 1 && h.accounts.count == 1)
        // Connected all the same: it isn't offered as one to connect.
        #expect(!h.keysLeft.contains("gemini"))
    }

    @Test("signing in comes first, then nobody, then its state") func status() throws {
        #expect(try one(#"{"signingIn":true,"state":"signed-out"}"#).status == .signingIn)
        #expect(try one(#"{"answers":"nobody","state":"signed-out"}"#).status == .paused)
        #expect(try one(#"{"state":"limited"}"#).status == .limited)
        #expect(try one(#"{"state":"signed-out"}"#).status == .signedOut)
        #expect(try one().status == .ready)
    }

    @Test("the hint says who can do something about it") func hints() throws {
        #expect(try one(#"{"answers":"nobody"}"#).hint(runs: true) == .nobody)
        #expect(try one(#"{"state":"signed-out"}"#).hint(runs: true) == .signIn)
        #expect(try one(#"{"state":"signed-out","mine":false}"#).hint(runs: true) == .onlyOwner)
        #expect(try one(#"{"state":"signed-out"}"#).hint(runs: false) == .onlyAdmin)
        #expect(try one(#"{"state":"limited"}"#).hint(runs: true) == .limited(until: nil))
        #expect(try one(#"{"state":"limited","until":9}"#).hint(runs: true) == .limited(until: 9))
        #expect(try one().hint(runs: true) == nil)
    }

    @Test("only its person signs in again, and only while they run the installation") func again() throws {
        #expect(try one(#"{"state":"signed-out"}"#).signsInAgain(runs: true))
        #expect(try !one(#"{"state":"signed-out"}"#).signsInAgain(runs: false))
        #expect(try !one(#"{"state":"signed-out","mine":false}"#).signsInAgain(runs: true))
        #expect(try !one().signsInAgain(runs: true))
    }

    @Test("whom it answers is a choice only for who may make it") func audience() throws {
        #expect(try one().audience(runs: true) == .pick)
        #expect(try one().audience(runs: false) == .fixed)
        #expect(try one(#"{"mine":false}"#).audience(runs: true) == .fixed)
        #expect(try one(#"{"mine":false,"answers":"everyone"}"#).audience(runs: true) == .pick)
        #expect(try one(#"{"answers":"everyone"}"#).audience(runs: false) == .pick)
        #expect(try one(#"{"answers":"nobody"}"#).audience(runs: true) == .hidden)
    }

    @Test("the use of a window that renewed says nothing") func usage() throws {
        let a = try one(#"{"usage":{"fiveHour":{"utilization":0.426,"resetsAt":100},"sevenDay":{"utilization":0.9,"resetsAt":50}}}"#)
        #expect(a.usage(at: 60) == [Subscription.Usage(window: .session, percent: 43, resetsAt: 100)])
        #expect(a.usage(at: 20).map(\.window) == [.session, .week])
        #expect(try one().usage(at: 20).isEmpty)
    }

    @Test("a company account is Claude on a team or enterprise plan") func company() {
        #expect(PlanProvider.anthropic.ofCompany("team") && PlanProvider.anthropic.ofCompany("enterprise"))
        #expect(!PlanProvider.anthropic.ofCompany("max") && !PlanProvider.openai.ofCompany("team") && !PlanProvider.anthropic.ofCompany(nil))
    }

    @Test("a new account takes the first free name, within what the server accepts") func names() {
        #expect(automaticNames("Claude de Ana").prefix(3) == ["Claude de Ana", "Claude de Ana 2", "Claude de Ana 3"])
        #expect(automaticNames("Claude de Ana").count == 9)
        #expect(automaticNames(String(repeating: "x", count: 60)).allSatisfy { $0.count <= 40 })
    }

    @Test("a provider already connected is not offered again, and one with no key never is") func keys() throws {
        let left = try here().keysLeft
        #expect(left.contains("gemini") && !left.contains("openai") && !left.contains("xai"))
        #expect(try here(#"{"serverModel":"gpt-6.2-sol"}"#).leavesServerKey("openai"))
        #expect(try !here().leavesServerKey("openai"))
        #expect(try !here(#"{"serverModel":"gpt-6.2-sol"}"#).leavesServerKey("anthropic"))
    }

    @Test("the picker has what is connected, and the server's model only when there is one") func picks() throws {
        let picks = try here().defaultPicks(Self.catalog)
        #expect(picks.allSatisfy { $0.value != nil } && picks.first?.value?.account == "s1")
        #expect(picks.contains { $0.value?.provider == "openai" && $0.value?.account == nil })
        #expect(try here(#"{"serverModel":"gpt-6.2-sol"}"#).defaultPicks(Self.catalog).first?.value == nil)
        #expect(try !here(account: #"{"signedInAt":null}"#).defaultPicks(Self.catalog).contains { $0.value?.account == "s1" })
    }

    @Test("what is wrong with the default is said") func note() throws {
        func through(_ more: String) throws -> AiHere.DefaultNote? { try here(account: more, #"{"default":{"provider":"anthropic","model":"claude-sonnet-5-6","account":"s1"}}"#).defaultNote }
        #expect(try here().defaultNote == .missing)
        #expect(try here(#"{"serverModel":"gpt-6.2-sol"}"#).defaultNote == nil)
        #expect(try here(#"{"serverModel":"gpt-6.2-sol","connections":[]}"#).defaultNote == .keyStopped)
        #expect(try here(#"{"default":{"provider":"gemini","model":"x"}}"#).defaultNote == .keyStopped)
        #expect(try through(#"{"state":"signed-out"}"#) == .stopped)
        #expect(try through(#"{"state":"signed-out","mine":false}"#) == .stoppedOther("Ana"))
        #expect(try through(#"{"id":"gone"}"#) == .stopped)
        #expect(try through(#"{"answers":"nobody"}"#) == .nobody("Ana"))
        #expect(try through("{}") == .onlyYou)
        #expect(try through(#"{"mine":false}"#) == .onlyOne("Ana"))
        #expect(try through(#"{"answers":"everyone"}"#) == nil)
    }

    @Test("a change whose answer never came is told by what the server has now") func shows() throws {
        let choice = AiChoice(provider: "anthropic", model: "m", account: "s1")
        let key = #"{"provider":"openai","source":"settings","state":"ready","checkedAt":7,"agents":1}"#
        let now = try here(), none = try here(#"{"accounts":[],"connections":[]}"#)
        #expect(try here(account: #"{"name":"Novo nome"}"#).shows(.rename(id: "s1", name: " Novo  nome ")))
        #expect(!now.shows(.rename(id: "s1", name: "Novo")) && !none.shows(.rename(id: "s1", name: "Novo")))
        #expect(now.shows(.audience(id: "s1", .owner)) && !now.shows(.audience(id: "s1", .everyone)))
        #expect(none.shows(.remove(id: "s1")) && !now.shows(.remove(id: "s1")))
        // One this app can't read isn't one that is gone.
        #expect(try !here(account: #"{"state":"novo"}"#).shows(.remove(id: "s1")))
        #expect(now.shows(.checkKey("openai", since: 6)) && !now.shows(.checkKey("openai", since: 7)))
        #expect(try !here("{\"connections\":[\(key.replacingOccurrences(of: "ready", with: "review"))]}").shows(.checkKey("openai", since: 6)))
        let own = try here("{\"connections\":[\(key.replacingOccurrences(of: "settings", with: "server"))]}")
        #expect(none.shows(.removeKey("openai")) && own.shows(.removeKey("openai")) && !now.shows(.removeKey("openai")))
        #expect(!own.hasTypedKey("openai") && now.hasTypedKey("openai"))
        #expect(now.shows(.standard(nil)) && !now.shows(.standard(choice)))
        #expect(try here(#"{"default":{"provider":"anthropic","model":"m","account":"s1"}}"#).shows(.standard(choice)))
    }

    /// A key typed for openai, ending in cd34, and the one there once the answer is lost.
    private func there(_ more: String) throws -> AiHere {
        guard case .object(let over) = try json(more) else { throw CocoaError(.coderInvalidValue) }
        let base: [String: JSON] = ["provider": .string("openai"), "source": .string("settings"), "state": .string("ready"), "agents": .number(0)]
        return try AiHere(installation: .object(["accounts": .array([]), "connections": .array([.object(base.merging(over) { $1 })]), "default": .null]))
    }

    @Test("the first key of a provider is told by how the one there ends, and by who typed it", arguments: [
        ("it is there", #"{"last4":"cd34","checkedAt":8}"#, true),
        ("it is there, with no hour said", #"{"last4":"cd34"}"#, true),
        ("someone else's is there", #"{"last4":"ef56","checkedAt":8}"#, false),
        ("another provider's ends as it does", #"{"provider":"gemini","last4":"cd34","checkedAt":8}"#, false),
        ("the server's own is there, and ends as it does", #"{"source":"server","last4":"cd34","checkedAt":8}"#, false),
        ("the server says no ending", #"{"checkedAt":8}"#, false),
        ("this app can't read the one there", #"{"last4":"cd34","checkedAt":8,"state":"nova"}"#, false),
        ("the server can't read the one there", #"{"last4":"cd34","checkedAt":8,"state":"unreadable"}"#, false),
    ] as [(String, String, Bool)])
    func first(what: String, now: String, went: Bool) throws {
        #expect(try there(now).shows(.connectKey("openai", had: false, last4: "cd34", since: nil)) == went, "\(what)")
    }

    @Test("a first key is not there while the provider has none") func noFirst() throws {
        #expect(try !here(#"{"connections":[]}"#).shows(.connectKey("openai", had: false, last4: "cd34", since: nil)))
    }

    /// Over the key that is there, which ends in ab12 and was checked at 7.
    @Test("a key put in the place of another is told by its provider, how it ends and when it was checked", arguments: [
        ("it took its place", "cd34", 7, #"{"last4":"cd34","checkedAt":8}"#, true),
        ("it ends as the one before it", "ab12", 7, #"{"last4":"ab12","checkedAt":8}"#, true),
        ("it was checked by a clock that was set back", "cd34", 7, #"{"last4":"cd34","checkedAt":6}"#, true),
        ("the old one is there", "cd34", 7, #"{"last4":"ab12","checkedAt":7}"#, false),
        ("the old one is there, and ends as the new", "ab12", 7, #"{"last4":"ab12","checkedAt":7}"#, false),
        ("someone else's is there", "cd34", 7, #"{"last4":"ef56","checkedAt":8}"#, false),
        ("another provider's ends as it does", "cd34", 7, #"{"provider":"gemini","last4":"cd34","checkedAt":8}"#, false),
        ("nobody knows when the old one was checked", "cd34", nil, #"{"last4":"cd34","checkedAt":8}"#, false),
        ("the server says no ending", "cd34", 7, #"{"checkedAt":8}"#, false),
        ("the server says no hour", "cd34", 7, #"{"last4":"cd34"}"#, false),
        ("this app can't read the one there", "cd34", 7, #"{"last4":"cd34","checkedAt":8,"state":"nova"}"#, false),
        ("the server cannot read the one there, even with matching metadata", "cd34", 7, #"{"last4":"cd34","checkedAt":8,"state":"unreadable"}"#, false),
    ] as [(String, String, Double?, String, Bool)])
    func replaced(what: String, last4: String, since: Double?, there: String, went: Bool) throws {
        let now = try self.there(there)
        #expect(now.shows(.connectKey("openai", had: true, last4: last4, since: since)) == went, "\(what)")
        // With the list never read, nobody knows whether there was one.
        #expect(!now.shows(.connectKey("openai", had: nil, last4: last4, since: since)) && !now.shows(.connectKey("openai", had: nil, last4: last4, since: nil)), "\(what)")
    }
}
