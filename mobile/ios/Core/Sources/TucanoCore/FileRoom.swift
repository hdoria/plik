import Foundation
import Observation

// The room the files of the chats take (docs/server.md, "The room for files"), as the page shows it (AttachmentRoom.tsx):
// everybody's for who runs the installation, who may free some of it, and each person's own. The server decides again on
// every call. None of it is kept on the phone: it names files, and who has how much. (FileRoom.ts on Android)

public enum FileRoomSize {
    private static let units = ["B", "KB", "MB", "GB"]

    /// How much room files take, as a person reads it (room-size.ts).
    public static func said(_ bytes: Double, _ locale: Locale) -> String {
        var (amount, unit) = (bytes, 0)
        while amount >= 1024, unit < units.count - 1 {
            amount /= 1024
            unit += 1
        }
        // A tenth of a megabyte tells two files apart. A tenth of a kilobyte tells nothing.
        let style = FloatingPointFormatStyle<Double>(locale: locale).precision(.fractionLength(0...(unit > 1 ? 1 : 0))).rounded(rule: .toNearestOrAwayFromZero)
        return "\(amount.formatted(style)) \(units[unit])"
    }

    /// How much of it is gone, never 100 while there is still some left.
    public static func percent(_ used: Double, of limit: Double) -> Int { used >= limit ? 100 : Int(used / limit * 100) }
}

/// Files that whoever asked may take away at once. `mark` stands for exactly these: a confirmation brings it back.
public struct RoomPart: Decodable, Hashable, Sendable {
    public let bytes: Double
    public let files: Int
    public let mark: String

    enum K: String, CodingKey { case bytes, files, mark }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        bytes = try c.decode(Double.self, forKey: .bytes)
        files = try c.decode(Int.self, forKey: .files)
        mark = try c.decode(String.self, forKey: .mark)
        guard files > 0 else { throw DecodingError.dataCorruptedError(forKey: .files, in: c, debugDescription: "nothing to take away") }
    }
}

/// What one person could delete themselves, wherever it is.
public struct PersonRoom: Decodable, Identifiable, Hashable, Sendable {
    public let id: String
    public let name: String
    public let used: Double
    public let suspended: Bool
    /// Of it, what is in conversations whoever asked doesn't read. nil: nothing is.
    public let unseen: Double?
    /// The same, when they may take it away.
    public let part: RoomPart?

    enum K: String, CodingKey { case id, name, used, suspended, unseen, part }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        used = try c.decode(Double.self, forKey: .used)
        suspended = c.value(.suspended, false)
        unseen = c.maybe(.unseen)
        part = c.maybe(.part)
    }
}

/// Everybody's, for who runs the installation. It names no file and no conversation.
public struct FileRoomReport: Decodable, Hashable, Sendable {
    /// The most everybody's files may take, and one person's.
    public let limit: Double
    public let personLimit: Double
    public let used: Double
    /// When it was added up, by the server's clock. What arrived later never goes with what is confirmed.
    public let until: Double
    /// Who has any, the most first.
    public let people: [PersonRoom]
    /// What nobody can delete on its own.
    public let team: Double
    public let teamPart: RoomPart?

    enum K: String, CodingKey { case limit, personLimit, used, until, people, team, part }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        limit = try roomOf(c, .limit)
        personLimit = try c.decode(Double.self, forKey: .personLimit)
        used = try c.decode(Double.self, forKey: .used)
        until = try c.decode(Double.self, forKey: .until)
        guard until == until.rounded(), abs(until) <= 9_007_199_254_740_991 else { throw DecodingError.dataCorruptedError(forKey: .until, in: c, debugDescription: "not a time") }
        people = try c.decode([JSON].self, forKey: .people).compactMap { try? $0.decode(PersonRoom.self) }
        let nobody = try c.nestedContainer(keyedBy: K.self, forKey: .team)
        team = try nobody.decode(Double.self, forKey: .used)
        teamPart = nobody.maybe(.part)
    }

    /// What is taken where files of this person, or with nil the team's, may be: as much as before, when they only change hands.
    fileprivate func among(_ person: PersonRoom?) -> Double {
        guard let person else { return used }
        return team + (people.first { $0.id == person.id }?.used ?? 0)
    }
}

/// A message with files that count for whoever asked.
public struct LargestFiles: Decodable, Identifiable, Hashable, Sendable {
    public let messageId: String
    public let conversationId: String
    public let at: Double
    public let bytes: Double
    public let names: [String]
    /// Who made them, when it was an agent: they go with the conversation.
    public let agentId: String?
    public var id: String { messageId }
}

