import Foundation
import Network
import Testing
@testable import TucanoCore

/// How the next line goes: how long after its opening it ends, and how. `hello`: false says none.
struct LinePlan: Sendable {
    var lasts: TimeInterval
    var closed = false
    var hello = true
    var status = 200
    var answers = true // false: the server takes the line and says nothing
}

/// A server whose lines go as planned, by what reaches it.
final class Planned: @unchecked Sendable {
    private let listener: NWListener
    private let plan: @Sendable (Int) -> LinePlan
    private let lock = NSLock()
    private var opened: [Date] = []
    private var ended: [Date] = []
    private var requests: [String] = []
    private var gone = 0
    private var late: TimeInterval = 0
    private var held: NWConnection?
    private var holdSnapshot = false
    func delaySnapshot() { lock.withLock { holdSnapshot = true } }
    var waitingForHeaders: Bool { lock.withLock { held != nil } }
    func reply(_ status: Int) {
        guard let line = lock.withLock({ let c = held; held = nil; return c }) else { return }
        let data = "HTTP/1.1 \(status) Said\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\nevent: hello\ndata: old\n\n"
        line.send(content: Data(data.utf8), completion: .contentProcessed { _ in line.cancel() })
    }
    /// Each line asked for, when it was.
    var tries: [Date] { lock.withLock { opened } }
    /// From each end to the attempt after it.
    var waits: [TimeInterval] { lock.withLock { zip(ended, opened.dropFirst()).map { $1.timeIntervalSince($0) } } }
    /// The body of each request, and the line it named before it ("c1 {…}").
    var asked: [String] { lock.withLock { requests } }
    /// The next requests are told, after so many seconds, that the server no longer has the line they name (410).
    func disowns(_ times: Int = .max, after: TimeInterval = 0) { lock.withLock { gone = times; late = after } }

    init(_ plan: @escaping @Sendable (Int) -> LinePlan) throws {
        self.plan = plan
        listener = try NWListener(using: .tcp, on: .any)
        listener.newConnectionHandler = { [weak self] c in
            c.start(queue: .global())
            self?.take(c, Data())
        }
    }

    private func take(_ c: NWConnection, _ before: Data) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, _, error in
            guard let self, let data, error == nil else { return }
            let all = before + data
            let text = String(decoding: all, as: UTF8.self)
            guard let end = text.range(of: "\r\n\r\n") else { return self.take(c, all) }
            if text.hasPrefix("GET") { return self.line(c) }
            let head = text.lowercased()
            let length = head.range(of: #"content-length: \d+"#, options: .regularExpression).flatMap { Int(head[$0].dropFirst(16)) } ?? 0
            guard text[end.upperBound...].utf8.count >= length else { return self.take(c, all) }
            if self.lock.withLock({ self.holdSnapshot }) { self.lock.withLock { self.held = c }; return }
            let named = text.range(of: #"c=\w+"#, options: .regularExpression).map { String(text[$0].dropFirst(2)) } ?? ""
            let (status, late) = self.lock.withLock {
                self.requests.append("\(named) \(text[end.upperBound...])")
                guard self.gone > 0 else { return (204, 0.0) }
                self.gone -= 1
                return (410, self.late)
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + late) {
                c.send(content: Data("HTTP/1.1 \(status) Said\r\nConnection: close\r\n\r\n".utf8), completion: .contentProcessed { _ in c.cancel() })
            }
        }
    }

    private func line(_ c: NWConnection) {
        let n = lock.withLock { opened.append(Date()); return opened.count }
        let plan = plan(n)
        guard plan.answers else { lock.withLock { held = c }; return }
        // A body shorter than it said is an error; one with no length ends when the connection does.
        let length = plan.closed ? "" : "Content-Length: 1000000\r\n"
        let hello = plan.hello ? "event: hello\ndata: c\(n)\n\n" : ": \n\n"
        c.send(content: Data("HTTP/1.1 \(plan.status) Said\r\nContent-Type: text/event-stream\r\n\(length)Connection: close\r\n\r\n\(hello)".utf8), completion: .contentProcessed { _ in })
        DispatchQueue.global().asyncAfter(deadline: .now() + plan.lasts) { [weak self] in
            self?.lock.withLock { self?.ended.append(Date()) }
            c.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in c.cancel() })
        }
    }

    func start() async throws -> URL {
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<URL, Error>) in
            listener.stateUpdateHandler = { [listener] state in
                switch state {
                case .ready: done.resume(returning: URL(string: "http://127.0.0.1:\(listener.port!.rawValue)")!)
                case .failed(let e): done.resume(throwing: e)
                default: break
                }
            }
            listener.start(queue: .global())
        }
    }

    func stop() { listener.cancel(); lock.withLock { held?.cancel(); held = nil } }
}

