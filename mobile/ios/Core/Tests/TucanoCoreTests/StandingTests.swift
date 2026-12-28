import Testing
@testable import TucanoCore

@Test("a card takes no decision when it has just come up, nor when what is around it has just changed")
func standing() {
    var card = Standing()
    #expect(!card.takes(at: 10))
    card.seen("p1,p2", at: 1)
    #expect([1, 1.59, 1.6].map(card.takes(at:)) == [false, false, true])
    // Drawn again with the same around it, it goes on as it was.
    card.seen("p1,p2", at: 1.7)
    #expect(card.takes(at: 1.7))
    card.seen("p2", at: 2)
    #expect([2.024, 2.59, 2.6].map(card.takes(at:)) == [false, false, true])
}

@Test("nor when it has just been moved with the same ones around it")
func moved() {
    var card = Standing(), place = Standing()
    card.seen("", at: 1)
    #expect(!card.takes(at: 9, place: place))
    place.seen("636.0", at: 1.1)
    #expect([1.6, 1.71].map { card.takes(at: $0, place: place) } == [false, true])
    place.seen("700.0", at: 2)
    #expect([2.1, 2.59, 2.6].map { card.takes(at: $0, place: place) } == [false, false, true])
    // Nor is it enough that it stands where the other was.
    card.seen("p2", at: 3)
    #expect([3.1, 3.6].map { card.takes(at: $0, place: place) } == [false, true])
}
