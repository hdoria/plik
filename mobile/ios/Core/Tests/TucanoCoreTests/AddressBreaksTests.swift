import Testing
@testable import TucanoCore

@Suite("Where an e-mail address goes to another line")
struct AddressBreaksTests {
    /// Each place to break, as a bar.
    private func places(_ text: String) -> String { AddressBreaks.drawn(text).replacing("\u{200B}", with: "|") }

    @Test("before the @ and before each dot", arguments: [
        ("maria.fernanda@comercial.example.com", "maria|.fernanda|@comercial|.example|.com"),
        ("bia@example.com", "bia|@example|.com"),
        ("Compras · bia@example.com · criado em 3 de jan.", "Compras · bia|@example|.com · criado em 3 de jan."),
        ("ana@example.com bia@example.com", "ana|@example|.com bia|@example|.com"),
        ("Fale com bia@example.com.", "Fale com bia|@example|.com."),
        ("joão.é@exámple.com", "joão|.é|@exámple|.com"),
    ])
    func address(_ text: String, _ shown: String) {
        #expect(places(text) == shown)
    }

    @Test("nowhere in what isn't an address", arguments: ["", "Bia Lima", "@bia", "bia@", "@", "v1.2.3", "example.com", "Equipe  de\nvendas."])
    func others(_ text: String) {
        #expect(AddressBreaks.drawn(text) == text)
    }

    @Test("and without those places it is the same text", arguments: ["a.b@c.d", "..@..", "a@b@c.d.", " maria.fernanda@comercial.example.com\t· Ana "])
    func same(_ text: String) {
        #expect(AddressBreaks.drawn(text).replacing("\u{200B}", with: "") == text)
    }
}