/// The waits a line asked for, without waiting them. After `enough`, it asks for no more.
private actor Asked {
    private(set) var waits: [TimeInterval] = []
    private let enough: Int
    private let each: TimeInterval // how long each one really takes
    init(enough: Int, each: TimeInterval = 0) { self.enough = enough; self.each = each }
    func rest(_ seconds: TimeInterval) async {
        waits.append(seconds)
        try? await Task.sleep(nanoseconds: UInt64(each * 1_000_000_000))
        if waits.count >= enough { try? await Task.sleep(nanoseconds: 60_000_000_000) }
    }
}

/// What came down a line, by its kind.
private actor Heard {
    private(set) var finished = false
    func finish() { finished = true }
    private(set) var kinds: [String] = []
    func take(_ incoming: Incoming) {
        switch incoming {
        case .hello: kinds.append("hello")
        case .down: kinds.append("down")
        case .notify(_, let body, _): kinds.append(body)
        default: break
        }
    }
}

@Suite("How long a line that ended waits")
struct LineWaitTests {
    private func waits(_ wait: inout LineWait, _ times: Int, lasted: TimeInterval?, closed: Bool) -> [TimeInterval] {
        (0..<times).map { _ in wait.after(lasted: lasted, closed: closed) }
    }

    @Test("one that lasted as long as the last wait starts over from the shortest")
    func lasted() {
        var wait = LineWait()
        #expect(waits(&wait, 4, lasted: 20, closed: false) == [1, 1, 1, 1])
        // Down for a while, then one that lasts: the waits of before are not held against it.
        #expect(waits(&wait, 6, lasted: nil, closed: false) == [2, 4, 8, 15, 15, 15])
        #expect(wait.after(lasted: 15, closed: false) == 1)
    }

    @Test("one that ended early waits, more each time, with an error or without", arguments: [true, false])
    func early(closed: Bool) {
        var wait = LineWait()
        #expect(waits(&wait, 6, lasted: 0.1, closed: closed) == [1, 2, 4, 8, 15, 15])
        #expect(wait.after(lasted: 14.9, closed: closed) == 15)
    }

    @Test("one that lasted and was closed by the server is tried again at once")
    func closed() {
        var wait = LineWait()
        #expect([wait.after(lasted: 1, closed: true), wait.after(lasted: 60, closed: true)] == [0, 0])
        // The next one has to last too.
        #expect([wait.after(lasted: 0.9, closed: true), wait.after(lasted: 0.9, closed: true), wait.after(lasted: 2, closed: true)] == [1, 2, 0])
    }

    @Test("one that never said hello is no line, whatever ended it")
    func noHello() {
        var wait = LineWait()
        #expect([wait.after(lasted: nil, closed: true), wait.after(lasted: nil, closed: false), wait.after(lasted: nil, closed: true)] == [1, 2, 4])
    }

    @Test("cut short for who comes back, it still leaves a second between two tries, and the next ones go on growing")
    func cutShort() {
        var wait = LineWait()
        #expect(waits(&wait, 4, lasted: nil, closed: false) == [1, 2, 4, 8])
        #expect([0, 0.25, 1, 3_600].map { wait.cutShort(tried: $0) } == [1, 0.75, 0, 0])
        #expect(wait.after(lasted: nil, closed: false) == 15)
    }

    /// What the line waited and said, until it waited `times`.
    private func followed(_ times: Int, _ wait: LineWait = LineWait(), _ plan: @escaping @Sendable (Int) -> LinePlan) async throws -> (waits: [TimeInterval], heard: [String], tries: Int) {
        let server = try Planned(plan)
        defer { server.stop() }
        let asked = Asked(enough: times), said = Heard()
        let link = Link(origin: try await server.start(), token: "k", wait: wait, rest: { await asked.rest($0) })
        let incoming = await link.incoming()
        let reading = Task { for await i in incoming { await said.take(i) } }
        for _ in 0..<3000 where await asked.waits.count < times { try await Task.sleep(nanoseconds: 10_000_000) }
        let result = (await asked.waits, await said.kinds, server.tries.count)
        reading.cancel()
        await link.stop()
        return result
    }

