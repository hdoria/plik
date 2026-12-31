import Foundation
import Testing
@testable import TucanoCore

@MainActor @Suite("Saved spaces")
struct ServerIndexTests {
    private struct Space: Codable, Identifiable, Equatable {
        let id: String
    }

    @Test("writes keep temporarily unreadable accounts and can forget a visible one")
    func keepsUnreadable() throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let west = Space(id: "west"), east = Space(id: "east"), north = Space(id: "north")
        let start = ServerIndex<Space>(defaults: defaults, readable: { _ in true })
        #expect(start.write([west, east]))
        let partial = ServerIndex<Space>(defaults: defaults, readable: { $0 != west })
        #expect(partial.list == [east])
        #expect(partial.accounts(including: partial.list).contains(west))
        #expect(partial.write([east, north]))
        #expect(partial.write([north]))

        let reloaded = ServerIndex<Space>(defaults: defaults, readable: { _ in true })
        #expect(reloaded.list == [west, north])
        #expect(!start.write([east]))
    }

    @Test("duplicate checks include accounts whose write failed and accounts with unreadable keys")
    func checksCurrentAccounts() throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let west = Space(id: "west"), east = Space(id: "east"), north = Space(id: "north")
        let start = ServerIndex<Space>(defaults: defaults, readable: { _ in true })
        #expect(start.write([west, east]))
        let partial = ServerIndex<Space>(defaults: defaults, readable: { $0 != west })
        defaults.removeObject(forKey: "servers")
        #expect(!partial.write([east, north]))
        #expect(partial.accounts(including: [east, north]) == [east, north, west])
        #expect(partial.accounts(including: [west, north]) == [west, north, east])
    }

    @Test("a failed removal leaves the saved id available for re-pairing")
    func reusesIdAfterFailedRemoval() throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let west = Space(id: "west"), east = Space(id: "east")
        let index = ServerIndex<Space>(defaults: defaults, readable: { _ in true })
        #expect(index.write([west, east]))

        // The stored records are still present, but another writer changed the snapshot.
        let stored = Data(#"[{ "id": "west" }, { "id": "east" }]"#.utf8)
        defaults.set(stored, forKey: "servers")
        #expect(!index.write([east]))
        #expect(index.accounts(including: [east]) == [east, west])
        #expect(defaults.data(forKey: "servers") == stored)
    }

    @Test("email sign-in replaces metadata only when the old key is confirmed missing")
    func replacesOnlyMissingKeys() throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let west = Space(id: "west"), east = Space(id: "east"), replacement = Space(id: "new-west")
        let start = ServerIndex<Space>(defaults: defaults, readable: { _ in true })
        #expect(start.write([west, east]))
        let stated = { (record: Space) in record == west }
        #expect(start.replacementIDs(including: [west, east], matches: stated, keyIsMissing: { _ in true }) == nil)
        #expect(start.replacementIDs(including: [east], matches: stated, keyIsMissing: { _ in false }) == nil)
        #expect(start.replacementIDs(including: [east], matches: stated, keyIsMissing: { _ in true }) == Set(["west"]))

        let reopened = ServerIndex<Space>(defaults: defaults, readable: { $0 == east })
        let outdated = try #require(reopened.replacementIDs(including: [east], matches: stated, keyIsMissing: { _ in true }))
        #expect(reopened.write([east, replacement], removing: outdated))
        #expect(ServerIndex<Space>(defaults: defaults, readable: { _ in true }).list == [east, replacement])
    }

    @Test("keeps a copy of damaged data while saving usable records")
    func archivesDamage() throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let west = Space(id: "west"), east = Space(id: "east"), north = Space(id: "north")
        let partial = Data(#"[{"id":"west"},{"id":7},{"id":"east"}]"#.utf8)
        for (prior, expected) in [(partial, [east]), (Data("broken".utf8), [])] {
            defaults.set(prior, forKey: "servers")
            let damaged = ServerIndex<Space>(defaults: defaults, readable: { $0 != west })
            #expect(damaged.list == expected)
            #expect(damaged.write(expected + [north]))
            let archive = defaults.dictionaryRepresentation().filter { $0.key.hasPrefix("servers.unreadable.") }
            #expect(archive.values.contains { ($0 as? Data) == prior })
            let reloaded = ServerIndex<Space>(defaults: defaults, readable: { _ in true })
            #expect(reloaded.list == (prior == partial ? [west, east, north] : [north]))
        }
    }
}