/// One's own, and the messages whose files take the most.
public struct MyFileRoom: Decodable, Hashable, Sendable {
    public let limit: Double
    public let used: Double
    public let largest: [LargestFiles]

    enum K: String, CodingKey { case limit, used, largest }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        limit = try roomOf(c, .limit)
        used = try c.decode(Double.self, forKey: .used)
        largest = c.value(.largest, [JSON]()).compactMap { try? $0.decode(LargestFiles.self) }
    }
}

private func roomOf<K>(_ c: KeyedDecodingContainer<K>, _ key: K) throws -> Double {
    let limit = try c.decode(Double.self, forKey: key)
    guard limit > 0 else { throw DecodingError.dataCorruptedError(forKey: key, in: c, debugDescription: "there is no room") }
    return limit
}

/// What is about to go, as it was when it was asked for.
public struct RoomAsked: Sendable {
    public let part: RoomPart
    /// nil: what only the team has.
    public let person: PersonRoom?
    public let until: Double
    /// What was taken then where these may be (`among`).
    fileprivate let among: Double
    /// Until when whoever asked may still free it.
    fileprivate let leave: Int

    /// What came of it with the answer lost, by a report from after. nil: that one doesn't settle it.
    fileprivate func came(of report: FileRoomReport) -> RoomFreed? {
        let theirs = person.flatMap { asked in report.people.first { $0.id == asked.id } }
        let now = person == nil ? report.teamPart : theirs?.part
        if now?.mark == part.mark { return .kept }
        let left = person == nil ? report.team : theirs?.unseen ?? 0
        // With as much as before, they may only count for the team or for someone now, or be where whoever asked reads.
        return left == 0 && report.among(person) < among ? .done(bytes: part.bytes, files: part.files) : nil
    }
}

/// What came of it. No files: there was nothing left of it. Busy: it wasn't sent. Kept: the answer was lost, and the files are
/// still there. Stale: the person signed out meanwhile, or lost the role before it was known, and there is no one to tell.
/// Failed: the server's no, or nobody knows.
public enum RoomFreed: Sendable { case done(bytes: Double, files: Int), busy, kept, stale, failed(any Error) }

/// What some screen shows now, as the server last said it. Out of every screen, nothing of it stays.
@MainActor @Observable
public final class RoomOnScreen<Said: Sendable> {
    private var said: Said?
    private var failed = false
    /// What is here isn't so any more, and waits only for what comes in its place.
    @ObservationIgnored private var old = false
    @ObservationIgnored private var screens = 0
    /// Goes up when nothing of it stays: what is on its way is no one's.
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private var reads = Reread()
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private let may: @MainActor () -> Bool
    @ObservationIgnored private let fetch: @MainActor () async throws -> Said

    fileprivate init(_ may: @escaping @MainActor () -> Bool, _ fetch: @escaping @MainActor () async throws -> Said) { (self.may, self.fetch) = (may, fetch) }

    /// Whoever is signed in may see it now.
    public var there: Bool { may() }

    /// nil until the server says, and for whoever may not read it now.
    public var view: Said? { may() ? said : nil }

    /// The last reading failed: what was said before stays, unless it is known to be old or the server said no to it.
    public var lost: Bool { may() && failed }

    /// A screen shows it, until it calls `hide`.
    public func show() {
        screens += 1
        read()
    }

    public func hide() {
        guard screens > 0 else { return }
        screens -= 1
        if screens == 0 { forget() }
    }

    /// Again. What comes back ends when what is here is from after it was asked for.
    @discardableResult
    public func read() -> Task<Void, Never>? {
        if screens > 0, may(), reads.ask() {
            let asked = turn
            reading = Task { await take(asked) }
        }
        return reading
    }

    /// An answer on its way may be from before something that matters to it: it doesn't count. `old`: nor does what is here.
    @discardableResult
    public func doubt(old: Bool = false) -> Task<Void, Never>? {
        guard may() else {
            forget()
            return nil
        }
        reads.told()
        if old { self.old = true }
        return read()
    }

    /// What is there now, read again for someone who waits for it, also with no screen left. nil: it couldn't be read.
    fileprivate func now() async -> Said? {
        screens += 1
        defer { hide() }
        await doubt(old: true)?.value
        return view
    }

    /// Nothing of it stays, nor what is on its way.
    fileprivate func forget() {
        (said, failed, old) = (nil, false, false)
        turn += 1
        reads = Reread()
        reading = nil
    }