    @Test("falling again and again with a good line in between, the wait does not grow")
    func falls() async throws {
        let waits = try await followed(4, LineWait(shortest: 0.2, longest: 3)) { _ in LinePlan(lasts: 1) }.waits
        #expect(waits == [0.2, 0.2, 0.2, 0.2])
    }

    @Test("a server that takes the line and ends it is tried less and less", arguments: [
        LinePlan(lasts: 0, closed: true), LinePlan(lasts: 0), LinePlan(lasts: 0, closed: true, hello: false),
        LinePlan(lasts: 1.2, closed: true, hello: false), LinePlan(lasts: 0, hello: false),
    ])
    func endsEarly(plan: LinePlan) async throws {
        let (waits, heard, _) = try await followed(6) { _ in plan }
        #expect(waits == [1, 2, 4, 8, 15, 15])
        #expect(heard.contains("down")) // the app says that it has no line meanwhile
    }

    @Test("a server that restarts once after a good line is back as soon as before")
    func restarts() async throws {
        // Closed as it stops, then not there for two attempts.
        let (waits, heard, tries) = try await followed(3, LineWait(shortest: 0.2, longest: 3)) { n in
            n == 1 ? LinePlan(lasts: 1, closed: true) : n < 4 ? LinePlan(lasts: 0, hello: false) : LinePlan(lasts: 1)
        }
        #expect(waits == [0.2, 0.4, 0.2])
        #expect(tries == 4) // the second one at once
        #expect(heard.prefix(4) == ["hello", "down", "down", "hello"])
    }

    @Test("what a key no longer taken waits stays as it was, and so does the wait after it")
    func signedOut() async throws {
        let (waits, heard, _) = try await followed(4) { n in n == 1 || n > 3 ? LinePlan(lasts: 0, hello: false) : LinePlan(lasts: 0, status: 401) }
        #expect(waits == [1, 30, 30, 2])
        #expect(heard.prefix(3) == ["down", "signed-out", "signed-out"])
    }

    /// What a call failed with (nil when it didn't).
    private func failure(_ call: Task<JSON?, Error>) async -> Link.Failure? {
        do { _ = try await call.value; return nil } catch { return error as? Link.Failure }
    }

    /// A line whose waits last until the test ends them, with its first one open. The first ends after 1 s, the others stay.
    private func held() async throws -> (server: Planned, link: Link, gate: Gate, reading: Task<Void, Never>) {
        let server = try Planned { LinePlan(lasts: $0 == 1 ? 1 : 60) }
        let gate = Gate()
        let link = Link(origin: try await server.start(), token: "k", rest: { _ in await gate.wait() })
        let incoming = await link.incoming()
        let reading = Task { for await _ in incoming {} }
        try await until { await link.quiet() < .infinity }
        return (server, link, gate, reading)
    }

    private func until(_ done: () async -> Bool) async throws {
        for _ in 0..<1000 where await !done() { try await Task.sleep(nanoseconds: 10_000_000) }
    }

    @Test("stopping during the opening delivers only a late sign-out to the old reader", arguments: [401, 200, 503])
    func stoppedOpening(_ status: Int) async throws {
        let server = try Planned { LinePlan(lasts: 30, answers: $0 > 1) }
        defer { server.stop() }
        let link = Link(origin: try await server.start(), token: "k")
        let first = await link.incoming()
        let heard = Heard()
        let reading = Task {
            for await item in first { await heard.take(item) }
            await heard.finish()
        }
        defer { reading.cancel() }
        try await until { server.waitingForHeaders }
        try #require(server.waitingForHeaders)
        await link.stop()
        let next = await link.incoming()
        let current = Heard()
        let active = Task { for await item in next { await current.take(item) } }
        defer { active.cancel() }
        server.reply(status)
        try await until { await heard.finished }
        #expect(await heard.finished)
        #expect(await heard.kinds == (status == 401 ? ["signed-out"] : []))
        try await until { await current.kinds.contains("hello") }
        #expect(await current.kinds == ["hello"])
        #expect(await link.quiet() < .infinity)
        #expect(server.tries.count == 2)
        await link.stop()
    }

