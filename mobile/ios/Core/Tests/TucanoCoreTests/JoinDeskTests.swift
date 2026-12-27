import Foundation
import Testing
@testable import TucanoCore

/// A server whose answers wait until the test gives them.
@MainActor private final class Door: JoinDoor {
    enum Answer { case none, read(Pairing.InviteRead), one(Result<String, Pairing.RedeemError>), asked(Asked), used(Used), joined(Joined) }
    private(set) var asked: [String] = []
    private var waiting: [Int: CheckedContinuation<Answer, Never>] = [:]

    private func call(_ what: String) async -> Answer {
        let n = asked.count
        asked.append(what)
        // A call the test didn't expect fails it, instead of holding it forever.
        let limit = Task { try await Task.sleep(for: .seconds(5)); waiting.removeValue(forKey: n)?.resume(returning: .none) }
        defer { limit.cancel() }
        return await withCheckedContinuation { waiting[n] = $0 }
    }

    /// Answers the last call, once it is made.
    func answer(_ n: Int, _ value: Answer) async throws {
        for _ in 0..<1000 where waiting[n] == nil { await Task.yield() }
        try #require(waiting[n] != nil, "only asked: \(asked)")
        waiting.removeValue(forKey: n)?.resume(returning: value)
    }

    func read() async -> Pairing.InviteRead {
        guard case .read(let read) = await call("read") else { return .unreachable }
        return read
    }
    func joinOne(_ name: String) async throws -> String {
        guard case .one(let result) = await call("one \(name)") else { throw Pairing.RedeemError.unreachable }
        return try result.get()
    }
    func ask(_ email: String?, flow: String?) async -> Asked {
        guard case .asked(let asked) = await call("ask \(email ?? "theirs") \(flow ?? "-")") else { return .unreachable }
        return asked
    }
    func askMember(_ email: String, flow: String?) async -> Asked {
        guard case .asked(let asked) = await call("member \(email) \(flow ?? "-")") else { return .unreachable }
        return asked
    }
    func use(flow: String, code: String) async -> Used {
        guard case .used(let used) = await call("use \(flow) \(code)") else { return .unreachable }
        return used
    }
    func join(flow: String, name: String) async -> Joined {
        guard case .joined(let joined) = await call("join \(flow) \(name)") else { return .unreachable }
        return joined
    }
}

@MainActor @Suite("Coming in by an invite's link")
struct JoinDeskTests {
    private final class Clock { var now = Date(timeIntervalSince1970: 1_000_000) }
    private let door = Door()
    private let clock = Clock()
    private let desk: JoinDesk
    private let key = "p_abcdefghijklmnopqrstuvwxyz"
    private let ana = Pairing.Invited(by: "Ana", joinsAs: "You join as a Member.", name: nil)
    private let rui = Pairing.Invited(by: "Rui", joinsAs: "You join as an Admin.", name: nil)
    private var several: Pairing.InviteInfo { Pairing.InviteInfo(owner: "Ana", shared: .open(ana)) }

    init() {
        let clock = clock
        desk = JoinDesk(door) { clock.now }
    }

    /// What `going` ends in, once the server answers its call.
    private func after<T: Sendable>(_ answer: Door.Answer, _ going: @escaping @MainActor () async -> T) async throws -> T {
        let n = door.asked.count
        let task = Task { await going() }
        try await door.answer(n, answer)
        return await task.value
    }

    private func atEmail() async throws { try await after(.read(.told(several))) { await desk.open() } }
    private func atCode() async throws {
        try await atEmail()
        try await after(.asked(.sent(flow: "first", resendIn: 30))) { await desk.sendCode(" rui@example.com ") }
    }
    private func atName() async throws {
        try await atCode()
        _ = try await after(.used(.join(flow: "proved", ana))) { await desk.enter("123456") }
    }

    @Test("it says who invited and what they come in as, then takes the email, the code and the name") func whole() async throws {
        #expect(desk.step == .reading && desk.owner == nil)
        try await atEmail()
        #expect(desk.step == .email && desk.owner == "Ana" && desk.invited == ana)
        try await after(.asked(.sent(flow: "first", resendIn: 30))) { await desk.sendCode(" rui@example.com ") }
        #expect(desk.step == .code && desk.email == "rui@example.com")
        let coded = try await after(.used(.join(flow: "proved", ana))) { await desk.enter("123 456") }
        #expect(coded == nil && desk.step == .name)
        let came = try await after(.joined(.inside(key: key))) { await desk.join(" Rui ") }
        #expect(came == JoinDesk.CameIn(key: key, joined: true))
        #expect(door.asked == ["read", "ask rui@example.com -", "use first 123456", "join proved Rui"])
    }

    @Test("the code opens the account of someone who has one, without a name") func account() async throws {
        try await atCode()
        let came = try await after(.used(.inside(key: key))) { await desk.enter("123456") }
        #expect(came == JoinDesk.CameIn(key: key, joined: false) && desk.step == .code)
    }

    @Test("one of two quick taps goes") func twice() async throws {
        try await atEmail()
        let first = Task { await desk.sendCode("rui@example.com") }
        await Task.yield()
        #expect(desk.busy)
        await desk.sendCode("rui@example.com")
        try await door.answer(1, .asked(.sent(flow: "first", resendIn: 30)))
        await first.value
        let code = Task { await desk.enter("123456") }
        await Task.yield()
        #expect(await desk.enter("123456") == nil)
        try await door.answer(2, .used(.join(flow: "proved", ana)))
        _ = await code.value
        let yes = Task { await desk.join("Rui") }
        await Task.yield()
        #expect(await desk.join("Rui") == nil)
        try await door.answer(3, .joined(.inside(key: key)))
        #expect(await yes.value != nil)
        #expect(door.asked.count == 4 && !desk.busy)
    }

