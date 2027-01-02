import Foundation
import Testing
@testable import TucanoCore

/// The same cases as in Android's Contact.test.ts and, for what a server says, in the page's own check
/// (test/mobile-contact.test.ts).
private enum ContactCases {
    typealias Case = [String: Any]
    static let origin = URL(string: "https://acme.example")!

    static func read(_ list: String) throws -> [Case] {
        let mobile = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../").standardized
        let all = try JSONSerialization.jsonObject(with: Data(contentsOf: mobile.appending(path: "contact-cases.json"))) as? [String: [Case]]
        return try #require(all?[list])
    }
}

@Suite("Who answers people on a server") struct ContactTests {
    @Test("a server's contact is taken as its own page takes it") func servers() throws {
        let cases = try ContactCases.read("servers")
        #expect(cases.count > 30)
        for one in cases {
            let why = Comment(rawValue: one["why"] as? String ?? "")
            let takes = try #require(one["takes"] as? [String: String], why)
            let contact = Contact(said: one["said"])
            #expect(contact == Contact(email: takes["email"], page: takes["page"], privacy: takes["privacy"]), why)
            #expect(Contact(kept: contact.text) == contact, why)
        }
    }

    @Test("nothing kept, or something broken, is a server that never answered", arguments: [nil, "", "{", "[]", "7", "null", #""help@acme.example""#])
    func broken(_ kept: String?) { #expect(Contact(kept: kept) == nil) }

    @Test("an address too long isn't taken, and the longest that fits is") func long() {
        let host = "@acme.example"
        func email(_ size: Int) -> String { String(repeating: "a", count: 50) + "@" + String(repeating: "b", count: size - 51 - 8) + ".example" }
        #expect(Contact(said: ["support": ["email": email(254)]]).email == email(254))
        #expect(Contact(said: ["support": ["email": email(255)]]).email == nil)
        #expect(Contact(said: ["support": ["email": String(repeating: "a", count: 65) + host]]).email == nil)
        func page(_ size: Int) -> String { "https://acme.example/" + String(repeating: "a", count: size - 21) }
        #expect(Contact(said: ["support": ["url": page(300)]]).page == page(300))
        #expect(Contact(said: ["support": ["url": page(301)]]).page == nil)
    }

    @Test("where people are sent: the server's, or else the publisher's, or nowhere") func ways() throws {
        let cases = try ContactCases.read("ways")
        #expect(cases.count > 8)
        for one in cases {
            let why = Comment(rawValue: one["why"] as? String ?? "")
            let expected = try #require(one["ways"] as? [String: Any], why)
            let contact = one["answered"] as? Bool == false ? nil : Contact(said: one["said"])
            let ways = Ways(contact, at: ContactCases.origin, publisher: Publisher(said: one["publisher"]))
            #expect(ways.email == expected["email"] as? String, why)
            #expect(ways.page?.absoluteString == expected["page"] as? String, why)
            #expect(ways.privacy?.absoluteString == expected["privacy"] as? String, why)
            #expect(ways.answerHours == expected["answerHours"] as? Int, why)
        }
    }

    @Test("the policy is of the address that the phone knows, with one slash and its port") func policy() {
        let contact = Contact(privacy: "/brand/legal/privacy")
        for (at, there) in [
            ("https://acme.example", "https://acme.example/brand/legal/privacy"), ("https://acme.example/", "https://acme.example/brand/legal/privacy"),
            ("https://192.0.2.7:7443", "https://192.0.2.7:7443/brand/legal/privacy"),
        ] {
            #expect(Ways(contact, at: URL(string: at)!, publisher: Publisher(said: nil)).privacy?.absoluteString == there)
        }
    }

    @Test("a promise is a whole number of hours, up to 30 days, and only with somewhere to write to") func hours() throws {
        func promised(_ hours: String, email: String = "app@app.example") throws -> Int? {
            let said = try JSONSerialization.jsonObject(with: Data(#"{"supportEmail":"\#(email)","answerHours":\#(hours)}"#.utf8))
            return Ways(.nobody, at: ContactCases.origin, publisher: Publisher(said: said)).answerHours
        }
        #expect(try promised("48") == 48)
        #expect(try promised("1") == 1)
        #expect(try promised("720") == 720)
        for none in ["0", "-1", "721", "1.5", #""48""#, "null", "1e99"] { #expect(try promised(none) == nil, Comment(rawValue: none)) }
        #expect(try promised("48", email: "") == nil)
    }

    @Test("an e-mail goes to one person, whatever its address looks like") func mail() throws {
        let link = MailLink.url(to: "help%2Ceve@acme.example", subject: "A & B?", body: "one\ntwo & cc=eve@evil.example #3")
        #expect(link.absoluteString.hasPrefix("mailto:help%252Ceve@acme.example?"))
        let said = try #require(URLComponents(url: link, resolvingAgainstBaseURL: false))
        #expect(said.path == "help%2Ceve@acme.example")
        #expect(said.queryItems == [URLQueryItem(name: "subject", value: "A & B?"), URLQueryItem(name: "body", value: "one\ntwo & cc=eve@evil.example #3")])
    }

    @Test("a message too long for an e-mail is cut between letters") func cut() throws {
        let link = MailLink.url(to: "help@acme.example", subject: "s", body: String(repeating: "👩‍💻", count: MailLink.longest + 1))
        let body = URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems?.last?.value
        #expect(body == String(repeating: "👩‍💻", count: MailLink.longest))
    }
}
