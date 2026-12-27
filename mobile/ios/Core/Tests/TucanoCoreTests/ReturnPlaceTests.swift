import Foundation
import Testing
@testable import TucanoCore

/// Where a conversation opens again. Android's core has the same cases (ReturnPlace.test.ts), and the first ones are the
/// page's (test/return-place.test.ts).
@Suite("Where a conversation opens again")
@MainActor
struct ReturnPlaceTests {
    private struct Row: Said {
        let at: Double
        var id: String { "m\(Int(at))" }
    }
    private func rows(_ times: Double...) -> [Row] { times.map(Row.init) }
    private let saved = ReadingPlace(at: 5, id: "m5", next: "m6", offset: -30)

    @Test("at the message itself, as far down the screen as it was")
    func itself() {
        #expect(Returning.goal(rows(4, 5, 6), saved, asks: 2, cut: true) == .row("m5", offset: -30))
    }

    @Test("not known while the message can be further back")
    func notKnown() {
        #expect(Returning.goal(rows(6, 7), saved, asks: 2, cut: true) == nil)
        #expect(Returning.goal(rows(6, 7), saved, asks: 1, cut: true) == .row("m6", offset: 0))
    }

    @Test("at the nearest one said after it when the next is gone too, and the one before when all of those are")
    func nearest() {
        #expect(Returning.goal(rows(3, 8, 9), saved, asks: 0, cut: false) == .row("m8", offset: 0))
        #expect(Returning.goal(rows(3, 4), saved, asks: 0, cut: false) == .row("m4", offset: 0))
        #expect(Returning.goal(rows(8, 9), saved, asks: 0, cut: false) == .row("m8", offset: 0))
    }

    @Test("at the end when what is here does not go back that far, after asking for the message and for the next one")
    func end() {
        #expect(Returning.goal(rows(80, 90), saved, asks: 1, cut: true) == nil)
        #expect(Returning.goal(rows(80, 90), saved, asks: 0, cut: true) == .end)
        #expect(Returning.goal(rows(), saved, asks: 0, cut: false) == .end)
        // It was the last one, and nothing here goes back that far.
        #expect(Returning.goal(rows(80), ReadingPlace(at: 5, id: "m5", offset: 0), asks: 1, cut: true) == .end)
    }

    @Test("asks for the message, then for the one after it, and only then decides")
    func asks() {
        let back = Returning(saved)
        #expect(back.find(rows(80), cut: true, known: true) == nil)
        #expect(back.through == "m5" && !back.there)
        back.answered("m5")
        #expect(back.find(rows(80), cut: true, known: true) == nil)
        #expect(back.through == "m6")
        // The first one, asked for twice, answers again.
        back.answered("m5")
        #expect(back.find(rows(80), cut: true, known: true) == nil)
        #expect(back.through == "m6")
        back.answered("m6")
        #expect(back.find(rows(80), cut: true, known: true) == .end)
        #expect(back.through == nil && !back.looking)
    }

    @Test("decides nothing without an answer, nor by the copy on the phone alone")
    func noAnswer() {
        let back = Returning(saved)
        #expect(back.find(rows(6, 7), cut: false, known: false) == nil)
        #expect(back.find(rows(6, 7), cut: true, known: true) == nil)
        #expect(back.looking && !back.there && back.through == "m5")
    }

    @Test("asks for nothing when the whole conversation is here, or the copy has the message")
    func nothingToAsk() {
        #expect(Returning(saved).find(rows(3, 6), cut: false, known: true) == .row("m6", offset: 0))
        #expect(Returning(saved).find(rows(5), cut: true, known: false) == .row("m5", offset: -30))
    }

    @Test("stays on the one it found, whatever goes after")
    func stays() {
        let back = Returning(saved)
        back.find(rows(5, 6), cut: true, known: true)
        back.arrived(1)
        #expect(back.find(rows(6), cut: true, known: true) == .row("m5", offset: -30))
    }

    @Test("looks again when the one it found goes before the list is on it")
    func looksAgain() {
        let back = Returning(saved)
        back.find(rows(5, 6), cut: true, known: true)
        #expect(back.find(rows(6), cut: false, known: true) == .row("m6", offset: 0))
    }

    @Test("asks for the one after it in a thread too, whose first message is there without the ones that follow")
    func thread() {
        let back = Returning(saved, root: "m1")
        #expect(back.find(rows(1, 80, 90), cut: true, known: true) == nil)
        back.answered("m5")
        #expect(back.find(rows(1, 80, 90), cut: true, known: true) == nil)
        #expect(back.through == "m6")
        back.answered("m6")
        #expect(back.find(rows(1, 80, 90), cut: true, known: true) == .end)
        // With all of it here, the nearest one.
        #expect(Returning(saved, root: "m1").find(rows(1, 80, 90), cut: false, known: true) == .row("m80", offset: 0))
    }

    @Test("leaves who scrolled meanwhile where they are, and that is their place now")
    func scrolled() {
        let back = Returning(saved)
        back.find(rows(80), cut: true, known: true)
        back.stop()
        #expect(back.find(rows(5, 80), cut: true, known: true) == nil)
        #expect(!back.looking && back.through == nil && back.there)
    }

    @Test("holds the message for a second while the rows settle, unless the person moves")
    func holds() {
        let back = Returning(saved)
        back.find(rows(5), cut: true, known: true)
        #expect(!back.there && !back.holds(10))
        back.arrived(10)
        back.arrived(10.8)
        #expect(back.there && back.holds(10.9) && !back.holds(11))
        back.stop()
        #expect(!back.holds(10.1))
    }

    @Test("is nothing for who stopped at the end")
    func nowhere() {
        let back = Returning(nil)
        #expect(back.find(rows(5), cut: true, known: true) == nil)
        #expect(!back.looking && back.there && back.through == nil)
    }

    @Test("the messages drawn go back to the ones the person needs, and are never fewer than asked for")
    func drawn() {
        #expect(Returning.rows(rows(1, 2, 3, 4), asked: 2, backTo: [nil, "gone"]) == 2)
        #expect(Returning.rows(rows(1, 2, 3, 4), asked: 2, backTo: ["m4", "m2"]) == 3)
    }

    @Test("a new message leaves who is reading further up, and takes who wrote it here, not while they were away")
    func newMessage() {
        #expect(!Returning.newTakesToEnd(atEnd: false, live: true, mine: false))
        #expect(Returning.newTakesToEnd(atEnd: true, live: true, mine: false))
        #expect(Returning.newTakesToEnd(atEnd: false, live: true, mine: true))
        #expect(!Returning.newTakesToEnd(atEnd: false, live: false, mine: true))
    }
}