    @Test("a call waiting for hello cannot leave through a new reader")
    func waitingThroughRestart() async throws {
        let server = try Planned { LinePlan(lasts: 30, answers: $0 > 1) }
        defer { server.stop() }
        let link = Link(origin: try await server.start(), token: "k", answer: 1)
        let old = await link.incoming()
        let reading = Task { for await _ in old {} }
        defer { reading.cancel() }
        try await until { server.waitingForHeaders }
        try #require(server.waitingForHeaders)
        let waiting = Task { try await link.call("snapshot") }
        try await Task.sleep(for: .milliseconds(150))
        await link.stop()
        let current = await link.incoming()
        let active = Task { for await _ in current {} }
        defer { active.cancel() }
        server.reply(503)
        try await until { await link.quiet() < .infinity }
        #expect(await link.quiet() < .infinity)
        #expect(await failure(waiting) == .offline)
        #expect(server.asked.isEmpty)
        await link.stop()
    }

    @Test("a stopped reader receives a late sign-out from a snapshot already sent")
    func stoppedSnapshot() async throws {
        let server = try Planned { _ in LinePlan(lasts: 30) }
        defer { server.stop() }
        let link = Link(origin: try await server.start(), token: "k")
        let first = await link.incoming()
        let heard = Heard()
        let reading = Task {
            for await item in first { await heard.take(item) }
            await heard.finish()
        }
        defer { reading.cancel() }
        server.delaySnapshot()
        let snapshot = Task { try await link.call("snapshot") }
        try await until { server.waitingForHeaders }
        try #require(server.waitingForHeaders)
        await link.stop()
        #expect(await failure(snapshot) == .offline)
        server.reply(401)
        try await until { await heard.finished }
        #expect(await heard.finished)
        #expect(await heard.kinds == ["hello", "signed-out"])
        #expect(server.tries.count == 1)
    }

    @Test("what was asked on a line is refused as it falls, all together, and goes on no other")
    func refusedAtTheFall() async throws {
        let (server, link, gate, reading) = try await held()
        let wiki = Task { try await link.call("wiki") }, message = Task { try await link.call("sendMessage", ["text": .string("hi")]) }
        // The wait is still on: nothing else ends these calls before a minute.
        #expect(await failure(wiki) == .offline)
        #expect(await failure(message) == .offline)
        #expect(await gate.waiting)
        await gate.open()
        try await until { await link.quiet() < .infinity }
        try await Task.sleep(nanoseconds: 300_000_000)
        #expect(server.asked.count == 2)
        #expect(server.asked.allSatisfy { $0.hasPrefix("c1 ") })
        reading.cancel()
        await link.stop()
        server.stop()
    }

    @Test("what is asked during the wait goes once, on the new line")
    func askedInTheWait() async throws {
        let (server, link, gate, reading) = try await held()
        try await until { await gate.waiting }
        #expect(await link.quiet() == .infinity)
        let wiki = Task { try await link.call("wiki") }
        // Whoever sent it checks it again, on the new line.
        #expect(await failure(Task { try await link.call("sendMessage", ["text": .string("read"), "shareFiles": .bool(true)]) }) == .gone)
        try await Task.sleep(nanoseconds: 300_000_000)
        #expect(server.asked.isEmpty)
        await gate.open()
        try await until { !server.asked.isEmpty }
        try await Task.sleep(nanoseconds: 300_000_000)
        #expect(server.asked.count == 1)
        #expect(server.asked.first?.hasPrefix("c2 ") == true)
        await link.stop()
        #expect(await failure(wiki) == .offline)
        reading.cancel()
        server.stop()
    }

    @Test("what is asked in a longer wait is refused without having gone")
    func askedInALongWait() async throws {
        let (server, link, gate, reading) = try await held()
        try await until { await gate.waiting }
        #expect(await failure(Task { try await link.call("wiki") }) == .offline)
        #expect(await gate.waiting)
        #expect(server.asked.isEmpty)
        reading.cancel()
        await link.stop()
        server.stop()
    }

