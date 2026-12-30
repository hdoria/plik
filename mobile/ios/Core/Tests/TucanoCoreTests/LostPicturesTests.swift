import Foundation
import Testing
@testable import TucanoCore

/// A clock of the test's own: nothing waits for real.
@MainActor private final class Clock {
    private(set) var now: TimeInterval = 0
    private var waiting: [(until: TimeInterval, go: CheckedContinuation<Void, Never>)] = []

    func rest(_ seconds: TimeInterval) async {
        let until = now + seconds
        await withCheckedContinuation { waiting.append((until, $0)) }
    }

    /// Lets this much time go by, stopping wherever something waits for.
    func pass(_ seconds: TimeInterval) async {
        let end = now + seconds
        await settle()
        while let next = waiting.min(by: { $0.until < $1.until }), next.until <= end {
            now = max(now, next.until)
            waiting.removeAll { $0.until <= now ? { $0.go.resume(); return true }($0) : false }
            await settle()
        }
        now = end
        await settle()
    }

    func settle() async { for _ in 0 ..< 60 { await Task.yield() } }

    /// Nothing is left waiting for a time that won't come.
    func stop() {
        for one in waiting { one.go.resume() }
        waiting = []
    }
}

@MainActor @Suite("The pictures that the network lost")
struct LostPicturesTests {
    enum Answer { case brings, loses, refuses, holds }

    /// A server that answers as the test says, and the pictures on screen.
    @MainActor final class Scene {
        fileprivate let clock = Clock()
        let there: LostPictures<String>
        var answer = Answer.loses
        /// What was asked for, in order, and when.
        private(set) var asked: [(name: String, at: TimeInterval)] = []
        /// The ones that end when the test says.
        private(set) var holding: [(name: String, end: CheckedContinuation<String, Error>?)] = []
        /// The ones let go while they were held.
        private(set) var cut: [String] = []
        private(set) var said: [String: [String]] = [:]
        private var hearing: [Task<Void, Never>] = []

        init() {
            let clock = clock
            there = LostPictures(now: { clock.now }, rest: { await clock.rest($0) })
        }

        @discardableResult func show(_ name: String) -> LostPictures<String>.Picture {
            let picture = there.watch { [weak self] in
                guard let self else { throw Link.Failure.gone }
                asked.append((name, clock.now))
                switch answer {
                case .brings: return name
                case .loses: throw Link.Failure.offline
                case .refuses: throw Link.Failure.refused("HTTP 404")
                case .holds:
                    let mine = holding.count
                    return try await withTaskCancellationHandler {
                        try await withCheckedThrowingContinuation { self.holding.append((name, $0)) }
                    } onCancel: { Task { @MainActor in self.cut.append(name); self.ends(mine, .failure(URLError(.cancelled))) } }
                }
            }
            hearing.append(Task { [weak self] in
                for await news in picture.news {
                    if case .here(let came) = news { self?.said[name, default: []].append("here \(came)") } else { self?.said[name, default: []].append("missing") }
                }
            })
            return picture
        }

        func brings(_ n: Int) async { ends(n, .success(holding[n].name)); await clock.settle() }
        func loses(_ n: Int) async { ends(n, .failure(Link.Failure.offline)); await clock.settle() }
        /// One that was let go has ended already.
        private func ends(_ n: Int, _ how: Result<String, Error>) {
            holding[n].end?.resume(with: how)
            holding[n].end = nil
        }
        func times(_ name: String) -> [TimeInterval] { asked.filter { $0.name == name }.map(\.at) }
        func forgetAsked() { asked = [] }
        func end() {
            there.pause()
            for one in hearing { one.cancel() }
            clock.stop()
        }
    }

    private let scene = Scene()

    @Test("one is asked for again, each time after a longer wait, up to a limit") func waits() async {
        defer { scene.end() }
        scene.show("a")
        await scene.clock.pass(6.9)
        #expect(scene.said["a"] == nil) // until the third is lost too, it may only be a moment without a network
        await scene.clock.pass(600)
        #expect(scene.times("a") == [0, 1, 3, 7, 15, 31])
        #expect(scene.said["a"] == ["missing", "missing", "missing"])
    }

    @Test("one that comes is asked for no more") func comes() async {
        defer { scene.end() }
        scene.show("a")
        await scene.clock.pass(2)
        scene.answer = .brings
        await scene.clock.pass(600)
        #expect(scene.times("a") == [0, 1, 3])
        #expect(scene.said["a"] == ["here a"])
    }

    @Test("the line is back: one given up on is asked for at once, from the first wait again") func back() async {
        defer { scene.end() }
        scene.show("a")
        await scene.clock.pass(100)
        scene.forgetAsked()
        scene.there.back()
        await scene.clock.pass(600)
        #expect(scene.times("a") == [100, 101, 103, 107, 115, 131])
        scene.answer = .brings
        scene.there.back()
        await scene.clock.pass(0)
        #expect(scene.said["a"]?.last == "here a")
    }

    @Test("the line is back: one on its way over the network of before is let go") func cut() async {
        defer { scene.end() }
        scene.show("a")
        await scene.clock.pass(0.5)
        scene.answer = .holds
        await scene.clock.pass(1)
        scene.there.back()
        await scene.clock.pass(0)
        #expect(scene.holding.count == 2)
        await scene.brings(0)
        #expect(scene.said["a"] == nil)
        await scene.brings(1)
        #expect(scene.said["a"] == ["here a"])
    }

