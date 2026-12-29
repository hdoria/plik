import Foundation
import Testing
@testable import TucanoCore

/// The same as in Android's LinkDesk.test.ts.
@MainActor @Suite("A link from outside, once the person agreed to its address") struct LinkDeskTests {
    /// The servers there are, by what each one calls itself.
    private actor Servers {
        private(set) var asked: [String] = []
        private let name: String?
        init(_ name: String?) { self.name = name }
        func says(_ origin: URL) -> String? {
            asked.append(origin.absoluteString)
            return name
        }
    }
    private final class Used { var links: [Pairing] = [] }

    private let acme = Pairing(origin: URL(string: "https://acme.example")!, code: String(repeating: "c", count: 32))
    private let other = Pairing(origin: URL(string: "https://other.example")!, code: String(repeating: "c", count: 32))
    private let used = Used()

    private func desk(_ servers: Servers) -> LinkDesk { LinkDesk { await servers.says($0) } }
    private func use(_ link: Pairing) { used.links.append(link) }

    @Test("it is used at once when its server has no name") func plain() async {
        let servers = Servers(nil), desk = desk(servers)
        #expect(!desk.busy)
        let reads = desk.agreed(to: acme, use: use)
        #expect(desk.reading && desk.busy && used.links.isEmpty)
        await reads?.value
        #expect(await servers.asked == ["https://acme.example"])
        #expect(used.links == [acme] && !desk.busy && desk.asking == nil)
    }

    @Test("it is asked about again, with the name, no sooner than a second tap is over, and nothing of it is used") func named() async {
        let desk = desk(Servers("Acme Works"))
        let start = ContinuousClock.now
        await desk.agreed(to: acme, use: use)?.value
        #expect(ContinuousClock.now - start >= .seconds(0.6))
        #expect(desk.asking?.link == acme && desk.asking?.name == "Acme Works")
        #expect(!desk.reading && desk.busy && used.links.isEmpty)
        desk.asking = nil
        #expect(!desk.busy && used.links.isEmpty)
    }

    @Test("one at a time: no other yes counts until it is used or let go") func alone() async {
        let servers = Servers("Acme Works"), desk = desk(servers)
        let reads = desk.agreed(to: acme, use: use)
        #expect(desk.agreed(to: acme, use: use) == nil && desk.agreed(to: other, use: use) == nil)
        await reads?.value
        #expect(desk.agreed(to: other, use: use) == nil)
        #expect(await servers.asked == ["https://acme.example"])
        #expect(desk.asking?.link == acme && used.links.isEmpty)
    }

    @Test("it can be opened again after a no") func again() async {
        let servers = Servers("Acme Works"), desk = desk(servers)
        for times in 1...2 {
            await desk.agreed(to: acme, use: use)?.value
            #expect(await servers.asked.count == times)
            #expect(desk.asking?.name == "Acme Works")
            desk.asking = nil
        }
        #expect(used.links.isEmpty)
    }

    @Test("no name is asked of a computer at home") func home() async {
        let servers = Servers("Acme Works"), desk = desk(servers)
        let home = Pairing(origin: acme.origin, code: String(repeating: "c", count: 32), pin: String(repeating: "f", count: 43))
        await desk.agreed(to: home, use: use)?.value
        #expect(await servers.asked == [])
        #expect(used.links == [home])
    }
}

/// What is asked is the same as in Android's LinkDesk.test.ts and Home.test.ts. When is the iPhone's alone.
@MainActor @Suite("The question about a link from outside") struct LinkQuestionTests {
    /// A clock that only the test moves. Who waits by it has waited at once.
    private final class Clock {
        var now: TimeInterval = 100
        var waited: [Double] = []
        var meanwhile: () -> Void = {}
        func wait(_ seconds: TimeInterval) {
            waited.append((seconds * 1000).rounded() / 1000)
            meanwhile()
            now += seconds
        }
    }
    private final class Links { var used: [Pairing] = [], read: [String] = [] }

    private let clock = Clock()
    private let links = Links()
    private let desk: LinkDesk
    private let acme = Pairing(origin: URL(string: "https://acme.example")!, code: String(repeating: "c", count: 32))

    init() {
        let clock = clock
        desk = LinkDesk(time: LinkDesk.Time(now: { clock.now }, sleep: { clock.wait($0) })) { _ in nil }
    }

    private func link(_ host: String, code: Character = "c") -> URL {
        URL(string: "tucano://connect?url=https%3A%2F%2F\(host)&code=\(String(repeating: code, count: 32))")!
    }
    /// As Home tells it, after each change of what is over the screen.
    @discardableResult private func drawn(notice: Bool = false) -> Task<Void, Never>? {
        desk.screen(clear: desk.question == nil && !desk.busy && !notice) { links.read.append($0.absoluteString) }
    }
    private func yes(to it: LinkDesk.Asked) -> Task<Void, Never>? { desk.yes(to: it) { links.used.append($0) } }
    private func ask() throws -> LinkDesk.Asked {
        desk.asks(about: acme)
        drawn()
        return try #require(desk.question)
    }

