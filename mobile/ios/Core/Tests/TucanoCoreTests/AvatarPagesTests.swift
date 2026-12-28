import Testing
@testable import TucanoCore

/// A screen has no picture of these, and the phone doesn't keep them. The ones it was to ask for.
private func want(_ desk: inout DrawingDesk<String>, _ drawings: [String]) -> [String] {
    let new = drawings.filter { desk.wants($0) }
    new.forEach { desk.make($0) }
    return new
}

/// A desk whose page is there and was asked for these.
private func asked(_ drawings: String...) -> DrawingDesk<String> {
    var desk = DrawingDesk<String>()
    #expect(want(&desk, drawings) == drawings)
    #expect(desk.opens() == 1)
    desk.loaded(1)
    #expect(desk.asks() == drawings)
    return desk
}

/// Another page comes, loads, and is asked for what it says.
private func another(_ desk: inout DrawingDesk<String>, _ number: Int) -> [String] {
    #expect(desk.opens() == number)
    desk.loaded(number)
    return desk.asks()
}

@Test("one page makes all the drawings, each asked for once, and only when it's loaded")
func onePage() {
    var desk = DrawingDesk<String>()
    #expect(desk.opens() == nil) // nothing to draw
    let first = desk.wants("vera")
    #expect(first)
    #expect(desk.opens() == nil) // it may be kept on the phone
    desk.make("vera")
    #expect(want(&desk, ["vera"]) == []) // on its way: the screen draws again many times before it comes
    #expect(desk.opens() == 1)
    #expect(desk.opens() == nil)
    #expect(desk.asks().isEmpty)
    desk.loaded(1)
    #expect(desk.asks() == ["vera"])
    #expect(desk.asks().isEmpty)
    desk.answered("vera", made: true)
    #expect(want(&desk, ["vera", "lia"]) == ["lia"])
    #expect(desk.opens() == nil)
    #expect(desk.asks() == ["lia"])
}

@Test("a drawing the page can't make is asked for again only when a screen wants it again")
func cannot() {
    var desk = asked("vera")
    desk.answered("vera", made: false)
    #expect(desk.asks().isEmpty)
    #expect(want(&desk, ["vera"]) == ["vera"])
    #expect(desk.asks() == ["vera"])
}

@Test("what was being drawn when the page ended is asked of another, and so is what comes later")
func drawnByAnother() {
    var desk = asked("vera")
    desk.ended(1)
    #expect(another(&desk, 2) == ["vera"])
    desk.answered("vera", made: true)
    // With nothing to draw, a page that ends isn't replaced until there is.
    desk.ended(2)
    #expect(desk.opens() == nil)
    #expect(want(&desk, ["lia"]) == ["lia"])
    #expect(another(&desk, 3) == ["lia"])
}

@Test("whichever comes first, that the page ended or that its drawings failed, it counts once and leaves the next page alone")
func eitherOrder() {
    var desk = asked("vera", "lia")
    // Told of the end, then of each drawing it left; or the other way around. The desk hears the same number each time.
    desk.ended(1)
    #expect(desk.opens() == 2)
    desk.ended(1)
    desk.ended(1)
    desk.loaded(1)
    #expect(desk.asks().isEmpty) // the one that loaded is the old one
    #expect(desk.opens() == nil)
    desk.loaded(2)
    #expect(desk.asks() == ["vera"])
    desk.ended(1)
    #expect(desk.opens() == nil)
    desk.ended(2)
    #expect(another(&desk, 3) == ["vera"]) // only two ended on it
}

@Test("a drawing that ends every page is asked for three times, and takes no other with it")
func threeTimes() {
    var desk = asked("bad", "vera", "lia")
    desk.ended(1)
    #expect(another(&desk, 2) == ["bad"])
    desk.ended(2)
    #expect(another(&desk, 3) == ["bad"])
    desk.ended(3)
    #expect(another(&desk, 4) == ["vera"])
    desk.answered("vera", made: true)
    #expect(desk.asks() == ["lia"])
    desk.answered("lia", made: true)
    #expect(desk.asks().isEmpty)
    // Not until the app opens again.
    #expect(want(&desk, ["bad", "nina"]) == ["nina"])
    #expect(desk.asks() == ["nina"])
}

