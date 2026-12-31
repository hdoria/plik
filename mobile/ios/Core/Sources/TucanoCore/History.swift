import Foundation

/// The messages this person may read, and how far back each conversation goes here. What was asked for before a
/// conversation went, or before a message changed, may come after it: it never undoes either (the page's loadOlder).
public struct History: Sendable {
    /// A page of older messages on its way. `asked` is when it was asked for: what happened since is newer than it.
    public struct Page: Sendable {
        public let conversationId: String
        public let before: Double
        let asked: Int
        /// Back to this message, for a page already here that is read again.
        public var through: String? = nil
    }
    /// How many messages from before a whole state a conversation not open in any tab keeps, replies too: keeping them
    /// is reading them again, with every new line, on mobile data. With more, all of them go, and come again when they
    /// are scrolled to. One open in a tab loses none, also under another screen: its screen is alive, with the place and
    /// the thread it was showing.
    private static let mostKept = 1000
    /// From one moment to another, the conversation is here without holes.
    private struct Reach { let from: Double; var to: Double }
    /// Pages without holes between them, to read again from the last message back to the first (`through`).
    private struct Stretch { var before: Double; var from: Double; var through: String, ids: Set<String> = [], putOff = false }
    /// What stayed of a conversation, and is still to read again: by stretches, and by threads that are here on their own,
    /// with nothing of what was said around them. Read as one, all that lies between them would come too.
    private struct Kept { var stretches: [Stretch] = [], threads: [String: Set<String>] = [:] }
    private struct Change { let at: Int; let message: Message? } // nil: deleted for good
    private struct Summary { let at: Int; let text: String; let written: Double }

    public private(set) var index = MessageIndex()
    /// Conversations whose whole history is here (the snapshot brings only the latest).
    public private(set) var whole: Set<String> = []
    private var cursors: [String: Double] = [:] // from when each conversation is here without holes
    // One clock for all of it, and it never starts over: a read from another session would pass for a later one.
    private var clock = 0
    private var opened = 0
    private var left: [String: Int] = [:] // when this person last lost each conversation, also one that came back
    private var out: Set<String> = []
    private var direct: Set<String> = []
    /// The pages and threads from before the snapshot that stayed: what changed in them while there was no line, nothing else says.
    private var kept: [String: Kept] = [:]
    /// Where each conversation was without holes before the snapshot, which may not meet where it starts now.
    private var reaches: [String: [Reach]] = [:]
    private var changes: [String: Change] = [:] // what came or changed since the snapshot, here or not
    private var summaries: [String: Summary] = [:] // each thread's latest since the snapshot, its first message here or not
    private var floor = 0.0

    public init() {}

    public var messages: [String: Message] { index.messages }

    private mutating func tick() -> Int { clock += 1; return clock }

    /// This person lost it, and it hasn't come back.
    public func gone(_ conversationId: String?) -> Bool { conversationId.map(out.contains) ?? false }

    /// Nothing here, and nothing on its way counts.
    public mutating func clear() {
        index = MessageIndex()
        cursors = [:]
        whole = []
        kept = [:]
        reaches = [:]
        forgetNews(before: .max)
        out = []
        floor = 0
        opened = tick()
    }

    /// The copy kept on the phone, until the snapshot comes.
    public mutating func restore(_ messages: [Message]) {
        index = MessageIndex(Dictionary(messages.map { ($0.id, $0) }, uniquingKeysWith: { $1 }))
    }

    /// Taken when a snapshot is asked for; `open` gives it back with the answer.
    public mutating func asking() -> Int { tick() }

