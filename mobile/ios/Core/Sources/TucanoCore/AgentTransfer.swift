import Foundation
import Observation

/// What a file of agents may hold (the server's AGENT_FILE): agents, and text as JavaScript counts it.
/// `bytes`: the most that text takes in UTF-8, to refuse a file before reading it.
public enum AgentFileLimits {
    public static let agents = 40
    public static let text = 1_000_000
    public static let bytes = 4_000_000
}

/// Who asks the server, and the team as this person sees it (the Store).
@MainActor public protocol TransferLine: InviteLine {
    var agents: [Agent] { get }
    @discardableResult func reload() async -> Bool
}

/// Holds words of a file: they come in no log and no dump.
public protocol FileWords: CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {}
extension FileWords {
    public var description: String { "\(type(of: self))" }
    public var debugDescription: String { description }
    public var customMirror: Mirror { Mirror(self, children: []) }
}

/// A channel in a file, by the name it has on the same screen. Its agents go by their names.
public struct FileChannel: Decodable, Sendable, FileWords {
    public let name, label, topic: String
    public let agents: [String]
    /// The agent that answers a message that mentions no one.
    public let lead: String?
    /// The AI chooses who answers that message.
    public let auto: Bool
    public let threads: Bool
    /// Only its people read it, where it comes from.
    public let closed: Bool
    /// Its name in the file, when that one is taken here.
    public let was: String?

    private enum K: String, CodingKey { case name, label, topic, agents, answers, lead, threads, closed, was }

    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        name = try c.decode(String.self, forKey: .name)
        label = try c.decode(String.self, forKey: .label)
        topic = try c.decode(String.self, forKey: .topic)
        agents = try c.decode([String].self, forKey: .agents)
        let answers = try c.decodeIfPresent(String.self, forKey: .answers)
        lead = answers == "lead" ? try c.decodeIfPresent(String.self, forKey: .lead) : nil
        auto = answers == "auto"
        threads = try c.decodeIfPresent(Bool.self, forKey: .threads) == true
        closed = try c.decodeIfPresent(Bool.self, forKey: .closed) == true
        was = try c.decodeIfPresent(String.self, forKey: .was)
    }
}

/// A routine in a file. `prompt`: what the agent will be told to do.
public struct FileRoutine: Decodable, Sendable, FileWords {
    public let name, agent, prompt: String
    /// Where it answers. Nil: in the private conversation with the agent.
    public let channel: String?
    /// Nil when it says something this phone can't.
    public let times: RoutineTimes?
    /// The channel's own, and not one person's.
    public let shared: Bool

    private enum K: String, CodingKey { case name, agent, prompt, channel, schedule, shared }

    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        name = try c.decode(String.self, forKey: .name)
        agent = try c.decode(String.self, forKey: .agent)
        prompt = try c.decode(String.self, forKey: .prompt)
        channel = try c.decodeIfPresent(String.self, forKey: .channel)
        times = RoutineTimes(file: try c.decodeIfPresent(JSON.self, forKey: .schedule))
        shared = try c.decodeIfPresent(Bool.self, forKey: .shared) == true
    }
}

/// Routines and channels that stay where they are, and why (the server's AGENT_FILE_STAYS). A channel's name comes with its #.
public struct FileStays: Decodable, Sendable, FileWords {
    public let names: [String]
    public let why: String
}

/// The routines and the channels that go with the agents.
public struct FileTeam: Sendable, FileWords {
    public let channels: [FileChannel]
    public let routines: [FileRoutine]
    public let stays: [FileStays]
}

/// How an answer brings them.
private struct TeamAnswer: Decodable {
    let channels: [FileChannel]?
    let routines: [FileRoutine]?
    let stays: [FileStays]?
    /// Nil when it has none of it: no one asked, or the server is from before them.
    var team: FileTeam? {
        if channels == nil && routines == nil && stays == nil { return nil }
        return FileTeam(channels: channels ?? [], routines: routines ?? [], stays: stays ?? [])
    }
}

/// What else may go in the file.
public enum Along: String, CaseIterable, Sendable { case channels, routines }

