import Foundation
import Observation
import Testing
@testable import TucanoCore

@Suite("A server's name") struct BrandTests {
    private static func ok(_ body: String, _ status: String = "200 OK") -> String {
        "HTTP/1.1 \(status)\r\nContent-Type: application/json\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
    }
    private func answered(_ answer: String?, within patience: TimeInterval = 10) async throws -> Brand.Said? {
        let site = try await Site { $0 == "/brand.json" ? answer : Self.ok("{}") }
        defer { site.stop() }
        return await Brand.read(origin: site.origin, patience: patience)
    }
    private func said(_ answer: String?, within patience: TimeInterval = 10) async throws -> String? {
        try await answered(answer, within: patience)?.name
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

    @Test("who answers there comes with it, each part that can be used") func contact() async throws {
        let whole = #"{"name":"Acme Works","support":{"url":"https://help.acme.example/","email":"help@acme.example"},"legal":{"privacy":"/brand/legal/privacy"}}"#
        #expect(try await answered(Self.ok(whole))?.contact
            == Contact(email: "help@acme.example", page: "https://help.acme.example/", privacy: "/brand/legal/privacy"))
        let part = #"{"name":"Acme Works","support":{"url":"http://help.acme.example/","email":"help@acme.example"}}"#
        #expect(try await answered(Self.ok(part))?.contact == Contact(email: "help@acme.example"))
        #expect(try await answered(Self.ok(#"{"name":"Acme Works"}"#))?.contact == .nobody)
    }

    @Test("an answer with no name that can be used says nobody answers either") func nameless() async throws {
        #expect(try await answered(Self.ok(#"{"name":"<b>","support":{"email":"help@acme.example"}}"#)) == nil)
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
    @MainActor private final class Phone {
        var names: [UUID: String] = [:]
        var contacts: [UUID: String] = [:]
    }
    private let phone = Phone()
    private let acme = UUID(), other = UUID()

    private func book() -> BrandNames {
        let phone = phone
        return BrandNames(product: "Product", kept: .init(
            read: { .init(name: phone.names[$0], contact: Contact(kept: phone.contacts[$0])) },
            write: { phone.names[$0] = $1?.name; phone.contacts[$0] = $1?.contact.text }
        ))
    }

    @Test("the product's with no server, and the server's with one open") func comes() async {
        let names = book()
        #expect(names.name == "Product")
        await names.renew(acme) { .init(name: "Acme Works") }
        #expect(names.name == "Acme Works")
        names.left(acme)
        #expect(names.name == "Product")
    }

    @Test("the last one holds without a connection") func keeps() async {
        await book().renew(acme) { .init(name: "Acme Works") }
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
        await names.renew(acme) { .init(name: "Acme Works") }
        names.opened(other)
        #expect(names.name == "Product")
        names.left(acme) // its screen goes after the next one came
        await names.renew(other) { .init(name: "Other") }
        #expect(names.name == "Other")
        names.opened(acme)
        #expect(names.name == "Acme Works")
    }

    @Test("entering doesn't wait for it: the last one shows meanwhile") func meanwhile() async {
        phone.names[acme] = "Acme"
        let names = book()
        await names.renew(acme) {
            #expect(names.name == "Acme")
            return .init(name: "Acme Works")
        }
        #expect(names.name == "Acme Works")
    }

    @Test("one that comes after the person left changes nothing") func late() async {
        let names = book()
        await names.renew(acme) { names.left(acme); return .init(name: "Acme Works") }
        #expect(names.name == "Product")
        #expect(phone.names.isEmpty)
        await names.renew(acme) { names.opened(other); return .init(name: "Acme Works") }
        #expect(names.name == "Product")
        #expect(phone.names.isEmpty)
    }

    @Test("a server forgotten, or signed out of, leaves no name") func forgotten() async {
        let names = book()
        await names.renew(acme) { .init(name: "Acme Works") }
        names.erase(acme)
        #expect(names.name == "Product")
        #expect(phone.names.isEmpty)
        await names.renew(acme) { names.erase(acme); return .init(name: "Acme Works") } // on its way when it ended
        #expect(names.name == "Product")
        #expect(phone.names.isEmpty)
    }

    @Test("forgetting one that isn't open leaves the open one alone") func forgetsAnother() async {
        phone.names[other] = "Other"
        let names = book()
        await names.renew(acme) { .init(name: "Acme Works") }
        names.erase(other)
        #expect(names.name == "Acme Works")
        #expect(phone.names == [acme: "Acme Works"])
    }

    private let help = Contact(email: "help@acme.example", page: "https://help.acme.example/", privacy: "/brand/legal/privacy")
    private let desk = Contact(email: "desk@other.example")

    @Test("who answers is there without a connection too, and nobody before the first answer") func contactKept() async {
        let first = book()
        await first.renew(acme) { nil }
        #expect(first.contact(of: acme) == nil)
        await first.renew(acme) { .init(name: "Acme Works", contact: help) }
        #expect(first.contact(of: acme) == help)
        let again = book() // the app opened again
        again.opened(acme)
        #expect(again.contact(of: acme) == help)
        await again.renew(acme) { nil }
        #expect(again.contact(of: acme) == help)
    }

    @Test("a contact the server no longer gives goes, here and on the phone") func contactGone() async {
        let names = book()
        await names.renew(acme) { .init(name: "Acme Works", contact: help) }
        await names.renew(acme) { .init(name: "Acme Works", contact: .init(page: "https://help.acme.example/")) }
        #expect(names.contact(of: acme) == Contact(page: "https://help.acme.example/"))
        await names.renew(acme) { .init(name: "Acme Works") }
        #expect(names.contact(of: acme) == .nobody)
        let again = book()
        again.opened(acme)
        #expect(again.contact(of: acme) == .nobody)
    }

    @Test("a server never gets another's contact, not even for a moment") func contactApart() async {
        let names = book()
        await names.renew(acme) { .init(name: "Acme Works", contact: help) }
        #expect(names.contact(of: other) == nil)
        await names.renew(other) {
            #expect(names.contact(of: other) == nil)
            #expect(names.contact(of: acme) == nil)
            return .init(name: "Other", contact: desk)
        }
        #expect(names.contact(of: other) == desk)
        names.opened(acme)
        #expect(names.contact(of: acme) == help)
    }

    @Test("an answer that comes after the person left, or signed out, gives no contact") func contactLate() async {
        let names = book()
        await names.renew(acme) { names.opened(other); return .init(name: "Acme Works", contact: help) }
        #expect(names.contact(of: other) == nil)
        await names.renew(acme) { .init(name: "Acme Works", contact: help) }
        await names.renew(acme) { names.erase(acme); return .init(name: "Acme Works", contact: help) }
        #expect(names.contact(of: acme) == nil)
        #expect(phone.contacts.isEmpty)
    }

    @Test("what is kept of a contact is checked too") func contactChecked() {
        phone.contacts[acme] = #"{"support":{"url":"javascript:alert(1)","email":"help@acme.example,eve@evil.example"},"legal":{"privacy":"//evil.example/brand/legal/privacy"}}"#
        let names = book()
        names.opened(acme)
        #expect(names.contact(of: acme) == .nobody)
    }

    @Test("a screen that shows who answers is drawn again when it changes") func contactSeen() async {
        let names = book()
        names.opened(acme)
        let seen = Seen()
        await names.renew(acme) {
            withObservationTracking { _ = names.contact(of: acme) } onChange: { seen.mark() }
            return .init(name: "Product", contact: help)
        }
        #expect(seen.times == 1)
    }
}

private final class Seen: @unchecked Sendable {
    private(set) var times = 0
    func mark() { times += 1 }
}