    /// The snapshot takes the place of what is here. `keep`: what is here came from the server too, and the pages before
    /// the snapshot's stay, but for the ones of a conversation with too many and not `openInTabs`. A conversation
    /// lost while it was on its way stays out.
    public mutating func open(_ snap: Snapshot, asked: Int, keep: Bool, openInTabs: Set<String> = []) {
        forgetNews(before: asked)
        opened = tick()
        floor = snap.summaryFloor
        for c in snap.conversations {
            if left[c.id] == nil { out.remove(c.id) } // lost before this was asked for: it is this person's again
            name(c)
        }
        var fresh: [String: Message] = [:]
        for old in snap.messages {
            if let m = asNow(old, asked), !gone(m.conversationId) { fresh[m.id] = visible(m) }
        }
        // A revived thread can predate the continuous window by years.
        var bounds = snap.since ?? [:]
        if snap.since == nil {
            for m in snap.messages { bounds[m.conversationId] = min(bounds[m.conversationId] ?? .infinity, m.at) }
        }
        for id in out { bounds[id] = nil }
        kept = [:]
        var dropped: Set<String> = []
        var met: [String: [Reach]] = [:]
        if keep {
            let before = Dictionary(grouping: messages.values.filter { $0.at < (bounds[$0.conversationId] ?? -.infinity) && fresh[$0.id] == nil }, by: \.conversationId)
            dropped = Set(before.filter { $0.value.count > Self.mostKept && !openInTabs.contains($0.key) }.keys)
            for (chat, there) in before where !dropped.contains(chat) {
                for m in there { fresh[m.id] = visible(m) }
                let start = whole.contains(chat) ? 0 : cursors[chat] ?? 0
                let again = toReadAgain(there, Self.joined((reaches[chat] ?? []) + [Reach(from: start, to: .infinity)]), fresh)
                kept[chat] = again.kept
                met[chat] = again.reaches
            }
        }
        reaches = met
        // Only join windows that share an item inside both continuous ranges.
        // A reply from before either boundary cannot prove continuity.
        var complete: Set<String> = snap.since == nil ? [] : Set(snap.conversations.map(\.id)).subtracting(bounds.keys).subtracting(out)
        if keep, snap.since != nil {
            for m in snap.messages {
                let chat = m.conversationId
                guard let start = bounds[chat], m.at >= start, messages[m.id] != nil, !dropped.contains(chat) else { continue }
                if whole.contains(chat) { complete.insert(chat) }
                else if let prior = cursors[chat], m.at >= prior { bounds[chat] = min(start, prior) }
            }
        }
        cursors = bounds
        whole = complete
        index = MessageIndex(fresh)
    }

    /// The same reaches, with the ones that touch as one.
    private static func joined(_ reaches: [Reach]) -> [Reach] {
        reaches.sorted { $0.from < $1.from }.reduce(into: []) { all, next in
            if let last = all.last, next.from <= last.to { all[all.count - 1].to = max(last.to, next.to) } else { all.append(next) }
        }
    }

    /// A page is of messages outside threads, each with its thread: where the thread starts says where a reply is.
    private func toReadAgain(_ stayed: [Message], _ reaches: [Reach], _ here: [String: Message]) -> (kept: Kept, reaches: [Reach]) {
        var threads: [String: Set<String>] = [:]
        var found: [Int: Stretch] = [:]
        for m in stayed {
            let start = m.threadId == nil ? m : here[m.threadId ?? ""]
            guard let start, let i = reaches.firstIndex(where: { $0.from <= start.at && start.at <= $0.to }) else {
                threads[m.threadId ?? m.id, default: []].insert(m.id)
                continue
            }
            var stretch = found[i] ?? Stretch(before: 0, from: .infinity, through: "")
            stretch.ids.insert(m.id)
            stretch.before = max(stretch.before, start.at + 1)
            if start.at < stretch.from { (stretch.from, stretch.through) = (start.at, start.id) }
            found[i] = stretch
        }
        let stretches = found.sorted { $0.key < $1.key }
        return (Kept(stretches: stretches.map(\.value), threads: threads),
                stretches.map { Reach(from: reaches[$0.key].from, to: $0.value.before - 1) })
    }

    private mutating func forgetNews(before: Int) {
        left = left.filter { $0.value >= before }
        changes = changes.filter { $0.value.at >= before }
        summaries = summaries.filter { $0.value.at >= before }
        direct = []
    }

    private mutating func name(_ c: Conversation) {
        if c.isChannel { direct.remove(c.id) } else { direct.insert(c.id) }
    }

    /// News of a conversation: one that was lost is this person's again, from here on.
    public mutating func told(_ c: Conversation) {
        out.remove(c.id)
        name(c)
    }

    /// This person lost it. Returns the messages that went with it.
    @discardableResult
    public mutating func leave(_ conversationId: String) -> Set<String> {
        left[conversationId] = tick()
        out.insert(conversationId)
        cursors[conversationId] = nil
        whole.remove(conversationId)
        kept[conversationId] = nil
        reaches[conversationId] = nil
        changes = changes.filter { $0.value.message?.conversationId != conversationId }
        let lost = messages.values.filter { $0.conversationId == conversationId }.map(\.id)
        index.remove(lost)
        return Set(lost)
    }

