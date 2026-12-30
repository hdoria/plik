import Foundation
import Testing
@testable import TucanoCore

@MainActor @Suite("Saved spaces")
struct ServerIndexTests {
    @Test("a corrupt list, changed list or temporarily unreadable key cannot erase other accounts")
    func guarded() throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let start = ServerIndex<String>(defaults: defaults, readable: { _ in true })
        #expect(start.write(["west", "east"]))
        let partial = ServerIndex<String>(defaults: defaults, readable: { $0 == "east" })
        #expect(partial.list == ["east"])
        #expect(!partial.write(["east", "another"]))
        let reloaded = ServerIndex<String>(defaults: defaults, readable: { _ in true })
        #expect(reloaded.list == ["west", "east"])
        defaults.set(Data("broken".utf8), forKey: "servers")
        #expect(!reloaded.write(["another"]))
        let corrupt = ServerIndex<String>(defaults: defaults, readable: { _ in true })
        #expect(!corrupt.write(["another"]))
        #expect(defaults.data(forKey: "servers") == Data("broken".utf8))
    }
}
