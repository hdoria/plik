import Foundation
import Testing
@testable import TucanoCore

@MainActor struct OfflineVisitTests {
    @Test(arguments: [false, true], [false, true])
    func pickerOrSwitchProtectsOnlyAConfirmedReturn(_ switched: Bool, _ confirmed: Bool) {
        let server = UUID()
        let first = OfflineVisit(server: server)
        #expect(first.confirm())
        if switched { OfflineVisit.leave(server) }
        let elsewhere = OfflineVisit(server: UUID())
        let next = OfflineVisit(server: server)
        var queued = ["unsent"]
        var otherDiscarded = false
        elsewhere.discardCopy = { otherDiscarded = true }
        next.discardCopy = { queued.removeAll() }
        if confirmed { #expect(next.confirm()) }

        var erased: [OfflineVisit.Erasure] = []
        first.signOut(stopped: true) { erased.append($0) }
        first.signOut(stopped: true) { erased.append($0) }
        #expect(erased == (confirmed ? [] : [.previous]))
        #expect(queued == (confirmed ? ["unsent"] : []))
        #expect(!otherDiscarded)
        #expect(next.confirm())
        first.signOut(stopped: true) { _ in Issue.record("The previous visit erased a new session") }
        next.signOut(stopped: false) { erased.append($0) }
        #expect(erased.last == .current)
    }

    @Test func onlyTheNewerSnapshotCanReplaceTheEarlierVisit() {
        let server = UUID()
        let old = OfflineVisit(server: server)
        let next = OfflineVisit(server: server)
        #expect(old.confirm())
        #expect(next.confirm())
        #expect(!old.confirm())
        OfflineVisit.leave(server)
        #expect(!next.confirm())
        OfflineVisit.forget(server)
        next.signOut(stopped: true) { _ in Issue.record("The old key erased its replacement") }
        #expect(OfflineVisit(server: server).confirm())
    }
}
