import Foundation

/// How long before each new request, in seconds. After the last one, only the line coming back or the person asks.
private let waits: [TimeInterval] = [1, 2, 4, 8, 16]
/// How many of them go by before the person is told that it didn't come. It goes on being asked for meanwhile.
private let patience = 3
/// The ones to be asked for this soon after one that didn't come wait with it.
private let together: TimeInterval = 1
/// How many that came on screen are on their way at once. The system sends four requests at a time to a server, and counts
/// the time of the ones behind them too: a picture left there would be given up on before it was sent.
private let atOnce = 3

extension NotSaved {
    /// Why a picture didn't come (Link.fetch), in the words of a file that didn't: the same ones for the same cause.
    public init(_ error: any Error) {
        self = switch error {
        case let no as NotSaved: no
        case Link.Failure.offline: .offline
        case Link.Failure.signedOut: .signedOut
        case Link.Failure.refused(_, code: let code?): Int(code).flatMap { NotSaved(status: $0) } ?? .failed
        default: .failed
        }
    }
}

/// The pictures of the conversations, and the ones the network lost on their way, asked for again as the page does
/// (src/renderer/src/lost-pictures.ts), with its waits. Android has the same (LostPictures.ts), and
/// test/mobile-lost-pictures.test.ts holds the three together.
///
/// The ones that come on screen are asked for a few at a time. Once lost, it is one question at a time for all of them: what
/// doesn't bring one makes the others wait too, so a conversation full of pictures asks no more than one of them would.
@MainActor
public final class LostPictures<Shown: Sendable> {
    public enum News: Sendable {
        case here(Shown)
        /// It didn't come, and the person should know. Said each time.
        case missing
    }

    /// A picture on screen.
    @MainActor
    public final class Picture {
        /// What happens to it, until it is forgotten.
        public let news: AsyncStream<News>
        fileprivate let say: AsyncStream<News>.Continuation
        fileprivate let bring: @MainActor () async throws -> Shown
        /// When to ask for it again.
        fileprivate var due = TimeInterval.infinity
        fileprivate var tries = 0
        fileprivate var onScreen = true
        /// The first request.
        fileprivate var first: Task<Void, Never>?
        private weak var all: LostPictures?

        fileprivate init(in all: LostPictures, _ bring: @escaping @MainActor () async throws -> Shown) {
            (news, say) = AsyncStream.makeStream()
            self.all = all
            self.bring = bring
        }

        /// The person wants it now.
        public func ask() { all?.ask(self) }
        /// It isn't on screen anymore.
        public func forget() { all?.forget(self) }
    }

    /// On screen, and not asked for yet, in the order they came.
    private var fresh: [Picture] = []
    private var loading = 0
    /// The ones to be asked for again, in the order they were lost.
    private var lost: [Picture] = []
    private var presses = 0
    /// The one that is being asked for again.
    private var question: (of: Picture, work: Task<Void, Never>)?
    private var resting = false
    private var timer: Task<Void, Never>?
    private let now: @MainActor () -> TimeInterval
    private let rest: @MainActor (TimeInterval) async -> Void

    /// `now` and `rest`: the time that goes by, in seconds, and a wait. The tests have their own.
    public init(now: (@MainActor () -> TimeInterval)? = nil, rest: @escaping @MainActor (TimeInterval) async -> Void = { try? await Task.sleep(for: .seconds($0)) }) {
        let started = ContinuousClock.now
        self.now = now ?? { started.duration(to: .now) / .seconds(1) }
        self.rest = rest
    }

    /// A picture that came on screen. `bring`: only `Link.Failure.offline` says that asking again may bring it.
    public func watch(_ bring: @escaping @MainActor () async throws -> Shown) -> Picture {
        let picture = Picture(in: self, bring)
        fresh.append(picture)
        loadMore()
        return picture
    }

    /// The app is out of sight, or this server was left: what was lost isn't asked for until `back`.
    public func pause() {
        resting = true
        cut()
        plan()
    }

    /// The line is back, or the app: from the first wait again, for the ones given up on too.
    public func back() {
        resting = false
        for picture in lost { (picture.due, picture.tries) = (0, 0) }
        // Now, and not after one that may be lost with the network of before.
        cut()
        plan()
    }

    private func loadMore() {
        while loading < atOnce, !fresh.isEmpty {
            let picture = fresh.removeFirst()
            loading += 1
            picture.first = Task { await load(picture) }
        }
    }

    private func load(_ picture: Picture) async {
        let end = await Self.bring(picture)
        loading -= 1
        loadMore()
        // It left the screen, or the person is asking for it already.
        guard picture.onScreen, !lost.contains(where: { $0 === picture }) else { return }
        if case .lost = end {
            lost.append(picture)
            wait(picture)
            plan()
        } else {
            said(picture, end)
        }
    }

    private func ask(_ picture: Picture) {
        guard picture.onScreen else { return }
        // Before all the others, and the last one pressed before the first.
        presses += 1
        picture.due = -TimeInterval(presses)
        picture.tries = max(picture.tries, patience)
        if !lost.contains(where: { $0 === picture }) { lost.append(picture) }
        cut()
        plan()
    }

    private func forget(_ picture: Picture) {
        picture.onScreen = false
        picture.say.finish()
        fresh.removeAll { $0 === picture }
        picture.first?.cancel()
        lost.removeAll { $0 === picture }
        if question?.of === picture { cut() }
        plan()
    }

    private func cut() {
        question?.work.cancel()
        question = nil
    }

    private enum End { case here(Shown), lost, refused }

    private static func bring(_ picture: Picture) async -> End {
        do { return .here(try await picture.bring()) } catch Link.Failure.offline { return .lost } catch { return .refused }
    }

    private func askAgain(_ picture: Picture) {
        let work = Task {
            let end = await Self.bring(picture)
            // Cut: it is asked for again, or nobody waits for it.
            guard !Task.isCancelled else { return }
            question = nil
            if case .lost = end {
                waitTogether(picture)
            } else {
                lost.removeAll { $0 === picture }
                said(picture, end)
            }
            plan()
        }
        question = (picture, work)
    }

    private func said(_ picture: Picture, _ end: End) {
        picture.tries = 0
        if case .here(let shown) = end { picture.say.yield(.here(shown)) } else { picture.say.yield(.missing) }
    }

    private func wait(_ picture: Picture) {
        picture.due = picture.tries < waits.count ? now() + waits[picture.tries] : .infinity
        picture.tries += 1
        if picture.tries > patience { picture.say.yield(.missing) }
    }

    private func waitTogether(_ unanswered: Picture) {
        // Behind the others next time: it may be the only one the server fails on.
        lost.removeAll { $0 === unanswered }
        lost.append(unanswered)
        // The same network for all: the ones about to be asked for wait too.
        let soon = now() + together
        for picture in lost where picture.due < soon { wait(picture) }
    }

    /// The next one, when the first of them is due.
    private func plan() {
        timer?.cancel()
        timer = nil
        guard !resting, question == nil, let next = lost.min(by: { $0.due < $1.due }), next.due < .infinity else { return }
        let left = next.due - now()
        // Not at once: many that leave the screen together would each start the next one.
        timer = Task { [weak self, rest] in
            if left > 0 { await rest(left) }
            if !Task.isCancelled { self?.askAgain(next) }
        }
    }
}
