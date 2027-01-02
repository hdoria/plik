import Foundation

/// The line to a Tucano on a server, as its own page talks to it (src/server): the core's events
/// come down GET /events, requests go up POST /rpc?c=<connection>, their answers come down the
/// stream. Signed in with the server's cookie. A line that goes quiet (the phone slept, the network
/// changed) is noticed by the beat the server sends every 25 s, and opened again.
public actor Link {
    /// `code`: which refusal it is, when the app does something about it.
    public enum Failure: Error, Equatable { case offline, refused(String, code: String? = nil), timeout, signedOut, gone }

    /// What goes on while there is no line. `refused`: the wait of a key the server no longer takes.
    private enum Doing { case opening, waiting, refused }

    public nonisolated let origin: URL
    private let token: String
    private let home: Bool // a computer at home (pinned): reached on its Wi-Fi only, or not at all
    let session: URLSession
    private let shown: URLSession // for the files on screen
    private let carrying: URLSession // for the ones the person sends or saves, which may take long: they hold no picture back
    private var client: String?
    private var seq = 0
    private var waiting: [Int: CheckedContinuation<JSON?, Error>] = [:]
    private var stream: Task<Void, Never>?
    private var heard = Date()
    private var helloAt: ContinuousClock.Instant? // since when this line is good; nil: it said no hello yet
    private var doing = Doing.opening
    private var triedAt = ContinuousClock.now // when the last try began
    private var onNetwork: String? // which network the phone was last said to be on; nil: none
    private var movedAt = Date.distantPast // a piece of a large answer came down: whatever else is asked comes behind it
    private var waitedAt = Date.distantPast // the server said that this line's snapshot waits its turn there
    // A visit owns its own reader, including the bounded requests still awaiting
    // headers when the screen leaves. A new reader never inherits their answers.
    private final class Reader {
        let id = UUID()
        let events: AsyncStream<Incoming>.Continuation
        var opening: Int?
        var posts = 0
        var stopped = false
        init(_ events: AsyncStream<Incoming>.Continuation) { self.events = events }

        func finishIfStopped(signedOut: Bool = false) {
            guard stopped else { return }
            if signedOut { events.yield(.notify(title: "", body: "signed-out", conversationId: nil)) }
            if signedOut || (opening == nil && posts == 0) { events.finish() }
        }
    }
    private var reader: Reader?
    private var continuation: AsyncStream<Incoming>.Continuation? { reader?.events }
    private var generation = 0 // which run() is the current one: an old one, cancelled, leaves the state alone
    private var snapshots: Set<Int> = [] // requests for a snapshot, whose answer is marked in the stream (.synced)
    private var served: Served? // what the server answers, by the last state this line brought; nil: none came yet

    /// pin: the certificate's fingerprint, for a computer at home (Pin); nil for a server with a real certificate.
    public init(origin: URL, token: String, pin: String? = nil, opening: TimeInterval = Link.OPENING, answer: TimeInterval = Link.ANSWER,
                wait: LineWait = LineWait(), rest: @escaping @Sendable (TimeInterval) async -> Void = { try? await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) }) {
        self.origin = origin
        patience = answer
        self.opening = opening
        self.wait = wait
        self.rest = rest
        self.token = token
        home = pin != nil
        let config = URLSessionConfiguration.default
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = 3600 // the stream stays open; requests have their own timeout below
        // A computer at home isn't waited for: away from its Wi-Fi (or with the local network
        // refused) the request would sit there, and the app would say "connecting" for good.
        config.waitsForConnectivity = pin == nil
        session = URLSession(configuration: config, delegate: Pinned(pin), delegateQueue: nil)
        // Whoever asked for one of these is told that there is no way, and asks again. On a session that waits for one, the
        // system says nothing until there is, and a request's own timeout doesn't count.
        config.waitsForConnectivity = false
        shown = URLSession(configuration: config, delegate: Pinned(pin), delegateQueue: nil)
        carrying = URLSession(configuration: config, delegate: Pinned(pin), delegateQueue: nil)
    }

    /// Everything that comes down, for as long as it's read. Reconnects on its own.
    public func incoming() -> AsyncStream<Incoming> {
        if stream != nil { stop() }
        let (s, c) = AsyncStream<Incoming>.makeStream(bufferingPolicy: .unbounded)
        let visit = Reader(c)
        reader = visit
        generation += 1
        wait.startOver()
        let g = generation
        stream = Task { await self.run(g) }
        let owner = visit.id
        c.onTermination = { [weak self] reason in
            if case .cancelled = reason { Task { await self?.stopReader(owner) } }
        }
        return s
    }

    private func stopReader(_ owner: UUID) {
        if reader?.id == owner { stop() }
    }

    /// Opens the line again now, on the same stream: when the app comes back after a while, the
    /// line it had is likely dead, and waiting for the watchdog leaves a minute of stale screens.
    public func reconnect() {
        wait.startOver()
        openAgain(after: 0)
    }

    /// The person came back to the app, and what it has may be old. True: the line is good, and the state can be asked for on
    /// it. False: the state comes with the next line. `away`: for how long the app was out of sight, in seconds; nil when it
    /// never was (the Control Center or a system alert over it), and then nothing is hurried.
    ///
    /// A try that is on its way is left alone, unless the system may have frozen it: the time it spent with the app out of
    /// sight is at most its own age. A wait is cut short, but not the one of a key that the server refused: it did answer.
    public func comeBack(away: TimeInterval?) -> Bool {
        guard continuation != nil else { return false }
        if client != nil {
            if !Self.stale(away: away ?? 0, quiet: quiet()) { return true }
            reconnect()
            return false
        }
        guard let away else { return false }
        switch doing {
        case .waiting: hurry()
        case .opening: if Self.stale(away: min(away, tried()), quiet: 0) { openAgain(after: 0) }
        case .refused: break
        }
        return false
    }

    /// Which network the phone is on now, as the system says it; nil: none. One that came back, or another one, cuts a wait
    /// short, as the person coming back to the app does. Nothing else is touched. A try on its way may be going by this very
    /// network, and an open line that lost its own falls by itself. The server that refused the key did answer.
    public func network(_ now: String?) {
        let back = now != nil && now != onNetwork
        onNetwork = now
        if back, doing == .waiting { hurry() }
    }

    /// Cuts the wait there is short.
    private func hurry() { openAgain(after: wait.cutShort(tried: tried())) }

    /// How long ago the last try began, in seconds.
    private func tried() -> TimeInterval { triedAt.duration(to: .now) / .seconds(1) }

    /// The server no longer has the line that a request named (410): a new one, after the wait of any line that ended. The
    /// answer may come late, when that line has ended already and another is on its way.
    private func gone(_ named: String) {
        if client == named { openAgain(after: wait.after(lasted: lasted(), closed: true)) }
    }

    private func openAgain(after pause: TimeInterval) {
        guard let stream else { return } // stopped: what comes late opens no line
        stream.cancel()
        if pause > 0 { continuation?.yield(.down) }
        doing = pause > 0 ? .waiting : .opening
        client = nil
        // The connections it kept may be as dead as the line (the phone slept, the network or a VPN
        // changed under them): the new line opens on a new one, not on one that never answers.
        session.flush {}
        shown.flush {}
        carrying.flush {}
        failAll(.offline)
        generation += 1
        let g = generation
        self.stream = Task { await self.run(g, after: pause) }
    }

    /// How long since the server last said anything on the line.
    public func quiet() -> TimeInterval { client == nil ? .infinity : Date().timeIntervalSince(heard) }

    /// The conversation this phone has open (or nil): the server keeps it read and its
    /// notifications quiet, as for its own page. False when the server didn't take it: it no longer
    /// has this line (410), or didn't answer in time. Coming back to the app, that is the sign to
    /// open a new line now instead of waiting for the watchdog. An answer about a line that ended
    /// meanwhile is no such sign: another is on its way, or here. It goes on the line's own session: by a connection of
    /// another one, the server would answer for a line that is dead to this phone.
    @discardableResult
    public func viewing(_ conversationId: String?, timeout: TimeInterval = 20) async -> Bool {
        guard let client, var c = URLComponents(string: "viewing") else { return false }
        c.queryItems = [URLQueryItem(name: "c", value: client)]
        guard let url = c.url(relativeTo: origin.appendingPathComponent("")) else { return false }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("tucano=\(token)", forHTTPHeaderField: "Cookie")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONEncoder().encode(["conversationId": conversationId.map(JSON.string) ?? .null])
        req.timeoutInterval = timeout
        let said = try? await answer(to: req)
        return (said?.1 as? HTTPURLResponse)?.statusCode == 204 || self.client != client
    }

    public func stop() {
        if reader?.opening != generation {
            stream?.cancel()
            reader?.opening = nil
        }
        reader?.stopped = true
        reader?.finishIfStopped()
        reader = nil
        stream = nil
        generation += 1
        client = nil
        failAll(.offline)
    }

    /// How long this line has been good for, in seconds; nil: it said no hello.
    private func lasted() -> TimeInterval? { helloAt.map { $0.duration(to: .now) / .seconds(1) } }

    private func run(_ g: Int, after first: TimeInterval = 0) async {
        if first > 0 { await rest(first) }
        while !Task.isCancelled && g == generation {
            // A computer at home that hasn't answered in a few seconds is out of reach (another
            // Wi-Fi, asleep): said, so the app shows it, while this attempt goes on.
            let slow = home ? Task { [weak self] in
                try? await Task.sleep(nanoseconds: 10_000_000_000)
                if !Task.isCancelled { await self?.stillConnecting(g) }
            } : nil
            helloAt = nil
            doing = .opening
            triedAt = .now
            guard let visit = reader else { return }
            visit.opening = g
            var signedOut = false, closed = false
            do { try await listen(g); closed = true } catch Failure.signedOut { signedOut = true } catch {}
            slow?.cancel()
            if visit.opening == g {
                visit.opening = nil
                visit.finishIfStopped(signedOut: signedOut)
            }
            guard g == generation else { return }
            let pause = signedOut ? 30 : wait.after(lasted: lasted(), closed: closed)
            // Said, so the app stops showing "connecting" to a server it can't reach.
            if signedOut { continuation?.yield(.notify(title: "", body: "signed-out", conversationId: nil)) } else if pause > 0 { continuation?.yield(.down) }
            // Before the wait: no answer comes down a line that ended, and nothing goes on it any more.
            client = nil
            doing = signedOut ? .refused : .waiting
            failAll(.offline)
            if pause > 0 { await rest(pause) }
        }
    }

    private func stillConnecting(_ g: Int) {
        if generation == g, client == nil { continuation?.yield(.down) }
    }

    private func listen(_ g: Int) async throws {
        var req = URLRequest(url: origin.appendingPathComponent("events"))
        req.setValue("tucano=\(token)", forHTTPHeaderField: "Cookie")
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        // A line that gets nothing gives up in under a minute, not an hour: the server beats every
        // 25 s, so a line that's open never goes this long without a word.
        req.timeoutInterval = 45
        let (bytes, response) = try await opening(req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 { bytes.task.cancel(); throw Failure.signedOut }
        guard g == generation else { bytes.task.cancel(); return }
        reader?.opening = nil
        guard status == 200 else { throw Failure.offline }
        heard = Date()
        let watchdog = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 10_000_000_000)
                guard let self, await self.quietFor() > 60 else { continue }
                bytes.task.cancel() // the line died without closing: open it again
                return
            }
        }
        defer { watchdog.cancel() }
        var parser = SSEParser()
        var line = Data()
        for try await byte in bytes {
            if byte != 0x0A {
                line.append(byte)
                // A large answer is one line, which can take minutes on a slow connection: its pieces
                // say the line is alive, and that what was asked is on its way.
                if line.count % Self.LARGE == 0 { heard = Date(); movedAt = heard }
                continue
            }
            if line.last == 0x0D { line.removeLast() }
            let text = String(decoding: line, as: UTF8.self)
            line.removeAll(keepingCapacity: true)
            guard let (event, data) = parser.feed(text) else { continue }
            guard g == generation else { return }
            heard = Date()
            if event == "wait" { waitedAt = heard }
            guard let incoming = Incoming.parse(event: event, data: data) else { continue }
            switch incoming {
            case .hello(let id):
                client = id
                helloAt = .now
                served = nil // it may be another version by now
            case .response(let id, let result, let error, let code):
                if let c = waiting.removeValue(forKey: id) { error.map { c.resume(throwing: Failure.refused($0, code: code)) } ?? c.resume(returning: result) }
                if snapshots.remove(id) != nil {
                    if error == nil { served = Served(snapshot: result) }
                    continuation?.yield(.synced)
                }
                continue
            default: break
            }
            continuation?.yield(incoming)
        }
    }

    /// The line's answer, or nothing after OPENING seconds: an attempt on a path that swallows it
    /// (a VPN still waking, a network that just changed) is dropped and made again, instead of
    /// being waited on while the app shows what it had.
    private func opening(_ req: URLRequest) async throws -> (URLSession.AsyncBytes, URLResponse) {
        guard let opened = try await Self.within(opening, { [session] in try await session.bytes(for: req) }) else { throw Failure.offline }
        return opened
    }

    /// The answer to a request on the line's session, in the request's own time. On a session that waits for a way to the
    /// server the system doesn't count it, and one that takes the request and says nothing would be waited on for good.
    func answer(to req: URLRequest) async throws -> (Data, URLResponse) {
        guard let said = try await Self.within(req.timeoutInterval, { [session] in try await session.data(for: req) }) else { throw Failure.timeout }
        return said
    }

    /// What `work` brings, or nil after so many seconds, when it is given up.
    private static func within<T: Sendable>(_ seconds: TimeInterval, _ work: @escaping @Sendable () async throws -> T) async throws -> T? {
        try await withThrowingTaskGroup(of: T?.self) { group in
            group.addTask { try await work() }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                return nil
            }
            defer { group.cancelAll() }
            return try await group.next() ?? nil
        }
    }
    public static let OPENING: TimeInterval = 15
    private let opening: TimeInterval
    private var wait: LineWait
    private let rest: @Sendable (TimeInterval) async -> Void // waits this many seconds: the tests have their own
    /// How long a call waits for its answer while nothing says it is on its way.
    public static let ANSWER: TimeInterval = 60
    private let patience: TimeInterval
    /// The same for a call that takes the server longer. A draft may wait for its turn behind every
    /// other answer of a subscription (waitLimit in src/core/ai/call-time.ts), then for its own time.
    private static let LONGER: [String: TimeInterval] = ["draftAgent": 600]
    private static let LARGE = 16 * 1024

    /// Coming back to the app: whether the line it had is taken for dead without asking. Away for
    /// more than a moment, the system froze it; quiet for longer than the server's beat (25 s), it
    /// is dead already.
    public static func stale(away: TimeInterval, quiet: TimeInterval) -> Bool { away > 5 || quiet > 25 }

    private func quietFor() -> TimeInterval { Date().timeIntervalSince(heard) }

    private func failAll(_ failure: Failure) {
        let all = waiting
        waiting = [:]
        snapshots = []
        for c in all.values { c.resume(throwing: failure) }
    }

    /// A method of the core (src/shared/rpc.ts Api), its answer as JSON.
    @discardableResult
    public func call(_ method: String, _ params: [String: JSON] = [:]) async throws -> JSON? {
        let owner = reader?.id
        do { return try await post(method, params, owner: owner) } catch Failure.gone {
            // Files a person let some agents have wait for the new line's state, which says who the message calls now:
            // whoever sent it checks it again.
            if params["shareFiles"] == .bool(true) { throw Failure.gone }
            // The line it named was gone (the app slept): it never reached the core, so once more
            // on the new line is safe.
            do { return try await post(method, params, owner: owner) } catch Failure.gone { throw Failure.offline }
        }
    }

    private func post(_ method: String, _ params: [String: JSON], owner: UUID?) async throws -> JSON? {
        // Files a person let some agents have go only on the line whose state said who the message calls.
        if client == nil, params["shareFiles"] == .bool(true) { throw Failure.gone }
        for _ in 0..<50 where client == nil && (owner == nil || owner == reader?.id) {
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        guard let client, owner == nil || owner == reader?.id else { throw Failure.offline }
        // Not answered on this server: said here, without asking, as on the page (rpc.ts). Its state always is.
        if method != "snapshot", served?.all([method]) == false { throw Failure.refused(String(localized: "Isso ainda não está disponível neste servidor.", bundle: Words.bundle)) }
        seq += 1
        let id = seq
        var req = URLRequest(url: URL(string: "rpc?c=\(client)", relativeTo: origin.appendingPathComponent(""))!)
        req.httpMethod = "POST"
        req.setValue("tucano=\(token)", forHTTPHeaderField: "Cookie")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(Request(id: id, method: method, params: params.isEmpty ? nil : .object(params)))
        req.timeoutInterval = 30
        if method == "snapshot" { snapshots.insert(id) }
        return try await withCheckedThrowingContinuation { c in
            waiting[id] = c
            let visit = reader
            visit?.posts += 1
            let post = Task {
                defer {
                    visit?.posts -= 1
                    visit?.finishIfStopped()
                }
                do {
                    guard visit?.stopped != true else { return }
                    let (_, response) = try await answer(to: req)
                    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                    if visit?.stopped == true {
                        visit?.finishIfStopped(signedOut: status == 401)
                        return
                    }
                    // 410: the line this request named is gone (the app slept): open a new one.
                    if status == 410 { self.answer(id, .failure(Failure.gone)); self.gone(client); return }
                    if status != 204 && status != 200 { self.answer(id, .failure(status == 401 ? Failure.signedOut : Failure.offline)) }
                } catch { self.answer(id, .failure(Failure.offline)) }
            }
            let asked = Date(), patience = Self.LONGER[method] ?? self.patience
            Task {
                while true {
                    guard self.waiting[id] != nil else { return } // answered, or its line ended
                    let last = max(asked, self.movedAt, method == "snapshot" ? self.waitedAt : asked)
                    let left = patience - Date().timeIntervalSince(last)
                    if left <= 0 { break }
                    try? await Task.sleep(nanoseconds: UInt64(left * 1_000_000_000))
                }
                post.cancel() // not left to land later, after the person was told it didn't
                self.snapshots.remove(id)
                self.answer(id, .failure(Failure.timeout))
            }
        }
    }

    public func call<T: Decodable>(_ method: String, _ params: [String: JSON] = [:], as type: T.Type) async throws -> T {
        guard let json = try await call(method, params) else { throw Failure.refused(String(localized: "vazio", bundle: Words.bundle, comment: "the server answered nothing")) }
        return try json.decode(T.self)
    }

    /// A file of the server's (an artifact, a cited file), signed in with the cookie. `offline`: the network lost it, or the
    /// server couldn't give it just now, and asked for again it may come. Any other failure is the server's no.
    public func fetch(_ path: String) async throws -> Data {
        guard let url = URL(string: path, relativeTo: origin.appendingPathComponent("")) else { throw Failure.offline }
        var req = URLRequest(url: url)
        req.setValue("tucano=\(token)", forHTTPHeaderField: "Cookie")
        req.timeoutInterval = opening // in which nothing of it comes, however long the whole of it takes
        let data: Data, response: URLResponse
        do { (data, response) = try await shown.data(for: req) } catch { throw Failure.offline }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 200 { return data }
        if status == 401 { throw Failure.signedOut }
        throw status >= 500 || Self.PASSING.contains(status) ? Failure.offline : Failure.refused("HTTP \(status)", code: String(status))
    }
    /// Refusals that end by themselves, as the server's own mistakes do.
    private static let PASSING: Set = [408, 425, 429]

    /// An open file asked for again, to be saved: what the app keeps of it doesn't say who may read it now. The sign-in
    /// goes to this address, and to none that a redirect points to. One that didn't come whole leaves nothing. `timeout`: in
    /// which nothing of it comes, however long the whole of it takes.
    public func bring(_ file: OpenFile, in folder: URL = ExportFile.folder, timeout: TimeInterval = 60) async throws(NotSaved) -> URL {
        guard let url = URL(string: file.path, relativeTo: origin.appendingPathComponent("")) else { throw .failed }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        req.setValue("tucano=\(token)", forHTTPHeaderField: "Cookie")
        let came: URL, response: URLResponse
        do { (came, response) = try await carrying.download(for: req, delegate: StaysPut()) } catch { throw .offline }
        defer { try? FileManager.default.removeItem(at: came) }
        if let no = NotSaved(status: (response as? HTTPURLResponse)?.statusCode ?? 0) { throw no }
        do { return try ExportFile.keep(came, as: file.name, in: folder) } catch { throw .failed }
    }

    func finishing(_ back: SignInReturn, language: String) -> URLRequest? { Self.finishing(back, at: origin, token: token, language: language) }

    /// A file up to the server (POST /upload): for a message it lands in ~/Enviados, where the
    /// agents find it. Returns where it landed. `timeout`: in which nothing of it moves, however long the whole of it takes.
    /// It isn't sent again by itself: the server may have it, and only its answer got lost.
    public func upload(_ data: Data, name: String, forMessage: Bool, timeout: TimeInterval = Link.SENDING) async throws -> String {
        try await upload(.bytes(data), name: name, forMessage: forMessage, timeout: timeout)
    }

    public func upload(file: URL, forMessage: Bool, timeout: TimeInterval = Link.SENDING) async throws -> String {
        try await upload(.file(file), name: file.lastPathComponent, forMessage: forMessage, timeout: timeout)
    }

    /// How long a file on its way up may stand still.
    public static let SENDING: TimeInterval = 600
    private enum Upload { case bytes(Data), file(URL) }
    private func upload(_ source: Upload, name: String, forMessage: Bool, timeout: TimeInterval) async throws -> String {
        var c = URLComponents(string: "upload")!
        c.queryItems = [URLQueryItem(name: "name", value: name)] + (forMessage ? [URLQueryItem(name: "for", value: "message")] : [])
        guard let url = c.url(relativeTo: origin.appendingPathComponent("")) else { throw Failure.offline }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("tucano=\(token)", forHTTPHeaderField: "Cookie")
        req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        req.timeoutInterval = timeout
        let (body, response): (Data, URLResponse)
        switch source {
        case .bytes(let data): (body, response) = try await carrying.upload(for: req, from: data)
        case .file(let url): (body, response) = try await carrying.upload(for: req, fromFile: url)
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 413 { throw Failure.refused(String(localized: "O arquivo passa de 1 GB.", bundle: Words.bundle)) }
        guard status == 200, case .object(let o)? = try? JSONDecoder().decode(JSON.self, from: body), let path = o["path"]?.plain else { throw Failure.refused(String(localized: "Não consegui enviar o arquivo.", bundle: Words.bundle)) }
        return path
    }

    private func answer(_ id: Int, _ result: Result<JSON?, Error>) {
        guard let c = waiting.removeValue(forKey: id) else { return }
        c.resume(with: result)
    }
}