/// The file the server wrote, to be read before it is shared.
public struct AgentFile: Sendable, FileWords {
    /// What the server found for the person to look at first, its secrets already masked.
    public struct Finding: Decodable, Sendable, FileWords {
        public let kind, text, place: String
        enum CodingKeys: String, CodingKey { case kind, text, place = "where" }
    }

    public let name: String
    /// The names of the agents in it.
    public let agents: [String]
    public let skills: [String]
    public let findings: [Finding]
    /// The findings stopped at the limit.
    public let more: Bool
    public let text: String
    /// The routines or the channels were asked for.
    public let asked: Bool
    /// Nil when they were asked for: the server is from before them, and the file goes without.
    public let team: FileTeam?

    private struct Answer: Decodable { let agents: [String]; let findings: [Finding]; let more: Bool?; let skills: [String]; let text: String }

    init(_ json: JSON, name: String, asked: Bool) throws {
        let a = try json.decode(Answer.self)
        self.name = name
        self.asked = asked
        team = try json.decode(TeamAnswer.self).team
        (agents, skills, findings, more, text) = (a.agents, a.skills, a.findings, a.more == true, a.text)
    }

    /// The name the file goes by, as the page has it. The handle is only used when it can't be a path.
    static func fileName(_ handles: [String]) -> String {
        guard handles.count == 1, handles[0].range(of: #"^[\p{L}\p{N}_-]{1,64}$"#, options: .regularExpression) != nil else { return "agents.json" }
        return "agent-\(handles[0]).json"
    }
}

/// Choosing the agents and having the server write the file. What is chosen and what is written are always the same.
@MainActor @Observable
public final class ExportDesk {
    public enum Block: Sendable { case none, many }

    public private(set) var file: AgentFile?
    public private(set) var preparing = false
    private var chosen: Set<String>
    /// What goes with them: nothing, until the person says so.
    private var along: Set<Along> = []
    /// Goes up at each choice: an answer to the one before is no one's.
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private var closed = false
    @ObservationIgnored private let line: any TransferLine

    public init(_ line: any TransferLine, first: String) {
        self.line = line
        chosen = [first]
    }

    /// The agents that may go: an archived one isn't exported.
    public var choices: [Agent] { line.agents.filter { !$0.archived && !$0.deleted } }

    public func has(_ id: String) -> Bool { chosen.contains(id) }

    /// Why the file can't be made yet.
    public var blocked: Block? {
        let n = going.count
        if n == 0 { return Block.none }
        return n > AgentFileLimits.agents ? .many : nil
    }

    public func toggle(_ id: String) {
        if chosen.remove(id) == nil { chosen.insert(id) }
        back()
    }

    public func takes(_ what: Along) -> Bool { along.contains(what) }

    public func take(_ what: Along) {
        if along.remove(what) == nil { along.insert(what) }
        back()
    }

    /// To the choice again: the file made goes, and one on its way comes to nothing.
    public func back() {
        turn += 1
        file = nil
        preparing = false
    }

    /// Has the file written, now in `file`. Throws the server's no, or that there was no answer.
    public func prepare() async throws {
        guard !closed, !preparing, blocked == nil else { return }
        let (agents, along) = (going, along)
        back()
        let asked = turn
        preparing = true
        defer { if asked == turn { preparing = false } }
        do {
            var params: [String: JSON] = ["agentIds": .array(agents.map { .string($0.id) })]
            for what in along { params[what.rawValue] = .bool(true) }
            let answer = try await line.request("exportAgents", params)
            guard asked == turn else { return }
            file = try AgentFile(answer ?? .null, name: AgentFile.fileName(agents.map(\.handle)), asked: !along.isEmpty)
        } catch {
            if asked == turn { throw error }
        }
    }

    /// Signed out, or no longer allowed: nothing stays.
    public func close() {
        closed = true
        back()
    }

    private var going: [Agent] { choices.filter { chosen.contains($0.id) } }
}

/// An agent as it comes in: its words are the file's, and never the app's.
public struct FileAgent: Decodable, Sendable, FileWords {
    public let name, handle, role, effort, instructions: String
    public let skills: [String]
    /// Its name in the file, when that one is taken here.
    public let was: String?
    /// Its face.
    public let face: Agent

