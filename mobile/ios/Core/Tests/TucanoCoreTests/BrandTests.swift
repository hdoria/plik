import Foundation
import Testing
@testable import TucanoCore

@Suite("A server's name") struct BrandTests {
    private static func ok(_ body: String, _ status: String = "200 OK") -> String {
        "HTTP/1.1 \(status)\r\nContent-Type: application/json\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
    }
    private func said(_ answer: String?, within patience: TimeInterval = 10) async throws -> String? {
        let site = try await Site { $0 == "/brand.json" ? answer : Self.ok("{}") }
        defer { site.stop() }
        return await Brand.read(origin: site.origin, patience: patience)
    }

    /// The same as in Android's Brand.test.ts, which asks the page's own rule too.
    @Test("one the page takes is taken", arguments: [
        "Acme Works", "Ação & Cia.", "42", "D'Ávila (Sul) + 1", "株式会社", "ガラス工房", "شَرِكَة النُّور", "हिंदी प्रकाशन", String(repeating: "a", count: 40),
    ])
    func taken(_ name: String) { #expect(Brand.name(name) == name) }

    @Test("one the page refuses is refused", arguments: [
        "", " ", " Acme", "Acme ", "Acme\n", "Acme\nWorks", "<b>Acme</b>", "%@", "-Acme", "Acme\u{202E}skroW", "Acme\u{200B}", String(repeating: "a", count: 41),
        "\u{3164}", "Acme\u{3164}", "Ac\u{34F}me", "\u{13441}", "Acme\u{13442}", "Acme\u{2D7F}Works", "Acme\u{1107F}", "Acme\u{16FE4}", "葛\u{E0100}飾",
    ])
    func refused(_ name: String) { #expect(Brand.name(name) == nil) }

    @Test("what isn't text isn't a name") func typed() {
        for value in [nil, 7, true, ["Acme"], ["name": "Acme"], NSNull()] as [Any?] { #expect(Brand.name(value) == nil) }
    }

    @Test("it is what /brand.json says") func reads() async throws {
        #expect(try await said(Self.ok(#"{"name":"Acme Works","shortName":"Acme","custom":true}"#)) == "Acme Works")
    }

    @Test("an answer that can't be used says no name", arguments: [
        #"{"name":7}"#, #"{"name":""}"#, #"{"shortName":"Acme"}"#, #"["Acme"]"#, #""Acme""#, "<html>Acme</html>", "",
    ])
    func invalid(_ body: String) async throws { #expect(try await said(Self.ok(body)) == nil) }

    @Test("nor does one too large, or that isn't a 200") func odd() async throws {
        let full = #"{"name":"Acme Works","rest":""# + String(repeating: "a", count: Brand.most) + #""}"#
        #expect(try await said(Self.ok(full)) == nil)
        #expect(try await said(Self.ok(#"{"name":"Acme Works"}"#, "404 Not Found")) == nil)
    }

    @Test("a server that never answers is given up on") func silent() async throws {
        let start = ContinuousClock.now
        #expect(try await said(nil, within: 0.5) == nil)
        #expect(ContinuousClock.now - start < .seconds(30))
    }

    @Test("a server that isn't there says no name") func away() async throws {
        let site = try await Site { _ in nil }
        site.stop()
        #expect(await Brand.read(origin: site.origin, patience: 5) == nil)
    }

    @Test("it doesn't follow the server somewhere else") func stays() async throws {
        let other = try await Site { _ in Self.ok(#"{"name":"Other"}"#) }
        let there = other.origin.absoluteString
        let site = try await Site { "HTTP/1.1 302 Found\r\nLocation: \(there)\($0)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n" }
        defer { site.stop(); other.stop() }
        #expect(await Brand.read(origin: site.origin, patience: 5) == nil)
        #expect(await other.lines == [])
    }
}

@MainActor @Suite("The name the app's words say") struct BrandNamesTests {
    @MainActor private final class Phone { var names: [UUID: String] = [:] }
    private let phone = Phone()
    private let acme = UUID(), other = UUID()

    private func book() -> BrandNames {
        let phone = phone
        return BrandNames(product: "Product", kept: .init(read: { phone.names[$0] }, write: { phone.names[$0] = $1 }))
    }

    @Test("the product's with no server, and the server's with one open") func comes() async {
        let names = book()
        #expect(names.name == "Product")
        await names.renew(acme) { "Acme Works" }
        #expect(names.name == "Acme Works")
        names.left(acme)
        #expect(names.name == "Product")
    }

    @Test("the last one holds without a connection") func keeps() async {
        await book().renew(acme) { "Acme Works" }
        let names = book() // the app opened again
        names.opened(acme)
        #expect(names.name == "Acme Works")
        await names.renew(acme) { nil }
        #expect(names.name == "Acme Works")
        #expect(phone.names == [acme: "Acme Works"])
    }

    @Test("a server that never said one is called by the product's") func none() async {
        let names = book()
        await names.renew(acme) { nil }
        #expect(names.name == "Product")
        #expect(phone.names.isEmpty)
    }

    @Test("what is kept is checked too") func checked() {
        phone.names[acme] = "<b>"
        let names = book()
        names.opened(acme)
        #expect(names.name == "Product")
    }

    @Test("each server has its own") func switches() async {
        let names = book()
        await names.renew(acme) { "Acme Works" }
        names.opened(other)
        #expect(names.name == "Product")
        names.left(acme) // its screen goes after the next one came
        await names.renew(other) { "Other" }
        #expect(names.name == "Other")
        names.opened(acme)
        #expect(names.name == "Acme Works")
    }

    @Test("entering doesn't wait for it: the last one shows meanwhile") func meanwhile() async {
        phone.names[acme] = "Acme"
        let names = book()
        await names.renew(acme) {
            #expect(names.name == "Acme")
            return "Acme Works"
        }
        #expect(names.name == "Acme Works")
    }

    @Test("one that comes after the person left changes nothing") func late() async {
        let names = book()
        await names.renew(acme) { names.left(acme); return "Acme Works" }
        #expect(names.name == "Product")
        #expect(phone.names.isEmpty)
        await names.renew(acme) { names.opened(other); return "Acme Works" }
        #expect(names.name == "Product")
        #expect(phone.names.isEmpty)
    }

    @Test("a server forgotten, or signed out of, leaves no name") func forgotten() async {
        let names = book()
        await names.renew(acme) { "Acme Works" }
        names.erase(acme)
        #expect(names.name == "Product")
        #expect(phone.names.isEmpty)
        await names.renew(acme) { names.erase(acme); return "Acme Works" } // on its way when it ended
        #expect(names.name == "Product")
        #expect(phone.names.isEmpty)
    }

    @Test("forgetting one that isn't open leaves the open one alone") func forgetsAnother() async {
        phone.names[other] = "Other"
        let names = book()
        await names.renew(acme) { "Acme Works" }
        names.erase(other)
        #expect(names.name == "Acme Works")
        #expect(phone.names == [acme: "Acme Works"])
    }
}
