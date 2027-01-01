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

        let request = try #require(editor[task.upperBound...].range(of: "await store.wikiDesk.saveModel(sent)"))
        #expect(editor[task.upperBound..<request.lowerBound].contains("guard store.keepsWikiVisit(visit), store.noWikiUpkeep == nil"))
    }
}