    @Test("nothing goes with nothing typed, nor is a try spent on part of a code") func short() async throws {
        try await atEmail()
        await desk.sendCode("  ")
        try await after(.asked(.sent(flow: "first", resendIn: 30))) { await desk.sendCode("a@b.co") }
        #expect(await desk.enter("12345") == nil)
        _ = try await after(.used(.join(flow: "proved", ana))) { await desk.enter("123456") }
        #expect(await desk.join("  ") == nil)
        #expect(door.asked.count == 3)
        #expect(["12 34-56", "1234567", "a1"].map(JoinDesk.digits) == ["123456", "123456", "1"])
    }

    @Test("each no about the email is said there", arguments: [
        (Asked.badEmail, JoinDesk.Problem.badEmail), (.tooMany, .tooMany), (.unreachable, .noAnswer), (.moved, .moved),
        (.limited(retryIn: 61), .limited(minutes: 2)), (.limited(retryIn: 0), .limited(minutes: 1)),
    ])
    func email(_ answer: Asked, _ problem: JoinDesk.Problem) async throws {
        try await atEmail()
        try await after(.asked(answer)) { await desk.sendCode("rui@example.com") }
        #expect(desk.step == .email && desk.problem == problem && !desk.busy)
    }

    @Test("a wrong code says what is left; with none left, or late, it starts again") func wrong() async throws {
        try await atCode()
        _ = try await after(.used(.wrong(left: 2))) { await desk.enter("111111") }
        #expect(desk.step == .code && desk.problem == .wrong(left: 2))
        _ = try await after(.used(.wrong(left: 0))) { await desk.enter("111111") }
        #expect(desk.step == .email && desk.problem == .noTries)
        try await after(.asked(.sent(flow: "other", resendIn: 0))) { await desk.sendCode("rui@example.com") }
        #expect(door.asked.last == "ask rui@example.com -") // a request that ended is not named again
        _ = try await after(.used(.gone)) { await desk.enter("111111") }
        #expect(desk.step == .email && desk.email == "rui@example.com" && desk.problem == .late)
    }

    @Test("another code is asked for only when the server said, going on with the request there was") func again() async throws {
        try await atCode()
        await desk.resend()
        #expect(!desk.mayResend(clock.now) && door.asked.count == 2)
        clock.now += 30
        #expect(desk.mayResend(clock.now))
        // Too soon for the server: the code that went still counts.
        try await after(.asked(.sent(flow: nil, resendIn: 30))) { await desk.resend() }
        clock.now += 30
        try await after(.asked(.sent(flow: "other", resendIn: 30))) { await desk.resend() }
        _ = try await after(.used(.join(flow: "proved", ana))) { await desk.enter("123456") }
        #expect(Array(door.asked.suffix(3)) == ["ask rui@example.com first", "ask rui@example.com first", "use other 123456"])
    }

    @Test("it goes back to correct the email") func correct() async throws {
        try await atCode()
        desk.change()
        #expect(desk.step == .email)
        try await after(.asked(.sent(flow: "other", resendIn: 30))) { await desk.sendCode("rua@example.com") }
        #expect(desk.step == .code && desk.email == "rua@example.com" && door.asked.last == "ask rua@example.com -")
    }

    // The address stays confirmed for 30 minutes only (docs/adr/0013).
    @Test("it goes back to the email from the name too, with nothing of the request there was") func correctLate() async throws {
        try await atCode()
        _ = try await after(.used(.join(flow: "proved", rui))) { await desk.enter("123456") }
        _ = try await after(.joined(.refused("It is over."))) { await desk.join("Rui") }
        let yes = Task { await desk.join("Rui") }
        await Task.yield()
        desk.change()
        #expect(desk.step == .name) // not while the yes is on its way
        try await door.answer(4, .joined(.changed(flow: "other", rui)))
        _ = await yes.value
        #expect(desk.changed)
        desk.change()
        // What the link says, and not the invite of the address that is left behind.
        #expect(desk.step == .email && desk.problem == nil && !desk.changed && desk.invited == ana)
        try await after(.asked(.sent(flow: "first", resendIn: 30))) { await desk.sendCode("rui@example.com") }
        #expect(door.asked.last == "ask rui@example.com -")
    }

    @Test("there is no email to go back to before one was asked for", arguments: [nil, .stopped] as [Pairing.InviteInfo.Shared?]) func noWayBack(_ shared: Pairing.InviteInfo.Shared?) async throws {
        try await after(.read(.told(Pairing.InviteInfo(owner: "Ana", shared: shared)))) { await desk.open() }
        desk.change()
        #expect(desk.step == (shared == nil ? .one : .stopped))
    }

    @Test("a link that lets no one in anymore is said at any step", arguments: 0..<3) func stopped(_ at: Int) async throws {
        switch at {
        case 0: try await after(.read(.told(Pairing.InviteInfo(owner: "Ana", shared: .stopped)))) { await desk.open() }
        case 1:
            try await atEmail()
            try await after(.asked(.closed)) { await desk.sendCode("a@b.co") }
        default:
            try await atCode()
            _ = try await after(.used(.closed)) { await desk.enter("123456") }
        }
        #expect(desk.step == .stopped && desk.owner == "Ana" && desk.invited == nil)
    }

    @Test("an invite for one that is over is said on opening, before any name") func overOnOpening() async throws {
        try await after(.read(.told(Pairing.InviteInfo(owner: "Ana", own: .stopped)))) { await desk.open() }
        #expect(desk.step == .stopped && desk.owner == "Ana" && !desk.several)
        #expect(await desk.joinOne("Rui") == nil)
        #expect(door.asked.count == 1)
    }

