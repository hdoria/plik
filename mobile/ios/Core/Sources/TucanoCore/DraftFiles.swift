import CryptoKit
import Foundation

/// The photos and files of the drafts on this phone, each draft's in one file named by its conversation and then by its
/// key (Store.draft): what is left of a conversation is found without reading any. The app of before named them only by
/// the key, which doesn't say whose they are: those end here, with the new name or gone.
@MainActor
public final class DraftFiles {
    private let folder: URL
    private var settling = false
    public init(_ folder: URL) { self.folder = folder }

    public static func name(_ key: String) -> String { prefix(of: Access.conversation(ofDraft: key)) + sha(key) }
    static func oldName(_ key: String) -> String { "media-" + sha(key) }
    private static func prefix(of conversation: String) -> String { "media-" + sha(conversation) + "-" }
    private static func sha(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private var names: [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []).filter { $0.hasPrefix("media-") }
    }
    private var old: Set<String> {
        let length = Self.oldName("").count
        return Set(names.filter { $0.count == length })
    }
    private func url(_ name: String) -> URL { folder.appending(path: name) }
    private func isThere(_ name: String) -> Bool { FileManager.default.fileExists(atPath: url(name).path) }
    private func remove(_ name: String) throws { if isThere(name) { try FileManager.default.removeItem(at: url(name)) } }

    public func read(_ key: String) -> Data? {
        rename([key], of: old)
        return [Self.name(key), Self.oldName(key)].lazy.compactMap { try? Data(contentsOf: self.url($0)) }.first
    }

    /// Written with its name, or with nothing in it any more: the others of this draft go.
    public func saved(_ key: String, empty: Bool) throws {
        if empty { try remove(Self.name(key)) }
        try remove(Self.oldName(key))
    }

    /// This person lost a conversation. `keys`: the ones its drafts may have, for the files with an old name.
    public func leave(_ conversation: String, keys: [String]) {
        let mine = Self.prefix(of: conversation), before = Set(keys.map(Self.oldName))
        for name in names where name.hasPrefix(mine) || before.contains(name) { try? remove(name) }
    }

    /// The conversations this person has: no other one keeps a file here. An old name doesn't say, and waits for `settle`.
    public func keep(of conversations: Set<String>) {
        let here = Set(conversations.map(Self.prefix(of:)))
        let length = Self.prefix(of: "").count
        for name in names where name.count > length && !here.contains(String(name.prefix(length))) { try? remove(name) }
    }

    /// Each one of these drafts with an old name gets the new one. Returns the old names that are of one of them and are
    /// still there: a file that can't be moved is still the person's.
    @discardableResult
    private func rename(_ keys: some Sequence<String>, of old: Set<String>) -> Set<String> {
        guard !old.isEmpty else { return [] }
        var held: Set<String> = []
        for key in keys {
            let from = Self.oldName(key), to = Self.name(key)
            guard old.contains(from) else { continue }
            // With both, the app closed between writing one and taking the other: the new one is the latest.
            if isThere(to) { try? remove(from) } else { try? FileManager.default.moveItem(at: url(from), to: url(to)) }
            if isThere(from) { held.insert(from) }
        }
        return held
    }

    /// Gives an end to the files with an old name. A draft is of a conversation or of one of its messages, so each one is
    /// looked for in what is here (`known`) and then in every message of the conversations this person has. What is of
    /// none of them no screen can open any more, and goes. Any doubt, a page that didn't come or didn't say from when it
    /// is whole, and nothing goes: the next time asks again. `here`: nil once there is no one to ask for.
    public func settle(
        known: [String], here: @MainActor () -> Set<String>?,
        page: @MainActor (_ conversation: String, _ before: Double) async throws -> (messages: [Message], since: Double?)
    ) async {
        guard !settling else { return }
        settling = true
        defer { settling = false }
        var held = rename(known, of: old)
        var done: Set<String> = []
        while true {
            let left = old.subtracting(held)
            guard !left.isEmpty, let conversations = here() else { return }
            guard let id = conversations.subtracting(done).min() else {
                for name in left { try? remove(name) }
                return
            }
            held.formUnion(rename([id + "|"], of: left))
            var before = 9_007_199_254_740_991.0
            while before > 0 {
                let answer = try? await page(id, before)
                guard let still = here() else { return }
                guard still.contains(id) else { break } // lost meanwhile: what is of it goes with the rest
                guard let answer, let since = answer.since, since < before else { return }
                held.formUnion(rename(answer.messages.map { id + "|" + $0.id }, of: old))
                if old.subtracting(held).isEmpty { return }
                before = since
            }
            done.insert(id)
        }
    }
}
