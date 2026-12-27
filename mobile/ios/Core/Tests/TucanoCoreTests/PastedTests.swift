import Testing
@testable import TucanoCore

@Suite("What was copied, when the person asks to paste it")
struct PastedTests {
    @Test("nothing copied isn't read: reading is what asks for the permission") func nothing() {
        var reads = 0
        let pasted = Pasted(holds: false) { reads += 1; return "x" }
        #expect(pasted == .nothing && reads == 0)
    }

    @Test("something copied that the app may not read is not taken for something else") func unread() {
        var reads = 0
        let pasted = Pasted(holds: true) { reads += 1; return nil }
        #expect(pasted == .unread && reads == 1) // asked once
    }

    @Test("what was read is what was copied, a link or not", arguments: ["https://ana.example.com/", "bom dia", ""]) func text(_ copied: String) {
        #expect(Pasted(holds: true) { copied } == .text(copied))
    }
}
