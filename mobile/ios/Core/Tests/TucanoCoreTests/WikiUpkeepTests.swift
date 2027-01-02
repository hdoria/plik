import Foundation
import Testing
@testable import TucanoCore

@Suite("The upkeep of the wiki")
struct WikiUpkeepTests {
    @Test("is of who administers, and of nobody else")
    func administers() {
        #expect(NoWikiUpkeep.of(signedOut: false, admin: true) == nil)
        #expect(NoWikiUpkeep.of(signedOut: false, admin: false) == .member)
    }

    // The app forgets the people then: whoever administered no longer seems to, and would be told the wrong reason.
    @Test("is of nobody whose access ended, and that is why", arguments: [true, false])
    func signedOut(_ admin: Bool) {
        #expect(NoWikiUpkeep.of(signedOut: true, admin: admin) == .signedOut)
    }

    @Test("the model is a field to who writes it, and text to read to the others, who are told when some of it is only theirs")
    func model() {
        for changed in [true, false] { #expect(WikiModelShown(nil, changed: changed) == .write) }
        #expect(WikiModelShown(.member, changed: false) == .read)
        #expect(WikiModelShown(.member, changed: true) == .unsaved)
    }

    @Test("the model has no content once server access ends", arguments: [true, false])
    func unavailable(_ changed: Bool) {
        #expect(WikiModelShown(.signedOut, changed: changed) == .unavailable)
        #expect(WikiModelShown(.signedOut, changed: changed, moved: true) == .unavailable)
    }

    @Test("what was written over a model that somebody changed since is to copy, and not to save over theirs", arguments: [NoWikiUpkeep?.none, .member])
    func moved(_ no: NoWikiUpkeep?) {
        #expect(WikiModelShown(no, changed: true, moved: true) == .unsaved)
    }

    @Test("the model editor holds its text at the tap and checks access again when the save begins")
    func holdsAtTap() throws {
        let app = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../Tucano")
        let source = try String(contentsOf: app.appending(path: "WikiMore.swift").standardizedFileURL, encoding: .utf8)
        let screen = try #require(source.range(of: "struct WikiSchemaScreen: View {"))
        let next = try #require(source.range(of: "struct WikiHistoryScreen: View {"))
        let editor = source[screen.lowerBound..<next.lowerBound]

        #expect(editor.contains(#"SavingButton("Salvar", busy: busy, disabled: !changed, action: save)"#))
        let save = try #require(editor.range(of: "private func save() {"))
        let task = try #require(editor[save.upperBound...].range(of: "Task {"))
        let atTap = editor[save.upperBound..<task.lowerBound]
        #expect(atTap.contains("guard store.keepsWikiVisit(visit), store.noWikiUpkeep == nil, !busy"))
        #expect(atTap.contains("busy = true"))
        #expect(atTap.contains("let sent = text"))
        #expect(atTap.contains("let over = original ?? \"\""))

        let request = try #require(editor[task.upperBound...].range(of: "await store.wikiDesk.saveModel(sent)"))
        #expect(editor[task.upperBound..<request.lowerBound].contains("guard store.keepsWikiVisit(visit), store.noWikiUpkeep == nil"))
    }
}

private let notSaved = UnsavedModel(text: "Two things.", over: "One thing.", why: "It is too long.", told: "Not saved")
private let inDoubt = UnsavedModel(text: "Two things.", over: "One thing.", why: nil, told: "Who knows")

@Suite("The model whose screen was left while it was saved")
struct ModelSavesTests {
    private var saves = ModelSaves()

    /// It goes out, and isn't saved with the person gone.
    private mutating func fails(_ what: UnsavedModel) {
        let save = saves.send(what.text)
        let kept = saves.keep(save, what)
        #expect(kept)
    }

    /// The screen opens over `there`, with this.
    private mutating func opens(_ there: String, _ with: OpenedModel) {
        let opened = saves.open(there)
        #expect(opened == with)
    }

    @Test("comes back once, with why it isn’t saved")
    mutating func comesBackOnce() {
        fails(notSaved)
        #expect(saves.unsaved == notSaved)
        opens("One thing.", OpenedModel(text: "Two things.", why: "It is too long.", unsure: false, moved: false))
        opens("One thing.", OpenedModel(text: "One thing.", why: nil, unsure: false, moved: false))
    }

    @Test("with no answer, comes back as a doubt, and doesn’t come when the server had it after all")
    mutating func comesBackInDoubt() {
        fails(inDoubt)
        opens("One thing.", OpenedModel(text: "Two things.", why: nil, unsure: true, moved: false))
        fails(inDoubt)
        opens("Two things.", OpenedModel(text: "Two things.", why: nil, unsure: false, moved: false))
        #expect(saves.unsaved == nil)
    }

    @Test("changed by somebody since, says so", arguments: [notSaved, inDoubt])
    mutating func saysItMoved(_ mine: UnsavedModel) {
        fails(mine)
        opens("Somebody’s.", OpenedModel(text: "Two things.", why: mine.why, unsure: mine.why == nil, moved: true))
    }

    @Test("over another text of this person, which the server had after all, is nobody else’s change")
    mutating func isTheirOwn() {
        let third = UnsavedModel(text: "Three things.", over: "One thing.", why: "It is too long.", told: "Not saved")
        _ = saves.send("Two things.")
        fails(third)
        opens("Two things.", OpenedModel(text: "Three things.", why: "It is too long.", unsure: false, moved: false))
        // In the next access, it is somebody's again.
        saves.left()
        fails(third)
        let later = saves.open("Two things.")
        #expect(later.moved)
    }

    @Test("is what the last save says, and not one before it")
    mutating func onlyTheLastCounts() {
        let first = saves.send("Two things.")
        let second = saves.send("Two things.")
        let before = saves.keep(first, notSaved)
        #expect(!before)
        #expect(saves.unsaved == nil)
        let last = saves.keep(second, inDoubt)
        #expect(last)
        // Another one goes out: what waited stays, as the person was told, until that one isn't saved either.
        let third = saves.send("Three things.")
        #expect(saves.unsaved == inDoubt)
        let other = UnsavedModel(text: "Three things.", over: "One thing.", why: nil, told: "Who knows")
        _ = saves.keep(third, other)
        #expect(saves.unsaved == other)
    }

    @Test("leaves nothing once the access ends, not even what was still on its way")
    mutating func leavesNothing() {
        fails(notSaved)
        saves.left()
        #expect(saves.unsaved == nil)
        let late = saves.send("Two things.")
        saves.left()
        let kept = saves.keep(late, notSaved)
        #expect(!kept)
        #expect(saves.unsaved == nil)
    }
}
