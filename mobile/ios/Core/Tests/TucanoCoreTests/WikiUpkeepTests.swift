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
    private mutating func fails(_ what: UnsavedModel) -> Bool {
        let save = saves.send(what.text)
        return saves.keep(save, what)
    }

    @Test("comes back once, with why it isn’t saved")
    mutating func comesBackOnce() {
        #expect(fails(notSaved))
        #expect(saves.unsaved == notSaved)
        #expect(saves.open("One thing.") == OpenedModel(text: "Two things.", why: "It is too long.", unsure: false, moved: false))
        #expect(saves.open("One thing.") == OpenedModel(text: "One thing.", why: nil, unsure: false, moved: false))
    }

    @Test("with no answer, comes back as a doubt, and doesn’t come when the server had it after all")
    mutating func comesBackInDoubt() {
        #expect(fails(inDoubt))
        #expect(saves.open("One thing.") == OpenedModel(text: "Two things.", why: nil, unsure: true, moved: false))
        #expect(fails(inDoubt))
        #expect(saves.open("Two things.") == OpenedModel(text: "Two things.", why: nil, unsure: false, moved: false))
        #expect(saves.unsaved == nil)
    }

    @Test("changed by somebody since, says so", arguments: [notSaved, inDoubt])
    mutating func saysItMoved(_ mine: UnsavedModel) {
        #expect(fails(mine))
        #expect(saves.open("Somebody’s.") == OpenedModel(text: "Two things.", why: mine.why, unsure: mine.why == nil, moved: true))
    }

    @Test("over another text of this person, which the server had after all, is nobody else’s change")
    mutating func isTheirOwn() {
        let third = UnsavedModel(text: "Three things.", over: "One thing.", why: "It is too long.", told: "Not saved")
        _ = saves.send("Two things.")
        #expect(fails(third))
        #expect(saves.open("Two things.") == OpenedModel(text: "Three things.", why: "It is too long.", unsure: false, moved: false))
        // In the next access, it is somebody's again.
        saves.left()
        #expect(fails(third))
        #expect(saves.open("Two things.").moved)
    }

    @Test("is what the last save says, and not one before it")
    mutating func onlyTheLastCounts() {
        let first = saves.send("Two things.")
        let second = saves.send("Two things.")
        #expect(!saves.keep(first, notSaved))
        #expect(saves.unsaved == nil)
        #expect(saves.keep(second, inDoubt))
        // Another one goes out: what waited is in it, or was given up.
        _ = saves.send("Three things.")
        #expect(saves.unsaved == nil)
    }

    @Test("leaves nothing once the access ends, not even what was still on its way")
    mutating func leavesNothing() {
        #expect(fails(notSaved))
        saves.left()
        #expect(saves.unsaved == nil)
        let late = saves.send("Two things.")
        saves.left()
        #expect(!saves.keep(late, notSaved))
        #expect(saves.unsaved == nil)
    }
}
