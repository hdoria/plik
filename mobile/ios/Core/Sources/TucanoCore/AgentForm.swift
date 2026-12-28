import Foundation

// Making an agent and changing one, as the server takes it (`createAgent`, `updateAgent`,
// `setChannelMembers`, `draftAgent`): what each call carries, and nothing the server has no field for.

/// The server's limits (src/shared/agents.ts, src/shared/agent-draft.ts).
public enum AgentLimits {
    public static let name = 40, role = 80, handle = 32, instructions = 50_000, job = 10...2000
}

extension String {
    /// The text up to `most`, counted as the server counts it (UTF-16), with no character cut in half.
    public func clipped(to most: Int) -> String {
        guard utf16.count > most else { return self }
        var cut = endIndex, left = utf16.count
        while left > most { let last = index(before: cut); left -= self[last..<cut].utf16.count; cut = last }
        return String(self[..<cut])
    }

    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
    var spaced: String { replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmed }

    /// A name without what the server doesn't tell apart: capitals, accents, spaces, what can't be seen.
    var nameKey: String {
        let marks: Set<Unicode.GeneralCategory> = [.nonspacingMark, .spacingMark, .enclosingMark]
        let plain = asServerKeeps.decomposedStringWithCanonicalMapping.unicodeScalars.filter { !marks.contains($0.properties.generalCategory) }
        return String(String.UnicodeScalarView(plain)).lowercased().spaced
    }
}

extension Agent {
    /// In test, until it is released to the team: the server leaves it out of any channel, and says nothing.
    public var inTest: Bool { raw["testing"] == .bool(true) }
    /// Said to be in test: one in the archive is only archived.
    public var shownInTest: Bool { inTest && !archived }
    /// On the team, for everyone: who a channel takes.
    public var isReleased: Bool { isTeam && !inTest }

    public enum WikiReading: Equatable, Sendable { case read, unknown }
    /// What its page tells of the wiki. Nil: it reads none of it.
    public var wikiReading: WikiReading? {
        let wiki = raw["wiki"]?.text ?? AgentFields().wiki
        return wiki == AgentFields().wiki ? nil : wiki == "read" ? .read : .unknown
    }
}

/// How an agent looks: sent whole, as the server takes it. A finish only goes with a drawn character.
public struct AgentLook: Equatable, Sendable {
    public private(set) var color: String
    public private(set) var customColor: String?
    public private(set) var avatar: JSON?
    public private(set) var avatarFinish: String?

    public init(color: String, customColor: String? = nil, avatar: JSON? = nil, avatarFinish: String? = nil) {
        self.color = color; self.customColor = customColor; self.avatar = avatar
        self.avatarFinish = avatar == nil ? nil : avatarFinish
    }

    /// Another of the team's colors, or the agent's own (`#rrggbb`), kept over the one of the team's it had.
    public mutating func take(color: String) {
        if color.hasPrefix("#") { customColor = color } else { self.color = color; customColor = nil }
    }

    /// Another drawn character, or the plain face.
    public mutating func take(avatar: JSON?) {
        self.avatar = avatar
        if avatar == nil { avatarFinish = nil }
    }

    var json: JSON {
        var o: [String: JSON] = ["color": .string(color)]
        o["customColor"] = customColor.map(JSON.string)
        o["avatar"] = avatar
        o["avatarFinish"] = avatarFinish.map(JSON.string)
        return .object(o)
    }
}

/// A channel, and who comes in or goes out of it.
public struct ChannelChange: Equatable, Sendable {
    public let id: String
    public let choice: Choice
}

public struct AgentFields: Equatable, Sendable {
    public var name = ""
    public var handle = ""
    public var role = ""
    public var instructions = ""
    public var look = AgentLook(color: "teal")
    public var effort = "low" // low | medium | high
    public var web = false
    /// Whether it searches the web too, which goes when `web` does. No form here shows it.
    public var webSearch = false
    /// none | read: what it reads of the team's wiki. Another, from a newer server, stays until the person chooses.
    public var wiki = "none"
    /// Seen only by who manages agents. Said when it is made; from then on only `releaseAgent` changes it.
    public var testing = false
    public var ai: AiChoice? // nil: the installation's default
    /// The channels the person put it in, and took it out of, in this form: the others are as they are.
    public var channels = Choice()

