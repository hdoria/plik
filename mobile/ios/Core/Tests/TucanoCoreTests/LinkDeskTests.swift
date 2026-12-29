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
