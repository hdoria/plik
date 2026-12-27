import Foundation

/// Where this person stopped reading a conversation or a thread, for it to open there again (ReturnPlace.swift): the
/// message at the top of the screen, how far from the top it was, when it was said and the message after it. Never what
/// any of them says. Android's core keeps the same (ReadingPlaces.ts), and the page of the server too.
public struct ReadingPlace: Codable, Hashable, Sendable {
    public let at: Double
    public let id: String
    public let next: String?
    public let offset: Double
    public init(at: Double, id: String, next: String? = nil, offset: Double) {
        self.at = at
        self.id = id
        self.next = next
        self.offset = offset
    }
}

/// What the screen shows of a list: from the top of what is in it to the top of the screen, and how tall each is.
public struct ListView: Hashable, Sendable {
    public var top: Double
    public var height: Double
    public var content: Double
    public init(top: Double = 0, height: Double = 0, content: Double = 0) {
        self.top = top
        self.height = height
        self.content = content
    }

    /// Closer than this to the end of the list is at its end, and that is where it opens anyway.
    static let nearEnd = 60.0
    /// What is left below the screen.
    public var below: Double { content - height - top }
    public var atEnd: Bool { below <= Self.nearEnd }
    /// Far enough from the end for a way back to it, by the page's rule.
    public var far: Bool { height > 0 && below > height / 2 }
}

/// A message in the list, measured from the top of what is in it.
public struct ListRow: Sendable {
    public let at: Double
    public let id: String
    public let top: Double
    public let bottom: Double
    public init(at: Double, id: String, top: Double, bottom: Double) {
        self.at = at
        self.id = id
        self.top = top
        self.bottom = bottom
    }
}

/// Where the person is in a list now.
public enum ReadingSpot: Hashable, Sendable {
    case end
    case at(ReadingPlace)

    /// Nil: the list isn't drawn, and says nothing. `atEnd`: it is kept at its end, wherever it is while it grows.
    public init?(_ rows: [ListRow], in view: ListView, atEnd: Bool = false) {
        guard view.height > 0, !rows.isEmpty else { return nil }
        guard !atEnd, !view.atEnd, let first = rows.firstIndex(where: { $0.bottom > view.top }) else {
            self = .end
            return
        }
        let row = rows[first]
        let next = first + 1 < rows.count ? rows[first + 1].id : nil
        self = .at(ReadingPlace(at: row.at, id: row.id, next: next, offset: row.top - view.top))
    }
}

/// The places of one person on one server.
@MainActor
public final class ReadingPlaces {
    /// One time a list was open. What it says of where the person is counts until something newer than it does away with it.
    public struct Visit: Sendable {
        let name: String
        let opened: Int
    }
    private struct Named: Codable {
        let name: String
        let place: ReadingPlace
    }
    /// What is written on the phone: whose the places are, and each with its name, the one left last at the end.
    private struct Kept: Codable {
        let person: String
        let places: [Named]
    }

    private static let most = 40
    /// How many times what the phone kept of each server was erased.
    private static var erasures: [String: Int] = [:]

    private let server: String
    private let save: (Data?) -> Void
    /// Whose the phone is now. Nil: nobody said yet, and nothing is kept.
    private var person: String?
    private var owner: String?
    private var places: [Named]
    private var erased: Int
    private var clock = 0
    /// Until when the lists that were open don't count any more: all of them, those of a conversation, or one's.
    private var over: [String: Int] = [:]
    private var allOver = 0

    /// `kept`: the file as it was written, and `save` writes the next one. Nil: there is none.
    public init(server: String, kept: Data?, person: String?, save: @escaping (Data?) -> Void) {
        let before = kept.flatMap { try? JSONDecoder().decode(Kept.self, from: $0) }
        self.server = server
        self.save = save
        self.person = person
        owner = before?.person
        places = before?.places ?? []
        erased = Self.erasures[server, default: 0]
    }

    /// A conversation, or a thread of it: the name says which conversation, to drop them together.
    public nonisolated static func name(_ conversationId: String, thread: String?) -> String {
        thread.map { "thread/\(conversationId)/\($0)" } ?? "chat/\(conversationId)"
    }
    private static func conversation(of name: String) -> String {
        let parts = name.split(separator: "/", omittingEmptySubsequences: false)
        return parts.count > 1 ? String(parts[1]) : ""
    }

    /// What the phone kept of this server goes: a list still open, or a write on its way, puts nothing back.
    public static func erase(_ server: String) { erasures[server, default: 0] += 1 }

    private func write() {
        guard erased == Self.erasures[server, default: 0] else { return }
        guard let owner, !places.isEmpty else { return save(nil) }
        save(try? JSONEncoder().encode(Kept(person: owner, places: places)))
    }

    private func drop(_ mine: (String) -> Bool) {
        let left = places.filter { !mine($0.name) }
        guard left.count < places.count else { return }
        places = left
        write()
    }

    private func counts(_ visit: Visit) -> Bool {
        visit.opened > allOver && visit.opened > over[visit.name, default: 0]
            && visit.opened > over[Self.conversation(of: visit.name), default: 0]
    }

    /// Where this person stopped there.
    public func of(_ name: String) -> ReadingPlace? {
        guard let person, person == owner else { return nil }
        return places.first { $0.name == name }?.place
    }

    /// A list opened.
    public func visit(_ name: String) -> Visit {
        clock += 1
        return Visit(name: name, opened: clock)
    }

    /// Where the person is in it now. At its end nothing is kept: it opens there anyway.
    public func keep(_ visit: Visit, _ spot: ReadingSpot) {
        guard let person, counts(visit) else { return }
        places = person == owner ? places.filter { $0.name != visit.name } : []
        if case .at(let place) = spot { places.append(Named(name: visit.name, place: place)) }
        places = places.suffix(Self.most)
        owner = person
        write()
    }

    /// Someone who opens a notice comes for what just arrived, not to go on reading: there and, for a thread, in its conversation.
    public func notice(_ conversationId: String, thread: String?) {
        clock += 1
        let names: Set = [Self.name(conversationId, thread: nil), Self.name(conversationId, thread: thread)]
        for name in names { over[name] = clock }
        drop(names.contains)
    }

    /// This person lost the conversation.
    public func forget(_ conversationId: String) {
        clock += 1
        over[conversationId] = clock
        drop { Self.conversation(of: $0) == conversationId }
    }

    /// The server said who this is and what they read: someone else's places go, and those of a conversation lost meanwhile.
    public func opened(_ person: String?, _ conversations: Set<String>) {
        if self.person != nil, person != self.person {
            clock += 1
            allOver = clock
        }
        self.person = person
        let mine = person != nil && person == owner
        drop { !mine || !conversations.contains(Self.conversation(of: $0)) }
    }

    /// Signed out, or removed: nothing stays, and nothing more is kept until the server says who comes in.
    public func left() {
        clock += 1
        allOver = clock
        person = nil
        owner = nil
        places = []
        erased = Self.erasures[server, default: 0]
        write()
    }
}