    /// A new agent, before anything is typed: what the server gives one that says nothing.
    public init() {}

    /// What the form of a new agent opens with: in test first, as on the page.
    public static var firstAsked: AgentFields { var f = AgentFields(); f.testing = true; return f }

    public init(_ a: Agent) {
        name = a.name; handle = a.handle; role = a.role
        instructions = a.raw["instructions"]?.text ?? ""
        look = AgentLook(color: a.color, customColor: a.customColor, avatar: a.avatar, avatarFinish: a.raw["avatarFinish"]?.text)
        effort = a.raw["effort"]?.text ?? effort
        web = a.raw["web"] == .bool(true)
        webSearch = a.raw["webSearch"] == .bool(true)
        wiki = a.raw["wiki"]?.text ?? wiki
        testing = a.inTest
        ai = AiChoice(a.raw["ai"])
    }

    public var readsWiki: Bool { wiki == "read" }
    /// This app can say what the agent reads of the wiki.
    public var wikiKnown: Bool { readsWiki || wiki == AgentFields().wiki }
    public mutating func take(wiki on: Bool) { wiki = on ? "read" : AgentFields().wiki }
    /// What to choose from when the agent opened, as here, with a wiki choice this app doesn't know: that one, not reading,
    /// reading. None when it is on or off.
    public var wikiChoices: [String] { wikiKnown ? [] : [wiki, AgentFields().wiki, "read"] }

    private var trimmedName: String { name.trimmed }

    /// What `createAgent` carries. The handle only when the person typed one: the server makes it from the name.
    public func creation(handleTyped: Bool) -> [String: JSON] {
        var p: [String: JSON] = ["name": .string(trimmedName), "look": look.json, "instructions": .string(instructions)]
        if handleTyped, !handle.isEmpty { p["handle"] = .string(handle) }
        if !role.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { p["role"] = .string(role) }
        if let ai { p["ai"] = ai.json }
        if effort != AgentFields().effort { p["effort"] = .string(effort) }
        if wiki != AgentFields().wiki { p["wiki"] = .string(wiki) }
        if testing { p["testing"] = .bool(true) }
        return p
    }

    /// What `updateAgent` carries: only what changed since the form opened. Nil when nothing did.
    public func changes(_ id: String, since was: AgentFields) -> [String: JSON]? {
        var p: [String: JSON] = [:]
        if trimmedName != was.name { p["name"] = .string(trimmedName) }
        if handle != was.handle, !handle.isEmpty { p["handle"] = .string(handle) }
        if role != was.role { p["role"] = .string(role) }
        if instructions != was.instructions { p["instructions"] = .string(instructions) }
        if look != was.look { p["look"] = look.json }
        if effort != was.effort { p["effort"] = .string(effort) }
        if web != was.web { p["web"] = .bool(web) }
        if wiki != was.wiki { p["wiki"] = .string(wiki) }
        if ai != was.ai { p["ai"] = ai?.json ?? .null }
        guard !p.isEmpty else { return nil }
        p["id"] = .string(id)
        return p
    }

    /// The channels the person put this agent in or took it out of, each with only that: its other agents are not said,
    /// so saving changes none of them. A channel that already is as asked is left out.
    public func channelChanges(_ agentId: String, in conversations: [Conversation]) -> [ChannelChange] {
        conversations.compactMap { c in
            let now = c.members.contains(agentId), on = channels.isOn(c.id, now: now)
            guard c.isChannel, on != now else { return nil }
            return ChannelChange(id: c.id, choice: on ? Choice(add: [agentId]) : Choice(remove: [agentId]))
        }
    }

    /// Every field `changes` sends, by its name there, in the order the form shows them.
    public enum Sent: String, CaseIterable, Sendable { case name, handle, role, instructions, look, effort, web, wiki, ai }

