import Foundation

/// Why the upkeep of the wiki isn't this person's: their access to the server ended, or they don't administer. The upkeep
/// is to have a source read again, run the review, ignore what it found and write the model. Everyone reads all of it.
public enum NoWikiUpkeep: Sendable {
    case signedOut, member

    /// nil: it is theirs. The server decides in the end, by the same rule (src/core/postgres/wiki-review.ts,
    /// wiki-sources.ts and wiki-curation.ts). The access comes first: without it the app forgets the people, and nobody
    /// seems to administer.
    public static func of(signedOut: Bool, admin: Bool) -> NoWikiUpkeep? {
        if signedOut { return .signedOut }
        return admin ? nil : .member
    }
}

/// How the wiki's model is on the screen: a field, read-only text, a draft to copy, or no content after access ends.
public enum WikiModelShown: Sendable {
    case write, read, unsaved, unavailable

    /// `changed`: the text isn't the one the server has. `moved`: it was written over a model that somebody changed since.
    public init(_ no: NoWikiUpkeep?, changed: Bool, moved: Bool = false) {
        switch no {
        case .signedOut: self = .unavailable
        case nil where !moved: self = .write
        default: self = changed ? .unsaved : .read
        }
    }
}

/// A text of the model that went to the server and isn't saved, or may not be, when the person was no longer at its screen.
public struct UnsavedModel: Hashable, Sendable {
    public let text: String
    /// The model it was written over.
    public let over: String
    /// Why the server refused it. nil: nobody knows if it did.
    public let why: String?
    /// What the person was told of it, wherever they were.
    public let told: String

    public init(text: String, over: String, why: String?, told: String) {
        self.text = text
        self.over = over
        self.why = why
        self.told = told
    }
}

/// What the model's screen opens with.
public struct OpenedModel: Hashable, Sendable {
    public let text: String
    public let why: String?
    /// Nobody knows if the server has it.
    public let unsure: Bool
    /// Somebody changed the model since it was written: saving it would undo that.
    public let moved: Bool
}

/// The saves of the wiki's model, for who leaves its screen before the answer: the text that isn't saved waits here, only in
/// memory, until the screen opens again. The last save is the one that counts. (WikiUpkeep.ts)
public struct ModelSaves: Sendable {
    private var last = 0
    public private(set) var unsaved: UnsavedModel?
    /// What this person sent: the server may have any of it, and that is nobody else's change.
    private var sent: Set<String> = []

    public init() {}

    /// `text` goes out. What waited was promised to the person, and goes on waiting. Returns the number of this save.
    public mutating func send(_ text: String) -> Int {
        sent.insert(text)
        last += 1
        return last
    }

    /// That one isn't saved, and nobody is at its screen. false when another went out since: what comes of that one is what
    /// counts.
    public mutating func keep(_ save: Int, _ unsaved: UnsavedModel) -> Bool {
        guard save == last else { return false }
        self.unsaved = unsaved
        return true
    }

    /// The server has `there`. What waited is the screen's from here on, unless it is what the server has.
    public mutating func open(_ there: String) -> OpenedModel {
        defer { unsaved = nil }
        guard let mine = unsaved, mine.text != there else { return OpenedModel(text: there, why: nil, unsure: false, moved: false) }
        return OpenedModel(text: mine.text, why: mine.why, unsure: mine.why == nil, moved: mine.over != there && !sent.contains(there))
    }

    /// The access ended: nothing of it stays, and no answer on its way counts.
    public mutating func left() {
        unsaved = nil
        sent = []
        last += 1
    }
}