    private enum K: String, CodingKey { case name, handle, role, effort, instructions, skills, was, look }

    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        name = try c.decode(String.self, forKey: .name)
        handle = try c.decode(String.self, forKey: .handle)
        role = try c.decode(String.self, forKey: .role)
        effort = try c.decode(String.self, forKey: .effort)
        instructions = try c.decode(String.self, forKey: .instructions)
        skills = try c.decode([String].self, forKey: .skills)
        was = try c.decodeIfPresent(String.self, forKey: .was)
        let look = try c.decodeIfPresent(JSON.self, forKey: .look)
        var a = Agent(id: handle, name: name, color: look?["color"]?.text ?? "graphite")
        a.customColor = look?["customColor"]?.text
        a.avatar = look?["avatar"]
        face = a
    }
}

public struct FileSkill: Decodable, Sendable, FileWords {
    public let name, about, body: String
    public let was: String?
    enum CodingKeys: String, CodingKey { case name, about = "description", body, was }
}

/// What a file brings, before anything is saved.
public struct FilePreview: Decodable, Sendable, FileWords {
    public let agents: [FileAgent]
    public let skills: [FileSkill]
    /// What is in the file and stays out.
    public let left: [String]
    /// What the import says back, for the server to bring this or nothing. Nil: it is from before that.
    let plan: String?
    /// The server knows an import asked again, and makes nothing twice. One from before that doesn't say so.
    public let once: Bool?
    /// Nil: the server is from before them, and brings none.
    public let team: FileTeam?

    private enum K: String, CodingKey { case agents, skills, left, plan, once }

    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: K.self)
        agents = try c.decode([FileAgent].self, forKey: .agents)
        skills = try c.decode([FileSkill].self, forKey: .skills)
        left = try c.decode([String].self, forKey: .left)
        plan = try c.decodeIfPresent(String.self, forKey: .plan)
        once = try c.decodeIfPresent(Bool.self, forKey: .once)
        team = try TeamAnswer(from: d).team
    }
}

public struct Imported: Decodable, Equatable, Sendable {
    public let id, name: String
}

/// A file on disk, of agents or of a conversation, only for the system to share it.
public enum ExportFile {
    public static var folder: URL { URL.cachesDirectory.appending(path: "agent-export") }

    /// How long the file stays after the share sheet closes: the app that took it may still be reading.
    public static let grace: Duration = .seconds(60)

    /// Every one of them: none stays after the person signs out, for the next one, or for when the app opens
    /// again (`grace` doesn't run while the app is suspended, nor once it is closed).
    public static func erase(_ folder: URL = folder) { try? FileManager.default.removeItem(at: folder) }

    /// This one alone, a while after its sharing ended.
    public static func erase(_ file: URL, after wait: Duration) async {
        try? await Task.sleep(for: wait)
        erase(file.deletingLastPathComponent())
    }

    /// Each in a folder of its own, with the name the other app will show.
    private static func place(_ name: String, in folder: URL) throws -> URL {
        let own = folder.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: own, withIntermediateDirectories: true)
        return own.appending(component: name, directoryHint: .notDirectory)
    }

    /// One that came down, as it came (Link.bring).
    static func keep(_ came: URL, as name: String, in folder: URL) throws -> URL {
        let file = try place(name, in: folder)
        do { try FileManager.default.moveItem(at: came, to: file) } catch {
            erase(file.deletingLastPathComponent())
            throw error
        }
        return file
    }

    public static func write(_ name: String, _ text: String, in folder: URL = folder) throws -> URL {
        let file = try place(name, in: folder)
        #if os(iOS)
        try Data(text.utf8).write(to: file, options: [.atomic, .completeFileProtection])
        #else
        try Data(text.utf8).write(to: file, options: .atomic) // a Mac, in the tests: it has no such protection
        #endif
        return file
    }
}

/// The file picked, up to what a file of agents may take: a bigger one stops there.
public enum PickedFile {
    public static func read(_ url: URL) throws -> Data {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        return try file.read(upToCount: AgentFileLimits.bytes + 1) ?? Data()
    }
}

/// The phone's own no: too much text, a package too big, or a file it couldn't read.
public enum FileProblem: Error, Equatable { case long, packed, unread }