    /// The two are the same to the server, which trims a text, and keeps a name, and a role made one line, less what can't be seen.
    private func same(_ field: Sent, as other: AgentFields) -> Bool {
        switch field {
        case .name: name.asServerKeeps == other.name.asServerKeeps
        case .handle: handle == other.handle
        case .role: role.spaced.asServerKeeps == other.role.spaced.asServerKeeps
        case .instructions: instructions.trimmed == other.instructions.trimmed
        case .look: look == other.look
        case .effort: effort == other.effort
        case .web: web == other.web && (!other.web || webSearch == other.webSearch)
        case .wiki: wiki == other.wiki
        case .ai: ai == other.ai
        }
    }

    /// What a form knows of an agent, and needs no question about: what it sent to be saved, or what the person chose to
    /// replace. Only of the fields that were sent, or that the question named: any other may be someone else's.
    public struct Known: Equatable, Sendable {
        let fields: AgentFields
        let named: [Sent]
        public init(_ fields: AgentFields, only named: [Sent]) { self.fields = fields; self.named = named }
    }

    /// What saving would replace that someone else changed since the form opened. `known`: what the person already chose
    /// to replace, and what this form saved itself, the latest last. `read`: the agent as this phone had it when it sent
    /// a save that was refused. What came before that is in the past: there again, someone else put it back.
    public func overwritten(_ current: Agent, since was: AgentFields, known: [Known] = [], read: Agent? = nil) -> [Sent] {
        let sent = changes(current.id, since: was) ?? [:], theirs = AgentFields(current)
        var mine = self
        mine.webSearch = theirs.webSearch // it goes with the web, and is nothing to who wants the web on
        return Sent.allCases.filter { field in
            guard sent[field.rawValue] != nil, !mine.same(field, as: theirs) else { return false }
            var values = [was] + known.filter { $0.named.contains(field) }.map(\.fields)
            if let read {
                let had = AgentFields(read)
                values.removeFirst(values.lastIndex { $0.same(field, as: had) } ?? values.count)
            }
            return !values.contains { $0.same(field, as: theirs) }
        }
    }

    /// What `updateAgent` says was read of each field it changes (`was`), as the server wrote it: one this app doesn't
    /// know goes back whole.
    private static func asRead(_ p: [String: JSON], _ current: Agent) -> [String: JSON] {
        let f = AgentFields(current)
        var was: [String: JSON] = [:]
        for field in Sent.allCases where p[field.rawValue] != nil {
            was[field.rawValue] = switch field {
            case .name: .string(f.name)
            case .handle: .string(f.handle)
            case .role: .string(f.role)
            case .instructions: .string(f.instructions)
            case .look: f.look.json
            case .effort: .string(f.effort)
            case .web: .bool(f.web)
            case .wiki: .string(f.wiki)
            case .ai: current.raw["ai"] ?? .null
            }
        }
        if p["web"] == .bool(false) { was["webSearch"] = .bool(f.webSearch) }
        return p.merging(["was": .object(was)]) { $1 }
    }

    /// Saves what the person changed since the form opened. The server refuses it when someone else changed the same field
    /// and this phone hasn't heard: then the agent is read again (`reread`: whether it came). A change that turns out to be
    /// this person's own is gone over, once, and someone else's is thrown as an `Overwrite`, to be asked about.
    /// `current`: the agent as this phone has it now. `mayBeSaved`: the server took what it says, or nobody knows. Not
    /// called for what it refused.
    @MainActor
    public func save(
        over was: AgentFields, known: [Known] = [], current: () -> Agent, send: ([String: JSON]) async throws -> Void,
        reread: () async -> Bool, mayBeSaved: (Known) -> Void
    ) async throws {
        var read: Agent?
        var refusals: [any Error] = []
        while true {
            let now = current()
            guard let p = changes(now.id, since: was) else { return }
            let fields = overwritten(now, since: was, known: known, read: read)
            if !fields.isEmpty { throw Overwrite(fields: fields, theirs: AgentFields(now)) }
            if refusals.count == 2 { throw refusals[1] }
            let sent = Known(self, only: Sent.allCases.filter { p[$0.rawValue] != nil })
            do { try await send(Self.asRead(p, now)) } catch {
                if !refused(error) { mayBeSaved(sent) }
                guard refusedAs(error, "changed"), await reread() else { throw error }
                refusals.append(error)
                read = now
                continue
            }
            return mayBeSaved(sent)
        }
    }