    private func take(_ asked: Int) async {
        while asked == turn {
            let answer: Result<Said, any Error>
            do { answer = .success(try await fetch()) } catch { answer = .failure(error) }
            guard asked == turn else { return }
            let (keep, again) = reads.ended()
            if keep {
                switch answer {
                case .success(let found): (said, failed) = (found, false)
                case .failure(let error):
                    if old || refused(error) { said = nil }
                    failed = true
                }
                old = false
            }
            guard again, may(), reads.ask() else { return }
        }
    }
}

/// The room for files on the screens now, and what is taken away to make some.
@MainActor @Observable
public final class FileRoomBook {
    /// Everybody's, for who runs the installation.
    @ObservationIgnored public let all: RoomOnScreen<FileRoomReport>
    /// One's own.
    @ObservationIgnored public let mine: RoomOnScreen<MyFileRoom>
    /// Some is on its way out, or what is left hasn't come yet.
    public private(set) var busy = false
    /// Goes up when the person signs out: an answer asked before is no one's.
    @ObservationIgnored private var session = 0
    /// Goes up when they may free no more: what was asked before is asked again, also if they may once more.
    private var leave = 0
    @ObservationIgnored private weak var line: (any LimitLine)?

    public init(_ line: any LimitLine) {
        self.line = line
        all = RoomOnScreen({ [weak line] in line.map { $0.you != nil && $0.isAdmin && $0.serves("attachmentRoom") } ?? false }) { [weak line] in
            let answer = try await line?.request("attachmentRoom", [:])
            return try ((answer ?? nil) ?? .null).decode(FileRoomReport.self)
        }
        mine = RoomOnScreen({ [weak line] in line.map { $0.you != nil && $0.serves("myAttachmentRoom") } ?? false }) { [weak line] in
            let answer = try await line?.request("myAttachmentRoom", [:])
            return try ((answer ?? nil) ?? .null).decode(MyFileRoom.self)
        }
    }

    /// They may free some: how much of what, the server says in each part.
    public var frees: Bool { all.there && line?.serves("releaseAttachmentRoom") == true }

    /// What to confirm of a report on the screen. nil: none of it is theirs to free. `person` nil: what only the team has.
    public func asks(_ report: FileRoomReport, _ person: PersonRoom?) -> RoomAsked? {
        guard frees, !busy, let part = person == nil ? report.teamPart : person?.part else { return nil }
        return RoomAsked(part: part, person: person, until: report.until, among: report.among(person), leave: leave)
    }

    /// It may still be confirmed: not after the person signed out, or lost the role, even if they have it again.
    public func stands(_ asked: RoomAsked) -> Bool { frees && asked.leave == leave }

    /// Takes away what was confirmed, or nothing. One at a time, and the next only from what is left.
    public func free(_ asked: RoomAsked) async -> RoomFreed {
        guard !busy, stands(asked) else { return .busy }
        let mine = session
        busy = true
        let end = await release(asked)
        guard mine == session else { return .stale }
        if case .failed(let error) = end, !refused(error) {
            // It may have gone: what is there now says so, before anyone is told.
            let now = await all.now()
            guard mine == session else { return .stale }
            busy = false
            return all.there ? now.flatMap { asked.came(of: $0) } ?? end : .stale
        }
        // Also after a no: it may not be what it was.
        let reading = all.doubt(old: true)
        Task {
            await reading?.value
            if mine == session { busy = false }
        }
        return end
    }

    /// Who may read and free it may have changed (a snapshot came, or the people did): an answer from before doesn't count.
    public func doubt() {
        if !frees { leave += 1 }
        all.doubt()
        mine.doubt()
    }

    /// Signed out: nothing stays, nor what is still on its way.
    public func left() {
        session += 1
        leave += 1
        busy = false
        all.forget()
        mine.forget()
    }

    private func release(_ asked: RoomAsked) async -> RoomFreed {
        struct Gone: Decodable { let bytes: Double, files: Int }
        var params: [String: JSON] = ["until": .number(asked.until), "mark": .string(asked.part.mark)]
        if let person = asked.person { params["personId"] = .string(person.id) }
        do {
            let answer = try await line?.request("releaseAttachmentRoom", params)
            let gone = try ((answer ?? nil) ?? .null).decode(Gone.self)
            return .done(bytes: gone.bytes, files: gone.files)
        } catch { return .failed(error) }
    }
}