    @Test("with the app out of sight nothing is asked for, and it is at once when it comes back") func outOfSight() async {
        defer { scene.end() }
        scene.show("a")
        await scene.clock.pass(0.5)
        scene.there.pause()
        await scene.clock.pass(600)
        #expect(scene.times("a") == [0])
        scene.there.back()
        await scene.clock.pass(1.1)
        #expect(scene.times("a") == [0, 600.5, 601.5])
    }

    @Test("one that left the screen is asked for no more, and says nothing") func left() async {
        defer { scene.end() }
        let picture = scene.show("a")
        await scene.clock.pass(0.5)
        scene.answer = .holds
        let coming = scene.show("b")
        await scene.clock.pass(1)
        #expect(scene.holding.map(\.name) == ["b", "a"])
        picture.forget()
        coming.forget()
        await scene.brings(0)
        await scene.loses(1)
        scene.there.back()
        picture.ask()
        await scene.clock.pass(600)
        #expect(scene.asked.count == 3)
        #expect(scene.said == [:])
    }

    @Test("a refusal is said at once, and only the person asks about it again") func refusal() async {
        defer { scene.end() }
        scene.answer = .refuses
        let picture = scene.show("a")
        await scene.clock.pass(0)
        #expect(scene.said["a"] == ["missing"])
        scene.there.back()
        await scene.clock.pass(600)
        #expect(scene.times("a") == [0])
        picture.ask()
        await scene.clock.pass(600)
        #expect(scene.times("a") == [0, 600])
        #expect(scene.said["a"] == ["missing", "missing"])
    }

    @Test("a refusal after the network lost it ends the wait too") func refusedLater() async {
        defer { scene.end() }
        scene.show("a")
        await scene.clock.pass(0.5)
        scene.answer = .refuses
        await scene.clock.pass(600)
        #expect(scene.times("a") == [0, 1])
        #expect(scene.said["a"] == ["missing"])
    }

    @Test("a sign-in that is over, and a file that is no picture, are refusals", arguments: [Link.Failure.signedOut as any Error, CocoaError(.fileReadCorruptFile)]) func others(_ why: any Error) async {
        defer { scene.end() }
        var times = 0
        let picture = scene.there.watch { times += 1; throw why }
        await scene.clock.pass(600)
        #expect(times == 1)
        picture.forget()
        var said = 0
        for await _ in picture.news { said += 1 }
        #expect(said == 1)
    }

    @Test("many that come on screen together are asked for three at a time") func fewAtATime() async {
        defer { scene.end() }
        scene.answer = .holds
        for n in 0 ..< 20 { scene.show("p\(n)") }
        await scene.clock.pass(600)
        #expect(scene.holding.map(\.name) == ["p0", "p1", "p2"])
        await scene.brings(1)
        await scene.loses(0)
        #expect(scene.holding.map(\.name) == ["p0", "p1", "p2", "p3", "p4"])
    }

    @Test("many that leave the screen together are let go, and nothing is asked for in their place") func leaveTogether() async {
        defer { scene.end() }
        let first = (0 ..< 20).map { scene.show("p\($0)") }
        await scene.clock.pass(0)
        #expect(scene.asked.count == 20)
        scene.answer = .holds
        await scene.clock.pass(1)
        let fresh = (0 ..< 20).map { scene.show("n\($0)") }
        await scene.clock.pass(0)
        #expect(scene.holding.map(\.name) == ["p0", "n0", "n1", "n2"])
        for picture in first + fresh { picture.forget() }
        await scene.clock.pass(600)
        #expect(scene.asked.count == 24)
        #expect(scene.cut.sorted() == ["n0", "n1", "n2", "p0"])
    }

    @Test("many lost together are asked for one at a time") func oneAtATime() async {
        defer { scene.end() }
        let names = (0 ..< 20).map { "p\($0)" }
        for name in names { scene.show(name) }
        await scene.clock.pass(0)
        scene.answer = .holds
        await scene.clock.pass(600)
        for n in names.indices {
            #expect(scene.holding.count == n + 1)
            await scene.brings(n)
        }
        #expect(scene.holding.map(\.name) == names)
    }

    @Test("one lost while another is on its way waits for it") func meanwhile() async {
        defer { scene.end() }
        scene.show("a")
        await scene.clock.pass(0)
        scene.answer = .holds
        await scene.clock.pass(1)
        scene.answer = .loses
        scene.show("b")
        await scene.clock.pass(600)
        #expect(scene.holding.count == 1)
        #expect(scene.times("b") == [1])
        await scene.brings(0)
        #expect(scene.times("b") == [1, 601])
    }

    @Test("many lost together wait together: the one that doesn't come speaks for the others") func waitTogether() async {
        defer { scene.end() }
        for n in 0 ..< 20 { scene.show("p\(n)") }
        await scene.clock.pass(0)
        scene.forgetAsked()
        await scene.clock.pass(600)
        #expect(scene.asked.map(\.at) == [1, 3, 7, 15, 31])
        #expect(Set(scene.asked.map(\.name)).count == 5) // one the server fails on doesn't hold the others
    }

    @Test("the person's goes before all the others, and says at once that it didn't come") func person() async {
        defer { scene.end() }
        scene.show("a")
        let picture = scene.show("b")
        await scene.clock.pass(0.5)
        scene.answer = .holds
        await scene.clock.pass(0.6)
        #expect(scene.holding.map(\.name) == ["a"])
        picture.ask()
        await scene.clock.pass(0)
        #expect(scene.holding.map(\.name) == ["a", "b"])
        await scene.loses(0) // the one that was cut
        #expect(scene.said == [:])
        await scene.loses(1)
        #expect(scene.said == ["b": ["missing"]])
    }
}
