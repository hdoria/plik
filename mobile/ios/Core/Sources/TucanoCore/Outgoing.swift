import Foundation
import Observation

/// How long the server knows a send asked for again with its id (RECEIPT_RETENTION_MS, src/core/postgres/message-receipts.ts),
/// less an hour for what the way there takes. Past it, the same request writes another message.
func receiptStands(since: Date) -> Bool { Date().timeIntervalSince(since) < (7 * 24 - 1) * 3600 }

/// A lost RPC answer can be confirmed by a new message in the same thread.
/// A recent "ok" already on screen must never stand in for the one just sent.
public struct Outgoing: Sendable {
    private let conversation: String
    private let thread: String?
    private let text: String
    private let since: Double
    private let previous: Set<String>

    public init(conversation: String, thread: String?, text: String, existing: some Sequence<Message>) {
        self.conversation = conversation
        self.thread = thread
        self.text = text
        since = Date().timeIntervalSince1970 * 1000 - 60_000
        previous = Set(existing.lazy.filter { $0.conversationId == conversation && $0.text == text }.map(\.id))
    }

    public func matches(_ message: Message) -> Bool {
        message.conversationId == conversation && message.threadId == thread && message.text == text
            && message.at >= since && !previous.contains(message.id)
    }

    @MainActor private func isAmong(_ messages: [Message], _ isMine: @MainActor (Author) -> Bool, but others: Set<String> = []) -> Bool {
        for m in messages where matches(m) && isMine(m.author) && !others.contains(m.id) { return true }
        return false
    }

    /// `others`: once the server says that it has this one, those that were here with its words, which may be the others.
    @MainActor private final class Found { var there = false, late = false, others: Set<String> = [] }

    /// Looks for it for ten seconds: on this phone (`here`), and once in the last messages the server has (`read`), which
    /// may have told no one of it. The same words may be another send's, and only its id tells them apart: once some are
    /// found, the server is asked for this one again, a single time (`again`, which says whether the server has it; nil for
    /// one that keeps no id, which would write another). What is read is never put in the conversation: the messages between
    /// it and what is here would be missing, and nothing would ask for them. The whole state (`reload`, which says whether it
    /// came) shows it, also when it is found late. Sent only once it can be seen here: gone from the queue and nowhere else,
    /// it would be written again. `left`: this phone was signed out.
    @MainActor public func lookedFor(
        isMine: @escaping @MainActor (Author) -> Bool, here: @MainActor () -> [Message], read: @escaping @MainActor () async -> [Message],
        again: (@MainActor () async -> Bool)?, reload: @escaping @MainActor () async -> Bool, left: @escaping @MainActor () -> Bool,
        pause: @MainActor () async -> Void = { try? await Task.sleep(nanoseconds: 500_000_000) }
    ) async -> SendEnd {
        let found = Found()
        Task { @MainActor in
            let last = await read()
            found.there = isAmong(last, isMine, but: found.others)
            // The person was told, and may have changed it or thrown it away: it is only shown.
            if found.late, found.there, !left() { _ = await reload() }
        }
        defer { found.late = true }
        var known = again == nil
        for _ in 0..<20 {
            if found.there || isAmong(here(), isMine, but: found.others) {
                if !known, let again {
                    // An app that slept through the search may wake up when the server knows its id no more.
                    if receiptStands(since: Date(timeIntervalSince1970: since / 1000)) { known = await again() }
                    if left() { return .unsure }
                    guard known else {
                        if found.there { Task { await reload() } }
                        return .unsure
                    }
                    found.there = true
                    found.others = Set(here().filter { matches($0) && isMine($0.author) }.map(\.id))
                }
                guard found.there else { return .sent }
                found.there = false
                let came = await reload()
                if left() { return .unsure }
                if came || isAmong(here(), isMine, but: found.others) { return .sent }
            }
            await pause()
            if left() { return .unsure }
        }
        return .unsure
    }
}

/// Shared by every view of this conversation and thread while the store is open.
/// Only the text goes into preferences. The client persists media separately.
@MainActor @Observable
public final class ChatDraft {
    @ObservationIgnored private var save: ((String) -> Void)?
    public var text: String {
        didSet {
            if save == nil && !text.isEmpty { text = "" }
            save?(text)
        }
    }
    @ObservationIgnored public var mediaChanged: (() -> Void)?
    public var images: [(name: String, mime: String, data: Data)] = [] {
        didSet {
            if save == nil && !images.isEmpty { images = [] }
            files = nil
            mediaChanged?()
        }
    }
    public var docs: [(name: String, data: Data)] = [] {
        didSet {
            if save == nil && !docs.isEmpty { docs = [] }
            files = nil
            mediaChanged?()
        }
    }
    /// The person lets the agents this message calls have these files: for one message, and never kept.
    public var leave: FileLeave? {
        get { files?.leave }
        set { files = newValue.map { FilesChoice($0, text: text) } }
    }
    /// The leave went, and nothing the person did says so.
    public var leaveCleared: Bool { files?.on == false }
    private var files: FilesChoice?
    public var loadingPhotos = 0
    public var sending: String?
    public private(set) var posting = false
    public var busy: Bool { posting || loadingPhotos > 0 || sending != nil }
    public var hasContent: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !images.isEmpty || !docs.isEmpty }

    public init(text: String, save: @escaping (String) -> Void) {
        self.text = text
        self.save = save
    }

    /// What would go now, with what is written now. Unless it is what the person allowed, the leave is taken back for good.
    public func offered(_ now: FileLeave?) {
        let next = files?.followed(by: text, now: now)
        if files != next { files = next }
    }

    public func beginSend() -> Bool {
        guard hasContent, !busy else { return false }
        posting = true
        return true
    }

    public func finishSend(accepted: Bool) {
        defer { posting = false }
        if accepted { clear() }
    }

    public var discarded: Bool { save == nil }

    /// A file too large for the message needs a separate upload and a line of text with its path.
    public func attach(_ name: String, read: @MainActor () async throws -> Data?,
                       upload: @MainActor () async throws -> String) async rethrows {
        guard !discarded else { return }
        let data = try await read()
        guard !discarded else { return }
        if let data {
            docs.append((name: name, data: data))
        } else {
            let line = try await upload()
            guard !discarded else { return }
            let before = text.trimmingCharacters(in: .whitespacesAndNewlines)
            text = (before.isEmpty ? "" : before + "\n") + line
        }
    }

    /// A screen may still hold this draft after access ends. Ignore input and file reads that finish later.
    public func discard() {
        save = nil
        mediaChanged = nil
        clear()
    }

    public func clear() {
        text = ""
        images = []
        docs = []
    }
}