    /// Asks for the state on each line, as the app does, of a server that no longer has the lines a request names.
    private func asking(_ times: Int, late: TimeInterval = 0, _ plan: @escaping @Sendable (Int) -> LinePlan) async throws -> (waits: [TimeInterval], tries: Int) {
        let server = try Planned(plan)
        defer { server.stop() }
        server.disowns(after: late)
        let asked = Asked(enough: times, each: late * 3)
        let link = Link(origin: try await server.start(), token: "k", rest: { await asked.rest($0) })
        let incoming = await link.incoming()
        let reading = Task { for await i in incoming { if case .hello = i { Task { try? await link.call("snapshot") } } } }
        try await until { await asked.waits.count >= times }
        let result = (await asked.waits, server.tries.count)
        reading.cancel()
        await link.stop()
        return result
    }

    @Test("a server that says each new line is gone is tried less and less too")
    func disowned() async throws {
        let (waits, tries) = try await asking(5) { _ in LinePlan(lasts: 60) }
        #expect(waits == [1, 2, 4, 8, 15])
        #expect(tries == 5)
    }

    @Test("a request told late that its line is gone does not cut the wait short")
    func disownedLate() async throws {
        let (waits, tries) = try await asking(5, late: 0.2) { _ in LinePlan(lasts: 0.05) }
        #expect(waits == [1, 2, 4, 8, 15])
        #expect(tries == 5) // one wait for each line, and not another when its answer came
    }

    @Test("a request told late that its line is gone leaves the next line alone")
    func disownedAfterTheNext() async throws {
        let server = try Planned { $0 == 1 ? LinePlan(lasts: 1.5, closed: true) : LinePlan(lasts: 60) }
        defer { server.stop() }
        server.disowns(after: 1)
        let asked = Asked(enough: 1)
        let link = Link(origin: try await server.start(), token: "k", rest: { await asked.rest($0) })
        let incoming = await link.incoming()
        let reading = Task { for await _ in incoming {} }
        try await until { await link.quiet() < .infinity }
        try await Task.sleep(nanoseconds: 1_100_000_000)
        #expect(await failure(Task { try await link.call("wiki") }) == .offline)
        try await Task.sleep(nanoseconds: 1_500_000_000)
        #expect(server.tries.count == 2)
        #expect(await asked.waits.isEmpty)
        #expect(server.asked.count == 1)
        reading.cancel()
        await link.stop()
    }

    @Test("a good line the server no longer has is opened again at once, and so is one when the app comes back")
    func disownedGood() async throws {
        let server = try Planned { _ in LinePlan(lasts: 60) }
        defer { server.stop() }
        let asked = Asked(enough: 1)
        let link = Link(origin: try await server.start(), token: "k", rest: { await asked.rest($0) })
        let incoming = await link.incoming()
        let reading = Task { for await _ in incoming {} }
        try await until { await link.quiet() < .infinity }
        try await Task.sleep(nanoseconds: 1_100_000_000)
        server.disowns(1)
        let wiki = Task { try await link.call("wiki") }
        try await until { server.asked.count == 2 }
        #expect(server.asked.map { $0.prefix(3) } == ["c1 ", "c2 "])
        await link.reconnect()
        try await until { server.tries.count == 3 }
        #expect(server.tries.count == 3)
        #expect(await asked.waits.isEmpty)
        #expect(await failure(wiki) == .offline)
        reading.cancel()
        await link.stop()
    }

    @Test("a line that is changed for another opens at once, and the wait starts over")
    func changed() async throws {
        let server = try Planned { _ in LinePlan(lasts: 0, hello: false) }
        defer { server.stop() }
        let asked = Asked(enough: 3)
        let link = Link(origin: try await server.start(), token: "k", rest: { await asked.rest($0) })
        let incoming = await link.incoming()
        let reading = Task { for await _ in incoming {} }
        try await until { await asked.waits.count == 3 }
        #expect(server.tries.count == 3)
        await link.reconnect()
        try await until { await asked.waits.count == 4 }
        #expect(await asked.waits == [1, 2, 4, 1])
        #expect(server.tries.count == 4)
        reading.cancel()
        await link.stop()
    }

