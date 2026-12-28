import Foundation
import Testing
@testable import TucanoCore

@Suite("The server's page, when the system ends it")
struct ReturningPageTests {
    private static let doc = URL(string: "https://ana.example.com/doc/d1")!

    /// The page as the screen holds it.
    private final class Screen {
        var page: ReturningPage
        let start = ContinuousClock.now
        init(away: Bool = false) { page = ReturningPage(address: doc, server: URL(string: "https://ana.example.com")!, away: away) }

        func shows(at seconds: Int) { page.shows(at: start + .seconds(seconds)) }
        func ended(on url: URL? = nil, at seconds: Int = 0) -> Bool { page.ended(on: url, at: start + .seconds(seconds)) }
        /// It shows, and ends so many seconds later.
        func ends(after seconds: Int = 5) -> Bool {
            shows(at: 0)
            return ended(on: doc, at: seconds)
        }
        func returns() -> Bool { page.returns() }
    }

    @Test("it comes back, once for each that ended")
    func comesBack() {
        let screen = Screen()
        #expect(!screen.returns())
        #expect(screen.ends())
        #expect(screen.returns())
        #expect(!screen.returns())
    }

    @Test("it is where it was, also when the page moved on without loading another")
    func whereItWas() {
        let screen = Screen()
        #expect(screen.ended()) // before it showed anything
        #expect(screen.page.address == Self.doc)
        _ = screen.returns()
        let deep = URL(string: "https://ana.example.com/#/channel/c1")!
        #expect(screen.ended(on: deep))
        #expect(screen.page.address == deep)
    }

    @Test("it goes back to no address that has no place in the app", arguments: ["about:blank", "https://elsewhere.example.com/", "data:text/html,x"])
    func noOther(_ other: String) {
        let screen = Screen()
        #expect(screen.ended(on: URL(string: other)))
        #expect(screen.page.address == Self.doc)
    }

    @Test("one that ends each time stops at the third")
    func stops() {
        let screen = Screen()
        for _ in 1...2 {
            #expect(screen.ends(after: 29))
            #expect(!screen.page.stopped)
            #expect(screen.returns())
        }
        #expect(screen.ends(after: 29))
        #expect(screen.page.stopped)
        #expect(!screen.returns())
        #expect(screen.page.address == Self.doc)
    }

    @Test("one that ends before it shows anything stops too, however long it takes")
    func neverShows() {
        let screen = Screen()
        for n in 1...3 {
            #expect(screen.ended(at: 120 * n))
            #expect(screen.returns() == (n < 3))
        }
        #expect(screen.page.stopped)
    }

    @Test("a slow page counts from when it first shows")
    func slow() {
        let screen = Screen()
        for n in 1...3 {
            screen.shows(at: 120 * n)
            #expect(screen.ended(on: Self.doc, at: 120 * n + 5))
            _ = screen.returns()
        }
        #expect(screen.page.stopped)
        // One that goes to other pages all the time has still been there for long.
        let busy = Screen()
        for n in 1...5 {
            for s in 0...30 { busy.shows(at: 100 * n + s) }
            #expect(busy.ended(on: Self.doc, at: 100 * n + 30))
            #expect(busy.returns())
        }
    }

    @Test("a screen open for days can lose its page many times")
    func days() {
        let screen = Screen()
        for n in 1...8 {
            #expect(screen.ends(after: n % 3 == 0 ? 30 : 5)) // two that ended soon, and one that didn't
            #expect(screen.returns())
        }
    }

    @Test("in the background it waits for the person to come back, and none of those counts")
    func background() {
        let screen = Screen(away: true)
        for _ in 1...5 {
            screen.page.away = true
            #expect(screen.ends())
            #expect(!screen.returns())
            #expect(!screen.page.stopped)
            screen.page.away = false
            #expect(screen.returns())
        }
        // Nor does it start the count over.
        for away in [false, false, true] {
            screen.page.away = away
            #expect(screen.ends())
            screen.page.away = false
            #expect(screen.returns())
        }
        #expect(screen.ends())
        #expect(screen.page.stopped)
    }

    @Test("a file that came in place of the page is not asked for again by itself")
    func download() {
        let screen = Screen()
        screen.page.downloads()
        #expect(!screen.ended())
        #expect(!screen.returns())
        #expect(!screen.page.stopped)
    }

    @Test("ended twice, it counts once")
    func twice() {
        let screen = Screen()
        #expect(screen.ends())
        for _ in 1...3 { #expect(!screen.ends()) }
        #expect(!screen.page.stopped)
        #expect(screen.returns())
    }
}
