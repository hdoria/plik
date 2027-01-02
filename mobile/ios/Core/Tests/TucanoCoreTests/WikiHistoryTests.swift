import Foundation
import Testing
@testable import TucanoCore

@Test("A failed history read can be retried and only a successful read can be empty")
@MainActor func wikiHistoryRetry() async throws {
    let versions = try JSONDecoder().decode([WikiVersion].self, from: Data(#"[{"id":1,"at":10},{"id":2,"at":20}]"#.utf8))
    let failed = await WikiHistory.load { throw URLError(.notConnectedToInternet) }
    #expect(failed == .failed)
    let retried = await WikiHistory.load { versions }
    #expect(retried == .loaded([versions[1], versions[0]]))
    let empty = await WikiHistory.load { [] }
    #expect(empty == .loaded([]))
}
