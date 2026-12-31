import Testing
@testable import TucanoCore

@Suite("The upkeep of the wiki")
struct WikiUpkeepTests {
    @Test("is of who administers, and of nobody else")
    func administers() {
        #expect(NoWikiUpkeep.of(signedOut: false, admin: true) == nil)
        #expect(NoWikiUpkeep.of(signedOut: false, admin: false) == .member)
    }

    // The app forgets the people then: whoever administered no longer seems to, and would be told the wrong reason.
    @Test("is of nobody whose access ended, and that is why", arguments: [true, false])
    func signedOut(_ admin: Bool) {
        #expect(NoWikiUpkeep.of(signedOut: true, admin: admin) == .signedOut)
    }

    @Test("the model is a field to who writes it, and text to read to the others, who are told when some of it is only theirs")
    func model() {
        for changed in [true, false] { #expect(WikiModelShown(nil, changed: changed) == .write) }
        for why in [NoWikiUpkeep.member, .signedOut] {
            #expect(WikiModelShown(why, changed: false) == .read)
            #expect(WikiModelShown(why, changed: true) == .unsaved)
        }
    }
}
