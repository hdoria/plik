import Foundation

/// A message, for what is asked of it here: which one, and when it was said.
public protocol Said {
    var at: Double { get }
    var id: String { get }
}
extension Message: Said {}

/// One list on its way back to the message someone was reading when they left (ReadingPlaces.swift), or to the nearest one
/// still there once that one is known to be gone. "Not in the list" alone doesn't say which: it can also be further back,
/// on a page still to come. Asked for the messages back to it (`olderMessages` with `through`), the server brings it if it
/// exists, so an answer without it settles the question. At most two are asked for: that message, and the one that was
/// after it. Android's core decides the same (ReturnPlace.ts), by the page's rule.
@MainActor
public final class Returning {
    /// `end`: none of them is near.
    public enum Goal: Hashable, Sendable {
        case end
        case row(String, offset: Double)

        public var id: String? {
            if case .row(let id, _) = self { id } else { nil }
        }
    }

    private nonisolated static let most = 2
    /// The rows around it take their real height a moment after they are drawn.
    private nonisolated static let settles: TimeInterval = 1

    private let saved: ReadingPlace?
    private let root: String?
    private var goal: Goal?
    private var asks = most
    private var over = false
    private var arrival: TimeInterval?

    /// `saved` nil: there is nowhere to go back to, or the person came for something else. It opens at its end.
    /// `root`: the message a thread is about, which is there whatever is still missing after it.
    public init(_ saved: ReadingPlace?, root: String? = nil) {
        self.saved = saved
        self.root = root
    }

    /// `cut`: there is more before the first message. `asks`: what is left to ask the server for. Nil: not known until then.
    nonisolated static func goal(_ rows: [some Said], _ saved: ReadingPlace, asks: Int, cut: Bool, root: String? = nil) -> Goal? {
        if rows.contains(where: { $0.id == saved.id }) { return .row(saved.id, offset: saved.offset) }
        if asks == most { return nil }
        if let next = saved.next, rows.contains(where: { $0.id == next }) { return .row(next, offset: 0) }
        // Both gone: by when it was said, if what is here goes back that far.
        let said = rows.filter { $0.id != root }
        let later = said.firstIndex { $0.at >= saved.at }
        if let row = later.map({ said[$0] }) ?? said.last, later != 0 || !cut { return .row(row.id, offset: 0) }
        return asks > 0 && saved.next != nil ? nil : .end
    }

    /// The place is still to be known.
    public var looking: Bool { saved != nil && goal == nil && !over }

    /// What is on the screen is where the person is. Before that, it is not where they stopped.
    public var there: Bool { saved == nil || over || arrival != nil }

    /// Where to go. `known`: the messages came from the server, and not only from the copy on the phone, which says nothing
    /// of what it lacks. Once the list is on it, it is that one: what comes or goes after doesn't move it.
    @discardableResult
    public func find(_ rows: [some Said], cut: Bool, known: Bool) -> Goal? {
        if arrival == nil, let id = goal?.id, !rows.contains(where: { $0.id == id }) { goal = nil }
        if let saved, looking {
            goal = Self.goal(rows, saved, asks: !known ? Self.most : cut ? asks : 0, cut: cut, root: root)
        }
        return goal
    }

    /// The message to ask the server for.
    public var through: String? {
        guard let saved, looking else { return nil }
        return asks == Self.most ? saved.id : saved.next
    }

    /// The server answered about this one. No answer is no news: nothing is decided, and the place stays kept.
    public func answered(_ id: String) {
        if id == through { asks -= 1 }
    }

    /// The list is on it.
    public func arrived(_ now: TimeInterval) {
        if arrival == nil { arrival = now }
    }

    /// The list still holds the message where it was, while the rows around it settle.
    public func holds(_ now: TimeInterval) -> Bool {
        guard let arrival, !over else { return false }
        return now - arrival < Self.settles
    }

    /// The person scrolled, or something else took the list: what is found later doesn't move them.
    public func stop() { over = true }

    /// How many of the last messages to draw: what was asked for, and never less than what goes back to each of these.
    public nonisolated static func rows(_ rows: [some Said], asked: Int, backTo ids: [String?]) -> Int {
        ids.compactMap { id in rows.firstIndex { $0.id == id }.map { rows.count - $0 } }.reduce(asked, max)
    }

    /// Whether a new last message takes the list to its end: for who is there, and for who wrote it here. One that came with
    /// the whole state (`live` false: the line was not up before it) was written while the person was away.
    public nonisolated static func newTakesToEnd(atEnd: Bool, live: Bool, mine: Bool) -> Bool { atEnd || (mine && live) }
}
