import Testing
@testable import TucanoCore

/// The name and the topic of a channel, typed while someone else may change them. The same cases as in the Android app's
/// ChannelText.test.ts.
struct ChannelTextTests {
    /// The field of a channel called `team`, with each of these typed in it, one after the other.
    private func over(_ texts: String...) -> TextEdit {
        var edit = TextEdit()
        for text in texts { edit.type(text, now: "team") }
        return edit
    }

    private func typed(_ edit: TextEdit, _ text: String, now: String) -> TextEdit {
        var edit = edit
        edit.type(text, now: now)
        return edit
    }

    private func saved(_ edit: TextEdit, _ sent: String) -> TextEdit {
        var edit = edit
        edit.saved(sent)
        return edit
    }

    @Test func withNothingTypedTheFieldFollowsWhatSomeoneElseWritesAndNothingIsSent() {
        #expect(TextEdit().shown(now: "team") == "team")
        #expect(TextEdit().shown(now: "sales") == "sales")
        #expect(TextEdit().toSave(now: "sales") == nil)
    }

    @Test func whatThePersonTypedStaysWhateverSomeoneElseWritesAndTheLastOneToSaveStands() {
        let mine = over("teams", " deals ")
        #expect(mine.shown(now: "team") == " deals ")
        #expect(mine.shown(now: "sales") == " deals ")
        #expect(mine.toSave(now: "team") == "deals")
        #expect(mine.toSave(now: "sales") == "deals")
        // Someone else wrote the same: it already is as asked.
        #expect(mine.toSave(now: "deals") == nil)
    }

    @Test func aFieldLeftEmptyIsAChangeThatIsHowATopicGoesAway() {
        #expect(over("").shown(now: "team") == "")
        #expect(over("").toSave(now: "team") == "")
        #expect(over("   ").toSave(now: "team") == "")
    }

    @Test func typedBackToWhatItWasThereIsNothingToSaveAndItFollowsAgain() {
        #expect(over("teams", "team") == TextEdit())
        #expect(over(" team ").toSave(now: "team") == nil)
    }

    @Test func typedBackToWhatItWasAfterSomeoneElseChangedItTheirTextStaysAndNothingJumpsAsThePersonTypes() {
        let back = typed(over("teams"), "team", now: "sales")
        #expect(back.shown(now: "sales") == "team")
        #expect(back.toSave(now: "sales") == nil)
        // On the way to something else, it is only another letter gone.
        #expect(typed(back, "tea", now: "sales").toSave(now: "sales") == "tea")
    }

    @Test func typedOverWhatSomeoneElseWroteTheTextFromBeforeIsAChangeLikeAnyOther() {
        #expect(typed(typed(TextEdit(), "sale", now: "sales"), "team", now: "sales").toSave(now: "sales") == "team")
    }

    @Test func beforeTheChannelIsHereTheFieldIsEmptyAndNothingIsSentOfWhatThenComes() {
        #expect(TextEdit().shown(now: "") == "")
        #expect(TextEdit().toSave(now: "team") == nil)
        #expect(typed(typed(TextEdit(), "x", now: ""), "", now: "").toSave(now: "team") == nil)
    }

    @Test func onceTheServerTookItSavingAgainLeavesWhatSomeoneElseWroteSince() {
        let taken = saved(over("Our deals"), "Our deals")
        #expect(taken.shown(now: "our-deals") == "Our deals")
        #expect(taken.toSave(now: "our-deals") == nil)
        #expect(taken.toSave(now: "sales") == nil)
        #expect(typed(taken, "Our deal", now: "sales").toSave(now: "sales") == "Our deal")
        // Typed while the answer was on its way: that wasn't taken yet.
        #expect(saved(over("deals", "deals 2"), "deals").toSave(now: "deals") == "deals 2")
        #expect(saved(TextEdit(), "deals") == TextEdit())
    }
}