    @Test("a computer at home that does not answer is said after ten seconds, while the attempt goes on")
    func atHome() async throws {
        let server = try Planned { _ in LinePlan(lasts: 60, answers: false) }
        defer { server.stop() }
        let link = Link(origin: try await server.start(), token: "k", pin: String(repeating: "A", count: 43))
        let started = ContinuousClock.now
        for await incoming in await link.incoming() { if case .down = incoming { break } }
        let took = started.duration(to: .now)
        #expect(took >= .seconds(10))
        #expect(took < .seconds(14)) // the attempt itself is given up after 15
        #expect(server.tries.count == 1)
        await link.stop()
    }
}

@Suite("The person comes back to the app, or the network does")
struct ComesBackTests {
    private static let down = LinePlan(lasts: 0, hello: false), silent = LinePlan(lasts: 60, answers: false), good = LinePlan(lasts: 60)

    /// A line to a server that goes as planned, what came down it, and how long it waited each time.
    private struct Phone {
        let server: Planned, link: Link, said = Heard(), reading: Task<Void, Never>

        /// `waited`: nil for waits that really take their time.
        init(pin: String? = nil, waited: Asked? = nil, _ plan: @escaping @Sendable (Int) -> LinePlan) async throws {
            server = try Planned(plan)
            let origin = try await server.start()
            if let waited { link = Link(origin: origin, token: "k", pin: pin, rest: { await waited.rest($0) }) } else { link = Link(origin: origin, token: "k", pin: pin) }
            let incoming = await link.incoming(), said = said
            reading = Task { for await i in incoming { await said.take(i) } }
        }

        func leave() async {
            reading.cancel()
            await link.stop()
            server.stop()
        }
    }

    private func until(_ done: () async -> Bool) async throws {
        for _ in 0..<1500 where await !done() { try await Task.sleep(nanoseconds: 10_000_000) }
    }