/// Reading a file, showing what it brings and, only when the person says so, saving exactly that.
@MainActor @Observable
public final class ImportDesk {
    public private(set) var preview: FilePreview?
    /// Of `preview`, when it is the package of another app.
    public private(set) var origin: FileOrigin?
    /// A file, or its preview, is on its way.
    public private(set) var reading = false
    public private(set) var sending = false
    /// No one knows if the import was done. The same one can be asked again (`confirm`) where the server makes nothing
    /// twice (`repeats`). On any other, nothing is sent until a new preview (`recheck`). The team may show them first (`look`).
    public private(set) var unsure = false
    /// Who came in. The first one is the page to open.
    public private(set) var done: [Imported]?
    /// How many came with them.
    @ObservationIgnored public private(set) var brought: (channels: Int, routines: Int) = (0, 0)

    /// The text of `preview`: what goes up is what was seen.
    @ObservationIgnored private var text: String?
    /// The last import sent.
    @ObservationIgnored private var sent: Sent?
    /// The team before the import.
    @ObservationIgnored private var before: Set<String> = []
    /// Goes up at each file: only the last one picked counts.
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private var closed = false
    @ObservationIgnored private let line: any TransferLine

    private struct Answer: Decodable {
        let agents: [Imported]
        let channels, routines: Int?
    }

    /// The same file, asked again with the same `clientId`, comes in once. `names`: who the preview brought.
    /// `whole`: the routines and the channels were shown, and come too.
    private struct Sent {
        let clientId, text: String
        let names: [[String]]
        let whole: Bool
    }

    public init(_ line: any TransferLine) { self.line = line }

    /// Whether asking for the import again is safe.
    public var repeats: Bool { preview?.once == true }

    /// Reads this file and asks for its preview. `size` in bytes, when the phone says it.
    /// Throws a FileProblem, the server's reason, or that there was no answer.
    public func pick(size: Int?, _ data: @escaping @Sendable () async throws -> Data) async throws {
        guard !closed, !sending, done == nil else { return }
        preview = nil
        origin = nil
        text = nil
        unsure = false
        try await read { try await Self.text(size, data) }
    }

    /// The preview of the same file again, for who doesn't know if it came in: what is here by now shows in it.
    public func recheck() async throws {
        guard !closed, !reading, !sending, let text else { return }
        try await read { text }
    }

    /// Saves what the preview shows, or asks again for the import in doubt. Throws the server's no: this time it saved nothing.
    /// When it is because something else would come in by now, `preview` shows that first, for another yes.
    public func confirm() async throws {
        guard let preview, let text, !reading, !sending, done == nil, !unsure || repeats else { return }
        let asked = turn
        sending = true
        var params: [String: JSON] = ["text": .string(text)]
        if let plan = preview.plan { params["plan"] = .string(plan) }
        if !unsure { before = Set(line.agents.map(\.id)) }
        let names = preview.agents.map { [$0.handle, $0.name] }
        // Only what this preview showed comes in: the server may know more by now than it did then.
        let whole = preview.team != nil
        if whole { params["whole"] = .bool(true) }
        // The same file with the same names is the import in doubt. Were they here by now, the names would be others.
        let known = sent.flatMap { $0.text == text && $0.names == names && $0.whole == whole ? $0.clientId : nil }
        let clientId = known ?? UUID().uuidString
        sent = Sent(clientId: clientId, text: text, names: names, whole: whole)
        do {
            let answer = try await line.request("importAgentFile", params.merging(["clientId": .string(clientId)]) { $1 })
            guard asked == turn else { return }
            let came = try (answer ?? .null).decode(Answer.self)
            brought = (came.channels ?? 0, came.routines ?? 0)
            finish(came.agents)
        } catch {
            guard asked == turn else { return }
            if refused(error) {
                // Said of this try alone: in doubt over one before it, the doubt stays, and so does the id.
                sending = false
                if refusedAs(error, "plan-changed") {
                    try await recheck()
                    // Another file was picked meanwhile, or the screen closed: this no is no one's.
                    guard turn == asked + 1 else { return }
                }
                throw error
            }
            unsure = true
            await line.reload()
            guard asked == turn else { return }
            sending = false
            look()
        }
    }

