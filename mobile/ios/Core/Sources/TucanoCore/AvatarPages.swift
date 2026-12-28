import Foundation

/// The pages that draw the agents' characters (Avatars.tsx). The system ends them to free memory, and one more is enough
/// then. What ends each page it's in would go on without end.
public enum AvatarPages {
    /// How many can end on the same drawing, or one right after the other on the same character that moves.
    public static let most = 3
}

/// The still drawings a hidden page has to make, and when it takes another page. Each page has a number: what one that
/// already ended still says changes nothing in the one that came after it.
public struct DrawingDesk<Drawing: Hashable & Sendable>: Sendable {
    private struct Wait {
        let drawing: Drawing
        /// The page it was asked of.
        var on: Int?
        /// How many pages ended on it.
        var ended = 0
    }

    /// The app is in the background, where the system would end each page.
    public var away = false
    /// The ones with no answer yet, in the order they came.
    private var waiting: [Wait] = []
    /// The ones a screen isn't to ask for again: on their way, drawn, or given up on.
    private var asked: Set<Drawing> = []
    private var page: Int?
    private var loaded = false
    private var pages = 0
    public init() {}

    /// A screen has no picture of it. False: it's on its way, or as many pages as can ended on it, and it isn't asked for
    /// again until the app opens.
    public mutating func wants(_ drawing: Drawing) -> Bool { asked.insert(drawing).inserted }

    /// It isn't kept on the phone: a page has to make it.
    public mutating func make(_ drawing: Drawing) { waiting.append(Wait(drawing: drawing)) }

    /// The number of the page to open now. Nil: there's one, nothing waits for it, or the app is in the background.
    public mutating func opens() -> Int? {
        guard page == nil, !away, !waiting.isEmpty else { return nil }
        pages += 1
        page = pages
        loaded = false
        return pages
    }

    public mutating func loaded(_ number: Int) {
        if number == page { loaded = true }
    }

    /// What to ask the page for now. What a page ended on goes one at a time: one that ends them all takes no other with it.
    public mutating func asks() -> [Drawing] {
        guard let page, loaded else { return [] }
        var now: [Drawing] = []
        for i in waiting.indices where waiting[i].on != page {
            if waiting[i].ended > 0, waiting.contains(where: { $0.ended > 0 && $0.on == page }) { continue }
            waiting[i].on = page
            now.append(waiting[i].drawing)
        }
        return now
    }

    /// The page made it, or said it can't: a screen that draws again may ask for that one again.
    public mutating func answered(_ drawing: Drawing, made: Bool) {
        guard let i = waiting.firstIndex(where: { $0.drawing == drawing }) else { return }
        waiting.remove(at: i)
        if !made { asked.remove(drawing) }
    }

    /// The page ended, or didn't load. One that never loaded was what all of them waited for.
    public mutating func ended(_ number: Int) {
        guard number == page else { return }
        for i in waiting.indices where !loaded || waiting[i].on == number { waiting[i].ended += 1 }
        waiting.removeAll { $0.ended >= AvatarPages.most }
        page = nil
    }
}

/// The page of one character that moves: the mood it goes by, and whether another page takes its place when it ends.
public struct LivePage: Sendable {
    /// A screen can stay open for days and lose its page many times: only one that ends this soon counts as the
    /// character's doing.
    static let soon: Duration = .seconds(30)

    /// How the character is now.
    public var mood: String
    /// The app is in the background, where the system would end each page.
    public var away: Bool
    /// The mood the page has. Nil: there's no page.
    private var shown: String?
    private var loaded = false
    private var since: ContinuousClock.Instant?
    /// How many pages in a row ended soon after they came.
    private var early = 0

    public init(mood: String, away: Bool) {
        self.mood = mood
        self.away = away
    }

    /// As many pages as can ended one right after the other: the still drawing goes in its place.
    public var still: Bool { early >= AvatarPages.most }

    /// The mood to open a page with now. Nil: there's one, the app is in the background, or it's `still`.
    public mutating func opens(at now: ContinuousClock.Instant) -> String? {
        guard shown == nil, !away, !still else { return nil }
        shown = mood
        loaded = false
        since = now
        return mood
    }

    public mutating func ready() { loaded = true }

    /// The mood to tell the page, which can't be told any before it loads. Nil: it has the one of now.
    public mutating func tells() -> String? {
        guard loaded, let shown, shown != mood else { return nil }
        self.shown = mood
        return mood
    }

    /// The page ended, or didn't load.
    public mutating func ended(at now: ContinuousClock.Instant) {
        guard shown != nil, let since else { return }
        early = now - since < Self.soon ? early + 1 : 0
        shown = nil
    }
}
