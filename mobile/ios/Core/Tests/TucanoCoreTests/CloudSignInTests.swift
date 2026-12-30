import Foundation
import Testing
import os
@testable import TucanoCore

/// Intercept every URL, even an unexpected destination. Only synthetic data goes through the session.
private final class CloudStub: URLProtocol, @unchecked Sendable {
    struct Request {
        let url: String
        let body: [String: String]
        let safe: Bool
        let cookie: String?
    }
    struct Queue {
        var responses: [(Int, String)] = []
        var requests: [Request] = []
        var pending: CloudStub?
    }
    static let queue = OSAllocatedUnfairLock(initialState: Queue())
    static var sent: [Request] { queue.withLock { $0.requests } }
    static func answer(_ body: String, status: Int = 200) {
        queue.withLock { $0.responses.append((status, body)) }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var data = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open()
            var bytes = [UInt8](repeating: 0, count: 4096)
            while case let n = stream.read(&bytes, maxLength: bytes.count), n > 0 { data.append(contentsOf: bytes[..<n]) }
            stream.close()
        }
        let body = (try? JSONDecoder().decode([String: String].self, from: data)) ?? [:]
        let safe = !request.httpShouldHandleCookies && request.timeoutInterval <= 20 &&
            request.value(forHTTPHeaderField: "Accept") == "application/json" &&
            request.httpMethod == (body.isEmpty && request.url?.path != "/sign-out" ? "GET" : "POST")
        let call = Request(url: request.url!.absoluteString, body: body, safe: safe, cookie: request.value(forHTTPHeaderField: "Cookie"))
        let (status, text) = Self.queue.withLock { state in
            state.requests.append(call)
            return state.responses.isEmpty ? (500, "{}") : state.responses.removeFirst()
        }
        if status == -1 {
            Self.queue.withLock { $0.pending = self }
            return
        }
        respond(text, status: status)
    }
    func respond(_ text: String, status: Int = 200) {
        if status == 0 { client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost)); return }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(text.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@MainActor @Suite("Cloud sign-in", .serialized)
struct CloudSignInTests {
    private let host = "https://plik.chat/sign-in"
    private let info = #"{"server":"popos","name":"Plik","email":true,"cloud":true}"#
    private let email = "a@example.org"
    private let flow = String(repeating: "a", count: 43)
    private let selection = String(repeating: "b", count: 43)
    private let ticket = String(repeating: "c", count: 43)
    private let key = "p_" + String(repeating: "d", count: 43)
    private let west = #"{"id":"west","name":"West","origin":"https://west.plik.chat","role":"owner"}"#
    private let east = #"{"id":"e","name":"East","origin":"https://e.plik.chat","role":"member"}"#
    private let origin = URL(string: "https://west.plik.chat")!
    private var sent: String { #"{"email":"\#(email)","flow":"\#(flow)","expiresIn":600,"resendIn":60}"# }
    private var issued: String { #"{"ticket":"\#(ticket)"}"# }
    private var entered: String { #"{"key":"\#(key)"}"# }
    private func offer(_ spaces: String) -> String { #"{"selection":"\#(selection)","spaces":[\#(spaces)]}"# }
    private final class Phone {
        var now = Date()
        var canSave = true
        var saved: [URL: String] = [:]
    }
    private let phone = Phone()
    private let desk: CloudSignIn

    init() {
        let phone = phone
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [CloudStub.self]
        CloudStub.queue.withLock { $0 = .init() }
        desk = CloudSignIn(device: "Phone", lang: { "en" }, saved: { phone.saved[$0] != nil }, save: { space, key in
            guard phone.canSave else { return false }
            phone.saved[space.origin] = key
            return true
        }, settings: config, now: { phone.now })
    }

    private func begin() async {
        CloudStub.answer(info)
        CloudStub.answer(sent)
        await desk.sendCode(" A@EXAMPLE.ORG ")
    }

    @Test("the only space opens, and only it receives the ticket")
    func single() async {
        await begin()
        CloudStub.answer(offer(west))
        CloudStub.answer(issued)
        CloudStub.answer(entered)
        await desk.enter("123-456")
        let requests = CloudStub.sent
        #expect(requests.map(\.url) == [host, host, host, host, "https://west.plik.chat/cloud/enter"])
        #expect(requests.allSatisfy { $0.safe })
        #expect(requests.map(\.body) == [
            [:], ["do": "email", "email": email, "platform": "ios", "lang": "en"],
            ["do": "code", "flow": flow, "code": "123456", "platform": "ios", "lang": "en"],
            ["do": "space", "selection": selection, "id": "west"], ["ticket": ticket, "platform": "ios", "name": "Phone"]
        ])
        #expect(desk.opened == origin)
        #expect(phone.saved == [origin: key])
    }

    @Test("more than one waits for a choice and another can be added first")
    func multiple() async {
        await begin()
        CloudStub.answer(offer("\(west),\(east)"))
        await desk.enter("123456")
        #expect(desk.spaces.map(\.name) == ["West", "East"])
        await desk.choose("not-offered")
        #expect(CloudStub.sent.count == 3)
        CloudStub.answer(issued)
        CloudStub.answer(entered)
        await desk.choose("e", open: false)
        #expect(desk.opened == nil)
        CloudStub.answer(issued)
        CloudStub.answer(entered)
        await desk.choose("west")
        #expect(desk.opened == origin)
        #expect(phone.saved.count == 2)
        #expect(CloudStub.sent.count == 7)
    }

    @Test("never replaces an account already on the phone or silently opens it")
    func previous() async {
        phone.saved[origin] = "other"
        await begin()
        CloudStub.answer(offer(west))
        await desk.enter("123456")
        #expect(desk.opened == nil)
        await desk.choose("west")
        #expect(desk.opened == origin)
        #expect(phone.saved[origin] == "other")
        #expect(CloudStub.sent.count == 3)
    }

    @Test("bad email or another kind of door gets no email")
    func otherDoor() async {
        await desk.sendCode("not-an-address")
        #expect(CloudStub.sent.isEmpty)
        CloudStub.answer(info.replacingOccurrences(of: "true", with: "false"))
        await desk.sendCode(email)
        #expect(CloudStub.sent.count == 1)
        #expect(desk.problem == .unknown)
    }

    @Test("one bad space invalidates the entire offer")
    func invalid() async {
        for invalid in [
            west.replacingOccurrences(of: ".chat", with: ".chat.evil.org"),
            west.replacingOccurrences(of: ".chat", with: ".chat:443"),
            west.replacingOccurrences(of: ".chat", with: ".chat/"),
            west.replacingOccurrences(of: "west.", with: "east."),
            west.replacingOccurrences(of: "west", with: "a.b"),
            west.replacingOccurrences(of: "west", with: "-west"),
            west.replacingOccurrences(of: "west", with: "West"),
            west.replacingOccurrences(of: "West", with: "\u{202e}Turn"),
            west.replacingOccurrences(of: "owner", with: "root"), east,
        ] {
            await begin()
            CloudStub.answer(offer("\(east),\(invalid)"))
            await desk.enter("123456")
            #expect(desk.spaces.isEmpty)
            #expect(desk.problem == .unknown)
        }
        #expect(phone.saved.isEmpty)
    }

    @Test("an invalid proof, ticket or key, refusal, redirect or lost answer never opens a space")
    func refusal() async {
        for (index, response) in [
            (0, (200, offer(west).replacingOccurrences(of: selection, with: "bad"))),
            (0, (200, offer(""))), (1, (200, #"{"ticket":"bad"}"#)), (1, (410, "{}")),
            (2, (200, #"{"key":"bad"}"#)), (2, (307, entered)), (2, (503, "{}")), (2, (0, ""))
        ] {
            await begin()
            for body in [offer(west), issued].prefix(index) { CloudStub.answer(body) }
            CloudStub.answer(response.1, status: response.0)
            await desk.enter("123456")
            #expect(desk.step == .email)
            #expect(desk.opened == nil)
            #expect(phone.saved.isEmpty)
        }
    }

    @Test("resend, wrong code, rate limit and expiry")
    func limits() async {
        await begin()
        await desk.resend()
        await desk.enter("1")
        #expect(CloudStub.sent.count == 2)
        phone.now.addTimeInterval(60)
        CloudStub.answer(sent)
        await desk.resend()
        #expect(CloudStub.sent.last?.body["flow"] == flow)
        CloudStub.answer(#"{"error":"code","left":2}"#, status: 400)
        await desk.enter("123456")
        #expect(desk.problem == .code(.wrong(left: 2)))
        CloudStub.answer(#"{"error":"limited","retryIn":90}"#, status: 429)
        await desk.enter("123456")
        #expect(desk.problem == .code(.limited(minutes: 2)))
        CloudStub.answer("{}", status: 410)
        await desk.enter("123456")
        #expect(desk.problem == .expired)
        #expect(desk.step == .email)
    }

    @Test("the selection expires after ten minutes")
    func expiry() async {
        await begin()
        CloudStub.answer(offer("\(west),\(east)"))
        await desk.enter("123456")
        phone.now.addTimeInterval(600)
        await desk.choose("west")
        #expect(desk.problem == .expired)
        #expect(desk.spaces.isEmpty)
        #expect(CloudStub.sent.count == 3)
    }

    @Test("leaving during an exchange revokes the late key and another tap cannot send a second request")
    func left() async throws {
        await begin()
        CloudStub.answer(offer(west))
        CloudStub.answer(issued)
        CloudStub.answer("", status: -1)
        let entering = Task { await desk.enter("123456") }
        for _ in 0..<200 where CloudStub.queue.withLock({ $0.pending == nil }) { try await Task.sleep(for: .milliseconds(5)) }
        guard let pending = CloudStub.queue.withLock({ $0.pending }) else {
            Issue.record("The exchange never reached the server")
            return
        }
        await desk.choose("west")
        desk.close()
        pending.respond(entered)
        await entering.value
        #expect(CloudStub.sent.count == 6)
        #expect(CloudStub.sent.last?.url == "https://west.plik.chat/sign-out")
        #expect(CloudStub.sent.last?.cookie == "tucano=" + key)
        #expect(desk.problem == nil)
        #expect(desk.spaces.isEmpty)
        #expect(desk.email.isEmpty)
        #expect(desk.opened == nil)
        #expect(phone.saved.isEmpty)
    }

    @Test("a key that couldn't be stored never opens a space")
    func noStorage() async {
        phone.canSave = false
        await begin()
        CloudStub.answer(offer(west))
        CloudStub.answer(issued)
        CloudStub.answer(entered)
        await desk.enter("123456")
        #expect(desk.problem == .storage)
        #expect(desk.opened == nil)
        let last = CloudStub.sent.last
        #expect(last?.safe == true)
        #expect(last?.url == "https://west.plik.chat/sign-out")
        #expect(last?.cookie == "tucano=" + key)
        #expect(CloudStub.sent.dropLast().allSatisfy { $0.cookie == nil })
    }

    @Test("a failed exchange keeps the other spaces under the same deadline")
    func otherSpaces() async {
        await begin()
        CloudStub.answer(offer("\(west),\(east)"))
        await desk.enter("123456")
        let deadline = desk.expiresAt
        phone.now.addTimeInterval(30)
        CloudStub.answer(issued)
        CloudStub.answer("{}", status: 503)
        await desk.choose("west")
        #expect(desk.spaces.map(\.id) == ["e"])
        #expect(desk.expiresAt == deadline)
        await desk.choose("west")
        #expect(CloudStub.sent.count == 5)
        CloudStub.answer(issued)
        CloudStub.answer(entered)
        await desk.choose("e")
        #expect(desk.opened == URL(string: "https://e.plik.chat"))
    }
}
