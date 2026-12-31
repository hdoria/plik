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

@Test("nor when what was over it has just gone, with the same ones around it")
func uncovered() {
    var card = Standing()
    card.seen("p1,p2", at: 1)
    card.uncovered(at: 5)
    #expect([5.1, 5.59, 5.61].map(card.takes(at:)) == [false, false, true])
    // One that never was on screen takes none, whatever goes from over it.
    var unseen = Standing()
    unseen.uncovered(at: 1)
    #expect(!unseen.takes(at: 9))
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

@Test("a tap is not for what is on screen as a window over it goes, nor just after it is gone, whatever the window")
func windowGoes() {
    let photos = Up(), page = Up()
    var sight = Sight()
    #expect(!sight.takes(at: 9))
    sight.seen(Over(app: 0, windows: []), at: 1)
    #expect([1, 1.59, 1.61].map(sight.takes(at:)) == [false, false, true])
    // Its buttons are in it: they take a tap while it is up, once it has been there long enough.
    sight.seen(Over(app: 0, windows: [.init(photos, leaving: false)]), at: 2)
    #expect([2.1, 2.61].map(sight.takes(at:)) == [false, true])
    sight.seen(Over(app: 0, windows: [.init(photos, leaving: true)]), at: 3)
    #expect(!sight.takes(at: 3.1))
    // Its animation may take longer than the wait.
    sight.seen(Over(app: 0, windows: []), at: 4)
    #expect([4.1, 4.59, 4.61].map(sight.takes(at:)) == [false, false, true])
    // One that takes the place of another, and one over another.
    sight.seen(Over(app: 0, windows: [.init(photos, leaving: false)]), at: 5)
    sight.seen(Over(app: 0, windows: [.init(page, leaving: false)]), at: 6)
    #expect([6.1, 6.61].map(sight.takes(at:)) == [false, true])
    sight.seen(Over(app: 0, windows: [.init(page, leaving: false), .init(photos, leaving: false)]), at: 7)
    #expect([7.1, 7.61].map(sight.takes(at:)) == [false, true])
}

@Test("nor as the app comes back from another one")
func appBack() {
    var sight = Sight()
    sight.seen(Over(app: 0, windows: []), at: 1)
    sight.seen(Over(app: 2, windows: []), at: 5)
    // On its way in, which may be long after it went.
    sight.seen(Over(app: 1, windows: []), at: 60)
    #expect(!sight.takes(at: 60.1))
    sight.seen(Over(app: 0, windows: []), at: 60.5)
    #expect([60.6, 61.09, 61.11].map(sight.takes(at:)) == [false, false, true])
}

@Test("looked at again with the same over it, a tap of its own is taken")
func looked() {
    let photos = Up()
    var sight = Sight()
    for at in stride(from: 1, through: 3, by: 0.1) { sight.seen(Over(app: 0, windows: [.init(photos, leaving: false)]), at: at) }
    #expect(sight.takes(at: 3))
}

/// A window, for what tells one from another.
private final class Up {}

@Test("the second tap of a double one does not stop the reply that came to the place of the first, gone or moved by one that has just begun",
      arguments: [(["r1", "r2"], ["r2"]), (["r1"], ["r1", "r2"])])
func stopsOne(before: [String], after: [String]) {
    var stops = Stops()
    let first = stops.takes("r1", among: before, at: 1)
    let next = [1.2, 1.59, 1.6].map { stops.takes("r2", among: after, at: $0) }
    #expect(first)
    #expect(next == [false, false, true])
}

@Test("a quick tap on each stops both while both are where they were, and one that did not stop is asked again")
func stopsEach() {
    var stops = Stops()
    let first = stops.takes("r1", among: ["r1", "r2"], at: 1)
    let next = stops.takes("r2", among: ["r1", "r2"], at: 1.2)
    let again = stops.takes("r2", among: ["r1", "r2", "r3"], at: 1.3)
    #expect([first, next, again] == [true, true, true])
}

@Test("the list changes by itself, and a tap right after that still stops")
func stopsAtOnce() {
    var stops = Stops()
    let first = stops.takes("r1", among: ["r1"], at: 0.1)
    // The one stopped long ago is gone, and another has just begun.
    let next = stops.takes("r2", among: ["r2"], at: 5)
    #expect(first && next)
}
