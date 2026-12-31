import Foundation
import Testing
@testable import TucanoCore

/// The same names as in Android's SaidName.test.ts and the desktop app's said-name.test.ts.
private struct SaidNames: Decodable {
    struct Refused: Decodable { let why: String; let name: String }
    let shown: [String]
    let refused: [Refused]

    static func read() throws -> SaidNames {
        let mobile = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../").standardized
        return try JSONDecoder().decode(SaidNames.self, from: Data(contentsOf: mobile.appending(path: "said-name-cases.json")))
    }
}

/// A server of any kind, and what it said when it was asked its name.
@Suite("The name that a server says") struct SaidNameTests {
    private static let long: TimeInterval = 30 // more than any of these takes, on a busy computer too

    private static func brand(_ name: String, custom: Any = true) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: ["name": name, "custom": custom]), as: UTF8.self)
    }
    private static func sends(_ body: String, type: String? = "application/json; charset=utf-8", status: String = "200 OK", size: Int? = nil) -> String {
        "HTTP/1.1 \(status)\r\n\(type.map { "Content-Type: \($0)\r\n" } ?? "")Content-Length: \(size ?? body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
    }
    private func said(_ answer: String?, holds: Bool = false, within limit: TimeInterval = long) async throws -> String? {
        let site = try await Site(holds: holds) { $0 == "/brand.json" ? answer : Self.sends("{}") }
        defer { site.stop() }
        return await SaidName.read(origin: site.origin, limit: limit)
    }

    @Test("a company's name, as it is") func shown() async throws {
        for name in try SaidNames.read().shown {
            #expect(SaidName.toAsk(name) == name)
            #expect(try await said(Self.sends(Self.brand(name))) == name)
        }
    }

    @Test("none that isn't one, or that reads like an address") func refused() async throws {
        let refused = try SaidNames.read().refused
        #expect(refused.count > 10)
        for one in refused {
            #expect(SaidName.toAsk(one.name) == nil, "it \(one.why)")
            #expect(try await said(Self.sends(Self.brand(one.name))) == nil, "it \(one.why)")
        }
    }

    @Test("none from a server that has none of its own, or that answers something else") func odd() async throws {
        let acme = try Self.brand("Acme Works")
        for (what, answer) in [
            "an older server": Self.sends("", type: nil, status: "404 Not Found"),
            "an error": Self.sends(acme, status: "500 Internal Server Error"),
            "the product's own brand": Self.sends(try Self.brand("Plik", custom: false)),
            "a brand in words": Self.sends(try Self.brand("Acme Works", custom: "true")),
            "a brand in a number": Self.sends(try Self.brand("Acme Works", custom: 1)),
            "a page": Self.sends(acme, type: "text/html"),
            "almost JSON": Self.sends(acme, type: "application/json-seq"),
            "no type": Self.sends(acme, type: nil),
            "text": Self.sends("Acme Works"),
            "nothing": Self.sends("null"),
            "a list": Self.sends("[\(acme)]"),
            "no name": Self.sends(#"{"custom":true}"#),
            "a name that is no text": Self.sends(#"{"custom":true,"name":["Acme Works"]}"#),
        ] { #expect(try await said(answer) == nil, "\(what)") }
        #expect(try await said(Self.sends(acme, type: "Application/JSON")) == "Acme Works")
    }

    @Test("none where nobody answers") func away() async throws {
        let site = try await Site { _ in nil }
        site.stop()
        #expect(await SaidName.read(origin: site.origin) == nil)
    }

    @Test("it isn't asked for somewhere else") func stays() async throws {
        let acme = try Self.sends(Self.brand("Acme Works"))
        let other = try await Site { _ in acme }
        let there = other.origin.absoluteString
        let site = try await Site { "HTTP/1.1 302 Found\r\nLocation: \(there)\($0)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n" }
        defer { site.stop(); other.stop() }
        #expect(await SaidName.read(origin: site.origin, limit: Self.long) == nil)
        #expect(await site.lines == ["GET /brand.json HTTP/1.1"])
        #expect(await other.lines == [])
    }

    @Test("a cookie that the phone has for the address stays here") func cookies() async throws {
        let acme = try Self.sends(Self.brand("Acme Works"))
        let site = try await Site { _ in acme }
        defer { site.stop() }
        let cookie = try #require(HTTPCookie(properties: [.name: "tucano", .value: "p_key", .domain: "127.0.0.1", .path: "/"]))
        HTTPCookieStorage.shared.setCookie(cookie)
        defer { HTTPCookieStorage.shared.deleteCookie(cookie) }
        // The site keeps each request before it answers: once the name is read, the request is there, however busy the computer.
        #expect(await SaidName.read(origin: site.origin, limit: Self.long) == "Acme Works")
        let asked = try #require(await site.requests.first)
        #expect(asked.hasPrefix("GET /brand.json HTTP/1.1\r\n") && !asked.lowercased().contains("\r\ncookie:") && !asked.lowercased().contains("\r\nauthorization:"))
    }

    @Test("a server that never answers, or never finishes, is let go after a second") func slow() async throws {
        let half = try Self.sends(Self.brand("Acme Works"), size: 1000)
        for answer in [nil, half] {
            let site = try await Site(holds: true) { _ in answer }
            defer { site.stop() }
            let start = ContinuousClock.now
            #expect(await SaidName.read(origin: site.origin) == nil)
            let took = ContinuousClock.now - start
            #expect(took > .seconds(0.9) && took < .seconds(5), "\(took)")
        }
    }

    @Test("it is read up to 16 KB, and what is past that isn't waited for") func large() async throws {
        let acme = try Self.brand("Acme Works")
        let padded = { (size: Int) in String(repeating: " ", count: size - acme.utf8.count) + acme }
        #expect(try await said(Self.sends(padded(SaidName.most))) == "Acme Works")
        #expect(try await said(Self.sends(padded(SaidName.most + 1))) == nil)
        let start = ContinuousClock.now
        #expect(try await said(Self.sends(padded(SaidName.most + 1), size: 1_000_000), holds: true, within: 300) == nil)
        #expect(ContinuousClock.now - start < .seconds(100))
    }
}