    /// Why an agent just made isn't shown: this person has no access to it, or the agents couldn't be read after it.
    public enum Unseen: Equatable, Sendable { case noAccess, notRead, notReadNorPlaced }
    public func unseen(read: Bool) -> Unseen { read ? .noAccess : testing || channels.add.isEmpty ? .notRead : .notReadNorPlaced }

    public enum Problem: Equatable, Sendable { case nameTaken, handle(AgentHandle.Problem) }

    /// What the server would refuse of the name and the handle, told in the form. `id`: the agent they are for, once it exists.
    public func problem(since was: AgentFields, of id: String?, among agents: [Agent]) -> Problem? {
        let key = name.nameKey
        if key.isEmpty { return nil }
        if key != was.name.nameKey, agents.contains(where: { $0.id != id && !$0.deleted && $0.name.nameKey == key }) { return .nameTaken }
        return AgentHandle.problem(handle, of: id, among: agents).map(Problem.handle)
    }
}

/// Someone else changed what this person is changing too: nothing was saved, and the person says whether theirs goes over it.
public struct Overwrite: LocalizedError, Equatable, Sendable {
    public let fields: [AgentFields.Sent]
    /// The agent as it is now.
    public let theirs: AgentFields
    public var errorDescription: String? { String(localized: "Este agente mudou", bundle: Words.bundle) }
}

/// The form while it is open: what is typed, and the draft asked for from it.
public struct AgentForm: Equatable, Sendable {
    public var fields: AgentFields
    public private(set) var draft: JobDraft?
    /// The last draft left alone something typed while it was being written.
    public private(set) var kept = false
    /// The draft now being written: which one, and the fields as they were when it was asked for.
    private struct Asked: Equatable { let turn: Int; let fields: AgentFields }
    private var asked: Asked?
    private var turns = 0

    public init(_ fields: AgentFields = AgentFields()) { self.fields = fields }

    public var drafting: Bool { asked != nil }
    /// Which one it is, to take it or drop it by.
    public mutating func ask() -> Int {
        turns += 1
        asked = Asked(turn: turns, fields: fields)
        return turns
    }
    public func waits(for turn: Int) -> Bool { asked?.turn == turn }
    /// It isn't waited for any more: that one failed, or the person gave up on whichever was being written.
    public mutating func drop(_ turn: Int? = nil) { if turn == nil || asked?.turn == turn { asked = nil } }

    /// The draft arrived: it fills what is as it was when asked for. What was typed since stays, and one no longer waited
    /// for changes nothing.
    public mutating func take(_ draft: JobDraft, _ turn: Int) {
        guard let asked, asked.turn == turn else { return }
        let role = fields.role == asked.fields.role, instructions = fields.instructions == asked.fields.instructions
        if role { fields.role = draft.role }
        if instructions { fields.instructions = draft.instructions }
        self.draft = draft
        kept = !role || !instructions
        self.asked = nil
    }

    /// There is enough to save, nothing the server would refuse, and no draft on its way to change it.
    public func saves(since was: AgentFields, of id: String?, among agents: [Agent]) -> Bool {
        !drafting && !fields.name.trimmed.isEmpty && fields.problem(since: was, of: id, among: agents) == nil
    }
}

/// A creation whose answer never came: what it asked for, and as it was `sent`, who was here before it, and what was sent
/// of it since.
public struct LostCreation: Sendable {
    public let asked: AgentFields
    public let sent: [String: JSON]
    private let before: Set<String>
    private var since: [AgentFields.Known] = []

    public init(asked: AgentFields, sent: [String: JSON] = [:], before: Set<String>) { self.asked = asked; self.sent = sent; self.before = before }

    /// Whether this is the name it asked for.
    public func isOf(_ name: String) -> Bool { name.nameKey == asked.name.nameKey }