    @Test("stays about the same link, a yes is to that one, and the last that came is read after") func still() async throws {
        let asked = try ask()
        clock.now += 1
        #expect(desk.holds(shown: true))
        desk.waits(link("one.example"))
        desk.waits(link("other.example"))
        #expect(desk.question?.id == asked.id && desk.question?.link == acme)
        await yes(to: asked)?.value
        #expect(links.used == [acme] && desk.question == nil && links.read == [])
        // How that one ended is read first.
        #expect(drawn(notice: true) == nil)
        await drawn()?.value
        #expect(links.read == [link("other.example").absoluteString] && clock.waited == [0.6])
        #expect(drawn() == nil)
    }

    /// The system may take the question away before it says what was tapped, or after.
    @Test("comes back after a yes too soon, with nothing used", arguments: [0, 0.6, 0.99], [true, false])
    func tooSoon(after: TimeInterval, closesFirst: Bool) async throws {
        let asked = try ask()
        clock.now += after
        let back: Task<Void, Never>?
        if closesFirst {
            desk.closed()
            #expect(drawn() == nil)
            back = yes(to: asked)
        } else {
            #expect(yes(to: asked) == nil)
            desk.closed()
            back = drawn()
        }
        #expect(desk.question == nil && !desk.busy)
        await back?.value
        #expect(clock.waited == [0.6] && links.used == [])
        let again = try #require(desk.question)
        #expect(again.link == acme && again.id != asked.id)
        // It has its own time.
        drawn()
        clock.now += 0.99
        #expect(yes(to: again) == nil && desk.question == nil && links.used == [])
        // Whoever is always that quick isn't kept from it: the third time any yes counts.
        await drawn()?.value
        let last = try #require(desk.question)
        drawn()
        await yes(to: last)?.value
        #expect(links.used == [acme] && desk.question == nil)
        #expect(drawn() == nil)
    }

    @Test("takes a yes that comes later, and a no at once") func answered() async throws {
        let asked = try ask()
        clock.now += 1
        await yes(to: asked)?.value
        #expect(links.used == [acme] && clock.waited == [])
        _ = try ask()
        desk.closed()
        #expect(drawn() == nil && desk.question == nil && links.used == [acme])
    }

    @Test("counts from when the app is at the front") func front() async throws {
        let asked = try ask()
        clock.now += 5
        desk.seen()
        clock.now += 0.9
        #expect(yes(to: asked) == nil && links.used == [])
        await drawn()?.value
        #expect(desk.question?.link == acme)
    }

    @Test("isn't answered by a yes to another one") func another() async throws {
        let asked = try ask()
        clock.now += 5
        desk.closed()
        desk.asks(about: Pairing(origin: URL(string: "https://other.example")!, code: String(repeating: "c", count: 32)))
        let other = desk.question?.id
        #expect(yes(to: asked) == nil && links.used == [] && desk.question?.id == other)
    }

    @Test("the link that waits is read only once nothing is over the screen for a while") func turn() async throws {
        _ = try ask()
        desk.waits(link("other.example"))
        desk.closed()
        clock.meanwhile = { drawn(notice: true) }
        await drawn()?.value
        #expect(links.read == [])
        clock.meanwhile = {}
        clock.now += 60
        await drawn()?.value
        #expect(links.read == [link("other.example").absoluteString])
    }

    @Test("a link that closes a notice is read once that one is away") func overNotice() async throws {
        drawn(notice: true)
        desk.waits(link("acme.example"))
        #expect(links.read == [] && clock.waited == [])
        await drawn()?.value
        #expect(links.read == [link("acme.example").absoluteString] && clock.waited == [0.6])
    }

    @Test("the same link once more is no news, also while the question comes back, and a newer one of that server is") func news() async throws {
        let asked = try ask()
        desk.waits(link("ACME.example"))
        #expect(yes(to: asked) == nil)
        desk.waits(link("acme.example"))
        await drawn()?.value
        #expect(desk.question?.link == acme)
        desk.closed()
        #expect(drawn() == nil)
        _ = try ask()
        desk.waits(link("acme.example", code: "d"))
        desk.closed()
        await drawn()?.value
        #expect(links.read == [link("acme.example", code: "d").absoluteString])
    }

    @Test("after the phone connects, no other comes to that server") func connected() async throws {
        _ = try ask()
        desk.waits(link("acme.example", code: "d"))
        desk.connected(to: acme.origin)
        desk.closed()
        #expect(drawn() == nil)
        _ = try ask()
        desk.waits(link("other.example"))
        desk.connected(to: acme.origin)
        desk.closed()
        await drawn()?.value
        #expect(links.read == [link("other.example").absoluteString])
    }

    @Test("one more link waits while the question is up or going, and not for one that never came up") func holds() async throws {
        #expect(!desk.holds(shown: false))
        _ = try ask()
        clock.now += 0.9
        #expect(desk.holds(shown: false))
        clock.now += 60
        #expect(desk.holds(shown: true) && !desk.holds(shown: false))
        // The person went to the other app for the link again, and is back.
        desk.seen()
        #expect(desk.holds(shown: true) && !desk.holds(shown: false))
        desk.closed()
        drawn()
        clock.now += 0.5
        #expect(desk.holds(shown: false))
        desk.waits(link("other.example"))
        #expect(clock.waited == [])
        await drawn()?.value
        #expect(links.read == [link("other.example").absoluteString])
        clock.now += 1
        #expect(!desk.holds(shown: true))
    }
}