    @Test("an answer that didn't come is never taken for an invite that is over") func doubtOnOpening() async throws {
        for lost in [Pairing.InviteRead.unreachable, .moved, .tooMany] {
            try await after(.read(lost)) { await desk.open() }
            #expect(desk.step == .reading)
        }
        try await after(.read(.told(Pairing.InviteInfo(owner: "Ana")))) { await desk.open() }
        #expect(desk.step == .one && desk.problem == nil)
    }

    @Test("a link for several people is known from an invite for one, however it ends") func severalOrOne() async throws {
        try await atEmail()
        try await after(.asked(.closed)) { await desk.sendCode("a@b.co") }
        #expect(desk.step == .stopped && desk.several)
    }

    @Test("so it is when it ended before it was opened") func severalOver() async throws {
        try await after(.read(.told(Pairing.InviteInfo(owner: "Ana", shared: .stopped)))) { await desk.open() }
        #expect(desk.step == .stopped && desk.several)
    }

    @Test("an invite for one stays one after the whole email was typed") func oneToTheEnd() async throws {
        try await atTheirName()
        _ = try await after(.joined(.unreachable)) { await desk.join("Júlia") }
        _ = try await after(.joined(.refused("It is over."))) { await desk.join("Júlia") }
        try await after(.asked(.closed)) { await desk.confirm() }
        try await after(.asked(.closed)) { await desk.sendCode("a@b.co") }
        #expect(desk.step == .stopped && desk.codeTo == nil && !desk.several)
    }

    @Test("an invite that changed shows, and waits for another yes") func changed() async throws {
        try await atName()
        let first = try await after(.joined(.changed(flow: "other", rui))) { await desk.join("Rui") }
        #expect(first == nil && desk.step == .name && desk.changed && desk.invited == rui && door.asked.count == 4)
        _ = try await after(.joined(.inside(key: key))) { await desk.join("Rui") }
        #expect(door.asked.last == "join other Rui" && !desk.changed)
    }

    @Test("a lost answer is no refusal: the same code goes again") func lostCode() async throws {
        try await atCode()
        _ = try await after(.used(.unreachable)) { await desk.enter("123456") }
        #expect(desk.step == .code && desk.problem == .noAnswer)
        _ = try await after(.used(.join(flow: "proved", ana))) { await desk.enter("123456") }
        #expect(Array(door.asked.suffix(2)) == ["use first 123456", "use first 123456"])
    }

    @Test("a no after a lost yes may be of one that went through") func lostYes() async throws {
        try await atName()
        _ = try await after(.joined(.unreachable)) { await desk.join("Rui") }
        #expect(desk.step == .name && desk.problem == .noAnswer)
        _ = try await after(.joined(.refused("It is over."))) { await desk.join("Rui") }
        #expect(door.asked.last == "join proved Rui")
        #expect(desk.step == .email && desk.email == "rui@example.com" && desk.problem == .maybeIn)
    }

    @Test("an address that leads somewhere else is not told as the internet's, and is still no refusal") func moved() async throws {
        try await atCode()
        _ = try await after(.used(.moved)) { await desk.enter("123456") }
        #expect(desk.step == .code && desk.problem == .moved)
        _ = try await after(.used(.join(flow: "proved", ana))) { await desk.enter("123456") }
        _ = try await after(.joined(.moved)) { await desk.join("Rui") }
        #expect(desk.step == .name && desk.problem == .moved)
        _ = try await after(.joined(.refused("It is over."))) { await desk.join("Rui") }
        #expect(desk.step == .email && desk.problem == .maybeIn)
    }

    /// The link stopped, and the code is asked for without the invite.
    private func asMember(_ answer: Asked, _ going: @escaping @MainActor () async -> Void) async throws {
        let n = door.asked.count
        let task = Task { await going() }
        try await door.answer(n, .asked(.closed))
        try await door.answer(n + 1, .asked(answer))
        await task.value
    }