    /// What is known of that agent, in the order it came to be: what was sent of it since, and what this form knows (`form`).
    public func known(with form: [AgentFields.Known]) -> [AgentFields.Known] { since + form.filter { !since.contains($0) } }
    /// `known`: what was, as it was sent.
    public mutating func mayHave(_ sent: AgentFields.Known, after known: [AgentFields.Known]) { since = known + [sent] }

    /// The agent it made after all: new here, with the name and the instructions it asked for.
    public func made(named name: String, among agents: [Agent]) -> Agent? {
        guard isOf(name) else { return nil }
        return agents.first { !before.contains($0.id) && !$0.deleted && $0.name.nameKey == name.nameKey && $0.raw["instructions"]?.text == asked.instructions.trimmed }
    }

    /// A name in use may be of the agent it made: this person sees only some of the agents, or they couldn't be read again
    /// (`read`). Whoever sees them all, and just read them, would see it.
    public func mayBeMade(named name: String, me: Person?, read: Bool) -> Bool {
        isOf(name) && (!read || me?.limited != false)
    }
}

extension Conversation {
    /// Whether this person may change who is in a channel: its maker, and an administrator when it is open to everyone.
    public func edited(by you: String?, among people: [Person]) -> Bool {
        guard isChannel, !pair else { return false }
        let owner = people.first { $0.role == "owner" }?.id
        if (createdBy ?? owner) == (you ?? owner) { return true }
        return !closed && (you == nil || people.first { $0.id == you }?.isAdmin == true)
    }
}

/// What @ calls an agent by.
public enum AgentHandle {
    public enum Problem: Equatable, Sendable { case invalid, taken }

    /// From its name ("Ana Lúcia (Vendas)" → "ana-lucia-vendas"), as the server makes it.
    public static func from(_ name: String) -> String {
        let plain = String(name.decomposedStringWithCanonicalMapping.unicodeScalars.filter { !(0x300...0x36f).contains($0.value) }).lowercased()
        let edges = CharacterSet(charactersIn: "-_")
        let joined = plain.replacingOccurrences(of: "[^a-z0-9_-]+", with: "-", options: .regularExpression)
            .trimmingCharacters(in: edges)
            .replacingOccurrences(of: "-{2,}", with: "-", options: .regularExpression)
        return String(joined.prefix(AgentLimits.handle)).replacingOccurrences(of: "[-_]+$", with: "", options: .regularExpression)
    }

    /// One from the name that no agent has yet: "lia", "lia-2"… Empty when the name gives none.
    public static func free(_ name: String, among agents: [Agent]) -> String {
        let base = from(name)
        let used = Set(agents.map(\.handle))
        guard base.count >= 2, used.contains(base) else { return base }
        var n = 2
        while used.contains("\(base.prefix(AgentLimits.handle - 4))-\(n)") { n += 1 }
        return "\(base.prefix(AgentLimits.handle - 4))-\(n)"
    }

    public static func problem(_ handle: String, of id: String?, among agents: [Agent]) -> Problem? {
        if handle.range(of: #"^[a-z0-9][a-z0-9_-]{1,31}$"#, options: .regularExpression) == nil { return .invalid }
        return agents.contains { $0.id != id && $0.handle.lowercased() == handle } ? .taken : nil
    }
}

/// What an AI service made of a job described in the person's words (`draftAgent`). It saves nothing.
public struct JobDraft: Decodable, Equatable, Sendable {
    /// What the job seems to need. Naming it grants nothing.
    public struct Need: Equatable, Sendable { public let kind: String; public let what: String }

    public let role: String
    public let instructions: String
    public let access: [Need]

    init(role: String = "", instructions: String = "", access: [Need] = []) { self.role = role; self.instructions = instructions; self.access = access }

    public init(from d: Decoder) throws {
        let json = try JSON(from: d)
        self.init(role: json["role"]?.text ?? "", instructions: json["instructions"]?.text ?? "", access: (json["access"]?.list ?? []).compactMap { a in
            guard let kind = a["kind"]?.text, let what = a["what"]?.text else { return nil }
            return Need(kind: kind, what: what)
        })
    }

    /// Enough was said to make a draft of, and no more than the server reads.
    public static func takes(_ job: String) -> Bool { AgentLimits.job.contains(job.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count) }
}