    private func pass(_ seconds: TimeInterval) async throws { try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) }

    @Test("with no line, the next try goes at once, also to a computer at home", arguments: [nil, String(repeating: "A", count: 43)])
    func atOnce(pin: String?) async throws {
        let waited = Asked(enough: 4)
        let phone = try await Phone(pin: pin, waited: waited) { $0 < 5 ? Self.down : Self.good }
        try await until { await waited.waits.count == 4 }
        try await pass(1.1)
        #expect(phone.server.tries.count == 4)
        let back = Date()
        #expect(await !phone.link.comeBack(away: 6)) // the state comes with the line
        try await until { await phone.said.kinds.last == "hello" }
        #expect(phone.server.tries.count == 5)
        #expect(try #require(phone.server.tries.last).timeIntervalSince(back) < 1) // of a wait of 8 s
        #expect(await phone.said.kinds == ["down", "down", "down", "down", "hello"])
        await phone.leave()
    }

    @Test("a try that fails then waits as long as it would have")
    func goesOnGrowing() async throws {
        let waited = Asked(enough: 3)
        let phone = try await Phone(waited: waited) { _ in Self.down }
        for tries in 3...5 {
            try await until { await waited.waits.count == tries }
            try await pass(1.1)
            _ = await phone.link.comeBack(away: 6)
        }
        try await until { await waited.waits.count == 6 }
        #expect(await waited.waits == [1, 2, 4, 8, 15, 15])
        #expect(phone.server.tries.count == 6)
        await phone.leave()
    }

    @Test("again and again with the server down, one try each time, a second apart")
    func aSecondApart() async throws {
        let phone = try await Phone { _ in Self.down }
        try await until { phone.server.tries.count == 3 } // the wait is of 4 s
        for _ in 0..<25 {
            _ = await phone.link.comeBack(away: 0.2)
            try await pass(0.1)
        }
        let tries = phone.server.tries
        let gaps = zip(tries, tries.dropFirst()).map { $1.timeIntervalSince($0) }
        #expect(tries.count > 4)
        #expect(gaps.allSatisfy { $0 > 0.9 })
        await phone.leave()
    }

    @Test("several times in a row, one line")
    func oneLine() async throws {
        let waited = Asked(enough: 3)
        let phone = try await Phone(waited: waited) { $0 < 4 ? Self.down : Self.good }
        try await until { await waited.waits.count == 3 }
        try await pass(1.1)
        let link = phone.link
        await withTaskGroup(of: Void.self) { group in
            for away in [6, 6, 3_600] { group.addTask { _ = await link.comeBack(away: TimeInterval(away)) } }
        }
        try await until { await phone.said.kinds.last == "hello" }
        try await pass(0.5)
        #expect(phone.server.tries.count == 4)
        #expect(await phone.said.kinds.filter { $0 == "hello" }.count == 1)
        await phone.leave()
    }

    @Test("when the app was never out of sight, nothing is hurried")
    func neverAway() async throws {
        let waited = Asked(enough: 3)
        let phone = try await Phone(waited: waited) { _ in Self.down }
        try await until { await waited.waits.count == 3 }
        try await pass(1.1)
        for _ in 0..<20 { #expect(await !phone.link.comeBack(away: nil)) }
        try await pass(0.5)
        #expect(phone.server.tries.count == 3)
        await phone.leave()
    }

    @Test("a try on its way is left alone, and one that the system froze is made again at once")
    func frozen() async throws {
        let phone = try await Phone { $0 == 1 ? Self.silent : Self.good }
        try await until { phone.server.tries.count == 1 }
        _ = await phone.link.comeBack(away: 3_600) // it began just now
        try await pass(5.2)
        _ = await phone.link.comeBack(away: nil)
        _ = await phone.link.comeBack(away: 4) // frozen for four seconds at most
        try await pass(0.5)
        #expect(phone.server.tries.count == 1)
        _ = await phone.link.comeBack(away: 3_600)
        try await until { await phone.said.kinds.last == "hello" }
        #expect(phone.server.tries.count == 2)
        #expect(await phone.said.kinds == ["hello"]) // and nothing said that there was no connection
        await phone.leave()
    }

    @Test("a key that the server refused waits its thirty seconds")
    func refused() async throws {
        let waited = Asked(enough: 1)
        let phone = try await Phone(waited: waited) { _ in LinePlan(lasts: 0, status: 401) }
        try await until { await waited.waits.count == 1 }
        try await pass(1.1)
        for away in [6, 3_600] { #expect(await !phone.link.comeBack(away: TimeInterval(away))) }
        try await pass(0.5)
        #expect(phone.server.tries.count == 1)
        #expect(await waited.waits == [30])
        await phone.leave()
    }

    @Test("the network comes back in a wait, and the next try goes at once, also to a computer at home", arguments: [nil, String(repeating: "A", count: 43)])
    func networkBack(pin: String?) async throws {
        let waited = Asked(enough: 4)
        let phone = try await Phone(pin: pin, waited: waited) { $0 < 5 ? Self.down : Self.good }
        for now in ["en0", nil] { await phone.link.network(now) }
        try await until { await waited.waits.count == 4 }
        try await pass(1.1)
        #expect(phone.server.tries.count == 4)
        let back = Date()
        await phone.link.network("en0")
        try await until { await phone.said.kinds.last == "hello" }
        #expect(phone.server.tries.count == 5)
        #expect(try #require(phone.server.tries.last).timeIntervalSince(back) < 1) // of a wait of 8 s
        #expect(await phone.said.kinds == ["down", "down", "down", "down", "hello"])
        await phone.leave()
    }

    @Test("another network in place of the one there was counts too; the same one said again, or one that goes, does not")
    func anotherNetwork() async throws {
        let waited = Asked(enough: 3)
        let phone = try await Phone(waited: waited) { _ in Self.down }
        await phone.link.network("en0")
        try await until { await waited.waits.count == 3 }
        try await pass(1.1)
        await phone.link.network("en0")
        try await pass(0.3)
        #expect(phone.server.tries.count == 3)
        await phone.link.network("pdp_ip0")
        try await until { await waited.waits.count == 4 }
        #expect(phone.server.tries.count == 4)
        try await pass(1.1)
        await phone.link.network(nil)
        try await pass(0.3)
        #expect(phone.server.tries.count == 4)
        #expect(await waited.waits == [1, 2, 4, 8]) // no wait started over
        await phone.leave()
    }

    @Test("a network that comes and goes is one try at a time, a second apart")
    func comesAndGoes() async throws {
        let phone = try await Phone { _ in Self.down }
        try await until { phone.server.tries.count == 3 } // the wait is of 4 s
        for i in 0..<25 {
            await phone.link.network(i % 2 == 0 ? "en0" : nil)
            try await pass(0.1)
        }
        let tries = phone.server.tries
        let gaps = zip(tries, tries.dropFirst()).map { $1.timeIntervalSince($0) }
        #expect(tries.count > 4)
        #expect(gaps.allSatisfy { $0 > 0.9 })
        await phone.leave()
    }

    @Test("a network that comes several times in a row opens one line, and leaves it alone once it is open")
    func networkOneLine() async throws {
        let waited = Asked(enough: 3)
        let phone = try await Phone(waited: waited) { $0 < 4 ? Self.down : Self.good }
        try await until { await waited.waits.count == 3 }
        try await pass(1.1)
        for now in ["en0", nil, "en0", "pdp_ip0", "en0"] { await phone.link.network(now) }
        try await until { await phone.said.kinds.last == "hello" }
        for now in [nil, "en0", "pdp_ip0"] { await phone.link.network(now) }
        try await pass(0.5)
        #expect(phone.server.tries.count == 4)
        #expect(await phone.said.kinds == ["down", "down", "down", "hello"])
        #expect(await phone.link.quiet() < 60) // the line is still there
        await phone.leave()
    }

    @Test("a try on its way is left alone when the network comes")
    func networkInATry() async throws {
        let phone = try await Phone { _ in Self.silent }
        try await until { phone.server.tries.count == 1 }
        try await pass(1.1)
        for now in ["en0", nil, "en0", "pdp_ip0"] { await phone.link.network(now) }
        try await pass(0.5)
        #expect(phone.server.tries.count == 1)
        #expect(await phone.said.kinds == [])
        await phone.leave()
    }

    @Test("a key that the server refused waits its thirty seconds, whatever the network does")
    func networkRefused() async throws {
        let waited = Asked(enough: 1)
        let phone = try await Phone(waited: waited) { _ in LinePlan(lasts: 0, status: 401) }
        try await until { await waited.waits.count == 1 }
        try await pass(1.1)
        for now in ["en0", nil, "en0"] { await phone.link.network(now) }
        try await pass(0.5)
        #expect(phone.server.tries.count == 1)
        #expect(await waited.waits == [30])
        await phone.leave()
    }

    @Test("stopped in a wait, a line opens no other, whatever is said to it late")
    func stopped() async throws {
        let waited = Asked(enough: 3)
        let phone = try await Phone(waited: waited) { _ in Self.down }
        try await until { await waited.waits.count == 3 }
        try await pass(1.1)
        await phone.link.stop()
        #expect(await !phone.link.comeBack(away: 6))
        await phone.link.reconnect()
        await phone.link.network("en0")
        try await pass(0.5)
        #expect(phone.server.tries.count == 3)
        await phone.leave()
    }

    @Test("an answer about a line that was changed for another meanwhile is no sign to open one more")
    func lateLook() async throws {
        let phone = try await Phone { _ in Self.good }
        try await until { await phone.link.quiet() < .infinity }
        phone.server.disowns(2, after: 0.5)
        #expect(await !phone.link.viewing("c1", timeout: 5))
        let link = phone.link
        let look = Task { await link.viewing("c1", timeout: 5) }
        try await until { phone.server.asked.count == 2 }
        await link.reconnect()
        #expect(await look.value)
        await phone.leave()
    }

    @Test("with a line, the state is asked for on it, unless it is likely dead")
    func withALine() async throws {
        let phone = try await Phone { _ in Self.good }
        try await until { await phone.link.quiet() < .infinity }
        for away in [nil, 0.5, 5] { #expect(await phone.link.comeBack(away: away)) }
        #expect(phone.server.tries.count == 1)
        #expect(await !phone.link.comeBack(away: 5.1))
        try await until { phone.server.tries.count == 2 }
        #expect(phone.server.tries.count == 2)
        await phone.leave()
        #expect(await !phone.link.comeBack(away: 3_600)) // no one reads it any more
    }
}

/// A wait that lasts until the test opens it, or the line stops.
private actor Gate {
    private(set) var waiting = false
    private var opened = false
    func open() { opened = true }
    func wait() async {
        waiting = true
        defer { waiting = false }
        while !opened, !Task.isCancelled { try? await Task.sleep(nanoseconds: 10_000_000) }
    }
}