    // They may have joined before the link stopped: then the invite is no longer needed.
    @Test("after a lost yes, a link that stopped doesn't keep out who may be in") func maybeIn() async throws {
        try await atName()
        _ = try await after(.joined(.unreachable)) { await desk.join("Rui") }
        _ = try await after(.joined(.refused("It is over."))) { await desk.join("Rui") }
        try await asMember(.sent(flow: "other", resendIn: 30)) { await desk.sendCode("Rui@example.com") }
        #expect(desk.step == .code && desk.problem == nil)
        clock.now += 30
        try await asMember(.sent(flow: nil, resendIn: 30)) { await desk.resend() }
        // Another request that ended: the doubt is still there.
        _ = try await after(.used(.wrong(left: 0))) { await desk.enter("111111") }
        try await asMember(.sent(flow: "last", resendIn: 30)) { await desk.sendCode("rui@example.com") }
        let came = try await after(.used(.inside(key: key))) { await desk.enter("123456") }
        #expect(came == JoinDesk.CameIn(key: key, joined: false))
        #expect(Array(door.asked.dropFirst(5)) == ["ask Rui@example.com -", "member Rui@example.com -", "ask Rui@example.com other", "member Rui@example.com other",
                                                   "use other 111111", "ask rui@example.com -", "member rui@example.com -", "use last 123456"])
    }

    @Test("the doubt stays when they go back to the email by themselves") func maybeInLater() async throws {
        try await atName()
        _ = try await after(.joined(.unreachable)) { await desk.join("Rui") }
        desk.change()
        try await asMember(.sent(flow: "other", resendIn: 30)) { await desk.sendCode("rui@example.com") }
        #expect(desk.step == .code && door.asked.last == "member rui@example.com -")
    }

    @Test("a link's no is one for an address that never said yes, or that the code showed to be new", arguments: [true, false]) func notIn(_ another: Bool) async throws {
        try await atName()
        _ = try await after(.joined(.unreachable)) { await desk.join("Rui") }
        _ = try await after(.joined(.refused(""))) { await desk.join("Rui") }
        if another {
            try await after(.asked(.closed)) { await desk.sendCode("a@b.co") }
            #expect(desk.step == .stopped)
        } else {
            try await after(.asked(.sent(flow: "first", resendIn: 30))) { await desk.sendCode("rui@example.com") }
            _ = try await after(.used(.join(flow: "proved", ana))) { await desk.enter("123456") }
            _ = try await after(.joined(.refused("That name is taken."))) { await desk.join("Rui") }
            #expect(desk.step == .name)
        }
        #expect(!door.asked.contains { $0.hasPrefix("member") })
    }

    @Test("a no that is one keeps the server's words") func refusedYes() async throws {
        try await atName()
        _ = try await after(.joined(.tooMany)) { await desk.join("Rui") }
        _ = try await after(.joined(.refused("That name is taken."))) { await desk.join("Rui") }
        #expect(desk.step == .name && desk.problem == .said("That name is taken."))
        // The other invite was never said yes to.
        _ = try await after(.joined(.unreachable)) { await desk.join("Rui") }
        _ = try await after(.joined(.changed(flow: "other", rui))) { await desk.join("Rui") }
        _ = try await after(.joined(.refused("That name is taken."))) { await desk.join("Rui") }
        #expect(desk.step == .name)
    }

    @Test("the field to go to is the one of the step they were led to, by what they did") func next() async throws {
        try await atEmail()
        // The invite is read first: nobody did anything yet.
        #expect(desk.next == nil)
        try await after(.asked(.sent(flow: "first", resendIn: 30))) { await desk.sendCode("rui@example.com") }
        #expect(desk.next == .code)
        let entering = Task { await desk.enter("123456") }
        await Task.yield()
        #expect(desk.busy && desk.next == nil)
        try await door.answer(2, .used(.join(flow: "proved", ana)))
        _ = await entering.value
        #expect(desk.next == .name)
        desk.change()
        #expect(desk.step == .email && desk.next == .email)
    }

    @Test("it is the code after the yes to an address, which has no field to go back to") func ownNext() async throws {
        try await atConfirm()
        #expect(desk.next == nil)
        try await after(.asked(.sent(flow: "first", resendIn: 30))) { await desk.confirm() }
        #expect(desk.next == .code)
        desk.change()
        #expect(desk.step == .confirm && desk.next == nil)
    }

    @Test("it is none where they already are, even the second time it fails") func nextStays() async throws {
        try await atCode()
        clock.now += 30
        try await after(.asked(.sent(flow: nil, resendIn: 30))) { await desk.resend() }
        #expect(desk.step == .code && desk.next == nil)
        for left in [2, 1] {
            _ = try await after(.used(.wrong(left: left))) { await desk.enter("111111") }
            #expect(desk.step == .code && desk.next == nil)
        }
        _ = try await after(.used(.join(flow: "proved", ana))) { await desk.enter("123456") }
        _ = try await after(.joined(.changed(flow: "other", rui))) { await desk.join("Rui") }
        #expect(desk.step == .name && desk.changed && desk.next == nil)
    }

    @Test("it is none when it starts again: why is heard first") func nextAgain() async throws {
        try await atCode()
        _ = try await after(.used(.wrong(left: 0))) { await desk.enter("111111") }
        #expect(desk.step == .email && desk.problem == .noTries && desk.next == nil)
    }

    @Test("an invite for one takes a name, and nothing else") func one() async throws {
        try await after(.read(.told(Pairing.InviteInfo(owner: "Ana", name: "Júlia")))) { await desk.open() }
        #expect(desk.step == .one && desk.owner == "Ana" && desk.suggested == "Júlia")
        let came = try await after(.one(.success(key))) { await desk.joinOne(" Júlia ") }
        #expect(came == JoinDesk.CameIn(key: key, joined: true) && door.asked == ["read", "one Júlia"])
    }

    @Test("an invite for one says why not", arguments: [
        (Pairing.RedeemError.refused, JoinDesk.Problem.used), (.said("Taken."), .said("Taken.")), (.unreachable, .noAnswer),
    ])
    func oneRefused(_ error: Pairing.RedeemError, _ problem: JoinDesk.Problem) async throws {
        try await after(.read(.told(Pairing.InviteInfo(owner: "Ana")))) { await desk.open() }
        let came = try await after(.one(.failure(error))) { await desk.joinOne("Júlia") }
        #expect(came == nil && desk.step == .one && desk.problem == problem && !desk.busy)
    }

    @Test("it asks for nothing until the server says which link it is, and reads it again", arguments: [
        (Pairing.InviteRead.unreachable, JoinDesk.Problem.noAnswer), (.tooMany, .tooMany), (.moved, .moved),
    ])
    func unread(_ answer: Pairing.InviteRead, _ problem: JoinDesk.Problem) async throws {
        try await after(.read(answer)) { await desk.open() }
        #expect(desk.step == .reading && desk.owner == nil && desk.problem == problem && !desk.busy)
        #expect(await desk.joinOne("Júlia") == nil)
        // One of two quick taps goes, and it may fail again.
        let again = Task { await desk.open() }
        await Task.yield()
        #expect(desk.busy && desk.problem == nil)
        await desk.open()
        try await door.answer(1, .read(answer))
        await again.value
        #expect(desk.step == .reading && desk.owner == nil && desk.problem == problem && !desk.busy)
        try await after(.read(.told(several))) { await desk.open() }
        #expect(desk.step == .email && desk.owner == "Ana" && desk.problem == nil && door.asked == ["read", "read", "read"])
    }

    @Test("left, a key on its way is still theirs, nothing else goes, and no log has the secret") func left() async throws {
        try await atName()
        var log = ""
        dump(desk, to: &log)
        #expect(!log.contains("proved") && !log.contains("rui@example.com"))
        let yes = Task { await desk.join("Rui") }
        await Task.yield()
        desk.close()
        try await door.answer(3, .joined(.inside(key: key)))
        #expect(await yes.value == JoinDesk.CameIn(key: key, joined: true))
        #expect(await desk.join("Rui") == nil && door.asked.count == 4)
    }

    @Test("left, it asks nothing more", arguments: 0..<3) func leftThen(_ at: Int) async throws {
        switch at {
        case 0: try await after(.read(.unreachable)) { await desk.open() }
        case 1: try await after(.read(.told(Pairing.InviteInfo(owner: "Ana")))) { await desk.open() }
        default: try await atEmail()
        }
        desk.close()
        await desk.open()
        _ = await desk.joinOne("Júlia")
        await desk.sendCode("rui@example.com")
        #expect(door.asked.count == 1)
    }

    @Test("left, nor what an answer would lead to") func leftInDoubt() async throws {
        try await atName()
        _ = try await after(.joined(.unreachable)) { await desk.join("Rui") }
        _ = try await after(.joined(.refused(""))) { await desk.join("Rui") }
        let asking = Task { await desk.sendCode("rui@example.com") }
        await Task.yield()
        desk.close()
        try await door.answer(5, .asked(.closed))
        await asking.value
        #expect(door.asked.count == 6)
    }

    // An invite for one that asks for the code sent to them.

    private let masked = "j•••@example.com"
    private var toAddress: Pairing.InviteInfo { Pairing.InviteInfo(owner: "Ana", name: "Júlia", own: .asks(codeTo: masked, invited: ana)) }
    private func atConfirm() async throws { try await after(.read(.told(toAddress))) { await desk.open() } }
    private func atTheirCode() async throws {
        try await atConfirm()
        try await after(.asked(.sent(flow: "first", resendIn: 30))) { await desk.confirm() }
    }
    private func atTheirName() async throws {
        try await atTheirCode()
        _ = try await after(.used(.join(flow: "proved", ana))) { await desk.enter("123456") }
    }

    @Test("an invite made for an address says where the code goes, and takes the code and the name") func own() async throws {
        try await atConfirm()
        #expect(desk.step == .confirm && desk.codeTo == masked && desk.invited == ana && desk.suggested == "Júlia")
        try await after(.asked(.sent(flow: "first", resendIn: 30))) { await desk.confirm() }
        #expect(desk.step == .code && desk.email == masked)
        _ = try await after(.used(.join(flow: "proved", ana))) { await desk.enter("123456") }
        #expect(desk.step == .name)
        let came = try await after(.joined(.inside(key: key))) { await desk.join(" Júlia ") }
        #expect(came == JoinDesk.CameIn(key: key, joined: true))
        // The address is the server's to know: this phone never says one.
        #expect(door.asked == ["read", "ask theirs -", "use first 123456", "join proved Júlia"])
    }

    @Test("it takes no address nor a name before the code") func ownFirst() async throws {
        try await atConfirm()
        await desk.sendCode("other@example.com")
        #expect(await desk.joinOne("Júlia") == nil)
        #expect(desk.step == .confirm && door.asked == ["read"])
    }

    @Test("its code opens the account of someone who has one") func ownAccount() async throws {
        try await atTheirCode()
        let came = try await after(.used(.inside(key: key))) { await desk.enter("123456") }
        #expect(came == JoinDesk.CameIn(key: key, joined: false))
    }

    @Test("one of two quick taps sends its code, and another goes to the same address when the server lets it") func ownTwice() async throws {
        try await atConfirm()
        let first = Task { await desk.confirm() }
        await Task.yield()
        await desk.confirm()
        try await door.answer(1, .asked(.sent(flow: "first", resendIn: 30)))
        await first.value
        await desk.confirm()
        await desk.resend()
        #expect(door.asked.count == 2)
        clock.now += 30
        try await after(.asked(.sent(flow: nil, resendIn: 30))) { await desk.resend() }
        #expect(door.asked.last == "ask theirs first" && desk.step == .code && desk.email == masked)
    }

    @Test("why its code didn't go is said there", arguments: [
        (Asked.tooMany, JoinDesk.Problem.tooMany), (.unreachable, .noAnswer), (.moved, .moved), (.limited(retryIn: 61), .limited(minutes: 2)),
    ])
    func ownUnsent(_ answer: Asked, _ problem: JoinDesk.Problem) async throws {
        try await atConfirm()
        try await after(.asked(answer)) { await desk.confirm() }
        #expect(desk.step == .confirm && desk.problem == problem && !desk.busy)
    }

    @Test("with no tries left, or late, it starts again from where its code goes", arguments: [(Used.wrong(left: 0), JoinDesk.Problem.noTries), (.gone, .late)])
    func ownAgain(_ used: Used, _ problem: JoinDesk.Problem) async throws {
        try await atTheirCode()
        _ = try await after(.used(used)) { await desk.enter("111111") }
        #expect(desk.step == .confirm && desk.problem == problem)
        try await after(.asked(.sent(flow: "other", resendIn: 30))) { await desk.confirm() }
        #expect(door.asked.last == "ask theirs -")
    }

    @Test("from the name too, once the first is past its time") func ownLate() async throws {
        try await atTheirName()
        _ = try await after(.joined(.refused("It is over."))) { await desk.join("Júlia") }
        #expect(desk.step == .name && desk.problem == .said("It is over."))
        desk.change()
        #expect(desk.step == .confirm && desk.problem == nil && desk.codeTo == masked)
    }

    @Test("it says that it stopped, at the code or before it", arguments: [true, false]) func ownStopped(_ coded: Bool) async throws {
        if coded {
            try await atTheirCode()
            _ = try await after(.used(.closed)) { await desk.enter("123456") }
        } else {
            try await atConfirm()
            try await after(.asked(.closed)) { await desk.confirm() }
        }
        #expect(desk.step == .stopped && desk.codeTo == masked && desk.invited == nil)
    }

    @Test("one that changed shows, and waits for another yes") func ownChanged() async throws {
        try await atTheirName()
        let first = try await after(.joined(.changed(flow: "other", rui))) { await desk.join("Júlia") }
        #expect(first == nil && desk.changed && desk.invited == rui)
        _ = try await after(.joined(.inside(key: key))) { await desk.join("Júlia") }
        #expect(door.asked.last == "join other Júlia")
    }

    // The invite is spent by then, and only the whole address opens the account.
    @Test("after a lost yes, it takes the email of who may be in") func ownMaybeIn() async throws {
        try await atTheirName()
        _ = try await after(.joined(.unreachable)) { await desk.join("Júlia") }
        #expect(desk.step == .name && desk.problem == .noAnswer)
        _ = try await after(.joined(.refused("It is over."))) { await desk.join("Júlia") }
        #expect(desk.step == .confirm && desk.problem == .maybeIn)
        try await after(.asked(.closed)) { await desk.confirm() }
        #expect(desk.step == .email && desk.problem == .maybeIn && desk.codeTo == nil)
        try await after(.asked(.sent(flow: "other", resendIn: 30))) { await desk.sendCode(" julia@example.com ") }
        #expect(desk.step == .code && desk.email == "julia@example.com")
        let came = try await after(.used(.inside(key: key))) { await desk.enter("123456") }
        #expect(came == JoinDesk.CameIn(key: key, joined: false))
        #expect(Array(door.asked.dropFirst(5)) == ["ask theirs -", "member julia@example.com -", "use other 123456"])
    }

    @Test("it goes on by the invite when the lost yes never got there") func ownNotIn() async throws {
        try await atTheirName()
        _ = try await after(.joined(.unreachable)) { await desk.join("Júlia") }
        desk.change()
        try await after(.asked(.sent(flow: "other", resendIn: 30))) { await desk.confirm() }
        _ = try await after(.used(.join(flow: "proved", ana))) { await desk.enter("123456") }
        _ = try await after(.joined(.refused("That name is taken."))) { await desk.join("Júlia") }
        #expect(desk.step == .name && desk.problem == .said("That name is taken."))
        #expect(!door.asked.contains { $0.hasPrefix("member") })
    }

    // One that asks for a code no one can send now.

    @Test("no code can go: it is said on opening, and nothing is asked", arguments: [
        Pairing.InviteInfo(owner: "Ana", shared: .noCode), Pairing.InviteInfo(owner: "Ana", name: "Júlia", own: .noCode),
    ])
    func noCode(_ info: Pairing.InviteInfo) async throws {
        try await after(.read(.told(info))) { await desk.open() }
        #expect(desk.step == .noCode && desk.over && desk.owner == "Ana" && desk.invited == nil && desk.codeTo == nil && desk.problem == nil && !desk.busy)
        await desk.confirm()
        await desk.sendCode("rui@example.com")
        await desk.resend()
        _ = await desk.enter("123456")
        _ = await desk.join("Rui")
        _ = await desk.joinOne("Rui")
        desk.change()
        // Read once: the link opened again is another desk.
        await desk.open()
        #expect(desk.step == .noCode && door.asked == ["read"])
    }

    @Test("an invite that ended is read once, and says no address", arguments: [
        Pairing.InviteInfo(owner: "Ana", shared: .stopped), Pairing.InviteInfo(owner: "Ana", own: .stopped),
    ])
    func readOnce(_ info: Pairing.InviteInfo) async throws {
        try await after(.read(.told(info))) { await desk.open() }
        await desk.open()
        #expect(desk.step == .stopped && desk.over && desk.codeTo == nil && door.asked == ["read"])
    }

    /// Where the server says that no code goes, in an invite for several people or in one for an address.
    enum Midway: CaseIterable { case email, code, name, confirm, theirCode, theirName }

    private func reach(_ at: Midway) async throws {
        switch at {
        case .email: try await atEmail()
        case .code: try await atCode()
        case .name: try await atName()
        case .confirm: try await atConfirm()
        case .theirCode: try await atTheirCode()
        case .theirName: try await atTheirName()
        }
    }

    private func go(_ at: Midway) async {
        switch at {
        case .email: await desk.sendCode("rui@example.com")
        case .confirm: await desk.confirm()
        case .code, .theirCode: _ = await desk.enter("123456")
        case .name, .theirName: _ = await desk.join("Rui")
        }
    }

    private func answer(_ at: Midway, _ asked: Asked, _ used: Used, _ joined: Joined) async throws {
        switch at {
        case .email, .confirm: try await after(.asked(asked)) { await go(at) }
        case .code, .theirCode: try await after(.used(used)) { await go(at) }
        case .name, .theirName: try await after(.joined(joined)) { await go(at) }
        }
    }

    @Test("found out midway, it is the same notice", arguments: Midway.allCases) func noCodeMidway(_ at: Midway) async throws {
        try await reach(at)
        try await answer(at, .noEmail, .noEmail, .noEmail)
        #expect(desk.step == .noCode && desk.over && desk.problem == nil && desk.invited == nil && !desk.busy)
        let asked = door.asked.count
        await go(at)
        desk.change()
        #expect(desk.step == .noCode && door.asked.count == asked)
    }

    @Test("a lost answer says nothing of the email", arguments: Midway.allCases) func lostMidway(_ at: Midway) async throws {
        try await reach(at)
        let step = desk.step
        try await answer(at, .unreachable, .unreachable, .unreachable)
        #expect(desk.step == step && desk.problem == .noAnswer)
    }

    @Test("it is said for another code too") func noCodeAgain() async throws {
        try await atCode()
        clock.now += 30
        try await after(.asked(.noEmail)) { await desk.resend() }
        #expect(desk.step == .noCode && desk.problem == nil)
    }

    // They may have joined: another invite isn't what they need.
    @Test("someone whose yes was lost isn't sent away") func noCodeInDoubt() async throws {
        try await atName()
        _ = try await after(.joined(.unreachable)) { await desk.join("Rui") }
        _ = try await after(.joined(.noEmail)) { await desk.join("Rui") }
        #expect(desk.step == .name && desk.problem == .noEmail)
        // The doubt is still there: a no may be of the yes that went through.
        _ = try await after(.joined(.refused("It is over."))) { await desk.join("Rui") }
        #expect(desk.step == .email && desk.problem == .maybeIn)
        try await after(.asked(.noEmail)) { await desk.sendCode("rui@example.com") }
        #expect(desk.step == .email && desk.problem == .noEmail)
        try await after(.asked(.sent(flow: "other", resendIn: 30))) { await desk.sendCode("rui@example.com") }
        _ = try await after(.used(.noEmail)) { await desk.enter("123456") }
        #expect(desk.step == .code && desk.problem == .noEmail)
    }

    @Test("one that goes on is not over") func goesOn() async throws {
        #expect(!desk.over)
        try await atTheirCode()
        #expect(!desk.over)
    }

    @Test("left, its code isn't asked for") func ownLeft() async throws {
        try await atConfirm()
        desk.close()
        await desk.confirm()
        #expect(door.asked == ["read"])
    }
}