    /// A message came.
    public mutating func heard(_ m: Message) {
        guard !gone(m.conversationId) else { return }
        changes[m.id] = Change(at: tick(), message: m)
        index.put(visible(m))
    }

    /// A message changed. One from further back comes changed with its page. True when it is here.
    @discardableResult
    public mutating func changed(_ m: Message) -> Bool {
        guard !gone(m.conversationId) else { return false }
        changes[m.id] = Change(at: tick(), message: m)
        summaries[m.id] = nil // it comes with the one it has now, or without one that was undone
        guard messages[m.id] != nil else { return false }
        index.put(visible(m))
        return true
    }

    /// Deleted for good.
    public mutating func removed(_ ids: [String]) {
        let at = tick()
        for id in ids { changes[id] = Change(at: at, message: nil) }
        index.remove(ids)
    }

    /// A thread's summary, newer than the one here. True when it changed something.
    @discardableResult
    public mutating func summed(_ rootId: String, _ text: String, at: Double) -> Bool {
        summaries[rootId] = Summary(at: tick(), text: text, written: at)
        guard var root = messages[rootId], at > root.threadSummaryAt, !hidesSummary(root) else { return false }
        root.threadSummary = text
        root.threadSummaryAt = at
        index.put(root)
        return true
    }

    /// To ask for the page before what is here: from the end, whatever this phone's clock says, when nothing is. nil: the
    /// whole conversation is here.
    public mutating func older(_ conversationId: String) -> Page? {
        guard !whole.contains(conversationId) else { return nil }
        return Page(conversationId: conversationId, before: cursors[conversationId] ?? 9_007_199_254_740_991, asked: tick())
    }

    /// The page still counts: this person didn't lose the conversation since, even for a moment, and no snapshot came.
    public func counts(_ page: Page) -> Bool { counts(page.conversationId, asked: page.asked) }
    public func counts(_ conversationId: String, asked: Int) -> Bool { asked > max(opened, left[conversationId] ?? 0) }

    /// A thread as the server has it, asked for on its own. Without its first message, that one was deleted for good, or is
    /// not this person's to read, and leaves this phone too. True when it is here.
    public mutating func joinThread(_ conversationId: String, _ rootId: String, asked: Int, _ read: [Message]) -> Bool {
        let there = Set(read.map(\.id))
        var known = [rootId], lost: [String] = []
        for id in doubtful(conversationId) {
            if there.contains(id) { known.append(id) }
            else if messages[id]?.threadId == rootId {
                known.append(id)
                if (changes[id]?.at ?? 0) <= asked { lost.append(id) }
            }
        }
        for old in read where old.conversationId == conversationId {
            if let m = asNow(old, asked) { index.put(visible(m)) }
        }
        index.remove(lost)
        sureOf(conversationId, known)
        if !there.contains(rootId), (changes[rootId]?.at ?? 0) <= asked { removed([rootId]) }
        return messages[rootId] != nil
    }

    /// What stayed of a conversation from before the snapshot, and wasn't read again yet.
    private func doubtful(_ conversationId: String) -> Set<String> {
        guard let kept = self.kept[conversationId] else { return [] }
        return (kept.stretches.map(\.ids) + kept.threads.values).reduce(into: []) { $0.formUnion($1) }
    }

    /// These are as the server has them: what has nothing else in doubt isn't read again.
    private mutating func sureOf(_ conversationId: String, _ ids: [String]) {
        guard var left = kept[conversationId] else { return }
        for i in left.stretches.indices { left.stretches[i].ids.subtract(ids) }
        left.stretches.removeAll { $0.ids.isEmpty }
        left.threads = left.threads.mapValues { $0.subtracting(ids) }.filter { !$0.value.isEmpty }
        kept[conversationId] = left.stretches.isEmpty && left.threads.isEmpty ? nil : left
    }

    /// It is here, and as the server has it: not from a page still to be read again.
    public func sure(_ id: String) -> Bool { messages[id].map { !doubtful($0.conversationId).contains(id) } ?? false }

    public struct WrongPage: Error {}

    /// The page came. `since`: from when the server has more, 0 for none. Throws when it doesn't go further back.
    public mutating func join(_ page: Page, _ old: [Message], since: Double?) throws {
        let next = since ?? old.map(\.at).min() ?? 0
        if next != 0 && next >= page.before { throw WrongPage() }
        if next == 0 { whole.insert(page.conversationId) } else { cursors[page.conversationId] = next }
        settle(page, old, since)
    }

