import Foundation
import Testing
@testable import TucanoCore

@Test("the state says what became of a change with no answer") func stateDoubt() throws {
    func read<T: Decodable>(_ json: String, as _: T.Type) throws -> T { try JSONDecoder().decode(T.self, from: Data(json.utf8)) }
    let routines = try read(#"[{"id":"r","name":"R","agentId":"a","enabled":true,"watchers":["me"]}]"#, as: [Routine].self)
    let memories = try read(#"[{"id":"kept","confirmedAt":5},{"id":"old","state":"forgotten"}]"#, as: [Memory].self)
    func shown(_ asked: AskedOfState) -> Bool { asked.shown(routines: routines, memories: memories) }
    #expect(shown(.routine("r", on: true)) && !shown(.routine("r", on: false)) && !shown(.routine("none", on: false)))
    #expect(shown(.watch("r", by: "me", on: true)) && !shown(.watch("r", by: "me", on: false)))
    #expect(shown(.watch("r", by: "other", on: false)) && !shown(.watch("r", by: nil, on: false)))
    #expect(shown(.forget("old")) && !shown(.forget("kept")) && !shown(.forget("none")))
    #expect(shown(.purge("none")) && !shown(.purge("old")))
    #expect(shown(.confirm("kept", since: 4)) && !shown(.confirm("kept", since: 5)) && !shown(.confirm("none", since: 0)))
}