/// Answers of its own: the suites run at the same time.
private final class DoorProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var status = 200
    nonisolated(unsafe) static var body: String?
    nonisolated(unsafe) static var sent: [(url: String, body: [String: String])] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var data = Data()
        if let stream = request.httpBodyStream {
            stream.open()
            var bytes = [UInt8](repeating: 0, count: 4096)
            while case let n = stream.read(&bytes, maxLength: bytes.count), n > 0 { data.append(contentsOf: bytes[..<n]) }
            stream.close()
        }
        Self.sent.append((request.url!.absoluteString, ((try? JSONSerialization.jsonObject(with: data)) as? [String: String]) ?? [:]))
        guard let body = Self.body else { client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost)); return }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: Self.status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@MainActor @Suite("The server's door, as the app says and hears it", .serialized)
struct JoinDoorTests {
    private let link = "AbCdEfGhIjKlMnOpQrStUv"
    private let flow = String(repeating: "s", count: 43)
    private let said = #"{"by":"Ana","joinsAs":"You join as a Member.","role":"member"}"#
    private let invited = Pairing.Invited(by: "Ana", joinsAs: "You join as a Member.", name: nil)
    private let door: ServerJoinDoor

    init() {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DoorProtocol.self]
        door = ServerJoinDoor(origin: URL(string: "https://ana.example.com")!, invite: link, device: "iPhone", lang: { "en" }, session: URLSession(configuration: config))
        DoorProtocol.sent = []
    }

    private func server(_ status: Int, _ body: String?) -> ServerJoinDoor {
        DoorProtocol.status = status
        DoorProtocol.body = body
        return door
    }

    @Test("each step goes with what the server gave") func says() async {
        _ = await server(500, "").read()
        _ = await door.ask("a@b.co", flow: nil)
        _ = await door.ask("a@b.co", flow: flow)
        _ = await door.ask(nil, flow: nil)
        _ = await door.ask(nil, flow: flow)
        _ = await door.askMember("a@b.co", flow: nil)
        _ = await door.askMember("a@b.co", flow: flow)
        _ = await door.use(flow: flow, code: "123456")
        _ = await door.join(flow: flow, name: "Rui")
        #expect(DoorProtocol.sent.map(\.url) == ["https://ana.example.com/?invite=\(link)&lang=en"] + Array(repeating: "https://ana.example.com/sign-in", count: 8))
        let all = ["lang": "en", "platform": "ios"]
        let steps = [["do": "email", "email": "a@b.co", "invite": link], ["do": "email", "email": "a@b.co", "invite": link, "flow": flow],
                     ["do": "email", "invite": link], ["do": "email", "invite": link, "flow": flow],
                     ["do": "email", "email": "a@b.co"], ["do": "email", "email": "a@b.co", "flow": flow],
                     ["do": "code", "flow": flow, "code": "123456", "name": "iPhone"], ["do": "join", "flow": flow, "person": "Rui", "name": "iPhone"]]
        #expect(DoorProtocol.sent.dropFirst().map(\.body) == steps.map { $0.merging(all) { $1 } })
    }

    @Test("which link it is") func reads() async {
        #expect(await server(200, #"{"owner":"Ana","shared":true,"by":"Ana","joinsAs":"You join as a Member.","role":"member"}"#).read() == .told(Pairing.InviteInfo(owner: "Ana", shared: .open(invited))))
        #expect(await server(200, #"{"owner":"Ana","shared":true}"#).read() == .told(Pairing.InviteInfo(owner: "Ana", shared: .stopped)))
        #expect(await server(200, #"{"owner":"Ana","role":"member","name":"Rui"}"#).read() == .told(Pairing.InviteInfo(owner: "Ana", name: "Rui")))
        // An invite for one that was used, cancelled or is past its time.
        #expect(await server(200, #"{"owner":"Ana"}"#).read() == .told(Pairing.InviteInfo(owner: "Ana", own: .stopped)))
        #expect(await server(200, #"{"owner":"Ana","codeTo":"r•••@example.com"}"#).read() == .told(Pairing.InviteInfo(owner: "Ana", own: .stopped)))
        #expect(await server(200, #"{"owner":"Ana","by":"Ana","joinsAs":"You join as a Member.","role":"member","codeTo":"r•••@example.com"}"#).read()
            == .told(Pairing.InviteInfo(owner: "Ana", own: .asks(codeTo: "r•••@example.com", invited: invited))))
        for none in [#""""#, "7", "null"] { #expect(await server(200, #"{"owner":"Ana","role":"member","codeTo":\#(none)}"#).read() == .told(Pairing.InviteInfo(owner: "Ana"))) }
        // It asks for a code, and the server sends no email now. One that is over, or that asks for none, waits for nothing.
        let open = #""owner":"Ana","by":"Ana","joinsAs":"You join as a Member.","role":"member""#, codeTo = #""codeTo":"r•••@example.com""#
        let waits: [(String, Pairing.InviteInfo)] = [
            ("\(open),\"shared\":true", Pairing.InviteInfo(owner: "Ana", shared: .noCode)), ("\(open),\(codeTo)", Pairing.InviteInfo(owner: "Ana", own: .noCode)),
            (#""owner":"Ana","shared":true"#, Pairing.InviteInfo(owner: "Ana", shared: .stopped)), (#""owner":"Ana""#, Pairing.InviteInfo(owner: "Ana", own: .stopped)),
            (#""owner":"Ana","role":"member""#, Pairing.InviteInfo(owner: "Ana")),
        ]
        for (body, info) in waits { #expect(await server(200, "{\(body),\"noCode\":true}").read() == .told(info)) }
        // A server that doesn't say it: the same as before.
        for other in ["false", "null", #""true""#] {
            #expect(await server(200, "{\(open),\(codeTo),\"noCode\":\(other)}").read()
                == .told(Pairing.InviteInfo(owner: "Ana", own: .asks(codeTo: "r•••@example.com", invited: invited))))
            #expect(await server(200, "{\(open),\"shared\":true,\"noCode\":\(other)}").read() == .told(Pairing.InviteInfo(owner: "Ana", shared: .open(invited))))
        }
        // The page of a hotel's Wi-Fi, or of anything that isn't a Tucano.
        for body in ["<html>", "", "[]", "{}", #"{"ok":true}"#, #"{"owner":null,"role":"member"}"#, #"{"owner":7,"shared":true}"#] {
            #expect(await server(200, body).read() == .unreachable)
        }
        #expect(await server(404, #"{"owner":"Ana","role":"member"}"#).read() == .unreachable)
        #expect(await server(404, "<html>").read() == .unreachable)
        #expect(await server(200, nil).read() == .unreachable)
        #expect(await server(502, "").read() == .unreachable)
        #expect(await server(429, "{}").read() == .tooMany)
    }

    @Test("a page isn't a no to the name", arguments: [400, 403, 410]) func notNamed(_ status: Int) async {
        await #expect(throws: Pairing.RedeemError.unreachable) { _ = try await server(status, "<html>").joinOne("Rui") }
        await #expect(throws: Pairing.RedeemError.refused) { _ = try await server(410, "{}").joinOne("Rui") }
    }

    @Test("what the email gets") func asks() async {
        let answers: [(Int, String?, Asked)] = [
            (200, #"{"flow":"\#(flow)","resendIn":30}"#, .sent(flow: flow, resendIn: 30)), (200, #"{"resendIn":12}"#, .sent(flow: nil, resendIn: 12)),
            (400, #"{"error":"email"}"#, .badEmail), (410, #"{"error":"invite"}"#, .closed), (429, #"{"error":"limited","retryIn":90}"#, .limited(retryIn: 90)),
            (429, "", .tooMany), (503, #"{"error":"no-email"}"#, .noEmail), (503, "", .unreachable), (200, nil, .unreachable),
            (200, "<html>", .unreachable), (200, #"{"ok":true}"#, .unreachable), (200, #"{"flow":"\#(flow)","resendIn":"30"}"#, .unreachable), (410, "<html>", .unreachable),
        ]
        for (status, body, asked) in answers { #expect(await server(status, body).ask("a@b.co", flow: nil) == asked) }
    }

    @Test("what the code gets") func uses() async {
        let key = "p_abcdefghijklmnopqrstuvwxyz"
        let answers: [(Int, String?, Used)] = [
            (200, #"{"key":"\#(key)"}"#, .inside(key: key)), (200, #"{"flow":"\#(flow)mark","join":\#(said)}"#, .join(flow: flow + "mark", invited)),
            (400, #"{"error":"code","left":3}"#, .wrong(left: 3)), (410, #"{"error":"gone"}"#, .gone), (410, #"{"error":"invite"}"#, .closed),
            (503, #"{"error":"no-email"}"#, .noEmail), (503, "", .unreachable), (503, #"{"error":"other"}"#, .unreachable),
            (429, "", .tooMany), (500, "", .unreachable), (200, #"{"key":"short"}"#, .unreachable), (200, nil, .unreachable), (200, "<html>", .unreachable),
        ]
        for (status, body, used) in answers { #expect(await server(status, body).use(flow: flow, code: "123456") == used) }
    }

    @Test("what the yes gets") func joins() async {
        let key = "p_abcdefghijklmnopqrstuvwxyz"
        let answers: [(Int, String?, Joined)] = [
            (200, #"{"key":"\#(key)"}"#, .inside(key: key)),
            (400, #"{"error":"changed","flow":"\#(flow)new","join":\#(said),"message":"Update."}"#, .changed(flow: flow + "new", invited)),
            (400, #"{"error":"join","message":"That name is taken."}"#, .refused("That name is taken.")),
            (503, #"{"error":"no-email"}"#, .noEmail), (503, "", .unreachable), (503, #"{"error":"other"}"#, .unreachable),
            (429, "", .tooMany), (500, "", .unreachable), (200, nil, .unreachable), (400, "<html>", .unreachable),
        ]
        for (status, body, joined) in answers { #expect(await server(status, body).join(flow: flow, name: "Rui") == joined) }
    }
}