    /// The conversations with something from before the snapshot, still to read again.
    public var stale: [String] { Array(kept.keys) }

    /// To read a stretch of pages again, from its last one. nil: none is left, but for the ones put off.
    public mutating func again(_ conversationId: String) -> Page? {
        guard let next = kept[conversationId]?.stretches.first(where: { !$0.putOff }) else { return nil }
        return Page(conversationId: conversationId, before: next.before, asked: tick(), through: next.through)
    }

    /// The server didn't say: this stretch waits for the next snapshot, and holds no other.
    public mutating func putOff(_ page: Page) {
        if let i = stretch(page) { kept[page.conversationId]?.stretches[i].putOff = true }
    }

    /// The threads here on their own, still to read again: each is asked for by itself (joinThread).
    public func alone(_ conversationId: String) -> [String] { (kept[conversationId]?.threads.keys).map(Array.init) ?? [] }

    /// What is there now takes the place of what was. Where the conversation starts here doesn't change, and nothing comes
    /// from further back than the stretch: it would be here with a hole after it. Throws as `join`.
    public mutating func renew(_ page: Page, _ read: [Message], since: Double?) throws {
        guard let since, since < page.before else { throw WrongPage() }
        let from = stretch(page).flatMap { kept[page.conversationId]?.stretches[$0].from } ?? .infinity
        let starts = Dictionary(read.map { ($0.id, $0) }, uniquingKeysWith: { $1 })
        // Without the message it was to go back to, deleted meanwhile, the server brings only one more page.
        settle(page, read.filter { m in
            let start = m.threadId.flatMap { starts[$0] } ?? m
            return start.at >= from || messages[start.id] != nil
        }, since)
        guard let i = stretch(page), let left = kept[page.conversationId]?.stretches[i] else { return }
        if since > left.from { kept[page.conversationId]?.stretches[i].before = since } else { sureOf(page.conversationId, Array(left.ids)) }
    }

    private func stretch(_ page: Page) -> Int? { kept[page.conversationId]?.stretches.firstIndex { $0.through == page.through } }

    /// A page as the server has it, back to `since`, but for what changed since it was asked for. What stayed from
    /// before the snapshot and isn't there was deleted for good; a thread whose first message isn't here is in no page that can be told.
    /// At `since` itself a server may leave out messages of that same moment, but a thread that came, came whole.
    private mutating func settle(_ page: Page, _ read: [Message], _ since: Double?) {
        let there = Set(read.map(\.id))
        var known: [String] = [], lost: [String] = []
        for id in doubtful(page.conversationId) {
            guard let m = messages[id], !there.contains(id), (changes[id]?.at ?? 0) <= page.asked else { known.append(id); continue }
            guard let since, let start = m.threadId == nil ? m : messages[m.threadId ?? ""] else { continue }
            if start.at < page.before && (since == 0 || start.at > since || there.contains(start.id)) { lost.append(id) }
        }
        for old in read { if let now = asNow(old, page.asked) { index.put(visible(now)) } }
        index.remove(lost)
        sureOf(page.conversationId, known + lost)
    }

    /// One that was read, with what changed since it was asked for. nil: deleted for good.
    private func asNow(_ read: Message, _ asked: Int) -> Message? {
        var now: Message? = read
        if let change = changes[read.id], change.at > asked { now = change.message }
        guard var m = now, let summary = summaries[read.id], summary.at > asked, summary.written > m.threadSummaryAt else { return now }
        m.threadSummary = summary.text
        m.threadSummaryAt = summary.written
        return m
    }

    /// People came in: what a channel's threads covered before then is not said (the page's visibleSummary).
    public mutating func invited(_ floor: Double) {
        self.floor = floor
        for m in messages.values where m.threadSummary != nil { index.put(visible(m)) }
    }

    /// From before people came in: its thread's summary is for no one to read.
    public func hidesSummary(_ m: Message) -> Bool { m.at < floor && !direct.contains(m.conversationId) }

    private func visible(_ m: Message) -> Message {
        guard m.threadSummary != nil, hidesSummary(m) else { return m }
        var plain = m
        plain.threadSummary = nil
        plain.threadSummaryAt = 0
        return plain
    }
}

extension Sequence where Element: Sequence {
    /// The conversations with a screen in any of these stacks, shown or not: every screen in a stack is alive.
    public func conversations(_ of: (Element.Element) -> String?) -> Set<String> { Set(joined().compactMap(of)) }
}