    /// The team changed: with everyone of the preview in it, and none from before, the import whose answer was lost is done.
    public func look() {
        guard unsure, !sending, let preview, !preview.agents.isEmpty else { return }
        let came = preview.agents.compactMap { f in line.agents.first { $0.handle == f.handle && $0.name == f.name && !before.contains($0.id) } }
        guard came.count == preview.agents.count else { return }
        // How many came was in the answer that was lost. An import is all or nothing: what this preview shows.
        brought = (preview.team?.channels.count ?? 0, preview.team?.routines.count ?? 0)
        finish(came.map { Imported(id: $0.id, name: $0.name) })
    }

    /// Signed out, or no longer allowed: nothing stays, and what is on its way comes to nothing.
    public func close() {
        closed = true
        turn += 1
        preview = nil
        origin = nil
        text = nil
        sent = nil
        reading = false
        sending = false
        unsure = false
    }

    private func read(_ given: () async throws -> String) async throws {
        turn += 1
        let asked = turn
        reading = true
        defer { if asked == turn { reading = false } }
        do {
            let text = try await given()
            guard asked == turn else { return }
            // `whole`: the screen shows each routine and each channel, so they may come.
            let answer = try await line.request("previewAgentFile", ["text": .string(text), "whole": .bool(true)])
            guard asked == turn, done == nil else { return }
            let from = try FileOrigin(answer ?? .null)
            preview = try (answer ?? .null).decode(FilePreview.self)
            self.text = text
            origin = from
            unsure = false
        } catch {
            if asked == turn { throw error }
        }
    }

    private func finish(_ agents: [Imported]) {
        sending = false
        unsure = false
        sent = nil
        done = agents
    }

    private static func text(_ size: Int?, _ data: @Sendable () async throws -> Data) async throws -> String {
        if let size, size > AgentFileLimits.bytes { throw FileProblem.long }
        let bytes: Data
        do { bytes = try await data() } catch { throw FileProblem.unread }
        if let package = try AgentPackage.text(bytes) { return package }
        guard bytes.count <= AgentFileLimits.bytes else { throw FileProblem.long }
        let mark = Data([0xEF, 0xBB, 0xBF])
        let text = String(decoding: bytes.starts(with: mark) ? bytes.dropFirst(mark.count) : bytes, as: UTF8.self)
        guard text.utf16.count <= AgentFileLimits.text else { throw FileProblem.long }
        return text
    }
}

/// A name or a role on one line: with line breaks it could pass for something the app says.
public func oneLine(_ text: String) -> String { text.split(whereSeparator: \.isWhitespace).joined(separator: " ") }

/// The start of a long text, and whether there is more to open.
public struct Excerpt: Equatable, Sendable {
    public let text: String
    public let more: Bool
}

/// Both count as JavaScript does, in UTF-16: one letter can carry any number of accents.
public func excerpt(_ text: String, lines: Int = 12, length: Int = 700) -> Excerpt {
    var end = cut(text, text.startIndex, length)
    var breaks = 0
    for at in text.utf16[..<end].indices where text.utf16[at] == lineBreak {
        breaks += 1
        if breaks == lines {
            end = at
            break
        }
    }
    return Excerpt(text: String(text[..<end]), more: end < text.endIndex)
}

/// A text in parts a list can draw one at a time, cut at a line or a word where it can.
public func pieces(_ text: String, size: Int = 2000) -> [String] {
    var parts: [String] = []
    var from = text.startIndex
    while from < text.endIndex {
        var to = cut(text, from, size)
        if to < text.endIndex, let space = text.utf16[from..<to].lastIndex(where: { $0 == lineBreak || $0 == 0x20 }) {
            let next = text.utf16.index(after: space)
            if text.utf16.distance(from: from, to: next) > size / 2 { to = next }
        }
        parts.append(String(text[from..<to]))
        from = to
    }
    return parts
}

private let lineBreak: UTF16.CodeUnit = 0x0A

/// So many UTF-16 units on, and not between the two halves of a character.
private func cut(_ text: String, _ from: String.Index, _ length: Int) -> String.Index {
    guard let at = text.utf16.index(from, offsetBy: length, limitedBy: text.endIndex) else { return text.endIndex }
    return at.samePosition(in: text.unicodeScalars) ?? text.utf16.index(before: at)
}