@Test("a new drawing goes at once, also while one that a page ended on is being tried")
func newOnes() {
    var desk = asked("bad", "vera")
    desk.ended(1)
    #expect(another(&desk, 2) == ["bad"])
    #expect(want(&desk, ["nina"]) == ["nina"])
    #expect(desk.asks() == ["nina"])
    desk.answered("nina", made: true)
    #expect(desk.asks().isEmpty) // "vera" waits for "bad"
}

@Test("pages that end before they load stop at the third, and the next drawing gets another")
func neverLoads() {
    var desk = DrawingDesk<String>()
    #expect(want(&desk, ["vera", "lia"]) == ["vera", "lia"])
    for number in 1...3 {
        #expect(desk.opens() == number)
        desk.ended(number)
    }
    #expect(desk.opens() == nil)
    #expect(want(&desk, ["vera", "nina"]) == ["nina"])
    #expect(another(&desk, 4) == ["nina"])
}

@Test("a drawing that only waited its turn when a page ended keeps its three")
func waitedItsTurn() {
    var desk = asked("bad", "vera")
    desk.ended(1) // both were on it
    #expect(another(&desk, 2) == ["bad"])
    desk.ended(2)
    #expect(another(&desk, 3) == ["bad"])
    desk.ended(3)
    #expect(another(&desk, 4) == ["vera"])
    desk.ended(4)
    #expect(another(&desk, 5) == ["vera"])
}

@Test("with the app in the background no page is opened: what waits is drawn when the person comes back")
func inTheBackground() {
    var desk = asked("vera")
    desk.away = true
    desk.ended(1)
    #expect(desk.opens() == nil)
    desk.away = false
    #expect(another(&desk, 2) == ["vera"])
}

private let start = ContinuousClock.now

@Test("a character that moves comes back in the mood it's in now")
func comesBackInItsMood() {
    var page = LivePage(mood: "idle", away: false)
    #expect(page.opens(at: start) == "idle")
    #expect(page.opens(at: start) == nil)
    page.ready()
    #expect(page.tells() == nil)
    page.mood = "thinking"
    #expect(page.tells() == "thinking")
    #expect(page.tells() == nil)
    page.ended(at: start + .seconds(60))
    #expect(page.tells() == nil) // no page to tell
    #expect(page.opens(at: start + .seconds(60)) == "thinking")
    page.ready()
    #expect(page.tells() == nil)
}

@Test("a mood that changes while the page loads is told once it has")
func moodWhileLoading() {
    var page = LivePage(mood: "idle", away: false)
    #expect(page.opens(at: start) == "idle")
    page.mood = "thinking"
    #expect(page.tells() == nil)
    page.ready()
    #expect(page.tells() == "thinking")
    // The same for the page that takes its place.
    page.ended(at: start + .seconds(60))
    #expect(page.opens(at: start + .seconds(60)) == "thinking")
    page.mood = "idle"
    #expect(page.tells() == nil)
    page.ready()
    #expect(page.tells() == "idle")
}

@Test("a character whose pages end one right after the other shows its still drawing after the third")
func stillAfterThree() {
    var page = LivePage(mood: "idle", away: false)
    for second in [0, 29, 58] {
        #expect(!page.still)
        #expect(page.opens(at: start + .seconds(second)) == "idle")
        page.ended(at: start + .seconds(second + 29))
    }
    #expect(page.still)
    #expect(page.opens(at: start + .seconds(90)) == nil)
}

@Test("a screen open for days loses its page many times and still moves")
func openForDays() {
    var page = LivePage(mood: "idle", away: false)
    var now = start
    for lasts in [1, 1, 30, 1, 1, 3600, 1, 1] {
        #expect(page.opens(at: now) == "idle")
        now += .seconds(lasts)
        page.ended(at: now)
        page.ended(at: now) // said twice, it ended once
        #expect(!page.still)
    }
    #expect(page.opens(at: now) == "idle")
}

@Test("with the app in the background a character that moves waits for the person to come back")
func movesInTheBackground() {
    var page = LivePage(mood: "idle", away: false)
    #expect(page.opens(at: start) == "idle")
    page.away = true
    page.ended(at: start + .seconds(60))
    #expect(page.opens(at: start + .seconds(60)) == nil)
    page.mood = "thinking"
    page.away = false
    #expect(page.opens(at: start + .seconds(90)) == "thinking")
    // One that comes to the screen in the background waits too.
    var later = LivePage(mood: "idle", away: true)
    #expect(later.opens(at: start) == nil)
    later.away = false
    #expect(later.opens(at: start) == "idle")
}
