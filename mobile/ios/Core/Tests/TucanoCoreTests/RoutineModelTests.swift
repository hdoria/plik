import Foundation
import Testing
@testable import TucanoCore

/// As in RoutineModel.test.ts, with the same account and catalog.
@Suite("The model in the form of a routine")
struct RoutineModelTests {
    private static let catalog: AiCatalog = {
        let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../Tucano/Resources/ai-catalog.json").standardizedFileURL
        return (try? AiCatalog(Data(contentsOf: file))) ?? AiCatalog()
    }()
    private static let plan = AiChoice(provider: "openai", model: "gpt-6-luna", account: "plan")
    private static let standard = #"{"provider":"anthropic","model":"claude-sonnet-5-6"}"#

    private static func account(_ id: String = "plan", _ name: String = "Team plan", answers: String = "everyone", mine: Bool = false, state: String = "ready") -> String {
        #"{"id":"\#(id)","name":"\#(name)","provider":"openai","answers":"\#(answers)","mine":\#(mine),"state":"\#(state)"}"#
    }
    private func options(_ accounts: [String] = [account(), account("other", "Other plan")], standard: String = standard, routines: Bool = true) throws -> AiOptions {
        let text = #"{"providers":["anthropic"],"accounts":[\#(accounts.joined(separator: ","))],"default":\#(standard),"routines":\#(routines)}"#
        return try JSONDecoder().decode(AiOptions.self, from: Data(text.utf8))
    }
    private func shown(_ model: String?, ai: AiChoice? = plan, manages: Bool = true, _ from: AiOptions?) -> RoutineModels? {
        RoutineModels(Self.catalog, from, ai: ai, model: model, manages: manages)
    }

    @Test func startsAsItsAgentsByItsNameAndHasOnlyWhatItsAgentAnswersThrough() throws {
        let all = try #require(shown(nil, try options()))
        #expect(all.entries == [
            .init(nil, "GPT-6 Luna"), .init("gpt-6.2-sol", "GPT-6.2 Sol"), .init("gpt-6.1-terra", "GPT-6.1 Terra"), .init("gpt-6-luna", "GPT-6 Luna"), .init("gpt-6.3-astra", "GPT-6.3 Astra"),
        ])
        #expect(all.note == nil)
        #expect(shown("gpt-6.1-terra", try options())?.note == .own)
    }

    @Test func ofAnAgentWithNoChoiceWhatAnswersByDefaultWithTheProvidersKey() throws {
        let all = try #require(shown(nil, ai: nil, try options()))
        #expect(all.entries.first?.name == "Claude Sonnet 5.6")
        #expect(all.entries.dropFirst().map(\.id) == Self.catalog.providers["anthropic"]?.key.map(\.id))
    }

    @Test func oneTheAgentCannotUseStaysInSightAndOneNewerThanThisAppIsNotSaidToBeGone() throws {
        let gone = shown("claude-opus-5-6", try options())
        #expect(gone?.entries[1] == .init("claude-opus-5-6", "Claude Opus 5.6", gone: true))
        #expect(gone?.note == .gone("Claude Opus 5.6"))
        let newer = shown("gpt-of-tomorrow", try options())
        #expect(newer?.entries[1] == .init("gpt-of-tomorrow", "gpt-of-tomorrow"))
        #expect(newer?.note == .unknown("gpt-of-tomorrow"))
    }

    @Test(arguments: [nil, "gpt-6.1-terra", "claude-opus-5-6"])
    func saysWhateverTheModelWhyTheAccountAnswersNone(_ model: String?) throws {
        #expect(shown(model, try options([Self.account(state: "signed-out")]))?.note == .signedOut("Team plan"))
        #expect(shown(model, try options([Self.account(answers: "owner")]))?.note == .private("Team plan"))
        #expect(shown(model, try options([Self.account(answers: "nobody", mine: true)]))?.note == .private("Team plan"))
        #expect(shown(model, try options([]))?.note == .notConnected)
    }

    @Test func saysNothingOfThisPersonsOwnAccountAndSaysWhenTheProvidersKeyIsGone() throws {
        #expect(shown(nil, try options([Self.account(answers: "owner", mine: true)]))?.note == nil)
        #expect(shown(nil, ai: AiChoice(provider: "openai", model: "gpt-6-luna"), try options())?.note == .notConnected)
    }

    @Test func isNotThereOnAServerFromBeforeItBeforeItIsReadOrWithNothingThatAnswers() throws {
        #expect(shown(nil, try options(routines: false)) == nil)
        #expect(shown(nil, nil) == nil)
        #expect(shown(nil, ai: nil, try options(standard: "null")) == nil)
    }

    @Test func whoDoesNotManageAgentsMayOnlyGoBackToTheAgents() throws {
        #expect(shown(nil, manages: false, nil) == nil)
        let all = try #require(shown("gpt-6.1-terra", manages: false, nil))
        #expect(all.entries == [.init(nil, ""), .init("gpt-6.1-terra", "GPT-6.1 Terra")] && all.note == .notYours)
    }
}
