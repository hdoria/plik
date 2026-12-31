import Testing
@testable import TucanoCore

struct ContrastTests {
    /// The colors an agent can have: white is lost on the blue and on the amber.
    @Test func aSignInWhiteReadsOnAllButThePaleColors() {
        let colors: [(UInt32, Bool)] = [
            (0x3B9EEA, false), (0x5B6CF0, true), (0x8B5CF6, true), (0xE5557A, true),
            (0xE3A008, false), (0x22A35A, true), (0x14A3A3, true), (0x5D6470, true),
        ]
        for (color, reads) in colors { #expect(whiteReads(on: color) == reads, "\(String(color, radix: 16))") }
    }

    @Test func fromBlackToWhiteItChangesOnce() {
        let grays = (0...UInt32(255)).map { whiteReads(on: $0 << 16 | $0 << 8 | $0) }
        #expect(grays.first == true && grays.last == false)
        // #949494 has 3.03 and #959595 has 2.99.
        #expect(grays.lastIndex(of: true) == 0x94 && grays.firstIndex(of: false) == 0x95)
    }
}
